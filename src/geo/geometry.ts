/**
 * Pure geodesic helpers.
 *
 * Everything here works on the sphere in kilometres. We deliberately avoid
 * heavyweight geometry libraries: the whole grading pipeline is a few hundred
 * lines of spherical trig, and owning it means we can control precision and
 * allocation in the inner loop (which runs ~10^6 times per graded stroke).
 *
 * Design notes worth knowing before editing:
 *
 * - Distances use the unit-sphere *chord* form of haversine
 *   (`2 * asin(|P - A| / 2)`) rather than `acos(P . A)`. `acos` loses half its
 *   significant digits near 1, i.e. exactly where hand-drawn strokes live.
 * - Point-to-segment distance is computed as a true cross-track distance
 *   against the great circle through the segment, then clamped to the arc.
 *   Vertex-only distance would systematically overrate sparse truth geometry:
 *   a 400 km Paris->Berlin segment would report ~200 km of "error" for a point
 *   sitting exactly on the line.
 * - Interpolation is spherical (slerp on 3-vectors), so it behaves correctly
 *   across the antimeridian and at high latitude without special-casing.
 */

import type { BBox, Line, NearestPoint, Position, PositionList, Ring } from './types';

/** IUGG mean Earth radius. */
export const EARTH_RADIUS_KM = 6371.0088;

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

/** Mean km per degree of latitude — used only for conservative bounds. */
const KM_PER_DEG_LAT = 111.19492664455873;

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/**
 * Indexed access that fails loudly instead of silently producing `undefined`.
 * `noUncheckedIndexedAccess` is on; this is the honest way to satisfy it in the
 * handful of places where an index is genuinely the clearest formulation.
 */
function posAt(line: PositionList, index: number): Position {
  const p = line[index];
  if (p === undefined) {
    throw new RangeError(`position index ${index} out of range (length ${line.length})`);
  }
  return p;
}

// ---------------------------------------------------------------------------
// 3-vector helpers (unit sphere)
// ---------------------------------------------------------------------------

/** A point on the unit sphere. Flat fields, no allocation in hot loops. */
interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export function toVec3(p: Position): Vec3 {
  const lon = p[0] * DEG;
  const lat = p[1] * DEG;
  const c = Math.cos(lat);
  return { x: c * Math.cos(lon), y: c * Math.sin(lon), z: Math.sin(lat) };
}

function vec3ToPosition(x: number, y: number, z: number): Position {
  const len = Math.hypot(x, y, z) || 1;
  const lat = Math.asin(clamp(z / len, -1, 1)) * RAD;
  const lon = Math.atan2(y, x) * RAD;
  return [lon, lat];
}

/** Great-circle distance from a dot product, accurate at small separations. */
function angleFromDot(dot: number): number {
  // |P - A|^2 = 2 - 2*dot on the unit sphere, so half-chord = sqrt((1-dot)/2).
  return 2 * Math.asin(clamp(Math.sqrt(Math.max(0, (1 - dot) / 2)), 0, 1));
}

// ---------------------------------------------------------------------------
// Distances and lengths
// ---------------------------------------------------------------------------

/** Great-circle distance between two lon/lat positions, in kilometres. */
export function haversineKm(a: Position, b: Position): number {
  const lat1 = a[1] * DEG;
  const lat2 = b[1] * DEG;
  const dLat = lat2 - lat1;
  const dLon = (b[0] - a[0]) * DEG;
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLon * sinLon;
  return 2 * EARTH_RADIUS_KM * Math.asin(clamp(Math.sqrt(h), 0, 1));
}

/** Total length of a polyline. Set `closed` to include the closing segment. */
export function pathLengthKm(line: PositionList, closed = false): number {
  let total = 0;
  let prev: Position | undefined;
  let first: Position | undefined;
  for (const cur of line) {
    if (prev !== undefined) total += haversineKm(prev, cur);
    else first = cur;
    prev = cur;
  }
  if (closed && first !== undefined && prev !== undefined && prev !== first) {
    total += haversineKm(prev, first);
  }
  return total;
}

// ---------------------------------------------------------------------------
// Interpolation / resampling
// ---------------------------------------------------------------------------

