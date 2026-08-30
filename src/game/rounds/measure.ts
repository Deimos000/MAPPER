/**
 * The handful of geometric predicates round generation needs that the geo layer
 * does not already provide. Everything here is pure and works in lon/lat degrees.
 *
 * These deliberately do NOT go through d3-geo or turf:
 *
 * - `d3.geoArea` and `d3.geoContains` interpret a polygon by *winding order*, so
 *   a ring wound the "wrong" way is read as the whole sphere minus the ring.
 *   Measured against the shipped 50m topology that silently reports a 5-vertex
 *   islet as the largest polygon of Australia. Round curation picks subjects by
 *   area, so a winding-sensitive area function is not usable here.
 * - `@turf/boolean-point-in-polygon` is planar and would need the same
 *   antimeridian handling we do below anyway.
 */

import type { BBox, Position, PositionList } from '@/geo/types';
import { EARTH_RADIUS_KM, haversineKm } from '@/geo';

const DEG = Math.PI / 180;
const FOUR_PI = 4 * Math.PI;

/** Shortest signed longitude delta, in degrees, wrapped into (-180, 180]. */
export function wrapLonDelta(delta: number): number {
  let d = delta;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
}

/**
 * Area of a closed ring in km^2, independent of winding direction.
 *
 * Spherical excess by the standard trapezoid sum. Two details matter for real
 * data: longitude steps use `wrapLonDelta`, so a ring that world-atlas cut at
 * the antimeridian (Russia) still sums correctly; and the result is folded to
 * `min(a, 4pi - a)`, which is what makes it winding-independent — a clockwise
 * ring reports the small side rather than "everything else on Earth". Every
 * country polygon is far smaller than a hemisphere, so the small side is always
 * the intended one.
 */
export function ringAreaKm2(ring: PositionList): number {
  const n = ring.length;
  if (n < 3) return 0;
  let total = 0;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    if (a === undefined || b === undefined) continue;
    total += wrapLonDelta(b[0] - a[0]) * DEG * (2 + Math.sin(a[1] * DEG) + Math.sin(b[1] * DEG));
  }
  let steradians = Math.abs(total / 2) % FOUR_PI;
  steradians = Math.min(steradians, FOUR_PI - steradians);
  return steradians * EARTH_RADIUS_KM * EARTH_RADIUS_KM;
}

/**
 * Even-odd ray cast in lon/lat.
 *
 * Longitudes are re-expressed relative to the ring's first vertex before the
 * test, so a ring that spans or touches the antimeridian is still a simple
 * planar polygon in that frame. At country scale the error from ignoring
 * great-circle curvature is far below the 50m data's own resolution, and this is
 * only ever used to answer "is this capital inside this outline".
 */
export function pointInRing(point: Position, ring: PositionList): boolean {
  const n = ring.length;
  if (n < 3) return false;
  const origin = ring[0];
  if (origin === undefined) return false;
  const x = origin[0] + wrapLonDelta(point[0] - origin[0]);
  const y = point[1];

  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const pi = ring[i];
    const pj = ring[j];
    if (pi === undefined || pj === undefined) continue;
    const xi = origin[0] + wrapLonDelta(pi[0] - origin[0]);
    const yi = pi[1];
    const xj = origin[0] + wrapLonDelta(pj[0] - origin[0]);
    const yj = pj[1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Path length divided by the straight-line distance between its ends.
 *
 * This is the "is there anything to draw here" test for MODE_BORDER. A colonial
 * survey border — Chad/Libya, Algeria/Niger, Egypt/Sudan — is a ruled line whose
 * sinuosity is 1.00 to three decimals: the player gets a perfect score for
 * connecting two dots, which is not a puzzle. Vertex count cannot substitute,
 * because the 50m simplification sprinkles vertices along straight lines too
 * (Chad/Libya carries 21 of them over 1051 km).
 *
 * Returns `Infinity` for a closed or near-closed path, which correctly reads as
 * "maximally not-straight".
 */
export function sinuosity(line: PositionList): number {
  const n = line.length;
  if (n < 2) return 0;
  const first = line[0];
  const last = line[n - 1];
  if (first === undefined || last === undefined) return 0;
  const chord = haversineKm(first, last);
  if (!(chord > 1)) return Number.POSITIVE_INFINITY;
  let path = 0;
  for (let i = 1; i < n; i++) {
    const a = line[i - 1];
    const b = line[i];
    if (a !== undefined && b !== undefined) path += haversineKm(a, b);
  }
  return path / chord;
}

/**
 * Up to `count` points spread evenly along a path by arc length.
 *
 * Used by the anti-leak check. Even spacing matters: sampling raw vertices would
 * concentrate the check wherever the source data happens to be dense (fjords,
 * river meanders) and skip the long straight stretches entirely.
 */
export function sampleAlong(line: PositionList, count: number, closed = false): Position[] {
  const n = line.length;
  if (n === 0 || count <= 0) return [];
  const first = line[0];
  if (first === undefined) return [];
  if (n === 1 || count === 1) return [[first[0], first[1]]];

  const lastIndex = closed ? n : n - 1;
  const lengths: number[] = [];
  let total = 0;
  for (let i = 0; i < lastIndex; i++) {
    const a = line[i];
    const b = line[(i + 1) % n];
    const d = a !== undefined && b !== undefined ? haversineKm(a, b) : 0;
    lengths.push(d);
    total += d;
  }
  if (!(total > 0)) return [[first[0], first[1]]];

  const out: Position[] = [];
  const step = total / (closed ? count : count - 1);
  let segment = 0;
  let consumed = 0;
  for (let k = 0; k < count; k++) {
    let target = k * step;
    if (target >= total) target = total;
    while (segment < lengths.length - 1 && consumed + (lengths[segment] ?? 0) < target) {
      consumed += lengths[segment] ?? 0;
      segment++;
    }
    const a = line[segment];
    const b = line[(segment + 1) % n];
    const segLen = lengths[segment] ?? 0;
    if (a === undefined || b === undefined) continue;
    const t = segLen > 0 ? Math.min(1, Math.max(0, (target - consumed) / segLen)) : 0;
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return out;
}

/** Every coordinate present and finite, and within the geographic domain. */
export function isSaneGeometry(line: PositionList): boolean {
  for (const p of line) {
    if (p === undefined) return false;
    const lon = p[0];
    const lat = p[1];
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return false;
    if (lat < -90.0001 || lat > 90.0001) return false;
    if (lon < -180.0001 || lon > 180.0001) return false;
  }
  return true;
}

/** Plain min/max bbox of a position list. Callers handle antimeridian framing. */
export function boundsOf(line: PositionList): BBox {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  for (const p of line) {
    if (p === undefined) continue;
    if (p[0] < minLon) minLon = p[0];
    if (p[0] > maxLon) maxLon = p[0];
    if (p[1] < minLat) minLat = p[1];
    if (p[1] > maxLat) maxLat = p[1];
  }
  if (!Number.isFinite(minLon)) return [0, 0, 0, 0];
  return [minLon, minLat, maxLon, maxLat];
}
