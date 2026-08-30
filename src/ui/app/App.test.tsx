/** @vitest-environment jsdom */

/**
 * The whole product, end to end, with only the map replaced.
 *
 * `MapStage` becomes a button that reports one finished stroke — these tests
 * are about the shell's contract with the store (which screen is showing, what
 * the counter says, what a bad round costs, whether a share code really
 * reproduces a match) and none of that needs a canvas. The map lane tests the
 * map.
 *
 * `planMatch` is faked, but `encodeMatchCode`/`decodeMatchCode` are REAL. That
 * split is deliberate: the share promise is "your friend gets the same rounds",
 * and the only way to test it is to let the real codec carry a real config
 * across a real remount and then check that the rounds a deterministic planner
 * deals from the far side are the same ones. Faking the codec here would test
 * that a mock returns what it was told to.
 *
 * The store is a module singleton, so each test rebuilds its slice explicitly
 * rather than relying on whatever the previous test left behind.
 */

import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import type { DrawnStroke, Line } from '@/geo/types';
import type { GameData } from '@/game/rounds';
import type { GameMode, Round } from '@/game/types';
import type { MatchConfig, MatchPlan, PlanEntry } from '@/game/match';
import { quotaCount, quotaModes } from '@/game/match';
import {
  EMPTY_STATS,
  DEFAULT_SETTINGS,
  resetMatchApi,
  resetRoundsApi,
  setGradeScheduler,
  setMatchApi,
  setRoundsApi,
  setStorage,
  useGameStore,
} from '@/game/store';
import { AppThemeProvider } from '@/ui/theme';
import App from '@/App';
import { INTRO_KEY } from '@/ui/app/useFirstRun';
import { SETUP_KEY } from '@/ui/app/useSetupState';

/* ------------------------------------------------------------- fake stage - */

/**
 * The score a drawn stroke gets. Set per test: the shell's behaviour depends
 * on the number (survival damage, streaks), so the number is an input.
 */
const stage = vi.hoisted(() => {
  const stroke: DrawnStroke = {
    points: [
      [0, 0],
      [1, 0],
      [2, 0],
    ],
    closed: false,
  };
  return { strokes: 0, stroke, score: 85 };
});

interface FakeStageProps {
  onBeginStroke: () => void;
  onCancelStroke: () => void;
  onCommitStroke: (stroke: DrawnStroke) => void;
}

vi.mock('@/ui/map', async () => {
  const react = await import('react');
  const MapStage = react.forwardRef<unknown, FakeStageProps>(function MapStage(props, ref) {
    react.useImperativeHandle(ref, () => ({
      undo: () => {
        stage.strokes = Math.max(0, stage.strokes - 1);
      },
      clear: () => {
        stage.strokes = 0;
      },
      hasInk: () => stage.strokes > 0,
      zoomIn: () => undefined,
      zoomOut: () => undefined,
      resetView: () => undefined,
      getZoom: () => 1,
    }));
    return react.createElement(
      'button',
      {
        type: 'button',
        onClick: () => {
          props.onBeginStroke();
          stage.strokes += 1;
          props.onCommitStroke(stage.stroke);
        },
      },
      'draw a stroke',
    );
  });
  return { MapStage };
});

/**
 * The grader, replaced by the dial above. Real grading would make every
 * assertion in this file depend on the scoring lane's calibration, which is
 * exactly the coupling that makes a shell test fragile.
 */
vi.mock('@/scoring', () => ({
  grade: () => ({
    score: stage.score,
    meanErrorKm: 8,
    maxErrorKm: 20,
    coverage: 1,
    label: 'Good',
  }),
}));

/* -------------------------------------------------------------- fake plan - */

const TRUTH: Line = [
  [0, 0],
  [1, 0],
  [2, 0],
];

/**
 * A subject that is a pure function of (seed, mode, ordinal) — which is the
 * contract the real planner makes. It is what lets the share test assert "the
 * same first round came back" rather than "a round came back".
 */
