/**
 * Markers: the part of the round that is a *clue* rather than scenery.
 *
 * In MODE_COUNTRY the capital marker is the entire question — "the country
 * whose capital is Bratislava" is unanswerable if the label is clipped by the
 * viewport edge or lost against a coastline. So labels get a halo, they get
 * flipped to the other side of their dot rather than running off screen, and
 * the shapes are distinguishable without reading the text at all: a capital is
 * a circled dot (the conventional cartographic symbol), a river source is an
 * open ring, a river mouth is a solid diamond, and a border anchor is a
 * crosshair saying "start here".
 */

import { memo } from 'react';

import type { MarkerKind } from '@/game/types';
import type { MapSurfacePalette } from './theme';

export interface PlacedMarker {
  id: string;
  kind: MarkerKind;
  x: number;
  y: number;
  label: string | undefined;
}

export interface LabelPlacement {
  x: number;
  y: number;
  anchor: 'start' | 'middle' | 'end';
}

const LABEL_FONT_PX = 12;
/** Rough advance width of the label face. Only ever used to avoid the edge. */
const CHAR_PX = 6.4;
const DOT_GAP_PX = 13;
const EDGE_PX = 6;

/**
 * Put a marker's label beside its dot, inside the viewport.
 *
 * Pure and exported so the edge cases have a test rather than a screenshot:
 * flip to the left when the right edge is close, and fall back to sitting above
 * the dot when neither side fits.
 */
export function placeLabel(
  x: number,
  y: number,
  label: string,
  width: number,
  height: number,
): LabelPlacement {
  const estimated = label.length * CHAR_PX;
  const y0 = Math.min(Math.max(y, EDGE_PX + LABEL_FONT_PX), Math.max(EDGE_PX, height - EDGE_PX));

  if (x + DOT_GAP_PX + estimated <= width - EDGE_PX) {
    return { x: x + DOT_GAP_PX, y: y0, anchor: 'start' };
  }
  if (x - DOT_GAP_PX - estimated >= EDGE_PX) {
    return { x: x - DOT_GAP_PX, y: y0, anchor: 'end' };
  }
  // Neither side fits: sit above the dot, clamped so the text stays on screen.
  const half = estimated / 2;
  const cx = Math.min(Math.max(x, EDGE_PX + half), Math.max(EDGE_PX + half, width - EDGE_PX - half));
  const above = y - DOT_GAP_PX;
  return {
    x: cx,
    y: above < EDGE_PX + LABEL_FONT_PX ? y + DOT_GAP_PX + LABEL_FONT_PX : above,
    anchor: 'middle',
  };
}

function colourFor(kind: MarkerKind, palette: MapSurfacePalette): string {
  switch (kind) {
    case 'capital':
      return palette.markerCapital;
    case 'source':
      return palette.markerSource;
    case 'mouth':
      return palette.markerMouth;
    case 'anchor':
      return palette.markerAnchor;
  }
}

function Glyph({ kind, colour, halo }: { kind: MarkerKind; colour: string; halo: string }) {
  switch (kind) {
    case 'capital':
      return (
        <>
          <circle r={7} fill="none" stroke={halo} strokeWidth={4} />
          <circle r={7} fill="none" stroke={colour} strokeWidth={2} />
          <circle r={3} fill={colour} stroke={halo} strokeWidth={1} />
        </>
      );
    case 'source':
      return (
        <>
          <circle r={6} fill="none" stroke={halo} strokeWidth={4.5} />
          <circle r={6} fill="none" stroke={colour} strokeWidth={2.5} />
        </>
      );
    case 'mouth':
      return (
        <>
          <path d="M0 -7 L7 0 L0 7 L-7 0 Z" fill={halo} stroke={halo} strokeWidth={3} />
          <path d="M0 -7 L7 0 L0 7 L-7 0 Z" fill={colour} />
        </>
      );
    case 'anchor':
      return (
        <>
          <path
            d="M-9 0 H9 M0 -9 V9"
            stroke={halo}
            strokeWidth={4.5}
            strokeLinecap="round"
            fill="none"
          />
          <path
            d="M-9 0 H9 M0 -9 V9"
            stroke={colour}
            strokeWidth={2}
            strokeLinecap="round"
            fill="none"
          />
          <circle r={3.5} fill={colour} stroke={halo} strokeWidth={1.25} />
        </>
      );
  }
}

export interface MapMarkersProps {
  markers: readonly PlacedMarker[];
  palette: MapSurfacePalette;
  width: number;
  height: number;
}

export const MapMarkers = memo(function MapMarkers({
  markers,
  palette,
  width,
  height,
}: MapMarkersProps) {
  return (
    <g data-testid="map-markers">
      {markers.map((marker) => {
        const colour = colourFor(marker.kind, palette);
        const label = marker.label;
        const placement =
          label === undefined || label.length === 0
            ? null
            : placeLabel(marker.x, marker.y, label, width, height);
        return (
          <g key={marker.id} data-marker={marker.kind} data-marker-id={marker.id}>
            <g transform={`translate(${marker.x} ${marker.y})`}>
              <Glyph kind={marker.kind} colour={colour} halo={palette.labelHalo} />
            </g>
            {placement !== null && label !== undefined && (
              <text
                x={placement.x}
                y={placement.y}
                textAnchor={placement.anchor}
                dominantBaseline="middle"
                fontSize={LABEL_FONT_PX}
                fontWeight={600}
                fill={palette.label}
                stroke={palette.labelHalo}
                strokeWidth={3}
                // Halo behind the glyphs, not over them: without this the
                // stroke is painted on top and the text reads as outlined.
                paintOrder="stroke"
                strokeLinejoin="round"
              >
                {label}
              </text>
            )}
          </g>
        );
      })}
    </g>
  );
});
