/**
 * The camera: zoom and pan, expressed so that ONE transform chain exists.
 *
 * ## Why this file is pure, and why that matters more here than anywhere else
 *
 * Everything the player draws is converted to lon/lat at capture time, against
 * whatever projection is on screen. If zoom were applied as a *visual* effect —
 * a CSS transform on the map, say — while `unproject` kept inverting the
 * unzoomed projection, then every stroke drawn at any zoom other than 1 would be
 * recorded in the wrong place. Nothing would look broken: the ink would follow
 * the finger, the round would grade, a number would appear. It would simply be
 * the wrong number, forever, and silently.
 *
 * So the camera is not a visual effect. It is folded into the d3 projection
 * itself:
 *
 *     screen = zoom * base(lon, lat) + (x, y)
 *
 * which is exactly what `projection.scale(s0 * zoom)` and
 * `projection.translate(zoom * t0 + (x, y))` compute, because d3-geo applies
 * scale and translate as the last, linear step of every projection. `invert`
 * is d3's own inverse of that same object, so the pixel -> geography direction
 * cannot drift from the geography -> pixel one: there is only one of them.
 *
 * ## The gesture problem, and the relative transform
 *
 * Rebuilding the path strings for a round costs 20-35 ms (a coastline is
 * thousands of vertices), which is far too slow to run per wheel tick. So the
 * camera exists at two levels: the one the player is manipulating (`camera`)
 * and the one the paths were last built at (`renderCamera`). The difference
 * between them is a single similarity transform — `relativeTransform` — which
 * is applied to the already-built SVG as a cheap `transform` attribute and to
 * the already-projected ink as two multiplications.
 *
 * The crucial part: `project`/`unproject` compose that relative transform too
 * (`viewProject` / `viewUnproject` below), so the full chain is inverted
 * correctly *during* a gesture as well as after it settles. There is never a
 * moment where the screen shows one camera and the recorder believes another.
 */

import { createProjection } from '@/geo/projection';
import type { CreateProjectionOptions, MapProjection } from '@/geo/projection';
import type { BBox, Position } from '@/geo/types';

/**
 * `screen = zoom * base + (x, y)`, where `base` is the pixel position under the
 * round's own framing. `{ zoom: 1, x: 0, y: 0 }` is that framing exactly.
 */
export interface Camera {
  zoom: number;
  x: number;
  y: number;
}

export const IDENTITY_CAMERA: Camera = { zoom: 1, x: 0, y: 0 };

/**
 * Zoom limits.
 *
 * The floor is what the player actually asked for: "even if only 2 countries
 * are visible, I want the ocean and land visible so I can orient myself". A
 * quarter of the round's own scale shows sixteen times its area, which for a
 * European border round is most of a continent.
 *
 * The ceiling is where the 50 m data stops having anything more to say — past
 * about 12x the framing, a coastline is showing its own generalisation rather
 * than more coast.
 */
export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 12;

/** One press of +/-, and one wheel detent's worth of the same. */
export const ZOOM_STEP = 1.6;

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/**
 * Keep the round's own framing under the middle of the screen.
 *
 * The framed rectangle in screen space is `[x, y, x + zoom*w, y + zoom*h]`; the
 * rule is that it must always contain the viewport's centre point. At zoom 1
 * that allows half a screen of pan in each direction — enough to look at what
 * is beside the round — and it makes "I panned and now the map is gone"
 * unreachable at every zoom level, without ever being a constraint a player
 * bumps into while doing something reasonable.
 */
export function clampCamera(camera: Camera, width: number, height: number): Camera {
  const zoom = clampZoom(camera.zoom);
  if (!(width > 0) || !(height > 0)) return { zoom, x: camera.x, y: camera.y };
  const cx = width / 2;
  const cy = height / 2;
  const x = Math.min(cx, Math.max(cx - zoom * width, camera.x));
  const y = Math.min(cy, Math.max(cy - zoom * height, camera.y));
  return { zoom, x, y };
}

export function cameraEquals(a: Camera, b: Camera): boolean {
  return a.zoom === b.zoom && a.x === b.x && a.y === b.y;
}

