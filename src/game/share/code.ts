/**
 * Share codes — SPEC 4.2.
 *
 * A share code is a `MatchConfig` that a person can read out over the phone.
 * That constraint, not the data, decides everything here: the config is packed
 * into 48 bits of deliberately chosen fields, checksummed, and rendered as
 * twelve Crockford base32 characters.
 *
 * ## The bit layout (version 1)
 *
 * ```
 *   bits  field
 *   ----  -------------------------------------------------------------------
 *      3  version            0..7. Read before anything else; a code from
 *                            another version still decodes, flagged stale.
 *      2  format             0 endless, 1 fixed, 2 survival, 3 reserved
 *      2  difficulty         0 easy, 1 medium, 2 hard, 3 reserved
 *      4  border quota       0 = mode absent, 1..15 = count
 *      4  country quota      "
 *      4  river quota        "
 *      3  startingHp         (n + 1) * 25 HP, so 25..200 in steps of 25
 *      1  shuffle
 *     25  seed               five Crockford characters, 5 bits each
 *     12  CRC-12             over the 48 bits above
 *   ----
 *     60  = exactly 12 characters, no padding wasted
 * ```
 *
 * ## Why these widths
 *
 * The quota is four bits per mode with zero meaning "not in this match", which
 * collapses two questions — *which* modes and *how many* of each — into one
 * field. Endless and survival ignore the count (SPEC 4.1) but it is still
 * encoded, so the round trip is exact for any config rather than exact only for
 * the configs the current UI happens to build.
 *
 * HP is quantised to 25 rather than carried exactly: a survival pool is a
 * difficulty dial, and 25 HP is a quarter of one bad round. Eight steps cost 3
 * bits; the same range at 1 HP resolution would cost 8 and push the code past
 * the length a person will retype. The UI's own presets (50 / 100 / 200) all
 * land exactly on a step.
 *
 * The seed is 25 bits — 33.5 million matches, which is far past the point where
 * two friends collide, and exactly five characters so that a seed can be read
 * straight out of the middle of a code. `canonicaliseSeed` is what makes that
 * safe for seeds that did not come from here.
 *
 * ## Version
 *
 * Identical rounds need an identical generator AND identical data. When either
 * changes, `SHARE_CODE_VERSION` is bumped and every code minted before it
 * becomes suspect — not unreadable. `decodeMatchCode` still returns the config
 * and sets `staleVersion`, so the UI can say "this code was made for an older
 * version; the rounds may differ" instead of either refusing it or pretending it
 * is fine. Do not remove that flag to make a test go green.
 */

import { GAME_MODES, type Difficulty, type GameMode } from '@/game/types';
import { hashSeed } from '@/game/random';
import { quotaCount, type MatchConfig, type MatchFormat, type ModeQuota } from '@/game/match';
import { BitReader, BitWriter, crc12, crc12Valid, CRC_WIDTH } from './bits';
import { BITS_PER_CHAR, bitsToChars, charsToBits, isCrockford, normaliseAlphabet } from './crockford';

/**
 * Bump when the generator or the shipped data changes such that the same seed
 * would deal different rounds.
 */
export const SHARE_CODE_VERSION = 1;

/** Human-facing prefix. Not part of the payload; accepted with or without. */
export const SHARE_CODE_PREFIX = 'CTG';

const VERSION_BITS = 3;
const FORMAT_BITS = 2;
const DIFFICULTY_BITS = 2;
const QUOTA_BITS = 4;
const HP_BITS = 3;
const SHUFFLE_BITS = 1;
const SEED_BITS = 25;

const PAYLOAD_BITS =
  VERSION_BITS +
  FORMAT_BITS +
  DIFFICULTY_BITS +
  QUOTA_BITS * GAME_MODES.length +
  HP_BITS +
  SHUFFLE_BITS +
  SEED_BITS;

/** 60 bits, twelve characters, grouped in threes for reading aloud. */
export const CODE_CHARS = (PAYLOAD_BITS + CRC_WIDTH) / BITS_PER_CHAR;
const GROUP_SIZE = 4;

/** Largest count a quota can carry; 0 means the mode is not in the match. */
export const MAX_QUOTA_COUNT = (1 << QUOTA_BITS) - 1;

export const HP_STEP = 25;
export const MIN_HP = HP_STEP;
export const MAX_HP = HP_STEP * (1 << HP_BITS);

