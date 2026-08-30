/**
 * Assembling the MUI theme, and teaching TypeScript about the parts of Material
 * 3 that MUI does not ship.
 *
 * MUI's `Theme` is Material *2* — one `primary.main`, five shadow-based
 * elevations, an M2 type scale. Rather than fight it, this file does two things:
 *
 *  1. Maps the M3 roles onto the M2 palette slots that MUI's own components read
 *     (`palette.primary.main`, `palette.background.paper`, `palette.action.*`),
 *     so every unstyled MUI primitive lands somewhere defensible.
 *  2. Hangs the real M3 token set off `theme.m3`, which is what app code should
 *     read. `theme.palette.primary.main` and `theme.m3.color.primary` are the
 *     same string; the second one says what it means.
 */

import { createTheme } from '@mui/material/styles';
import type { Shadows, Theme, ThemeOptions } from '@mui/material/styles';
import type { CSSProperties } from '@mui/material/styles';

import { withAlpha } from './color/oklch';
import type { AppPalettes } from './palettes';
import { APP_PALETTES, SEED } from './palettes';
import { createColorScheme } from './scheme';
import type { ColorMode, M3ColorScheme } from './scheme';
import { createMapPalette } from './mapPalette';
import type { MapPalette } from './mapPalette';
import { createComponents } from './components';
import {
  DURATION,
  EASING,
  elevationShadows,
  FONT_PLAIN,
  MOTION,
  SHAPE,
  STATE,
  TYPE_SCALE,
  tonalElevation,
} from './tokens';
import type { MotionTokens, ShapeScale, StateOpacities, M3TypeScale } from './tokens';

/** Everything Material 3 that MUI has no slot for, in one place. */
export interface M3Tokens {
  mode: ColorMode;
  /** The source colour the whole system was generated from. */
  seed: string;
  /** The tonal palettes themselves, for anything needing a tone MUI's roles do
   *  not expose (a hairline at tone 85, a scrim at tone 4). */
  palettes: AppPalettes;
  color: M3ColorScheme;
  map: MapPalette;
  shape: ShapeScale;
  state: StateOpacities;
  motion: MotionTokens;
  type: M3TypeScale;
  /** `surface` tinted with `surfaceTint` at the M3 opacity for that level. */
  elevation(level: number): string;
}

/* ------------------------------------------------ TypeScript augmentation -- */

declare module '@mui/material/styles' {
  interface Theme {
    m3: M3Tokens;
  }
  interface ThemeOptions {
    m3?: M3Tokens;
  }

  interface TypographyVariants {
    displayLarge: CSSProperties;
    displayMedium: CSSProperties;
    displaySmall: CSSProperties;
    headlineLarge: CSSProperties;
    headlineMedium: CSSProperties;
    headlineSmall: CSSProperties;
    titleLarge: CSSProperties;
    titleMedium: CSSProperties;
    titleSmall: CSSProperties;
    bodyLarge: CSSProperties;
    bodyMedium: CSSProperties;
    bodySmall: CSSProperties;
    labelLarge: CSSProperties;
    labelMedium: CSSProperties;
    labelSmall: CSSProperties;
  }

  interface TypographyVariantsOptions {
    displayLarge?: CSSProperties;
    displayMedium?: CSSProperties;
    displaySmall?: CSSProperties;
    headlineLarge?: CSSProperties;
    headlineMedium?: CSSProperties;
    headlineSmall?: CSSProperties;
    titleLarge?: CSSProperties;
    titleMedium?: CSSProperties;
    titleSmall?: CSSProperties;
    bodyLarge?: CSSProperties;
    bodyMedium?: CSSProperties;
    bodySmall?: CSSProperties;
    labelLarge?: CSSProperties;
    labelMedium?: CSSProperties;
    labelSmall?: CSSProperties;
  }
}

declare module '@mui/material/Typography' {
  interface TypographyPropsVariantOverrides {
    displayLarge: true;
    displayMedium: true;
    displaySmall: true;
    headlineLarge: true;
    headlineMedium: true;
    headlineSmall: true;
    titleLarge: true;
    titleMedium: true;
    titleSmall: true;
    bodyLarge: true;
    bodyMedium: true;
    bodySmall: true;
    labelLarge: true;
    labelMedium: true;
    labelSmall: true;
  }
}

declare module '@mui/material/Button' {
  interface ButtonPropsVariantOverrides {
    /** M3 filled. Identical to MUI's `contained`; both names work. */
    filled: true;
    /** M3 filled-tonal: a secondary-container button. */
    tonal: true;
    /** M3 elevated: a low-emphasis button that still lifts off the surface. */
    elevated: true;
  }
}

/* --------------------------------------------------------------- shadows -- */

/**
 * MUI wants 25 elevation shadows; M3 has 6 levels. Index 0-5 map straight
 * across and everything above 5 is clamped, because a component asking for
 * elevation 12 is asking a Material 2 question.
 */
function shadowsFor(scheme: M3ColorScheme): Shadows {
  const m3 = elevationShadows(scheme);
  const top = m3[m3.length - 1] ?? 'none';
  const out: string[] = [];
  for (let i = 0; i < 25; i++) out.push(m3[i] ?? top);
  return out as unknown as Shadows;
}

/* ----------------------------------------------------------------- theme -- */

