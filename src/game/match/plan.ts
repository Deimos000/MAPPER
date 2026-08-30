/**
 * Turning a `MatchConfig` into an actual sequence of rounds.
 *
 * ## The determinism contract
 *
 * Everything below is a pure function of `(config, data)`. `Math.random` does
 * not appear; every choice is drawn from `makeRng` over a string derived from
 * `config.seed`. Two people who type the same share code must be dealt the same
 * subjects in the same order, and the only way to be sure of that is for the
 * plan to be computable before a single round is played.
 *
 * Which is also the second half of the contract: **round N does not depend on
 * round N-1's outcome.** The plan is a function of the index alone. A player who
 * scores 3 and a player who scores 97 on round one are looking at the same round
 * two. Anything else — "avoid subjects you have already seen this session", say
 * — would couple the sequence to play and quietly desynchronise the two matches
 * the feature exists to compare.
 *
 * ## How a subject is chosen
 *
 * Per mode, the curated pool is shuffled once from `seed|subjects|<mode>` and
 * then consumed IN ORDER. That is deliberately not "draw a random subject per
 * round": a fresh draw repeats subjects inside a six-round match roughly a
 * quarter of the time at these pool sizes, and a match that asks you to draw
 * the Danube twice reads as broken. Walking a shuffled permutation cannot repeat
 * until the pool is exhausted, and it is still O(1) per index.
 *
 * ## When the dataset cannot honour the quota
 *
 * The match is CAPPED, never padded with repeats — see `notices`. Asking for 40
 * easy rivers when 28 exist yields a 28-round match and a line of text saying
 * so. The alternative, dealing the same river twice to fill the quota, produces
 * a match whose `total` is honest and whose content is not; capping produces the
 * reverse, and a total the player can see is the one they can act on. Nothing
 * here throws: a match that cannot be dealt exactly as asked is still a match,
 * and finding that out mid-run is precisely the failure this avoids.
 */

import { GAME_MODES, type GameMode, type Round } from '@/game/types';
import { makeRng } from '@/game/random';
import type { GameData } from '@/game/rounds';
import { buildRound, catalogueFor, subjectsFor, validateRound } from '@/game/rounds';
import type { Subject } from '@/game/rounds';
import { quotaCount, quotaModes, type MatchConfig } from './types';

/** One slot in the sequence, resolved before anything is played. */
export interface PlanEntry {
  index: number;
  mode: GameMode;
  /** The curated subject id, e.g. `border:DEU-FRA`. */
  subjectId: string;
  /** Position in this mode's shuffled order — where `roundAt` starts looking. */
  ordinal: number;
  /** Seed handed to the builder, and recorded on the resulting `Round`. */
  seed: string;
}

export interface MatchPlan {
  readonly config: MatchConfig;
  /** Number of rounds, or `null` when the format has no end. */
  readonly total: number | null;
  /** Modes that survived — a mode with an empty pool is dropped, with a notice. */
  readonly modes: readonly GameMode[];
  /** Human-readable changes the planner had to make. Empty when none. */
  readonly notices: readonly string[];
  /** What round `index` will be, or `null` past the end of a bounded match. */
  entryAt(index: number): PlanEntry | null;
  /** The built, validated round for `index`, or `null` if it cannot be dealt. */
  roundAt(index: number): Round | null;
}

/**
 * How far `roundAt` will walk past its planned subject before giving up.
 *
 * The audit gate proves every curated subject builds and validates, so this
 * should never advance even once. It exists because "should never" and "cannot"
 * are different things, and the failure it guards against — a match that dies on
 * round four because one subject went bad in a data rebuild — is far worse than
 * quietly dealing the next subject in the same deterministic order.
 */
const MAX_SUBJECT_WALK = 12;

