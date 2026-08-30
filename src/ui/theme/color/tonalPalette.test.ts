/**
 * The tonal-palette generator.
 *
 * These are the load-bearing tests of the whole design system: every colour role
 * and every map colour is a (palette, tone) lookup, so if `tone()` is wrong,
 * everything downstream is wrong in a way that still typechecks and still looks
 * plausible.
 */

import { describe, expect, it } from 'vitest';

import {
  contrastRatio,
  hexToOklch,
  hexToRgb,
  inSrgbGamut,
  luminanceOf,
  rgbToLinear,
  toneOf,
} from './oklch';
import { createTonalPalette, referencePalettesFromSeed, TONE_STOPS } from './tonalPalette';
import { createAppPalettes, SEED } from '../palettes';

const palettes = createAppPalettes(SEED);
const NAMES = Object.keys(palettes) as (keyof typeof palettes)[];

/** Tones the roles and the map actually ask for, beyond the canonical stops. */
const EXTRA_TONES = [4, 6, 8, 12, 17, 21, 22, 24, 25, 34, 38, 41, 43, 46, 47, 48, 72, 74, 78, 79,
  82, 84, 86, 87, 88, 92, 93, 94, 96, 97, 98];

const ALL_TONES = [...TONE_STOPS, ...EXTRA_TONES].sort((a, b) => a - b);

describe('tone endpoints', () => {
  it('pins tone 0 to black and tone 100 to white for every palette', () => {
    for (const name of NAMES) {
      expect(palettes[name].tone(0)).toBe('#000000');
      expect(palettes[name].tone(100)).toBe('#ffffff');
    }
  });

  it('clamps out-of-range tones rather than producing nonsense', () => {
    const p = palettes.primary;
    expect(p.tone(-20)).toBe('#000000');
    expect(p.tone(160)).toBe('#ffffff');
  });
});

describe('monotonicity', () => {
  it('increases luminance strictly with tone, for every palette', () => {
    for (const name of NAMES) {
      const palette = palettes[name];
      let previous = -1;
      for (const tone of ALL_TONES) {
        const luminance = luminanceOf(palette.tone(tone));
        expect(
          luminance,
          `${name} tone ${tone} is not lighter than the tone below it`,
        ).toBeGreaterThan(previous);
        previous = luminance;
      }
    }
  });

  it('is monotonic across a fine sweep, not just at the stops', () => {
    const palette = palettes.primary;
    let previous = -1;
    for (let tone = 0; tone <= 100; tone += 0.5) {
      const luminance = luminanceOf(palette.tone(tone));
      expect(luminance, `tone ${tone}`).toBeGreaterThanOrEqual(previous);
      previous = luminance;
    }
  });
});

describe('tone is CIE L*', () => {
  /**
   * The identity the design system rests on. Half a unit of tolerance because
   * the result is quantised to 8 bits per channel on the way out; the solver
   * itself lands within 1e-6.
   */
  it('produces a colour whose measured L* is the tone asked for', () => {
    for (const name of NAMES) {
      for (const tone of ALL_TONES) {
        const measured = toneOf(palettes[name].tone(tone));
        expect(measured, `${name} tone ${tone}`).toBeCloseTo(tone, 0);
        expect(Math.abs(measured - tone), `${name} tone ${tone}`).toBeLessThan(0.5);
      }
    }
  });

  /**
   * And therefore: contrast between two tones does not depend on which palette
   * they came from. This is what lets the role and map tables be read as a
   * legibility budget instead of having to be measured colour by colour.
   */
  it('gives the same contrast ratio for the same tone pair in every palette', () => {
    for (const [a, b] of [
      [40, 100],
      [10, 98],
      [80, 6],
      [43, 96],
    ] as const) {
      const ratios = NAMES.map((name) => contrastRatio(palettes[name].tone(a), palettes[name].tone(b)));
      const min = Math.min(...ratios);
      const max = Math.max(...ratios);
      // Relative, because the residual spread is 8-bit output quantisation and
      // therefore proportional to the ratio being measured, not absolute.
      expect(max / min - 1, `tones ${a}/${b} vary by palette`).toBeLessThan(0.02);
    }
  });

  it('matches the arithmetic prediction for M3s own rule of thumb', () => {
    // M3: "tones 40 apart are at least 3:1, 50 apart at least 4.5:1."
    for (const name of NAMES) {
      const p = palettes[name];
      expect(contrastRatio(p.tone(10), p.tone(50))).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(p.tone(40), p.tone(90))).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('gamut and hue', () => {
  it('never emits a colour outside sRGB', () => {
    for (const name of NAMES) {
      for (const tone of ALL_TONES) {
        const hex = palettes[name].tone(tone);
        expect(inSrgbGamut(rgbToLinear(hexToRgb(hex))), `${name} ${tone} ${hex}`).toBe(true);
      }
    }
  });

  it('never exceeds the requested chroma', () => {
    for (const name of NAMES) {
      const palette = palettes[name];
      for (const tone of ALL_TONES) {
        // A generous epsilon: 8-bit quantisation can nudge chroma up by ~0.002.
        expect(hexToOklch(palette.tone(tone)).C, `${name} ${tone}`).toBeLessThan(
          palette.chroma + 0.005,
        );
      }
    }
  });

  it('holds the hue constant wherever there is chroma to hold it in', () => {
    for (const name of NAMES) {
      const palette = palettes[name];
      if (palette.chroma < 0.03) continue; // Neutrals: hue is noise below this.
      for (const tone of [30, 40, 50, 60, 70]) {
        const hue = hexToOklch(palette.tone(tone)).h;
        const delta = Math.abs((((hue - palette.hue + 180) % 360) + 360) % 360 - 180);
        expect(delta, `${name} tone ${tone} drifted in hue`).toBeLessThan(2);
      }
    }
  });

  it('reaches full chroma in the middle of the range and gives it up at the ends', () => {
    // Not a cosmetic property: it is what makes an M3 palette usable at tone 90
    // (containers) and tone 20 (dark containers) instead of clipping to a slab.
    const p = palettes.primary;
    expect(hexToOklch(p.tone(50)).C).toBeGreaterThan(hexToOklch(p.tone(95)).C);
    expect(hexToOklch(p.tone(50)).C).toBeGreaterThan(hexToOklch(p.tone(5)).C);
  });
});

describe('seeding', () => {
  it('takes its hue from the seed and its chroma from the M3 intents', () => {
    const seedHue = hexToOklch(SEED).h;
    const refs = referencePalettesFromSeed(SEED);
    expect(refs.primary.hue).toBeCloseTo(seedHue, 5);
    expect(refs.neutral.hue).toBeCloseTo(seedHue, 5);
    // A desaturated seed must not produce a desaturated theme.
    const fromDrabSeed = referencePalettesFromSeed('#8a7a72');
    expect(fromDrabSeed.primary.chroma).toBe(refs.primary.chroma);
  });

  it('is deterministic', () => {
    const a = createTonalPalette(200, 0.1);
    const b = createTonalPalette(200, 0.1);
    for (const tone of ALL_TONES) expect(a.tone(tone)).toBe(b.tone(tone));
  });

  it('rejects a malformed seed instead of quietly generating a greyscale theme', () => {
    expect(() => referencePalettesFromSeed('not-a-colour')).toThrow();
    expect(() => referencePalettesFromSeed('#12345')).toThrow();
  });
});
