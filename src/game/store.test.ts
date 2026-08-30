import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DrawnStroke, Grade, Position } from '@/geo/types';
import { grade, toleranceForTruth } from '@/scoring';
import type { GameData } from '@/game/rounds';
import type { MatchConfig, MatchPlan } from '@/game/match';
import type {
  Attempt,
  GameMode,
  PlayedRound,
  Round,
  RoundPhase,
  RoundRequest,
} from './types';
import {
  DEFAULT_SETTINGS,
  EMPTY_STATS,
  PERSIST_KEY,
  PERSIST_VERSION,
  STREAK_THRESHOLD,
  canEnter,
  computeStats,
  createGameStore,
  readPersisted,
  resetMatchApi,
  resetRoundsApi,
  setGradeScheduler,
  setMatchApi,
  setRoundsApi,
  setStorage,
  writePersisted,
  type GameSettings,
  type StorageLike,
} from './store';

/* ------------------------------------------------------------- fixtures --- */

/** A short border-ish arc through the upper Rhine. Small enough to reason about. */
const BORDER: Position[] = [
  [7.0, 47.5],
  [7.4, 48.1],
  [7.8, 48.7],
  [8.2, 49.3],
  [8.6, 49.9],
];

/** A ring, first !== last per the @/geo/types convention. */
const RING: Position[] = [
  [10.0, 50.0],
  [11.0, 50.0],
  [11.0, 51.0],
  [10.0, 51.0],
];

/** The real generator needs the whole vendored dataset; the store needs none of it. */
const FAKE_DATA = { fixture: true } as unknown as GameData;

function makeRound(overrides: Partial<Round> = {}): Round {
  const truth = overrides.target?.truth ?? BORDER;
  return {
    id: 'round-1',
    mode: 'border',
    difficulty: 'medium',
    seed: 'seed-1',
    prompt: { title: 'Draw the border', subject: 'between A and B', instruction: 'Trace it.' },
    layers: [],
    markers: [],
    target: {
      closed: false,
      truth,
      toleranceKm: toleranceForTruth(truth),
      lengthKm: 300,
    },
    view: { fitTo: [6, 46, 10, 51], padding: 24, kind: 'mercator' },
    reveal: { title: 'A / B', facts: [] },
    ...overrides,
  };
}

function makeGrade(score: number): Grade {
  return { score, meanErrorKm: 1, maxErrorKm: 2, coverage: 1, label: 'test' };
}

function playedWith(score: number, id = `r${score}`): PlayedRound {
  const attempt: Attempt = {
    stroke: { points: BORDER, closed: false },
    grade: makeGrade(score),
    elapsedMs: 1000,
  };
  return { round: makeRound({ id }), attempt };
}

/** Records every generateRound request so tests can assert what was asked for. */
interface FakeRounds {
  requests: RoundRequest[];
  rounds: Round[];
  nextIndex: number;
  loadCalls: number;
}

function installRounds(rounds: Round[], opts: { canGenerate?: boolean; loadError?: Error } = {}): FakeRounds {
  const state: FakeRounds = { requests: [], rounds, nextIndex: 0, loadCalls: 0 };
  setRoundsApi({
    loadGameData: async () => {
      state.loadCalls++;
      if (opts.loadError !== undefined) throw opts.loadError;
      return FAKE_DATA;
    },
    generateRound: (request) => {
      state.requests.push(request);
      const round = state.rounds[state.nextIndex % state.rounds.length];
      state.nextIndex++;
      if (round === undefined) throw new Error('no rounds configured');
      return round;
    },
    canGenerate: () => opts.canGenerate ?? true,
  });
  return state;
}

/**
 * A scheduler that queues instead of running, so tests can observe the
 * 'grading' phase — the whole point of deferring the grade is that it is a
 * state the player sees.
 */
function installQueuedScheduler(): { pending: Array<() => void>; flush: () => void } {
  const pending: Array<() => void> = [];
  setGradeScheduler((task) => {
    pending.push(task);
  });
  return {
    pending,
    flush: () => {
      const tasks = pending.splice(0, pending.length);
      for (const task of tasks) task();
    },
  };
}

function memoryStorage(): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

beforeEach(() => {
  setStorage(null); // no persistence unless a test asks for it
});

afterEach(() => {
  resetRoundsApi();
  resetMatchApi();
  setGradeScheduler(null);
  setStorage(undefined);
  vi.useRealTimers();
});

/* -------------------------------------------------------- phase machine --- */

