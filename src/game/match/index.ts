/**
 * The match layer — SPEC 4.1. The UI imports from here.
 *
 * `types` is the frozen contract, `plan` turns a config into a reproducible
 * sequence of rounds, and `state` is the HP-and-endings arithmetic. The store
 * wires the three together; nothing in here touches React, the DOM or a
 * network.
 */

export {
  MATCH_FORMATS,
  quotaCount,
  quotaModes,
  type MatchConfig,
  type MatchFormat,
  type MatchRoundResult,
  type MatchState,
  type ModeQuota,
} from './types';

export { planMatch, type MatchPlan, type PlanEntry } from './plan';

export {
  advanceMatch,
  hpCost,
  matchSummary,
  matchTotalScore,
  startMatchState,
} from './state';
