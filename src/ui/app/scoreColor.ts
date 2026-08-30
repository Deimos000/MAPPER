/**
 * Which of the theme's three score colours a grade gets.
 *
 * The thresholds are the grader's own label bands (`labelFor` in
 * scoring/grade.ts), not fresh numbers: 70 is where a round starts counting as
 * "Good" and keeps the streak alive, 50 is where it stops being "Fair". If the
 * colour said one thing and the word next to it said another, the player would
 * believe the colour — so there is exactly one set of thresholds in the app.
 *
 * This is also the single place that names the theme lane's score colours, so
 * a rename over there is one edit here rather than a hunt.
 */

import { useMapPalette } from '@/ui/theme';
import type { MapPalette } from '@/ui/theme';

/** At or above this a round is "Good" and extends the streak. */
export const SCORE_GOOD = 70;
/** At or above this a round is at least "Fair". */
export const SCORE_MID = 50;

/**
 * The colour for a score, given an already-resolved palette.
 *
 * A results screen colours one row per round, and a hook cannot be called in a
 * loop — so the rule lives here as a plain function and `useScoreColor` is the
 * one-shot convenience over it. Two copies of the thresholds is exactly the
 * disagreement this file exists to prevent.
 */
export function scoreColorFrom(palette: MapPalette, score: number): string {
  if (score >= SCORE_GOOD) return palette.scoreGood;
  if (score >= SCORE_MID) return palette.scoreMid;
  return palette.scoreBad;
}

export function useScoreColor(score: number): string {
  return scoreColorFrom(useMapPalette(), score);
}
