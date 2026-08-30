/**
 * The match state machine, as pure functions.
 *
 * Deliberately outside the store. The HP arithmetic and the three end
 * conditions are the part of a match that is worth being certain about, and a
 * pure `(state, result) -> state` can be tested at the boundary — exactly 0 HP,
 * the last round of a fixed set, a result arriving after the match is over —
 * without a store, a scheduler or a dataset in the way.
 */

import type { Attempt, Round } from '@/game/types';
import type { MatchConfig, MatchRoundResult, MatchState } from './types';
import type { MatchPlan } from './plan';

/**
 * What a round costs in survival, per SPEC 4.1: `hp -= (100 - score)`.
 *
 * A perfect answer is free; a blank one costs a full 100. Clamped at zero
 * because a grade above 100 would otherwise HEAL the player, which nothing in
 * the scoring model intends.
 */
export function hpCost(score: number): number {
  return Math.max(0, 100 - score);
}

/** The state a freshly planned match starts in. */
export function startMatchState(config: MatchConfig, plan: MatchPlan): MatchState {
  return {
    config,
    index: 0,
    total: plan.total,
    results: [],
    hp: config.format === 'survival' ? Math.max(0, Math.round(config.startingHp)) : null,
    status: 'active',
    notices: plan.notices,
  };
}

/**
 * Fold one graded round into the match.
 *
 * Returns the state unchanged when the match is already over, so a grade that
 * arrives late — the scheduler firing after the player abandoned, a double
 * commit the phase table did not catch — cannot resurrect a dead match or push a
 * fixed one past its own total. That mirrors the store's phase table: an
 * interface that ignores a command it cannot honour beats one that corrupts
 * itself.
 *
 * HP is clamped at zero. SPEC 4.1's rule decides WHEN you die; how far past zero
 * the killing blow went is not a quantity the game has any use for, and a
 * negative number would reach the UI as an HP bar pointing backwards. The raw
 * subtraction is still recoverable from `results` if it is ever wanted.
 */
export function advanceMatch(state: MatchState, round: Round, attempt: Attempt): MatchState {
  if (state.status !== 'active') return state;

  const hpAfter = state.hp === null ? null : Math.max(0, state.hp - hpCost(attempt.grade.score));
  const result: MatchRoundResult = { round, attempt, hpAfter };
  const results = [...state.results, result];
  const index = state.index + 1;

  // Death first: running out of health on the final round of a fixed survival
  // set is a death, not a completion. Only one of the two can be shown, and
  // "you died" is the truer headline.
  const status: MatchState['status'] =
    hpAfter !== null && hpAfter <= 0
      ? 'dead'
      : state.total !== null && index >= state.total
        ? 'complete'
        : 'active';

  return { ...state, index, results, hp: hpAfter, status };
}

/** Total score across the rounds actually played. */
export function matchTotalScore(state: MatchState): number {
  return state.results.reduce((sum, result) => sum + result.attempt.grade.score, 0);
}

/**
 * The headline number. Survival is scored on rounds survived first and total
 * score only as a tie-break (SPEC 4.1); the other formats have no notion of
 * surviving, so their headline is the score.
 */
export function matchSummary(state: MatchState): {
  roundsPlayed: number;
  totalScore: number;
  meanScore: number;
  headline: string;
} {
  const roundsPlayed = state.results.length;
  const totalScore = matchTotalScore(state);
  const meanScore = roundsPlayed === 0 ? 0 : totalScore / roundsPlayed;
  const headline =
    state.config.format === 'survival'
      ? `${roundsPlayed} round${roundsPlayed === 1 ? '' : 's'} survived`
      : `${Math.round(totalScore)} points`;
  return { roundsPlayed, totalScore, meanScore, headline };
}