/** Spherical interpolation between two positions; `t` in 0..1. */
export function interpolate(a: Position, b: Position, t: number): Position {
  const A = toVec3(a);
  const B = toVec3(b);
  const dot = clamp(A.x * B.x + A.y * B.y + A.z * B.z, -1, 1);
  const omega = Math.acos(dot);
  const sinOmega = Math.sin(omega);
  if (!(Math.abs(sinOmega) > 1e-12)) {
    // Coincident (or antipodal, which never occurs in real border data):
    // fall back to a plain vector lerp, which is still antimeridian-safe.
    return vec3ToPosition(
      A.x + (B.x - A.x) * t,
      A.y + (B.y - A.y) * t,
      A.z + (B.z - A.z) * t,
    );
  }
  const k1 = Math.sin((1 - t) * omega) / sinOmega;
  const k2 = Math.sin(t * omega) / sinOmega;
  return vec3ToPosition(
    k1 * A.x + k2 * B.x,
    k1 * A.y + k2 * B.y,
    k1 * A.z + k2 * B.z,
  );
}

/**
 * Resample a polyline to roughly-uniform spacing.
 *
 * This is the single most important fairness fix in the whole grader. A
 * hand-drawn stroke arrives with wildly non-uniform point density (slow careful
 * corners produce hundreds of points, fast straights produce three), and truth
 * geometry is uneven for the opposite reason. Averaging per-vertex error over
 * raw vertices would weight whichever parts happened to be sampled densely.
 *
 * Each input segment is split into `ceil(len / spacingKm)` equal pieces, so the
 * realised spacing lands in `(spacingKm/2, spacingKm]` — "roughly uniform" is
 * all we need, and it keeps every original vertex in the output.
 */
export function densify(line: PositionList, spacingKm: number, closed = false): Line {
  const spacing = Math.max(spacingKm, 1e-6);
  const n = line.length;
  if (n === 0) return [];
  const first = posAt(line, 0);
  if (n === 1) return [[first[0], first[1]]];

  const out: Line = [[first[0], first[1]]];
  const lastIndex = closed ? n : n - 1;
  for (let i = 0; i < lastIndex; i++) {
    const a = posAt(line, i);
    const b = posAt(line, (i + 1) % n);
    const len = haversineKm(a, b);
    const steps = Math.max(1, Math.ceil(len / spacing));
    for (let s = 1; s <= steps; s++) {
      out.push(s === steps ? [b[0], b[1]] : interpolate(a, b, s / steps));
    }
  }
  // Rings are stored without a repeated closing vertex (see types.ts).
  if (closed) out.pop();
  return out;
}

// ---------------------------------------------------------------------------
// Point-to-segment / point-to-path
// ---------------------------------------------------------------------------

/**
 * A precomputed polyline segment: endpoints as unit vectors plus the normal of
 * the great circle through them. Precomputing this once per truth segment turns
 * the inner loop into pure arithmetic with no trig on the segment side.
 */
interface Segment {
  a: Position;
  b: Position;
  ax: number; ay: number; az: number;
  bx: number; by: number; bz: number;
  /** a x b, and its length. Zero-length means a degenerate segment. */
  nx: number; ny: number; nz: number; nLen: number;
  index: number;
  minLon: number; minLat: number; maxLon: number; maxLat: number;
}

function buildSegments(line: PositionList, closed: boolean): Segment[] {
  const n = line.length;
  const segments: Segment[] = [];
  if (n < 2) return segments;
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const a = posAt(line, i);
    const b = posAt(line, (i + 1) % n);
    const A = toVec3(a);
    const B = toVec3(b);
    const nx = A.y * B.z - A.z * B.y;
    const ny = A.z * B.x - A.x * B.z;
    const nz = A.x * B.y - A.y * B.x;
    segments.push({
      a, b,
      ax: A.x, ay: A.y, az: A.z,
      bx: B.x, by: B.y, bz: B.z,
      nx, ny, nz, nLen: Math.hypot(nx, ny, nz),
      index: i,
      minLon: Math.min(a[0], b[0]), maxLon: Math.max(a[0], b[0]),
      minLat: Math.min(a[1], b[1]), maxLat: Math.max(a[1], b[1]),
    });
  }
  return segments;
}

