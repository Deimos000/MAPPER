/**
 * "Is this point sitting on top of that geometry?" over a whole continent's
 * worth of coastline, fast enough to run on every generated round.
 *
 * WHY not `createPathIndex` from the geo layer: that one is exact and indexes a
 * SINGLE polyline. The questions asked here are about *sets* of lines — every
 * ring of every country a river passes through, every arc of the land
 * silhouette — where an exact answer is not needed and building one index per
 * ring would mean hundreds of indexes per round (Norway alone contributes
 * several hundred island rings).
 *
 * So: densify every line to a fixed spacing, bucket the resulting points into a
 * lon/lat grid, and answer nearest-vertex. The approximation is one-sided in the
 * direction that matters. A vertex-only answer can only ever OVERSTATE the
 * distance, and by at most half the spacing, so with a spacing well below the
 * leak threshold a genuine coincidence can never be missed — the check may only
 * ever be slightly too suspicious, which is the safe way for an anti-leak test
 * to be wrong.
 */

import type { Position, PositionList } from '@/geo/types';
import { haversineKm } from '@/geo';

/** Grid cell size in degrees. ~28 km of latitude; small enough to stay sparse. */
const CELL_DEG = 0.25;

/** Densification spacing. Half of this bounds the error of a nearest-vertex answer. */
export const PROXIMITY_SPACING_KM = 4;

function cellKey(cx: number, cy: number): number {
  // Longitudes span [-720, 720] cells and latitudes [-360, 360] at 0.25 degrees;
  // the offsets keep the key a small non-negative integer for Map hashing.
  return (cy + 512) * 4096 + (cx + 2048);
}

export class ProximityGrid {
  /** Flat [lon, lat, lon, lat, ...] per cell — one array instead of N tuples. */
  private readonly cells = new Map<number, number[]>();
  private empty = true;

  static fromLines(
    lines: Iterable<PositionList>,
    spacingKm: number = PROXIMITY_SPACING_KM,
  ): ProximityGrid {
    const grid = new ProximityGrid();
    for (const line of lines) grid.addLine(line, spacingKm);
    return grid;
  }

  get isEmpty(): boolean {
    return this.empty;
  }

  private addPoint(lon: number, lat: number): void {
    const key = cellKey(Math.floor(lon / CELL_DEG), Math.floor(lat / CELL_DEG));
    const bucket = this.cells.get(key);
    if (bucket === undefined) this.cells.set(key, [lon, lat]);
    else bucket.push(lon, lat);
    this.empty = false;
  }

  private addLine(line: PositionList, spacingKm: number): void {
    let previous: Position | undefined;
    for (const point of line) {
      if (point === undefined) continue;
      if (previous !== undefined) {
        const steps = Math.ceil(haversineKm(previous, point) / spacingKm);
        for (let s = 1; s < steps; s++) {
          const t = s / steps;
          this.addPoint(
            previous[0] + (point[0] - previous[0]) * t,
            previous[1] + (point[1] - previous[1]) * t,
          );
        }
      }
      this.addPoint(point[0], point[1]);
      previous = point;
    }
  }

  /**
   * Distance to the nearest indexed point, or `maxKm` if nothing is closer.
   * Only cells that could possibly hold something within `maxKm` are visited,
   * so the cost is independent of how big the indexed geometry is.
   */
  nearestKm(p: Position, maxKm: number): number {
    if (this.empty) return maxKm;
    // Degrees of longitude per km grows without bound at the poles; clamping the
    // latitude keeps the search window finite there instead of scanning the row.
    const latDeg = Math.min(Math.abs(p[1]), 80);
    const kmPerLonDeg = Math.max(111.19 * Math.cos((latDeg * Math.PI) / 180), 1);
    const spanX = Math.ceil(maxKm / kmPerLonDeg / CELL_DEG);
    const spanY = Math.ceil(maxKm / 111.19 / CELL_DEG);
    const cx = Math.floor(p[0] / CELL_DEG);
    const cy = Math.floor(p[1] / CELL_DEG);

    let best = maxKm;
    for (let y = cy - spanY; y <= cy + spanY; y++) {
      for (let x = cx - spanX; x <= cx + spanX; x++) {
        const bucket = this.cells.get(cellKey(x, y));
        if (bucket === undefined) continue;
        for (let i = 0; i < bucket.length; i += 2) {
          const lon = bucket[i];
          const lat = bucket[i + 1];
          if (lon === undefined || lat === undefined) continue;
          const d = haversineKm(p, [lon, lat]);
          if (d < best) best = d;
        }
      }
    }
    return best;
  }

  /** Fraction of `points` lying within `toleranceKm` of the indexed geometry. */
  coveredFraction(points: readonly Position[], toleranceKm: number): number {
    if (points.length === 0) return 0;
    let hits = 0;
    for (const p of points) {
      if (this.nearestKm(p, toleranceKm * 1.5) <= toleranceKm) hits++;
    }
    return hits / points.length;
  }
}
