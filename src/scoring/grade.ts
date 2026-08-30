/**
 * The grading engine (SPEC section 6).
 *
 * ## The formula
 *
 *   tol        = ctx.toleranceKm ?? clamp(0.04 * bboxDiagonalKm(truth), 15, 300)
 *   acc        = 1.48 * tol
 *   precision  = mean over DRAWN samples of exp(-(d(p, truth) / acc)^2)
 *   recall     = mean over TRUTH samples of exp(-(d(q, drawn) / acc)^2)
 *   coverage   = fraction of TRUTH samples with d(q, drawn) <= 2 * tol
 *   efficiency = min(1, 2 * truthLength / drawnLength)
 *   score      = 100 * harmonicMean(precision, recall) * coverage * efficiency
 *
 * ## Why this shape
 *
 * **Why two directions.** Each single direction is trivially cheatable.
 * Precision alone rewards drawing a 2 cm tick that happens to sit on the
 * border. Recall alone rewards scribbling over the entire map, since then
 * every part of the truth is near *something* you drew. A good score has to
 * require "everything I drew is on the border" AND "I drew the whole border" —
 * which is what a human means by getting it right.
 *
 * **Why the harmonic mean and not the arithmetic one.** SPEC section 6 says to
 * average the two directions; measurement says a plain average is too soft. A
 * scribble scores precision ~0.2 and recall ~1.0, and the arithmetic mean
 * launders that into 0.6 — a passing grade for random noise. The harmonic mean
 * (the F1 score, the standard way to combine precision and recall) collapses
 * toward the *worse* of the two, giving ~0.33 instead, while being
 * indistinguishable from the arithmetic mean whenever the two are balanced —
 * which they are for every honest attempt. Deliberate deviation from SPEC 6,
 * noted in SPEC "Deviations".
 *
 * **Why an efficiency term is needed at all.** This one is not obvious and
 * cost a rewrite to find. No purely pointwise metric can separate a trace from
 * a dense scribble *confined to the round's own region*: if you cover the
 * whole area in ink, recall and coverage are 1.0 for free, and precision stays
 * respectable simply because a good fraction of a small box is within
 * tolerance of the border crossing it. The information that actually
 * distinguishes the two is length — 60,000 km of ink is not a description of a
 * 400 km border. The allowance is generous (2x) so that a wobbly, hesitant but
 * honest stroke, which is legitimately longer than the truth, pays nothing.
 *
 * **Why a Gaussian and not a linear falloff.** exp(-(d/acc)^2) is flat near
 * zero, so sub-pixel jitter costs nothing (a linear metric would punish a
 * shaky hand for noise the player cannot even see), and it decays fast past
 * `acc`, so a wrong answer is unambiguously wrong. It is also bounded in
 * [0, 1], which keeps the product interpretable and monotonic in error.
 *
 * The exponent is still 2 after wave 4 went looking for a better shape. A
 * softer tail (exponent 1 to 1.75) buys nothing: it lifts a careless attempt
 * and a wrong one by the same proportion. A harder one (2.5 to 5) flattens the
 * top of the ladder but then cannot lift the careless end at all without
 * dragging 'Perfect' down onto merely-good drawings. Measured over that whole
 * family, plus a dead-band core and a pseudo-Huber linear tail, no shape fits
 * the SPEC 4.5 targets better than the plain Gaussian does at 1.48x width.
 *
 * **Why accuracy and coverage do not share one radius.** See
 * `ACCURACY_TOLERANCE_MULTIPLE`. Being forgiving about *how close* is a
 * judgement about hands; being forgiving about *whether you went there at all*
 * is a hole a scribble walks straight through. They are separate constants so
 * that one can be loosened without the other.
 *
 * **Why tolerance scales with the truth's bbox.** 20 km of error is excellent
 * on the Russia/China border and hopeless on the Belgium/Netherlands one. The
 * clamps stop the two extremes from becoming degenerate: without the floor,
 * a tiny border would demand super-human precision; without the ceiling, a
 * hemisphere-spanning border would accept anything.
 *
 * **Why coverage multiplies rather than adds.** Coverage is a gate, not a
 * bonus: a beautifully accurate trace of 20% of the border is 20% of an
 * answer. Recall already penalises the missing part softly; the coverage
 * factor makes a partial attempt unable to masquerade as a complete one.
 *
 * **Why nothing is compared index-to-index.** Every distance is
 * point-to-nearest-point-on-path. That single choice buys both invariances the
 * game needs for free: a closed country loop scores the same whichever vertex
 * the player started from, and an open border scores the same drawn either
 * direction. There is deliberately no alignment, no DTW and no assumption that
 * sample k of the stroke corresponds to sample k of the truth.
 *
 * Pure functions. No React, no DOM, no pixels — all of it in geographic space
 * so a score is independent of zoom, projection and screen size.
 */