function subjectFor(seed: string, mode: GameMode, ordinal: number): string {
  return `${mode}-${seed}-${ordinal}`;
}

function makeRound(id: string, mode: GameMode): Round {
  return {
    id,
    mode,
    difficulty: 'medium',
    seed: id,
    prompt: {
      title: 'Draw it',
      subject: id,
      instruction: 'Trace from one end to the other.',
    },
    layers: [],
    markers: [],
    target: { closed: false, truth: TRUTH, toleranceKm: 50, lengthKm: 222 },
    view: { fitTo: [-1, -1, 3, 1], padding: 24, kind: 'naturalEarth1' },
    reveal: { title: id, facts: ['A fact.'] },
  };
}

/** Blocks, in GAME_MODES order — deterministic and easy to read in a failure. */
function fakePlan(config: MatchConfig): MatchPlan {
  const modes = quotaModes(config);
  const slots: GameMode[] = [];
  if (config.format === 'fixed') {
    for (const mode of modes) {
      for (let i = 0; i < quotaCount(config, mode); i++) slots.push(mode);
    }
  }
  const total = config.format === 'fixed' ? slots.length : null;

  const entryAt = (index: number): PlanEntry | null => {
    if (index < 0) return null;
    const mode = total === null ? modes[index % modes.length] : slots[index];
    if (mode === undefined) return null;
    const ordinal =
      total === null
        ? Math.floor(index / modes.length)
        : slots.slice(0, index).filter((m) => m === mode).length;
    return {
      index,
      mode,
      subjectId: subjectFor(config.seed, mode, ordinal),
      ordinal,
      seed: `${config.seed}#${index}`,
    };
  };

  return {
    config,
    total,
    modes,
    notices: [],
    entryAt,
    roundAt: (index) => {
      const entry = entryAt(index);
      return entry === null ? null : makeRound(entry.subjectId, entry.mode);
    },
  };
}

const FAKE_DATA = {} as GameData;

/* ------------------------------------------------------------------ setup - */

function renderApp() {
  return render(
    <AppThemeProvider>
      <App />
    </AppThemeProvider>,
  );
}

async function atHome() {
  return screen.findByRole('heading', { name: 'Cartographer' });
}

/** Draw, submit, and wait for the score sheet. */
function playARound() {
  fireEvent.click(screen.getByRole('button', { name: 'draw a stroke' }));
  fireEvent.click(screen.getByRole('button', { name: /submit/i }));
}

beforeEach(() => {
  setStorage(null);
  // Grade inline so a click on Submit produces a score within the same act().
  setGradeScheduler((task) => {
    task();
  });
  stage.strokes = 0;
  stage.score = 85;
  setRoundsApi({
    loadGameData: async () => FAKE_DATA,
    generateRound: () => makeRound('free-play', 'border'),
    canGenerate: () => true,
  });
  setMatchApi({ planMatch: (config) => fakePlan(config) });
  useGameStore.setState({
    phase: 'loading',
    round: null,
    match: null,
    attempt: null,
    history: [],
    stats: EMPTY_STATS,
    settings: { ...DEFAULT_SETTINGS },
    data: null,
    error: null,
    readyAt: null,
  });
  window.localStorage.clear();
  window.localStorage.setItem(INTRO_KEY, '1');
});

afterEach(() => {
  cleanup();
  resetRoundsApi();
  resetMatchApi();
  setGradeScheduler(null);
  setStorage(undefined);
  window.localStorage.clear();
});

/* ------------------------------------------------------------------ tests - */

