/**
 * Geometry -> SVG path strings.
 *
 * Everything in this file is pure: no React, no DOM. That is what lets the
 * expensive part of a frame (turning a 50 m coastline into a path string) be
 * memoised on `[round, width, height]` and measured in a plain node test.
 *
 * Three things happen here that a naive `geoPath(feature)` would not do, and all
 * three are performance, not cosmetics:
 *
 *  1. **Culling.** MODE_COUNTRY paints the global land silhouette while framed
 *     on Italy. A polygon whose own lon/lat box cannot touch the view is skipped
 *     before it is ever simplified or projected — a linear min/max scan with no
 *     trigonometry in it, against thousands of vertices of spherical projection.
 *  2. **Simplification at the current pixel scale.** `simplify()` from the geo
 *     layer, with a tolerance of half a pixel expressed in kilometres. Vertices
 *     finer than that cannot be seen; they can only be paid for.
 *  3. **Coordinate rounding.** One decimal place of a CSS pixel. A path string
 *     is parsed by the browser on every frame it changes, and the digits beyond
 *     a tenth of a pixel are pure parse cost.
 *
 * The **fill-versus-stroke decision is not made here**. `layerPaint()` in
 * `@/game/rounds` is the single authority (SPEC D1); this module reports what it
 * says and never looks at `layer.kind` to decide.
 */

import type {
  Feature,
  Geometry,
  GeoJsonProperties,
  MultiPolygon,
  Polygon,
  Position as GeoJsonPosition,
} from 'geojson';
import { geoGraticule, type GeoPermissibleObjects } from 'd3-geo';

import type { LayerRole, Round, RoundLayer } from '@/game/types';
import type { GameData, LayerPaint } from '@/game/rounds';
import { layerPaint } from '@/game/rounds';
import { countryFeature, landFeature } from '@/geo/topology';
import type { BBox, Line, Position, PositionList } from '@/geo/types';
import type { MapProjection } from '@/geo/projection';
import { bboxDiagonalKm, simplify } from '@/geo/geometry';
import { labelSpot } from './labels';
import type { LabelSpot, PixelPolygon } from './labels';

/** Decimal places kept in a path string. A tenth of a CSS pixel is invisible. */
const COORD_DP = 1;

/** How much of a pixel a dropped vertex is allowed to move the line. */
const SIMPLIFY_PIXELS = 0.5;

/**
 * The truth is simplified more gently than the context is. It is the thing the
 * player is being judged against, so its shape has to read as the real one.
 */
const TRUTH_SIMPLIFY_PIXELS = 0.25;

function round1(n: number): number {
  const f = 10 ** COORD_DP;
  return Math.round(n * f) / f;
}

/**
 * Kilometres covered by one CSS pixel at the current framing.
 *
 * Derived from the fitted box's diagonal rather than from `projection.scale()`,
 * because the four projection kinds in play scale in different units and the
 * diagonal is the same measurement for all of them.
 */
export function kmPerPixel(fitTo: BBox, width: number, height: number): number {
  const diagonalPx = Math.hypot(width, height);
  if (!(diagonalPx > 0)) return 0;
  return bboxDiagonalKm(fitTo) / diagonalPx;
}

// ---------------------------------------------------------------------------
// culling
// ---------------------------------------------------------------------------

/**
 * Does a ring's own box overlap the view?
 *
 * Longitude is tested at three whole-turn offsets. `RoundView.fitTo` is
 * monotone but is deliberately *not* wrapped into [-180, 180] (see
 * `rounds/view.ts`), so a Fiji round is framed at, say, [176, 184] while the
 * land polygon on the far side of the antimeridian reports [-180, -176]. The
 * numbers never meet without the shift, and the polygon would vanish.
 */