import type { DrawnStroke, Grade, GradeContext, Line, Position, Ring } from '../geo/types';
import {
  bboxDiagonalKm,
  bboxOf,
  clamp,
  createPathIndex,
  densify,
  pathLengthKm,
} from '../geo/geometry';

/**
 * The round's error scale: a fraction of the truth's bbox diagonal. This is the
 * structural unit of the whole model — every other radius below is a multiple
 * of it — so it is deliberately NOT the knob that was moved to soften grading.
 */
export const TOLERANCE_FRACTION = 0.04;
export const MIN_TOLERANCE_KM = 15;
export const MAX_TOLERANCE_KM = 300;

/**
 * How far "close enough" actually reaches, as a multiple of the round's
 * tolerance. This is the honest-error knob, and the only one that was widened
 * to make grading less harsh (wave 4).
 *
 * It exists as a separate constant rather than as a bigger TOLERANCE_FRACTION
 * because the round tolerance also sets the COVERAGE gate and the sample
 * spacing, and those are anti-cheat structure, not opinions about how accurate
 * a human hand can be. Folding the two together is exactly how softening the
 * grade would also soften the guards: a wider coverage radius lets a partial
 * trace claim to have covered ground it never went near, and a scribble
 * benefits from that far more than an honest attempt does. Keeping the gate
 * pinned to the un-widened tolerance means every failure-mode case below scores
 * within a point or two of what it scored before this change.
 *
 * 1.48 was not chosen to make numbers land: the four SPEC 4.5 calibration
 * targets (6/10/13/25 km RMS -> 94/87/80/58) are, to within a point, exactly
 * what the EXISTING Gaussian produces at ~1.5x tolerance. Sweeping the falloff
 * shape as well — exponents from 1.0 to 5.0, a dead-band core, a pseudo-Huber
 * linear tail — fits the four bands no better at any width. The shape was
 * already right; only its width was mean.
 */
export const ACCURACY_TOLERANCE_MULTIPLE = 1.48;

/**
 * Multiple of the ROUND tolerance within which a truth sample counts as "traced
 * at all". Wider than the round tolerance on purpose: coverage answers "did you
 * go here?", not "how well?" — accuracy is already the Gaussian's job. Unchanged
 * in wave 4, and unchanged in absolute kilometres, which is what keeps the
 * partial-trace and tiny-tick guards at their original strictness.
 */
export const COVERAGE_TOLERANCE_MULTIPLE = 2;

/**
 * Sample spacing, as a fraction of the ROUND tolerance — not the wider accuracy
 * radius. Five samples per tolerance radius resolves the Gaussian's shoulder
 * without wasting work; coarser sampling lets a stroke skip across a tolerance
 * band undetected. Keeping it on the un-widened tolerance over-samples slightly,
 * which is the safe direction: sampling is a measurement, not a judgement, and
 * it must not get coarser just because the grader got kinder.
 */
const SAMPLES_PER_TOLERANCE = 5;

/** Upper bound on samples per side, so a pathological stroke cannot hang the UI. */
const MAX_SAMPLES = 2000;

/**
 * How many times longer than the truth a stroke may be before the efficiency
 * term starts biting. An honest but wobbly trace runs ~1.7x the truth's length,
 * so 2x costs a real attempt nothing while a scribble pays heavily.
 */
export const LENGTH_ALLOWANCE = 2;