describe('the home screen', () => {
  it('is the front door, and offers the default match in one tap', async () => {
    renderApp();
    await atHome();

    expect(screen.getByText('6 rounds · 2 border, 2 country, 2 river · medium')).toBeInTheDocument();

    const play = await screen.findByRole('button', { name: 'Play' });
    expect(play).toBeEnabled();
    fireEvent.click(play);

    await screen.findByText('Round 1 of 6');
    expect(useGameStore.getState().match?.config.format).toBe('fixed');
  });

  it('waits for the geodata rather than failing the tap', async () => {
    const gate: { release: () => void } = { release: () => undefined };
    setRoundsApi({
      loadGameData: () =>
        new Promise<GameData>((resolve) => {
          gate.release = () => {
            resolve(FAKE_DATA);
          };
        }),
      generateRound: () => makeRound('free-play', 'border'),
      canGenerate: () => true,
    });

    renderApp();
    await atHome();
    expect(screen.getByRole('button', { name: /loading the world/i })).toBeDisabled();

    gate.release();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Play' })).toBeEnabled();
    });
  });

  it('says so when the geodata never arrives', async () => {
    setRoundsApi({
      loadGameData: () => Promise.reject(new Error('countries-50m.topo.json: 404')),
      generateRound: () => makeRound('free-play', 'border'),
      canGenerate: () => true,
    });

    renderApp();
    await screen.findByText('The map data did not load');
    expect(screen.getByRole('alert')).toHaveTextContent('countries-50m.topo.json: 404');
  });

  it('remembers the configuration between visits', async () => {
    renderApp();
    await atHome();
    fireEvent.click(screen.getByRole('button', { name: 'Rivers' }));
    expect(screen.getByText('4 rounds · 2 border, 2 country · medium')).toBeInTheDocument();

    cleanup();
    renderApp();
    await atHome();
    expect(screen.getByText('4 rounds · 2 border, 2 country · medium')).toBeInTheDocument();
    expect(window.localStorage.getItem(SETUP_KEY)).toContain('"format":"fixed"');
  });
});

