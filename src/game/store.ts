/**
 * The session store: one round at a time, a phase machine around it, and the
 * running record of how the player is doing.
 *
 * ## Why the phase machine is a table and not a pile of ifs
 *
 * Every phase transition here is driven by something asynchronous and
 * interruptible — a data load, a pointer stream, a grading pass, a player
 * jabbing "next" during the reveal. Scattering `if (phase === ...)` guards
 * through the actions means the illegal combinations are never written down
 * anywhere, so nobody can check that they are all handled.
 * `LEGAL_TRANSITIONS` below is the entire contract in six lines, and every
 * action asks it before moving. Anything absent from the table is a no-op: an
 * interface that ignores a command it cannot honour is annoying once, whereas
 * one that crashes or double-grades has lost the player's session.
 *
 * ## Why grading is scheduled rather than called
 *
 * `grade()` costs ~9 ms on a 2787-vertex ring — not enough to justify a worker,
 * plenty to eat the frame in which the committed stroke and the "grading" state
 * should have appeared. Run inline, the player lifts their finger, sees nothing
 * for a beat, then sees everything at once: the work is invisible and the app
 * looks stalled. So `commitStroke` sets the phase, returns, and lets the
 * browser paint; the scheduler runs the grade afterwards. The scheduler is
 * injectable so tests can make it synchronous rather than depending on
 * `requestAnimationFrame`, which does not exist in node.
 *
 * ## Where a match fits
 *
 * `match === null` is free play, and it is exactly the game this store has
 * always been: every action below behaves identically in that state, which is
 * the compatibility contract and not an accident. A match (SPEC 4.1) only ever
 * adds constraints on top — where the next round comes from (`@/game/match`'s
 * plan rather than the free-play generator), whether there IS a next round, and
 * what a bad score costs. It deliberately does not get its own phases: a round
 * inside a match is still loading/ready/drawing/grading/revealed, so the table
 * above stays the whole contract.
 *
 * No React in here beyond zustand itself, and the single DOM touch
 * (localStorage) is behind a guard, so the whole store runs in a node test.
 */

import { create } from 'zustand';
import type { StateCreator } from 'zustand';

import type { DrawnStroke, Grade } from '@/geo/types';
import { grade } from '@/scoring';
import type { GameData } from '@/game/rounds';
import { canGenerate, generateRound, loadGameData } from '@/game/rounds';
import type { MatchConfig, MatchPlan, MatchState } from '@/game/match';
import { advanceMatch, planMatch, startMatchState } from '@/game/match';
import {
  GAME_MODES,
  type Attempt,
  type Difficulty,
  type GameMode,
  type PlayedRound,
  type Round,
  type RoundPhase,
  type RoundRequest,
  type SessionStats,
} from './types';

/* --------------------------------------------------------------- settings - */

/**
 * Where a round's seed comes from.
 *   random — a fresh unseeded round every time.
 *   daily  — seeds derived from today's date, so every player gets the same
 *            sequence of rounds and the scores are comparable.
 */
export type SeedPolicy = 'random' | 'daily';

export interface GameSettings {
  mode: GameMode | 'mixed';
  difficulty: Difficulty;
  seedPolicy: SeedPolicy;
}

export const DEFAULT_SETTINGS: GameSettings = {
  mode: 'mixed',
  difficulty: 'medium',
  seedPolicy: 'random',
};

/**
 * Score at or above which a round extends the streak.
 *
 * 70 is not a fresh magic number: it is the grader's own 'Good' threshold
 * (`LABELS` in scoring/grade.ts). Reusing it means the UI cannot contradict
 * itself — everything the reveal screen calls Good or better keeps the streak
 * alive, and nothing else does.
 */
export const STREAK_THRESHOLD = 70;

export const EMPTY_STATS: SessionStats = {
  played: 0,
  meanScore: 0,
  bestScore: 0,
  streak: 0,
  bestStreak: 0,
  totalScore: 0,
};

