/**
 * The configuration rules, tested without a DOM.
 *
 * These are the numbers the player agreed to when they pressed Play and the
 * numbers a friend gets from the share code, so the interesting cases are the
 * ones where the form and the config could legitimately disagree: a count that
 * belongs to a deselected mode, a count in a format that ignores counts, and a
 * decoded config being turned back into a form.
 */

import { describe, expect, it } from 'vitest';

import { GAME_MODES } from '@/game/types';
import type { MatchConfig } from '@/game/match';
import {
  DEFAULT_SETUP,
  MAX_COUNT,
  MIN_COUNT,
  SEED_LENGTH,
  describeConfig,
  fromMatchConfig,
  newSeed,
  setCount,
  toMatchConfig,
  toggleMode,
  totalRounds,
  type SetupState,
} from './matchSetup';

const SEED = 'AB12C';

describe('mode selection', () => {
  it('turns a mode off and back on, keeping GAME_MODES order', () => {
    const without = toggleMode(DEFAULT_SETUP, 'country');
    expect(without.modes).toEqual(['border', 'river']);

    const back = toggleMode(without, 'country');
    expect(back.modes).toEqual([...GAME_MODES]);
  });

  it('refuses to remove the last mode', () => {
    let setup: SetupState = toggleMode(DEFAULT_SETUP, 'border');
    setup = toggleMode(setup, 'country');
    expect(setup.modes).toEqual(['river']);

    // A match with no modes cannot be dealt; the chip simply does not turn off.
    expect(toggleMode(setup, 'river')).toBe(setup);
  });

  it('remembers a deselected mode’s count', () => {
    const five = setCount(DEFAULT_SETUP, 'river', 5);
    const off = toggleMode(five, 'river');
    const on = toggleMode(off, 'river');
    expect(on.counts.river).toBe(5);
    expect(toMatchConfig(on, SEED).quotas).toContainEqual({ mode: 'river', count: 5 });
  });
});

describe('counts', () => {
  it('clamps to the allowed range', () => {
    expect(setCount(DEFAULT_SETUP, 'border', 0).counts.border).toBe(MIN_COUNT);
    expect(setCount(DEFAULT_SETUP, 'border', 99).counts.border).toBe(MAX_COUNT);
    expect(setCount(DEFAULT_SETUP, 'border', Number.NaN).counts.border).toBe(MIN_COUNT);
  });

  it('totals only a fixed match', () => {
    expect(totalRounds(DEFAULT_SETUP)).toBe(6);
    expect(totalRounds({ ...DEFAULT_SETUP, format: 'endless' })).toBeNull();
    expect(totalRounds({ ...DEFAULT_SETUP, format: 'survival' })).toBeNull();
  });
});

describe('toMatchConfig', () => {
  it('produces "2 of each" from the defaults', () => {
    const config = toMatchConfig(DEFAULT_SETUP, SEED);
    expect(config.format).toBe('fixed');
    expect(config.difficulty).toBe('medium');
    expect(config.seed).toBe(SEED);
    expect(config.quotas).toEqual([
      { mode: 'border', count: 2 },
      { mode: 'country', count: 2 },
      { mode: 'river', count: 2 },
    ]);
  });

  it('produces "5 rounds of rivers"', () => {
    let setup = toggleMode(DEFAULT_SETUP, 'border');
    setup = toggleMode(setup, 'country');
    setup = setCount(setup, 'river', 5);
    const config = toMatchConfig(setup, SEED);
    expect(config.quotas).toEqual([{ mode: 'river', count: 5 }]);
    expect(describeConfig(config)).toBe('5 rounds · 5 river · medium');
  });

  it('only quotas the selected modes', () => {
    const config = toMatchConfig(toggleMode(DEFAULT_SETUP, 'river'), SEED);
    expect(config.quotas.map((quota) => quota.mode)).toEqual(['border', 'country']);
  });

  it('flattens the counts to 1 for formats that ignore them', () => {
    // SPEC 4.1: count is ignored for endless/survival but must be >= 1. Leaving
    // the player's fixed-format numbers in would make two identical endless
    // matches encode to two different share codes.
    const setup = setCount({ ...DEFAULT_SETUP, format: 'endless' }, 'border', 7);
    for (const quota of toMatchConfig(setup, SEED).quotas) {
      expect(quota.count).toBe(1);
    }
  });
});

describe('describeConfig', () => {
  it('spells out a fixed match', () => {
    expect(describeConfig(toMatchConfig(DEFAULT_SETUP, SEED))).toBe(
      '6 rounds · 2 border, 2 country, 2 river · medium',
    );
  });

  it('leads with the health in survival', () => {
    const setup: SetupState = { ...DEFAULT_SETUP, format: 'survival', startingHp: 50 };
    expect(describeConfig(toMatchConfig(setup, SEED))).toBe(
      'Survival · 50 HP · border, country, river · medium',
    );
  });

  it('says endless without inventing a round count', () => {
    const setup: SetupState = { ...DEFAULT_SETUP, format: 'endless', difficulty: 'hard' };
    expect(describeConfig(toMatchConfig(setup, SEED))).toBe(
      'Endless · border, country, river · hard',
    );
  });

  it('uses the singular for a one-round match', () => {
    let setup = toggleMode(DEFAULT_SETUP, 'border');
    setup = toggleMode(setup, 'river');
    setup = setCount(setup, 'country', 1);
    expect(describeConfig(toMatchConfig(setup, SEED))).toBe('1 round · 1 country · medium');
  });
});

describe('fromMatchConfig', () => {
  it('round-trips a config through the form', () => {
    const setup = setCount({ ...DEFAULT_SETUP, difficulty: 'hard' }, 'border', 4);
    const config = toMatchConfig(setup, SEED);
    const back = fromMatchConfig(config);
    expect(back.format).toBe('fixed');
    expect(back.difficulty).toBe('hard');
    expect(back.modes).toEqual([...GAME_MODES]);
    expect(back.counts.border).toBe(4);
  });

  it('falls back to every mode rather than showing an empty chip row', () => {
    const broken: MatchConfig = {
      format: 'fixed',
      difficulty: 'easy',
      quotas: [],
      startingHp: 0,
      shuffle: false,
      seed: SEED,
    };
    const back = fromMatchConfig(broken);
    expect(back.modes).toEqual([...GAME_MODES]);
    expect(back.startingHp).toBeGreaterThan(0);
  });
});

describe('newSeed', () => {
  it('is short, uppercase Crockford base32, and not constant', () => {
    const seeds = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const seed = newSeed();
      expect(seed).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}$/);
      expect(seed).toHaveLength(SEED_LENGTH);
      seeds.add(seed);
    }
    // 200 draws from 33.5 million: a collision is possible, a constant is not.
    expect(seeds.size).toBeGreaterThan(150);
  });
});
