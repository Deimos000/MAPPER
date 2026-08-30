/**
 * The match model, against the real shipped dataset.
 *
 * The assertions that matter most here are about DETERMINISM, because that is
 * the property the share feature is sold on: two people with the same code must
 * be dealt the same subjects in the same order, and neither of them may be
 * influenced by how the other — or they themselves — played the round before.
 * A plan that is merely "random but seeded" would pass a casual test and fail
 * the moment a subject pool is filtered by session history.
 */

import { describe, expect, it } from 'vitest';

import { DIFFICULTIES, GAME_MODES, type Attempt, type GameMode, type Round } from '@/game/types';
import { catalogueFor, subjectsFor } from '@/game/rounds';
import { realGameData } from '@/game/rounds/fixtures';
import { decodeMatchCode, encodeMatchCode } from '@/game/share';
import { planMatch } from './plan';
import { advanceMatch, hpCost, matchSummary, startMatchState } from './state';
import type { MatchConfig, MatchState, ModeQuota } from './types';

const data = realGameData();
const catalogue = catalogueFor(data);

function config(overrides: Partial<MatchConfig> = {}): MatchConfig {
  return {
    format: 'fixed',
    difficulty: 'medium',
    quotas: [
      { mode: 'border', count: 2 },
      { mode: 'country', count: 2 },
      { mode: 'river', count: 2 },
    ],
    startingHp: 100,
    shuffle: true,
    seed: 'AB3K9',
    ...overrides,
  };
}

function sequence(plan: ReturnType<typeof planMatch>, length: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < length; i++) {
    const entry = plan.entryAt(i);
    out.push(entry === null ? '-' : `${entry.mode}/${entry.subjectId}`);
  }
  return out;
}

/* ------------------------------------------------------------ determinism - */

describe('plan determinism', () => {
  it('deals the same subjects in the same order for a seed, over 20 seeds', () => {
    for (let s = 0; s < 20; s++) {
      const seed = `SEED${s}`;
      for (const format of ['endless', 'fixed', 'survival'] as const) {
        // Two INDEPENDENTLY constructed plans. Nothing is shared between them
        // but the config value and the dataset.
        const a = planMatch(config({ seed, format }), data);
        const b = planMatch(config({ seed, format }), data);
        expect(sequence(a, 8), `${format}/${seed}`).toEqual(sequence(b, 8));
        expect(sequence(a, 8).every((entry) => entry !== '-')).toBe(format !== 'fixed');
      }
    }
  });

  it('gives different seeds different matches', () => {
    const distinct = new Set<string>();
    for (let s = 0; s < 20; s++) {
      distinct.add(sequence(planMatch(config({ seed: `S${s}`, format: 'endless' }), data), 6).join('|'));
    }
    // Not "all 20 differ" — that would be asserting the absence of a birthday
    // collision, which is a property of luck. 15 is far past coincidence.
    expect(distinct.size).toBeGreaterThan(15);
  });

  it('computes round N without ever being asked about round N-1', () => {
    const plan = planMatch(config({ format: 'endless', seed: 'JUMPS' }), data);
    const straightToSeven = planMatch(config({ format: 'endless', seed: 'JUMPS' }), data).entryAt(7);
    for (let i = 0; i < 7; i++) plan.entryAt(i);
    expect(plan.entryAt(7)).toEqual(straightToSeven);
  });

  it('produces byte-identical Round objects from two separate plans', () => {
    const a = planMatch(config({ seed: 'TWINS' }), data);
    const b = planMatch(config({ seed: 'TWINS' }), data);
    for (let i = 0; i < 6; i++) {
      const left = a.roundAt(i);
      const right = b.roundAt(i);
      expect(left, `round ${i}`).not.toBeNull();
      expect(left).toEqual(right);
    }
  });

  it('records the per-round seed on the round it dealt', () => {
    const plan = planMatch(config({ seed: 'SEEDS' }), data);
    const round = plan.roundAt(3);
    expect(round?.seed).toBe('SEEDS#3');
  });
});

/* ----------------------------------------------------------------- quotas - */

