/**
 * Material 3 tonal palettes.
 *
 * A tonal palette is one hue held constant while tone (CIE L*) sweeps 0 -> 100,
 * with chroma pushed as far as sRGB will allow at each tone. Every colour role
 * in the design system is a *reference* into one of these — `primary` is not a
 * hex value someone liked, it is "primary palette, tone 40". That indirection is
 * the whole reason a Material 3 theme survives being switched to dark mode: the
 * role definitions change tone numbers, and the hues follow automatically.
 *
 * See `oklch.ts` for why tone is solved as luminance rather than picked as an
 * OKLab lightness.
 */

import { hexToOklch, solveTone } from './oklch';

/** The canonical M3 tone stops. Roles may ask for any tone, not just these. */
export const TONE_STOPS: readonly number[] = [
  0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 95, 99, 100,
] as const;

export interface TonalPalette {
  /** OKLCH hue in degrees. */
  readonly hue: number;
  /** Requested OKLCH chroma. Actual chroma is this or less, per tone, after
   *  gamut mapping — tone 95 of a vivid red simply cannot be vivid. */
  readonly chroma: number;
  /** `#rrggbb` at the given tone (CIE L*, 0..100). Memoised. */
  tone(t: number): string;
}

export function createTonalPalette(hue: number, chroma: number): TonalPalette {
  const cache = new Map<number, string>();
  const normalisedHue = ((hue % 360) + 360) % 360;
  return {
    hue: normalisedHue,
    chroma,
    tone(t: number): string {
      // Quantise the key so `tone(40)` and `tone(40.0000001)` share an entry;
      // 0.01 L* is two orders of magnitude below anything an eye resolves.
      const key = Math.round(Math.min(100, Math.max(0, t)) * 100) / 100;
      const hit = cache.get(key);
      if (hit !== undefined) return hit;
      const hex = solveTone(key, chroma, normalisedHue);
      cache.set(key, hex);
      return hex;
    },
  };
}

/* ------------------------------------------------------- chroma intents --- */

/**
 * Chroma targets, in OKLCH units, for each of the six M3 reference palettes.
 *
 * Material states these in HCT chroma; the approximate HCT equivalent is noted
 * against each because that is the number anyone cross-checking against
 * Google's spec will be holding. They are *ceilings*: the gamut mapper takes
 * whatever it can get at each tone, which is what produces M3's characteristic
 * behaviour of the palette washing out toward tone 95 and 5.
 */
export const CHROMA = {
  /** ~HCT 48 — the "vibrant" primary intent, not the muted tonal-spot 36. This
   *  app's chrome is small and floats over a busy map; a muted accent
   *  disappears against it. */
  primary: 0.12,
  /** ~HCT 16. Supporting surfaces and chips: present, never competing. */
  secondary: 0.038,
  /** ~HCT 24. */
  tertiary: 0.062,
  /** ~HCT 4. Low but deliberately non-zero: a hint of the seed's warmth in
   *  every surface is what makes an M3 theme feel like one colour rather than
   *  an accent dropped onto grey. */
  neutral: 0.009,
  /** ~HCT 8. Carries outlines and surface variants, so it needs to read as
   *  *tinted* next to plain neutral. */
  neutralVariant: 0.019,
  /** ~HCT 84. Error is loud by contract. */
  error: 0.16,
} as const;

/** Fixed OKLCH hue for the error palette — M3 pins error to red regardless of
 *  seed, because a seed-tinted error colour stops meaning "error". (M3 states
 *  this as HCT hue 25; the OKLCH hue of that red is ~29 degrees.) */
export const ERROR_HUE = 29;

/**
 * How far the tertiary hue is rotated from the seed. M3's default is +60
 * degrees in HCT.
 *
 * This theme uses **-160** instead, and that is a deliberate deviation, not a
 * typo. The seed here is a warm sienna (see `palettes.ts`); +60 lands in
 * yellow-green, which on a map is *land*, and a UI accent sharing a hue with
 * the terrain reads as part of the terrain. -160 lands on the seed's near
 * complement, a sea blue — so the tertiary palette can be the water as well as
 * the third accent, and the two never have to be reconciled because they are
 * the same colour family. Material's own scheme variants (Expressive, Fruit
 * Salad, Content) rotate tertiary by far more than this, so the mechanism is
 * in-spec even though the number is not the default.
 */
export const TERTIARY_HUE_ROTATION = -160;

export interface ReferencePalettes {
  primary: TonalPalette;
  secondary: TonalPalette;
  tertiary: TonalPalette;
  neutral: TonalPalette;
  neutralVariant: TonalPalette;
  error: TonalPalette;
}

/**
 * The six M3 reference palettes derived from one source colour.
 *
 * The seed's own chroma is ignored in favour of the intents above — that is M3
 * behaviour, not a shortcut. A seed exists to fix the *hue*; letting a
 * desaturated seed produce a desaturated primary would mean the theme quality
 * depended on how saturated a screenshot someone happened to sample.
 */
export function referencePalettesFromSeed(seedHex: string): ReferencePalettes {
  const seed = hexToOklch(seedHex);
  const hue = seed.h;
  return {
    primary: createTonalPalette(hue, CHROMA.primary),
    secondary: createTonalPalette(hue, CHROMA.secondary),
    tertiary: createTonalPalette(hue + TERTIARY_HUE_ROTATION, CHROMA.tertiary),
    neutral: createTonalPalette(hue, CHROMA.neutral),
    neutralVariant: createTonalPalette(hue, CHROMA.neutralVariant),
    error: createTonalPalette(ERROR_HUE, CHROMA.error),
  };
}