function ringIntersectsView(ring: readonly GeoJsonPosition[], view: BBox): boolean {
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const p of ring) {
    const lon = p[0];
    const lat = p[1];
    if (lon === undefined || lat === undefined) continue;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  if (!Number.isFinite(minLon)) return false;
  if (maxLat < view[1] || minLat > view[3]) return false;
  for (const shift of [-360, 0, 360]) {
    if (maxLon + shift >= view[0] && minLon + shift <= view[2]) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// simplification
// ---------------------------------------------------------------------------

function toPositions(ring: readonly GeoJsonPosition[]): Position[] {
  const out: Position[] = [];
  for (const p of ring) {
    const lon = p[0];
    const lat = p[1];
    if (lon === undefined || lat === undefined) continue;
    out.push([lon, lat]);
  }
  return out;
}

/**
 * Simplify a ring WITHOUT touching its antimeridian crossings.
 *
 * The land silhouette's largest ring is Afro-Eurasia, which runs off the east
 * side of the world at lon 180 and comes back on at lon -180. Those crossings
 * are what `d3.geoClipAntimeridian` cuts the ring on before projecting it.
 *
 * Douglas-Peucker knows nothing about that. Handed the ring whole, it treats
 * the +180 -> -180 step as an ordinary (and enormous) segment and is free to
 * drop the vertices either side of it; the seam then vanishes, d3 has nothing
 * to cut on, and the ring is projected as one shape wrapping the entire world.
 * Clipped to the viewport, that shape's inside and outside swap over — the map
 * renders as an ocean-coloured continent in a land-coloured sea, at a zoom
 * level nobody used to reach. It is a spectacular failure that only appears
 * once you can zoom out, which is why it is being fixed here.
 *
 * Splitting at every crossing and simplifying the runs independently keeps
 * both endpoints of every run exactly where they were, because Douglas-Peucker
 * never drops the first or last point of what it is given.
 */
function simplifySeamAware(points: readonly Position[], toleranceKm: number): Position[] {
  const runs: Position[][] = [];
  let run: Position[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const previous = points[i - 1];
    if (p === undefined) continue;
    if (previous !== undefined && Math.abs(p[0] - previous[0]) > 180) {
      runs.push(run);
      run = [];
    }
    run.push(p);
  }
  runs.push(run);
  if (runs.length === 1) return simplify(points, toleranceKm);

  const out: Position[] = [];
  for (const segment of runs) {
    if (segment.length > 2) out.push(...simplify(segment, toleranceKm));
    else out.push(...segment);
  }
  return out;
}

/**
 * Douglas-Peucker a GeoJSON ring, keeping the repeated closing vertex GeoJSON
 * requires. Returns null when nothing with an area survives.
 */
function simplifyRing(ring: readonly GeoJsonPosition[], toleranceKm: number): GeoJsonPosition[] | null {
  const points = toPositions(ring);
  if (points.length < 4) return null;
  const open = points.slice(0, -1);
  const kept = toleranceKm > 0 ? simplifySeamAware(open, toleranceKm) : open;
  if (kept.length < 3) return null;
  const first = kept[0];
  if (first === undefined) return null;
  const out: GeoJsonPosition[] = kept.map((p) => [p[0], p[1]]);
  out.push([first[0], first[1]]);
  return out;
}

function simplifyPolygon(
  polygon: readonly GeoJsonPosition[][],
  view: BBox,
  toleranceKm: number,
): GeoJsonPosition[][] | null {
  const exterior = polygon[0];
  if (exterior === undefined) return null;
  if (!ringIntersectsView(exterior, view)) return null;
  const rings: GeoJsonPosition[][] = [];
  for (const ring of polygon) {
    const simplified = simplifyRing(ring, toleranceKm);
    if (simplified !== null) rings.push(simplified);
  }
  return rings.length === 0 ? null : rings;
}

/**
 * A polygonal feature culled to the view and simplified to the pixel scale.
 * Non-polygonal geometry is passed through untouched — nothing in the shipped
 * data hits that path, but silently dropping geometry is the wrong failure.
 */
export function prepareFeature(
  feature: Feature<Geometry, GeoJsonProperties>,
  view: BBox,
  toleranceKm: number,
): Feature<Geometry, GeoJsonProperties> | null {
  const geometry = feature.geometry;
  if (geometry.type === 'Polygon') {
    const rings = simplifyPolygon(geometry.coordinates, view, toleranceKm);
    if (rings === null) return null;
    const out: Polygon = { type: 'Polygon', coordinates: rings };
    return { type: 'Feature', properties: feature.properties, geometry: out };
  }
  if (geometry.type === 'MultiPolygon') {
    const polygons: GeoJsonPosition[][][] = [];
    for (const polygon of geometry.coordinates) {
      const rings = simplifyPolygon(polygon, view, toleranceKm);
      if (rings !== null) polygons.push(rings);
    }
    if (polygons.length === 0) return null;
    const out: MultiPolygon = { type: 'MultiPolygon', coordinates: polygons };
    return { type: 'Feature', properties: feature.properties, geometry: out };
  }
  return feature;
}

// ---------------------------------------------------------------------------
// polylines
// ---------------------------------------------------------------------------

/**
 * Project a geographic polyline into screen-space subpaths.
 *
 * A null projection (a point behind an azimuthal globe, a Mercator pole) breaks
 * the line rather than being skipped: joining across the gap would draw a
 * straight segment through geometry the player never saw.
 */
export function projectPolyline(
  projection: MapProjection,
  line: PositionList,
  closed: boolean,
): Array<Array<[number, number]>> {
  const subpaths: Array<Array<[number, number]>> = [];
  let current: Array<[number, number]> = [];
  const n = line.length;
  const total = closed ? n + 1 : n;
  for (let i = 0; i < total; i++) {
    const p = line[i % n];
    if (p === undefined) continue;
    const xy = projection.project(p);
    if (xy === null) {
      if (current.length >= 2) subpaths.push(current);
      current = [];
      continue;
    }
    current.push(xy);
  }
  if (current.length >= 2) subpaths.push(current);
  return subpaths;
}

export function pathFromSubpaths(subpaths: ReadonlyArray<ReadonlyArray<readonly [number, number]>>): string {
  const parts: string[] = [];
  for (const subpath of subpaths) {
    let d = '';
    for (let i = 0; i < subpath.length; i++) {
      const p = subpath[i];
      if (p === undefined) continue;
      d += `${i === 0 ? 'M' : 'L'}${round1(p[0])} ${round1(p[1])}`;
    }
    if (d.length > 0) parts.push(d);
  }
  return parts.join('');
}

/** Simplify in geographic space, then project, then stringify. */
export function polylinePath(
  projection: MapProjection,
  line: PositionList,
  closed: boolean,
  toleranceKm: number,
): string {
  const source: PositionList = toleranceKm > 0 && line.length > 2 ? simplify(line, toleranceKm) : line;
  return pathFromSubpaths(projectPolyline(projection, source, closed));
}

/** Total on-screen length of a set of subpaths, in CSS pixels. */
export function subpathsLength(
  subpaths: ReadonlyArray<ReadonlyArray<readonly [number, number]>>,
): number {
  let total = 0;
  for (const subpath of subpaths) {
    for (let i = 1; i < subpath.length; i++) {
      const a = subpath[i - 1];
      const b = subpath[i];
      if (a === undefined || b === undefined) continue;
      total += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
  }
  return total;
}

// ---------------------------------------------------------------------------
// feature caches
// ---------------------------------------------------------------------------

/**
 * Expanding a TopoJSON object to GeoJSON is the single most expensive thing the
 * renderer does, and the answer only depends on the dataset. Keyed off the
 * `GameData` object itself so a test that builds a second dataset cannot be
 * served the first one's geometry.
 */
const featureCache = new WeakMap<GameData, Map<string, Feature<Geometry, GeoJsonProperties> | null>>();

function cachedFeature(
  data: GameData,
  key: string,
  build: () => Feature<Geometry, GeoJsonProperties> | null,
): Feature<Geometry, GeoJsonProperties> | null {
  let perData = featureCache.get(data);
  if (perData === undefined) {
    perData = new Map();
    featureCache.set(data, perData);
  }
  if (perData.has(key)) return perData.get(key) ?? null;
  let value: Feature<Geometry, GeoJsonProperties> | null;
  try {
    value = build();
  } catch {
    // A country id the topology does not carry is a data problem, not a reason
    // to blank the map: everything else in the round still renders.
    value = null;
  }
  perData.set(key, value);
  return value;
}

function landOf(data: GameData): Feature<Geometry, GeoJsonProperties> | null {
  return cachedFeature(data, 'land', () => landFeature(data.land50));
}

function countryOf(data: GameData, countryId: string): Feature<Geometry, GeoJsonProperties> | null {
  return cachedFeature(data, `country:${countryId}`, () =>
    countryFeature(data.countries50, countryId, 'countries'),
  );
}

// ---------------------------------------------------------------------------
// layers
// ---------------------------------------------------------------------------

/** Palette keys a layer may be filled with. Resolved to a colour by the view. */
export type FillToken = 'land' | 'countryFill' | 'contextFill';
/** Palette keys a layer may be stroked with. */
export type StrokeToken = 'countryStroke' | 'outline' | 'contextStroke';

/**
 * Everything `resolveLayers` needs beyond the round itself.
 *
 * All optional, and all defaulted to what the pre-zoom renderer did, so a
 * caller that has no camera (a test, a measurement harness) keeps the old
 * behaviour exactly.
 */
export interface ResolveOptions {
  /**
   * The geography actually on screen. Defaults to the round's own framing,
   * which is only the visible region at zoom 1 — zoom out and the geometry
   * that scrolls into view is outside it, which is precisely the geometry the
   * player zoomed out to see.
   */
  view?: BBox;
  /** Viewport in CSS pixels. Without it no label anchors are computed. */
  width?: number;
  height?: number;
  /** Screen points a label must keep away from — the round's markers. */
  avoid?: ReadonlyArray<readonly [number, number]>;
}

export interface ResolvedLayer {
  key: string;
  kind: RoundLayer['kind'];
  role: LayerRole;
  /**
   * What to paint, straight from `layerPaint()`. The renderer must not
   * second-guess this — see SPEC D1.
   */
  paint: LayerPaint;
  /** Null when `layerPaint` said stroke-only. */
  fill: FillToken | null;
  /** Null when `layerPaint` said fill-only. */
  stroke: StrokeToken | null;
  d: string;
  label: string | undefined;
  /**
   * Where `label` should be drawn, in the pixel space this layer was built in.
   * Null when there is no label, or nowhere on screen with room for one (a
   * country panned off the edge must not leave its name hovering over the sea).
   */
  labelAt: LabelSpot | null;
}

/**
 * The fill every `country` layer of this round gets. ONE token for the whole
 * round, decided by the round's layer set rather than by each layer's role.
 *
 * SPEC D2: two country fills in different colours draw the hidden border as a
 * colour seam. Choosing per round rather than per layer makes that impossible
 * to reintroduce — a future mode that mixes a `primary` country with a
 * `context` one still paints both the same.
 */
function countryFillToken(layers: readonly RoundLayer[]): 'countryFill' | 'contextFill' {
  const isSubject = layers.some((l) => l.kind === 'country' && l.role !== 'context');
  return isSubject ? 'countryFill' : 'contextFill';
}

/**
 * Every layer of a round, resolved against the dataset and turned into path
 * data for the current viewport.
 *
 * `data` may be null (it loads asynchronously): the `line` layers carry their
 * own geometry and still render, while `land` and `country` layers are simply
 * absent until the dataset arrives.
 */
export function resolveLayers(
  round: Round,
  data: GameData | null,
  projection: MapProjection,
  kmPerPx: number,
  options: ResolveOptions = {},
): ResolvedLayer[] {
  const view = options.view ?? round.view.fitTo;
  const tolerance = kmPerPx * SIMPLIFY_PIXELS;
  const countryFill = countryFillToken(round.layers);
  const out: ResolvedLayer[] = [];

  round.layers.forEach((layer, index) => {
    // SPEC D1: the single authority on fill vs stroke. Never `layer.kind`.
    const paint = layerPaint(layer, round.layers);
    const fills = paint !== 'stroke';
    const strokes = paint !== 'fill';

    if (layer.kind === 'line') {
      const d = polylinePath(projection, layer.points, false, tolerance);
      if (d.length > 0) {
        out.push({
          key: layer.id,
          kind: 'line',
          role: layer.role,
          paint,
          fill: null,
          stroke: layer.role === 'context' ? 'contextStroke' : 'outline',
          d,
          // A `line` layer is a fragment of a country's outline; its name is
          // already carried by the `country` layer it belongs to, and drawing
          // it here would print every border round's two names twice.
          label: undefined,
          labelAt: null,
        });
      }
      return;
    }

    if (data === null) return;
    const feature = layer.kind === 'land' ? landOf(data) : countryOf(data, layer.countryId);
    if (feature === null) return;
    const prepared = prepareFeature(feature, view, tolerance);
    if (prepared === null) return;
    const d = projection.path(prepared) ?? '';
    if (d.length === 0) return;
    const label = layer.kind === 'country' ? layer.label : undefined;
    out.push({
      key: layer.kind === 'land' ? `land:${index}` : `country:${layer.countryId}:${index}`,
      kind: layer.kind,
      role: layer.role,
      paint,
      fill: fills ? (layer.kind === 'land' ? 'land' : countryFill) : null,
      stroke: strokes ? 'countryStroke' : null,
      d,
      label,
      labelAt:
        label === undefined || label.length === 0
          ? null
          : labelSpot(
              projectPolygons(projection, prepared.geometry),
              options.width ?? 0,
              options.height ?? 0,
              options.avoid ?? [],
            ),
    });
  });

  return out;
}

/**
 * The rings of a polygonal feature, in pixel space.
 *
 * Only ever called for a layer that actually carries a label — at most two per
 * round — so the duplicated projection work is a rounding error next to
 * streaming the same feature into a path string.
 */
function projectPolygons(projection: MapProjection, geometry: Geometry): PixelPolygon[] {
  const source: GeoJsonPosition[][][] =
    geometry.type === 'Polygon'
      ? [geometry.coordinates]
      : geometry.type === 'MultiPolygon'
        ? geometry.coordinates
        : [];
  const out: PixelPolygon[] = [];
  for (const polygon of source) {
    const rings: Array<Array<[number, number]>> = [];
    for (const ring of polygon) {
      const pixels: Array<[number, number]> = [];
      for (const p of ring) {
        const lon = p[0];
        const lat = p[1];
        if (lon === undefined || lat === undefined) continue;
        const xy = projection.project([lon, lat]);
        if (xy !== null) pixels.push(xy);
      }
      if (pixels.length >= 3) rings.push(pixels);
    }
    if (rings.length > 0) out.push(rings);
  }
  return out;
}

/**
 * The truth, projected. **Only ever called behind `phase === 'revealed'`.**
 * Returns the subpaths too, so the reveal can compute its own dash length
 * without asking the DOM for `getTotalLength()`.
 */
export function truthPath(
  round: Round,
  projection: MapProjection,
  kmPerPx: number,
): { d: string; lengthPx: number; subpaths: Array<Array<[number, number]>> } {
  const tolerance = kmPerPx * TRUTH_SIMPLIFY_PIXELS;
  const line: Line = round.target.truth;
  const source: PositionList = tolerance > 0 && line.length > 2 ? simplify(line, tolerance) : line;
  const subpaths = projectPolyline(projection, source, round.target.closed);
  return { d: pathFromSubpaths(subpaths), lengthPx: subpathsLength(subpaths), subpaths };
}

/**
 * A faint lon/lat grid. Purely orientation: it is the only thing on screen that
 * tells a player whether they are looking at 10 degrees of the world or 60.
 */
export function graticulePath(projection: MapProjection, view: BBox): string {
  const lonSpan = Math.abs(view[2] - view[0]);
  const latSpan = Math.abs(view[3] - view[1]);
  const span = Math.max(lonSpan, latSpan);
  // Aim for roughly 4-8 lines across the frame at a round-numbered interval.
  const steps = [0.5, 1, 2, 5, 10, 15, 30];
  const step = steps.find((s) => span / s <= 8) ?? 30;
  const graticule = geoGraticule().step([step, step]).extentMajor([
    [Math.max(-180, view[0] - step), Math.max(-89, view[1] - step)],
    [Math.min(180, view[2] + step), Math.min(89, view[3] + step)],
  ]);
  // The generator's MultiLineString and d3-geo's own permissible-object union
  // are structurally identical but nominally distinct in @types/d3-geo; the
  // same bridge `geo/projection.ts` uses for its fit target.
  return projection.path(graticule() as unknown as GeoPermissibleObjects) ?? '';
}
