/**
 * An arc-level index over the country topology.
 *
 * WHY go below `topojson-client` here. The geo layer already exposes
 * `sharedBorder()` (which meshes the topology) and `countryFeature()` (which
 * expands a country to GeoJSON). Both are the right tools for producing ONE
 * answer, and MODE_BORDER's truth still comes from `sharedBorder()`. But round
 * generation needs two things those cannot give:
 *
 *  1. **Curation at scale.** Scoring every one of the ~316 neighbouring country
 *     pairs means measuring every shared boundary. `topojson.mesh` walks the
 *     whole topology per call, so doing that pair-by-pair is quadratic in the
 *     file. Building the arc -> owners map once turns it linear.
 *
 *  2. **Subtracting the answer from what we draw.** MODE_BORDER must paint each
 *     country's outline MINUS the border being guessed. That is an *arc-set*
 *     operation — "this country's rings, with these arc ids removed" — and arc
 *     ids only exist in the topology. Reconstructing it from GeoJSON rings would
 *     mean matching coordinates back up, which is exactly the floating-point
 *     mess TopoJSON exists to avoid.
 *
 * Arc ids follow the TopoJSON convention: a negative index `a` means arc `~a`
 * traversed backwards. `normaliseArc` folds both to the same key.
 */

import type { CountriesTopology, CountryMeta, CountryMetaMap } from '@/data';
import type { BBox, Line, Position, Ring } from '@/geo/types';
import { pathLengthKm } from '@/geo';
import { boundsOf, ringAreaKm2 } from './measure';

/** TopoJSON geometry shapes we care about; everything else is ignored. */
interface PolygonalGeometry {
  type: string;
  id?: number | string | undefined;
  properties?: { name?: string } | null | undefined;
  arcs?: unknown;
}

export function normaliseArc(arc: number): number {
  return arc < 0 ? ~arc : arc;
}

export interface CountryEntry {
  /** The topology geometry id, stringified — the key `sharedBorder` also accepts. */
  id: string;
  /** world-atlas display name, used when a country has no Natural Earth join. */
  name: string;
  /** `null` for the five geometries with no ISO code (see SPEC deviations). */
  meta: CountryMeta | null;
  /** Arc-index rings, per polygon: `polygons[p][r]` is one ring's arc list. */
  polygons: number[][][];
}

export interface TopoIndex {
  /** First geometry per id, matching `findGeometry`'s first-match semantics. */
  countries: ReadonlyMap<string, CountryEntry>;
  /** Deterministic iteration order (ids sorted) so curation is reproducible. */
  countryIds: readonly string[];
  /** Normalised arc index -> the country ids whose rings use it, sorted. */
  arcOwners: ReadonlyMap<number, readonly string[]>;
  /** Decoded arc, honouring the sign convention. Cached; do not mutate. */
  arcPoints(arc: number): Line;
  arcLengthKm(arc: number): number;
}

function isPolygonal(geometry: PolygonalGeometry): boolean {
  return geometry.type === 'Polygon' || geometry.type === 'MultiPolygon';
}

/** Arc-index rings for a polygonal geometry, flattened to one polygon list. */
function polygonRings(geometry: PolygonalGeometry): number[][][] {
  const arcs = geometry.arcs;
  if (!Array.isArray(arcs)) return [];
  if (geometry.type === 'Polygon') return [arcs as number[][]];
  if (geometry.type === 'MultiPolygon') return arcs as number[][][];
  return [];
}

/**
 * Anything with TopoJSON arcs — the country topology or the land silhouette.
 * Structural rather than nominal so both `CountriesTopology` and `LandTopology`
 * fit without a cast.
 */
export interface ArcSource {
  arcs: ReadonlyArray<ReadonlyArray<readonly number[]>>;
  transform?: { scale: [number, number]; translate: [number, number] } | undefined;
}

/**
 * Decode the topology's delta-encoded, quantised arcs.
 *
 * `topojson-client` does this internally but never exposes a single arc, and we
 * need arcs individually to subtract the hidden border from a country's outline.
 */
function makeArcDecoder(topo: ArcSource): (index: number) => Line {
  const cache = new Map<number, Line>();
  const transform = topo.transform;
  return (index: number): Line => {
    const hit = cache.get(index);
    if (hit !== undefined) return hit;
    const raw = topo.arcs[index];
    const out: Line = [];
    if (raw !== undefined) {
      if (transform !== undefined) {
        let x = 0;
        let y = 0;
        for (const delta of raw) {
          x += delta[0] ?? 0;
          y += delta[1] ?? 0;
          out.push([
            x * transform.scale[0] + transform.translate[0],
            y * transform.scale[1] + transform.translate[1],
          ]);
        }
      } else {
        for (const point of raw) {
          out.push([point[0] ?? 0, point[1] ?? 0]);
        }
      }
    }
    cache.set(index, out);
    return out;
  };
}

