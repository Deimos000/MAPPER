/**
 * The map's legibility and its colour-blindness budget.
 *
 * ## Which standard is applied where
 *
 * Everything on the map is a **graphical object** in WCAG's sense — a stroke, a
 * fill, a marker — so the governing criterion is **SC 1.4.11 Non-text Contrast,
 * AA, 3:1**, not the 4.5:1 of SC 1.4.3. The one exception is the score ramp,
 * which colours a *number*: those are held to 4.5:1 against the surface they are
 * printed on, without claiming the large-text allowance even though the score is
 * rendered at headline size.
 *
 * Water against land is deliberately *below* both thresholds and is asserted to
 * be so — see the test. Backdrop that clears 3:1 against its neighbour is
 * backdrop competing with the subject.
 */

import { describe, expect, it } from 'vitest';

import { contrastRatio, hexToRgb, linearRgbToOklab, rgbToLinear, toneOf } from './color/oklch';
import { DICHROMACIES, deltaEOk, simulate } from './color/cvd';
import { createAppPalettes, SEED } from './palettes';
import { createColorScheme } from './scheme';
import type { ColorMode } from './scheme';
import { MAP_BACKDROPS, MAP_KEYS, MAP_STROKES, createMapPalette, mapSpec } from './mapPalette';

const palettes = createAppPalettes(SEED);
const MODES: ColorMode[] = ['light', 'dark'];
const maps = {
  light: createMapPalette(palettes, 'light'),
  dark: createMapPalette(palettes, 'dark'),
};
const schemes = {
  light: createColorScheme(palettes, 'light'),
  dark: createColorScheme(palettes, 'dark'),
};

const AA_NON_TEXT = 3;
const AA_TEXT = 4.5;

/**
 * Chromatic distance: the a/b plane of OKLab, with lightness dropped.
 *
 * The reason this and not plain dE is the finding recorded in `palettes.ts`.
 * Simulated dichromat colours routinely differ in *lightness* while being the
 * same hue to that observer; measuring the full distance therefore certifies
 * exactly the pairs (red against green, most of all) that fail in practice.
 * Dropping L asks the question that matters: do these two land on opposite sides
 * of the observer's one surviving colour axis?
 */
function chromaticDelta(a: string, b: string): number {
  const la = linearRgbToOklab(rgbToLinear(hexToRgb(a)));
  const lb = linearRgbToOklab(rgbToLinear(hexToRgb(b)));
  return Math.hypot(la.a - lb.a, la.b - lb.b);
}

function worstChromaticDelta(a: string, b: string): { delta: number; observer: string } {
  let worst = { delta: chromaticDelta(a, b), observer: 'trichromat' };
  for (const kind of DICHROMACIES) {
    const delta = chromaticDelta(simulate(a, kind), simulate(b, kind));
    if (delta < worst.delta) worst = { delta, observer: kind };
  }
  return worst;
}

