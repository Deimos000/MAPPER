/**
 * The colours the map itself is drawn in.
 *
 * The map is the whole screen; the chrome floats on top of it. So this file,
 * not the component overrides, is what decides whether the game looks good.
 *
 * ## The one rule everything else follows
 *
 * The player's stroke and the revealed answer are the subject. Everything else —
 * water, land, country fills, outlines, the graticule — is *backdrop*, and
 * backdrop that competes is backdrop that hides the subject. So the terrain is
 * built almost entirely out of hue: water and land sit within ~1.4:1 of each
 * other in luminance and are told apart by being cool and warm, which is how a
 * printed atlas does it and why an atlas can carry a dozen boundary colours
 * without turning into noise. Every stroke that carries meaning then clears 3:1
 * against everything it can be drawn over — the measured worst case across both
 * modes is 3.29:1 — without the backdrop ever having to be dark.
 *
 * ## Where the numbers come from
 *
 * Every entry is a (palette, tone) pair, resolved through the same tonal
 * palettes as the chrome — the same mechanism M3's own roles use. Because tone
 * is solved as CIE L* (see `color/oklch.ts`), the WCAG contrast between any two
 * entries here is a function of their two tone numbers alone, so the table below
 * can be read as a legibility budget: the light-mode terrain occupies tones
 * 84-96 and every meaning-carrying stroke sits at tone 47 or below; dark mode
 * inverts it, terrain at tones 8-20 and strokes at 61 and above.
 */

import type { AppPalettes } from './palettes';
import type { ColorMode } from './scheme';

export interface MapPalette {
  water: string;
  land: string;
  landStroke: string;

  /**
   * THE SINGLE COUNTRY FILL. There is exactly one, and adding a second would
   * break the game.
   *
   * In MODE_BORDER two neighbouring countries are painted and the border
   * between them is withheld — that border is the answer. The two countries
   * share that boundary, so if country A were painted one colour and country B
   * another, the seam where the two fills meet would *be* the hidden border,
   * redrawn in full. The round becomes unplayable, and — this is the dangerous
   * part — it looks completely correct while doing so: two tastefully
   * differentiated countries, one crisp line between them, and no error
   * anywhere.
   *
   * `RoundLayer.role` says `primary` for one country and `secondary` for the
   * other. That is which country the prompt names first. It is NOT a paint
   * instruction. The two countries are told apart by their labels.
   *
   * See SPEC.md, "Wave 2 decisions", D2. Do not add `countryFillSecondary`.
   */
  countryFill: string;
  countryStroke: string;

  contextFill: string;
  contextStroke: string;

  /** Revealed, non-hidden outline strokes (the `line` layers a round emits). */
  outline: string;

  /** The player's own stroke, and the near-opaque halo stroked beneath it. */
  ink: string;
  inkGlow: string;

  /** The revealed answer, and its halo. */
  truth: string;
  truthHalo: string;

  markerCapital: string;
  markerSource: string;
  markerMouth: string;
  markerAnchor: string;

  graticule: string;

  scoreGood: string;
  scoreMid: string;
  scoreBad: string;
}

type PaletteKey = keyof AppPalettes;
/** `[palette, lightTone, darkTone]`, exactly as in `scheme.ts`. */
type MapSpec = readonly [PaletteKey, number, number];