/* ------------------------------------------------------------ persistence - */

/** The slice of `Storage` this module uses, so a test can pass a plain object. */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const PERSIST_KEY = 'cartographer:session';
/** Bumped whenever the persisted shape changes; older payloads are discarded. */
export const PERSIST_VERSION = 1;

interface PersistedSession {
  v: number;
  stats: SessionStats;
  settings: GameSettings;
}

let storageOverride: StorageLike | null | undefined;

/** Point persistence at a fake (tests), or disable it entirely with `null`. */
export function setStorage(storage: StorageLike | null | undefined): void {
  storageOverride = storage;
}

function getStorage(): StorageLike | null {
  if (storageOverride !== undefined) return storageOverride;
  try {
    // Not merely "is it defined": a browser with site data blocked throws on
    // the property ACCESS, before any read or write is attempted.
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function sanitiseStats(value: unknown): SessionStats | null {
  if (typeof value !== 'object' || value === null) return null;
  const s = value as Record<string, unknown>;
  const played = s['played'];
  const meanScore = s['meanScore'];
  const bestScore = s['bestScore'];
  const streak = s['streak'];
  const bestStreak = s['bestStreak'];
  const totalScore = s['totalScore'];
  if (!isFiniteNumber(played)) return null;
  if (!isFiniteNumber(meanScore)) return null;
  if (!isFiniteNumber(bestScore)) return null;
  if (!isFiniteNumber(streak)) return null;
  if (!isFiniteNumber(bestStreak)) return null;
  if (!isFiniteNumber(totalScore)) return null;
  return { played, meanScore, bestScore, streak, bestStreak, totalScore };
}

function sanitiseSettings(value: unknown): GameSettings | null {
  if (typeof value !== 'object' || value === null) return null;
  const s = value as Record<string, unknown>;
  const mode = s['mode'];
  const difficulty = s['difficulty'];
  const seedPolicy = s['seedPolicy'];
  // Spelled out rather than looped over GAME_MODES because a membership test
  // does not narrow `unknown`, and a cast here would defeat the whole point of
  // validating a payload that a user could have hand-edited.
  if (mode !== 'mixed' && mode !== 'border' && mode !== 'country' && mode !== 'river') return null;
  if (difficulty !== 'easy' && difficulty !== 'medium' && difficulty !== 'hard') return null;
  if (seedPolicy !== 'random' && seedPolicy !== 'daily') return null;
  return { mode, difficulty, seedPolicy };
}

/**
 * Read the persisted slice. Anything unexpected — absent, unparseable, written
 * by an older version, or hand-edited into nonsense — yields `null` and the
 * session starts fresh. Losing a score history is a shrug; failing to boot
 * because of a stale localStorage shape is not.
 */
export function readPersisted(): { stats: SessionStats; settings: GameSettings } | null {
  const storage = getStorage();
  if (storage === null) return null;
  try {
    const raw = storage.getItem(PERSIST_KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const record = parsed as Partial<PersistedSession>;
    if (record.v !== PERSIST_VERSION) {
      storage.removeItem(PERSIST_KEY);
      return null;
    }
    const stats = sanitiseStats(record.stats);
    const settings = sanitiseSettings(record.settings);
    if (stats === null || settings === null) {
      storage.removeItem(PERSIST_KEY);
      return null;
    }
    return { stats, settings };
  } catch {
    return null;
  }
}

/**
 * Persist stats and settings only. Never the round — it is regenerable from its
 * seed and would go stale against the next data build — and never `GameData`,
 * which is megabytes against a ~5 MB synchronous store.
 */
export function writePersisted(stats: SessionStats, settings: GameSettings): void {
  const storage = getStorage();
  if (storage === null) return;
  try {
    const payload: PersistedSession = { v: PERSIST_VERSION, stats, settings };
    storage.setItem(PERSIST_KEY, JSON.stringify(payload));
  } catch {
    // Safari in private mode throws QuotaExceededError on every write, and so
    // does a full disk. Neither is a reason to lose the round in progress.
  }
}

/* ----------------------------------------------------------------- rounds - */

/**
 * The round-generation surface, behind an indirection.
 *
 * Tests need a store that can be driven with hand-made rounds; the real
 * generator needs the entire vendored geodata set, which is far too heavy and
 * far too incidental to a test about phase transitions. Swapping one object is
 * a smaller and more honest seam than module mocking, and it is the same seam a
 * storybook or a demo mode would want.
 */
export interface RoundsApi {
  loadGameData(): Promise<GameData>;
  generateRound(request: RoundRequest, data: GameData): Round;
  canGenerate(mode: GameMode, difficulty: Difficulty, data: GameData): boolean;
}

const REAL_ROUNDS_API: RoundsApi = { loadGameData, generateRound, canGenerate };

let roundsApi: RoundsApi = REAL_ROUNDS_API;

export function setRoundsApi(api: RoundsApi): void {
  roundsApi = api;
}

export function resetRoundsApi(): void {
  roundsApi = REAL_ROUNDS_API;
}

/**
 * The match planner, behind its own indirection rather than folded into
 * `RoundsApi`.
 *
 * Two reasons for a second seam instead of a fourth member. It keeps every
 * existing `setRoundsApi({ ... })` call compiling, and it says what is true:
 * planning a match is a different concern from dealing a round, and a test
 * about the phase machine wants to fake one without knowing the other exists.
 */
export interface MatchApi {
  planMatch(config: MatchConfig, data: GameData): MatchPlan;
}

const REAL_MATCH_API: MatchApi = { planMatch };

let matchApi: MatchApi = REAL_MATCH_API;

export function setMatchApi(api: MatchApi): void {
  matchApi = api;
}

export function resetMatchApi(): void {
  matchApi = REAL_MATCH_API;
}

/* -------------------------------------------------------------- scheduler - */

export type GradeScheduler = (task: () => void) => void;

/**
 * Default: wait for the frame carrying the committed stroke to be painted, then
 * grade. `requestAnimationFrame` fires *before* paint, so the nested timeout is
 * what actually gets us past it. Falls back to a plain timeout wherever rAF
 * does not exist (node, workers).
 */
const defaultScheduler: GradeScheduler = (task) => {
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      setTimeout(task, 0);
    });
    return;
  }
  setTimeout(task, 0);
};