/**
 * Score thresholds, highest first.
 *
 * The two top thresholds moved up in wave 4 (95 -> 97, 85 -> 90) for the
 * opposite of the reason the scores moved up: a word has to keep meaning the
 * same drawing. On the France/Germany round, 'Perfect' still means an error
 * under ~3.5 km and 'Excellent' still means under ~8 km — the same strokes that
 * earned those words before, now that the same strokes score higher.
 *
 * 'Good' deliberately stays at 70, and so does everything below it. That is the
 * one boundary the player was actually complaining about, so it is the one that
 * should get easier: 70 used to demand ~11 km of accuracy and now asks ~17 km.
 * It is also the boundary `STREAK_THRESHOLD` in the game store is aligned to,
 * and a streak the player can hold is the point of the change.
 *
 * The bands are no longer even widths. They cannot be: the score saturates near
 * 100, so the top third of the honest-error range is compressed into the top
 * ten points, and spacing the words evenly would hand out 'Perfect' for a
 * visibly wobbly line.
 */
const LABELS: ReadonlyArray<readonly [number, string]> = [
  [97, 'Perfect'],
  [90, 'Excellent'],
  [70, 'Good'],
  [50, 'Fair'],
  [30, 'Rough'],
  [0, 'Way off'],
];

export function labelFor(score: number): string {
  for (const entry of LABELS) {
    if (score >= entry[0]) return entry[1];
  }
  return 'Way off';
}

/** The per-round tolerance the grader will use if the caller does not supply one. */
export function toleranceForTruth(truth: Line | Ring): number {
  const diagonal = bboxDiagonalKm(bboxOf(truth));
  return clamp(TOLERANCE_FRACTION * diagonal, MIN_TOLERANCE_KM, MAX_TOLERANCE_KM);
}

/** Spacing that resolves `tol` without exceeding the sample budget. */
function spacingFor(lengthKm: number, toleranceKm: number): number {
  const ideal = toleranceKm / SAMPLES_PER_TOLERANCE;
  const budgetLimited = lengthKm / MAX_SAMPLES;
  return Math.max(ideal, budgetLimited, 1e-6);
}

function gaussianMean(distances: number[], toleranceKm: number): number {
  if (distances.length === 0) return 0;
  let total = 0;
  for (const d of distances) {
    const r = d / toleranceKm;
    total += Math.exp(-(r * r));
  }
  return total / distances.length;
}

/** Everything the grader computed, for debug overlays and tuning. */
export interface GradeDetail extends Grade {
  /** The round's error scale. Sets the coverage gate and the sample spacing. */
  toleranceKm: number;
  /** The Gaussian's radius: how far "close enough" reaches. Always the wider of the two. */
  accuracyKm: number;
  precision: number;
  recall: number;
  /** Harmonic mean of precision and recall (F1). */
  balance: number;
  /** Length penalty for over-drawing: 1 unless the stroke is very long. */
  efficiency: number;
  /** Mean distance from each drawn sample to the truth. */
  precisionMeanKm: number;
  /** Mean distance from each truth sample to the stroke. */
  recallMeanKm: number;
  drawnSamples: number;
  truthSamples: number;
}

/**
 * Compare a hand-drawn stroke against the true geometry.
 *
 * `truth` is an open `Line` for MODE_BORDER and MODE_RIVER, and a closed `Ring`
 * for MODE_COUNTRY. Set `ctx.closed` to say which; it defaults to the stroke's
 * own `closed` flag, which is what the drawing surface already tracks.
 */
