/**
 * Material 3 colour roles.
 *
 * A role is a (palette, tone) pair and nothing else — `primary` in light mode
 * *is* "primary palette, tone 40", and in dark mode it *is* "primary palette,
 * tone 80". Writing the tone tables out as data rather than as two hand-built
 * colour objects is what makes the two modes provably the same design: there is
 * one list of roles, and a mode is a column in it.
 *
 * The tone numbers below are Material 3's own (the 2023 revision, i.e. with the
 * `surfaceContainer*` levels and without the deprecated `background`/`surface`
 * split that preceded them). Where M3 specifies a non-decade tone — surface at
 * 98, surfaceContainerHigh at 92, dark surface at 6 — that number is used as
 * given; the palette generator takes any real tone, so there is no reason to
 * round M3's spec to the nearest stop.
 */

import type { AppPalettes } from './palettes';
import type { TonalPalette } from './color/tonalPalette';

export type ColorMode = 'light' | 'dark';

/** Every role name in the scheme. */
export interface M3ColorScheme {
  primary: string;
  onPrimary: string;
  primaryContainer: string;
  onPrimaryContainer: string;
  inversePrimary: string;

  secondary: string;
  onSecondary: string;
  secondaryContainer: string;
  onSecondaryContainer: string;

  tertiary: string;
  onTertiary: string;
  tertiaryContainer: string;
  onTertiaryContainer: string;

  error: string;
  onError: string;
  errorContainer: string;
  onErrorContainer: string;

  /** Kept as an alias of `surface`; M3 2023 collapsed the two. */
  background: string;
  onBackground: string;

  surface: string;
  onSurface: string;
  surfaceVariant: string;
  onSurfaceVariant: string;
  surfaceDim: string;
  surfaceBright: string;
  surfaceContainerLowest: string;
  surfaceContainerLow: string;
  surfaceContainer: string;
  surfaceContainerHigh: string;
  surfaceContainerHighest: string;
  /** The colour tonal elevation tints a surface with. See `tokens.ts`. */
  surfaceTint: string;

  inverseSurface: string;
  inverseOnSurface: string;

  outline: string;
  outlineVariant: string;

  shadow: string;
  scrim: string;

  /* Extended roles — see `palettes.ts`. */
  success: string;
  onSuccess: string;
  successContainer: string;
  onSuccessContainer: string;
  caution: string;
  onCaution: string;
  cautionContainer: string;
  onCautionContainer: string;
}

type PaletteKey = keyof AppPalettes;

/** `[palette, lightTone, darkTone]`. */
type RoleSpec = readonly [PaletteKey, number, number];

/**
 * The entire scheme, as data. Read a row as "this role comes from that palette,
 * at this tone in light mode and that tone in dark mode".
 */
const ROLES: Readonly<Record<keyof M3ColorScheme, RoleSpec>> = {
  primary: ['primary', 40, 80],
  onPrimary: ['primary', 100, 20],
  primaryContainer: ['primary', 90, 30],
  onPrimaryContainer: ['primary', 10, 90],
  inversePrimary: ['primary', 80, 40],

  secondary: ['secondary', 40, 80],
  onSecondary: ['secondary', 100, 20],
  secondaryContainer: ['secondary', 90, 30],
  onSecondaryContainer: ['secondary', 10, 90],

  tertiary: ['tertiary', 40, 80],
  onTertiary: ['tertiary', 100, 20],
  tertiaryContainer: ['tertiary', 90, 30],
  onTertiaryContainer: ['tertiary', 10, 90],

  error: ['error', 40, 80],
  onError: ['error', 100, 20],
  errorContainer: ['error', 90, 30],
  onErrorContainer: ['error', 10, 90],

  background: ['neutral', 98, 6],
  onBackground: ['neutral', 10, 90],

  surface: ['neutral', 98, 6],
  onSurface: ['neutral', 10, 90],
  surfaceVariant: ['neutralVariant', 90, 30],
  onSurfaceVariant: ['neutralVariant', 30, 80],
  surfaceDim: ['neutral', 87, 6],
  surfaceBright: ['neutral', 98, 24],
  surfaceContainerLowest: ['neutral', 100, 4],
  surfaceContainerLow: ['neutral', 96, 10],
  surfaceContainer: ['neutral', 94, 12],
  surfaceContainerHigh: ['neutral', 92, 17],
  surfaceContainerHighest: ['neutral', 90, 22],
  surfaceTint: ['primary', 40, 80],

  inverseSurface: ['neutral', 20, 90],
  inverseOnSurface: ['neutral', 95, 20],

  outline: ['neutralVariant', 50, 60],
  outlineVariant: ['neutralVariant', 80, 30],

  shadow: ['neutral', 0, 0],
  scrim: ['neutral', 0, 0],

  success: ['success', 40, 80],
  onSuccess: ['success', 100, 20],
  successContainer: ['success', 90, 30],
  onSuccessContainer: ['success', 10, 90],
  caution: ['caution', 40, 80],
  onCaution: ['caution', 100, 20],
  cautionContainer: ['caution', 90, 30],
  onCautionContainer: ['caution', 10, 90],
};