let scheduler: GradeScheduler = defaultScheduler;

/** Tests pass `(task) => task()` to make grading synchronous. */
export function setGradeScheduler(next: GradeScheduler | null): void {
  scheduler = next ?? defaultScheduler;
}

/* --------------------------------------------------------- phase machine - */

/**
 * Every legal move, self-loops included. Read it as "from -> phases you may
 * enter next".
 *
 *   loading  -> loading   retry a failed load / generate again
 *            -> ready     a round arrived
 *   ready    -> ready     idempotent re-arm (retry of an unattempted round)
 *            -> drawing   pen down
 *            -> grading   committed without a `beginStroke` (a programmatic or
 *                         replayed stroke)
 *            -> loading   skipped, or another round asked for
 *   drawing  -> drawing   a second pointerdown; the recorder restarts the line
 *            -> ready     stroke cancelled
 *            -> grading   stroke committed
 *            -> loading   abandoned mid-stroke to skip
 *   grading  -> revealed  the ONLY exit, and grading has NO self-loop. That
 *                         single omission is what makes a double commit grade
 *                         once, and what stops `newRound()` from leaving a
 *                         scheduled grade about to score a round that is no
 *                         longer on screen.
 *   revealed -> loading   next round
 *            -> ready     retry the same round
 */
const LEGAL_TRANSITIONS: Readonly<Record<RoundPhase, readonly RoundPhase[]>> = {
  loading: ['loading', 'ready'],
  ready: ['ready', 'drawing', 'grading', 'loading'],
  drawing: ['drawing', 'ready', 'grading', 'loading'],
  grading: ['revealed'],
  revealed: ['loading', 'ready'],
};