export function buildTopoIndex(topo: CountriesTopology, meta: CountryMetaMap): TopoIndex {
  const decode = makeArcDecoder(topo);
  const reversedCache = new Map<number, Line>();
  const lengthCache = new Map<number, number>();

  const arcPoints = (arc: number): Line => {
    if (arc >= 0) return decode(arc);
    const key = arc;
    const hit = reversedCache.get(key);
    if (hit !== undefined) return hit;
    const line = decode(~arc).slice().reverse();
    reversedCache.set(key, line);
    return line;
  };

  const arcLengthKm = (arc: number): number => {
    const key = normaliseArc(arc);
    const hit = lengthCache.get(key);
    if (hit !== undefined) return hit;
    const value = pathLengthKm(decode(key));
    lengthCache.set(key, value);
    return value;
  };

  const countries = new Map<string, CountryEntry>();
  const arcOwners = new Map<number, string[]>();

  const collection = topo.objects.countries;
  const geometries = (collection.geometries ?? []) as unknown as PolygonalGeometry[];

  for (const geometry of geometries) {
    if (!isPolygonal(geometry)) continue;
    if (geometry.id === undefined || geometry.id === null) continue;
    const id = String(geometry.id);
    // world-atlas 50m gives Australia and Ashmore & Cartier Is. the SAME numeric
    // id (036). `findGeometry` in the geo layer returns the first match, so we
    // must too, or the truth and the layers would describe different polygons.
    if (countries.has(id)) continue;

    const polygons = polygonRings(geometry);
    countries.set(id, {
      id,
      name: geometry.properties?.name ?? id,
      meta: meta[id] ?? null,
      polygons,
    });
  }

  for (const entry of countries.values()) {
    const own = new Set<number>();
    for (const polygon of entry.polygons) {
      for (const ring of polygon) {
        for (const arc of ring) own.add(normaliseArc(arc));
      }
    }
    for (const arc of own) {
      const list = arcOwners.get(arc);
      if (list === undefined) arcOwners.set(arc, [entry.id]);
      else list.push(entry.id);
    }
  }
  for (const list of arcOwners.values()) list.sort();

  return {
    countries,
    countryIds: [...countries.keys()].sort(),
    arcOwners,
    arcPoints,
    arcLengthKm,
  };
}

/**
 * Concatenate a run of arcs into one polyline, dropping the vertex each arc
 * shares with its predecessor.
 */
export function lineFromArcs(index: TopoIndex, arcs: readonly number[]): Line {
  const out: Line = [];
  for (const arc of arcs) {
    const points = index.arcPoints(arc);
    for (let i = out.length === 0 ? 0 : 1; i < points.length; i++) {
      const p = points[i];
      if (p !== undefined) out.push([p[0], p[1]]);
    }
  }
  return out;
}

/** As `lineFromArcs`, but strips the repeated closing vertex (Ring convention). */
export function ringFromArcs(index: TopoIndex, arcs: readonly number[]): Ring {
  const ring = lineFromArcs(index, arcs);
  const n = ring.length;
  if (n > 1) {
    const first = ring[0];
    const last = ring[n - 1];
    if (first !== undefined && last !== undefined && first[0] === last[0] && first[1] === last[1]) {
      ring.pop();
    }
  }
  return ring;
}

// ---------------------------------------------------------------------------
// country shape
// ---------------------------------------------------------------------------

export interface CountryShape {
  /** Exterior ring of the largest polygon, closing vertex NOT repeated. */
  ring: Ring;
  /** Which polygon of the country that was. */
  polygonIndex: number;
  /** Every arc of that polygon, holes included — its "principal landmass" set. */
  arcs: ReadonlySet<number>;
  /** That polygon's share of the country's total land area, 0..1. */
  largestFraction: number;
  areaKm2: number;
  perimeterKm: number;
  /**
   * Share of the ring's length made of arcs another country also owns, i.e. the
   * part that is a land border rather than coast. MODE_COUNTRY draws the land
   * silhouette, which by construction already shows every metre of coast — this
   * fraction is exactly the part of the answer that is NOT given away, so it is
   * the mode's central curation signal.
   */
  landBorderFraction: number;
  polygonCount: number;
  bbox: BBox;
  /** Longitude extent in degrees; a proxy for "can this be framed at all". */
  lonSpan: number;
}