export const ROLE_NAMES = Object.keys(ROLES) as (keyof M3ColorScheme)[];

/** The (palette, tone) definition behind a role, for tests and the showcase. */
export function roleSpec(role: keyof M3ColorScheme, mode: ColorMode): {
  palette: PaletteKey;
  tone: number;
} {
  const [palette, light, dark] = ROLES[role];
  return { palette, tone: mode === 'light' ? light : dark };
}

/**
 * Pairs that M3 guarantees are legible together, as `[foreground, background]`.
 * Exported because the contrast test asserts over exactly this list — a role
 * added without a legibility partner is a role nobody checked.
 */
export const CONTRAST_PAIRS: readonly (readonly [keyof M3ColorScheme, keyof M3ColorScheme])[] = [
  ['onPrimary', 'primary'],
  ['onPrimaryContainer', 'primaryContainer'],
  ['onSecondary', 'secondary'],
  ['onSecondaryContainer', 'secondaryContainer'],
  ['onTertiary', 'tertiary'],
  ['onTertiaryContainer', 'tertiaryContainer'],
  ['onError', 'error'],
  ['onErrorContainer', 'errorContainer'],
  ['onSuccess', 'success'],
  ['onSuccessContainer', 'successContainer'],
  ['onCaution', 'caution'],
  ['onCautionContainer', 'cautionContainer'],
  ['onBackground', 'background'],
  ['onSurface', 'surface'],
  ['onSurface', 'surfaceContainerLowest'],
  ['onSurface', 'surfaceContainerLow'],
  ['onSurface', 'surfaceContainer'],
  ['onSurface', 'surfaceContainerHigh'],
  ['onSurface', 'surfaceContainerHighest'],
  ['onSurface', 'surfaceDim'],
  ['onSurface', 'surfaceBright'],
  ['onSurfaceVariant', 'surface'],
  ['onSurfaceVariant', 'surfaceVariant'],
  ['inverseOnSurface', 'inverseSurface'],
  ['primary', 'surface'],
  ['secondary', 'surface'],
  ['tertiary', 'surface'],
  ['error', 'surface'],
  ['success', 'surface'],
  ['caution', 'surface'],
  ['inversePrimary', 'inverseSurface'],
] as const;

/**
 * Roles that carry meaning as a line or boundary rather than as text, and so are
 * held to WCAG 1.4.11 (3:1) rather than 1.4.3 (4.5:1).
 */
export const NON_TEXT_PAIRS: readonly (readonly [keyof M3ColorScheme, keyof M3ColorScheme])[] = [
  ['outline', 'surface'],
  ['outline', 'surfaceContainerHighest'],
] as const;

export function createColorScheme(palettes: AppPalettes, mode: ColorMode): M3ColorScheme {
  const resolve = (spec: RoleSpec): string => {
    const [key, light, dark] = spec;
    const palette: TonalPalette = palettes[key];
    return palette.tone(mode === 'light' ? light : dark);
  };

  // Built by walking ROLES so a role can never be added to the type without
  // being added to the table (TypeScript checks the Record is total) nor added
  // to the table and forgotten here.
  const out = {} as Record<keyof M3ColorScheme, string>;
  for (const name of ROLE_NAMES) {
    out[name] = resolve(ROLES[name]);
  }
  return out;
}