describe('a fixed match', () => {
  async function startFixed() {
    renderApp();
    await atHome();
    fireEvent.click(await screen.findByRole('button', { name: 'Play' }));
    return screen.findByText('Round 1 of 6');
  }

  it('advances the round counter as rounds are played', async () => {
    await startFixed();

    playARound();
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: /next round/i }));

    await screen.findByText('Round 2 of 6');

    playARound();
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: /next round/i }));

    await screen.findByText('Round 3 of 6');
    expect(useGameStore.getState().match?.results).toHaveLength(2);
  });

  it('holds the reveal on the last round, then shows the results', async () => {
    await startFixed();

    for (let round = 1; round <= 6; round++) {
      await screen.findByText(`Round ${round} of 6`);
      playARound();
      await screen.findByRole('dialog');
      if (round < 6) {
        fireEvent.click(screen.getByRole('button', { name: /next round/i }));
      }
    }

    // The match is over, but the reveal — the truth drawn next to the player's
    // line — is still on screen until they ask to leave it.
    expect(useGameStore.getState().match?.status).toBe('complete');
    const seeResults = screen.getByRole('button', { name: /see results/i });
    expect(seeResults).toBeInTheDocument();

    fireEvent.click(seeResults);

    await screen.findByRole('heading', { name: 'Match complete' });
    // 6 rounds at 85. Asserted through the live region rather than the big
    // number, which is mid count-up on the frame this runs on.
    expect(screen.getByText(/6 rounds, 510 points in total, average 85/)).toBeInTheDocument();
    expect(screen.getByText('Total score')).toBeInTheDocument();
  });

  it('goes back to the menu when the match is abandoned', async () => {
    await startFixed();
    fireEvent.click(screen.getByRole('button', { name: 'Quit match' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Leave' }));

    await atHome();
    expect(useGameStore.getState().match).toBeNull();
  });
});

describe('a survival match', () => {
  async function startSurvival(score: number) {
    stage.score = score;
    renderApp();
    await atHome();
    fireEvent.click(screen.getByRole('button', { name: 'Survival' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Play' }));
    return screen.findByText('100 / 100');
  }

  it('subtracts 100 minus the score, and shows the damage', async () => {
    await startSurvival(85);

    playARound();
    await screen.findByRole('dialog');

    await screen.findByText('85 / 100');
    expect(screen.getByText('-15')).toBeInTheDocument();
    expect(useGameStore.getState().match?.hp).toBe(85);
  });

  it('ends the match when health runs out', async () => {
    // 100 - 20 = 80 per round: dead on the second.
    await startSurvival(20);

    playARound();
    await screen.findByRole('dialog');
    await screen.findByText('20 / 100');
    fireEvent.click(screen.getByRole('button', { name: /next round/i }));

    await screen.findByText('Round 2 · 1 survived');
    playARound();
    await screen.findByRole('dialog');

    expect(useGameStore.getState().match?.status).toBe('dead');
    fireEvent.click(screen.getByRole('button', { name: /see results/i }));

    await screen.findByRole('heading', { name: 'Out of health' });
    expect(screen.getByText('Rounds survived')).toBeInTheDocument();
    expect(screen.getByText(/this one finished you/i)).toBeInTheDocument();
  });
});

describe('the share code', () => {
  it('reproduces the SAME first round on a fresh page load', async () => {
    renderApp();
    await atHome();

    // The host's code, straight off the home screen.
    const code = screen.getByText(/^CTG-/).textContent ?? '';
    expect(code).toMatch(/^CTG(-[0-9A-Z]{4})+$/);

    fireEvent.click(await screen.findByRole('button', { name: 'Play' }));
    const hostSubject = (await screen.findByRole('heading', { level: 1 })).textContent;
    expect(hostSubject).toBeTruthy();

    // A completely fresh app — the friend's machine.
    cleanup();
    useGameStore.setState({
      phase: 'loading',
      round: null,
      match: null,
      attempt: null,
      history: [],
      stats: EMPTY_STATS,
      settings: { ...DEFAULT_SETTINGS },
      data: null,
      error: null,
      readyAt: null,
    });
    window.localStorage.clear();
    window.localStorage.setItem(INTRO_KEY, '1');

    renderApp();
    await atHome();
    fireEvent.change(screen.getByLabelText(/match code/i), { target: { value: code } });
    fireEvent.click(screen.getByRole('button', { name: /check/i }));
    fireEvent.click(await screen.findByRole('button', { name: /play these rounds/i }));

    const guestSubject = (await screen.findByRole('heading', { level: 1 })).textContent;
    expect(guestSubject).toBe(hostSubject);
  });

  it('accepts a code typed in lower case with no dashes', async () => {
    renderApp();
    await atHome();
    const code = screen.getByText(/^CTG-/).textContent ?? '';

    fireEvent.change(screen.getByLabelText(/match code/i), {
      target: { value: `  ${code.replace(/-/g, '').toLowerCase()}  ` },
    });
    fireEvent.click(screen.getByRole('button', { name: /check/i }));

    expect(await screen.findByRole('button', { name: /play these rounds/i })).toBeInTheDocument();
  });

  it('rejects a corrupted code with a message the player can act on', async () => {
    renderApp();
    await atHome();
    const code = screen.getByText(/^CTG-/).textContent ?? '';
    // One transposed character: the checksum must catch it.
    const broken = `${code.slice(0, -1)}${code.endsWith('0') ? '1' : '0'}`;

    fireEvent.change(screen.getByLabelText(/match code/i), { target: { value: broken } });
    fireEvent.click(screen.getByRole('button', { name: /check/i }));

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(/did not work/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /play these rounds/i })).toBeNull();
  });
});

describe('the play surface', () => {
  async function startFixed() {
    renderApp();
    await atHome();
    fireEvent.click(await screen.findByRole('button', { name: 'Play' }));
    return screen.findByText('Round 1 of 6');
  }

  it('keeps Submit disabled until there is ink, and after it is cleared', async () => {
    await startFixed();

    expect(screen.getByRole('button', { name: /submit/i })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'draw a stroke' }));
    expect(screen.getByRole('button', { name: /submit/i })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Clear drawing' }));
    expect(screen.getByRole('button', { name: /submit/i })).toBeDisabled();
  });

  it('dismisses the score with Escape and brings it back', async () => {
    await startFixed();
    playARound();
    await screen.findByRole('dialog');

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    fireEvent.click(screen.getByRole('button', { name: /show score/i }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });
});
