/**
 * The source colour, and the tonal palettes the whole design system is built on.
 *
 * ## The seed: `#9A4A1E`, burnt sienna (OKLCH hue 46.3 deg)
 *
 * Four reasons, in the order they mattered:
 *
 * 1. **It makes the neutrals warm for free.** M3 derives the neutral and
 *    neutral-variant palettes from the seed hue at very low chroma, and those
 *    two palettes are ~80% of everything on screen: every surface, every
 *    outline, and — here — the land itself. A warm seed produces parchment; a
 *    blue or purple seed produces the cold laptop-grey that makes stock Material
 *    demos look like admin panels. Choosing the seed for what it does to the
 *    *neutrals* rather than for what it does to the buttons is the single
 *    highest-leverage decision in an M3 theme, and it is the one most often made
 *    backwards.
 *
 * 2. **It is the colour of the thing itself.** Sienna is the pigment 19th
 *    century atlas plates were engraved and printed in; it sits between CSS
 *    `sienna` (#A0522D, hue 44.6) and `saddlebrown` (#8B4513, hue 50.9). This
 *    app is a cartography game, and it should look like the object it is about.
 *
 * 3. **It leaves blue alone.** Water is blue on every map anyone has ever read,
 *    and that convention is not ours to spend. A warm accent never competes with
 *    it; a blue accent would put the app's own buttons in the same hue family as
 *    the sea.
 *
 * 4. **Its tone-40 and tone-80 stops are usable colours.** Light-mode primary
 *    lands on a rich sienna at 6.2:1 against the surface, dark-mode primary on a
 *    warm apricot at 10.9:1 — no rescue tweaking needed at either end.
 *
 * ## Extended palettes
 *
 * M3's six reference palettes cover the chrome and nothing else. The map needs
 * two lines that must never be confused with each other, and the scoreboard
 * needs an ordinal ramp; neither has a home in the core scheme. Material's own
 * answer to this is *extended colours* — additional source colours carried
 * through the identical tonal-palette machinery — which is exactly what these
 * are. They are generated, not picked.
 *
 * The hues were not chosen by taste. See `mapPalette.ts` for the search that
 * produced them and `color/cvd.ts` for the criterion it optimised.
 */

import { referencePalettesFromSeed, createTonalPalette } from './color/tonalPalette';
import type { ReferencePalettes, TonalPalette } from './color/tonalPalette';

/** Burnt sienna. See the module docblock — this is the only colour in the app
 *  that was chosen rather than computed. */
export const SEED = '#9A4A1E';

/**
 * The player's own stroke: ultramarine ink.
 *
 * Hue 275 and chroma 0.20 came out of an exhaustive search (5-degree grid over
 * every hue pair) for the pair of hues whose *chromatic* separation survives
 * best across protanopia, deuteranopia and tritanopia — see the note on
 * `TRUTH_HUE` for why chromatic separation and not plain colour difference.
 * The optimum was hue 260 against hue 35; 275 is 15 degrees off it, given up on
 * purpose to put more distance between the ink and the sea, and it costs only
 * 0.03 of worst-case separation.
 */
export const INK_HUE = 275;
export const INK_CHROMA = 0.2;

/**
 * The revealed answer: vermilion, the colour printed atlases rule their
 * boundaries in.
 *
 * Why the pairing was searched rather than eyeballed: the reveal draws the
 * truth *on top of* the player's stroke, frequently within a few pixels of it,
 * and nothing else on screen says which line is which. If the two collapse for
 * a dichromat, the payoff of the entire game is unreadable for ~8% of men.
 *
 * The search optimised worst-case *chromatic* distance (the a/b plane of OKLab)
 * rather than full dE, and that distinction is the whole finding. Ranked by
 * plain dE, the best pair in the entire hue space is red against green — because
 * the Vienot projection makes a dichromat's red much brighter than their green,
 * so the simulated colours are far apart in *lightness*. That is a real
 * difference and a useless one: it is exactly the cue that anti-aliasing, thin
 * strokes and varying backdrops destroy, and it is why red/green has been the
 * canonical accessibility failure for forty years despite "measuring" fine.
 * Scoring only the chromatic component asks the question that matters — do these
 * two land on opposite sides of the observer's surviving colour axis — and it
 * ranks blue against orange first, red against green nowhere near it.
 */
export const TRUTH_HUE = 30;
export const TRUTH_CHROMA = 0.2;

/**
 * Score ramp hues. Teal / gold / red.
 *
 * The same search run over hue *triples* returns a hard result: no three hues
 * exist whose mutual chromatic separation survives dichromacy — the best triple
 * in the whole space manages 0.072 dE-OK, a third of what the ink/truth pair
 * gets and well below anything reliable. A dichromat's colour vision is
 * one-dimensional, so it can carry a binary distinction and not a three-way one.
 *
 * The ramp is therefore built on **tone**, with hue as a second, redundant cue:
 * good / mid / bad are 14 tones apart in light mode and 14 apart in dark, which
 * reads as an ordered ramp in greyscale, in every dichromacy, and in
 * achromatopsia. Callers must still label the score in words — `Grade.label`
 * already carries one, and colour alone would fail WCAG 1.4.1 regardless of
 * which hues were chosen.
 */
export const SUCCESS_HUE = 195;
export const CAUTION_HUE = 75;
export const SCORE_CHROMA = 0.13;

export interface AppPalettes extends ReferencePalettes {
  /** The player's stroke. */
  ink: TonalPalette;
  /** The revealed answer. */
  truth: TonalPalette;
  /** Top of the score ramp. */
  success: TonalPalette;
  /** Middle of the score ramp. */
  caution: TonalPalette;
}

export function createAppPalettes(seed: string = SEED): AppPalettes {
  return {
    ...referencePalettesFromSeed(seed),
    ink: createTonalPalette(INK_HUE, INK_CHROMA),
    truth: createTonalPalette(TRUTH_HUE, TRUTH_CHROMA),
    success: createTonalPalette(SUCCESS_HUE, SCORE_CHROMA),
    caution: createTonalPalette(CAUTION_HUE, SCORE_CHROMA),
  };
}

/** Built once: the tone solver is a nested bisection and there is exactly one
 *  seed in this app. */
export const APP_PALETTES: AppPalettes = createAppPalettes(SEED);
