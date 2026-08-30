import { describe, expect, it } from 'vitest';
import { hashSeed, makeRng, nextSeed } from './random';

describe('hashSeed', () => {
  it('avalanches: neighbouring seeds are unrelated', () => {
    const a = hashSeed('2026-08-29');
    const b = hashSeed('2026-08-30');
    expect(a).not.toBe(b);
    // A weak hash would leave the two within a few thousand of each other,
    // which is what makes consecutive daily seeds produce correlated streams.
    expect(Math.abs(a - b)).toBeGreaterThan(1_000_000);
  });

  it('is order sensitive', () => {
    expect(hashSeed('abc')).not.toBe(hashSeed('cba'));
  });

  it('returns a 32-bit unsigned integer', () => {
    for (const seed of ['', 'a', 'a longer seed with spaces', '000']) {
      const h = hashSeed(seed);
      expect(Number.isInteger(h)).toBe(true);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThan(2 ** 32);
    }
  });
});

describe('makeRng', () => {
  it('replays exactly from the same seed', () => {
    const a = makeRng('seed');
    const b = makeRng('seed');
    for (let i = 0; i < 500; i++) expect(a.next()).toBe(b.next());
  });

  it('diverges for different seeds', () => {
    const a = makeRng('seed-a');
    const b = makeRng('seed-b');
    let same = 0;
    for (let i = 0; i < 200; i++) if (a.next() === b.next()) same++;
    expect(same).toBe(0);
  });

  it('stays inside [0, 1) and covers the range', () => {
    const rng = makeRng(1234);
    const buckets = new Array<number>(10).fill(0);
    for (let i = 0; i < 20_000; i++) {
      const v = rng.next();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
      buckets[Math.floor(v * 10)] = (buckets[Math.floor(v * 10)] ?? 0) + 1;
    }
    // Every decile within 20% of uniform: enough to catch a broken generator,
    // loose enough never to flake.
    for (const count of buckets) expect(count).toBeGreaterThan(1600);
  });

  it('int() stays in range, including degenerate bounds', () => {
    const rng = makeRng('ints');
    for (let i = 0; i < 1000; i++) {
      const v = rng.int(7);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(7);
    }
    expect(rng.int(0)).toBe(0);
    expect(rng.int(-3)).toBe(0);
  });

  it('pick() throws on an empty list rather than yielding undefined', () => {
    expect(() => makeRng('x').pick([])).toThrow();
  });

  it('shuffled() permutes without mutating the input', () => {
    const input = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const out = makeRng('shuffle').shuffled(input);
    expect(out).not.toBe(input);
    expect(out.slice().sort((a, b) => a - b)).toEqual([...input]);
    expect(input).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(makeRng('shuffle').shuffled(input)).toEqual(out);
  });
});

describe('nextSeed', () => {
  it('never repeats, even inside one millisecond', () => {
    const seeds = new Set<string>();
    for (let i = 0; i < 1000; i++) seeds.add(nextSeed());
    expect(seeds.size).toBe(1000);
  });
});