describe('quota composition', () => {
  it('deals exactly the requested number of each mode', () => {
    const quotas: ModeQuota[] = [
      { mode: 'border', count: 3 },
      { mode: 'country', count: 1 },
      { mode: 'river', count: 4 },
    ];
    const plan = planMatch(config({ quotas }), data);
    expect(plan.total).toBe(8);
    const counts: Record<GameMode, number> = { border: 0, country: 0, river: 0 };
    for (let i = 0; i < 8; i++) {
      const entry = plan.entryAt(i);
      expect(entry).not.toBeNull();
      if (entry !== null) counts[entry.mode]++;
    }
    expect(counts).toEqual({ border: 3, country: 1, river: 4 });
    expect(plan.entryAt(8)).toBeNull();
    expect(plan.roundAt(8)).toBeNull();
  });

  it('never repeats a subject inside a fixed match', () => {
    for (const difficulty of DIFFICULTIES) {
      for (let s = 0; s < 10; s++) {
        const plan = planMatch(
          config({
            difficulty,
            seed: `NOREP${s}`,
            quotas: GAME_MODES.map((mode) => ({ mode, count: 5 })),
          }),
          data,
        );
        const ids = sequence(plan, plan.total ?? 0);
        expect(new Set(ids).size, `${difficulty}/${s}`).toBe(ids.length);
      }
    }
  });

  it('honours a single-mode match', () => {
    const plan = planMatch(config({ quotas: [{ mode: 'river', count: 4 }] }), data);
    expect(plan.total).toBe(4);
    expect(plan.modes).toEqual(['river']);
    for (let i = 0; i < 4; i++) expect(plan.entryAt(i)?.mode).toBe('river');
  });

  it('ignores the count for endless and survival but keeps the mode list', () => {
    const plan = planMatch(
      config({ format: 'survival', quotas: [{ mode: 'border', count: 9 }, { mode: 'river', count: 1 }] }),
      data,
    );
    expect(plan.total).toBeNull();
    expect(plan.modes).toEqual(['border', 'river']);
    const modes = new Set<GameMode>();
    for (let i = 0; i < 10; i++) {
      const entry = plan.entryAt(i);
      if (entry !== null) modes.add(entry.mode);
    }
    expect(modes).toEqual(new Set<GameMode>(['border', 'river']));
  });
});

/* ---------------------------------------------------------------- shuffle - */

describe('shuffle', () => {
  it('plays blocks when shuffle is off', () => {
    const plan = planMatch(config({ shuffle: false }), data);
    const modes: GameMode[] = [];
    for (let i = 0; i < 6; i++) {
      const mode = plan.entryAt(i)?.mode;
      if (mode !== undefined) modes.push(mode);
    }
    expect(modes).toEqual(['border', 'border', 'country', 'country', 'river', 'river']);
  });

  it('interleaves when shuffle is on, and does so deterministically', () => {
    const orders = new Set<string>();
    let interleaved = 0;
    for (let s = 0; s < 20; s++) {
      const seed = `SH${s}`;
      const a = planMatch(config({ shuffle: true, seed }), data);
      const b = planMatch(config({ shuffle: true, seed }), data);
      const order = sequence(a, 6).map((entry) => entry.split('/')[0] ?? '');
      expect(order).toEqual(sequence(b, 6).map((entry) => entry.split('/')[0] ?? ''));
      orders.add(order.join(''));
      if (order.join('') !== 'borderbordercountrycountryriverriver') interleaved++;
    }
    expect(interleaved).toBeGreaterThan(15);
    expect(orders.size).toBeGreaterThan(5);
  });

  it('keeps the same composition whether shuffled or not', () => {
    const tally = (shuffle: boolean): Record<string, number> => {
      const plan = planMatch(config({ shuffle }), data);
      const counts: Record<string, number> = { border: 0, country: 0, river: 0 };
      for (let i = 0; i < (plan.total ?? 0); i++) {
        const mode = plan.entryAt(i)?.mode;
        if (mode !== undefined) counts[mode] = (counts[mode] ?? 0) + 1;
      }
      return counts;
    };
    expect(tally(true)).toEqual(tally(false));
  });

  it('cycles every mode before repeating one, in an endless match', () => {
    const plan = planMatch(config({ format: 'endless', shuffle: true, seed: 'CYCLE' }), data);
    for (let cycle = 0; cycle < 5; cycle++) {
      const modes = new Set<GameMode>();
      for (let i = 0; i < 3; i++) {
        const mode = plan.entryAt(cycle * 3 + i)?.mode;
        if (mode !== undefined) modes.add(mode);
      }
      expect(modes.size, `cycle ${cycle}`).toBe(3);
    }
  });
});

