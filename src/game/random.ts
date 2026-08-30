/**
 * Seeded pseudo-randomness for round generation.
 *
 * WHY this exists at all: `generateRound` is required to be a pure function of
 * (request, data). A daily challenge, a shared replay link and the audit test
 * all depend on "same seed + same data => byte-identical Round". `Math.random`
 * makes that impossible, so it is banned everywhere in the game lane; every
 * choice a generator makes is drawn from an `Rng` built from the round's seed
 * string.
 *
 * The generator is mulberry32: 32 bits of state, one multiply-xorshift round,
 * and a period of 2^32. That is far more than a round generator needs (it draws
 * a few dozen numbers per round) and it has the property that actually matters
 * here — it is a handful of integer operations with no platform-dependent
 * floating point, so the same seed produces the same stream in every JS engine
 * we might run in (browser, node, a future worker). Seeds are hashed with xmur3
 * so that adjacent human-readable seeds ("2026-08-29", "2026-08-30") land in
 * completely different parts of the state space instead of producing correlated
 * streams.
 */

/** Uniform random source. Deterministic for a given seed. */
export interface Rng {
  /** Uniform in [0, 1). */
  next(): number;
  /** Uniform integer in [0, maxExclusive); 0 when `maxExclusive` is not positive. */
  int(maxExclusive: number): number;
  /** Uniform element. Throws on an empty list rather than yielding `undefined`. */
  pick<T>(items: readonly T[]): T;
  /** Fisher-Yates shuffle into a NEW array; the input is never mutated. */
  shuffled<T>(items: readonly T[]): T[];
}

/**
 * xmur3 string hash -> 32-bit unsigned seed.
 *
 * A plain `charCodeAt` sum would map "abc" and "cba" to the same state and would
 * cluster consecutive date strings; xmur3 avalanches, which is the whole point
 * of hashing the seed rather than using it directly.
 */
export function hashSeed(seed: string): number {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^ (h >>> 16)) >>> 0;
}

export function makeRng(seed: string | number): Rng {
  let state = (typeof seed === 'number' ? seed : hashSeed(seed)) >>> 0;

  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const int = (maxExclusive: number): number => {
    if (!(maxExclusive > 0)) return 0;
    return Math.floor(next() * maxExclusive);
  };

  const pick = <T,>(items: readonly T[]): T => {
    const value = items[int(items.length)];
    if (value === undefined) {
      throw new RangeError('cannot pick from an empty list');
    }
    return value;
  };

  const shuffled = <T,>(items: readonly T[]): T[] => {
    const out = items.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = int(i + 1);
      const a = out[i];
      const b = out[j];
      // Guarded for `noUncheckedIndexedAccess`; both indices are in range.
      if (a !== undefined && b !== undefined) {
        out[i] = b;
        out[j] = a;
      }
    }
    return out;
  };

  return { next, int, pick, shuffled };
}

/**
 * A fresh seed for a round the caller did not ask to be reproducible.
 *
 * This is the ONE deliberately non-deterministic function in the lane, and it is
 * quarantined here so that `generateRound` itself stays pure: the seed is chosen
 * outside, recorded on the Round, and replaying it reproduces the round exactly.
 * The counter is needed because two rounds can be generated inside the same
 * millisecond, which would otherwise hand them the same seed.
 */
let seedCounter = 0;
export function nextSeed(): string {
  seedCounter = (seedCounter + 1) >>> 0;
  return `r${Date.now().toString(36)}-${seedCounter.toString(36)}`;
}
