/**
 * The visible half of the camera.
 *
 * Wheel and pinch are the fast paths, but neither is discoverable and neither
 * exists on a keyboard-only machine — so the buttons are not a fallback, they
 * are the affordance that says the map zooms at all.
 *
 * Deliberately plain DOM buttons rather than MUI: this is the map lane, which
 * has no MUI dependency anywhere else, and a three-button cluster is not worth
 * making the drawing surface reconcile a component library's theme context.
 * Colours still come from the map palette, so light and dark are handled.
 */

import { memo } from 'react';
import type { CSSProperties } from 'react';

import { MAX_ZOOM, MIN_ZOOM } from './camera';
import type { MapSurfacePalette } from './theme';

export interface ZoomControlsProps {
  zoom: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onReset: () => void;
  /** True while a stroke is in progress: the camera is locked, so are these. */
  disabled: boolean;
  palette: MapSurfacePalette;
}

const EPSILON = 1e-3;

export const ZoomControls = memo(function ZoomControls({
  zoom,
  onZoomIn,
  onZoomOut,
  onReset,
  disabled,
  palette,
}: ZoomControlsProps) {
  const wrap: CSSProperties = {
    position: 'absolute',
    left: 12,
    top: '50%',
    transform: 'translateY(-50%)',
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    // The overlay above the map is `pointer-events: none` with its children
    // opting back in; this cluster lives inside the map, so it opts in itself.
    pointerEvents: 'auto',
    zIndex: 2,
  };

  const button: CSSProperties = {
    width: 38,
    height: 38,
    display: 'grid',
    placeItems: 'center',
    borderRadius: 12,
    border: `1px solid ${palette.graticule}`,
    background: palette.labelHalo,
    color: palette.label,
    font: '600 17px/1 system-ui, sans-serif',
    cursor: 'pointer',
    boxShadow: '0 1px 4px rgba(0,0,0,0.18)',
    padding: 0,
  };

  const state = (off: boolean): CSSProperties => ({
    ...button,
    opacity: off ? 0.4 : 1,
    cursor: off ? 'default' : 'pointer',
  });

  const atMax = disabled || zoom >= MAX_ZOOM - EPSILON;
  const atMin = disabled || zoom <= MIN_ZOOM + EPSILON;
  const framed = Math.abs(zoom - 1) < EPSILON;

  return (
    <div style={wrap} data-testid="zoom-controls">
      <button
        type="button"
        aria-label="Zoom in"
        aria-keyshortcuts="+"
        title="Zoom in (+)"
        disabled={atMax}
        onClick={onZoomIn}
        style={state(atMax)}
      >
        +
      </button>
      <button
        type="button"
        aria-label="Zoom out"
        aria-keyshortcuts="-"
        title="Zoom out (-)"
        disabled={atMin}
        onClick={onZoomOut}
        style={state(atMin)}
      >
        &minus;
      </button>
      <button
        type="button"
        aria-label="Reset the view to this round's framing"
        aria-keyshortcuts="0"
        title="Reset view (0)"
        disabled={disabled || framed}
        onClick={onReset}
        style={{ ...state(disabled || framed), fontSize: 13 }}
        data-zoom={zoom.toFixed(2)}
      >
        {framed ? '1x' : `${zoom < 1 ? zoom.toFixed(2).replace(/0+$/, '') : zoom.toFixed(1)}x`}
      </button>
    </div>
  );
});
