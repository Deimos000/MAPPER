/**
 * d3-geo projection wrapper.
 *
 * The game never uses a tile basemap (tiles would render the very borders we
 * are asking the player to guess), so every pixel comes from a projection we
 * configure here. Two things this module guarantees for callers:
 *
 * 1. The round's geometry is auto-fitted into the viewport with padding, so a
 *    Luxembourg round and a Russia round both fill the canvas.
 * 2. `project` never returns Infinity. Web Mercator diverges at the poles, and
 *    a single non-finite coordinate poisons an SVG path or a Canvas stroke for
 *    the whole frame, so latitudes are clamped to the Mercator limit.
 *
 * Scoring never touches this file — grading happens in geographic space
 * (SPEC section 2) precisely so a score does not depend on the projection.
 */

import {
  geoAzimuthalEqualArea,
  geoEqualEarth,
  geoMercator,
  geoNaturalEarth1,
  geoPath,
  type GeoPath,
  type GeoPermissibleObjects,
  type GeoProjection,
} from 'd3-geo';
import type { GeoJSON as GeoJsonAny, MultiPoint as GeoJsonMultiPoint } from 'geojson';
import type { BBox, Position } from './types';
import { bboxOf } from './geometry';

/**
 * Latitude at which Web Mercator's y reaches +/- pi. Beyond this the map is
 * infinitely tall, which is why every web map on earth stops here.
 */
export const MERCATOR_MAX_LAT = 85.05112877980659;

export type ProjectionKind =
  | 'mercator'
  | 'naturalEarth1'
  | 'azimuthalEqualArea'
  | 'equalEarth'
  | 'auto';

/** GeoJSON of any shape, or a raw [minLon, minLat, maxLon, maxLat] box. */
export type FitTarget = GeoJsonAny | BBox;

export interface CreateProjectionOptions {
  width: number;
  height: number;
  fitTo: FitTarget;
  /** Inset in pixels on every side. Leaves room for markers and labels. */
  padding?: number;
  /** Defaults to 'mercator'; 'auto' picks by region size and latitude. */
  kind?: ProjectionKind;
  /** Explicit d3 rotation. Overrides the automatic rotation for azimuthal. */
  rotate?: [number, number] | [number, number, number];
}

export interface MapProjection {
  /** lon/lat -> screen pixels, or null if the point cannot be projected. */
  project(p: Position): [number, number] | null;
  /** screen pixels -> lon/lat, or null outside the projection's domain. */
  invert(xy: [number, number]): Position | null;
  path: GeoPath;
  projection: GeoProjection;
  scale: number;
  translate: [number, number];
  kind: Exclude<ProjectionKind, 'auto'>;
  /** Geographic bbox that was fitted — handy for deriving round tolerances. */
  fittedBBox: BBox;
}

const DEFAULT_PADDING = 24;

function isBBox(value: FitTarget): value is BBox {
  return Array.isArray(value)
    && value.length === 4
    && value.every((n) => typeof n === 'number');
}

/**
 * Turn a bbox into a MultiPoint sampled along its edges.
 *
 * Two deliberate choices. Sampling the *edges* rather than just the corners
 * matters because `fitExtent` streams the geometry through the projection, and
 * under a curved projection (natural earth, azimuthal) a bulging edge extends
 * past its corners — with four points the fit would clip the region.
 *
 * MultiPoint rather than Polygon because d3-geo interprets a spherical polygon
 * by winding order, and a ring wound the "wrong" way is read as the entire
 * globe minus the box: the fit then zooms all the way out. A point set has no
 * interior and therefore no winding to get wrong.
 */
function bboxToSamples(bbox: BBox): GeoJsonMultiPoint {
  const [minLon, minLat, maxLon, maxLat] = bbox;
  const steps = 16;
  const points: number[][] = [];
  const push = (lon: number, lat: number): void => { points.push([lon, lat]); };
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const lon = minLon + (maxLon - minLon) * t;
    const lat = minLat + (maxLat - minLat) * t;
    push(lon, minLat);
    push(lon, maxLat);
    push(minLon, lat);
    push(maxLon, lat);
  }
  return { type: 'MultiPoint', coordinates: points };
}