/** Distance in km from a unit-vector point to one segment. */
function segmentDistanceKm(seg: Segment, px: number, py: number, pz: number): number {
  const dA = px * seg.ax + py * seg.ay + pz * seg.az;
  const dB = px * seg.bx + py * seg.by + pz * seg.bz;
  const endpointKm = EARTH_RADIUS_KM * Math.min(angleFromDot(dA), angleFromDot(dB));
  if (seg.nLen < 1e-12) return endpointKm;

  // Signed sine of the angle between P and the segment's great-circle plane.
  const s = (px * seg.nx + py * seg.ny + pz * seg.nz) / seg.nLen;
  // C = normalised projection of P onto that plane == closest point on the
  // great circle. `cLen` is cos(cross-track angle), never 0 in practice.
  const nux = seg.nx / seg.nLen, nuy = seg.ny / seg.nLen, nuz = seg.nz / seg.nLen;
  const cx = px - s * nux, cy = py - s * nuy, cz = pz - s * nuz;
  const cLen = Math.hypot(cx, cy, cz);
  if (cLen < 1e-12) return endpointKm;
  const ux = cx / cLen, uy = cy / cLen, uz = cz / cLen;

  // Is the foot of the perpendicular inside the arc? (a x C).n >= 0 and
  // (C x b).n >= 0 — both cross products are parallel to n, so a dot suffices.
  const acn = (seg.ay * uz - seg.az * uy) * seg.nx
    + (seg.az * ux - seg.ax * uz) * seg.ny
    + (seg.ax * uy - seg.ay * ux) * seg.nz;
  const cbn = (uy * seg.bz - uz * seg.by) * seg.nx
    + (uz * seg.bx - ux * seg.bz) * seg.ny
    + (ux * seg.by - uy * seg.bx) * seg.nz;
  if (acn < 0 || cbn < 0) return endpointKm;

  return EARTH_RADIUS_KM * Math.asin(clamp(Math.abs(s), 0, 1));
}

/**
 * Full nearest-point answer for one segment (public / non-hot path).
 *
 * `t` is recovered from the *along-track angle* rather than from Pythagoras on
 * chord lengths: `atan2` keeps the sign, so a point that projects behind `a`
 * clamps to 0 instead of aliasing onto a positive parameter.
 */
function nearestOnSegment(seg: Segment, p: Position): { distanceKm: number; t: number } {
  const P = toVec3(p);
  if (seg.nLen < 1e-12) return { distanceKm: haversineKm(seg.a, p), t: 0 };

  const nux = seg.nx / seg.nLen, nuy = seg.ny / seg.nLen, nuz = seg.nz / seg.nLen;
  const s = P.x * nux + P.y * nuy + P.z * nuz;
  const cx = P.x - s * nux, cy = P.y - s * nuy, cz = P.z - s * nuz;
  const cLen = Math.hypot(cx, cy, cz);
  if (cLen < 1e-12) return { distanceKm: haversineKm(seg.a, p), t: 0 };
  const ux = cx / cLen, uy = cy / cLen, uz = cz / cLen;

  // Signed angle a -> C, and the (always positive) angle a -> b.
  const acx = seg.ay * uz - seg.az * uy;
  const acy = seg.az * ux - seg.ax * uz;
  const acz = seg.ax * uy - seg.ay * ux;
  const angleAC = Math.atan2(acx * nux + acy * nuy + acz * nuz,
    seg.ax * ux + seg.ay * uy + seg.az * uz);
  const angleAB = Math.atan2(seg.nLen,
    seg.ax * seg.bx + seg.ay * seg.by + seg.az * seg.bz);

  const raw = angleAB > 1e-12 ? angleAC / angleAB : 0;
  if (raw >= 0 && raw <= 1) {
    return { distanceKm: EARTH_RADIUS_KM * Math.asin(clamp(Math.abs(s), 0, 1)), t: raw };
  }
  const dA = haversineKm(seg.a, p);
  const dB = haversineKm(seg.b, p);
  return dA <= dB ? { distanceKm: dA, t: 0 } : { distanceKm: dB, t: 1 };
}

export function nearestPointOnSegment(a: Position, b: Position, p: Position): NearestPoint {
  const seg = buildSegments([a, b], false)[0];
  if (seg === undefined) {
    return { point: [a[0], a[1]], distanceKm: haversineKm(a, p), segmentIndex: 0, t: 0 };
  }
  const { distanceKm, t } = nearestOnSegment(seg, p);
  return { point: interpolate(a, b, t), distanceKm, segmentIndex: 0, t };
}

