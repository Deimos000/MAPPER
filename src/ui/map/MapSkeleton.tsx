/**
 * What the stage shows while a round is being dealt.
 *
 * A calm placeholder rather than a spinner. Round generation takes single-digit
 * milliseconds once the data is in memory; the only real wait is the first
 * dataset load, and a spinner that flashes for 8 ms then vanishes reads as a
 * glitch. So: the shape of a map, breathing slowly, in the same water colour the
 * real stage uses — nothing moves position, nothing jumps when the round lands.
 *
 * The pulse is SMIL rather than CSS keyframes so this component needs no
 * stylesheet of its own, and it is simply omitted under `prefers-reduced-motion`
 * (a static placeholder is a perfectly good placeholder).
 */

import { memo } from 'react';

import type { MapSurfacePalette } from './theme';

export interface MapSkeletonProps {
  width: number;
  height: number;
  palette: MapSurfacePalette;
  animated: boolean;
}

/** An abstract landmass, in normalised 0..1 coordinates. */
const BLOB =
  'M0.18 0.62 C0.16 0.48 0.26 0.36 0.38 0.33 C0.47 0.31 0.5 0.22 0.6 0.22' +
  ' C0.72 0.22 0.8 0.31 0.82 0.42 C0.84 0.53 0.78 0.6 0.72 0.66' +
  ' C0.64 0.74 0.56 0.8 0.44 0.79 C0.3 0.78 0.2 0.74 0.18 0.62 Z';

export const MapSkeleton = memo(function MapSkeleton({
  width,
  height,
  palette,
  animated,
}: MapSkeletonProps) {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  return (
    <svg
      width={w}
      height={h}
      viewBox={`0 0 ${w} ${h}`}
      style={{ position: 'absolute', inset: 0, display: 'block' }}
      role="img"
      aria-label="Preparing the next round"
      aria-busy="true"
      data-testid="map-skeleton"
    >
      <rect width={w} height={h} fill={palette.water} />
      <g opacity={0.55} transform={`scale(${w} ${h})`}>
        <path d={BLOB} fill={palette.skeleton} />
      </g>
      <g opacity={0.4}>
        <path
          d={`M${w * 0.22} ${h * 0.7} Q${w * 0.4} ${h * 0.5} ${w * 0.55} ${h * 0.56} T${w * 0.8} ${h * 0.36}`}
          fill="none"
          stroke={palette.skeleton}
          strokeWidth={3}
          strokeLinecap="round"
          strokeDasharray="10 12"
        />
      </g>
      {animated && (
        <rect width={w} height={h} fill={palette.water} opacity={0}>
          <animate
            attributeName="opacity"
            values="0.35;0;0.35"
            dur="2.6s"
            repeatCount="indefinite"
          />
        </rect>
      )}
    </svg>
  );
});
