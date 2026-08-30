/**
 * The non-colour half of Material 3: type scale, shape scale, state layers,
 * tonal elevation and motion.
 *
 * These are the tokens the spec actually names, at the values the spec actually
 * gives. They are here as data rather than sprinkled through component
 * overrides so that "is this M3?" is a question that can be answered by reading
 * one file.
 */

import type { CSSProperties } from '@mui/material/styles';

import { blend, withAlpha } from './color/oklch';
import type { M3ColorScheme } from './scheme';

/* ------------------------------------------------------------ typeface ---- */

/**
 * M3 splits the type scale across two typefaces: a *brand* face for display and
 * headline, and a *plain* face for everything that has to be read in quantity.
 * The app is offline-first, so both are system stacks — there is no network at
 * runtime and a webfont link would be a load-bearing request that fails.
 *
 * Brand is a serif because this is an atlas: engraved plates set their titles in
 * one, and `ui-serif`/Georgia/Palatino are on every platform that matters. Plain
 * is the platform UI face, which is what users read fastest because it is what
 * they read all day.
 */
export const FONT_BRAND =
  "ui-serif, 'Iowan Old Style', 'Palatino Linotype', Palatino, Georgia, 'Times New Roman', serif";

export const FONT_PLAIN =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";

/** Distances, scores and coordinates are numbers that change in place. Tabular
 *  figures stop a counting score from shivering as the digits swap. */
export const FONT_NUMERIC = "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, monospace";

/* ----------------------------------------------------------- type scale --- */

export type M3TypeStyle =
  | 'displayLarge'
  | 'displayMedium'
  | 'displaySmall'
  | 'headlineLarge'
  | 'headlineMedium'
  | 'headlineSmall'
  | 'titleLarge'
  | 'titleMedium'
  | 'titleSmall'
  | 'bodyLarge'
  | 'bodyMedium'
  | 'bodySmall'
  | 'labelLarge'
  | 'labelMedium'
  | 'labelSmall';

export const M3_TYPE_STYLES: readonly M3TypeStyle[] = [
  'displayLarge',
  'displayMedium',
  'displaySmall',
  'headlineLarge',
  'headlineMedium',
  'headlineSmall',
  'titleLarge',
  'titleMedium',
  'titleSmall',
  'bodyLarge',
  'bodyMedium',
  'bodySmall',
  'labelLarge',
  'labelMedium',
  'labelSmall',
] as const;

interface TypeSpec {
  /** px */
  size: number;
  /** px */
  lineHeight: number;
  weight: number;
  /** px of letter-spacing, as M3 states it. */
  tracking: number;
  face: 'brand' | 'plain';
}

/** The M3 type scale, verbatim. Sizes and line heights in px, tracking in px. */
const TYPE: Readonly<Record<M3TypeStyle, TypeSpec>> = {
  displayLarge: { size: 57, lineHeight: 64, weight: 400, tracking: -0.25, face: 'brand' },
  displayMedium: { size: 45, lineHeight: 52, weight: 400, tracking: 0, face: 'brand' },
  displaySmall: { size: 36, lineHeight: 44, weight: 400, tracking: 0, face: 'brand' },

  headlineLarge: { size: 32, lineHeight: 40, weight: 400, tracking: 0, face: 'brand' },
  headlineMedium: { size: 28, lineHeight: 36, weight: 400, tracking: 0, face: 'brand' },
  headlineSmall: { size: 24, lineHeight: 32, weight: 400, tracking: 0, face: 'brand' },

  titleLarge: { size: 22, lineHeight: 28, weight: 400, tracking: 0, face: 'plain' },
  titleMedium: { size: 16, lineHeight: 24, weight: 500, tracking: 0.15, face: 'plain' },
  titleSmall: { size: 14, lineHeight: 20, weight: 500, tracking: 0.1, face: 'plain' },

  bodyLarge: { size: 16, lineHeight: 24, weight: 400, tracking: 0.5, face: 'plain' },
  bodyMedium: { size: 14, lineHeight: 20, weight: 400, tracking: 0.25, face: 'plain' },
  bodySmall: { size: 12, lineHeight: 16, weight: 400, tracking: 0.4, face: 'plain' },

  labelLarge: { size: 14, lineHeight: 20, weight: 500, tracking: 0.1, face: 'plain' },
  labelMedium: { size: 12, lineHeight: 16, weight: 500, tracking: 0.5, face: 'plain' },
  labelSmall: { size: 11, lineHeight: 16, weight: 500, tracking: 0.5, face: 'plain' },
};

const BASE_FONT_PX = 16;

/**
 * A type style as CSS.
 *
 * Sizes are emitted in `rem` even though M3 states them in px: a user who has
 * set a larger default font size in their browser is telling us something, and
 * px type ignores them. Line height is unitless for the same reason — it then
 * tracks the actual rendered size rather than freezing at the design size.
 */
function toCss(spec: TypeSpec): CSSProperties {
  return {
    fontFamily: spec.face === 'brand' ? FONT_BRAND : FONT_PLAIN,
    fontSize: `${spec.size / BASE_FONT_PX}rem`,
    lineHeight: spec.lineHeight / spec.size,
    fontWeight: spec.weight,
    letterSpacing: spec.tracking === 0 ? 'normal' : `${spec.tracking / spec.size}em`,
    ...(spec.face === 'brand' ? { fontVariantNumeric: 'tabular-nums' } : {}),
  };
}

export type M3TypeScale = Record<M3TypeStyle, CSSProperties>;