function toFitObject(fitTo: FitTarget): GeoPermissibleObjects {
  const object = isBBox(fitTo) ? bboxToSamples(fitTo) : fitTo;
  return object as GeoPermissibleObjects;
}

/**
 * Pick a projection for a region.
 *
 * Mercator is the default because it is conformal — shapes look the way players
 * expect from every other map they have seen, and local angles are preserved so
 * a drawn stroke that looks right *is* right. It breaks down in two cases we
 * have to handle: near the poles (infinite stretch) and across a hemisphere
 * (Greenland the size of Africa).
 */
function chooseKind(bbox: BBox): Exclude<ProjectionKind, 'auto'> {
  const [minLon, minLat, maxLon, maxLat] = bbox;
  // How far the region's *nearest* edge sits from the equator. Using the
  // nearest rather than the furthest edge matters: a whole-world box reaches
  // lat 85 but is emphatically not a polar round.
  const straddlesEquator = minLat <= 0 && maxLat >= 0;
  const equatorward = straddlesEquator ? 0 : Math.min(Math.abs(minLat), Math.abs(maxLat));
  if (equatorward > 60) return 'azimuthalEqualArea';
  if (maxLon - minLon > 120 || maxLat - minLat > 90) return 'naturalEarth1';
  return 'mercator';
}

function makeRaw(kind: Exclude<ProjectionKind, 'auto'>): GeoProjection {
  switch (kind) {
    case 'naturalEarth1': return geoNaturalEarth1();
    case 'azimuthalEqualArea': return geoAzimuthalEqualArea();
    case 'equalEarth': return geoEqualEarth();
    case 'mercator': return geoMercator();
  }
}

/**
 * Build a fitted projection plus the helpers the renderer and the pointer
 * handlers need. Pure: no DOM access, safe to call in tests and in workers.
 */
export function createProjection(opts: CreateProjectionOptions): MapProjection {
  const padding = opts.padding ?? DEFAULT_PADDING;
  const fittedBBox = bboxOf(isBBox(opts.fitTo) ? bboxToSamples(opts.fitTo) : opts.fitTo);
  const kind = opts.kind === undefined || opts.kind === 'auto'
    ? (opts.kind === 'auto' ? chooseKind(fittedBBox) : 'mercator')
    : opts.kind;

  const projection = makeRaw(kind);

  // An azimuthal projection is only useful if its tangent point is the region;
  // otherwise the round appears at the rim where distortion is worst.
  if (opts.rotate !== undefined) {
    projection.rotate(opts.rotate);
  } else if (kind === 'azimuthalEqualArea') {
    const centreLon = (fittedBBox[0] + fittedBBox[2]) / 2;
    const centreLat = (fittedBBox[1] + fittedBBox[3]) / 2;
    projection.rotate([-centreLon, -centreLat]);
  }

  // Keep at least 1px of drawable area even for silly viewport sizes.
  const x1 = Math.max(padding + 1, opts.width - padding);
  const y1 = Math.max(padding + 1, opts.height - padding);
  projection.fitExtent([[padding, padding], [x1, y1]], toFitObject(opts.fitTo));

  const scale = projection.scale();
  const translateRaw = projection.translate();
  const translate: [number, number] = [translateRaw[0], translateRaw[1]];
  const path = geoPath(projection);
  const clampLat = kind === 'mercator';

  const project = (p: Position): [number, number] | null => {
    const lat = clampLat
      ? Math.max(-MERCATOR_MAX_LAT, Math.min(MERCATOR_MAX_LAT, p[1]))
      : p[1];
    const xy = projection([p[0], lat]);
    if (xy === null) return null;
    const x = xy[0];
    const y = xy[1];
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return [x, y];
  };

  const invert = (xy: [number, number]): Position | null => {
    const inverter = projection.invert;
    if (inverter === undefined) return null;
    const p = inverter.call(projection, xy);
    if (p === null || p === undefined) return null;
    const lon = p[0];
    const lat = p[1];
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
    return [lon, lat];
  };

  return { project, invert, path, projection, scale, translate, kind, fittedBBox };
}
