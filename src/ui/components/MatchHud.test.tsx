/** @vitest-environment jsdom */

/**
 * The HUD's two jobs: say where you are, and make damage legible.
 *
 * The damage figure is the difference between two renders, which is exactly
 * the kind of thing that works in the browser and silently stops working after
 * a refactor. So it is tested by rerendering with less health and asserting
 * both the badge and the announcement — and by rerendering with MORE health (a
 * rematch) and asserting that no phantom damage appears.
 */

import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

import type { MatchConfig, MatchRoundResult, MatchState } from '@/game/match';
import type { Attempt, Round } from '@/game/types';
import type { Grade, Line } from '@/geo/types';
import { AppThemeProvider } from '@/ui/theme';
import { MatchHud } from './MatchHud';

const TRUTH: Line = [
  [0, 0],
  [1, 0],
];

function makeRound(id: string): Round {
  return {
    id,
    mode: 'border',
    difficulty: 'medium',
    seed: id,
    prompt: { title: 'Draw the border', subject: 'between A and B', instruction: 'Trace it.' },
    layers: [],
    markers: [],
    target: { closed: false, truth: TRUTH, toleranceKm: 50, lengthKm: 100 },
    view: { fitTo: [-1, -1, 2, 1], padding: 24, kind: 'naturalEarth1' },
    reveal: { title: 'A–B', facts: [] },
  };
}

function makeResult(score: number, hpAfter: number | null): MatchRoundResult {
  const grade: Grade = {
    score,
    meanErrorKm: 5,
    maxErrorKm: 9,
    coverage: 1,
    label: 'Good',
  };
  const attempt: Attempt = { stroke: { points: TRUTH, closed: false }, grade, elapsedMs: 1000 };
  return { round: makeRound(`r${score}`), attempt, hpAfter };
}

function config(overrides: Partial<MatchConfig> = {}): MatchConfig {
  return {
    format: 'fixed',
    difficulty: 'medium',
    quotas: [{ mode: 'border', count: 6 }],
    startingHp: 100,
    shuffle: true,
    seed: 'AB12C',
    ...overrides,
  };
}

function state(overrides: Partial<MatchState> = {}): MatchState {
  return {
    config: config(),
    index: 0,
    total: 6,
    results: [],
    hp: null,
    status: 'active',
    ...overrides,
  };
}

function renderHud(match: MatchState) {
  return render(
    <AppThemeProvider>
      <MatchHud match={match} />
    </AppThemeProvider>,
  );
}

afterEach(cleanup);

describe('the round counter', () => {
  it('counts from one and states the total for a fixed match', () => {
    const { rerender } = renderHud(state());
    expect(screen.getByText('Round 1 of 6')).toBeInTheDocument();

    rerender(
      <AppThemeProvider>
        <MatchHud match={state({ index: 2, results: [makeResult(80, null), makeResult(70, null)] })} />
      </AppThemeProvider>,
    );
    expect(screen.getByText('Round 3 of 6')).toBeInTheDocument();
  });

  it('has no total to state in an endless match', () => {
    renderHud(state({ config: config({ format: 'endless' }), total: null, index: 4 }));
    expect(screen.getByText('Round 5')).toBeInTheDocument();
  });
});

describe('the health bar', () => {
  const survival = (hp: number, results: MatchRoundResult[] = []): MatchState =>
    state({
      config: config({ format: 'survival', startingHp: 100 }),
      total: null,
      hp,
      results,
      index: results.length,
    });

  it('is absent unless the match is survival', () => {
    renderHud(state());
    expect(screen.queryByText(/\/ 100$/)).toBeNull();
  });

  it('shows the health, and the damage, when a round lands', () => {
    const { rerender } = renderHud(survival(100));
    expect(screen.getByText('100 / 100')).toBeInTheDocument();
    expect(screen.queryByText('-15')).toBeNull();

    // A round scored 85: SPEC 4.1 says that costs 100 - 85 = 15.
    rerender(
      <AppThemeProvider>
        <MatchHud match={survival(85, [makeResult(85, 85)])} />
      </AppThemeProvider>,
    );

    expect(screen.getByText('85 / 100')).toBeInTheDocument();
    expect(screen.getByText('-15')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Lost 15 health. 85 left.');
  });

  it('never shows negative health, and reports the fatal blow', () => {
    const { rerender } = renderHud(survival(20, [makeResult(80, 20)]));
    rerender(
      <AppThemeProvider>
        <MatchHud match={survival(0, [makeResult(80, 20), makeResult(30, 0)])} />
      </AppThemeProvider>,
    );

    expect(screen.getByText('0 / 100')).toBeInTheDocument();
    expect(screen.getByText('-20')).toBeInTheDocument();
  });

  it('does not invent damage when health goes back up', () => {
    const { rerender } = renderHud(survival(40, [makeResult(60, 40)]));
    // A rematch: same config, health restored.
    rerender(
      <AppThemeProvider>
        <MatchHud match={survival(100)} />
      </AppThemeProvider>,
    );

    expect(screen.getByText('100 / 100')).toBeInTheDocument();
    expect(screen.queryByText(/^-\d+$/)).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('');
  });

  it('counts rounds survived once there are some', () => {
    renderHud(survival(70, [makeResult(80, 90), makeResult(80, 70)]));
    expect(screen.getByText('Round 3 · 2 survived')).toBeInTheDocument();
  });
});
