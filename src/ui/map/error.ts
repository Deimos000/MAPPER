/**
 * How wrong was the stroke, point by point.
 *
 * This is what turns a score into feedback. A number tells a player they were
 * 62% right; this tells them *where* — which half of the border they nailed and
 * which bay they cut across.
 *
 * It deliberately reuses `createPathIndex` from the geo layer, the same
 * nearest-point machinery `grade()` runs on. A second distance function here
 * would eventually disagree with the score printed next to it, and a picture
 * that contradicts the number is worse than no picture.
 */

import { createPathIndex } from '@/geo/geometry';
import type { Position, PositionList } from '@/geo/types';

/**
 * Error at which the colour ramp saturates, as a multiple of the round's own
 * tolerance.
 *
 * Two tolerances, because that is roughly where the grader's Gaussian has given
 * up: `exp(-(2)^2)` is 1.8% of a point. Beyond it the exact distance no longer
 * changes the score meaningfully, so the picture should stop changing too
 * rather than spending its whole dynamic range on how badly a stray tail missed.
 */
export const ERROR_SATURATION_TOLERANCES = 2;

export interface AttemptError {
  /** 0..1 per point, index-parallel to the input. 0 = on the truth. */
  normalised: number[];
  /** Nearest point on the truth for each input point. */
  nearest: Position[];
  /** Raw distances, so a caller can report kilometres rather than a colour. */
  distancesKm: number[];
}

/**
 * Measure an attempt against the truth.
 *
 * One-directional on purpose: this decorates the line the player drew, so it
 * answers "how far is each thing I drew from the truth". The other direction —
 * how much of the truth was missed — is what the animated truth line itself
 * shows, and what `Grade.coverage` reports.
 */
export function measureAttemptError(
  points: PositionList,
  truth: PositionList,
  truthClosed: boolean,
  toleranceKm: number,
): AttemptError {
  const normalised: number[] = [];
  const nearest: Position[] = [];
  const distancesKm: number[] = [];
  if (points.length === 0 || truth.length < 2) {
    return { normalised, nearest, distancesKm };
  }

  const index = createPathIndex(truth, truthClosed);
  const span = Math.max(1e-6, toleranceKm * ERROR_SATURATION_TOLERANCES);
  for (const p of points) {
    const hit = index.nearest(p);
    const t = hit.distanceKm / span;
    normalised.push(t < 0 ? 0 : t > 1 ? 1 : t);
    nearest.push(hit.point);
    distancesKm.push(hit.distanceKm);
  }
  return { normalised, nearest, distancesKm };
}

/**
 * Thin a list to at most `max` evenly spaced entries, keeping the ends.
 * Used for the error whiskers: one hairline per sample would be a solid block
 * of colour rather than a readable comb.
 */
export function everyNth<T>(items: readonly T[], max: number): T[] {
  const n = items.length;
  if (n <= max || max <= 0) return items.slice();
  const step = (n - 1) / (max - 1);
  const out: T[] = [];
  for (let i = 0; i < max; i++) {
    const item = items[Math.round(i * step)];
    if (item !== undefined) out.push(item);
  }
  return out;
}
