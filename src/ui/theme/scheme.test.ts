/**
 * Role derivation and the chrome's legibility budget.
 *
 * ## Which standard is applied where
 *
 * - `CONTRAST_PAIRS` are text pairs: an `on*` role rendered as body copy on its
 *   container. They are held to **WCAG 2.2 SC 1.4.3 Contrast (Minimum), AA,
 *   4.5:1** — the small-text threshold, applied unconditionally rather than
 *   claiming the 3:1 large-text allowance, because a role does not know what
 *   size it will be used at.
 * - `NON_TEXT_PAIRS` are boundaries and dividers, held to **SC 1.4.11 Non-text
 *   Contrast, AA, 3:1**, which is the criterion that actually governs a rule or
 *   a control's outline.
 */

import { describe, expect, it } from 'vitest';

import { contrastRatio, toneOf } from './color/oklch';
import { createAppPalettes, SEED } from './palettes';
import {
  CONTRAST_PAIRS,
  NON_TEXT_PAIRS,
  ROLE_NAMES,
  createColorScheme,
  roleSpec,
} from './scheme';
import type { ColorMode } from './scheme';

const palettes = createAppPalettes(SEED);
const MODES: ColorMode[] = ['light', 'dark'];
const schemes = {
  light: createColorScheme(palettes, 'light'),
  dark: createColorScheme(palettes, 'dark'),
};

const AA_TEXT = 4.5;
const AA_NON_TEXT = 3;

describe('role derivation', () => {
  it.each(MODES)('defines every role as a valid colour in %s mode', (mode) => {
    const scheme = schemes[mode];
    for (const name of ROLE_NAMES) {
      expect(scheme[name], name).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it.each(MODES)('resolves each role to exactly its declared tone in %s mode', (mode) => {
    const scheme = schemes[mode];
    for (const name of ROLE_NAMES) {
      const spec = roleSpec(name, mode);
      expect(toneOf(scheme[name]), `${name} in ${mode}`).toBeCloseTo(spec.tone, 0);
    }
  });

  it('inverts light and dark rather than merely tweaking them', () => {
    // The failure this catches: a mode column silently copied from the other,
    // which produces a "dark theme" that is a light theme with a dark backdrop.
    expect(toneOf(schemes.light.surface)).toBeGreaterThan(80);
    expect(toneOf(schemes.dark.surface)).toBeLessThan(20);
    expect(toneOf(schemes.light.onSurface)).toBeLessThan(20);
    expect(toneOf(schemes.dark.onSurface)).toBeGreaterThan(80);
  });

  it('orders the surface container levels monotonically in both modes', () => {
    const levels = [
      'surfaceContainerLowest',
      'surfaceContainerLow',
      'surfaceContainer',
      'surfaceContainerHigh',
      'surfaceContainerHighest',
    ] as const;
    // Light: higher container = darker. Dark: higher container = lighter. Both
    // mean "further from the background", which is what tonal elevation is.
    const lightTones = levels.map((l) => toneOf(schemes.light[l]));
    const darkTones = levels.map((l) => toneOf(schemes.dark[l]));
    for (let i = 1; i < levels.length; i++) {
      expect(lightTones[i]!, `light ${levels[i]}`).toBeLessThan(lightTones[i - 1]!);
      expect(darkTones[i]!, `dark ${levels[i]}`).toBeGreaterThan(darkTones[i - 1]!);
    }
  });
});

describe('contrast', () => {
  it.each(MODES)('clears WCAG AA 4.5:1 for every text pair in %s mode', (mode) => {
    const scheme = schemes[mode];
    for (const [fg, bg] of CONTRAST_PAIRS) {
      const ratio = contrastRatio(scheme[fg], scheme[bg]);
      expect(ratio, `${fg} on ${bg} in ${mode} is ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(
        AA_TEXT,
      );
    }
  });

  it.each(MODES)('clears WCAG AA 3:1 for every non-text pair in %s mode', (mode) => {
    const scheme = schemes[mode];
    for (const [fg, bg] of NON_TEXT_PAIRS) {
      const ratio = contrastRatio(scheme[fg], scheme[bg]);
      expect(ratio, `${fg} on ${bg} in ${mode} is ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(
        AA_NON_TEXT,
      );
    }
  });

  it('gives every role a legibility partner', () => {
    // A role with no pair is a role nobody checked. Roles that are legitimately
    // never a foreground or a background are listed once, here, on purpose.
    const covered = new Set<string>();
    for (const [fg, bg] of [...CONTRAST_PAIRS, ...NON_TEXT_PAIRS]) {
      covered.add(fg);
      covered.add(bg);
    }
    const exempt = new Set([
      'shadow', // Only ever used at low alpha inside a box-shadow.
      'scrim', // Only ever used at 32% over arbitrary content.
      'surfaceTint', // A blend input for tonal elevation, never painted alone.
      'outlineVariant', // Decorative dividers, which SC 1.4.11 exempts.
    ]);
    const orphans = ROLE_NAMES.filter((name) => !covered.has(name) && !exempt.has(name));
    expect(orphans).toEqual([]);
  });
});
