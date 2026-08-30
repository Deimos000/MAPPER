/**
 * The static half of the map: everything that only changes when the round, the
 * dataset or the viewport does.
 *
 * Memoised, and given already-built path strings and already-chosen palette
 * keys, so a pointer moving across the canvas above cannot cause any of it to
 * reconcile. That is not an optimisation detail — a 50 m coastline is thousands
 * of vertices, and re-rendering this tree between pointer samples is exactly
 * what makes a drawing app feel broken.
 *
 * No decision is made here. `resolveLayers` has already asked `layerPaint()`
 * whether a layer is filled, stroked or both (SPEC D1) and picked a single fill
 * token for the whole round (SPEC D2); this maps tokens to colours and nothing
 * else.
 */

import { memo } from 'react';

import type { LayerRole } from '@/game/types';
import type { ResolvedLayer } from './paths';
import type { MapSurfacePalette } from './theme';

export interface MapLayersProps {
  layers: readonly ResolvedLayer[];
  palette: MapSurfacePalette;
  graticule: string | null;
}

/** Stroke width in CSS pixels, by how much the round is *about* this layer. */
function strokeWidthFor(role: LayerRole): number {
  return role === 'context' ? 1 : 1.5;
}

export const MapLayers = memo(function MapLayers({
  layers,
  palette,
  graticule,
}: MapLayersProps) {
  return (
    <g data-testid="map-layers">
      {graticule !== null && graticule.length > 0 && (
        <path
          data-layer="graticule"
          d={graticule}
          fill="none"
          stroke={palette.graticule}
          strokeWidth={0.5}
          vectorEffect="non-scaling-stroke"
        />
      )}
      {layers.map((layer) => (
        <path
          key={layer.key}
          data-layer={layer.kind}
          data-role={layer.role}
          data-paint={layer.paint}
          data-fill-token={layer.fill ?? undefined}
          d={layer.d}
          fill={layer.fill === null ? 'none' : palette[layer.fill]}
          fillRule="evenodd"
          stroke={layer.stroke === null ? 'none' : palette[layer.stroke]}
          strokeWidth={layer.stroke === null ? undefined : strokeWidthFor(layer.role)}
          strokeLinejoin="round"
          strokeLinecap="round"
          // This group is scaled by the camera's pending gesture (see
          // `camera.ts`). Without this a 4x zoom would draw 4x-thick
          // coastlines, which reads as a different map rather than a closer
          // one — and then snap back to hairlines when the gesture settles.
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </g>
  );
});