describe('phase table', () => {
  const ALL: RoundPhase[] = ['loading', 'ready', 'drawing', 'grading', 'revealed'];

  it('lets grading out only to revealed — including no self-loop', () => {
    for (const to of ALL) {
      expect(canEnter('grading', to)).toBe(to === 'revealed');
    }
  });

  it('never allows a jump straight from loading to a played state', () => {
    expect(canEnter('loading', 'ready')).toBe(true);
    expect(canEnter('loading', 'drawing')).toBe(false);
    expect(canEnter('loading', 'grading')).toBe(false);
    expect(canEnter('loading', 'revealed')).toBe(false);
  });

  it('only grading may enter revealed', () => {
    for (const from of ALL) {
      expect(canEnter(from, 'revealed')).toBe(from === 'grading');
    }
  });
});

describe('store — happy path', () => {
  it('runs loading -> ready -> drawing -> grading -> revealed', async () => {
    const scheduler = installQueuedScheduler();
    installRounds([makeRound()]);
    const store = createGameStore();

    expect(store.getState().phase).toBe('loading');

    await store.getState().init();
    expect(store.getState().phase).toBe('ready');
    expect(store.getState().round?.id).toBe('round-1');
    expect(store.getState().error).toBeNull();
    expect(store.getState().readyAt).not.toBeNull();

    store.getState().beginStroke();
    expect(store.getState().phase).toBe('drawing');

    store.getState().commitStroke({ points: BORDER, closed: false });
    // Still grading: the browser has to get a frame to paint the ink first.
    expect(store.getState().phase).toBe('grading');
    expect(store.getState().attempt).toBeNull();

    scheduler.flush();
    expect(store.getState().phase).toBe('revealed');
    expect(store.getState().attempt).not.toBeNull();
    expect(store.getState().history).toHaveLength(1);
    expect(store.getState().stats.played).toBe(1);
  });

  it('loads game data exactly once however many components call init()', async () => {
    installQueuedScheduler();
    const fake = installRounds([makeRound()]);
    const store = createGameStore();

    await Promise.all([store.getState().init(), store.getState().init()]);
    await store.getState().init();

    expect(fake.loadCalls).toBe(1);
  });

  it('reports a data-load failure instead of throwing, and stays in loading', async () => {
    installRounds([makeRound()], { loadError: new Error('network is down') });
    const store = createGameStore();

    await store.getState().init();
    expect(store.getState().phase).toBe('loading');
    expect(store.getState().error).toBe('network is down');
    expect(store.getState().round).toBeNull();
  });

  it('reports when no round can be generated for the current settings', async () => {
    installRounds([makeRound()], { canGenerate: false });
    const store = createGameStore();

    await store.getState().init();
    expect(store.getState().phase).toBe('loading');
    expect(store.getState().error).toMatch(/no mixed rounds/i);
  });

  it('excludes already-played rounds from the next request', async () => {
    const scheduler = installQueuedScheduler();
    const fake = installRounds([makeRound({ id: 'a' }), makeRound({ id: 'b' })]);
    const store = createGameStore();

    await store.getState().init();
    store.getState().commitStroke({ points: BORDER, closed: false });
    scheduler.flush();
    store.getState().newRound();

    expect(fake.requests[1]?.exclude).toEqual(['a']);
  });
});

/* ---------------------------------------------------- illegal transitions --- */