/** Seed length in characters. Five characters = the 25 seed bits. */
export const SEED_LENGTH = SEED_BITS / BITS_PER_CHAR;

const FORMAT_CODES: readonly MatchFormat[] = ['endless', 'fixed', 'survival'] as const;
const DIFFICULTY_CODES: readonly Difficulty[] = ['easy', 'medium', 'hard'] as const;

export type DecodeResult =
  | { ok: true; config: MatchConfig; staleVersion: boolean }
  | { ok: false; reason: string };

/* ------------------------------------------------------- canonicalisation - */

/**
 * Snap a health pool to the encodable grid: multiples of 25, from 25 to 200.
 *
 * Exported because the difference between what a caller asked for and what the
 * code can carry has to be visible somewhere. A UI that offers a free-text HP
 * box should run it through this before showing the player a number.
 */
export function quantiseHp(hp: number): number {
  if (!Number.isFinite(hp)) return MAX_HP / 2;
  const steps = Math.min(1 << HP_BITS, Math.max(1, Math.round(hp / HP_STEP)));
  return steps * HP_STEP;
}

/**
 * A seed the code can carry: exactly five Crockford characters.
 *
 * A seed that already looks like one (case and separators aside) is kept
 * verbatim, which is what makes a code minted from `newMatchSeed()` round-trip
 * character for character. Anything else — a date string, a UUID, whatever a
 * caller invented — is HASHED down to 25 bits rather than truncated, so two
 * different long seeds do not collapse onto each other just because they share
 * a prefix.
 *
 * Idempotent by construction: the output is always five valid characters, and
 * feeding it back in returns it unchanged.
 */
export function canonicaliseSeed(seed: string): string {
  const cleaned = normaliseAlphabet(seed);
  if (cleaned.length === SEED_LENGTH && isCrockford(cleaned)) return cleaned;
  const value = hashSeed(seed) % 2 ** SEED_BITS;
  const writer = new BitWriter();
  writer.write(value, SEED_BITS);
  return bitsToChars(writer.toBits());
}

/**
 * The config a share code can actually express.
 *
 * `decodeMatchCode(encodeMatchCode(c)).config` deep-equals `canonicalise(c)`,
 * and `canonicalise` is idempotent — so for any config that came out of a
 * decode, or that a UI built from the documented ranges, the round trip is
 * exact. Stating it this way rather than claiming an unconditional round trip
 * is the honest version: 25 bits of seed cannot store an arbitrary string, and
 * a function that pretended otherwise would be lying in the one place where a
 * lie means two players silently play different games.
 *
 * Throws only for a config that describes no playable match at all (every quota
 * zero). That is a precondition failure, not a user error — SPEC 4.1 requires at
 * least one mode — and returning some invented default would hand the player a
 * code for a match nobody asked for.
 */
export function canonicaliseConfig(config: MatchConfig): MatchConfig {
  const quotas: ModeQuota[] = [];
  for (const mode of GAME_MODES) {
    const count = quotaCount(config, mode);
    if (count <= 0) continue;
    quotas.push({ mode, count: Math.min(count, MAX_QUOTA_COUNT) });
  }
  if (quotas.length === 0) {
    throw new RangeError('a match config must include at least one mode with count >= 1');
  }
  return {
    format: config.format,
    difficulty: config.difficulty,
    quotas,
    startingHp: quantiseHp(config.startingHp),
    shuffle: config.shuffle,
    seed: canonicaliseSeed(config.seed),
  };
}

/* -------------------------------------------------------------- encoding - */

export function encodeMatchCode(config: MatchConfig): string {
  const canonical = canonicaliseConfig(config);

  const format = FORMAT_CODES.indexOf(canonical.format);
  const difficulty = DIFFICULTY_CODES.indexOf(canonical.difficulty);
  if (format < 0) throw new RangeError(`unknown match format "${canonical.format}"`);
  if (difficulty < 0) throw new RangeError(`unknown difficulty "${canonical.difficulty}"`);

  const writer = new BitWriter();
  writer.write(SHARE_CODE_VERSION, VERSION_BITS);
  writer.write(format, FORMAT_BITS);
  writer.write(difficulty, DIFFICULTY_BITS);
  for (const mode of GAME_MODES) {
    writer.write(Math.min(quotaCount(canonical, mode), MAX_QUOTA_COUNT), QUOTA_BITS);
  }
  writer.write(canonical.startingHp / HP_STEP - 1, HP_BITS);
  writer.write(canonical.shuffle ? 1 : 0, SHUFFLE_BITS);
  const seedBits = charsToBits(canonical.seed);
  if (seedBits === null || seedBits.length !== SEED_BITS) {
    throw new RangeError(`seed "${canonical.seed}" is not ${SEED_LENGTH} base32 characters`);
  }
  for (const bit of seedBits) writer.write(bit, 1);

  const payload = writer.toBits();
  const check = crc12(payload);
  const checkWriter = new BitWriter();
  checkWriter.write(check, CRC_WIDTH);

  return group(bitsToChars([...payload, ...checkWriter.toBits()]));
}

