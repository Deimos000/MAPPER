/**
 * Core geographic type contract for Cartographer (SPEC section 5).
 *
 * Every other module imports these rather than redefining them, so that a
 * `Position` means the same thing in the renderer, the round generator and the
 * grader. All coordinates are WGS84 lon/lat degrees — never pixels — because
 * scoring must be independent of zoom, projection and screen size.
 */

export type Lon = number;
export type Lat = number;

/** [longitude, latitude] in degrees. Ordering matches GeoJSON, not lat/lng. */
export type Position = [Lon, Lat];

/** Open polyline in geographic space (a border arc, a river centerline). */
export type Line = Position[];

/**
 * Closed loop in geographic space (a country boundary).
 *
 * Convention: the closing vertex is NOT repeated (first !== last). GeoJSON
 * repeats it; `ringFromGeoJson` strips it on the way in. Keeping rings
 * unrepeated means "rotate the ring" is a plain array rotation, which is what
 * the rotation-invariance of the grader relies on.
 */
export type Ring = Position[];

/** [minLon, minLat, maxLon, maxLat] — GeoJSON bbox ordering. */
export type BBox = [number, number, number, number];

/** A single hand-drawn attempt, already converted from pixels to lon/lat. */
export interface DrawnStroke {
  points: Position[];
  closed: boolean;
}

/** Result of comparing a `DrawnStroke` against the true geometry. */
export interface Grade {
  /** 0..100, integer. */
  score: number;
  meanErrorKm: number;
  maxErrorKm: number;
  /** 0..1 — how much of the truth was traced at all. */
  coverage: number;
  /** 'Perfect' | 'Excellent' | ... derived from score. */
  label: string;
}

/**
 * Tuning for a single grading call.
 *
 * `toleranceKm` is normally omitted and derived from the truth's size: a border
 * spanning Russia must tolerate more absolute error than one spanning
 * Luxembourg, or the game is unplayable at one scale and trivial at the other.
 * `closed` says whether `truth` is a ring; it defaults to the stroke's own
 * `closed` flag.
 */
export interface GradeContext {
  toleranceKm?: number;
  closed?: boolean;
}

/** A point together with a distance to it, used by nearest-point queries. */
export interface NearestPoint {
  point: Position;
  distanceKm: number;
  /** Index of the segment (i -> i+1) the nearest point lies on. */
  segmentIndex: number;
  /** Position along that segment, 0..1. */
  t: number;
}

/** Anything with a `.length >= 2` list of positions we can measure. */
export type PositionList = readonly Position[];
