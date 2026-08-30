/**
 * TopoJSON helpers.
 *
 * TopoJSON (rather than GeoJSON) is a hard requirement from SPEC section 2 for
 * exactly one reason: it stores shared boundaries as *shared arcs*. That makes
 * "the border between France and Germany" a lookup rather than a geometric
 * intersection of two polygons — no floating-point slivers, no duplicated
 * coastline, and the arc we hand the grader is byte-identical to the arc we
 * render. MODE_BORDER is only honest because of this.
 */

import { feature, merge, mesh, neighbors as topoNeighbors } from 'topojson-client';
import type {
  GeometryCollection,
  GeometryObject,
  MultiPolygon,
  Objects,
  Polygon,
  Properties,
  Topology,
} from 'topojson-specification';
import type {
  Feature as GeoJsonFeature,
  GeoJsonProperties,
  Geometry as GeoJsonGeometry,
} from 'geojson';
import type { Line, Position } from './types';
import { centroidOf, haversineKm, lineFromGeoJson, pathLengthKm } from './geometry';

/** Any value usable as a country identifier: numeric id, ISO code or name. */
export type CountryId = string | number;

export type AnyTopology = Topology<Objects<Properties>>;

/**
 * Geometry as it appears inside a `Topology`: properties may be `null`.
 * This is what our own signatures speak.
 */
type TopoGeometryObject = GeometryObject<Properties>;
type TopoGeometryCollection = GeometryCollection<Properties>;

/**
 * topojson-client's function signatures default their properties generic to
 * `{}`, which cannot hold `null`, while `Topology`'s own members are
 * `GeometryObject<Properties>`. The two are not mutually assignable, so we
 * bridge at the call boundary instead of weakening our exported signatures
 * or leaking `any`. Runtime behaviour is identical — this is purely a typings
 * inconsistency in @types/topojson-*.
 */
const asClientGeometry = (g: TopoGeometryObject): GeometryObject => g as GeometryObject;
const asClientCollection = (c: TopoGeometryCollection): GeometryCollection =>
  c as GeometryCollection;
const asTopoGeometry = (g: GeometryObject): TopoGeometryObject => g as TopoGeometryObject;

/** Property keys that real Natural Earth / world-atlas builds use for ids. */
const ID_PROPERTY_KEYS = ['iso_a3', 'ISO_A3', 'id', 'ISO', 'adm0_a3', 'name', 'NAME'] as const;