/**
 * Spatial index over a polyline for repeated nearest-distance queries.
 *
 * The grading loop is O(truthSamples * drawnSegments). At realistic sizes
 * (~2000 x ~2000) the naive form costs well over 50 ms, so segments are bucketed
 * into a uniform lon/lat grid and queried with an expanding-rectangle search
 * that stops as soon as the unsearched region cannot beat the current best.
 * Below `MIN_SEGMENTS_FOR_GRID` the grid costs more than it saves.
 */
const MIN_SEGMENTS_FOR_GRID = 48;
const MAX_GRID_DIM = 64;

export interface PathIndex {
  readonly closed: boolean;
  readonly segmentCount: number;
  /** Distance in km from `p` to the nearest point ON the path (not a vertex). */
  nearestKm(p: Position): number;
  nearest(p: Position): NearestPoint;
}

class GriddedPathIndex implements PathIndex {
  readonly closed: boolean;
  private readonly segments: Segment[];
  private readonly cells: Map<number, Segment[]> | null;
  private readonly nx: number;
  private readonly ny: number;
  private readonly minLon: number;
  private readonly minLat: number;
  private readonly cellLon: number;
  private readonly cellLat: number;
  /** Smallest km-per-degree-of-longitude anywhere in the grid: a safe bound. */
  private readonly kmPerLonDeg: number;

  constructor(line: PositionList, closed: boolean) {
    this.closed = closed;
    this.segments = buildSegments(line, closed);

    const count = this.segments.length;
    if (count < MIN_SEGMENTS_FOR_GRID) {
      this.cells = null;
      this.nx = this.ny = 1;
      this.minLon = this.minLat = 0;
      this.cellLon = this.cellLat = 1;
      this.kmPerLonDeg = KM_PER_DEG_LAT;
      return;
    }

    let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
    for (const seg of this.segments) {
      if (seg.minLon < minLon) minLon = seg.minLon;
      if (seg.maxLon > maxLon) maxLon = seg.maxLon;
      if (seg.minLat < minLat) minLat = seg.minLat;
      if (seg.maxLat > maxLat) maxLat = seg.maxLat;
    }
    const dim = clamp(Math.ceil(Math.sqrt(count)), 1, MAX_GRID_DIM);
    this.nx = dim;
    this.ny = dim;
    this.minLon = minLon;
    this.minLat = minLat;
    this.cellLon = Math.max((maxLon - minLon) / dim, 1e-9);
    this.cellLat = Math.max((maxLat - minLat) / dim, 1e-9);
    const worstLat = clamp(Math.max(Math.abs(minLat), Math.abs(maxLat)), 0, 89.9);
    this.kmPerLonDeg = KM_PER_DEG_LAT * Math.cos(worstLat * DEG);

    const cells = new Map<number, Segment[]>();
    for (const seg of this.segments) {
      const x0 = this.cellX(seg.minLon), x1 = this.cellX(seg.maxLon);
      const y0 = this.cellY(seg.minLat), y1 = this.cellY(seg.maxLat);
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const key = y * this.nx + x;
          const bucket = cells.get(key);
          if (bucket === undefined) cells.set(key, [seg]);
          else bucket.push(seg);
        }
      }
    }
    this.cells = cells;
  }

  get segmentCount(): number {
    return this.segments.length;
  }

  private cellX(lon: number): number {
    return clamp(Math.floor((lon - this.minLon) / this.cellLon), 0, this.nx - 1);
  }

  private cellY(lat: number): number {
    return clamp(Math.floor((lat - this.minLat) / this.cellLat), 0, this.ny - 1);
  }

  nearestKm(p: Position): number {
    const segs = this.segments;
    if (segs.length === 0) return Number.POSITIVE_INFINITY;
    const P = toVec3(p);
    const cells = this.cells;
    if (cells === null) {
      let best = Number.POSITIVE_INFINITY;
      for (const seg of segs) {
        const d = segmentDistanceKm(seg, P.x, P.y, P.z);
        if (d < best) best = d;
      }
      return best;
    }

    const cx = this.cellX(p[0]);
    const cy = this.cellY(p[1]);
    let best = Number.POSITIVE_INFINITY;
    let px0 = 1, px1 = 0, py0 = 1, py1 = 0; // empty "previously searched" rect
    const maxR = Math.max(this.nx, this.ny);

    for (let r = 0; r <= maxR; r++) {
      const x0 = Math.max(0, cx - r), x1 = Math.min(this.nx - 1, cx + r);
      const y0 = Math.max(0, cy - r), y1 = Math.min(this.ny - 1, cy + r);
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          if (x >= px0 && x <= px1 && y >= py0 && y <= py1) continue; // already done
          const bucket = cells.get(y * this.nx + x);
          if (bucket === undefined) continue;
          for (const seg of bucket) {
            const d = segmentDistanceKm(seg, P.x, P.y, P.z);
            if (d < best) best = d;
          }
        }
      }
      px0 = x0; px1 = x1; py0 = y0; py1 = y1;

      // Lower bound on anything still unsearched. A side that has reached the
      // grid edge holds no segments at all, so it contributes nothing.
      let bound = Number.POSITIVE_INFINITY;
      if (x0 > 0) {
        bound = Math.min(bound, Math.max(0, p[0] - (this.minLon + x0 * this.cellLon)) * this.kmPerLonDeg);
      }
      if (x1 < this.nx - 1) {
        bound = Math.min(bound, Math.max(0, this.minLon + (x1 + 1) * this.cellLon - p[0]) * this.kmPerLonDeg);
      }
      if (y0 > 0) {
        bound = Math.min(bound, Math.max(0, p[1] - (this.minLat + y0 * this.cellLat)) * KM_PER_DEG_LAT);
      }
      if (y1 < this.ny - 1) {
        bound = Math.min(bound, Math.max(0, this.minLat + (y1 + 1) * this.cellLat - p[1]) * KM_PER_DEG_LAT);
      }
      if (best <= bound) break;
    }
    return best;
  }

  nearest(p: Position): NearestPoint {
    let best: NearestPoint = {
      point: [p[0], p[1]],
      distanceKm: Number.POSITIVE_INFINITY,
      segmentIndex: -1,
      t: 0,
    };
    for (const seg of this.segments) {
      const cand = nearestOnSegment(seg, p);
      if (cand.distanceKm < best.distanceKm) {
        best = {
          point: interpolate(seg.a, seg.b, cand.t),
          distanceKm: cand.distanceKm,
          segmentIndex: seg.index,
          t: cand.t,
        };
      }
    }
    return best;
  }
}