/**
 * The map, as data.
 *
 * Notes on the choices that are not obvious:
 *
 * - **water is `tertiary`.** The tertiary palette was rotated to the seed's
 *   complement precisely so it could be the sea (see `TERTIARY_HUE_ROTATION`),
 *   which means the third UI accent and the ocean are the same colour family
 *   instead of two blues that have to be kept from clashing.
 *
 * - **land is `neutralVariant`, not `neutral`.** Land needs to read as paper
 *   rather than as an absence, and neutral-variant carries roughly twice the
 *   chroma. `neutral` is left for `contextFill`, so context countries recede
 *   *behind* the land without needing to be greyer or paler than it.
 *
 * - **countryFill is `secondary`.** In MODE_BORDER there is no land layer at
 *   all — the two country fills are the only land on screen — so this has to
 *   work as terrain against water, not as an accent on top of terrain. Secondary
 *   at tone 93 is a warm sand a shade richer than plain land, which reads as
 *   "this is a named country" without ever becoming a colour in its own right.
 *
 * - **inkGlow and truthHalo are near-white in light mode and near-black in
 *   dark.** They are not glows in the emissive sense; they are the wider stroke
 *   painted *underneath* the line, so it survives crossing water, crossing a
 *   country outline, and — at the reveal — crossing the other line. Each is
 *   tinted with its own line's hue so that even the halos differ where the two
 *   lines run together.
 *
 * - **markerCapital and markerMouth share a colour.** They never appear in the
 *   same round: a capital marker is MODE_COUNTRY's, a source/mouth pair is
 *   MODE_RIVER's. Spending a second hue to separate two things that cannot
 *   co-occur would cost the map a colour it does need elsewhere.
 *
 * - **markerAnchor is neutral on purpose.** MODE_BORDER's anchors say "start
 *   here" — they are an instruction, not a subject, and colouring them like one
 *   would put three salient things on a screen that should have two.
 */
const MAP: Readonly<Record<keyof MapPalette, MapSpec>> = {
  water: ['tertiary', 84, 8],
  land: ['neutralVariant', 96, 20],
  landStroke: ['neutralVariant', 55, 46],

  countryFill: ['secondary', 93, 19],
  countryStroke: ['neutralVariant', 46, 64],

  contextFill: ['neutral', 92, 15],
  contextStroke: ['neutralVariant', 72, 34],

  outline: ['neutralVariant', 40, 70],

  ink: ['ink', 43, 65],
  inkGlow: ['ink', 98, 5],

  truth: ['truth', 47, 61],
  truthHalo: ['truth', 98, 5],

  markerCapital: ['primary', 38, 80],
  markerSource: ['tertiary', 38, 80],
  markerMouth: ['primary', 38, 80],
  markerAnchor: ['neutralVariant', 35, 74],

  graticule: ['neutralVariant', 88, 16],

  // A three-step ordinal ramp cannot be carried by hue for a dichromat (see
  // `palettes.ts`), so it is carried by tone: 7 tones per step, which survives
  // greyscale. Hue is the redundant second cue, never the only one.
  scoreGood: ['success', 34, 86],
  scoreMid: ['caution', 41, 79],
  scoreBad: ['error', 48, 72],
};

export const MAP_KEYS = Object.keys(MAP) as (keyof MapPalette)[];

/** The (palette, tone) definition behind a map colour, for tests and the
 *  showcase. */
export function mapSpec(key: keyof MapPalette, mode: ColorMode): {
  palette: PaletteKey;
  tone: number;
} {
  const [palette, light, dark] = MAP[key];
  return { palette, tone: mode === 'light' ? light : dark };
}

/**
 * Every stroke on the map that carries meaning, against every backdrop it can be
 * drawn over. The contrast test asserts across this product; a stroke added
 * without a row here is a stroke nobody checked.
 */
export const MAP_BACKDROPS: readonly (keyof MapPalette)[] = [
  'water',
  'land',
  'countryFill',
  'contextFill',
];

export const MAP_STROKES: readonly (keyof MapPalette)[] = [
  'ink',
  'truth',
  'outline',
  'countryStroke',
  'markerCapital',
  'markerSource',
  'markerAnchor',
];

/**
 * Deliberately absent from `MAP_STROKES`: `landStroke`, `contextStroke` and
 * `graticule`. Each is a hairline reinforcing an edge the fills already draw —
 * the coast is legible from the water/land pair whether or not the hairline is
 * seen — so they fall under SC 1.4.11's exemption for presentation that conveys
 * nothing on its own. Holding them to 3:1 would make the backdrop shout.
 */

export function createMapPalette(palettes: AppPalettes, mode: ColorMode): MapPalette {
  const out = {} as Record<keyof MapPalette, string>;
  for (const key of MAP_KEYS) {
    const [paletteKey, light, dark] = MAP[key];
    out[key] = palettes[paletteKey].tone(mode === 'light' ? light : dark);
  }
  return out;
}
