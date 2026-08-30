/** @vitest-environment jsdom */

/**
 * What the results screen owes the player: correct arithmetic, an honest
 * account of a survival death, and two clearly different ways to play again.
 *
 * The rematch button is tested for the thing that is invisible and easy to get
 * wrong — that it hands back the SAME seed. A rematch that silently reseeds
 * looks identical on screen and destroys the only comparison the format
 * offers.
 *
 * Reduced motion is stubbed on so the totals are their final values on the
 * first frame; the count-up itself is `useCountUp`'s own test.
 */

import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import type { MatchConfig, MatchRoundResult, MatchState } from '@/game/match';
import type { Attempt, GameMode, Round } from '@/game/types';
import type { Grade, Line } from '@/geo/types';
import { AppThemeProvider } from '@/ui/theme';
import { ResultsScreen } from './ResultsScreen';

vi.mock('@/game/share', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/game/share')>()),
  encodeMatchCode: () => 'CTG-9F3K-2M7Q',
}));

const TRUTH: Line = [
  [0, 0],
  [1, 0],
];

function makeResult(
  subject: string,
  mode: GameMode,
  score: number,
  hpAfter: number | null,
): MatchRoundResult {
  const round: Round = {
    id: `${mode}:${subject}`,
    mode,
    difficulty: 'medium',
    seed: subject,
    prompt: { title: 'Draw', subject, instruction: 'Trace it.' },
    layers: [],
    markers: [],
    target: { closed: false, truth: TRUTH, toleranceKm: 50, lengthKm: 100 },
    view: { fitTo: [-1, -1, 2, 1], padding: 24, kind: 'naturalEarth1' },
    reveal: { title: subject, facts: [] },
  };
  const grade: Grade = { score, meanErrorKm: 5, maxErrorKm: 9, coverage: 1, label: 'Good' };
  const attempt: Attempt = { stroke: { points: TRUTH, closed: false }, grade, elapsedMs: 1000 };
  return { round, attempt, hpAfter };
}

const FIXED_CONFIG: MatchConfig = {
  format: 'fixed',
  difficulty: 'medium',
  quotas: [
    { mode: 'border', count: 2 },
    { mode: 'river', count: 1 },
  ],
  startingHp: 100,
  shuffle: true,
  seed: 'AB12C',
};

function fixedMatch(): MatchState {
  return {
    config: FIXED_CONFIG,
    index: 3,
    total: 3,
    results: [
      makeResult('between France and Germany', 'border', 90, null),
      makeResult('the Danube', 'river', 60, null),
      makeResult('between Peru and Chile', 'border', 30, null),
    ],
    hp: null,
    status: 'complete',
    notices: [],
  };
}

function deadMatch(): MatchState {
  return {
    config: { ...FIXED_CONFIG, format: 'survival', startingHp: 100 },
    index: 2,
    total: null,
    results: [
      makeResult('the Danube', 'river', 85, 85),
      makeResult('the Godavari', 'river', 10, 0),
    ],
    hp: 0,
    status: 'dead',
  };
}

function renderResults(match: MatchState, handlers: Partial<Record<string, () => void>> = {}) {
  const onRematch = vi.fn();
  const onNewMatch = vi.fn();
  const onHome = handlers['onHome'] ?? vi.fn();
  render(
    <AppThemeProvider>
      <ResultsScreen
        match={match}
        onRematch={onRematch}
        onNewMatch={onNewMatch}
        onHome={onHome}
      />
    </AppThemeProvider>,
  );
  return { onRematch, onNewMatch, onHome };
}

beforeEach(() => {
  // Reduced motion on: the totals must be final on the first render.
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        matches: query.includes('prefers-reduced-motion'),
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList,
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a completed fixed match', () => {
  it('totals, averages and lists every round', () => {
    renderResults(fixedMatch());

    expect(screen.getByRole('heading', { name: 'Match complete' })).toBeInTheDocument();
    expect(screen.getByText('3 rounds · 2 border, 1 river · medium')).toBeInTheDocument();

    // 90 + 60 + 30 = 180, mean 60, best 90. Read off the figures by their own
    // labels: the plain numbers also appear in the per-round list below.
    const figure = (label: string): string | null | undefined =>
      screen.getByText(label).parentElement?.firstElementChild?.textContent;
    expect(figure('Total score')).toBe('180');
    expect(figure('Average')).toBe('60');
    expect(figure('Best round')).toBe('90');
    expect(figure('Rounds')).toBe('3');
    expect(
      screen.getByText('Match complete. 3 rounds, 180 points in total, average 60.'),
    ).toBeInTheDocument();

    expect(screen.getByText('between France and Germany')).toBeInTheDocument();
    expect(screen.getByText('the Danube')).toBeInTheDocument();
    expect(screen.getByText('between Peru and Chile')).toBeInTheDocument();
  });

  it('offers a rematch on the SAME seed and a new match on a different one', () => {
    const { onRematch, onNewMatch } = renderResults(fixedMatch());

    fireEvent.click(screen.getByRole('button', { name: /play the same rounds/i }));
    expect(onRematch).toHaveBeenCalledWith(FIXED_CONFIG);

    fireEvent.click(screen.getByRole('button', { name: /new match/i }));
    const fresh = onNewMatch.mock.calls[0]?.[0] as MatchConfig;
    expect(fresh.seed).not.toBe(FIXED_CONFIG.seed);
    expect(fresh.quotas).toEqual(FIXED_CONFIG.quotas);
    expect(fresh.format).toBe('fixed');
  });

  it('makes the code copyable from here too', () => {
    renderResults(fixedMatch());
    expect(screen.getByText('CTG-9F3K-2M7Q')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /copy/i })).toBeInTheDocument();
  });

  it('goes back to the menu', () => {
    const onHome = vi.fn();
    renderResults(fixedMatch(), { onHome });
    fireEvent.click(screen.getByRole('button', { name: /menu/i }));
    expect(onHome).toHaveBeenCalled();
  });
});

describe('a survival death', () => {
  it('says so, counts the rounds, and marks the fatal one', () => {
    renderResults(deadMatch());

    expect(screen.getByRole('heading', { name: 'Out of health' })).toBeInTheDocument();
    // Two rounds were played; the second one killed them, so one was survived
    // — which is what the HUD said during the match.
    const figure = (label: string): string | null | undefined =>
      screen.getByText(label).parentElement?.firstElementChild?.textContent;
    expect(figure('Rounds survived')).toBe('1');
    expect(figure('Rounds played')).toBe('2');
    expect(screen.getByText('this one finished you', { exact: false })).toBeInTheDocument();
    // The round before it reports the health it left behind.
    expect(screen.getByText('Rivers · 85 HP left')).toBeInTheDocument();
  });
});

describe('planner notices', () => {
  it('reports a capped quota rather than hiding it', () => {
    const match = fixedMatch();
    match.notices = ['Asked for 9 river rounds but only 3 exist; the match was capped at 3.'];
    renderResults(match);
    expect(screen.getByText(/capped at 3/i)).toBeInTheDocument();
  });
});