export function planMatch(config: MatchConfig, data: GameData): MatchPlan {
  const catalogue = catalogueFor(data);
  const notices: string[] = [];

  const requested = quotaModes(config);
  const modes: GameMode[] = [];
  const orders = new Map<GameMode, Subject[]>();

  // GAME_MODES order rather than the quota list's order, so two configs whose
  // quotas were built in different orders plan identically.
  for (const mode of GAME_MODES) {
    if (!requested.includes(mode)) continue;
    // A zero count is only meaningful to 'fixed', where it says "none of these"
    // and the mode should not appear in the match at all. Endless and survival
    // ignore the count by definition (SPEC 4.1), so listing the mode is the
    // whole statement and a stray zero must not silently delete it.
    if (config.format === 'fixed' && quotaCount(config, mode) <= 0) continue;
    const pool = subjectsFor(catalogue, mode, config.difficulty);
    if (pool.length === 0) {
      notices.push(`No ${mode} rounds exist at ${config.difficulty}; that mode was dropped.`);
      continue;
    }
    modes.push(mode);
    orders.set(mode, makeRng(`${config.seed}|subjects|${mode}`).shuffled(pool));
  }

  if (modes.length === 0) {
    notices.push(`This dataset cannot deal any ${config.difficulty} round for the chosen modes.`);
  }

  const seedFor = (index: number): string => `${config.seed}#${index}`;

  const subjectAt = (mode: GameMode, ordinal: number): Subject | null => {
    const order = orders.get(mode);
    if (order === undefined || order.length === 0) return null;
    return order[ordinal % order.length] ?? null;
  };

  /* ------------------------------------------------------------- bounded - */

  let fixedEntries: PlanEntry[] | null = null;
  if (config.format === 'fixed') {
    const slots: GameMode[] = [];
    for (const mode of modes) {
      const order = orders.get(mode) ?? [];
      const asked = quotaCount(config, mode);
      const granted = Math.min(asked, order.length);
      if (granted < asked) {
        notices.push(
          `Asked for ${asked} ${mode} rounds but only ${order.length} distinct ${config.difficulty} ` +
            `${mode} subjects exist; the match was capped at ${granted}.`,
        );
      }
      for (let i = 0; i < granted; i++) slots.push(mode);
    }

    // Blocks by default; `shuffle` interleaves. The shuffle is over the whole
    // multiset of slots, so it can produce two borders in a row — an
    // "interleave" that guarantees alternation would be a fixed pattern, which
    // is not what a player means by shuffled.
    const sequence = config.shuffle ? makeRng(`${config.seed}|order`).shuffled(slots) : slots;

    const used = new Map<GameMode, number>();
    fixedEntries = sequence.map((mode, index) => {
      const ordinal = used.get(mode) ?? 0;
      used.set(mode, ordinal + 1);
      const subject = subjectAt(mode, ordinal);
      return {
        index,
        mode,
        subjectId: subject?.id ?? '',
        ordinal,
        seed: seedFor(index),
      };
    });
  }

  /* ----------------------------------------------------------- unbounded - */

  /**
   * Endless and survival deal in cycles of the selected modes: each cycle is a
   * permutation of every mode, so the composition stays balanced however long
   * the run goes, and no mode can vanish for twenty rounds the way independent
   * per-round draws allow. The cycle number is also exactly how many times the
   * mode has already appeared, which is what makes the subject O(1) rather than
   * a walk from index 0.
   */
  const cyclicEntry = (index: number): PlanEntry | null => {
    const width = modes.length;
    if (width === 0) return null;
    const cycle = Math.floor(index / width);
    const position = index % width;
    const cycleModes = config.shuffle
      ? makeRng(`${config.seed}|cycle|${cycle}`).shuffled(modes)
      : modes;
    const mode = cycleModes[position];
    if (mode === undefined) return null;
    const subject = subjectAt(mode, cycle);
    return { index, mode, subjectId: subject?.id ?? '', ordinal: cycle, seed: seedFor(index) };
  };

  const entryAt = (index: number): PlanEntry | null => {
    if (!Number.isInteger(index) || index < 0) return null;
    if (fixedEntries !== null) return fixedEntries[index] ?? null;
    return cyclicEntry(index);
  };

  const roundAt = (index: number): Round | null => {
    const entry = entryAt(index);
    if (entry === null) return null;
    const order = orders.get(entry.mode);
    if (order === undefined || order.length === 0) return null;
    for (let step = 0; step < Math.min(MAX_SUBJECT_WALK, order.length); step++) {
      const subject = order[(entry.ordinal + step) % order.length];
      if (subject === undefined) continue;
      const round = buildRound(subject, entry.seed, data, catalogue);
      if (round === null) continue;
      if (validateRound(round, data).length > 0) continue;
      return round;
    }
    return null;
  };

  return {
    config,
    total: fixedEntries === null ? null : fixedEntries.length,
    modes,
    notices,
    entryAt,
    roundAt,
  };
}
