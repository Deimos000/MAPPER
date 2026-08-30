/**
 * The shape of the "what shall we play" form, and the one function that turns
 * it into a `MatchConfig`.
 *
 * ## Why this is not just a `MatchConfig` in a `useState`
 *
 * `MatchConfig.quotas` is a list of the modes that are IN the match. A form
 * cannot hold its state that way: unticking "Rivers" would throw away the
 * river count the player had set, so re-ticking it would silently give them a
 * different match from the one they had a moment ago. `SetupState` therefore
 * keeps a count for every mode and a separate set of selected modes, and
 * `toMatchConfig` projects the two together at the moment the player commits.
 *
 * The other reason is that `count` is meaningless for endless and survival
 * (SPEC 4.1: "count ignored, must be >= 1"). Keeping the player's fixed-format
 * counts alive while they look at the survival options — and putting them back
 * untouched when they switch back — is only possible if the form's state is
 * wider than the config's.
 *
 * Everything here is pure and has no React import, because these are the rules
 * of the game's configuration and they are worth testing without a DOM.
 */

import { GAME_MODES, type Difficulty, type GameMode } from '@/game/types';
import { quotaCount, quotaModes } from '@/game/match';
import type { MatchConfig, MatchFormat, ModeQuota } from '@/game/match';
import { CROCKFORD_ALPHABET, MAX_HP, MIN_HP, SEED_LENGTH, quantiseHp } from '@/game/share';

export { MATCH_FORMATS } from '@/game/match';

/** Per-mode round counts a player may pick in a fixed match. */
export const MIN_COUNT = 1;
export const MAX_COUNT = 10;

/**
 * The HP presets.
 *
 * Every value is on the share codec's own grid (`MIN_HP`..`MAX_HP` in steps of
 * `HP_STEP`), so a chosen preset survives a round trip through a code exactly
 * as chosen — a preset the encoder had to quantise would mean the friend
 * playing the code started on a different amount of health.
 *
 * The spacing is calibrated against the retuned grader: a decent attempt now
 * scores ~85 and so costs ~15, which makes these roughly a short (3-4 round),
 * a standard (~7 round) and a long (~13 round) run.
 */
export const HP_CHOICES: readonly number[] = [50, 100, 200] as const;
export const DEFAULT_HP = 100;

export interface SetupState {
  format: MatchFormat;
  difficulty: Difficulty;
  /** Which modes may appear. Never empty — see `toggleMode`. */
  modes: readonly GameMode[];
  /** Kept for every mode, used only by 'fixed'. See the module docblock. */
  counts: Readonly<Record<GameMode, number>>;
  startingHp: number;
  shuffle: boolean;
}

/**
 * The one-tap default: the user asked for "2 of each of the selected modes" in
 * so many words, so that is what the Play button does if they touch nothing.
 */
export const DEFAULT_SETUP: SetupState = {
  format: 'fixed',
  difficulty: 'medium',
  modes: GAME_MODES,
  counts: { border: 2, country: 2, river: 2 },
  startingHp: DEFAULT_HP,
  shuffle: true,
};

export const MODE_LABELS: Readonly<Record<GameMode, string>> = {
  border: 'Borders',
  country: 'Countries',
  river: 'Rivers',
};

/** Singular, for a sentence like "2 border, 2 country". */
export const MODE_NOUNS: Readonly<Record<GameMode, string>> = {
  border: 'border',
  country: 'country',
  river: 'river',
};

export const FORMAT_LABELS: Readonly<Record<MatchFormat, string>> = {
  endless: 'Endless',
  fixed: 'Fixed',
  survival: 'Survival',
};

export const FORMAT_BLURBS: Readonly<Record<MatchFormat, string>> = {
  endless: 'Rounds keep coming until you stop.',
  fixed: 'A set number of rounds, then a final score.',
  survival: 'Every point you drop costs you health. Run out and it is over.',
};

export const DIFFICULTY_LABELS: Readonly<Record<Difficulty, string>> = {
  easy: 'Easy',
  medium: 'Medium',
  hard: 'Hard',
};

/** Snap a health pool onto the codec's grid, so a preset survives a code. */
export function clampHp(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_HP;
  return quantiseHp(Math.min(MAX_HP, Math.max(MIN_HP, value)));
}

function clampCount(value: number): number {
  if (!Number.isFinite(value)) return MIN_COUNT;
  return Math.min(MAX_COUNT, Math.max(MIN_COUNT, Math.round(value)));
}

/**
 * Add or remove a mode, keeping at least one.
 *
 * A match with no modes cannot generate a round, so the last selected chip
 * simply refuses to turn itself off. Silently ignoring the tap is better than
 * letting the player build an unplayable match and only finding out when Play
 * fails — and better than a disabled chip, which reads as "broken" rather than
 * "already the answer".
 */
export function toggleMode(setup: SetupState, mode: GameMode): SetupState {
  const selected = setup.modes.includes(mode);
  if (selected && setup.modes.length === 1) return setup;
  const modes = selected
    ? setup.modes.filter((m) => m !== mode)
    : GAME_MODES.filter((m) => m === mode || setup.modes.includes(m));
  return { ...setup, modes };
}

