/**
 * Country names, drawn in SCREEN space.
 *
 * Deliberately not inside the group the camera's pending gesture scales. Text
 * that scales with the map is unreadable at 4x and invisible at 0.25x, and a
 * name is not part of the geography — it is a caption on it, so it keeps one
 * size at every zoom, exactly like the markers do.
 *
 * The halo is the same trick the ink and the marker labels use: a wide stroke
 * of the glow tone painted *behind* the glyphs (`paint-order: stroke`), which
 * is what keeps a name legible where it crosses a coastline into the water.
 */

import { memo } from 'react';

import type { LayerRole } from '@/game/types';
import type { MapSurfacePalette } from './theme';

export interface PlacedLabel {
  key: string;
  x: number;
  y: number;
  text: string;
  role: LayerRole;
}

/** Subject countries are named louder than the ones that are merely context. */
const FONT_PX = { subject: 14, context: 11.5 } as const;
/** Rough advance width per character. Only used to keep text on screen. */
const CHAR_PX = 0.58;
const EDGE_PX = 6;

export interface MapLabelsProps {
  labels: readonly PlacedLabel[];
  palette: MapSurfacePalette;
  width: number;
  height: number;
}

export const MapLabels = memo(function MapLabels({
  labels,
  palette,
  width,
  height,
}: MapLabelsProps) {
  return (
    <g data-testid="map-labels" aria-hidden="true">
      {labels.map((label) => {
        const size = label.role === 'context' ? FONT_PX.context : FONT_PX.subject;
        const half = (label.text.length * CHAR_PX * size) / 2;
        // The anchor is the widest point of the country, which for a country
        // clipped by the viewport edge can still be close enough to it that
        // the text runs off. Clamping the TEXT rather than rejecting the
        // anchor keeps the name attached to the right shape.
        const x = Math.min(
          Math.max(label.x, EDGE_PX + half),
          Math.max(EDGE_PX + half, width - EDGE_PX - half),
        );
        const y = Math.min(Math.max(label.y, EDGE_PX + size), Math.max(EDGE_PX, height - EDGE_PX));
        return (
          <text
            key={label.key}
            data-map-label={label.text}
            data-role={label.role}
            x={x}
            y={y}
            textAnchor="middle"
            dominantBaseline="middle"
            fontSize={size}
            fontWeight={label.role === 'context' ? 500 : 700}
            letterSpacing={label.role === 'context' ? 0.3 : 0.6}
            fill={label.role === 'context' ? palette.contextLabel : palette.label}
            stroke={palette.labelHalo}
            strokeWidth={3}
            paintOrder="stroke"
            strokeLinejoin="round"
            style={{ pointerEvents: 'none' }}
          >
            {label.text}
          </text>
        );
      })}
    </g>
  );
});
