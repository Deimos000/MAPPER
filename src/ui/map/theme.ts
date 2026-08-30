/**
 * The map's view of the theme.
 *
 * The colours themselves belong to `/src/ui/theme`, which solves them as tonal
 * pairs and tests their contrast. This module is the single seam between the two
 * lanes: it takes that `MapPalette` and adds the handful of things only the map
 * surface needs — the error ramp for the reveal, the label halo, the skeleton
 * tone — so that no component in this lane contains a colour literal.
 *
 * ## The rule the seam protects (SPEC D2)
 *
 * `countryFill` is ONE token. In MODE_BORDER the two countries must be painted
 * with the same fill, because two different fills meeting along the hidden
 * border would draw that border as a colour seam — perfectly, invisibly, and
 * while looking entirely correct. Nothing here derives a fill from
 * `RoundLayer.role`, and `resolveLayers` chooses a single fill token per ROUND
 * rather than per layer, so the two cannot diverge even if a future mode mixes
 * roles.
 */

import { useEffect, useMemo, useState } from 'react';
import { useTheme } from '@mui/material/styles';

import {
  LIGHT_THEME,
  MOTION,
  mapPaletteFor,
  useReducedMotion,
  withAlpha,
} from '@/ui/theme';
import type { MapPalette } from '@/ui/theme';

/**
 * The theme's map palette plus what only the drawing surface needs.
 *
 * Extends rather than renames, so both lanes speak one vocabulary: `outline`,
 * `countryStroke`, `truthHalo` and the rest mean here exactly what they mean in
 * `theme/mapPalette.ts`.
 */
export interface MapSurfacePalette extends MapPalette {
  /**
   * Close-to-far bands for colouring the attempt by local error. The theme's
   * own ordinal ramp: separated by tone as well as hue, so it survives
   * greyscale and dichromacy.
   */
  errorRamp: readonly string[];
  /** Hairlines drawn from the attempt to the nearest point on the truth. */
  whisker: string;
  /** Marker label text, and the halo stroked under it. */
  label: string;
  labelHalo: string;
  /**
   * Names of countries that are only context — the ones a river passes
   * through, say. Quieter than `label` so a round about the Danube does not
   * read as a round about Hungary.
   */
  contextLabel: string;
  /** The placeholder shown while a round is being dealt. */
  skeleton: string;
}

export interface MapMotion {
  /** Milliseconds the truth takes to draw itself on. */
  revealMs: number;
  /** M3 emphasized-decelerate: quick off the mark, long settle. */
  revealEasing: string;
  /**
   * Milliseconds a stepped zoom (a button, a key, a double-tap) takes to
   * arrive. Short: this is a camera move the player asked for and is waiting
   * on, not a flourish. Zero under reduced motion — the camera jumps, which is
   * the correct reading of that setting for a change of viewpoint.
   */
  zoomMs: number;
  /**
   * True when the player asked for less motion. The reveal then shows its final
   * state immediately — a line that draws itself in 1 ms is not a shortened
   * animation, it is a flicker.
   */
  reduced: boolean;
}

/**
 * Tokens for the map surface.
 *
 * Falls back to the theme lane's own light theme when rendered outside
 * `AppThemeProvider` (a test, a preview, a storybook). That is still one source
 * of truth — it is the same table, resolved for the same mode — rather than a
 * private set of colours that could drift.
 */
export function useMapSurfacePalette(): MapSurfacePalette {
  const theme = useTheme();
  const base = theme.m3 === undefined ? mapPaletteFor(LIGHT_THEME) : mapPaletteFor(theme);
  const text = theme.palette?.text?.primary ?? base.outline;

  return useMemo(
    () => ({
      ...base,
      errorRamp: [base.scoreGood, base.scoreMid, base.scoreBad],
      // Faint on purpose: the whiskers say which way the attempt drifted, and a
      // comb as loud as either line would bury both.
      whisker: withAlpha(base.outline, 0.4),
      label: text,
      // Derived from `outline` rather than from the text colour: MUI hands the
      // latter over as `rgba(...)` and `withAlpha` only speaks hex. `outline`
      // is the theme's own "a line the player should read" tone, in both modes.
      contextLabel: withAlpha(base.outline, 0.92),
      // `inkGlow` is the theme's "wider stroke painted underneath" tone —
      // near-white in light mode, near-black in dark — which is exactly what a
      // label needs to survive crossing a coastline.
      labelHalo: withAlpha(base.inkGlow, 0.88),
      skeleton: base.contextFill,
    }),
    [base, text],
  );
}

/** Reveal timing, already reconciled with `prefers-reduced-motion`. */
export function useMapMotion(): MapMotion {
  const reduced = useReducedMotion();
  return useMemo(
    () => ({
      // Long enough to read as the line being drawn rather than appearing;
      // short enough that a player hitting "next" is never waiting on it.
      revealMs: MOTION.duration.extraLong3,
      revealEasing: MOTION.easing.emphasizedDecelerate,
      zoomMs: reduced ? 0 : MOTION.duration.short4,
      reduced,
    }),
    [reduced],
  );
}

/**
 * Device pixel ratio, kept current across a move between displays.
 *
 * Not a constant: dragging a window from a retina laptop to an external monitor
 * changes it, and a canvas sized for the wrong one is either blurry or four
 * times too expensive to paint.
 */
export function useDevicePixelRatio(): number {
  const [dpr, setDpr] = useState(() =>
    typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const query = window.matchMedia(`(resolution: ${dpr}dppx)`);
    if (typeof query.addEventListener !== 'function') return undefined;
    const onChange = (): void => {
      setDpr(window.devicePixelRatio || 1);
    };
    query.addEventListener('change', onChange);
    return () => {
      query.removeEventListener('change', onChange);
    };
  }, [dpr]);

  return dpr;
}
