/**
 * MUI component overrides that turn Material 2 defaults into Material 3.
 *
 * The point of doing this here rather than per component is that state layers,
 * shape and typography then apply to primitives nobody remembered to restyle.
 * MUI's own defaults are M2: 4px corners, uppercase button labels, heavy drop
 * shadows for elevation, and hover states that lighten the *background* rather
 * than laying a translucent layer of the content colour over it. Each of those
 * is corrected once, below.
 *
 * ## How state layers are built
 *
 * M3 says a hovered component keeps its container colour and gains a layer of
 * its own content colour at 8%. Where the container is opaque (a filled button)
 * that is precomputed here as a flat blend, because a real translucent overlay
 * would need an extra stacking-context element on every component and would
 * composite against whatever happens to be behind it — which, in this app, is a
 * map. Where the container is transparent (a text button, an icon button) the
 * layer *is* a translucent colour, which is correct: there is nothing to blend
 * against until paint time.
 */

import type { Components, Theme } from '@mui/material/styles';

import { blend, withAlpha } from './color/oklch';
import type { M3ColorScheme } from './scheme';
import { SHAPE, STATE, TYPE_SCALE, FONT_PLAIN, EASING, DURATION } from './tokens';

/** An opaque container plus its content colour, blended at a state opacity. */
function layered(container: string, content: string, opacity: number): string {
  return blend(container, content, opacity);
}

const TRANSITION = `${DURATION.short4}ms ${EASING.standard}`;