describe('store — illegal transitions are no-ops', () => {
  async function readyStore() {
    const scheduler = installQueuedScheduler();
    installRounds([makeRound({ id: 'a' }), makeRound({ id: 'b' })]);
    const store = createGameStore();
    await store.getState().init();
    return { store, scheduler };
  }

  it('commitStroke before a round exists does nothing', () => {
    installQueuedScheduler();
    installRounds([makeRound()]);
    const store = createGameStore();

    store.getState().commitStroke({ points: BORDER, closed: false });
    expect(store.getState().phase).toBe('loading');
    expect(store.getState().attempt).toBeNull();
  });

  it('beginStroke while loading does nothing', () => {
    installQueuedScheduler();
    installRounds([makeRound()]);
    const store = createGameStore();

    store.getState().beginStroke();
    expect(store.getState().phase).toBe('loading');
  });

  it('cancelStroke outside of drawing does nothing', async () => {
    const { store } = await readyStore();
    store.getState().cancelStroke();
    expect(store.getState().phase).toBe('ready');
  });

  it('a double commit schedules and grades exactly one attempt', async () => {
    const { store, scheduler } = await readyStore();

    store.getState().commitStroke({ points: BORDER, closed: false });
    store.getState().commitStroke({ points: BORDER, closed: false });
    store.getState().commitStroke({ points: BORDER, closed: false });
    expect(scheduler.pending).toHaveLength(1);

    scheduler.flush();
    expect(store.getState().history).toHaveLength(1);
    expect(store.getState().stats.played).toBe(1);
  });

  it('commitStroke after the reveal does not grade a second time', async () => {
    const { store, scheduler } = await readyStore();
    store.getState().commitStroke({ points: BORDER, closed: false });
    scheduler.flush();

    const attempt = store.getState().attempt;
    store.getState().commitStroke({ points: [[0, 0], [1, 1]], closed: false });
    expect(scheduler.pending).toHaveLength(0);
    expect(store.getState().attempt).toBe(attempt);
    expect(store.getState().history).toHaveLength(1);
  });

  it('newRound() mid-grade is refused, and the pending grade still lands', async () => {
    const { store, scheduler } = await readyStore();
    store.getState().commitStroke({ points: BORDER, closed: false });

    store.getState().newRound();
    expect(store.getState().phase).toBe('grading');
    expect(store.getState().round?.id).toBe('a');

    scheduler.flush();
    expect(store.getState().phase).toBe('revealed');
    expect(store.getState().history).toHaveLength(1);
  });

  it('skip() mid-grade is refused too', async () => {
    const { store, scheduler } = await readyStore();
    store.getState().commitStroke({ points: BORDER, closed: false });
    store.getState().skip();
    expect(store.getState().phase).toBe('grading');
    scheduler.flush();
    expect(store.getState().phase).toBe('revealed');
  });

  it('retry() mid-grade is refused', async () => {
    const { store, scheduler } = await readyStore();
    store.getState().commitStroke({ points: BORDER, closed: false });
    store.getState().retry();
    expect(store.getState().phase).toBe('grading');
    scheduler.flush();
    expect(store.getState().history).toHaveLength(1);
  });

  it('a grade whose round was reset from under it is discarded', async () => {
    const { store, scheduler } = await readyStore();
    store.getState().commitStroke({ points: BORDER, closed: false });

    // reset() bumps the grade token; the queued task must notice and bail.
    store.getState().reset();
    scheduler.flush();

    expect(store.getState().history).toHaveLength(0);
    expect(store.getState().stats).toEqual(EMPTY_STATS);
  });

  it('skip() does not record the round', async () => {
    const { store } = await readyStore();
    store.getState().skip();

    expect(store.getState().history).toHaveLength(0);
    expect(store.getState().stats.played).toBe(0);
    expect(store.getState().round?.id).toBe('b');
    expect(store.getState().phase).toBe('ready');
  });
});

/* ---------------------------------------------------------------- retry --- */

describe('store — retry', () => {
  it('drops the previous attempt at that round so practice cannot inflate the mean', async () => {
    const scheduler = installQueuedScheduler();
    installRounds([makeRound({ id: 'a' })]);
    const store = createGameStore();
    await store.getState().init();

    // A terrible attempt, on the far side of the planet.
    store.getState().commitStroke({ points: [[-140, -40], [-139, -39]], closed: false });
    scheduler.flush();
    const bad = store.getState().stats.bestScore;
    expect(store.getState().history).toHaveLength(1);

    store.getState().retry();
    expect(store.getState().phase).toBe('ready');
    expect(store.getState().attempt).toBeNull();
    expect(store.getState().history).toHaveLength(0);
    expect(store.getState().stats).toEqual(EMPTY_STATS);

    store.getState().commitStroke({ points: BORDER, closed: false });
    scheduler.flush();
    expect(store.getState().stats.played).toBe(1);
    expect(store.getState().stats.bestScore).toBeGreaterThan(bad);
  });
});

/* ------------------------------------------------------- grading fidelity --- */