/** True within a pixel and a per-mille of zoom — i.e. visually identical. */
export function cameraNearlyEquals(a: Camera, b: Camera): boolean {
  return (
    Math.abs(a.zoom - b.zoom) < 1e-4 * Math.max(1, a.zoom)
    && Math.abs(a.x - b.x) < 0.05
    && Math.abs(a.y - b.y) < 0.05
  );
}

/**
 * Zoom by `factor` about a screen point, leaving the geography under that point
 * exactly where it was.
 *
 * Zooming about the centre instead is disorienting: the thing the player is
 * looking at — which is why they reached for the wheel — slides away from the
 * cursor as the map grows.
 */
export function zoomAbout(
  camera: Camera,
  factor: number,
  px: number,
  py: number,
  width: number,
  height: number,
): Camera {
  const target = clampZoom(camera.zoom * factor);
  // Recomputed from the *clamped* zoom so that hitting a limit still holds the
  // anchor point, rather than drifting by the amount that was clipped off.
  const ratio = target / camera.zoom;
  return clampCamera(
    {
      zoom: target,
      x: px * (1 - ratio) + ratio * camera.x,
      y: py * (1 - ratio) + ratio * camera.y,
    },
    width,
    height,
  );
}

export function panBy(
  camera: Camera,
  dx: number,
  dy: number,
  width: number,
  height: number,
): Camera {
  return clampCamera({ zoom: camera.zoom, x: camera.x + dx, y: camera.y + dy }, width, height);
}

/**
 * A pinch: two fingers move from `(a0, b0)` to `(a1, b1)`, and the geography
 * under them follows. Expressed as one similarity about the gesture's own
 * midpoint, which is what makes a two-finger drag-and-spread feel like one
 * movement rather than a zoom fighting a pan.
 */
export function pinch(
  start: Camera,
  a0: readonly [number, number],
  b0: readonly [number, number],
  a1: readonly [number, number],
  b1: readonly [number, number],
  width: number,
  height: number,
): Camera {
  const d0 = Math.hypot(b0[0] - a0[0], b0[1] - a0[1]);
  const d1 = Math.hypot(b1[0] - a1[0], b1[1] - a1[1]);
  const m0: [number, number] = [(a0[0] + b0[0]) / 2, (a0[1] + b0[1]) / 2];
  const m1: [number, number] = [(a1[0] + b1[0]) / 2, (a1[1] + b1[1]) / 2];
  // Two fingers landing at almost the same spot make d0 tiny and the ratio
  // explosive; below a few pixels the gesture is a pan, not a scale.
  const raw = d0 > 8 && d1 > 8 ? d1 / d0 : 1;
  const zoom = clampZoom(start.zoom * raw);
  const ratio = zoom / start.zoom;
  return clampCamera(
    {
      zoom,
      x: (start.x - m0[0]) * ratio + m1[0],
      y: (start.y - m0[1]) * ratio + m1[1],
    },
    width,
    height,
  );
}

// ---------------------------------------------------------------------------
// the relative transform
// ---------------------------------------------------------------------------

/** `live = k * rendered + (x, y)`. Identity when the two cameras agree. */
export interface RelTransform {
  k: number;
  x: number;
  y: number;
}

export const IDENTITY_REL: RelTransform = { k: 1, x: 0, y: 0 };

/**
 * The transform that carries pixels built at `rendered` onto the screen the
 * `live` camera describes.
 *
 * Derivation: both cameras map the same base pixel `b`, so
 * `live = zl*b + tl` and `rendered = zr*b + tr`; eliminating `b` gives
 * `live = (zl/zr) * (rendered - tr) + tl`.
 */
export function relativeTransform(rendered: Camera, live: Camera): RelTransform {
  const k = live.zoom / rendered.zoom;
  return {
    k,
    x: live.x - k * rendered.x,
    y: live.y - k * rendered.y,
  };
}

export function isIdentityRel(rel: RelTransform): boolean {
  return rel.k === 1 && rel.x === 0 && rel.y === 0;
}

export function applyRel(rel: RelTransform, x: number, y: number): [number, number] {
  return [rel.k * x + rel.x, rel.k * y + rel.y];
}

