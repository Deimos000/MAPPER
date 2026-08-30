/**
 * Share codes — SPEC 4.2.
 *
 * Three things are being proved, in descending order of how bad it is to get
 * them wrong:
 *
 *  1. A corrupted code is REJECTED, not silently decoded into a different
 *     match. Two friends who think they are playing the same rounds and are
 *     not is the worst outcome this feature can produce, and it is invisible.
 *  2. The round trip is exact, over randomised configs rather than a handful of
 *     hand-picked ones.
 *  3. A code from another version still decodes, and still says so.
 *
 * The corruption numbers below are MEASURED — the test exhausts every
 * single-character substitution and every transposition over a sample of codes
 * and prints the rate — rather than asserted from theory. The theory (a CRC of
 * degree 12 detects every burst of 12 bits or fewer, and one base32 character is
 * 5 bits) predicts 100% for both; the measurement is what confirms the
 * implementation matches the theory.
 */

import { describe, expect, it } from 'vitest';

import { GAME_MODES, type Difficulty, type GameMode } from '@/game/types';
import { makeRng } from '@/game/random';
import type { MatchConfig, MatchFormat, ModeQuota } from '@/game/match';
import { crc12, crc12Valid } from './bits';
import { CROCKFORD_ALPHABET, charsToBits, normaliseAlphabet } from './crockford';
import {
  canonicaliseConfig,
  canonicaliseSeed,
  CODE_CHARS,
  decodeMatchCode,
  encodeMatchCode,
  HP_STEP,
  MAX_HP,
  MAX_QUOTA_COUNT,
  quantiseHp,
  SEED_LENGTH,
  SHARE_CODE_VERSION,
  shareCodeLayout,
} from './code';

const FORMATS: readonly MatchFormat[] = ['endless', 'fixed', 'survival'] as const;
const DIFFICULTIES: readonly Difficulty[] = ['easy', 'medium', 'hard'] as const;

/** A randomised — but reproducible — config drawn only from the encodable ranges. */
function randomConfig(rng: ReturnType<typeof makeRng>): MatchConfig {
  const quotas: ModeQuota[] = [];
  for (const mode of GAME_MODES) {
    if (rng.next() < 0.35 && quotas.length < GAME_MODES.length - 1) continue;
    quotas.push({ mode, count: 1 + rng.int(MAX_QUOTA_COUNT) });
  }
  if (quotas.length === 0) quotas.push({ mode: 'border', count: 1 });
  let seed = '';
  for (let i = 0; i < SEED_LENGTH; i++) {
    seed += CROCKFORD_ALPHABET[rng.int(CROCKFORD_ALPHABET.length)] ?? '0';
  }
  return {
    format: FORMATS[rng.int(FORMATS.length)] ?? 'fixed',
    difficulty: DIFFICULTIES[rng.int(DIFFICULTIES.length)] ?? 'medium',
    quotas,
    startingHp: (1 + rng.int(MAX_HP / HP_STEP)) * HP_STEP,
    shuffle: rng.next() < 0.5,
    seed,
  };
}

/* -------------------------------------------------------------- the shape - */