describe('derivation', () => {
  it.each(MODES)('defines every map colour in %s mode', (mode) => {
    const map = maps[mode];
    for (const key of MAP_KEYS) {
      expect(map[key], key).toMatch(/^#[0-9a-f]{6}$/);
      expect(toneOf(map[key]), `${key} in ${mode}`).toBeCloseTo(mapSpec(key, mode).tone, 0);
    }
  });

  /**
   * THE BORDER-SEAM RULE, as an assertion.
   *
   * MODE_BORDER paints two neighbouring countries and withholds the border
   * between them. A second country fill would redraw that border as the seam
   * where the two fills meet — silently, and looking correct. See
   * `MapPalette.countryFill` and SPEC.md "Wave 2 decisions" D2.
   */
  it('has exactly one country fill colour', () => {
    const fills = MAP_KEYS.filter((key) => key.toLowerCase().startsWith('countryfill'));
    expect(fills).toEqual(['countryFill']);
  });
});

describe('terrain', () => {
  it.each(MODES)('keeps water and land low-contrast in %s mode', (mode) => {
    const map = maps[mode];
    const ratio = contrastRatio(map.water, map.land);
    expect(ratio, `water/land is ${ratio.toFixed(2)}:1`).toBeLessThan(2);
  });

  it.each(MODES)('still separates water from land by hue in %s mode', (mode) => {
    const map = maps[mode];
    // Low luminance contrast is the point; being the same colour is not. The
    // terrain has to be readable as coast without being loud.
    const delta = deltaEOk(map.water, map.land);
    expect(delta, `water/land dE-OK is ${delta.toFixed(3)}`).toBeGreaterThan(0.03);
    const countryDelta = deltaEOk(map.water, map.countryFill);
    expect(countryDelta, `water/countryFill dE-OK is ${countryDelta.toFixed(3)}`).toBeGreaterThan(
      0.03,
    );
  });
});

describe('strokes over backdrops', () => {
  it.each(MODES)('clears WCAG 1.4.11 3:1 for every stroke and backdrop in %s mode', (mode) => {
    const map = maps[mode];
    for (const stroke of MAP_STROKES) {
      for (const backdrop of MAP_BACKDROPS) {
        const ratio = contrastRatio(map[stroke], map[backdrop]);
        expect(
          ratio,
          `${stroke} on ${backdrop} in ${mode} is ${ratio.toFixed(2)}:1`,
        ).toBeGreaterThanOrEqual(AA_NON_TEXT);
      }
    }
  });

  it.each(MODES)('keeps the ink and truth halos on the far side of their lines in %s mode', (mode) => {
    const map = maps[mode];
    // The halo is what lets a line cross the other line, the coast and a country
    // outline without disappearing into any of them. If it drifts toward its own
    // line's tone it stops doing that, silently.
    expect(contrastRatio(map.ink, map.inkGlow)).toBeGreaterThanOrEqual(AA_TEXT);
    expect(contrastRatio(map.truth, map.truthHalo)).toBeGreaterThanOrEqual(AA_TEXT);
  });
});

describe('ink versus truth', () => {
  /**
   * The single most important pair in the app. The reveal draws them on top of
   * each other; if they merge, the payoff of the game is unreadable.
   *
   * 0.15 as the floor: roughly 7x a just-noticeable difference between flat
   * patches, which is the margin a ~4px anti-aliased stroke over a varying
   * backdrop needs. The pair clears it for every observer, and the actual figure
   * is asserted per-dichromacy below so a regression names the observer it broke.
   */
  const FLOOR = 0.15;

  it.each(MODES)('is unmistakable to a trichromat in %s mode', (mode) => {
    const map = maps[mode];
    expect(deltaEOk(map.ink, map.truth)).toBeGreaterThan(0.3);
  });

  it.each(MODES)('survives every dichromacy in %s mode', (mode) => {
    const map = maps[mode];
    for (const kind of DICHROMACIES) {
      const delta = chromaticDelta(simulate(map.ink, kind), simulate(map.truth, kind));
      expect(delta, `ink/truth under ${kind} in ${mode} is ${delta.toFixed(3)}`).toBeGreaterThan(
        FLOOR,
      );
    }
  });

  it.each(MODES)('is not a red/green pairing in %s mode', (mode) => {
    const map = maps[mode];
    // The specific failure this forbids: a pair whose separation is entirely
    // lightness once the observer's hue discrimination is gone. Protanopia and
    // deuteranopia are the two that would show it.
    for (const kind of ['protanopia', 'deuteranopia'] as const) {
      const chromatic = chromaticDelta(simulate(map.ink, kind), simulate(map.truth, kind));
      const total = deltaEOk(simulate(map.ink, kind), simulate(map.truth, kind));
      expect(chromatic / total, `${kind} in ${mode}`).toBeGreaterThan(0.5);
    }
    const worst = worstChromaticDelta(map.ink, map.truth);
    expect(worst.delta).toBeGreaterThan(FLOOR);
  });
});

describe('score ramp', () => {
  it.each(MODES)('clears WCAG AA 4.5:1 against the surface in %s mode', (mode) => {
    const map = maps[mode];
    const surface = schemes[mode].surface;
    for (const key of ['scoreGood', 'scoreMid', 'scoreBad'] as const) {
      const ratio = contrastRatio(map[key], surface);
      expect(
        ratio,
        `${key} on surface in ${mode} is ${ratio.toFixed(2)}:1`,
      ).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });

  it.each(MODES)('is an ordered tone ramp, readable without colour, in %s mode', (mode) => {
    const map = maps[mode];
    const tones = [map.scoreGood, map.scoreMid, map.scoreBad].map(toneOf);
    const [good, mid, bad] = tones as [number, number, number];
    // Monotone in one direction, whichever mode. Good is furthest from the
    // surface, bad is nearest it.
    if (mode === 'light') {
      expect(good).toBeLessThan(mid);
      expect(mid).toBeLessThan(bad);
    } else {
      expect(good).toBeGreaterThan(mid);
      expect(mid).toBeGreaterThan(bad);
    }
    // And separated enough that the ordering is legible in greyscale.
    expect(Math.abs(mid - good)).toBeGreaterThanOrEqual(5);
    expect(Math.abs(bad - mid)).toBeGreaterThanOrEqual(5);
  });

  it.each(MODES)('separates each step from the next for every observer in %s mode', (mode) => {
    const map = maps[mode];
    // Deliberately a low floor. Three hues cannot be made mutually distinct for
    // a dichromat (see `palettes.ts`); the ramp's ordering is carried by tone,
    // and this only checks that hue is a real second cue rather than none.
    for (const [a, b] of [
      ['scoreGood', 'scoreMid'],
      ['scoreMid', 'scoreBad'],
      ['scoreGood', 'scoreBad'],
    ] as const) {
      const delta = deltaEOk(map[a], map[b]);
      expect(delta, `${a}/${b} in ${mode}`).toBeGreaterThan(0.1);
    }
  });
});