export function createComponents(scheme: M3ColorScheme): Components<Theme> {
  const disabledContent = withAlpha(scheme.onSurface, STATE.disabledContent);
  const disabledContainer = withAlpha(scheme.onSurface, STATE.disabledContainer);

  return {
    MuiCssBaseline: {
      styleOverrides: {
        body: {
          backgroundColor: scheme.background,
          color: scheme.onBackground,
          // The map fills the viewport and the chrome floats on it; a rubber-band
          // scroll behind that just reveals the body colour under the map.
          overscrollBehavior: 'none',
        },
        '::selection': {
          backgroundColor: withAlpha(scheme.primary, 0.24),
        },
        // Scrollbars are chrome too, and a default light scrollbar on a dark
        // panel is the loudest thing on screen.
        '*': {
          scrollbarColor: `${scheme.outlineVariant} transparent`,
          scrollbarWidth: 'thin',
        },
      },
    },

    MuiPaper: {
      defaultProps: { elevation: 0 },
      styleOverrides: {
        root: {
          backgroundImage: 'none', // MUI's own M2 elevation-overlay gradient.
          color: scheme.onSurface,
        },
        rounded: { borderRadius: SHAPE.medium },
      },
    },

    /**
     * 28px, not M3's 12px card.
     *
     * Every card in this app is a panel floating over the map — the prompt, the
     * score, the settings sheet. M3 puts *that* class of container (bottom
     * sheets, dialogs, extended FABs) on the extra-large stop, and a 12px card
     * floating on a full-bleed map reads as a cut-out rather than a surface.
     */
    MuiCard: {
      defaultProps: { elevation: 0 },
      styleOverrides: {
        root: {
          borderRadius: SHAPE.extraLarge,
          backgroundColor: scheme.surfaceContainerLow,
          color: scheme.onSurface,
        },
      },
    },
    MuiCardContent: {
      styleOverrides: {
        root: { padding: 20, '&:last-child': { paddingBottom: 20 } },
      },
    },

    MuiButtonBase: {
      defaultProps: { disableRipple: false },
    },

    MuiButton: {
      defaultProps: { variant: 'contained', disableElevation: true },
      styleOverrides: {
        root: {
          ...TYPE_SCALE.labelLarge,
          textTransform: 'none', // M2's uppercase labels are gone in M3.
          borderRadius: SHAPE.full,
          minHeight: 40,
          paddingInline: 24,
          transition: `background-color ${TRANSITION}, box-shadow ${TRANSITION}`,
          '&.Mui-disabled': { color: disabledContent },
        },
        startIcon: { marginInlineStart: -8 },
        endIcon: { marginInlineEnd: -8 },
      },
      variants: [
        // M3 filled. `contained` and `filled` are the same button: `contained`
        // is MUI's name and stays working, `filled` is M3's and is what the
        // spec-facing code should say.
        {
          props: { variant: 'contained' },
          style: filledButton(scheme, disabledContainer, disabledContent),
        },
        {
          props: { variant: 'filled' },
          style: filledButton(scheme, disabledContainer, disabledContent),
        },
        {
          props: { variant: 'tonal' },
          style: {
            backgroundColor: scheme.secondaryContainer,
            color: scheme.onSecondaryContainer,
            '&:hover': {
              backgroundColor: layered(
                scheme.secondaryContainer,
                scheme.onSecondaryContainer,
                STATE.hover,
              ),
            },
            '&.Mui-focusVisible': {
              backgroundColor: layered(
                scheme.secondaryContainer,
                scheme.onSecondaryContainer,
                STATE.focus,
              ),
            },
            '&:active': {
              backgroundColor: layered(
                scheme.secondaryContainer,
                scheme.onSecondaryContainer,
                STATE.pressed,
              ),
            },
            '&.Mui-disabled': { backgroundColor: disabledContainer, color: disabledContent },
          },
        },
        {
          props: { variant: 'elevated' },
          style: {
            backgroundColor: scheme.surfaceContainerLow,
            color: scheme.primary,
            boxShadow: `0 1px 2px 0 ${withAlpha(scheme.shadow, 0.3)}, 0 1px 3px 1px ${withAlpha(scheme.shadow, 0.15)}`,
            '&:hover': {
              backgroundColor: layered(scheme.surfaceContainerLow, scheme.primary, STATE.hover),
            },
            '&.Mui-focusVisible': {
              backgroundColor: layered(scheme.surfaceContainerLow, scheme.primary, STATE.focus),
            },
            '&:active': {
              backgroundColor: layered(scheme.surfaceContainerLow, scheme.primary, STATE.pressed),
            },
            '&.Mui-disabled': {
              backgroundColor: disabledContainer,
              color: disabledContent,
              boxShadow: 'none',
            },
          },
        },
        {
          props: { variant: 'outlined' },
          style: {
            color: scheme.primary,
            borderColor: scheme.outline,
            '&:hover': {
              backgroundColor: withAlpha(scheme.primary, STATE.hover),
              borderColor: scheme.outline,
            },
            '&.Mui-focusVisible': {
              backgroundColor: withAlpha(scheme.primary, STATE.focus),
              borderColor: scheme.primary,
            },
            '&:active': { backgroundColor: withAlpha(scheme.primary, STATE.pressed) },
            '&.Mui-disabled': { borderColor: disabledContainer, color: disabledContent },
          },
        },
        {
          props: { variant: 'text' },
          style: {
            color: scheme.primary,
            paddingInline: 12,
            '&:hover': { backgroundColor: withAlpha(scheme.primary, STATE.hover) },
            '&.Mui-focusVisible': { backgroundColor: withAlpha(scheme.primary, STATE.focus) },
            '&:active': { backgroundColor: withAlpha(scheme.primary, STATE.pressed) },
          },
        },
      ],
    },

    MuiIconButton: {
      styleOverrides: {
        root: {
          borderRadius: SHAPE.full,
          color: scheme.onSurfaceVariant,
          transition: `background-color ${TRANSITION}`,
          '&:hover': { backgroundColor: withAlpha(scheme.onSurfaceVariant, STATE.hover) },
          '&.Mui-focusVisible': { backgroundColor: withAlpha(scheme.onSurfaceVariant, STATE.focus) },
          '&:active': { backgroundColor: withAlpha(scheme.onSurfaceVariant, STATE.pressed) },
          '&.Mui-disabled': { color: disabledContent },
        },
      },
      variants: [
        {
          props: { color: 'primary' },
          style: {
            color: scheme.primary,
            '&:hover': { backgroundColor: withAlpha(scheme.primary, STATE.hover) },
          },
        },
      ],
    },

    MuiFab: {
      defaultProps: { color: 'primary' },
      styleOverrides: {
        root: {
          borderRadius: SHAPE.large,
          backgroundColor: scheme.primaryContainer,
          color: scheme.onPrimaryContainer,
          boxShadow: `0 1px 2px 0 ${withAlpha(scheme.shadow, 0.3)}, 0 2px 6px 2px ${withAlpha(scheme.shadow, 0.15)}`,
          '&:hover': {
            backgroundColor: layered(
              scheme.primaryContainer,
              scheme.onPrimaryContainer,
              STATE.hover,
            ),
          },
          '&.Mui-focusVisible': {
            backgroundColor: layered(
              scheme.primaryContainer,
              scheme.onPrimaryContainer,
              STATE.focus,
            ),
          },
        },
        extended: { borderRadius: SHAPE.large, ...TYPE_SCALE.labelLarge, textTransform: 'none' },
      },
    },

    MuiChip: {
      styleOverrides: {
        root: {
          ...TYPE_SCALE.labelLarge,
          borderRadius: SHAPE.small,
          height: 32,
          backgroundColor: 'transparent',
          color: scheme.onSurfaceVariant,
          border: `1px solid ${scheme.outline}`,
          transition: `background-color ${TRANSITION}`,
        },
        filled: {
          backgroundColor: scheme.secondaryContainer,
          color: scheme.onSecondaryContainer,
          border: 'none',
        },
        outlined: { backgroundColor: 'transparent' },
        clickable: {
          '&:hover': { backgroundColor: withAlpha(scheme.onSurfaceVariant, STATE.hover) },
        },
        deleteIcon: { color: scheme.onSurfaceVariant },
        icon: { color: scheme.onSurfaceVariant },
      },
    },

    MuiDialog: {
      styleOverrides: {
        paper: {
          borderRadius: SHAPE.extraLarge,
          // M3 dialogs sit on surfaceContainerHigh, not on a tinted white.
          backgroundColor: scheme.surfaceContainerHigh,
          backgroundImage: 'none',
          padding: 8,
          boxShadow: `0 4px 4px 0 ${withAlpha(scheme.shadow, 0.3)}, 0 8px 12px 6px ${withAlpha(scheme.shadow, 0.15)}`,
        },
      },
    },
    MuiDialogTitle: {
      styleOverrides: {
        root: { ...TYPE_SCALE.headlineSmall, color: scheme.onSurface, padding: '16px 16px 8px' },
      },
    },
    MuiDialogContent: {
      styleOverrides: {
        root: { ...TYPE_SCALE.bodyMedium, color: scheme.onSurfaceVariant, padding: '8px 16px' },
      },
    },
    MuiDialogContentText: {
      styleOverrides: { root: { ...TYPE_SCALE.bodyMedium, color: scheme.onSurfaceVariant } },
    },
    MuiDialogActions: {
      styleOverrides: { root: { padding: 16, gap: 8 } },
    },

    MuiDrawer: {
      styleOverrides: {
        paper: {
          backgroundColor: scheme.surfaceContainerLow,
          backgroundImage: 'none',
          border: 'none',
          // M3 rounds the edge that faces into the app and leaves the edge
          // against the screen square.
          '&.MuiDrawer-paperAnchorLeft': { borderEndEndRadius: SHAPE.extraLarge, borderStartEndRadius: SHAPE.extraLarge },
          '&.MuiDrawer-paperAnchorRight': { borderEndStartRadius: SHAPE.extraLarge, borderStartStartRadius: SHAPE.extraLarge },
          '&.MuiDrawer-paperAnchorBottom': { borderStartStartRadius: SHAPE.extraLarge, borderStartEndRadius: SHAPE.extraLarge },
          '&.MuiDrawer-paperAnchorTop': { borderEndStartRadius: SHAPE.extraLarge, borderEndEndRadius: SHAPE.extraLarge },
        },
      },
    },

    MuiBackdrop: {
      styleOverrides: {
        root: { backgroundColor: withAlpha(scheme.scrim, 0.32) },
      },
    },

    MuiTooltip: {
      styleOverrides: {
        tooltip: {
          ...TYPE_SCALE.bodySmall,
          backgroundColor: scheme.inverseSurface,
          color: scheme.inverseOnSurface,
          borderRadius: SHAPE.extraSmall,
          paddingInline: 8,
          paddingBlock: 4,
        },
        arrow: { color: scheme.inverseSurface },
      },
    },

    MuiSlider: {
      styleOverrides: {
        root: { height: 4, color: scheme.primary, padding: '16px 0' },
        rail: { backgroundColor: scheme.surfaceContainerHighest, opacity: 1, height: 4 },
        track: { backgroundColor: scheme.primary, border: 'none', height: 4 },
        thumb: {
          width: 20,
          height: 20,
          backgroundColor: scheme.primary,
          border: `2px solid ${scheme.surface}`,
          '&:hover, &.Mui-focusVisible': {
            boxShadow: `0 0 0 8px ${withAlpha(scheme.primary, STATE.hover)}`,
          },
          '&.Mui-active': {
            boxShadow: `0 0 0 12px ${withAlpha(scheme.primary, STATE.pressed)}`,
          },
        },
        valueLabel: {
          ...TYPE_SCALE.labelMedium,
          backgroundColor: scheme.inverseSurface,
          color: scheme.inverseOnSurface,
          borderRadius: SHAPE.extraSmall,
        },
        mark: { backgroundColor: scheme.onSurfaceVariant },
      },
    },

    MuiSwitch: {
      styleOverrides: {
        root: { width: 52, height: 32, padding: 0, overflow: 'visible' },
        switchBase: {
          padding: 8,
          '&.Mui-checked': {
            transform: 'translateX(20px)',
            color: scheme.onPrimary,
            '& + .MuiSwitch-track': { backgroundColor: scheme.primary, opacity: 1, border: 'none' },
          },
        },
        thumb: {
          width: 16,
          height: 16,
          boxShadow: 'none',
          backgroundColor: scheme.outline,
          '.Mui-checked &': { width: 24, height: 24, margin: -4, backgroundColor: scheme.onPrimary },
        },
        track: {
          borderRadius: SHAPE.full,
          backgroundColor: scheme.surfaceContainerHighest,
          border: `2px solid ${scheme.outline}`,
          opacity: 1,
        },
      },
    },

    /** M3's segmented button. This is the shape a mode or difficulty picker
     *  wants, so it is worth getting right once. */
    MuiToggleButtonGroup: {
      styleOverrides: {
        root: { borderRadius: SHAPE.full },
        grouped: {
          border: `1px solid ${scheme.outline}`,
          '&:not(:first-of-type)': { borderInlineStart: `1px solid ${scheme.outline}`, marginInlineStart: -1 },
          '&:first-of-type': { borderStartStartRadius: SHAPE.full, borderEndStartRadius: SHAPE.full },
          '&:last-of-type': { borderStartEndRadius: SHAPE.full, borderEndEndRadius: SHAPE.full },
        },
      },
    },
    MuiToggleButton: {
      styleOverrides: {
        root: {
          ...TYPE_SCALE.labelLarge,
          textTransform: 'none',
          minHeight: 40,
          paddingInline: 12,
          color: scheme.onSurface,
          '&:hover': { backgroundColor: withAlpha(scheme.onSurface, STATE.hover) },
          '&.Mui-selected': {
            backgroundColor: scheme.secondaryContainer,
            color: scheme.onSecondaryContainer,
            '&:hover': {
              backgroundColor: layered(
                scheme.secondaryContainer,
                scheme.onSecondaryContainer,
                STATE.hover,
              ),
            },
          },
          '&.Mui-disabled': { color: disabledContent },
        },
      },
    },

    MuiListItemButton: {
      styleOverrides: {
        root: {
          borderRadius: SHAPE.full,
          minHeight: 56,
          '&:hover': { backgroundColor: withAlpha(scheme.onSurface, STATE.hover) },
          '&.Mui-selected': {
            backgroundColor: scheme.secondaryContainer,
            color: scheme.onSecondaryContainer,
            '&:hover': {
              backgroundColor: layered(
                scheme.secondaryContainer,
                scheme.onSecondaryContainer,
                STATE.hover,
              ),
            },
          },
        },
      },
    },
    MuiListItemText: {
      styleOverrides: {
        primary: TYPE_SCALE.bodyLarge,
        secondary: { ...TYPE_SCALE.bodyMedium, color: scheme.onSurfaceVariant },
      },
    },
    MuiListItemIcon: {
      styleOverrides: { root: { color: scheme.onSurfaceVariant, minWidth: 40 } },
    },

    MuiMenu: {
      styleOverrides: {
        paper: {
          borderRadius: SHAPE.extraSmall,
          backgroundColor: scheme.surfaceContainer,
          backgroundImage: 'none',
          boxShadow: `0 1px 2px 0 ${withAlpha(scheme.shadow, 0.3)}, 0 2px 6px 2px ${withAlpha(scheme.shadow, 0.15)}`,
        },
      },
    },
    MuiMenuItem: {
      styleOverrides: {
        root: {
          ...TYPE_SCALE.labelLarge,
          minHeight: 48,
          '&:hover': { backgroundColor: withAlpha(scheme.onSurface, STATE.hover) },
          '&.Mui-selected': { backgroundColor: withAlpha(scheme.onSurface, STATE.focus) },
        },
      },
    },

    MuiDivider: {
      styleOverrides: { root: { borderColor: scheme.outlineVariant } },
    },

    MuiLinearProgress: {
      styleOverrides: {
        root: { height: 4, borderRadius: SHAPE.full, backgroundColor: scheme.surfaceContainerHighest },
        bar: { borderRadius: SHAPE.full, backgroundColor: scheme.primary },
      },
    },
    MuiCircularProgress: {
      styleOverrides: { root: { color: scheme.primary } },
    },

    MuiAppBar: {
      defaultProps: { elevation: 0, color: 'transparent' },
      styleOverrides: {
        root: { backgroundColor: scheme.surface, backgroundImage: 'none', color: scheme.onSurface },
      },
    },

    MuiTypography: {
      defaultProps: {
        // Every M3 style needs an element. Without this MUI falls back to <span>
        // for unknown variants, which costs the document its heading outline.
        variantMapping: {
          displayLarge: 'h1',
          displayMedium: 'h1',
          displaySmall: 'h2',
          headlineLarge: 'h2',
          headlineMedium: 'h3',
          headlineSmall: 'h3',
          titleLarge: 'h4',
          titleMedium: 'h5',
          titleSmall: 'h6',
          bodyLarge: 'p',
          bodyMedium: 'p',
          bodySmall: 'p',
          labelLarge: 'span',
          labelMedium: 'span',
          labelSmall: 'span',
        },
      },
    },

    MuiOutlinedInput: {
      styleOverrides: {
        root: {
          borderRadius: SHAPE.extraSmall,
          fontFamily: FONT_PLAIN,
          '& .MuiOutlinedInput-notchedOutline': { borderColor: scheme.outline },
          '&:hover .MuiOutlinedInput-notchedOutline': { borderColor: scheme.onSurface },
          '&.Mui-focused .MuiOutlinedInput-notchedOutline': {
            borderColor: scheme.primary,
            borderWidth: 2,
          },
        },
      },
    },
  };
}

function filledButton(
  scheme: M3ColorScheme,
  disabledContainer: string,
  disabledContent: string,
): Record<string, unknown> {
  return {
    backgroundColor: scheme.primary,
    color: scheme.onPrimary,
    '&:hover': { backgroundColor: layered(scheme.primary, scheme.onPrimary, STATE.hover) },
    '&.Mui-focusVisible': {
      backgroundColor: layered(scheme.primary, scheme.onPrimary, STATE.focus),
    },
    '&:active': { backgroundColor: layered(scheme.primary, scheme.onPrimary, STATE.pressed) },
    '&.Mui-disabled': { backgroundColor: disabledContainer, color: disabledContent },
  };
}
