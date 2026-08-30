/** @vitest-environment jsdom */

/**
 * The reveal sheet's two promises to the player: the score is announced, and
 * the count-up is a courtesy that `prefers-reduced-motion` cancels outright.
 *
 * The count-up is the one animation in this lane that a player cannot simply
 * ignore — it withholds the number they are waiting for. Under reduced motion
 * it must not run at all: not "run in 1 ms", which is what the theme's
 * collapsed duration tokens would give, but be absent, with the final score on
 * the first frame.
 */

import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

import type { Grade } from '@/geo/types';
import type { RoundReveal } from '@/game/types';
import { AppThemeProvider } from '@/ui/theme';
import { RevealSheet } from './RevealSheet';

const GRADE: Grade = {
  score: 92,
  meanErrorKm: 12.4,
  maxErrorKm: 61,
  coverage: 0.97,
  label: 'Excellent',
};

const REVEAL: RoundReveal = {
  title: 'The France–Germany border',
  facts: ['451 km of shared boundary.'],
};

/**
 * jsdom has no layout engine and so no media queries. Every consumer here —
 * the reduced-motion hook and MUI's own `useMediaQuery` — goes through
 * `matchMedia`, so one stub decides what the environment claims to be.
 */
function stubMatchMedia(matching: (query: string) => boolean): void {
  vi.stubGlobal(
    'matchMedia',
    (query: string): MediaQueryList =>
      ({
        matches: matching(query),
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList,
  );
}

function renderSheet() {
  return render(
    <AppThemeProvider>
      <RevealSheet
        grade={GRADE}
        reveal={REVEAL}
        onNext={() => undefined}
        onRetry={() => undefined}
        onDismiss={() => undefined}
      />
    </AppThemeProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('RevealSheet', () => {
  it('shows the final score on the first frame under reduced motion', () => {
    stubMatchMedia((query) => query.includes('prefers-reduced-motion'));

    renderSheet();

    // Not "eventually 92" — 92 with no frame of animation in between.
    expect(screen.getByRole('dialog')).toHaveTextContent('92');
    expect(screen.queryByText('0')).toBeNull();
  });

  it('counts up to the score when motion is welcome', async () => {
    stubMatchMedia(() => false);

    renderSheet();

    await waitFor(() => {
      expect(screen.getByRole('dialog')).toHaveTextContent('92');
    });
  });

  it('announces the result in a live region', () => {
    stubMatchMedia((query) => query.includes('prefers-reduced-motion'));

    renderSheet();

    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status).toHaveTextContent('Scored 92 out of 100. Excellent.');
    expect(status).toHaveTextContent('97 percent of the route covered');
  });
});
