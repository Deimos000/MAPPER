/** @vitest-environment jsdom */

/**
 * A smoke test for the showcase, which is really a smoke test for the theme.
 *
 * The colour maths is proved by pure tests; what those cannot catch is MUI
 * rejecting something at *runtime* — an unknown Button variant, a component
 * override keyed on a slot that does not exist, a typography variant with no
 * element mapping. Every one of those is a console error or a thrown render, and
 * every one of them would ship silently past `tsc`. Rendering the one component
 * that exercises every override is the cheapest way to find out.
 */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

import { AppThemeProvider } from './AppThemeProvider';
import { ThemeShowcase } from './ThemeShowcase';

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) =>
      ({
        media: query,
        matches: false,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
        onchange: null,
      }) as unknown as MediaQueryList,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

it('renders every token without a React or MUI complaint', () => {
  const errors: unknown[][] = [];
  const warnings: unknown[][] = [];
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    errors.push(args);
  });
  vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
    warnings.push(args);
  });

  render(
    <AppThemeProvider>
      <ThemeShowcase />
    </AppThemeProvider>,
  );

  expect(screen.getByText('Cartographer design system')).toBeTruthy();
  // The M3 button variants MUI does not ship. If the theme's `variants` entries
  // failed to apply, these would still render — but the console would say so.
  expect(screen.getByRole('button', { name: 'Filled' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Tonal' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Elevated' })).toBeTruthy();

  expect(errors, `console.error: ${JSON.stringify(errors)}`).toEqual([]);
  expect(warnings, `console.warn: ${JSON.stringify(warnings)}`).toEqual([]);
});