export function largestPolygonShape(index: TopoIndex, countryId: string): CountryShape | null {
  const entry = index.countries.get(countryId);
  if (entry === undefined || entry.polygons.length === 0) return null;

  let bestIndex = -1;
  let bestArea = -1;
  let totalArea = 0;
  const areas: number[] = [];
  for (let i = 0; i < entry.polygons.length; i++) {
    const polygon = entry.polygons[i];
    const exterior = polygon?.[0];
    if (exterior === undefined) {
      areas.push(0);
      continue;
    }
    const area = ringAreaKm2(ringFromArcs(index, exterior));
    areas.push(area);
    totalArea += area;
    if (area > bestArea) {
      bestArea = area;
      bestIndex = i;
    }
  }
  const exterior = entry.polygons[bestIndex]?.[0];
  if (exterior === undefined || !(bestArea > 0)) return null;

  const ring = ringFromArcs(index, exterior);
  const arcs = new Set<number>();
  for (const ringArcs of entry.polygons[bestIndex] ?? []) {
    for (const arc of ringArcs) arcs.add(normaliseArc(arc));
  }
  let shared = 0;
  let perimeter = 0;
  for (const arc of exterior) {
    const km = index.arcLengthKm(arc);
    perimeter += km;
    if ((index.arcOwners.get(normaliseArc(arc)) ?? []).length >= 2) shared += km;
  }

  const bbox = boundsOf(ring);
  return {
    ring,
    polygonIndex: bestIndex,
    arcs,
    largestFraction: totalArea > 0 ? bestArea / totalArea : 0,
    areaKm2: bestArea,
    perimeterKm: perimeter,
    landBorderFraction: perimeter > 0 ? shared / perimeter : 0,
    polygonCount: entry.polygons.length,
    bbox,
    lonSpan: bbox[2] - bbox[0],
  };
}

// ---------------------------------------------------------------------------
// shared boundaries
// ---------------------------------------------------------------------------

function positionKey(p: Position): string {
  // Arc endpoints come from the same quantised integers, so exact equality is
  // the correct join test — the same reasoning as `stitch` in the geo layer.
  return `${p[0]},${p[1]}`;
}

/**
 * Join arcs that meet end to end into maximal chains, tracking which arc ids
 * went into each chain.
 *
 * A real border is several arcs: the topology splits them wherever a third
 * country or a coastline touches. We need both the chained geometry (to measure
 * it) and the arc ids (to subtract it from the countries' outlines), which is
 * why this cannot simply call the geo layer's private `stitch`.
 */
export interface BorderComponent {
  line: Line;
  arcs: number[];
  lengthKm: number;
}

export function stitchArcs(index: TopoIndex, arcIds: readonly number[]): BorderComponent[] {
  const fragments = arcIds
    .map((arc) => ({ arc, points: index.arcPoints(arc) }))
    .filter((f) => f.points.length >= 2);

  const byEndpoint = new Map<string, number[]>();
  const used = new Array<boolean>(fragments.length).fill(false);
  const register = (key: string, i: number): void => {
    const list = byEndpoint.get(key);
    if (list === undefined) byEndpoint.set(key, [i]);
    else list.push(i);
  };
  fragments.forEach((f, i) => {
    const first = f.points[0];
    const last = f.points[f.points.length - 1];
    if (first !== undefined) register(positionKey(first), i);
    if (last !== undefined) register(positionKey(last), i);
  });

  const takeMatch = (key: string): number => {
    for (const i of byEndpoint.get(key) ?? []) {
      if (used[i] !== true) return i;
    }
    return -1;
  };
  const endsOf = (line: Line): [Position, Position] | null => {
    const first = line[0];
    const last = line[line.length - 1];
    if (first === undefined || last === undefined) return null;
    return [first, last];
  };

  const out: BorderComponent[] = [];
  for (let i = 0; i < fragments.length; i++) {
    if (used[i] === true) continue;
    const seed = fragments[i];
    if (seed === undefined) continue;
    used[i] = true;
    const chain: Line = seed.points.map((p): Position => [p[0], p[1]]);
    const arcs: number[] = [normaliseArc(seed.arc)];

    for (;;) {
      const ends = endsOf(chain);
      if (ends === null) break;
      const j = takeMatch(positionKey(ends[1]));
      if (j < 0) break;
      const frag = fragments[j];
      if (frag === undefined) break;
      used[j] = true;
      arcs.push(normaliseArc(frag.arc));
      const head = frag.points[0];
      const piece = head !== undefined && positionKey(head) === positionKey(ends[1])
        ? frag.points.slice(1)
        : frag.points.slice(0, -1).reverse();
      if (piece.length === 0) break;
      for (const p of piece) chain.push([p[0], p[1]]);
      const now = endsOf(chain);
      if (now !== null && positionKey(now[0]) === positionKey(now[1])) break;
    }
    for (;;) {
      const ends = endsOf(chain);
      if (ends === null) break;
      const j = takeMatch(positionKey(ends[0]));
      if (j < 0) break;
      const frag = fragments[j];
      if (frag === undefined) break;
      used[j] = true;
      arcs.push(normaliseArc(frag.arc));
      const tail = frag.points[frag.points.length - 1];
      const piece = tail !== undefined && positionKey(tail) === positionKey(ends[0])
        ? frag.points.slice(0, -1)
        : frag.points.slice(1).reverse();
      if (piece.length === 0) break;
      for (let k = piece.length - 1; k >= 0; k--) {
        const p = piece[k];
        if (p !== undefined) chain.unshift([p[0], p[1]]);
      }
      const now = endsOf(chain);
      if (now !== null && positionKey(now[0]) === positionKey(now[1])) break;
    }

    out.push({ line: chain, arcs, lengthKm: pathLengthKm(chain) });
  }

  return out.sort((a, b) => b.lengthKm - a.lengthKm);
}

