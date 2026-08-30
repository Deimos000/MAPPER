/**
 * Dichromat simulation, used to prove that the two lines the reveal draws on top
 * of each other are still two lines for a colour-blind player.
 *
 * This is not decoration. `MODE_BORDER` reveals the truth *alongside* the
 * player's own stroke, often within a few pixels of it; if those two colours
 * collapse into one for ~8% of men, the reveal — the entire payoff of the game —
 * is unreadable, and nothing else on screen says which line was which.
 *
 * Method: Viénot, Brettel & Mollon (1999), "Digital video colourmaps for
 * checking the legibility of displays by dichromats". Their single-plane
 * projection is applied in *linear* RGB (applying it to gamma-encoded values is
 * the classic implementation bug and produces noticeably wrong hues). The
 * matrices below are the published ones for sRGB primaries under D65.
 *
 * Difference is then measured as Euclidean distance in OKLab (dE-OK), which is
 * the space the palettes are built in anyway. Rough calibration: ~0.02 is a just
 * noticeable difference for adjacent flat patches, ~0.10 is unmistakable, and
 * two ~4px strokes on a busy background want considerably more than that.
 */

import {
  linearRgbToOklab,
  linearToRgb,
  rgbToHex,
  rgbToLinear,
  hexToRgb,
  type LinearRgb,
} from './oklch';

export type Dichromacy = 'protanopia' | 'deuteranopia' | 'tritanopia';

export const DICHROMACIES: readonly Dichromacy[] = [
  'protanopia',
  'deuteranopia',
  'tritanopia',
] as const;

/** Row-major 3x3, applied to linear-light sRGB. */
type Matrix3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

const MATRICES: Readonly<Record<Dichromacy, Matrix3>> = {
  protanopia: [
    [0, 2.02344, -2.52581],
    [0, 1, 0],
    [0, 0, 1],
  ],
  deuteranopia: [
    [1, 0, 0],
    [0.49421, 0, 1.24827],
    [0, 0, 1],
  ],
  tritanopia: [
    [1, 0, 0],
    [0, 1, 0],
    [-0.395913, 0.801109, 0],
  ],
};

function applyMatrix(m: Matrix3, lin: LinearRgb): LinearRgb {
  const [row0, row1, row2] = m;
  return {
    r: row0[0] * lin.r + row0[1] * lin.g + row0[2] * lin.b,
    g: row1[0] * lin.r + row1[1] * lin.g + row1[2] * lin.b,
    b: row2[0] * lin.r + row2[1] * lin.g + row2[2] * lin.b,
  };
}

function clampLinear(lin: LinearRgb): LinearRgb {
  const clamp = (c: number): number => (c < 0 ? 0 : c > 1 ? 1 : c);
  return { r: clamp(lin.r), g: clamp(lin.g), b: clamp(lin.b) };
}

/** What `hex` looks like to a dichromat, as a hex colour. */
export function simulate(hex: string, kind: Dichromacy): string {
  const projected = applyMatrix(MATRICES[kind], rgbToLinear(hexToRgb(hex)));
  return rgbToHex(linearToRgb(clampLinear(projected)));
}

/** Euclidean distance in OKLab. */
export function deltaEOk(a: string, b: string): number {
  const la = linearRgbToOklab(rgbToLinear(hexToRgb(a)));
  const lb = linearRgbToOklab(rgbToLinear(hexToRgb(b)));
  return Math.hypot(la.L - lb.L, la.a - lb.a, la.b - lb.b);
}

/**
 * The worst dE-OK between two colours across normal vision and all three
 * dichromacies. This is the number that decides whether a pair is safe: a pair
 * is only as distinguishable as its weakest observer.
 */
export function worstCaseDelta(a: string, b: string): { delta: number; observer: string } {
  let worst = { delta: deltaEOk(a, b), observer: 'trichromat' };
  for (const kind of DICHROMACIES) {
    const delta = deltaEOk(simulate(a, kind), simulate(b, kind));
    if (delta < worst.delta) worst = { delta, observer: kind };
  }
  return worst;
}