export const TYPE_SCALE: M3TypeScale = Object.fromEntries(
  M3_TYPE_STYLES.map((name) => [name, toCss(TYPE[name])]),
) as M3TypeScale;

/* ---------------------------------------------------------- shape scale --- */

/**
 * M3's shape scale, in px. `full` is a stadium: a large number rather than
 * `50%`, because `50%` on a non-square element gives an ellipse.
 */
export const SHAPE = {
  none: 0,
  extraSmall: 4,
  small: 8,
  medium: 12,
  large: 16,
  extraLarge: 28,
  full: 9999,
} as const;

export type ShapeScale = typeof SHAPE;

/* --------------------------------------------------------- state layers --- */

/**
 * M3 state layers. A component does not change colour on hover; it gets a
 * translucent layer of its own *content* colour laid over it, at these
 * opacities. That is why an M3 button hovers the same way whether it is filled,
 * tonal, outlined or text — the layer is derived from the pair it already has.
 */
export const STATE = {
  hover: 0.08,
  focus: 0.1,
  pressed: 0.1,
  dragged: 0.16,
  /** Disabled content is the `on*` colour at 38%; disabled containers at 12%. */
  disabledContent: 0.38,
  disabledContainer: 0.12,
} as const;

export type StateOpacities = typeof STATE;

/** A state layer as a translucent overlay colour, for `background-color`. */
export function stateLayer(onColor: string, opacity: number): string {
  return withAlpha(onColor, opacity);
}

/* ------------------------------------------------------ tonal elevation --- */

/**
 * M3 raises a surface by tinting it with `surfaceTint`, not by darkening the
 * space beneath it. The five levels are the spec's opacities.
 *
 * The shadows are deliberately far softer than MUI's defaults. In light mode
 * elevation is carried almost entirely by the container tone (which is why
 * `surfaceContainer*` exists) and the shadow is only there to say "this is
 * detached"; in dark mode a shadow is nearly invisible against a tone-6
 * background and the tint does all the work.
 */
export const ELEVATION_TINT_OPACITY: readonly number[] = [0, 0.05, 0.08, 0.11, 0.12, 0.14] as const;

export function tonalElevation(scheme: M3ColorScheme, level: number): string {
  const clamped = Math.max(0, Math.min(ELEVATION_TINT_OPACITY.length - 1, Math.round(level)));
  const opacity = ELEVATION_TINT_OPACITY[clamped] ?? 0;
  return blend(scheme.surface, scheme.surfaceTint, opacity);
}

/** M3 elevation shadows, index 0..5, as CSS `box-shadow`. */
export function elevationShadows(scheme: M3ColorScheme): string[] {
  const key = (o: number): string => withAlpha(scheme.shadow, o);
  return [
    'none',
    `0 1px 2px 0 ${key(0.3)}, 0 1px 3px 1px ${key(0.15)}`,
    `0 1px 2px 0 ${key(0.3)}, 0 2px 6px 2px ${key(0.15)}`,
    `0 1px 3px 0 ${key(0.3)}, 0 4px 8px 3px ${key(0.15)}`,
    `0 2px 3px 0 ${key(0.3)}, 0 6px 10px 4px ${key(0.15)}`,
    `0 4px 4px 0 ${key(0.3)}, 0 8px 12px 6px ${key(0.15)}`,
  ];
}

/* --------------------------------------------------------------- motion --- */

/**
 * M3 easing. `emphasized` is the one to reach for by default — it is the curve
 * that gives Material its characteristic "leaves fast, settles slow" feel.
 * `standard` is for small, functional moves that should not draw the eye.
 */
export const EASING = {
  emphasized: 'cubic-bezier(0.2, 0, 0, 1)',
  emphasizedDecelerate: 'cubic-bezier(0.05, 0.7, 0.1, 1)',
  emphasizedAccelerate: 'cubic-bezier(0.3, 0, 0.8, 0.15)',
  standard: 'cubic-bezier(0.2, 0, 0, 1)',
  standardDecelerate: 'cubic-bezier(0, 0, 0, 1)',
  standardAccelerate: 'cubic-bezier(0.3, 0, 1, 1)',
  linear: 'cubic-bezier(0, 0, 1, 1)',
} as const;

export type EasingTokens = typeof EASING;

/** M3 durations, in ms. */
export const DURATION = {
  short1: 50,
  short2: 100,
  short3: 150,
  short4: 200,
  medium1: 250,
  medium2: 300,
  medium3: 350,
  medium4: 400,
  long1: 450,
  long2: 500,
  long3: 550,
  long4: 600,
  extraLong1: 700,
  extraLong2: 800,
  extraLong3: 900,
  extraLong4: 1000,
} as const;

export type DurationName = keyof typeof DURATION;
export type DurationTokens = Readonly<Record<DurationName, number>>;

/**
 * Durations with every value collapsed to 1ms.
 *
 * 1 rather than 0 on purpose: a zero-duration CSS transition never fires
 * `transitionend`, so any animation whose completion is awaited would hang
 * forever for exactly the users who asked for less motion. Everything else
 * about it is instantaneous.
 */
export const DURATION_REDUCED: DurationTokens = Object.fromEntries(
  Object.keys(DURATION).map((key) => [key, 1]),
) as DurationTokens;

export interface MotionTokens {
  easing: EasingTokens;
  duration: DurationTokens;
  /** The same durations, flattened. Use via `useMotion()`, which picks. */
  reducedDuration: DurationTokens;
}

export const MOTION: MotionTokens = {
  easing: EASING,
  duration: DURATION,
  reducedDuration: DURATION_REDUCED,
};