/**
 * The components of the boundary two countries share, longest first.
 *
 * More than one component means they meet in several disjoint places — an
 * enclave, a border interrupted by a lake, Alaska sitting apart from the lower
 * 48. Only the longest one is ever a round's truth.
 */
export function sharedComponents(
  index: TopoIndex,
  idA: string,
  idB: string,
): BorderComponent[] {
  const a = index.countries.get(idA);
  const b = index.countries.get(idB);
  if (a === undefined || b === undefined) return [];
  const arcs: number[] = [];
  for (const [arc, owners] of index.arcOwners) {
    if (owners.length === 2 && owners[0] !== undefined && owners[1] !== undefined) {
      if ((owners[0] === idA && owners[1] === idB) || (owners[0] === idB && owners[1] === idA)) {
        arcs.push(arc);
      }
    }
  }
  if (arcs.length === 0) return [];
  arcs.sort((x, y) => x - y);
  return stitchArcs(index, arcs);
}

/**
 * A country's boundary with a set of arcs removed, as renderable polylines.
 *
 * This is what makes MODE_BORDER honest. Painting both countries' polygons would
 * draw the hidden border twice over, because it is part of each polygon's ring.
 * Deciding what to withhold is the generator's job, not the renderer's (see the
 * header of `game/types.ts`), so we cut the border out here and hand the UI only
 * the parts it is allowed to paint.
 *
 * A ring with no removed arcs comes back whole, with its first vertex repeated
 * at the end so the renderer strokes it as a closed loop.
 */
export function outlineExcluding(
  index: TopoIndex,
  countryId: string,
  excluded: ReadonlySet<number>,
): Line[] {
  const entry = index.countries.get(countryId);
  if (entry === undefined) return [];
  const out: Line[] = [];

  for (const polygon of entry.polygons) {
    for (const ring of polygon) {
      const n = ring.length;
      if (n === 0) continue;
      const keep = ring.map((arc) => !excluded.has(normaliseArc(arc)));
      if (keep.every((k) => k)) {
        const line = lineFromArcs(index, ring);
        if (line.length >= 2) out.push(line);
        continue;
      }
      if (keep.every((k) => !k)) continue;

      // Rotate so the walk starts at the beginning of a kept run; otherwise a
      // run straddling index 0 would be emitted as two disconnected pieces.
      let start = 0;
      for (let i = 0; i < n; i++) {
        if (keep[i] === true && keep[(i - 1 + n) % n] !== true) {
          start = i;
          break;
        }
      }
      let run: number[] = [];
      for (let s = 0; s < n; s++) {
        const i = (start + s) % n;
        const arc = ring[i];
        if (keep[i] === true && arc !== undefined) {
          run.push(arc);
        } else if (run.length > 0) {
          const line = lineFromArcs(index, run);
          if (line.length >= 2) out.push(line);
          run = [];
        }
      }
      if (run.length > 0) {
        const line = lineFromArcs(index, run);
        if (line.length >= 2) out.push(line);
      }
    }
  }
  return out;
}

/**
 * Every arc of a topology, decoded. For the land silhouette that is exactly the
 * world's coastline, which is what MODE_COUNTRY's anti-leak check compares
 * against — the land file has no political lines in it by construction.
 */
export function decodeAllArcs(source: ArcSource): Line[] {
  const decode = makeArcDecoder(source);
  const out: Line[] = [];
  for (let i = 0; i < source.arcs.length; i++) {
    const line = decode(i);
    if (line.length >= 2) out.push(line);
  }
  return out;
}

/** Every boundary line of a country, as drawn: coast and land borders alike. */
export function countryOutline(index: TopoIndex, countryId: string): Line[] {
  return outlineExcluding(index, countryId, EMPTY_ARC_SET);
}

const EMPTY_ARC_SET: ReadonlySet<number> = new Set<number>();
