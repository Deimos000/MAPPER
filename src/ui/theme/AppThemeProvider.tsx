/**
 * The theme provider and the colour-mode control.
 *
 * Three states, not two: `light`, `dark` and `system`. Collapsing `system` into
 * whichever mode it currently resolves to would mean a player who has never
 * touched the setting stops following their OS when it flips at sunset — the
 * setting has to remember the *intent*, not the outcome.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import CssBaseline from '@mui/material/CssBaseline';
import { ThemeProvider } from '@mui/material/styles';

import type { ColorMode } from './scheme';
import { themeFor } from './theme';

export type ColorModePreference = 'light' | 'dark' | 'system';

export interface ColorModeApi {
  /** What the player asked for. */
  mode: ColorModePreference;
  /** What that currently means. */
  resolved: ColorMode;
  setMode(mode: ColorModePreference): void;
}

export const COLOR_MODE_KEY = 'cartographer:theme';

const DARK_QUERY = '(prefers-color-scheme: dark)';
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

/* ------------------------------------------------------------ persistence -- */

/**
 * Both helpers guard the *property access*, not just the call. Safari in
 * Lockdown Mode and any browser with site data blocked for the origin throw a
 * SecurityError on `window.localStorage` itself, before `getItem` is ever
 * reached — so `typeof localStorage === 'undefined'` outside a try block is not
 * enough, and a theme preference is nowhere near worth a white screen.
 */
function readStoredMode(): ColorModePreference | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(COLOR_MODE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
    return null;
  } catch {
    return null;
  }
}

function writeStoredMode(mode: ColorModePreference): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(COLOR_MODE_KEY, mode);
  } catch {
    // Private mode, quota, blocked site data. The session still works.
  }
}

/* ----------------------------------------------------------- media query -- */

function matchMediaSafe(query: string): MediaQueryList | null {
  try {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
    return window.matchMedia(query);
  } catch {
    return null;
  }
}

/** Subscribe to a media query and report whether it currently matches. */
function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState<boolean>(() => matchMediaSafe(query)?.matches ?? false);

  useEffect(() => {
    const list = matchMediaSafe(query);
    if (list === null) return;
    // Re-read on subscribe: the query can have changed between the initial
    // render and this effect.
    setMatches(list.matches);
    const onChange = (event: MediaQueryListEvent): void => {
      setMatches(event.matches);
    };
    list.addEventListener('change', onChange);
    return () => {
      list.removeEventListener('change', onChange);
    };
  }, [query]);

  return matches;
}

/**
 * Whether the player has asked their system for reduced motion.
 *
 * **Every animation in the app must consult this** — directly, or through
 * `useMotion()` which folds it into the duration tokens. MUI's own components
 * already honour it via `motion.reducedMotion: 'system'` in the theme, but a
 * hand-written reveal animation, a canvas tween or a CSS transition written in
 * `sx` does not, and "prefers reduced motion" is a medical setting for a
 * non-trivial number of people rather than a taste one.
 */
export function usePrefersReducedMotion(): boolean {
  return useMediaQuery(REDUCED_MOTION_QUERY);
}

/* -------------------------------------------------------------- provider -- */

const ColorModeContext = createContext<ColorModeApi | null>(null);

export function AppThemeProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [mode, setModeState] = useState<ColorModePreference>(() => readStoredMode() ?? 'system');
  const systemDark = useMediaQuery(DARK_QUERY);

  const setMode = useCallback((next: ColorModePreference): void => {
    setModeState(next);
    writeStoredMode(next);
  }, []);

  const resolved: ColorMode = mode === 'system' ? (systemDark ? 'dark' : 'light') : mode;
  const theme = themeFor(resolved);

  const api = useMemo<ColorModeApi>(
    () => ({ mode, resolved, setMode }),
    [mode, resolved, setMode],
  );

  return (
    <ColorModeContext.Provider value={api}>
      <ThemeProvider theme={theme}>
        {/* `enableColorScheme` sets the CSS `color-scheme` property, which is
            what makes form controls, scrollbars and the canvas backdrop the
            browser paints outside our DOM follow the theme. */}
        <CssBaseline enableColorScheme />
        {children}
      </ThemeProvider>
    </ColorModeContext.Provider>
  );
}

export function useColorMode(): ColorModeApi {
  const value = useContext(ColorModeContext);
  if (value === null) {
    throw new Error('useColorMode must be used inside <AppThemeProvider>.');
  }
  return value;
}