export function gradeDetailed(
  drawn: DrawnStroke,
  truth: Line | Ring,
  ctx: GradeContext = {},
): GradeDetail {
  const toleranceKm = ctx.toleranceKm ?? toleranceForTruth(truth);
  const truthClosed = ctx.closed ?? drawn.closed;
  const drawnClosed = drawn.closed;

  const empty = (): GradeDetail => {
    // No usable stroke. Reporting 0 km of error alongside a 0 score would read
    // as a bug in the UI, so the error is reported as the size of the round —
    // the largest error this round can meaningfully have.
    const worst = bboxDiagonalKm(bboxOf(truth));
    return {
      score: 0, meanErrorKm: worst, maxErrorKm: worst, coverage: 0, label: labelFor(0),
      toleranceKm, accuracyKm: ACCURACY_TOLERANCE_MULTIPLE * toleranceKm,
      precision: 0, recall: 0, balance: 0, efficiency: 1,
      precisionMeanKm: worst, recallMeanKm: worst, drawnSamples: 0, truthSamples: 0,
    };
  };

  if (drawn.points.length < 2 || truth.length < 2) return empty();

  const truthLengthKm = pathLengthKm(truth, truthClosed);
  const drawnLengthKm = pathLengthKm(drawn.points, drawnClosed);
  if (!(truthLengthKm > 0)) return empty();

  const truthSamples = densify(truth, spacingFor(truthLengthKm, toleranceKm), truthClosed);
  const drawnSamples = drawnLengthKm > 0
    ? densify(drawn.points, spacingFor(drawnLengthKm, toleranceKm), drawnClosed)
    : drawn.points.map((p): Position => [p[0], p[1]]);

  const truthIndex = createPathIndex(truth, truthClosed);
  const drawnIndex = createPathIndex(drawn.points, drawnClosed);

  // Precision: is everything the player drew near the truth?
  const precisionDistances: number[] = [];
  for (const p of drawnSamples) precisionDistances.push(truthIndex.nearestKm(p));

  // Recall: is every part of the truth near something the player drew?
  const recallDistances: number[] = [];
  for (const q of truthSamples) recallDistances.push(drawnIndex.nearestKm(q));

  const accuracyKm = ACCURACY_TOLERANCE_MULTIPLE * toleranceKm;
  const precision = gaussianMean(precisionDistances, accuracyKm);
  const recall = gaussianMean(recallDistances, accuracyKm);

  const coverageLimit = COVERAGE_TOLERANCE_MULTIPLE * toleranceKm;
  let covered = 0;
  for (const d of recallDistances) if (d <= coverageLimit) covered++;
  const coverage = recallDistances.length === 0 ? 0 : covered / recallDistances.length;

  // Harmonic mean (F1). Zero if either direction is zero, which is correct:
  // no amount of coverage rescues ink that is nowhere near the border, and no
  // amount of accuracy rescues a border you never went near.
  const balance = precision + recall > 0
    ? (2 * precision * recall) / (precision + recall)
    : 0;

  const efficiency = drawnLengthKm > 0
    ? clamp((LENGTH_ALLOWANCE * truthLengthKm) / drawnLengthKm, 0, 1)
    : 1;

  const rawScore = 100 * balance * coverage * efficiency;
  const score = clamp(Math.round(rawScore), 0, 100);

  let sum = 0;
  let max = 0;
  for (const d of precisionDistances) { sum += d; if (d > max) max = d; }
  for (const d of recallDistances) { sum += d; if (d > max) max = d; }
  const count = precisionDistances.length + recallDistances.length;

  const mean = (xs: number[]): number => {
    if (xs.length === 0) return 0;
    let t = 0;
    for (const x of xs) t += x;
    return t / xs.length;
  };

  return {
    score,
    meanErrorKm: count === 0 ? 0 : sum / count,
    maxErrorKm: max,
    coverage,
    label: labelFor(score),
    toleranceKm,
    accuracyKm,
    precision,
    recall,
    balance,
    efficiency,
    precisionMeanKm: mean(precisionDistances),
    recallMeanKm: mean(recallDistances),
    drawnSamples: drawnSamples.length,
    truthSamples: truthSamples.length,
  };
}

/** The SPEC section 6 entry point. See `gradeDetailed` for the extra diagnostics. */
export function grade(drawn: DrawnStroke, truth: Line | Ring, ctx: GradeContext = {}): Grade {
  const detail = gradeDetailed(drawn, truth, ctx);
  return {
    score: detail.score,
    meanErrorKm: detail.meanErrorKm,
    maxErrorKm: detail.maxErrorKm,
    coverage: detail.coverage,
    label: detail.label,
  };
}
