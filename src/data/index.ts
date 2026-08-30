/**
 * Typed loaders for the geodata vendored into /public/data by scripts/fetch-data.mjs.
 *
 * SPEC section 2 forbids fetching geography from a third party at runtime, so every
 * request here hits our own origin. Each file is parsed at most once per session: the
 * in-flight *promise* is cached (not just the result), so two components mounting in the
 * same tick share one network request rather than racing.
 *
 * Nothing in this module is React-aware — it is plain async functions so the round
 * generator, the renderer and vitest can all use it.
 */

import type {
  Feature,
  FeatureCollection,
  LineString,
  Point,
} from 'geojson';
import type { GeometryCollection, Properties, Topology } from 'topojson-specification';
import type { BBox, Position } from '../geo/types';

// ---------------------------------------------------------------------------
// shapes of the emitted files
// ---------------------------------------------------------------------------

/** The only property world-atlas carries. Everything else lives in CountryMeta. */
export type CountryTopoProperties = { name: string };

/**
 * countries-50m / countries-110m. Kept as TopoJSON — never flattened to GeoJSON —
 * because MODE_BORDER extracts the boundary between two countries from the arc they
 * share, which only exists in the topology.
 */
export type CountriesTopology = Topology<{
  countries: GeometryCollection<CountryTopoProperties>;
}>;

/** land-50m: coastlines only, with no political boundaries anywhere in the file. */
export type LandTopology = Topology<{
  land: GeometryCollection<Properties>;
}>;

/**
 * Per-country attributes joined from Natural Earth onto the world-atlas numeric id.
 * The topology itself only knows a numeric ISO 3166-1 id and a display name.
 */
export interface CountryMeta {
  /** ISO 3166-1 alpha-3, e.g. "FRA". The join key for capitals and rivers. */
  iso3: string;
  /** ISO 3166-1 alpha-2, or null where Natural Earth has no code (e.g. Antarctica). */
  iso2: string | null;
  name: string;
  continent: string;
  /** UN subregion, e.g. "Western Europe". */
  region: string;
  /**
   * [minLon, minLat, maxLon, maxLat], d3.geoBounds semantics: minLon may be GREATER
   * than maxLon for countries that straddle the antimeridian (Russia, Fiji, the USA).
   */
  bbox: BBox;
  areaKm2: number;
  /** Curated label point where Natural Earth has one, else the area centroid. */
  centroid: Position;
}

/** country-meta.json, keyed by the same numeric id used as the topology geometry id. */
export type CountryMetaMap = Readonly<Record<string, CountryMeta>>;

export interface CapitalProperties {
  name: string;
  iso3: string;
  countryName: string;
  /** Natural Earth's metro-area estimate; 0 when unknown. */
  population: number;
}

export type CapitalFeature = Feature<Point, CapitalProperties>;
export type CapitalCollection = FeatureCollection<Point, CapitalProperties>;

export interface RiverProperties {
  name: string;
  featurecla: string;
  scalerank: number | null;
}

export type RiverFeature = Feature<LineString, RiverProperties>;
export type RiverCollection = FeatureCollection<LineString, RiverProperties>;

/**
 * One entry per river in rivers-50m.geo.json, sharing its feature `id`.
 * Coordinates are ordered source -> mouth in both files.
 */
export interface RiverIndexEntry {
  id: string;
  name: string;
  lengthKm: number;
  bbox: BBox;
  sourceLonLat: Position;
  mouthLonLat: Position;
  /** ISO alpha-3 of every country the centerline passes through, sorted. */
  countries: string[];
}

// ---------------------------------------------------------------------------
// fetch + cache
// ---------------------------------------------------------------------------

export const DATA_FILES = {
  countries50: 'countries-50m.topo.json',
  countries110: 'countries-110m.topo.json',
  land50: 'land-50m.topo.json',
  rivers: 'rivers-50m.geo.json',
  riversIndex: 'rivers-index.json',
  capitals: 'capitals.geo.json',
  countryMeta: 'country-meta.json',
} as const;

/** Keyed by filename, so the same file is never parsed twice. */
const cache = new Map<string, Promise<unknown>>();

function dataUrl(file: string): string {
  // BASE_URL keeps this correct when the app is served from a sub-path.
  const base = import.meta.env.BASE_URL || '/';
  return `${base.endsWith('/') ? base : `${base}/`}data/${file}`;
}

function loadJson<T>(file: string): Promise<T> {
  const hit = cache.get(file);
  if (hit) return hit as Promise<T>;

  const pending = fetch(dataUrl(file))
    .then((res) => {
      if (!res.ok) throw new Error(`Failed to load ${file}: ${res.status} ${res.statusText}`);
      return res.json() as Promise<T>;
    })
    .catch((err: unknown) => {
      // A failed load must not poison the cache, or the app can never recover.
      cache.delete(file);
      throw err;
    });

  cache.set(file, pending);
  return pending;
}

/** Drop every parsed dataset. Only useful in tests. */
export function clearDataCache(): void {
  cache.clear();
}

// ---------------------------------------------------------------------------
// loaders
// ---------------------------------------------------------------------------

/** Full-detail country topology (241 geometries) — the truth for MODE_BORDER. */
export function loadCountries50(): Promise<CountriesTopology> {
  return loadJson<CountriesTopology>(DATA_FILES.countries50);
}

/** Low-detail country topology (177 geometries) — fast whole-world views. */
export function loadCountries110(): Promise<CountriesTopology> {
  return loadJson<CountriesTopology>(DATA_FILES.countries110);
}

/** Land vs water only. Contains no political boundaries — the MODE_COUNTRY backdrop. */
export function loadLand50(): Promise<LandTopology> {
  return loadJson<LandTopology>(DATA_FILES.land50);
}

/** River centerlines, each stitched into one polyline ordered source -> mouth. */
export function loadRivers(): Promise<RiverCollection> {
  return loadJson<RiverCollection>(DATA_FILES.rivers);
}

/** Length, bbox, endpoints and traversed countries for each river, sorted longest first. */
export function loadRiversIndex(): Promise<RiverIndexEntry[]> {
  return loadJson<RiverIndexEntry[]>(DATA_FILES.riversIndex);
}

/** National capitals, one per country, feature id = iso3. */
export function loadCapitals(): Promise<CapitalCollection> {
  return loadJson<CapitalCollection>(DATA_FILES.capitals);
}

/** Numeric topology id -> ISO codes, region, bbox, area and centroid. */
export function loadCountryMeta(): Promise<CountryMetaMap> {
  return loadJson<CountryMetaMap>(DATA_FILES.countryMeta);
}