describe('store — grading', () => {
  it('a stroke that IS the truth scores 100', async () => {
    const scheduler = installQueuedScheduler();
    installRounds([makeRound()]);
    const store = createGameStore();
    await store.getState().init();

    store.getState().commitStroke({ points: BORDER.map((p): Position => [p[0], p[1]]), closed: false });
    scheduler.flush();

    expect(store.getState().attempt?.grade.score).toBe(100);
    expect(store.getState().attempt?.grade.coverage).toBe(1);
  });

  it("passes the round's own toleranceKm through to the grader", async () => {
    const scheduler = installQueuedScheduler();
    // A tolerance far tighter than the one the grader would derive (15 km here).
    const round = makeRound();
    round.target.toleranceKm = 5;
    installRounds([round]);
    const store = createGameStore();
    await store.getState().init();

    // ~5.5 km north of the truth: comfortable at 15 km, punishing at 5 km.
    const offset: DrawnStroke = {
      points: BORDER.map((p): Position => [p[0], p[1] + 0.05]),
      closed: false,
    };
    store.getState().commitStroke(offset);
    scheduler.flush();

    const withRoundTolerance = grade(offset, BORDER, { toleranceKm: 5, closed: false });
    const withDefaultTolerance = grade(offset, BORDER, { closed: false });

    expect(store.getState().attempt?.grade.score).toBe(withRoundTolerance.score);
    expect(withRoundTolerance.score).toBeLessThan(withDefaultTolerance.score);
  });

  it("passes the round's closed flag through, not the stroke's", async () => {
    const scheduler = installQueuedScheduler();
    const round = makeRound({
      id: 'ring',
      mode: 'country',
      target: { closed: true, truth: RING, toleranceKm: toleranceForTruth(RING), lengthKm: 400 },
    });
    installRounds([round]);
    const store = createGameStore();
    await store.getState().init();

    // An OPEN stroke over a closed truth: the closing edge of the ring is never
    // traced. If the store forwarded the stroke's flag instead of the round's,
    // the truth would be treated as open and this would score a perfect 100.
    const openOverRing: DrawnStroke = { points: RING.map((p): Position => [p[0], p[1]]), closed: false };
    store.getState().commitStroke(openOverRing);
    scheduler.flush();

    const asRing = grade(openOverRing, RING, { toleranceKm: round.target.toleranceKm, closed: true });
    const asLine = grade(openOverRing, RING, { toleranceKm: round.target.toleranceKm, closed: false });

    expect(store.getState().attempt?.grade.score).toBe(asRing.score);
    expect(asLine.score).toBe(100);
    expect(asRing.score).toBeLessThan(100);
  });

  it('measures elapsedMs from when the round became ready, not from the commit', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    const scheduler = installQueuedScheduler();
    installRounds([makeRound()]);
    const store = createGameStore();
    await store.getState().init();

    vi.setSystemTime(new Date('2026-01-01T00:00:07.500Z'));
    store.getState().commitStroke({ points: BORDER, closed: false });
    // Time passing during the deferred grade must not be counted.
    vi.setSystemTime(new Date('2026-01-01T00:00:20Z'));
    scheduler.flush();

    expect(store.getState().attempt?.elapsedMs).toBe(7500);
  });

  it('a grader failure reveals with an error rather than stranding the phase', async () => {
    const scheduler = installQueuedScheduler();
    const round = makeRound();
    installRounds([round]);
    const store = createGameStore();
    await store.getState().init();

    // A truth that will make the grader throw when it is walked.
    const broken = store.getState().round;
    expect(broken).not.toBeNull();
    Object.defineProperty(broken?.target ?? {}, 'truth', {
      get() {
        throw new Error('corrupt truth');
      },
    });

    store.getState().commitStroke({ points: BORDER, closed: false });
    scheduler.flush();

    expect(store.getState().phase).toBe('revealed');
    expect(store.getState().error).toBe('corrupt truth');
  });
});

/* ---------------------------------------------------------------- stats --- */

describe('computeStats', () => {
  it('is all zeros for an empty history', () => {
    expect(computeStats([])).toEqual(EMPTY_STATS);
  });

  it('tracks mean, best, streak and bestStreak across a scripted session', () => {
    // Threshold is 70: three good rounds, a break, then two more.
    const scores = [80, 90, 100, 40, 75, 95];
    const history = scores.map((score, i) => playedWith(score, `r${i}`));
    const stats = computeStats(history);

    expect(stats.played).toBe(6);
    expect(stats.totalScore).toBe(480);
    expect(stats.meanScore).toBe(80);
    expect(stats.bestScore).toBe(100);
    expect(stats.streak).toBe(2); // 75, 95 since the break
    expect(stats.bestStreak).toBe(3); // 80, 90, 100 before it
  });

  it('treats exactly the threshold as a pass and one below it as a break', () => {
    expect(computeStats([playedWith(STREAK_THRESHOLD)]).streak).toBe(1);
    expect(computeStats([playedWith(STREAK_THRESHOLD - 1)]).streak).toBe(0);
  });

  it('keeps bestStreak after the current streak is broken', () => {
    const history = [80, 80, 80, 80, 10].map((s, i) => playedWith(s, `r${i}`));
    const stats = computeStats(history);
    expect(stats.streak).toBe(0);
    expect(stats.bestStreak).toBe(4);
  });

  it('accumulates through the store across two rounds', async () => {
    const scheduler = installQueuedScheduler();
    installRounds([makeRound({ id: 'a' }), makeRound({ id: 'b' })]);
    const store = createGameStore();
    await store.getState().init();

    store.getState().commitStroke({ points: BORDER, closed: false });
    scheduler.flush();
    expect(store.getState().stats.streak).toBe(1);

    store.getState().newRound();
    store.getState().commitStroke({ points: [[-140, -40], [-139, -39]], closed: false });
    scheduler.flush();

    const stats = store.getState().stats;
    expect(stats.played).toBe(2);
    expect(stats.bestScore).toBe(100);
    expect(stats.streak).toBe(0); // broken by the wild guess
    expect(stats.bestStreak).toBe(1);
    expect(stats.meanScore).toBeCloseTo(stats.totalScore / 2, 9);
  });
});

