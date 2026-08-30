/**
 * The design system's public surface.
 *
 * Everything the rest of the app needs is here; nothing else in `ui/theme/**`
 * should be imported directly by `ui/map` or `ui/app`.
 *
 * ## The three things to know
 *
 * 1. **Colours come from `theme.m3.color`, not `theme.palette`.** Both work —
 *    the M3 roles are mapped onto MUI's M2 slots — but `m3.color` has the ~30
 *    roles that actually describe the design (`surfaceContainerHigh`,
 *    `onSurfaceVariant`, `outlineVariant`), and MUI's palette has five.
 *
 * 2. **Map colours come from `useMapPalette()` / `mapPaletteFor(theme)`.**
 *    Never hardcode a colour into a d3 or canvas render pass; the map has a dark
 *    mode too. And read `MapPalette.countryFill`'s docblock before you touch
 *    anything to do with country fills.
 *
 * 3. **Animations must go through `useMotion()`.** It returns the M3 easing
 *    curves and durations, with the durations collapsed to 1ms when the player
 *    has asked their operating system for reduced motion. Reaching past it for
 *    a raw number from `DURATION` puts that setting on the floor.
 */

import { useTheme } from '@mui/material/styles';
import type { Theme } from '@mui/material/styles';

import { mapPaletteFor } from './theme';
import type { MapPalette } from './mapPalette';
import { usePrefersReducedMotion } from './AppThemeProvider';
import { MOTION } from './tokens';
import type { DurationTokens, EasingTokens } from './tokens';

/* --------------------------------------------------------------- exports -- */

export {
  AppThemeProvider,
  useColorMode,
  usePrefersReducedMotion,
  // Shorter alias for the same hook; both names are load-bearing in app code.
  usePrefersReducedMotion as useReducedMotion,
  COLOR_MODE_KEY,
} from './AppThemeProvider';
export type { ColorModeApi, ColorModePreference } from './AppThemeProvider';

export { createAppTheme, themeFor, mapPaletteFor, LIGHT_THEME, DARK_THEME } from './theme';
export type { M3Tokens } from './theme';

export type { MapPalette } from './mapPalette';
export { MAP_KEYS } from './mapPalette';

export type { ColorMode, M3ColorScheme } from './scheme';
export { ROLE_NAMES } from './scheme';

export { SEED } from './palettes';
export type { AppPalettes } from './palettes';
export type { TonalPalette } from './color/tonalPalette';

export {
  SHAPE,
  STATE,
  MOTION,
  EASING,
  DURATION,
  DURATION_REDUCED,
  TYPE_SCALE,
  M3_TYPE_STYLES,
  FONT_BRAND,
  FONT_PLAIN,
  FONT_NUMERIC,
  stateLayer,
  tonalElevation,
} from './tokens';
export type {
  DurationName,
  DurationTokens,
  EasingTokens,
  M3TypeStyle,
  MotionTokens,
  ShapeScale,
  StateOpacities,
} from './tokens';

export { contrastRatio, withAlpha, blend, toneOf } from './color/oklch';

export { ThemeShowcase } from './ThemeShowcase';

/* ----------------------------------------------------------------- hooks -- */

/** The map colours for the current theme. */
export function useMapPalette(): MapPalette {
  const theme: Theme = useTheme();
  return mapPaletteFor(theme);
}

export interface Motion {
  easing: EasingTokens;
  /** M3 durations in ms — every one of them 1 when the player has asked for
   *  reduced motion, so a caller can use these unconditionally. */
  duration: DurationTokens;
  reduced: boolean;
}

/**
 * The motion tokens, already reconciled with `prefers-reduced-motion`.
 *
 * Use this rather than `DURATION` directly. `reduced` is exposed as well for the
 * cases where shortening is not enough — a stroke that *draws itself* should be
 * rendered complete rather than drawn in 1ms.
 */
export function useMotion(): Motion {
  const reduced = usePrefersReducedMotion();
  return {
    easing: MOTION.easing,
    duration: reduced ? MOTION.reducedDuration : MOTION.duration,
    reduced,
  };
}