describe('code shape', () => {
  it('is twelve payload characters in groups of four, behind a CTG prefix', () => {
    const code = encodeMatchCode(randomConfig(makeRng('shape')));
    expect(code).toMatch(/^CTG(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
    expect(code.replace(/-/g, '').length).toBe(CODE_CHARS + 3);
    // SPEC 4.2 asks for 14 payload characters or fewer.
    expect(CODE_CHARS).toBeLessThanOrEqual(14);
  });

  it('spends its 60 bits exactly as documented', () => {
    const total = shareCodeLayout().reduce((sum, field) => sum + field.bits, 0);
    expect(total).toBe(CODE_CHARS * 5);
    expect(total).toBe(60);
  });

  it('uses no character a reader can confuse for another', () => {
    for (const trap of ['I', 'L', 'O', 'U']) {
      expect(CROCKFORD_ALPHABET.includes(trap), trap).toBe(false);
    }
  });

  it('prints real codes for the report', () => {
    const examples: MatchConfig[] = [
      {
        format: 'fixed',
        difficulty: 'medium',
        quotas: GAME_MODES.map((mode) => ({ mode, count: 2 })),
        startingHp: 100,
        shuffle: true,
        seed: 'AB3K9',
      },
      {
        format: 'survival',
        difficulty: 'hard',
        quotas: [{ mode: 'border', count: 1 }],
        startingHp: 200,
        shuffle: false,
        seed: 'ZZ000',
      },
      {
        format: 'endless',
        difficulty: 'easy',
        quotas: GAME_MODES.map((mode) => ({ mode, count: 1 })),
        startingHp: 50,
        shuffle: true,
        seed: 'QW7RT',
      },
    ];
    const lines = examples.map((config) => `  ${encodeMatchCode(config)}   ${JSON.stringify(config)}`);
    // eslint-disable-next-line no-console
    console.log(['EXAMPLE SHARE CODES', ...lines].join('\n'));
    expect(new Set(lines).size).toBe(3);
  });
});

/* ------------------------------------------------------------ round trip - */

describe('round trip', () => {
  it('decodes back to the same config, over 500 randomised configs', () => {
    const rng = makeRng('roundtrip');
    for (let i = 0; i < 500; i++) {
      const config = randomConfig(rng);
      const result = decodeMatchCode(encodeMatchCode(config));
      expect(result.ok, `config ${i}`).toBe(true);
      if (!result.ok) continue;
      expect(result.config, `config ${i}`).toEqual(config);
      expect(result.staleVersion).toBe(false);
    }
  });

  it('is exact for any config once canonicalised, and canonicalising is idempotent', () => {
    const rng = makeRng('canon');
    for (let i = 0; i < 200; i++) {
      const config = randomConfig(rng);
      // Push it off the encodable grid the way a caller might.
      const messy: MatchConfig = {
        ...config,
        startingHp: config.startingHp + rng.int(12) - 6,
        seed: `${config.seed}-${i}-not-a-code`,
      };
      const canonical = canonicaliseConfig(messy);
      expect(canonicaliseConfig(canonical)).toEqual(canonical);
      const result = decodeMatchCode(encodeMatchCode(messy));
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(result.config).toEqual(canonical);
      // And the code is stable: re-encoding what came back gives the same code.
      expect(encodeMatchCode(result.config)).toBe(encodeMatchCode(messy));
    }
  });

  it('keeps a canonical seed character for character', () => {
    expect(canonicaliseSeed('AB3K9')).toBe('AB3K9');
    expect(canonicaliseSeed('ab3k9')).toBe('AB3K9');
    // Crockford aliases fold to their canonical character rather than failing.
    expect(canonicaliseSeed('ABIK9')).toBe('AB1K9');
    expect(canonicaliseSeed('ABOK9')).toBe('AB0K9');
    // Anything else is hashed, deterministically and to a valid seed.
    const hashed = canonicaliseSeed('2026-08-29 daily challenge');
    expect(hashed).toHaveLength(SEED_LENGTH);
    expect(canonicaliseSeed(hashed)).toBe(hashed);
    expect(canonicaliseSeed('2026-08-29 daily challenge')).toBe(hashed);
    expect(canonicaliseSeed('2026-08-30 daily challenge')).not.toBe(hashed);
  });

  it('quantises HP to documented 25-point steps', () => {
    expect(quantiseHp(100)).toBe(100);
    expect(quantiseHp(97)).toBe(100);
    expect(quantiseHp(113)).toBe(125);
    expect(quantiseHp(0)).toBe(25);
    expect(quantiseHp(-40)).toBe(25);
    expect(quantiseHp(10_000)).toBe(MAX_HP);
    for (const preset of [50, 100, 200]) expect(quantiseHp(preset)).toBe(preset);
  });

  it('refuses to mint a code for a match with no modes', () => {
    expect(() =>
      encodeMatchCode({
        format: 'fixed',
        difficulty: 'easy',
        quotas: [],
        startingHp: 100,
        shuffle: false,
        seed: 'AAAAA',
      }),
    ).toThrow(/at least one mode/);
  });
});

/* ------------------------------------------------------------- tolerance - */

describe('what a human can type', () => {
  const config: MatchConfig = {
    format: 'fixed',
    difficulty: 'medium',
    quotas: GAME_MODES.map((mode: GameMode) => ({ mode, count: 2 })),
    startingHp: 100,
    shuffle: true,
    seed: 'AB3K9',
  };
  const code = encodeMatchCode(config);
  const bare = code.replace(/-/g, '').slice(3);

  const variants: Record<string, string> = {
    'as minted': code,
    lowercase: code.toLowerCase(),
    'no dashes': code.replace(/-/g, ''),
    'no prefix': bare,
    'spaces instead of dashes': bare.replace(/(.{4})/g, '$1 ').trim(),
    'surrounding whitespace': `\n  ${code}\t`,
    'wrong grouping': `${bare.slice(0, 3)}-${bare.slice(3, 9)}-${bare.slice(9)}`,
  };

  for (const [name, text] of Object.entries(variants)) {
    it(`accepts it ${name}`, () => {
      const result = decodeMatchCode(text);
      expect(result.ok, `${name}: ${JSON.stringify(result)}`).toBe(true);
      if (result.ok) expect(result.config).toEqual(config);
    });
  }

  it('accepts the transcription aliases for I, L and O', () => {
    // Rebuild the code with every 1 typed as an l and every 0 typed as an O,
    // which is exactly what happens when somebody reads a code off a screen.
    const mistyped = bare.replace(/1/g, 'l').replace(/0/g, 'O');
    const result = decodeMatchCode(mistyped);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.config).toEqual(config);
  });

  it('rejects a U — it is not in the alphabet, so it is a mistake', () => {
    const result = decodeMatchCode(`U${bare.slice(1)}`);
    expect(result.ok).toBe(false);
  });

  it('explains a wrong length instead of guessing', () => {
    const short = decodeMatchCode(bare.slice(0, 8));
    expect(short.ok).toBe(false);
    if (!short.ok) expect(short.reason).toMatch(/characters/);
    expect(decodeMatchCode('').ok).toBe(false);
    expect(decodeMatchCode('   ').ok).toBe(false);
  });
});

/* ------------------------------------------------------------ corruption - */

describe('corruption is rejected, not decoded into a different game', () => {
  const rng = makeRng('corrupt');
  const codes: string[] = [];
  for (let i = 0; i < 200; i++) codes.push(encodeMatchCode(randomConfig(rng)));
  const payloads = codes.map((code) => normaliseAlphabet(code).slice(3));

  it('is a valid CRC codeword by construction', () => {
    for (const payload of payloads.slice(0, 20)) {
      const bits = charsToBits(payload);
      expect(bits).not.toBeNull();
      if (bits === null) continue;
      expect(crc12Valid(bits)).toBe(true);
      expect(crc12(bits.slice(0, 48))).toBe(
        bits.slice(48).reduce((value, bit) => (value << 1) | bit, 0),
      );
    }
  });

  it('rejects EVERY single-character substitution', () => {
    let tried = 0;
    let caught = 0;
    for (const payload of payloads) {
      for (let position = 0; position < payload.length; position++) {
        for (const replacement of CROCKFORD_ALPHABET) {
          if (payload[position] === replacement) continue;
          tried++;
          const mutated = payload.slice(0, position) + replacement + payload.slice(position + 1);
          if (!decodeMatchCode(mutated).ok) caught++;
        }
      }
    }
    // eslint-disable-next-line no-console
    console.log(
      `[share] single-character substitutions: ${caught}/${tried} rejected ` +
        `(${((100 * caught) / tried).toFixed(4)}%)`,
    );
    expect(tried).toBeGreaterThan(70_000);
    expect(caught).toBe(tried);
  });

  it('rejects EVERY transposition of two adjacent characters', () => {
    let tried = 0;
    let caught = 0;
    for (const payload of payloads) {
      for (let i = 0; i + 1 < payload.length; i++) {
        if (payload[i] === payload[i + 1]) continue;
        tried++;
        const mutated =
          payload.slice(0, i) + payload[i + 1] + payload[i] + payload.slice(i + 2);
        if (!decodeMatchCode(mutated).ok) caught++;
      }
    }
    // eslint-disable-next-line no-console
    console.log(
      `[share] adjacent transpositions: ${caught}/${tried} rejected ` +
        `(${((100 * caught) / tried).toFixed(4)}%)`,
    );
    expect(tried).toBeGreaterThan(1500);
    expect(caught).toBe(tried);
  });

  it('rejects nearly every transposition of two NON-adjacent characters', () => {
    let tried = 0;
    let caught = 0;
    for (const payload of payloads) {
      for (let i = 0; i < payload.length; i++) {
        for (let j = i + 2; j < payload.length; j++) {
          if (payload[i] === payload[j]) continue;
          tried++;
          const chars = payload.split('');
          const a = chars[i];
          const b = chars[j];
          if (a === undefined || b === undefined) continue;
          chars[i] = b;
          chars[j] = a;
          if (!decodeMatchCode(chars.join('')).ok) caught++;
        }
      }
    }
    const rate = (100 * caught) / tried;
    // eslint-disable-next-line no-console
    console.log(
      `[share] non-adjacent transpositions: ${caught}/${tried} rejected (${rate.toFixed(4)}%)`,
    );
    // No burst guarantee reaches this far apart, so this is the 1-in-4096
    // residual the CRC width buys. Stated as a floor rather than 100%.
    expect(rate).toBeGreaterThan(99.5);
  });

  it('rejects random garbage of the right length', () => {
    const noise = makeRng('noise');
    let caught = 0;
    const attempts = 20_000;
    for (let i = 0; i < attempts; i++) {
      let text = '';
      for (let c = 0; c < CODE_CHARS; c++) {
        text += CROCKFORD_ALPHABET[noise.int(CROCKFORD_ALPHABET.length)] ?? '0';
      }
      if (!decodeMatchCode(text).ok) caught++;
    }
    const rate = (100 * caught) / attempts;
    // eslint-disable-next-line no-console
    console.log(`[share] random 12-character strings: ${caught}/${attempts} rejected (${rate.toFixed(2)}%)`);
    // A random string passes the CRC 1 time in 4096; the reserved format and
    // difficulty values and the all-zero quota case reject a few more.
    expect(rate).toBeGreaterThan(99.9);
  });

  it('never decodes a corrupted code into a DIFFERENT valid config silently', () => {
    // The corruption tests above assert rejection; this one asserts the thing
    // that actually matters, which is that nothing gets through and quietly
    // means something else.
    const source = encodeMatchCode({
      format: 'fixed',
      difficulty: 'medium',
      quotas: GAME_MODES.map((mode: GameMode) => ({ mode, count: 2 })),
      startingHp: 100,
      shuffle: true,
      seed: 'AB3K9',
    });
    const truth = decodeMatchCode(source);
    expect(truth.ok).toBe(true);
    const payload = normaliseAlphabet(source).slice(3);
    for (let position = 0; position < payload.length; position++) {
      for (const replacement of CROCKFORD_ALPHABET) {
        if (payload[position] === replacement) continue;
        const result = decodeMatchCode(
          payload.slice(0, position) + replacement + payload.slice(position + 1),
        );
        expect(result.ok).toBe(false);
      }
    }
  });
});

/* --------------------------------------------------------------- version - */

describe('version', () => {
  /** Mint a code claiming a different generator version, CRC and all. */
  function codeForVersion(version: number, config: MatchConfig): string {
    const bits = charsToBits(normaliseAlphabet(encodeMatchCode(config)).slice(3));
    if (bits === null) throw new Error('unreadable code');
    const payload = bits.slice(0, 48);
    for (let i = 0; i < 3; i++) payload[i] = (version >>> (2 - i)) & 1;
    const check = crc12(payload);
    const checkBits: number[] = [];
    for (let i = 11; i >= 0; i--) checkBits.push((check >>> i) & 1);
    let text = '';
    const all = [...payload, ...checkBits];
    for (let i = 0; i < all.length; i += 5) {
      let value = 0;
      for (let b = 0; b < 5; b++) value = (value << 1) | (all[i + b] ?? 0);
      text += CROCKFORD_ALPHABET[value] ?? '0';
    }
    return text;
  }

  const config: MatchConfig = {
    format: 'fixed',
    difficulty: 'hard',
    quotas: [{ mode: 'river', count: 3 }],
    startingHp: 75,
    shuffle: false,
    seed: 'VER01',
  };

  it('flags a code from a different version instead of pretending it is safe', () => {
    for (const version of [0, 2, 5, 7]) {
      if (version === SHARE_CODE_VERSION) continue;
      const result = decodeMatchCode(codeForVersion(version, config));
      expect(result.ok, `v${version}`).toBe(true);
      if (!result.ok) continue;
      // Decoding still SUCCEEDS — the player can play the match — but the flag
      // is set so the UI can say the rounds may not be the sender's rounds.
      expect(result.staleVersion, `v${version}`).toBe(true);
      expect(result.config).toEqual(config);
    }
  });

  it('does not flag its own version', () => {
    const result = decodeMatchCode(codeForVersion(SHARE_CODE_VERSION, config));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.staleVersion).toBe(false);
  });
});