function normaliseId(value: unknown): string | null {
  if (typeof value === 'string') return value.trim().toLowerCase();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

/**
 * Every identifier a geometry answers to.
 *
 * Data sources disagree: world-atlas keys countries by numeric UN M49 code,
 * Natural Earth by ISO_A3, and humans by name. Rather than forcing one on
 * agent B's data pipeline, a geometry matches any of them.
 */
function idsOf(geometry: TopoGeometryObject): string[] {
  const ids: string[] = [];
  const own = normaliseId(geometry.id);
  if (own !== null) ids.push(own);
  const props = geometry.properties;
  if (props !== undefined && props !== null) {
    const record = props as Record<string, unknown>;
    for (const key of ID_PROPERTY_KEYS) {
      const v = normaliseId(record[key]);
      if (v !== null && !ids.includes(v)) ids.push(v);
    }
  }
  return ids;
}

/** Preferred single id for a geometry: its own id, else the first property id. */
export function idOf(geometry: TopoGeometryObject): string {
  const ids = idsOf(geometry);
  return ids[0] ?? '';
}

function matchesId(geometry: TopoGeometryObject, id: CountryId): boolean {
  const wanted = normaliseId(id);
  if (wanted === null) return false;
  return idsOf(geometry).includes(wanted);
}

function isGeometryCollection(
  object: TopoGeometryObject,
): object is TopoGeometryCollection {
  return object.type === 'GeometryCollection';
}

/**
 * Resolve the collection of country geometries.
 * `objectKey` is optional so callers do not have to know whether agent B's
 * build named it `countries`, `admin0` or something else.
 */
export function countryCollection(
  topo: AnyTopology,
  objectKey?: string,
): TopoGeometryCollection {
  if (objectKey !== undefined) {
    const named = topo.objects[objectKey];
    if (named === undefined) {
      throw new Error(`topology has no object named "${objectKey}"`);
    }
    if (!isGeometryCollection(named)) {
      throw new Error(`topology object "${objectKey}" is not a GeometryCollection`);
    }
    return named;
  }
  const preferred = ['countries', 'admin0', 'admin_0', 'units', 'nations'];
  for (const key of preferred) {
    const candidate = topo.objects[key];
    if (candidate !== undefined && isGeometryCollection(candidate)) return candidate;
  }
  for (const value of Object.values(topo.objects)) {
    if (isGeometryCollection(value)) return value;
  }
  throw new Error('topology contains no GeometryCollection of countries');
}

function findGeometry(
  collection: TopoGeometryCollection,
  id: CountryId,
): TopoGeometryObject {
  for (const geometry of collection.geometries) {
    if (matchesId(geometry, id)) return geometry;
  }
  throw new Error(`no geometry in topology matches id "${String(id)}"`);
}

/** One country as a GeoJSON Feature, ready for `geoPath`. */
export function countryFeature(
  topo: AnyTopology,
  id: CountryId,
  objectKey?: string,
): GeoJsonFeature<GeoJsonGeometry, GeoJsonProperties> {
  const collection = countryCollection(topo, objectKey);
  const geometry = findGeometry(collection, id);
  const result = feature<Properties>(topo, asClientGeometry(geometry));
  if (result.type === 'FeatureCollection') {
    // Only reachable if a country were itself a GeometryCollection.
    return {
      type: 'Feature',
      properties: geometry.properties ?? null,
      geometry: { type: 'GeometryCollection', geometries: result.features.map((f) => f.geometry) },
    };
  }
  return result;
}

/**
 * Land vs water only — no political borders. This is what MODE_COUNTRY shows:
 * revealing any political line would give the answer away.
 *
 * Prefers a dedicated `land` object (much smaller to ship); falls back to
 * merging every country, which dissolves the internal borders topologically.
 */
export function landFeature(
  topo: AnyTopology,
  objectKey?: string,
): GeoJsonFeature<GeoJsonGeometry, GeoJsonProperties> {
  const key = objectKey ?? 'land';
  const land = topo.objects[key];
  if (land !== undefined && !isGeometryCollection(land)) {
    const result = feature<Properties>(topo, asClientGeometry(land));
    if (result.type !== 'FeatureCollection') return result;
  }
  const collection = countryCollection(topo, objectKey);
  const polygons: Array<Polygon | MultiPolygon> = [];
  for (const geometry of collection.geometries) {
    if (geometry.type === 'Polygon' || geometry.type === 'MultiPolygon') {
      polygons.push(asClientGeometry(geometry) as Polygon | MultiPolygon);
    }
  }
  return { type: 'Feature', properties: null, geometry: merge(topo, polygons) };
}

// ---------------------------------------------------------------------------
// Shared borders
// ---------------------------------------------------------------------------

function positionKey(p: Position): string {
  // Arc endpoints come from the same quantised source coordinates, so exact
  // string equality is the correct join test — no epsilon fuzz wanted here.
  return `${p[0]},${p[1]}`;
}

function firstOf(line: Line): Position {
  const p = line[0];
  if (p === undefined) throw new RangeError('empty line');
  return p;
}

function lastOf(line: Line): Position {
  const p = line[line.length - 1];
  if (p === undefined) throw new RangeError('empty line');
  return p;
}

/**
 * Join arc fragments that meet end-to-end into continuous polylines.
 *
 * `topojson.mesh` returns one LineString per *arc*, and a single real-world
 * border is usually several arcs (they are split wherever a third country or a
 * coastline touches). Without stitching, MODE_BORDER would report "the France /
 * Germany border" as eleven disconnected pieces and `borderEndpoints` would
 * hand the player anchors in the middle of the border.
 */
function stitch(fragments: Line[]): Line[] {
  const remaining = fragments.filter((f) => f.length >= 2).map((f) => f.slice());
  const byEndpoint = new Map<string, number[]>();
  const used = new Array<boolean>(remaining.length).fill(false);

  const register = (key: string, index: number): void => {
    const list = byEndpoint.get(key);
    if (list === undefined) byEndpoint.set(key, [index]);
    else list.push(index);
  };
  remaining.forEach((frag, i) => {
    register(positionKey(firstOf(frag)), i);
    register(positionKey(lastOf(frag)), i);
  });

  const takeMatch = (key: string): { index: number; frag: Line } | null => {
    const list = byEndpoint.get(key);
    if (list === undefined) return null;
    for (const index of list) {
      if (used[index] === true) continue;
      const frag = remaining[index];
      if (frag === undefined) continue;
      return { index, frag };
    }
    return null;
  };

  const out: Line[] = [];
  for (let i = 0; i < remaining.length; i++) {
    if (used[i] === true) continue;
    const seed = remaining[i];
    if (seed === undefined) continue;
    used[i] = true;
    const chain: Line = seed.slice();

    // Extend forward, then backward, until nothing else connects.
    for (;;) {
      const match = takeMatch(positionKey(lastOf(chain)));
      if (match === null) break;
      used[match.index] = true;
      const tail = positionKey(lastOf(chain));
      const piece = positionKey(firstOf(match.frag)) === tail
        ? match.frag.slice(1)
        : match.frag.slice(0, -1).reverse();
      if (piece.length === 0) break;
      chain.push(...piece);
      if (positionKey(lastOf(chain)) === positionKey(firstOf(chain))) break; // closed ring
    }
    for (;;) {
      const match = takeMatch(positionKey(firstOf(chain)));
      if (match === null) break;
      used[match.index] = true;
      const head = positionKey(firstOf(chain));
      const piece = positionKey(lastOf(match.frag)) === head
        ? match.frag.slice(0, -1)
        : match.frag.slice(1).reverse();
      if (piece.length === 0) break;
      chain.unshift(...piece);
      if (positionKey(lastOf(chain)) === positionKey(firstOf(chain))) break;
    }
    out.push(chain);
  }
  return out;
}

/**
 * The boundary shared by exactly two countries, as ordered polylines.
 *
 * Returns MORE THAN ONE line when the two countries meet in several disjoint
 * places — a border interrupted by a lake, a third country wedged in, an
 * exclave (Baarle-Nassau, Campione, Nakhchivan). Lines are ordered
 * longest-first so `lines[0]` is the arc the round should actually be about.
 * An empty array means the two countries do not share a land border.
 */
export function sharedBorder(
  topo: AnyTopology,
  idA: CountryId,
  idB: CountryId,
  objectKey?: string,
): Line[] {
  const collection = countryCollection(topo, objectKey);
  // a !== b guarantees we skip exterior (coastline) arcs, which mesh reports
  // with a === b. The id test then keeps only arcs between these two countries.
  const meshed = mesh(topo, asClientCollection(collection), (a, b) => {
    const ga = asTopoGeometry(a);
    const gb = asTopoGeometry(b);
    return a !== b
      && ((matchesId(ga, idA) && matchesId(gb, idB))
        || (matchesId(ga, idB) && matchesId(gb, idA)));
  });

  const fragments = meshed.coordinates.map((coords) => lineFromGeoJson(coords));
  const stitched = stitch(fragments);
  return stitched
    .map((line) => ({ line, lengthKm: pathLengthKm(line) }))
    .sort((x, y) => y.lengthKm - x.lengthKm)
    .map((entry) => entry.line);
}

/**
 * The two anchors shown to the player as "draw from here to here".
 *
 * For an open arc these are simply its ends (usually a triple point or a
 * coastline landfall). For a closed shared boundary — an enclave completely
 * surrounded by its neighbour, like Lesotho — there are no ends, so we return
 * the ring's approximate diameter: the vertex furthest from the centroid, and
 * the vertex furthest from that. Two passes is the standard cheap approximation
 * and is more than accurate enough to place two markers.
 */
export function borderEndpoints(lines: Line[]): [Position, Position] | null {
  const longest = lines[0];
  if (longest === undefined || longest.length < 2) return null;

  const start = firstOf(longest);
  const end = lastOf(longest);
  if (positionKey(start) !== positionKey(end)) return [start, end];

  const centre = centroidOf(longest);
  const farthestFrom = (origin: Position): Position => {
    let best = start;
    let bestKm = -1;
    for (const p of longest) {
      const d = haversineKm(origin, p);
      if (d > bestKm) { bestKm = d; best = p; }
    }
    return best;
  };
  const a = farthestFrom(centre);
  return [a, farthestFrom(a)];
}

/**
 * Adjacency map, so round generation can pick country pairs that genuinely
 * share a land border instead of proposing France / Japan.
 *
 * Keys are `idOf` values (see the id-resolution note above).
 */
export function neighbors(topo: AnyTopology, objectKey?: string): Map<string, string[]> {
  const geometries = countryCollection(topo, objectKey).geometries;
  const adjacency = topoNeighbors(geometries.map(asClientGeometry));
  const result = new Map<string, string[]>();
  for (let i = 0; i < geometries.length; i++) {
    const geometry = geometries[i];
    if (geometry === undefined) continue;
    const key = idOf(geometry);
    if (key === '') continue;
    const indices = adjacency[i] ?? [];
    const list: string[] = [];
    for (const j of indices) {
      const other = geometries[j];
      if (other === undefined) continue;
      const otherKey = idOf(other);
      if (otherKey !== '' && !list.includes(otherKey)) list.push(otherKey);
    }
    result.set(key, list);
  }
  return result;
}