export function canEnter(from: RoundPhase, to: RoundPhase): boolean {
  return LEGAL_TRANSITIONS[from].includes(to);
}

/* ------------------------------------------------------------------ stats - */

/**
 * Stats are a pure fold over the session history rather than a running
 * accumulator. That is what makes `retry()` honest: a retry drops the previous
 * attempt at that round from the history and the numbers simply recompute — no
 * subtracting a score back out of a mean, and no `bestStreak` that cannot be
 * walked backwards.
 */
export function computeStats(history: readonly PlayedRound[]): SessionStats {
  let total = 0;
  let best = 0;
  let streak = 0;
  let bestStreak = 0;
  for (const played of history) {
    const score = played.attempt.grade.score;
    total += score;
    if (score > best) best = score;
    if (score >= STREAK_THRESHOLD) {
      streak++;
      if (streak > bestStreak) bestStreak = streak;
    } else {
      streak = 0;
    }
  }
  const played = history.length;
  return {
    played,
    meanScore: played === 0 ? 0 : total / played,
    bestScore: best,
    streak,
    bestStreak,
    totalScore: total,
  };
}

/* ------------------------------------------------------------------ store - */

export interface GameState {
  phase: RoundPhase;
  round: Round | null;
  /**
   * The match in progress, or `null` for free play.
   *
   * `null` is the state the game has always been in, and everything below
   * behaves exactly as it did when it is null — that is the compatibility
   * contract, not an accident of ordering. A match only ever ADDS constraints:
   * where the next round comes from, whether there is a next round at all, and
   * what a bad score costs.
   */
  match: MatchState | null;
  /** The graded attempt at the current round, once there is one. */
  attempt: Attempt | null;
  history: PlayedRound[];
  stats: SessionStats;
  settings: GameSettings;
  /** Loaded once per session; never persisted. */
  data: GameData | null;
  /** Human-readable failure, or null. Cleared by any action that recovers. */
  error: string | null;
  /**
   * When the current round became playable. `Attempt.elapsedMs` is measured
   * from here rather than from the first pointerdown, because the time spent
   * staring at the map working out where the border runs is the interesting
   * part of the answer.
   */
  readyAt: number | null;

  init: () => Promise<void>;
  /**
   * Begin a match and deal its first round. A no-op while a stroke is being
   * graded, for the same reason every other round-replacing action is: the
   * phase table says so.
   */
  startMatch: (config: MatchConfig) => void;
  /**
   * Leave the match. The round on screen is left exactly where it is — the
   * player may well be mid-reveal, and yanking it away to punish them for
   * quitting would be strange — but it stops counting, and `newRound()` deals
   * free rounds again from the next call.
   */
  abandonMatch: () => void;
  newRound: () => void;
  retry: () => void;
  beginStroke: () => void;
  cancelStroke: () => void;
  commitStroke: (stroke: DrawnStroke) => void;
  skip: () => void;
  setMode: (mode: GameMode | 'mixed') => void;
  setDifficulty: (difficulty: Difficulty) => void;
  setSeedPolicy: (policy: SeedPolicy) => void;
  reset: () => void;
}

function errorMessage(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  if (typeof cause === 'string') return cause;
  return 'Something went wrong.';
}

/** `YYYY-MM-DD` in local time — a daily challenge should turn over at the
 *  player's midnight, not UTC's. */
function dateKey(at: Date): string {
  const y = at.getFullYear();
  const m = `${at.getMonth() + 1}`.padStart(2, '0');
  const d = `${at.getDate()}`.padStart(2, '0');
  return `${y}-${m}-${d}`;
}