/* ---------------------------------------------------------- persistence --- */

describe('persistence', () => {
  const settings: GameSettings = { mode: 'river', difficulty: 'hard', seedPolicy: 'daily' };
  const stats = { ...EMPTY_STATS, played: 3, totalScore: 210, meanScore: 70, bestScore: 90, streak: 2, bestStreak: 2 };

  it('round-trips stats and settings', () => {
    const storage = memoryStorage();
    setStorage(storage);

    writePersisted(stats, settings);
    expect(readPersisted()).toEqual({ stats, settings });
    expect(storage.map.size).toBe(1);
  });

  it('stores nothing but stats and settings', () => {
    const storage = memoryStorage();
    setStorage(storage);
    writePersisted(stats, settings);

    const raw = storage.map.get(PERSIST_KEY) ?? '';
    const parsed: unknown = JSON.parse(raw);
    expect(Object.keys(parsed as object).sort()).toEqual(['settings', 'stats', 'v']);
  });

  it('survives a storage that throws on write (Safari private mode)', () => {
    setStorage({
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {},
    });

    expect(() => {
      writePersisted(stats, settings);
    }).not.toThrow();
    expect(readPersisted()).toBeNull();
  });

  it('survives a storage that throws on read', () => {
    setStorage({
      getItem: () => {
        throw new Error('access denied');
      },
      setItem: () => {},
      removeItem: () => {},
    });
    expect(readPersisted()).toBeNull();
  });

  it('discards a payload from an older version and clears it', () => {
    const storage = memoryStorage();
    setStorage(storage);
    storage.map.set(
      PERSIST_KEY,
      JSON.stringify({ v: PERSIST_VERSION - 1, stats: { best: 12 }, settings: { mode: 'antarctica' } }),
    );

    expect(readPersisted()).toBeNull();
    expect(storage.map.has(PERSIST_KEY)).toBe(false);
  });

  it('discards a current-version payload whose shape is wrong', () => {
    const storage = memoryStorage();
    setStorage(storage);
    storage.map.set(
      PERSIST_KEY,
      JSON.stringify({ v: PERSIST_VERSION, stats, settings: { mode: 'atlantis', difficulty: 'hard', seedPolicy: 'daily' } }),
    );
    expect(readPersisted()).toBeNull();
  });

  it('discards unparseable json without throwing', () => {
    const storage = memoryStorage();
    setStorage(storage);
    storage.map.set(PERSIST_KEY, '{not json');
    expect(readPersisted()).toBeNull();
  });

  it('hydrates a new store from what a previous session wrote', async () => {
    const storage = memoryStorage();
    setStorage(storage);
    writePersisted(stats, settings);

    installQueuedScheduler();
    installRounds([makeRound()]);
    const store = createGameStore();

    expect(store.getState().settings).toEqual(settings);
    expect(store.getState().stats).toEqual(stats);

    // ...but the session history itself is never restored.
    expect(store.getState().history).toEqual([]);
    expect(store.getState().data).toBeNull();
  });

  it('starts from the defaults when nothing is stored', () => {
    setStorage(memoryStorage());
    const store = createGameStore();
    expect(store.getState().settings).toEqual(DEFAULT_SETTINGS);
    expect(store.getState().stats).toEqual(EMPTY_STATS);
  });

  it('writes through on a settings change and on a graded round', async () => {
    const storage = memoryStorage();
    setStorage(storage);
    const scheduler = installQueuedScheduler();
    installRounds([makeRound()]);
    const store = createGameStore();
    await store.getState().init();

    store.getState().setDifficulty('hard');
    expect(readPersisted()?.settings.difficulty).toBe('hard');

    store.getState().commitStroke({ points: BORDER, closed: false });
    scheduler.flush();
    expect(readPersisted()?.stats.played).toBe(1);
    expect(readPersisted()?.stats.bestScore).toBe(100);
  });
});

