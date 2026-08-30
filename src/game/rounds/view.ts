/**
 * Camera framing.
 *
 * Framing is a *fairness* decision, not a cosmetic one, so it belongs to the
 * generator: a border framed tightly around its own bounding box tells the
 * player where the answer runs before they have drawn anything. Every mode here
 * therefore starts from the truth's bbox, expands it by a generous margin, and
 * only then grows toward the surrounding context — up to a hard cap, so that a
 * round about the Finland/Russia border is not framed to the whole of Russia.
 *
 * Longitude arithmetic is the fiddly part. `CountryMeta.bbox` uses d3.geoBounds
 * semantics, where `minLon` may be GREATER than `maxLon` for a country crossing
 * the antimeridian (Russia, the USA, Fiji, New Zealand). Treating that as a
 * plain interval gives those countries a bbox spanning the entire globe, and the
 * round frames to the whole world. Everything below works in an "unwrapped"
 * longitude frame anchored on the round's own centre, which makes the wrap a
 * non-event.
 */

import type { BBox, Position } from '@/geo/types';
import type { ProjectionKind } from '@/geo/projection';

/** Smallest frame we will ever emit, so a 20 km border is not a microscope slide. */
const MIN_SPAN_DEG = 0.35;

/**
 * Shift `value` by whole turns until it is within 180 degrees of `reference`.
 * This is what puts a country that straddles the antimeridian into the same
 * longitude frame as the round it belongs to.
 */
export function alignLon(value: number, reference: number): number {
  let v = value;
  while (v - reference > 180) v -= 360;
  while (reference - v > 180) v += 360;
  return v;
}

/**
 * `CountryMeta.bbox` -> a monotone [lo, hi] longitude interval.
 * A d3 bbox with `minLon > maxLon` wraps the antimeridian; unwrapping it as
 * `maxLon + 360` keeps the interval short instead of turning it into the globe.
 */
function lonInterval(bbox: BBox): [number, number] {
  const lo = bbox[0];
  const hi = bbox[2] < bbox[0] ? bbox[2] + 360 : bbox[2];
  return [lo, hi];
}

/** Centre longitude of a (possibly wrapping) bbox. */
export function centreLon(bbox: BBox): number {
  const [lo, hi] = lonInterval(bbox);
  return (lo + hi) / 2;
}

/**
 * Scale a bbox about its own centre so its span becomes `multiple` times as
 * wide and tall. `1` is a no-op, `2` puts the original in the middle quarter of
 * the area. Stated as a multiple rather than a per-side margin because "how much
 * of the frame does the answer occupy" is the thing that has to be reasoned
 * about, and a per-side fraction of 0.5 quietly means 2x.
 */
export function scaleBBox(bbox: BBox, multiple: number): BBox {
  const [lo, hi] = lonInterval(bbox);
  const lonSpan = Math.max(hi - lo, MIN_SPAN_DEG);
  const latSpan = Math.max(bbox[3] - bbox[1], MIN_SPAN_DEG);
  const dLon = (lonSpan * (multiple - 1)) / 2;
  const dLat = (latSpan * (multiple - 1)) / 2;
  return [
    lo - dLon,
    Math.max(-90, bbox[1] - dLat),
    hi + dLon,
    Math.min(90, bbox[3] + dLat),
  ];
}

/**
 * Union of `bbox` with `other`, with `other` first brought into `bbox`'s
 * longitude frame and clipped to `cap`.
 *
 * The clip is what stops a modest border round from being framed to a continent:
 * context is welcome, but only as much of it as fits inside the cap.
 */
function growTowards(bbox: BBox, other: BBox, cap: BBox): BBox {
  const reference = centreLon(bbox);
  const [rawLo, rawHi] = lonInterval(other);
  const lo = alignLon(rawLo, reference);
  const hi = lo + (rawHi - rawLo);

  const clippedLo = Math.max(lo, cap[0]);
  const clippedHi = Math.min(hi, cap[2]);
  const clippedMinLat = Math.max(other[1], cap[1]);
  const clippedMaxLat = Math.min(other[3], cap[3]);
  if (clippedLo > clippedHi || clippedMinLat > clippedMaxLat) return bbox;

  return [
    Math.min(bbox[0], clippedLo),
    Math.min(bbox[1], clippedMinLat),
    Math.max(bbox[2], clippedHi),
    Math.max(bbox[3], clippedMaxLat),
  ];
}

export interface FrameOptions {
  /** Smallest frame allowed, as a multiple of the truth's own span. */
  margin: number;
  /** Largest frame allowed, as a multiple of the truth's own span. */
  cap: number;
}

/**
 * Frame a round: the truth scaled up by `margin`, then grown toward `context`
 * but never past `cap`.
 */
export function frameRound(
  core: BBox,
  context: readonly BBox[],
  options: FrameOptions,
): BBox {
  const cap = scaleBBox(core, options.cap);
  let frame = scaleBBox(core, options.margin);
  for (const box of context) frame = growTowards(frame, box, cap);
  return frame;
}

/** Is `p` inside `bbox`, allowing for a bbox expressed outside [-180, 180]? */
export function bboxContains(bbox: BBox, p: Position, epsilon = 1e-9): boolean {
  const lon = alignLon(p[0], centreLon(bbox));
  return (
    lon >= bbox[0] - epsilon &&
    lon <= bbox[2] + epsilon &&
    p[1] >= bbox[1] - epsilon &&
    p[1] <= bbox[3] + epsilon
  );
}

/**
 * Pick a projection for a frame.
 *
 * Mirrors the geo layer's own `auto` rule rather than delegating to it, because
 * a Round is meant to be a complete, self-describing description of what to
 * draw: two renderers reading the same Round must choose the same projection.
 *
 * Mercator is the default — it is conformal, so a stroke that looks right *is*
 * right, which is what a drawing game needs. It fails in two places: near the
 * poles, where it stretches to infinity, and across a hemisphere, where it makes
 * Greenland the size of Africa.
 */
export function projectionKindFor(bbox: BBox): ProjectionKind {
  const [minLon, minLat, maxLon, maxLat] = bbox;
  const straddlesEquator = minLat <= 0 && maxLat >= 0;
  // Distance of the region's NEAREST edge from the equator. Using the nearest
  // rather than the furthest matters: a frame reaching lat 80 because it also
  // covers the tropics is not a polar round.
  const equatorward = straddlesEquator ? 0 : Math.min(Math.abs(minLat), Math.abs(maxLat));
  const poleward = Math.max(Math.abs(minLat), Math.abs(maxLat));
  const lonSpan = maxLon - minLon;
  const latSpan = maxLat - minLat;

  if (equatorward > 55) return 'azimuthalEqualArea';
  // Mercator's vertical stretch is 1/cos(lat): x3.8 at 75 degrees, x11 at 85.
  // Past roughly 72 the round is unusable even if its other edge is temperate,
  // and past a hemisphere of width it turns Greenland into Africa.
  if (lonSpan > 100 || latSpan > 55 || poleward > 72) return 'naturalEarth1';
  return 'mercator';
}

/** Screen inset in pixels. Room for markers and labels at the frame's edge. */
export const VIEW_PADDING_PX = 48;