export function createPathIndex(line: PositionList, closed = false): PathIndex {
  return new GriddedPathIndex(line, closed);
}

/**
 * Perpendicular distance in km from `p` to the nearest point on `line`.
 * NOT the distance to the nearest vertex — see the module header for why.
 */
export function nearestPointOnPathKm(p: Position, line: PositionList, closed = false): number {
  return createPathIndex(line, closed).nearestKm(p);
}

/** As `nearestPointOnPathKm`, but also returns where on the path it landed. */
export function nearestPointOnPath(p: Position, line: PositionList, closed = false): NearestPoint {
  return new GriddedPathIndex(line, closed).nearest(p);
}

// ---------------------------------------------------------------------------
// Simplification
// ---------------------------------------------------------------------------

/**
 * Douglas-Peucker with a kilometre tolerance, for cheap rendering of huge
 * coastlines. Never used before grading — simplifying the truth would move it.
 */
export function simplify(line: PositionList, toleranceKm: number): Line {
  const n = line.length;
  if (n <= 2 || toleranceKm <= 0) return line.map((p) => [p[0], p[1]] as Position);

  const keep = new Array<boolean>(n).fill(false);
  keep[0] = true;
  keep[n - 1] = true;

  const stack: Array<[number, number]> = [[0, n - 1]];
  while (stack.length > 0) {
    const range = stack.pop();
    if (range === undefined) break;
    const [start, end] = range;
    if (end <= start + 1) continue;
    const a = posAt(line, start);
    const b = posAt(line, end);
    const seg = buildSegments([a, b], false)[0];
    let worst = -1;
    let worstIndex = -1;
    for (let i = start + 1; i < end; i++) {
      const p = posAt(line, i);
      const P = toVec3(p);
      const d = seg === undefined
        ? haversineKm(a, p)
        : segmentDistanceKm(seg, P.x, P.y, P.z);
      if (d > worst) {
        worst = d;
        worstIndex = i;
      }
    }
    if (worst > toleranceKm && worstIndex > start) {
      keep[worstIndex] = true;
      stack.push([start, worstIndex], [worstIndex, end]);
    }
  }

  const out: Line = [];
  for (let i = 0; i < n; i++) {
    if (keep[i] === true) {
      const p = posAt(line, i);
      out.push([p[0], p[1]]);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Bounding boxes and centroids
// ---------------------------------------------------------------------------

/** Anything we can extract coordinates from: our own lines, or GeoJSON. */
type CoordinateSource =
  | PositionList
  | { readonly type: string; readonly coordinates?: unknown; readonly geometry?: unknown; readonly features?: unknown; readonly geometries?: unknown };

function isPositionList(value: unknown): value is PositionList {
  if (!Array.isArray(value)) return false;
  if (value.length === 0) return true;
  const first: unknown = value[0];
  return Array.isArray(first) && typeof first[0] === 'number' && typeof first[1] === 'number';
}

function walkCoordinates(value: unknown, visit: (lon: number, lat: number) => void): void {
  if (Array.isArray(value)) {
    const first: unknown = value[0];
    if (typeof first === 'number' && typeof value[1] === 'number') {
      visit(first, value[1]);
      return;
    }
    for (const child of value) walkCoordinates(child, visit);
    return;
  }
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (obj['coordinates'] !== undefined) walkCoordinates(obj['coordinates'], visit);
    if (obj['geometry'] !== undefined) walkCoordinates(obj['geometry'], visit);
    if (Array.isArray(obj['geometries'])) walkCoordinates(obj['geometries'], visit);
    if (Array.isArray(obj['features'])) walkCoordinates(obj['features'], visit);
  }
}

/**
 * Bounding box of a line, ring, GeoJSON geometry, feature or collection.
 * Antimeridian-crossing geometry gets a bbox spanning the whole globe; that is
 * the same behaviour as d3 and turf, and it only ever makes tolerances larger.
 */
export function bboxOf(input: CoordinateSource): BBox {
  let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
  const visit = (lon: number, lat: number): void => {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  };
  if (isPositionList(input)) {
    for (const p of input) visit(p[0], p[1]);
  } else {
    walkCoordinates(input, visit);
  }
  if (!Number.isFinite(minLon)) return [0, 0, 0, 0];
  return [minLon, minLat, maxLon, maxLat];
}

/** Great-circle length of the bbox diagonal — our proxy for "how big is this". */
export function bboxDiagonalKm(bbox: BBox): number {
  return haversineKm([bbox[0], bbox[1]], [bbox[2], bbox[3]]);
}

/**
 * Unweighted 3-vector mean of the vertices, projected back to the sphere.
 * Vector-space averaging is what makes this correct across the antimeridian
 * (a naive mean of lon 179 and lon -179 gives 0, i.e. the wrong hemisphere).
 */
export function centroidOf(line: PositionList): Position {
  let x = 0, y = 0, z = 0, n = 0;
  for (const p of line) {
    const v = toVec3(p);
    x += v.x; y += v.y; z += v.z;
    n++;
  }
  if (n === 0) return [0, 0];
  if (Math.hypot(x, y, z) < 1e-12) return [posAt(line, 0)[0], posAt(line, 0)[1]];
  return vec3ToPosition(x / n, y / n, z / n);
}

// ---------------------------------------------------------------------------
// GeoJSON coordinate conversion
// ---------------------------------------------------------------------------

/** Narrow raw GeoJSON coordinates to our 2D `Line`, dropping any elevation. */
export function lineFromGeoJson(coordinates: ReadonlyArray<readonly number[]>): Line {
  const out: Line = [];
  for (const c of coordinates) {
    const lon = c[0];
    const lat = c[1];
    if (typeof lon === 'number' && typeof lat === 'number') out.push([lon, lat]);
  }
  return out;
}

/**
 * As `lineFromGeoJson`, but drops the repeated closing vertex GeoJSON requires
 * on rings — our `Ring` convention is first !== last (see types.ts).
 */
export function ringFromGeoJson(coordinates: ReadonlyArray<readonly number[]>): Ring {
  const ring = lineFromGeoJson(coordinates);
  const n = ring.length;
  if (n > 1) {
    const first = posAt(ring, 0);
    const last = posAt(ring, n - 1);
    if (first[0] === last[0] && first[1] === last[1]) ring.pop();
  }
  return ring;
}