/* -------------------------------------------------------------- settings --- */

describe('store — settings', () => {
  it('changing the mode does not disturb the round on screen', async () => {
    const scheduler = installQueuedScheduler();
    installRounds([makeRound({ id: 'a' }), makeRound({ id: 'b' })]);
    const store = createGameStore();
    await store.getState().init();

    store.getState().commitStroke({ points: BORDER, closed: false });
    scheduler.flush();

    store.getState().setMode('river');
    expect(store.getState().settings.mode).toBe('river');
    expect(store.getState().phase).toBe('revealed');
    expect(store.getState().round?.id).toBe('a');
  });

  it('applies the new mode to the next round', async () => {
    installQueuedScheduler();
    const fake = installRounds([makeRound({ id: 'a' }), makeRound({ id: 'b' })]);
    const store = createGameStore();
    await store.getState().init();

    store.getState().setMode('country');
    store.getState().newRound();
    expect(fake.requests[1]?.mode).toBe('country');
  });

  it('asks for a seed only under the daily policy', async () => {
    installQueuedScheduler();
    const fake = installRounds([makeRound({ id: 'a' }), makeRound({ id: 'b' })]);
    const store = createGameStore();
    await store.getState().init();
    expect(fake.requests[0]?.seed).toBeUndefined();

    store.getState().setSeedPolicy('daily');
    store.getState().newRound();
    expect(fake.requests[1]?.seed).toMatch(/^\d{4}-\d{2}-\d{2}#\d+$/);
  });

  it('reset clears the session but keeps the settings and the loaded data', async () => {
    const scheduler = installQueuedScheduler();
    installRounds([makeRound({ id: 'a' }), makeRound({ id: 'b' })]);
    const store = createGameStore();
    await store.getState().init();

    store.getState().setDifficulty('hard');
    store.getState().commitStroke({ points: BORDER, closed: false });
    scheduler.flush();

    store.getState().reset();
    expect(store.getState().history).toEqual([]);
    expect(store.getState().stats).toEqual(EMPTY_STATS);
    expect(store.getState().settings.difficulty).toBe('hard');
    expect(store.getState().data).not.toBeNull();
    // A fresh round is generated rather than leaving an empty screen.
    expect(store.getState().phase).toBe('ready');
  });
});

/* ---------------------------------------------------------------- matches - */

/**
 * A fake plan, so a test about the store's match wiring does not have to load a
 * hundred megabytes of geodata to find out what happens at 0 HP. The planner
 * itself is tested against the real dataset in `match/match.test.ts`; what is
 * being checked here is the seam between it, the phase machine and the grade.
 */
function installMatchPlan(options: {
  total: number | null;
  modes?: GameMode[];
  notices?: string[];
  roundAt?: (index: number) => Round | null;
}): { plans: MatchConfig[] } {
  const plans: MatchConfig[] = [];
  setMatchApi({
    planMatch: (config): MatchPlan => {
      plans.push(config);
      const roundAt =
        options.roundAt ??
        ((index: number): Round | null =>
          options.total !== null && index >= options.total ? null : makeRound({ id: `m${index}` }));
      return {
        config,
        total: options.total,
        modes: options.modes ?? ['border'],
        notices: options.notices ?? [],
        entryAt: (index) =>
          roundAt(index) === null
            ? null
            : { index, mode: 'border', subjectId: `m${index}`, ordinal: index, seed: `s#${index}` },
        roundAt,
      };
    },
  });
  return { plans };
}

function matchConfig(overrides: Partial<MatchConfig> = {}): MatchConfig {
  return {
    format: 'fixed',
    difficulty: 'medium',
    quotas: [{ mode: 'border', count: 2 }],
    startingHp: 100,
    shuffle: false,
    seed: 'AB3K9',
    ...overrides,
  };
}

/** Commit a stroke and let the queued grade run, with a fixed score. */
function playRound(
  store: ReturnType<typeof createGameStore>,
  scheduler: { flush: () => void },
  score: number,
): void {
  setGradeScheduler((task) => {
    task();
  });
  const round = store.getState().round;
  if (round === null) throw new Error('no round to play');
  // Grade the truth against itself for 100, and something far away for 0-ish;
  // the store calls the real grader, so the score has to come from geometry.
  const points = score >= 100 ? round.target.truth : FAR_AWAY;
  store.getState().commitStroke({ points, closed: round.target.closed });
  scheduler.flush();
}

/** A stroke nowhere near BORDER — the grader scores this at 0. */
const FAR_AWAY: Position[] = [
  [-120.0, -30.0],
  [-119.0, -29.0],
  [-118.0, -28.0],
];

describe('matches — SPEC 4.1', () => {
  it('deals its rounds from the plan, not from the free-play generator', async () => {
    installQueuedScheduler();
    const fake = installRounds([makeRound({ id: 'free' })]);
    installMatchPlan({ total: 3 });
    const store = createGameStore();
    await store.getState().init();
    expect(fake.requests).toHaveLength(1);

    store.getState().startMatch(matchConfig());
    expect(store.getState().phase).toBe('ready');
    expect(store.getState().round?.id).toBe('m0');
    expect(store.getState().match?.index).toBe(0);
    expect(store.getState().match?.total).toBe(3);
    expect(store.getState().match?.status).toBe('active');
    // The free-play generator was not consulted for a match round.
    expect(fake.requests).toHaveLength(1);
  });

  it('carries the planner notices onto the match so the UI can show them', async () => {
    installQueuedScheduler();
    installRounds([makeRound()]);
    installMatchPlan({ total: 2, notices: ['the match was capped at 2'] });
    const store = createGameStore();
    await store.getState().init();
    store.getState().startMatch(matchConfig());
    expect(store.getState().match?.notices).toEqual(['the match was capped at 2']);
  });

  it('refuses to start a match the dataset cannot deal, without entering one', async () => {
    installQueuedScheduler();
    installRounds([makeRound()]);
    installMatchPlan({ total: 0, modes: [], notices: ['nothing to play'] });
    const store = createGameStore();
    await store.getState().init();

    store.getState().startMatch(matchConfig());
    expect(store.getState().match).toBeNull();
    expect(store.getState().error).toBe('nothing to play');
  });

  it('completes on the last round of a fixed match, and deals no more', async () => {
    const scheduler = installQueuedScheduler();
    installRounds([makeRound({ id: 'free' })]);
    installMatchPlan({ total: 2 });
    const store = createGameStore();
    await store.getState().init();
    store.getState().startMatch(matchConfig());

    playRound(store, scheduler, 100);
    expect(store.getState().match?.status).toBe('active');
    expect(store.getState().match?.index).toBe(1);

    store.getState().newRound();
    expect(store.getState().round?.id).toBe('m1');

    playRound(store, scheduler, 100);
    const match = store.getState().match;
    expect(match?.status).toBe('complete');
    expect(match?.index).toBe(2);
    expect(match?.results).toHaveLength(2);

    // The finish line holds: asking for another round leaves the reveal alone.
    const before = store.getState();
    store.getState().newRound();
    expect(store.getState().phase).toBe(before.phase);
    expect(store.getState().round?.id).toBe('m1');
  });

  it('records the whole round and attempt in the match result', async () => {
    const scheduler = installQueuedScheduler();
    installRounds([makeRound()]);
    installMatchPlan({ total: 2 });
    const store = createGameStore();
    await store.getState().init();
    store.getState().startMatch(matchConfig());
    playRound(store, scheduler, 100);

    const result = store.getState().match?.results[0];
    expect(result?.round.id).toBe('m0');
    expect(result?.attempt.grade.score).toBeGreaterThan(90);
    expect(result?.hpAfter).toBeNull();
  });

  it('kills a survival match at exactly zero HP', async () => {
    const scheduler = installQueuedScheduler();
    installRounds([makeRound()]);
    installMatchPlan({ total: null });
    const store = createGameStore();
    await store.getState().init();
    // 100 HP, a zero-scoring round costs exactly 100.
    store.getState().startMatch(matchConfig({ format: 'survival', startingHp: 100 }));
    expect(store.getState().match?.hp).toBe(100);

    playRound(store, scheduler, 0);
    const match = store.getState().match;
    expect(match?.results[0]?.attempt.grade.score).toBe(0);
    expect(match?.hp).toBe(0);
    expect(match?.status).toBe('dead');
    expect(match?.results).toHaveLength(1);

    // Dead is dead: no next round, even though the format is unbounded.
    store.getState().newRound();
    expect(store.getState().round?.id).toBe('m0');
    expect(store.getState().match?.status).toBe('dead');
  });

  it('survives a perfect round for free', async () => {
    const scheduler = installQueuedScheduler();
    installRounds([makeRound()]);
    installMatchPlan({ total: null });
    const store = createGameStore();
    await store.getState().init();
    store.getState().startMatch(matchConfig({ format: 'survival', startingHp: 100 }));
    playRound(store, scheduler, 100);
    expect(store.getState().match?.hp).toBeGreaterThan(90);
    expect(store.getState().match?.status).toBe('active');
  });

  it('abandons mid-stroke without disturbing the phase machine', async () => {
    const scheduler = installQueuedScheduler();
    installRounds([makeRound({ id: 'free' })]);
    installMatchPlan({ total: 3 });
    const store = createGameStore();
    await store.getState().init();
    store.getState().startMatch(matchConfig());

    store.getState().beginStroke();
    expect(store.getState().phase).toBe('drawing');

    store.getState().abandonMatch();
    expect(store.getState().match).toBeNull();
    // The round on screen and the stroke in progress are untouched.
    expect(store.getState().phase).toBe('drawing');
    expect(store.getState().round?.id).toBe('m0');

    // And the stroke still commits and grades, as free play.
    store.getState().commitStroke({ points: BORDER, closed: false });
    scheduler.flush();
    expect(store.getState().phase).toBe('revealed');
    expect(store.getState().history).toHaveLength(1);
    expect(store.getState().match).toBeNull();

    // Free play resumes from the ordinary generator.
    store.getState().newRound();
    expect(store.getState().round?.id).toBe('free');
  });

  it('abandoning while a grade is in flight still lets the grade land', async () => {
    const scheduler = installQueuedScheduler();
    installRounds([makeRound()]);
    installMatchPlan({ total: 3 });
    const store = createGameStore();
    await store.getState().init();
    store.getState().startMatch(matchConfig());

    store.getState().commitStroke({ points: BORDER, closed: false });
    expect(store.getState().phase).toBe('grading');
    store.getState().abandonMatch();
    scheduler.flush();

    // The one phase with no self-loop and one exit must still reach it.
    expect(store.getState().phase).toBe('revealed');
    expect(store.getState().attempt).not.toBeNull();
    expect(store.getState().match).toBeNull();
  });

  it('ignores startMatch while a stroke is being graded', async () => {
    const scheduler = installQueuedScheduler();
    installRounds([makeRound({ id: 'free' })]);
    installMatchPlan({ total: 3 });
    const store = createGameStore();
    await store.getState().init();

    store.getState().commitStroke({ points: BORDER, closed: false });
    expect(store.getState().phase).toBe('grading');
    store.getState().startMatch(matchConfig());
    expect(store.getState().match).toBeNull();
    expect(store.getState().phase).toBe('grading');

    scheduler.flush();
    expect(store.getState().phase).toBe('revealed');
  });

  it('disables retry and skip for the duration of a match', async () => {
    const scheduler = installQueuedScheduler();
    installRounds([makeRound({ id: 'free' })]);
    installMatchPlan({ total: 3 });
    const store = createGameStore();
    await store.getState().init();
    store.getState().startMatch(matchConfig());

    store.getState().skip();
    expect(store.getState().round?.id).toBe('m0');
    expect(store.getState().match?.index).toBe(0);

    playRound(store, scheduler, 100);
    expect(store.getState().phase).toBe('revealed');
    store.getState().retry();
    expect(store.getState().phase).toBe('revealed');

    // Both work again the moment the match is left.
    store.getState().abandonMatch();
    store.getState().retry();
    expect(store.getState().phase).toBe('ready');
  });

  it('reset leaves no match behind', async () => {
    const scheduler = installQueuedScheduler();
    installRounds([makeRound({ id: 'free' })]);
    installMatchPlan({ total: 3 });
    const store = createGameStore();
    await store.getState().init();
    store.getState().startMatch(matchConfig());
    playRound(store, scheduler, 100);

    store.getState().reset();
    expect(store.getState().match).toBeNull();
    expect(store.getState().round?.id).toBe('free');
  });

  it('leaves free play exactly as it was — match is null throughout', async () => {
    const scheduler = installQueuedScheduler();
    installRounds([makeRound({ id: 'a' }), makeRound({ id: 'b' })]);
    const store = createGameStore();
    await store.getState().init();
    expect(store.getState().match).toBeNull();

    store.getState().commitStroke({ points: BORDER, closed: false });
    scheduler.flush();
    expect(store.getState().history).toHaveLength(1);

    store.getState().newRound();
    store.getState().skip();
    store.getState().retry();
    expect(store.getState().match).toBeNull();
    expect(store.getState().phase).toBe('ready');
  });
});