const initializer: StateCreator<GameState> = (set, get) => {
  /**
   * Guards a scheduled grade against the world moving on. Bumped by anything
   * that invalidates an in-flight grade; a grade whose token has gone stale
   * drops its result on the floor rather than scoring the wrong round.
   */
  let gradeToken = 0;
  let loadPromise: Promise<void> | null = null;

  const persistNow = (): void => {
    const state = get();
    writePersisted(state.stats, state.settings);
  };

  /** May the store move into `to` from wherever it is now? */
  const mayEnter = (to: RoundPhase): boolean => canEnter(get().phase, to);

  const seedFor = (settings: GameSettings, index: number): string | undefined => {
    if (settings.seedPolicy !== 'daily') return undefined;
    // Position within today's sequence, so "today's rounds" are a fixed list
    // rather than the same round over and over.
    return `${dateKey(new Date())}#${index}`;
  };

  /**
   * The plan for the current match, built once.
   *
   * `planMatch` shuffles three pools and is cheap, but it is called on every
   * round; more to the point, rebuilding it per round would make it very easy
   * for a future edit to introduce a dependence on something that changes
   * between rounds, and the sequence has to be a function of the seed alone.
   * One plan per (config, data) makes that structurally hard to break.
   */
  let plan: { config: MatchConfig; data: GameData; value: MatchPlan } | null = null;
  const planFor = (config: MatchConfig, data: GameData): MatchPlan => {
    if (plan !== null && plan.config === config && plan.data === data) return plan.value;
    const value = matchApi.planMatch(config, data);
    plan = { config, data, value };
    return value;
  };

  /** Deal the round the match says comes next. */
  const generateMatchRound = (match: MatchState, data: GameData): void => {
    if (match.status !== 'active') {
      // Nothing to deal, and nothing broken: the summary screen owns this
      // state. Left as an explicit branch so it cannot fall through into the
      // free-play generator and quietly deal a bonus round.
      set({ phase: 'loading', round: null, error: null, readyAt: null });
      return;
    }
    const round = planFor(match.config, data).roundAt(match.index);
    if (round === null) {
      set({
        phase: 'loading',
        error: `This match ran out of ${match.config.difficulty} rounds at round ${match.index + 1}.`,
      });
      return;
    }
    gradeToken++;
    set({ phase: 'ready', round, attempt: null, error: null, readyAt: Date.now() });
  };

  const generate = (): void => {
    const state = get();
    const data = state.data;
    if (data === null) {
      set({ error: 'Game data has not loaded yet.' });
      return;
    }

    if (state.match !== null) {
      generateMatchRound(state.match, data);
      return;
    }

    const { settings } = state;
    const wanted: readonly GameMode[] = settings.mode === 'mixed' ? GAME_MODES : [settings.mode];
    const usable = wanted.filter((mode) => roundsApi.canGenerate(mode, settings.difficulty, data));
    const only = usable.length === 1 ? usable[0] : undefined;
    if (usable.length === 0) {
      set({
        phase: 'loading',
        error: `No ${settings.mode} rounds are available at ${settings.difficulty}.`,
      });
      return;
    }

    // When 'mixed' has exactly one workable mode left, ask for that mode by
    // name rather than gambling that the generator's own random pick happens to
    // avoid the modes that cannot be built.
    const requestMode: GameMode | 'mixed' =
      settings.mode === 'mixed' && only !== undefined ? only : settings.mode;

    const request: RoundRequest = {
      mode: requestMode,
      difficulty: settings.difficulty,
      exclude: state.history.map((played) => played.round.id),
    };
    const seed = seedFor(settings, state.history.length);
    if (seed !== undefined) request.seed = seed;

    try {
      const round = roundsApi.generateRound(request, data);
      gradeToken++;
      set({ phase: 'ready', round, attempt: null, error: null, readyAt: Date.now() });
    } catch (cause) {
      set({ phase: 'loading', error: errorMessage(cause) });
    }
  };

  /** Leave the current round behind and build the next one. */
  const startNextRound = (): void => {
    if (!mayEnter('loading')) return;
    // A finished match has no next round. Dealing one would put a round on
    // screen that belongs to no match and counts for nothing, which reads as
    // the summary screen being broken.
    const match = get().match;
    if (match !== null && match.status !== 'active') return;
    gradeToken++;
    set({ phase: 'loading', round: null, attempt: null, error: null, readyAt: null });
    generate();
  };

  // Hydrated at construction so the very first render already shows the
  // player's own settings and their carried-over stats — a settings panel that
  // flickers from the defaults to the saved values looks broken.
  const persisted = readPersisted();

  return {
    phase: 'loading',
    round: null,
    match: null,
    attempt: null,
    history: [],
    stats: persisted?.stats ?? EMPTY_STATS,
    settings: persisted?.settings ?? DEFAULT_SETTINGS,
    data: null,
    error: null,
    readyAt: null,

    /**
     * Load the geodata once, then produce the first round. Safe to call from
     * several components' effects: the in-flight promise is shared, and a
     * second call after a successful load does nothing.
     */
    init: async (): Promise<void> => {
      if (get().data !== null) return;
      if (loadPromise !== null) return loadPromise;

      const run = async (): Promise<void> => {
        set({ phase: 'loading', error: null });
        try {
          const data = await roundsApi.loadGameData();
          set({ data });
          generate();
        } catch (cause) {
          // Stay in 'loading' with an error rather than inventing an 'error'
          // phase: `RoundPhase` is a shared contract, and the UI already has to
          // render "no round yet".
          set({ phase: 'loading', error: errorMessage(cause) });
        } finally {
          loadPromise = null;
        }
      };

      loadPromise = run();
      return loadPromise;
    },

    startMatch: (config: MatchConfig): void => {
      const data = get().data;
      if (data === null) {
        set({ error: 'Game data has not loaded yet.' });
        return;
      }
      // Same guard as every other action that replaces the round: grading has
      // exactly one legal exit and it is not this one.
      if (!mayEnter('loading')) return;

      const built = matchApi.planMatch(config, data);
      plan = { config, data, value: built };
      if (built.modes.length === 0) {
        set({ error: built.notices.join(' ') });
        return;
      }

      gradeToken++;
      set({
        match: startMatchState(config, built),
        phase: 'loading',
        round: null,
        attempt: null,
        error: null,
        readyAt: null,
      });
      generate();
    },

    abandonMatch: (): void => {
      if (get().match === null) return;
      // No gradeToken bump and no phase change on purpose. A stroke committed a
      // moment ago is still being graded; invalidating it would strand the
      // player in 'grading', which the phase table has no exit from. The grade
      // lands, sees `match === null`, and is simply recorded as free play.
      set({ match: null });
      plan = null;
    },

    newRound: (): void => {
      startNextRound();
    },

    /**
     * Replay the same round with a clean slate. The previous attempt at this
     * round is removed from the history first, so practising one hard border
     * does not quietly inflate the session average.
     */
    retry: (): void => {
      const state = get();
      const round = state.round;
      if (round === null) return;
      // A match is a comparable result. Redrawing a round whose answer is
      // already on screen is not something two players can compare, so retry is
      // unavailable for the duration — `abandonMatch()` is the way out.
      if (state.match !== null && state.match.status === 'active') return;
      if (!mayEnter('ready')) return;

      const last = state.history[state.history.length - 1];
      const history =
        last !== undefined && last.round.id === round.id
          ? state.history.slice(0, -1)
          : state.history;

      gradeToken++;
      set({
        phase: 'ready',
        attempt: null,
        error: null,
        readyAt: Date.now(),
        history,
        stats: computeStats(history),
      });
      persistNow();
    },

    beginStroke: (): void => {
      if (!mayEnter('drawing')) return;
      set({ phase: 'drawing' });
    },

    cancelStroke: (): void => {
      // Only a stroke in progress can be cancelled; from 'ready' this is
      // already true and from 'grading' it is far too late.
      if (get().phase !== 'drawing') return;
      set({ phase: 'ready' });
    },

    /**
     * Grade a committed stroke. Grading is deferred by one scheduler tick so
     * the 'grading' state and the committed ink get painted first; a second
     * commit while that is pending is rejected by the phase table, so a
     * double-fired pointerup grades exactly once.
     */
    commitStroke: (stroke: DrawnStroke): void => {
      const state = get();
      const round = state.round;
      if (round === null) return;
      if (!mayEnter('grading')) return;

      const elapsedMs = state.readyAt === null ? 0 : Math.max(0, Date.now() - state.readyAt);
      const token = ++gradeToken;
      set({ phase: 'grading', error: null });

      scheduler(() => {
        // The round may have been reset, skipped or replaced while we waited.
        if (gradeToken !== token || get().phase !== 'grading') return;

        let result: Grade;
        try {
          result = grade(stroke, round.target.truth, {
            toleranceKm: round.target.toleranceKm,
            closed: round.target.closed,
          });
        } catch (cause) {
          // A grader failure must not strand the player in 'grading' forever.
          set({ phase: 'revealed', error: errorMessage(cause) });
          return;
        }

        const attempt: Attempt = { stroke, grade: result, elapsedMs };
        const current = get();
        const history: PlayedRound[] = [...current.history, { round, attempt }];
        // Read the match HERE rather than at commit time: the player may have
        // abandoned while the grade was scheduled, and `advanceMatch` is what
        // decides whether this result ends the match, kills them, or neither.
        const match = current.match === null ? null : advanceMatch(current.match, round, attempt);
        set({ phase: 'revealed', attempt, history, stats: computeStats(history), match });
        persistNow();
      });
    },

    /**
     * Give up on this round and move on. It is not recorded: an unattempted
     * round is not a bad score. It does not break the streak either — breaking
     * it for declining to guess at a round the player has no way of knowing
     * would punish them for the generator's choice rather than their own.
     */
    skip: (): void => {
      // Also unavailable inside a match, and for a sharper reason than retry:
      // skipping would have to either consume a slot with no result (leaving
      // `results.length` and `index` disagreeing for the rest of the match) or
      // deal the same planned subject again, which is not a skip. Neither is
      // worth the complexity when abandoning already exists.
      const match = get().match;
      if (match !== null && match.status === 'active') return;
      startNextRound();
    },

    setMode: (mode: GameMode | 'mixed'): void => {
      if (get().settings.mode === mode) return;
      set((state) => ({ settings: { ...state.settings, mode } }));
      persistNow();
      // Deliberately does not regenerate. Changing the mode during a reveal
      // must not yank away the answer the player is still reading; the setting
      // takes effect on the next round.
    },

    setDifficulty: (difficulty: Difficulty): void => {
      if (get().settings.difficulty === difficulty) return;
      set((state) => ({ settings: { ...state.settings, difficulty } }));
      persistNow();
    },

    setSeedPolicy: (seedPolicy: SeedPolicy): void => {
      if (get().settings.seedPolicy === seedPolicy) return;
      set((state) => ({ settings: { ...state.settings, seedPolicy } }));
      persistNow();
    },

    /**
     * Wipe the session: history, stats, current round. Settings and the loaded
     * data survive — nobody clearing their score wants to re-pick their
     * difficulty or wait for the geodata a second time.
     */
    reset: (): void => {
      gradeToken++;
      plan = null;
      set({
        phase: 'loading',
        round: null,
        match: null,
        attempt: null,
        history: [],
        stats: EMPTY_STATS,
        error: null,
        readyAt: null,
      });
      persistNow();
      if (get().data !== null) generate();
    },
  };
};

/**
 * A fresh, independent store. The app uses the single `useGameStore` below;
 * this exists so tests (and any future side-by-side preview) get their own
 * hydration, their own history and their own grade token instead of fighting
 * over a module-level singleton.
 */
export function createGameStore() {
  return create<GameState>(initializer);
}

export const useGameStore = createGameStore();