/* -------------------------------------------------- unsatisfiable quotas - */

describe('a quota the dataset cannot satisfy', () => {
  it('caps the match, says so, and does not throw', () => {
    const pool = subjectsFor(catalogue, 'river', 'easy').length;
    expect(pool).toBeGreaterThan(0);
    const plan = planMatch(
      config({ difficulty: 'easy', quotas: [{ mode: 'river', count: pool + 25 }] }),
      data,
    );
    expect(plan.total).toBe(pool);
    expect(plan.notices.join(' ')).toMatch(/capped at/);
    // Every slot it DID promise is still dealable.
    expect(plan.roundAt(pool - 1)).not.toBeNull();
    expect(plan.roundAt(pool)).toBeNull();
  });

  it('surfaces a match with no modes rather than failing later', () => {
    const plan = planMatch(config({ quotas: [] }), data);
    expect(plan.modes).toEqual([]);
    expect(plan.total).toBe(0);
    expect(plan.notices.length).toBeGreaterThan(0);
    expect(plan.entryAt(0)).toBeNull();
    expect(plan.roundAt(0)).toBeNull();
  });

  it('drops a quota of zero without inventing a round for it', () => {
    const plan = planMatch(
      config({ quotas: [{ mode: 'border', count: 0 }, { mode: 'river', count: 2 }] }),
      data,
    );
    expect(plan.modes).toEqual(['river']);
    expect(plan.total).toBe(2);
  });
});

/* ------------------------------------------------------------- survival - */

function attemptWith(score: number): Attempt {
  return {
    stroke: { points: [[0, 0], [1, 1]], closed: false },
    grade: { score, meanErrorKm: 0, maxErrorKm: 0, coverage: 1, label: 'test' },
    elapsedMs: 1,
  };
}

const STUB_ROUND = { id: 'stub' } as unknown as Round;

function survival(startingHp: number, total: number | null = null): MatchState {
  return {
    config: config({ format: 'survival', startingHp }),
    index: 0,
    total,
    results: [],
    hp: startingHp,
    status: 'active',
    notices: [],
  };
}

describe('survival HP', () => {
  it('costs exactly 100 - score', () => {
    expect(hpCost(100)).toBe(0);
    expect(hpCost(73)).toBe(27);
    expect(hpCost(0)).toBe(100);
    // A grade cannot exceed 100, but if one ever did it must not heal.
    expect(hpCost(140)).toBe(0);
  });

  it('subtracts each round from the pool', () => {
    let state = survival(100);
    state = advanceMatch(state, STUB_ROUND, attemptWith(90));
    expect(state.hp).toBe(90);
    state = advanceMatch(state, STUB_ROUND, attemptWith(80));
    expect(state.hp).toBe(70);
    expect(state.status).toBe('active');
    expect(state.results.map((r) => r.hpAfter)).toEqual([90, 70]);
  });

  it('dies at EXACTLY zero, not one point later', () => {
    let state = survival(30);
    state = advanceMatch(state, STUB_ROUND, attemptWith(70));
    expect(state.hp).toBe(0);
    expect(state.status).toBe('dead');
    expect(state.index).toBe(1);
    expect(state.results).toHaveLength(1);
  });

  it('survives at one HP', () => {
    let state = survival(30);
    state = advanceMatch(state, STUB_ROUND, attemptWith(71));
    expect(state.hp).toBe(1);
    expect(state.status).toBe('active');
  });

  it('clamps rather than going negative, and stays dead afterwards', () => {
    let state = survival(30);
    state = advanceMatch(state, STUB_ROUND, attemptWith(0));
    expect(state.hp).toBe(0);
    expect(state.status).toBe('dead');
    const after = advanceMatch(state, STUB_ROUND, attemptWith(100));
    expect(after).toBe(state);
    expect(after.results).toHaveLength(1);
  });

  it('reads a death on the final round as a death, not a completion', () => {
    let state = survival(40, 1);
    state = advanceMatch(state, STUB_ROUND, attemptWith(60));
    expect(state.status).toBe('dead');
  });

  it('counts rounds survived as the headline', () => {
    let state = survival(300);
    for (const score of [90, 80, 70]) state = advanceMatch(state, STUB_ROUND, attemptWith(score));
    expect(matchSummary(state).headline).toBe('3 rounds survived');
    expect(matchSummary(state).totalScore).toBe(240);
  });

  it('leaves hp null for the formats that have none', () => {
    const plan = planMatch(config({ format: 'fixed' }), data);
    const state = startMatchState(config({ format: 'fixed' }), plan);
    expect(state.hp).toBeNull();
    const after = advanceMatch(state, STUB_ROUND, attemptWith(10));
    expect(after.hp).toBeNull();
    expect(after.results[0]?.hpAfter).toBeNull();
    expect(after.status).toBe('active');
  });
});