export function unapplyRel(rel: RelTransform, x: number, y: number): [number, number] {
  return [(x - rel.x) / rel.k, (y - rel.y) / rel.k];
}

/** SVG `transform` for a group whose contents were built at `rendered`. */
export function relTransformAttr(rel: RelTransform): string | undefined {
  if (isIdentityRel(rel)) return undefined;
  return `translate(${rel.x} ${rel.y}) scale(${rel.k})`;
}

// ---------------------------------------------------------------------------
// projection
// ---------------------------------------------------------------------------

/**
 * The round's projection with the camera folded into it.
 *
 * `scale`/`translate` are the last linear step of every d3-geo projection, so
 * multiplying them is a genuine reprojection and not an approximation: paths
 * are clipped, simplified and streamed at the camera's real scale, and
 * `invert` is d3's exact inverse of the whole thing.
 */
export function projectionForCamera(
  opts: CreateProjectionOptions,
  camera: Camera,
  clipMarginPx: number,
): MapProjection {
  const base = createProjection(opts);
  const p = base.projection;
  p.scale(base.scale * camera.zoom);
  p.translate([
    base.translate[0] * camera.zoom + camera.x,
    base.translate[1] * camera.zoom + camera.y,
  ]);
  // Set last: `fitExtent` inside `createProjection` restores whatever clip was
  // in place, and d3's mercator re-derives a world clip on every scale/
  // translate. This only trims the path STREAM — `project`/`invert`, and
  // therefore every score, are untouched by it.
  p.clipExtent([
    [-clipMarginPx, -clipMarginPx],
    [opts.width + clipMarginPx, opts.height + clipMarginPx],
  ]);
  const t = p.translate();
  return { ...base, scale: p.scale(), translate: [t[0], t[1]] };
}

/** The whole planet — the honest answer when the viewport leaves the globe. */
export const WORLD_BBOX: BBox = [-180, -90, 180, 90];

/**
 * The geography actually on screen, which is what culling must be measured
 * against.
 *
 * Culling against `round.view.fitTo` is correct only at zoom 1. The moment the
 * player zooms out, geometry outside the round's framing scrolls into view —
 * and that geometry is the entire point of the feature, because it is the
 * ocean and the neighbouring coastline the player is orienting themselves by.
 *
 * Sampled rather than derived: the four corners of a viewport under a curved
 * projection do not bound the visible region (a bulging edge extends past
 * them), and the same sample grid handles every projection kind without a
 * per-kind special case.
 */
export function visibleBBox(
  projection: MapProjection,
  width: number,
  height: number,
  marginPx: number,
): BBox {
  if (!(width > 0) || !(height > 0)) return WORLD_BBOX;
  const steps = 6;
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;

  for (let i = 0; i <= steps; i++) {
    for (let j = 0; j <= steps; j++) {
      const x = -marginPx + ((width + 2 * marginPx) * i) / steps;
      const y = -marginPx + ((height + 2 * marginPx) * j) / steps;
      const g: Position | null = projection.invert([x, y]);
      // A viewport corner that is not on Earth (past the rim of an azimuthal
      // globe, or off a zoomed-out Mercator) means the view is no longer a
      // box in lon/lat. Rendering everything is slower; rendering a guess is
      // wrong.
      if (g === null) return WORLD_BBOX;
      if (g[0] < minLon) minLon = g[0];
      if (g[0] > maxLon) maxLon = g[0];
      if (g[1] < minLat) minLat = g[1];
      if (g[1] > maxLat) maxLat = g[1];
    }
  }

  if (!Number.isFinite(minLon) || maxLon - minLon >= 355) return WORLD_BBOX;
  // A little slack, because the samples are a grid and the true extreme sits
  // between two of them under a curved projection.
  const padLon = (maxLon - minLon) * 0.03 + 0.05;
  const padLat = (maxLat - minLat) * 0.03 + 0.05;
  return [
    minLon - padLon,
    Math.max(-90, minLat - padLat),
    maxLon + padLon,
    Math.min(90, maxLat + padLat),
  ];
}
