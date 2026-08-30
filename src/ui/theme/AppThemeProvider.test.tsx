/** @vitest-environment jsdom */

/**
 * The colour-mode contract the rest of the UI codes against.
 *
 * jsdom, because this is the one part of the theme that is genuinely about the
 * browser: a media query, a storage API that is allowed to throw, and a React
 * context. The colour maths stays in the node environment where it belongs.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { AppThemeProvider, COLOR_MODE_KEY, useColorMode } from './AppThemeProvider';
import { useMapPalette } from './index';

/* --------------------------------------------------------- matchMedia --- */

interface FakeQuery {
  matches: boolean;
  listeners: Set<(event: MediaQueryListEvent) => void>;
}

const queries = new Map<string, FakeQuery>();

function installMatchMedia(): void {
  queries.clear();
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) => {
      let entry = queries.get(query);
      if (entry === undefined) {
        entry = { matches: false, listeners: new Set() };
        queries.set(query, entry);
      }
      const state = entry;
      return {
        media: query,
        get matches() {
          return state.matches;
        },
        addEventListener: (_: string, fn: (event: MediaQueryListEvent) => void) =>
          state.listeners.add(fn),
        removeEventListener: (_: string, fn: (event: MediaQueryListEvent) => void) =>
          state.listeners.delete(fn),
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
        onchange: null,
      } as unknown as MediaQueryList;
    },
  });
}

function setQuery(query: string, matches: boolean): void {
  const entry = queries.get(query) ?? { matches: false, listeners: new Set() };
  queries.set(query, entry);
  entry.matches = matches;
  for (const fn of entry.listeners) fn({ matches } as MediaQueryListEvent);
}

/* --------------------------------------------------------------- probe --- */

function Probe(): React.JSX.Element {
  const { mode, resolved, setMode } = useColorMode();
  const map = useMapPalette();
  return (
    <div>
      <span data-testid="mode">{mode}</span>
      <span data-testid="resolved">{resolved}</span>
      <span data-testid="water">{map.water}</span>
      <button type="button" onClick={() => setMode('dark')}>
        go dark
      </button>
    </div>
  );
}

beforeEach(() => {
  installMatchMedia();
  window.localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('colour mode', () => {
  it('defaults to system and follows the OS', () => {
    setQuery('(prefers-color-scheme: dark)', true);
    render(
      <AppThemeProvider>
        <Probe />
      </AppThemeProvider>,
    );
    expect(screen.getByTestId('mode').textContent).toBe('system');
    expect(screen.getByTestId('resolved').textContent).toBe('dark');
  });

  it('tracks the OS flipping while the app is open', () => {
    render(
      <AppThemeProvider>
        <Probe />
      </AppThemeProvider>,
    );
    expect(screen.getByTestId('resolved').textContent).toBe('light');
    act(() => {
      setQuery('(prefers-color-scheme: dark)', true);
    });
    expect(screen.getByTestId('resolved').textContent).toBe('dark');
  });

  it('persists an explicit choice and stops following the OS', async () => {
    const user = userEvent.setup();
    render(
      <AppThemeProvider>
        <Probe />
      </AppThemeProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'go dark' }));

    expect(screen.getByTestId('mode').textContent).toBe('dark');
    expect(window.localStorage.getItem(COLOR_MODE_KEY)).toBe('dark');

    act(() => {
      setQuery('(prefers-color-scheme: dark)', false);
    });
    expect(screen.getByTestId('resolved').textContent).toBe('dark');
  });

  it('restores the stored preference on the first render, without a flash', () => {
    window.localStorage.setItem(COLOR_MODE_KEY, 'dark');
    render(
      <AppThemeProvider>
        <Probe />
      </AppThemeProvider>,
    );
    // Read synchronously after the very first commit: a preference applied in an
    // effect would show 'system' here and then repaint, which is the flash.
    expect(screen.getByTestId('resolved').textContent).toBe('dark');
  });

  it('ignores a hand-edited storage value', () => {
    window.localStorage.setItem(COLOR_MODE_KEY, 'sepia');
    render(
      <AppThemeProvider>
        <Probe />
      </AppThemeProvider>,
    );
    expect(screen.getByTestId('mode').textContent).toBe('system');
  });

  /**
   * Safari in Lockdown Mode, and any browser with site data blocked, throws a
   * SecurityError on the `localStorage` property access itself. A theme
   * preference must not be able to white-screen the game.
   */
  it('survives a localStorage that throws on access', async () => {
    const original = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('SecurityError');
      },
    });
    try {
      const user = userEvent.setup();
      render(
        <AppThemeProvider>
          <Probe />
        </AppThemeProvider>,
      );
      expect(screen.getByTestId('mode').textContent).toBe('system');
      await user.click(screen.getByRole('button', { name: 'go dark' }));
      expect(screen.getByTestId('resolved').textContent).toBe('dark');
    } finally {
      if (original !== undefined) Object.defineProperty(window, 'localStorage', original);
    }
  });
});

describe('map palette', () => {
  it('changes with the mode', async () => {
    const user = userEvent.setup();
    render(
      <AppThemeProvider>
        <Probe />
      </AppThemeProvider>,
    );
    const lightWater = screen.getByTestId('water').textContent;
    await user.click(screen.getByRole('button', { name: 'go dark' }));
    expect(screen.getByTestId('water').textContent).not.toBe(lightWater);
  });
});