describe('fixed match completion', () => {
  it('completes on the last round and refuses to go past it', () => {
    const plan = planMatch(config({ quotas: [{ mode: 'river', count: 2 }] }), data);
    let state = startMatchState(plan.config, plan);
    expect(state.total).toBe(2);
    state = advanceMatch(state, STUB_ROUND, attemptWith(50));
    expect(state.status).toBe('active');
    state = advanceMatch(state, STUB_ROUND, attemptWith(50));
    expect(state.status).toBe('complete');
    expect(state.index).toBe(2);
    const extra = advanceMatch(state, STUB_ROUND, attemptWith(50));
    expect(extra).toBe(state);
  });

  it('never completes an endless match', () => {
    const plan = planMatch(config({ format: 'endless' }), data);
    let state = startMatchState(plan.config, plan);
    expect(state.total).toBeNull();
    for (let i = 0; i < 30; i++) state = advanceMatch(state, STUB_ROUND, attemptWith(0));
    expect(state.status).toBe('active');
    expect(state.index).toBe(30);
  });
});

/* -------------------------------------------------------------- end to end */

describe('end to end: a share code deals the same match twice', () => {
  it('produces identical Round objects on two independently built matches', () => {
    const original = config({
      format: 'fixed',
      difficulty: 'hard',
      quotas: [
        { mode: 'border', count: 2 },
        { mode: 'country', count: 2 },
        { mode: 'river', count: 2 },
      ],
      shuffle: true,
      seed: 'M4TCH',
    });
    const code = encodeMatchCode(original);

    // Two players. Each decodes the code from scratch and plans their own match;
    // nothing but the twelve characters passes between them.
    const first = decodeMatchCode(code);
    const second = decodeMatchCode(`  ${code.toLowerCase().replace(/-/g, ' ')} `);
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(first.config).toEqual(second.config);

    const planA = planMatch(first.config, data);
    const planB = planMatch(second.config, data);
    expect(planA.total).toBe(6);
    expect(planB.total).toBe(6);

    for (let i = 0; i < 6; i++) {
      const a = planA.roundAt(i);
      const b = planB.roundAt(i);
      expect(a, `round ${i}`).not.toBeNull();
      expect(a?.id).toBe(b?.id);
      expect(a?.mode).toBe(b?.mode);
      expect(a?.difficulty).toBe('hard');
      // The whole object, not just the id: the framing, the layers and the
      // truth all have to match or the two players are not playing the same
      // round even when the subject agrees.
      expect(a).toEqual(b);
    }
  });

  it('deals the SAME match after a round trip through the code', () => {
    const original = config({ format: 'survival', startingHp: 200, seed: 'RT9QZ' });
    const decoded = decodeMatchCode(encodeMatchCode(original));
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    const direct = planMatch(original, data);
    const viaCode = planMatch(decoded.config, data);
    for (let i = 0; i < 6; i++) expect(viaCode.roundAt(i)).toEqual(direct.roundAt(i));
  });
});