/** `9F3K2M7Q4B8N` -> `CTG-9F3K-2M7Q-4B8N`. */
function group(payload: string): string {
  const parts: string[] = [SHARE_CODE_PREFIX];
  for (let i = 0; i < payload.length; i += GROUP_SIZE) {
    parts.push(payload.slice(i, i + GROUP_SIZE));
  }
  return parts.join('-');
}

/* -------------------------------------------------------------- decoding - */

export function decodeMatchCode(code: string): DecodeResult {
  if (typeof code !== 'string') return { ok: false, reason: 'That is not a share code.' };

  let text = normaliseAlphabet(code);
  if (text.startsWith(SHARE_CODE_PREFIX) && text.length === CODE_CHARS + SHARE_CODE_PREFIX.length) {
    text = text.slice(SHARE_CODE_PREFIX.length);
  }
  if (text.length === 0) return { ok: false, reason: 'Enter a share code.' };
  if (!isCrockford(text)) {
    return { ok: false, reason: 'That code contains a character share codes never use.' };
  }
  if (text.length !== CODE_CHARS) {
    return {
      ok: false,
      reason: `A share code is ${CODE_CHARS} characters; that one has ${text.length}.`,
    };
  }

  const bits = charsToBits(text);
  if (bits === null) return { ok: false, reason: 'That code could not be read.' };
  if (!crc12Valid(bits)) {
    // The single most important message in this file. A failed checksum almost
    // always means one mistyped character, and the player must retype rather
    // than be handed a different match that happens to be well-formed.
    return { ok: false, reason: 'That code has a typo in it — check it and try again.' };
  }

  const reader = new BitReader(bits.slice(0, PAYLOAD_BITS));
  const version = reader.read(VERSION_BITS);
  const formatCode = reader.read(FORMAT_BITS);
  const difficultyCode = reader.read(DIFFICULTY_BITS);

  const format = FORMAT_CODES[formatCode];
  const difficulty = DIFFICULTY_CODES[difficultyCode];
  if (format === undefined) {
    return { ok: false, reason: 'That code is for a match format this version does not have.' };
  }
  if (difficulty === undefined) {
    return { ok: false, reason: 'That code is for a difficulty this version does not have.' };
  }

  const quotas: ModeQuota[] = [];
  for (const mode of GAME_MODES) {
    const count = reader.read(QUOTA_BITS);
    if (count > 0) quotas.push({ mode, count });
  }
  if (quotas.length === 0) {
    return { ok: false, reason: 'That code describes a match with no modes in it.' };
  }

  const startingHp = (reader.read(HP_BITS) + 1) * HP_STEP;
  const shuffle = reader.read(SHUFFLE_BITS) === 1;
  const seed = bitsToChars(readBits(reader, SEED_BITS));

  return {
    config: { format, difficulty, quotas, startingHp, shuffle, seed },
    // Never suppressed. A cross-version code decodes to a config we understand
    // and to rounds we cannot promise are the same ones the sender played.
    staleVersion: version !== SHARE_CODE_VERSION,
    ok: true,
  };
}

function readBits(reader: BitReader, count: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < count; i++) out.push(reader.read(1));
  return out;
}

/** Which mode is which in a code, for anything that wants to explain the layout. */
export function shareCodeLayout(): readonly { field: string; bits: number }[] {
  return [
    { field: 'version', bits: VERSION_BITS },
    { field: 'format', bits: FORMAT_BITS },
    { field: 'difficulty', bits: DIFFICULTY_BITS },
    ...GAME_MODES.map((mode: GameMode) => ({ field: `${mode} quota`, bits: QUOTA_BITS })),
    { field: 'startingHp', bits: HP_BITS },
    { field: 'shuffle', bits: SHUFFLE_BITS },
    { field: 'seed', bits: SEED_BITS },
    { field: 'crc12', bits: CRC_WIDTH },
  ];
}