export function createAppTheme(mode: ColorMode, palettes: AppPalettes = APP_PALETTES): Theme {
  const color = createColorScheme(palettes, mode);
  const map = createMapPalette(palettes, mode);

  // MUI's PaletteColor wants light/dark variants. Taking them from the tonal
  // palette rather than letting MUI's `lighten`/`darken` guess keeps them on the
  // same hue line as everything else in the system.
  const shade = (key: 'primary' | 'secondary' | 'tertiary' | 'error', delta: number): string =>
    palettes[key].tone(mode === 'light' ? 40 + delta : 80 + delta);

  const options: ThemeOptions = {
    palette: {
      mode,
      primary: {
        main: color.primary,
        light: shade('primary', 15),
        dark: shade('primary', -15),
        contrastText: color.onPrimary,
      },
      secondary: {
        main: color.secondary,
        light: shade('secondary', 15),
        dark: shade('secondary', -15),
        contrastText: color.onSecondary,
      },
      info: {
        main: color.tertiary,
        light: shade('tertiary', 15),
        dark: shade('tertiary', -15),
        contrastText: color.onTertiary,
      },
      success: {
        main: color.success,
        contrastText: color.onSuccess,
      },
      warning: {
        main: color.caution,
        contrastText: color.onCaution,
      },
      error: {
        main: color.error,
        light: shade('error', 15),
        dark: shade('error', -15),
        contrastText: color.onError,
      },
      background: {
        default: color.background,
        // M3 has no "paper": a raised surface is a surfaceContainer level. Low
        // is the one MUI's default Paper is standing in for.
        paper: color.surfaceContainerLow,
      },
      text: {
        primary: color.onSurface,
        secondary: color.onSurfaceVariant,
        disabled: withAlpha(color.onSurface, STATE.disabledContent),
      },
      divider: color.outlineVariant,
      // Setting the opacities here is what makes state layers apply to MUI
      // components this theme never explicitly overrides.
      action: {
        active: color.onSurfaceVariant,
        hover: withAlpha(color.onSurface, STATE.hover),
        hoverOpacity: STATE.hover,
        selected: withAlpha(color.onSurface, STATE.focus),
        selectedOpacity: STATE.focus,
        focus: withAlpha(color.onSurface, STATE.focus),
        focusOpacity: STATE.focus,
        activatedOpacity: STATE.pressed,
        disabled: withAlpha(color.onSurface, STATE.disabledContent),
        disabledOpacity: STATE.disabledContent,
        disabledBackground: withAlpha(color.onSurface, STATE.disabledContainer),
      },
    },

    shape: { borderRadius: SHAPE.medium },
    shadows: shadowsFor(color),

    // MUI's own components then honour `prefers-reduced-motion` without every
    // call site remembering to. App-level animation still has to ask — see
    // `useMotion()`.
    motion: { reducedMotion: 'system' },

    transitions: {
      easing: {
        easeInOut: EASING.standard,
        easeOut: EASING.emphasizedDecelerate,
        easeIn: EASING.emphasizedAccelerate,
        sharp: EASING.emphasized,
      },
      duration: {
        shortest: DURATION.short2,
        shorter: DURATION.short3,
        short: DURATION.short4,
        standard: DURATION.medium1,
        complex: DURATION.medium3,
        enteringScreen: DURATION.medium2,
        leavingScreen: DURATION.short4,
      },
    },

    focusVisible: {
      outlineStyle: 'solid',
      outlineColor: color.primary,
      outlineWidth: 3,
      outlineOffset: 2,
    },

    typography: {
      fontFamily: FONT_PLAIN,
      ...TYPE_SCALE,
      // MUI's built-in variants are what its own internals reach for. Pointing
      // them at the nearest M3 style means an un-migrated component still comes
      // out of the same type scale as everything around it.
      h1: TYPE_SCALE.displaySmall,
      h2: TYPE_SCALE.headlineLarge,
      h3: TYPE_SCALE.headlineMedium,
      h4: TYPE_SCALE.headlineSmall,
      h5: TYPE_SCALE.titleLarge,
      h6: TYPE_SCALE.titleMedium,
      subtitle1: TYPE_SCALE.titleMedium,
      subtitle2: TYPE_SCALE.titleSmall,
      body1: TYPE_SCALE.bodyLarge,
      body2: TYPE_SCALE.bodyMedium,
      button: { ...TYPE_SCALE.labelLarge, textTransform: 'none' },
      caption: TYPE_SCALE.bodySmall,
      overline: { ...TYPE_SCALE.labelSmall, textTransform: 'uppercase' },
    },

    components: createComponents(color),

    m3: {
      mode,
      seed: SEED,
      palettes,
      color,
      map,
      shape: SHAPE,
      state: STATE,
      motion: MOTION,
      type: TYPE_SCALE,
      elevation: (level: number): string => tonalElevation(color, level),
    },
  };

  return createTheme(options);
}

/** Both themes, built once. Switching modes must not recompute ~120 nested
 *  bisections, and it must not hand React a new theme object identity for a
 *  mode it has already seen. */
export const LIGHT_THEME: Theme = createAppTheme('light');
export const DARK_THEME: Theme = createAppTheme('dark');

export function themeFor(mode: ColorMode): Theme {
  return mode === 'light' ? LIGHT_THEME : DARK_THEME;
}

/**
 * The map colours for a given theme.
 *
 * Exists as a plain function as well as a hook so that non-React code — a canvas
 * painter, a d3 render pass — can be handed a theme and get the same answer,
 * without a hook rule getting in the way.
 */
export function mapPaletteFor(theme: Theme): MapPalette {
  return theme.m3.map;
}