export function setCount(setup: SetupState, mode: GameMode, count: number): SetupState {
  return { ...setup, counts: { ...setup.counts, [mode]: clampCount(count) } };
}

/** Total rounds a fixed match will run; `null` when the format has no end. */
export function totalRounds(setup: SetupState): number | null {
  if (setup.format !== 'fixed') return null;
  return setup.modes.reduce((sum, mode) => sum + clampCount(setup.counts[mode]), 0);
}

/**
 * Project the form onto the frozen `MatchConfig`.
 *
 * The `count: 1` for endless and survival is not a guess: SPEC 4.1 says the
 * count is ignored for those formats but must be >= 1, so a quota list built
 * from the player's fixed-format counts would encode numbers that mean nothing
 * — and would make two identical endless matches produce different share
 * codes.
 */
export function toMatchConfig(setup: SetupState, seed: string): MatchConfig {
  const quotas: ModeQuota[] = setup.modes.map((mode) => ({
    mode,
    count: setup.format === 'fixed' ? clampCount(setup.counts[mode]) : 1,
  }));
  return {
    format: setup.format,
    difficulty: setup.difficulty,
    quotas,
    startingHp: clampHp(setup.startingHp),
    shuffle: setup.shuffle,
    seed,
  };
}

/**
 * The inverse, for showing a decoded share code as a form the player can read.
 * Modes the code does not mention keep the default count so that switching the
 * decoded match to 'fixed' does not show a zero.
 */
export function fromMatchConfig(config: MatchConfig): SetupState {
  const counts: Record<GameMode, number> = { ...DEFAULT_SETUP.counts };
  const present = quotaModes(config);
  const modes = GAME_MODES.filter((mode) => present.includes(mode));
  if (config.format === 'fixed') {
    for (const mode of modes) counts[mode] = clampCount(quotaCount(config, mode));
  }
  return {
    format: config.format,
    difficulty: config.difficulty,
    // A config with no usable quota should still render as something; falling
    // back to every mode beats an empty chip row that looks like a bug.
    modes: modes.length > 0 ? modes : GAME_MODES,
    counts,
    startingHp: config.startingHp > 0 ? clampHp(config.startingHp) : DEFAULT_HP,
    shuffle: config.shuffle,
  };
}

/**
 * The line under the controls: "6 rounds · 2 border, 2 country, 2 river ·
 * medium". Written from the config rather than the form so the summary on the
 * home screen and the summary shown for somebody else's share code are
 * produced by the same code — if they could disagree, one of them would.
 */
export function describeConfig(config: MatchConfig): string {
  const parts: string[] = [];
  // `quotaModes` rather than the raw list: it deduplicates and puts the modes
  // in `GAME_MODES` order, which is the order the planner deals them in.
  const modes = quotaModes(config);

  if (config.format === 'fixed') {
    const total = modes.reduce((sum, mode) => sum + quotaCount(config, mode), 0);
    parts.push(total === 1 ? '1 round' : `${total} rounds`);
    parts.push(modes.map((mode) => `${quotaCount(config, mode)} ${MODE_NOUNS[mode]}`).join(', '));
  } else if (config.format === 'survival') {
    parts.push(`Survival · ${config.startingHp} HP`);
    parts.push(modes.map((mode) => MODE_NOUNS[mode]).join(', '));
  } else {
    parts.push('Endless');
    parts.push(modes.map((mode) => MODE_NOUNS[mode]).join(', '));
  }

  parts.push(config.difficulty);
  return parts.join(' · ');
}

/* ------------------------------------------------------------------ seeds - */

/**
 * The seed's alphabet and length come from the codec, not from a copy.
 *
 * `canonicaliseSeed` keeps a seed that is already `SEED_LENGTH` Crockford
 * characters VERBATIM and hashes anything else down to 25 bits. Minting seeds
 * in that exact shape is therefore what makes `decode(encode(config)).seed`
 * equal `config.seed` character for character — and a local copy of either
 * constant would silently stop being true the day the codec's bit budget
 * changed.
 */
const SEED_ALPHABET = CROCKFORD_ALPHABET;
export { SEED_LENGTH };

/** Random bytes from the platform, falling back to `Math.random`. */
function randomInts(count: number): number[] {
  const out: number[] = [];
  const crypto = typeof globalThis === 'object' ? globalThis.crypto : undefined;
  if (crypto !== undefined && typeof crypto.getRandomValues === 'function') {
    const bytes = crypto.getRandomValues(new Uint8Array(count));
    for (const byte of bytes) out.push(byte);
    return out;
  }
  for (let i = 0; i < count; i++) out.push(Math.floor(Math.random() * 256));
  return out;
}

/**
 * A fresh match seed.
 *
 * Deliberately NOT derived from the clock. Two friends who tap Play in the
 * same second should not get the same match by accident, and a seed that
 * encodes a timestamp leaks when the match was made into a code people paste
 * into public chats.
 */
export function newSeed(): string {
  return randomInts(SEED_LENGTH)
    .map((byte) => SEED_ALPHABET[byte % SEED_ALPHABET.length])
    .join('');
}
