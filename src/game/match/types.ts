/**
 * The match model — SPEC 4.1.
 *
 * A `Round` is one question. A *match* is the frame around a run of them: how
 * many, of what, in what order, and what ends it. Three formats:
 *
 *   endless   what the game has always done. No end, no cost.
 *   fixed     a planned set — "2 border, 2 country, 2 river" — with a total and
 *             a finish line.
 *   survival  a health pool. Every round costs `100 - score`, so a perfect
 *             answer is free and a blank one is fatal from full health.
 *
 * ## The seed is the whole point
 *
 * Everything about which rounds a match deals is derived from `config.seed` and
 * nothing else (see `./plan`). Two people holding the same share code must get
 * the same subjects in the same order, and — this is the part that is easy to
 * get wrong — round N must not depend on how well anybody played round N-1. If
 * it did, the two players' matches would diverge the moment their scores did,
 * and the comparison the whole feature exists for would be a lie.
 *
 * The types in this file are frozen: SPEC 4.1 publishes them and the UI is
 * built against them. `MatchState.notices` is the one addition, and it is
 * optional precisely so that it cannot break anything reading the published
 * shape — see `./plan` for what puts a string in it.
 */

import type { Attempt, Difficulty, GameMode, Round } from '@/game/types';

export type MatchFormat = 'endless' | 'fixed' | 'survival';

export const MATCH_FORMATS: readonly MatchFormat[] = ['endless', 'fixed', 'survival'] as const;

export interface ModeQuota {
  mode: GameMode;
  count: number;
}

export interface MatchConfig {
  format: MatchFormat;
  difficulty: Difficulty;
  /**
   * 'fixed': the composition, e.g. 2 border + 2 country + 2 river.
   * 'endless'/'survival': which modes may appear (count ignored, must be >= 1).
   */
  quotas: ModeQuota[];
  /** 'survival' only. Each round costs (100 - score) HP. */
  startingHp: number;
  /** Interleave modes rather than playing them in blocks. */
  shuffle: boolean;
  /** The whole point of sharing: this makes the round sequence reproducible. */
  seed: string;
}

export interface MatchRoundResult {
  round: Round;
  attempt: Attempt;
  hpAfter: number | null;
}

export interface MatchState {
  config: MatchConfig;
  /** 0-based, which round we are on. */
  index: number;
  /** null for endless/survival. */
  total: number | null;
  results: MatchRoundResult[];
  /** null unless 'survival'. */
  hp: number | null;
  status: 'active' | 'complete' | 'dead';
  /**
   * Anything the planner had to change about the config to make it playable —
   * a quota capped because the dataset does not hold that many distinct
   * subjects, a mode dropped for having none at all.
   *
   * Optional so the published SPEC 4.1 shape is unchanged for anything that
   * does not care; present and empty on every match this module builds, so a
   * reader can treat it as a plain array. Never a reason to fail: a match that
   * cannot be dealt exactly as asked is still a match.
   */
  notices?: readonly string[];
}

/** Modes the match may deal, in `GAME_MODES` order, deduplicated. */
export function quotaModes(config: MatchConfig): GameMode[] {
  const seen = new Set<GameMode>();
  const out: GameMode[] = [];
  for (const quota of config.quotas) {
    if (seen.has(quota.mode)) continue;
    seen.add(quota.mode);
    out.push(quota.mode);
  }
  return out;
}

/** The requested count for a mode; 0 when the mode is not in the match. */
export function quotaCount(config: MatchConfig, mode: GameMode): number {
  for (const quota of config.quotas) {
    if (quota.mode === mode) return Math.max(0, Math.floor(quota.count));
  }
  return 0;
}

export type { Difficulty, GameMode } from '@/game/types';
