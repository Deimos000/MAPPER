/**
 * Curation: which subjects are worth a round, and how hard each one is.
 *
 * This module is the difference between a demo and a game. The shipped datasets
 * describe the world faithfully, which means they are full of things that make
 * terrible rounds: 40 territories with no capital, five geometries with no ISO
 * code, island states whose "outline" is nine pixels at 50m, borders that are a
 * ruled line across a desert, rivers that Natural Earth chopped in half at a
 * language boundary. Every exclusion below is a specific observed trap, named
 * where it came from.
 *
 * ## Difficulty comes from curation, never from tolerance
 *
 * SPEC section 6 derives the grading tolerance from the truth's own size, and
 * fighting that would make "hard" mean "we moved the goalposts". Difficulty here
 * means *which subject you are asked about*. Each candidate gets a prominence
 * score — how likely a reasonably informed player is to have a mental picture of
 * it — and the pool is banded by rank.
 *
 * Prominence is built from three signals the data actually carries, plus one
 * prior:
 *
 *  - **Size** (country area, border length, river length). Big things appear on
 *    every map a person has ever seen.
 *  - **Capital population**, the best available proxy for how much a country is
 *    written about. It separates Chad from France far better than area does.
 *  - **Connectivity** (neighbour count, or for a river the number of countries
 *    it crosses). A country that borders eight others is drawn into eight other
 *    countries' maps.
 *  - **A coarse region prior.** Recognition tracks media exposure, and no column
 *    in Natural Earth measures that. A per-subregion constant is the smallest
 *    honest way to encode it, and it is exactly the "is the pair in a well-known
 *    region" signal the mode brief calls for. It is deliberately coarse — 23
 *    numbers — so it biases the banding rather than hand-picking rounds.
 *
 * Bands are rank quantiles rather than absolute thresholds, so every band is
 * guaranteed non-empty and stays balanced if the data is ever regenerated.
 */

import type { Difficulty, GameMode } from '@/game/types';
import type { CountryMeta, RiverIndexEntry } from '@/data';
import type { BBox, Line, Position } from '@/geo/types';
import { clamp, haversineKm, neighbors, pathLengthKm } from '@/geo';
import type { GameData } from './data';
import {
  buildTopoIndex,
  countryOutline,
  decodeAllArcs,
  largestPolygonShape,
  outlineExcluding,
  sharedComponents,
  type BorderComponent,
  type CountryShape,
  type TopoIndex,
} from './topo';
import { ProximityGrid } from './proximity';
import { alignLon, centreLon } from './view';
import { boundsOf, pointInRing, sampleAlong, sinuosity } from './measure';

// ---------------------------------------------------------------------------
// thresholds — every one of these is a trap someone actually hit
// ---------------------------------------------------------------------------

/**
 * Smallest country that can be a round subject, km^2.
 *
 * At 50m resolution Monaco is 12 km^2 and seven vertices; Vatican City is six.
 * Below roughly this size the "country" is a dot and both drawing it and
 * grading it are meaningless. 15,000 km^2 keeps Montenegro (13,664 is just
 * under — deliberately) out and Lebanon-sized states in only via the border
 * mode, where what is drawn is a boundary rather than a whole outline.
 */
const MIN_COUNTRY_AREA_KM2 = 15_000;

/** MODE_COUNTRY: the largest polygon must actually BE the country. */
const MIN_LARGEST_POLYGON_FRACTION = 0.6;

/**
 * MODE_COUNTRY: how much of the outline must be land border rather than coast.
 *
 * The land silhouette shown to the player already contains every metre of
 * coastline — that is the mode, not a bug (SPEC section 1). What must not
 * happen is a round whose answer is *entirely* traceable off the silhouette:
 * Iceland, Cuba, Japan, Australia, Great Britain all measure 0.00 here. The
 * threshold keeps Mexico (0.25), Greece (0.25) and Norway (0.26) playable while
 * excluding the pure islands, and it is what bounds the measured leak fraction
 * the validator checks (see MAX_LEAK_FRACTION).
 */
const MIN_LAND_BORDER_FRACTION = 0.2;

/** MODE_COUNTRY: a ring wider than this cannot be framed sensibly (Russia: 360). */
const MAX_COUNTRY_LON_SPAN_DEG = 90;

/** MODE_BORDER: below this the border is a detail, not a puzzle. */
const MIN_BORDER_LENGTH_KM = 200;

/** MODE_BORDER: a shape needs vertices before it is a shape. */
const MIN_BORDER_VERTICES = 12;

/**
 * MODE_BORDER: minimum length / straight-line-distance.
 *
 * Colonial survey borders are literally ruled lines — Chad/Libya, Algeria/Niger,
 * Egypt/Sudan and Israel/Egypt all measure between 1.000 and 1.04 — so the
 * player scores 100 for joining two dots. Vertex count cannot catch these: the
 * 50m simplification leaves 21 vertices along Chad/Libya's 1051 straight km.
 */
const MIN_BORDER_SINUOSITY = 1.08;

/**
 * MODE_BORDER: the longest shared component must dominate.
 *
 * Two countries can meet in several disjoint places. Only the longest is ever
 * the truth, and the others stay on screen; if the "other" pieces are a large
 * share of the total, the player cannot tell which gap the round means even with
 * anchors on it.
 */
const MIN_BORDER_COMPONENT_SHARE = 0.6;

/**
 * MODE_BORDER: how much of the border must sit on both countries' main polygon.
 *
 * France and Brazil share a genuine 477 km land border — French Guiana's — and
 * "draw the border between Brazil and France" is not a question about France.
 * Same for the Netherlands and France (Sint Maarten). A share rather than an
 * all-or-nothing test because real borders stray onto minor polygons: a few
 * kilometres of the Canada/USA line run along islands in the Great Lakes.
 */
const MIN_BORDER_MAINLAND_SHARE = 0.8;

/**
 * MODE_BORDER: how much of the border may run alongside geometry that stays on
 * screen.
 *
 * Cutting the shared arc out of both outlines is not always enough. Where a
 * border runs down a narrow isthmus or peninsula — Costa Rica/Panama, Western
 * Sahara/Mauritania on the Nouadhibou peninsula — the two coastlines sit within
 * a few kilometres of the answer for a long stretch, and the player can trace
 * the gap between them. Nothing is wrong with the subtraction there; the subject
 * is simply not a fair question, so it is dropped here rather than caught later.
 */
const MAX_BORDER_OUTLINE_OVERLAP = 0.09;

/** MODE_RIVER: shorter than this and there is nothing to trace. */
const MIN_RIVER_LENGTH_KM = 600;

/**
 * MODE_RIVER: how much of the course may already be drawn as a country outline.
 *
 * Rivers are borders: the Rio Grande, the Amur and the Ergun measure 0.6-1.0
 * here, meaning most of the answer is already on screen as the outline of the
 * countries the round is obliged to show. The Danube (0.46) is a real casualty
 * of this rule.
 */
const MAX_RIVER_BORDER_OVERLAP = 0.4;

/** Distance at which a point counts as sitting on a line, for overlap measures. */
const OVERLAP_TOLERANCE_KM = 10;

/** Junction clustering radius for the river-network analysis. */
const RIVER_JUNCTION_KM = 5;

/** Share of the ranked pool given to each band. */
const BAND_SHARES: Readonly<Record<Difficulty, number>> = {
  easy: 0.22,
  medium: 0.33,
  hard: 0.45,
};

/**
 * Coarse recognition prior per UN subregion, 0..1.
 *
 * Editorial, and deliberately so: no shipped column measures how likely a player
 * is to recognise a place. Kept blunt (one number per subregion, no per-country
 * overrides) so it tilts the ranking rather than hand-authoring a round list.
 */
const REGION_PROMINENCE: Readonly<Record<string, number>> = {
  'Western Europe': 1.0,
  'Northern America': 1.0,
  'Southern Europe': 0.92,
  'Eastern Asia': 0.9,
  'Northern Europe': 0.85,
  'Australia and New Zealand': 0.85,
  'Eastern Europe': 0.78,
  'Southern Asia': 0.75,
  'South America': 0.75,
  'South-Eastern Asia': 0.7,
  'Western Asia': 0.7,
  'Central America': 0.65,
  'Northern Africa': 0.6,
  Caribbean: 0.5,
  'Southern Africa': 0.5,
  'Eastern Africa': 0.42,
  'Central Asia': 0.4,
  'Western Africa': 0.4,
  'Middle Africa': 0.32,
  Melanesia: 0.25,
  Polynesia: 0.2,
  Micronesia: 0.15,
  Antarctica: 0.05,
  'Seven seas (open ocean)': 0.05,
};

const DEFAULT_REGION_PROMINENCE = 0.35;

function regionScore(meta: CountryMeta | null): number {
  if (meta === null) return DEFAULT_REGION_PROMINENCE;
  return REGION_PROMINENCE[meta.region] ?? DEFAULT_REGION_PROMINENCE;
}

/** Map a value onto 0..1 between two bounds. */
function norm(value: number, lo: number, hi: number): number {
  if (!(hi > lo)) return 0;
  return clamp((value - lo) / (hi - lo), 0, 1);
}

function logNorm(value: number, lo: number, hi: number): number {
  return norm(Math.log10(Math.max(value, 1)), Math.log10(lo), Math.log10(hi));
}

// ---------------------------------------------------------------------------
// subjects
// ---------------------------------------------------------------------------

interface SubjectBase {
  /** Stable across seeds and sessions: this is what `RoundRequest.exclude` holds. */
  id: string;
  prominence: number;
  difficulty: Difficulty;
}

export interface BorderSubject extends SubjectBase {
  mode: 'border';
  aId: string;
  bId: string;
  aIso: string;
  bIso: string;
  aName: string;
  bName: string;
  lengthKm: number;
  vertexCount: number;
  sinuosity: number;
  componentCount: number;
  /** Arcs of the longest shared component — the ones the outlines must omit. */
  hiddenArcs: number[];
  region: string;
}

export interface CountrySubject extends SubjectBase {
  mode: 'country';
  countryId: string;
  iso3: string;
  name: string;
  capitalName: string;
  capitalPosition: Position;
  capitalPopulation: number;
  shape: CountryShape;
  region: string;
  areaKm2: number;
}

export interface RiverSubject extends SubjectBase {
  mode: 'river';
  riverId: string;
  name: string;
  lengthKm: number;
  /** ISO3 of the countries the course really touches (see `plausibleCountries`). */
  countryIsos: string[];
  /** Those countries as topology ids, in the same order. */
  countryIds: string[];
  source: Position;
  mouth: Position;
  /** True when we reversed Natural Earth's source/mouth ordering. */
  reoriented: boolean;
  borderOverlap: number;
}

export type Subject = BorderSubject | CountrySubject | RiverSubject;

export interface Catalogue {
  index: TopoIndex;
  border: BorderSubject[];
  country: CountrySubject[];
  river: RiverSubject[];
  /** Course geometry per river id, oriented source -> mouth. */
  riverLines: ReadonlyMap<string, Line>;
  isoToCountryId: ReadonlyMap<string, string>;
  /** Lazily built proximity grids, shared by curation and validation. */
  landGrid(): ProximityGrid;
  countryGrid(countryId: string): ProximityGrid;
  /** How many candidates each filter stage left, for the audit report. */
  rejections: Readonly<Record<GameMode, ReadonlyMap<string, number>>>;
}

// ---------------------------------------------------------------------------
// banding
// ---------------------------------------------------------------------------

/**
 * Assign bands by rank so each one is guaranteed non-empty. Sorting by
 * prominence descending and then by id keeps the result deterministic when two
 * subjects score identically.
 */
function band<T extends SubjectBase>(subjects: T[]): T[] {
  const sorted = subjects
    .slice()
    .sort((a, b) => (b.prominence - a.prominence) || a.id.localeCompare(b.id));
  const easyEnd = Math.max(1, Math.round(sorted.length * BAND_SHARES.easy));
  const mediumEnd = Math.max(easyEnd + 1, Math.round(sorted.length * (BAND_SHARES.easy + BAND_SHARES.medium)));
  sorted.forEach((subject, i) => {
    subject.difficulty = i < easyEnd ? 'easy' : i < mediumEnd ? 'medium' : 'hard';
  });
  return sorted;
}

// ---------------------------------------------------------------------------
// geographic plausibility
// ---------------------------------------------------------------------------

/**
 * Does a country's bbox plausibly contain part of this river?
 *
 * `rivers-index.json` computes traversed countries by point-in-polygon, and that
 * misfires on the two geometries world-atlas cuts at the antimeridian: Russia
 * and the USA are reported for the Mackenzie, the Mississippi and the Colorado,
 * and Fiji for the Jequitinhonha in Brazil. Rendering those as "countries the
 * river passes through" would put Siberia on screen for a round about Ohio.
 */
function bboxesOverlap(a: BBox, b: BBox, padDeg: number): boolean {
  if (a[3] + padDeg < b[1] || b[3] + padDeg < a[1]) return false;
  const reference = centreLon(b);
  const aLo = alignLon(a[0], reference);
  const aHi = aLo + (a[2] < a[0] ? a[2] + 360 - a[0] : a[2] - a[0]);
  const bLo = b[0];
  const bHi = b[2] < b[0] ? b[2] + 360 : b[2];
  return !(aHi + padDeg < bLo || bHi + padDeg < aLo);
}

// ---------------------------------------------------------------------------
// river orientation and truncation
// ---------------------------------------------------------------------------

interface RiverDraft {
  entry: RiverIndexEntry;
  line: Line;
  source: Position;
  mouth: Position;
  reoriented: boolean;
  lengthKm: number;
}

function endsOf(line: Line): [Position, Position] | null {
  const first = line[0];
  const last = line[line.length - 1];
  if (first === undefined || last === undefined) return null;
  return [first, last];
}

/**
 * Is `p` on the *interior* of another river's course?
 *
 * A tributary joins a bigger river part-way along it, so an endpoint sitting in
 * mid-course is a mouth, not a source. The first and last few percent of the
 * other river are excluded on purpose: an endpoint meeting another endpoint is a
 * confluence or a name change, which the junction pass handles separately.
 */
function touchesInterior(grid: ProximityGrid, p: Position): boolean {
  return grid.nearestKm(p, OVERLAP_TOLERANCE_KM) <= RIVER_JUNCTION_KM;
}

/**
 * Repair Natural Earth's source/mouth ordering where the river network proves it
 * wrong, and drop courses that are half a river.
 *
 * Two observed problems:
 *
 *  1. **Reversed tributaries.** `rivers-index.json` decides which end is the
 *     mouth by distance to open water, and for a river that ends at a confluence
 *     rather than the sea that heuristic loses: the Missouri ships with its
 *     "mouth" 1200 m up in the Montana Rockies and its "source" at St Louis. If
 *     one end lies in mid-course of another river and the other does not, the
 *     mid-course end is the mouth. 28 rivers are corrected this way.
 *
 *  2. **Name changes read as whole rivers.** Natural Earth names the Rhine in
 *     pieces across languages (Rhein / Rhine) and does the same to the Euphrates
 *     (Firat / Al Furat / Euphrates) and the Yellow River (Huang / Yellow).
 *     Asking the player to "draw the Rhein" and revealing 466 km of it is a lie.
 *     A junction where exactly one river ends and exactly one begins is a name
 *     change; a real confluence has two or more arriving. Both sides of a name
 *     change are dropped.
 */
function draftRivers(data: GameData, riverLines: Map<string, Line>): RiverDraft[] {
  const drafts: RiverDraft[] = [];
  const interiorGrids = new Map<string, ProximityGrid>();

  for (const entry of data.riversIndex) {
    const line = riverLines.get(entry.id);
    if (line === undefined || line.length < 4) continue;
    const ends = endsOf(line);
    if (ends === null) continue;
    // Trim the first and last 3% so an endpoint-to-endpoint meeting is not read
    // as a tributary junction.
    const lo = Math.max(1, Math.floor(line.length * 0.03));
    const hi = Math.min(line.length - 2, Math.ceil(line.length * 0.97));
    interiorGrids.set(entry.id, ProximityGrid.fromLines([line.slice(lo, hi + 1)]));
    drafts.push({
      entry,
      line,
      source: ends[0],
      mouth: ends[1],
      reoriented: false,
      lengthKm: pathLengthKm(line),
    });
  }

  for (const draft of drafts) {
    let sourceJoins = false;
    let mouthJoins = false;
    for (const other of drafts) {
      if (other.entry.id === draft.entry.id) continue;
      const grid = interiorGrids.get(other.entry.id);
      if (grid === undefined) continue;
      if (!sourceJoins && touchesInterior(grid, draft.source)) sourceJoins = true;
      if (!mouthJoins && touchesInterior(grid, draft.mouth)) mouthJoins = true;
      if (sourceJoins && mouthJoins) break;
    }
    if (sourceJoins && !mouthJoins) {
      draft.line = draft.line.slice().reverse();
      const swapped = draft.source;
      draft.source = draft.mouth;
      draft.mouth = swapped;
      draft.reoriented = true;
    }
  }

  // Junction pass, after the flips: cluster every endpoint and look at the
  // arrive/depart pattern at each node.
  interface Junction {
    at: Position;
    sources: string[];
    mouths: string[];
  }
  const junctions: Junction[] = [];
  const junctionFor = (p: Position): Junction => {
    for (const j of junctions) {
      // Cheap latitude reject first: 0.1 degrees is comfortably wider than the
      // 5 km clustering radius anywhere on Earth.
      if (Math.abs(j.at[1] - p[1]) > 0.1) continue;
      if (haversineKm(j.at, p) <= RIVER_JUNCTION_KM) return j;
    }
    const created: Junction = { at: p, sources: [], mouths: [] };
    junctions.push(created);
    return created;
  };
  for (const draft of drafts) {
    junctionFor(draft.source).sources.push(draft.entry.id);
    junctionFor(draft.mouth).mouths.push(draft.entry.id);
  }

  const truncated = new Set<string>();
  for (const junction of junctions) {
    if (junction.sources.length === 1 && junction.mouths.length === 1) {
      const a = junction.sources[0];
      const b = junction.mouths[0];
      if (a !== undefined) truncated.add(a);
      if (b !== undefined) truncated.add(b);
    }
  }
  return drafts.filter((d) => !truncated.has(d.entry.id));
}

// ---------------------------------------------------------------------------
// catalogue
// ---------------------------------------------------------------------------

const cache = new WeakMap<GameData, Catalogue>();

/**
 * Build (or reuse) the curated subject lists for a dataset.
 *
 * Cached per `GameData` object identity: the work is a few hundred milliseconds
 * and the result is immutable, so every round after the first is free. Keying on
 * the data object rather than a module-level singleton keeps `generateRound`
 * pure — a different dataset gets a different catalogue.
 */
export function catalogueFor(data: GameData): Catalogue {
  const hit = cache.get(data);
  if (hit !== undefined) return hit;
  const built = buildCatalogue(data);
  cache.set(data, built);
  return built;
}

function buildCatalogue(data: GameData): Catalogue {
  const index = buildTopoIndex(data.countries50, data.countryMeta);

  const isoToCountryId = new Map<string, string>();
  for (const id of index.countryIds) {
    const meta = index.countries.get(id)?.meta;
    if (meta !== null && meta !== undefined && !isoToCountryId.has(meta.iso3)) {
      isoToCountryId.set(meta.iso3, id);
    }
  }

  const rejections: Record<GameMode, Map<string, number>> = {
    border: new Map(),
    country: new Map(),
    river: new Map(),
  };
  const reject = (mode: GameMode, reason: string): void => {
    rejections[mode].set(reason, (rejections[mode].get(reason) ?? 0) + 1);
  };

  // -- lazily built proximity grids -----------------------------------------
  let land: ProximityGrid | null = null;
  const landGrid = (): ProximityGrid => {
    if (land === null) {
      // Every arc of land-50m is coastline; the file contains no political
      // lines at all, which is exactly why MODE_COUNTRY can show it.
      land = ProximityGrid.fromLines(decodeAllArcs(data.land50));
    }
    return land;
  };
  const countryGrids = new Map<string, ProximityGrid>();
  const countryGrid = (countryId: string): ProximityGrid => {
    const existing = countryGrids.get(countryId);
    if (existing !== undefined) return existing;
    const grid = ProximityGrid.fromLines(countryOutline(index, countryId));
    countryGrids.set(countryId, grid);
    return grid;
  };

  // -- neighbours ------------------------------------------------------------
  // The geo layer's adjacency, as the mode brief requires. It is keyed by the
  // same stringified topology ids the rest of this module uses.
  const adjacency = neighbors(data.countries50, 'countries');
  const neighbourCount = new Map<string, number>();
  for (const id of index.countryIds) {
    neighbourCount.set(id, (adjacency.get(id) ?? []).length);
  }

  // -- shapes (shared by both country-facing modes) --------------------------
  const shapes = new Map<string, CountryShape>();
  for (const id of index.countryIds) {
    const shape = largestPolygonShape(index, id);
    if (shape !== null) shapes.set(id, shape);
  }

  const countryProminence = (id: string, capitalPopulation: number): number => {
    const entry = index.countries.get(id);
    const meta = entry?.meta ?? null;
    const area = logNorm(meta?.areaKm2 ?? 0, 20_000, 9_000_000);
    const capital = logNorm(capitalPopulation + 1, 50_000, 15_000_000);
    const connect = norm(neighbourCount.get(id) ?? 0, 0, 8);
    return 0.3 * area + 0.25 * capital + 0.1 * connect + 0.35 * regionScore(meta);
  };

  // -- MODE_COUNTRY ----------------------------------------------------------
  const capitalByIso = new Map<string, { name: string; population: number; at: Position }>();
  for (const feature of data.capitals.features) {
    const coords = feature.geometry.coordinates;
    const lon = coords[0];
    const lat = coords[1];
    if (typeof lon !== 'number' || typeof lat !== 'number') continue;
    const iso = feature.properties.iso3;
    if (!capitalByIso.has(iso)) {
      capitalByIso.set(iso, {
        name: feature.properties.name,
        population: feature.properties.population,
        at: [lon, lat],
      });
    }
  }

  const countrySubjects: CountrySubject[] = [];
  for (const id of index.countryIds) {
    const entry = index.countries.get(id);
    const meta = entry?.meta ?? null;
    // Somaliland, Kosovo, N. Cyprus, Indian Ocean Ter. and Siachen Glacier have
    // no ISO code and therefore no capital, no area and no region.
    if (entry === undefined || meta === null) {
      reject('country', 'no ISO metadata');
      continue;
    }
    const capital = capitalByIso.get(meta.iso3);
    if (capital === undefined) {
      reject('country', 'no capital');
      continue;
    }
    if (meta.areaKm2 < MIN_COUNTRY_AREA_KM2) {
      reject('country', 'microstate');
      continue;
    }
    const shape = shapes.get(id);
    if (shape === undefined) {
      reject('country', 'no usable polygon');
      continue;
    }
    if (shape.largestFraction < MIN_LARGEST_POLYGON_FRACTION) {
      reject('country', 'archipelago');
      continue;
    }
    if (shape.lonSpan > MAX_COUNTRY_LON_SPAN_DEG) {
      reject('country', 'too wide to frame');
      continue;
    }
    if (shape.landBorderFraction < MIN_LAND_BORDER_FRACTION) {
      reject('country', 'outline is all coastline');
      continue;
    }
    // The capital must sit inside the ring the player is asked to draw. When it
    // does not, either the ISO join is wrong (Jerusalem lands in the separate
    // Palestine geometry) or the capital is a port the 50m coastline cuts inland
    // of (Lisbon, Stockholm, Beirut) — in both cases the marker would render in
    // the sea, or outside the answer, and the round reads as broken.
    if (!pointInRing(capital.at, shape.ring)) {
      reject('country', 'capital outside outline');
      continue;
    }

    countrySubjects.push({
      mode: 'country',
      id: `country:${meta.iso3}`,
      countryId: id,
      iso3: meta.iso3,
      name: meta.name,
      capitalName: capital.name,
      capitalPosition: capital.at,
      capitalPopulation: capital.population,
      shape,
      region: meta.region,
      areaKm2: meta.areaKm2,
      prominence: countryProminence(id, capital.population),
      difficulty: 'medium',
    });
  }

  // -- MODE_BORDER -----------------------------------------------------------
  const borderSubjects: BorderSubject[] = [];
  const seenPairs = new Set<string>();
  for (const seedId of index.countryIds) {
    for (const otherId of adjacency.get(seedId) ?? []) {
      const key = seedId < otherId ? `${seedId}|${otherId}` : `${otherId}|${seedId}`;
      if (seenPairs.has(key)) continue;
      seenPairs.add(key);
      const [lo, hi] = key.split('|');
      if (lo === undefined || hi === undefined) continue;

      const loEntry = index.countries.get(lo);
      const hiEntry = index.countries.get(hi);
      if (loEntry === undefined || hiEntry === undefined) {
        reject('border', 'no ISO metadata');
        continue;
      }
      const loMeta = loEntry.meta;
      const hiMeta = hiEntry.meta;
      if (loMeta === null || hiMeta === null) {
        reject('border', 'no ISO metadata');
        continue;
      }
      // Present the pair in alphabetical ISO order, so a round about Spain and
      // Portugal is `border:ESP-PRT` whichever way round the topology stores it.
      const swap = hiMeta.iso3 < loMeta.iso3;
      const aId = swap ? hi : lo;
      const bId = swap ? lo : hi;
      const aMeta = swap ? hiMeta : loMeta;
      const bMeta = swap ? loMeta : hiMeta;

      if (aMeta.areaKm2 < MIN_COUNTRY_AREA_KM2 || bMeta.areaKm2 < MIN_COUNTRY_AREA_KM2) {
        reject('border', 'microstate');
        continue;
      }
      const components = sharedComponents(index, aId, bId);
      const longest = components[0];
      if (longest === undefined) {
        reject('border', 'no shared arcs');
        continue;
      }
      const totalKm = components.reduce((sum, c) => sum + c.lengthKm, 0);
      if (longest.lengthKm < MIN_BORDER_LENGTH_KM) {
        reject('border', 'too short');
        continue;
      }
      if (longest.line.length < MIN_BORDER_VERTICES) {
        reject('border', 'too few vertices');
        continue;
      }
      if (totalKm > 0 && longest.lengthKm / totalKm < MIN_BORDER_COMPONENT_SHARE) {
        reject('border', 'split across components');
        continue;
      }
      // A shared boundary that closes on itself is an enclave: Lesotho inside
      // South Africa, San Marino inside Italy. MODE_BORDER asks the player to
      // draw *from one anchor to the other*, and a loop has no ends — the two
      // anchors would be an arbitrary diameter and half the ring would go
      // untraced no matter how well it was drawn. That shape is MODE_COUNTRY's
      // question, and Lesotho is in the country pool for exactly that reason.
      const first = longest.line[0];
      const last = longest.line[longest.line.length - 1];
      if (first !== undefined && last !== undefined && first[0] === last[0] && first[1] === last[1]) {
        reject('border', 'enclave: the shared boundary is a closed loop');
        continue;
      }
      const wiggle = sinuosity(longest.line);
      if (wiggle < MIN_BORDER_SINUOSITY) {
        reject('border', 'ruled straight line');
        continue;
      }
      // The border must lie on both countries' principal landmass. Otherwise the
      // prompt sends the player to the wrong continent: France and Brazil really
      // do share a 477 km border, but it is French Guiana's, and "draw the border
      // between Brazil and France" is not a question about France.
      //
      // Measured by length rather than "every arc", because a real border does
      // stray onto minor polygons here and there — a few kilometres of the
      // Canada/USA line run along islands in the Great Lakes — and demanding
      // every arc would throw away the longest border on Earth over a sandbar.
      const aShape = shapes.get(aId);
      const bShape = shapes.get(bId);
      if (aShape === undefined || bShape === undefined) {
        reject('border', 'no usable polygon');
        continue;
      }
      let mainlandKm = 0;
      for (const arc of longest.arcs) {
        if (aShape.arcs.has(arc) && bShape.arcs.has(arc)) mainlandKm += index.arcLengthKm(arc);
      }
      if (mainlandKm / longest.lengthKm < MIN_BORDER_MAINLAND_SHARE) {
        reject('border', 'not on the principal landmass');
        continue;
      }
      if (outlineOverlap(index, aId, bId, longest, landGrid()) > MAX_BORDER_OUTLINE_OVERLAP) {
        reject('border', 'runs alongside a visible coastline');
        continue;
      }

      const pa = countryProminence(aId, capitalByIso.get(aMeta.iso3)?.population ?? 0);
      const pb = countryProminence(bId, capitalByIso.get(bMeta.iso3)?.population ?? 0);
      // A pair is only as recognisable as its LESS famous half — "France and
      // Burkina Faso" would not be an easy round — so the minimum dominates.
      const lengthScore = logNorm(longest.lengthKm, MIN_BORDER_LENGTH_KM, 5000);
      borderSubjects.push({
        mode: 'border',
        id: `border:${aMeta.iso3}-${bMeta.iso3}`,
        aId,
        bId,
        aIso: aMeta.iso3,
        bIso: bMeta.iso3,
        aName: aMeta.name,
        bName: bMeta.name,
        lengthKm: longest.lengthKm,
        vertexCount: longest.line.length,
        sinuosity: wiggle,
        componentCount: components.length,
        hiddenArcs: longest.arcs.slice().sort((x, y) => x - y),
        region: pa >= pb ? aMeta.region : bMeta.region,
        prominence: 0.6 * Math.min(pa, pb) + 0.25 * ((pa + pb) / 2) + 0.15 * lengthScore,
        difficulty: 'medium',
      });
    }
  }

  // -- MODE_RIVER ------------------------------------------------------------
  const riverLines = new Map<string, Line>();
  for (const feature of data.rivers.features) {
    const id = feature.id;
    if (typeof id !== 'string') continue;
    const coords = feature.geometry.coordinates;
    const line: Line = [];
    for (const c of coords) {
      const lon = c[0];
      const lat = c[1];
      if (typeof lon === 'number' && typeof lat === 'number') line.push([lon, lat]);
    }
    if (line.length >= 2) riverLines.set(id, line);
  }

  const riverSubjects: RiverSubject[] = [];
  for (const draft of draftRivers(data, riverLines)) {
    riverLines.set(draft.entry.id, draft.line);
    if (draft.lengthKm < MIN_RIVER_LENGTH_KM) {
      reject('river', 'too short');
      continue;
    }
    const isos: string[] = [];
    const ids: string[] = [];
    for (const iso of draft.entry.countries) {
      const countryId = isoToCountryId.get(iso);
      if (countryId === undefined) continue;
      const meta = index.countries.get(countryId)?.meta;
      if (meta === null || meta === undefined) continue;
      if (!bboxesOverlap(meta.bbox, draft.entry.bbox, 1)) continue;
      isos.push(iso);
      ids.push(countryId);
    }
    if (ids.length === 0) {
      reject('river', 'no plausible countries');
      continue;
    }

    const samples = sampleAlong(draft.line, 60);
    let overlapHits = 0;
    for (const p of samples) {
      let hit = false;
      for (const countryId of ids) {
        if (countryGrid(countryId).nearestKm(p, OVERLAP_TOLERANCE_KM * 1.5) <= OVERLAP_TOLERANCE_KM) {
          hit = true;
          break;
        }
      }
      if (hit) overlapHits++;
    }
    const borderOverlap = samples.length > 0 ? overlapHits / samples.length : 1;
    if (borderOverlap > MAX_RIVER_BORDER_OVERLAP) {
      reject('river', 'runs along a country outline');
      continue;
    }

    const metas = ids.map((id) => index.countries.get(id)?.meta ?? null);
    const regionMean =
      metas.reduce((sum, meta) => sum + regionScore(meta), 0) / Math.max(metas.length, 1);
    riverSubjects.push({
      mode: 'river',
      id: `river:${draft.entry.id}`,
      riverId: draft.entry.id,
      name: draft.entry.name.replace(/\s+/g, ' ').trim(),
      lengthKm: draft.lengthKm,
      countryIsos: isos,
      countryIds: ids,
      source: draft.source,
      mouth: draft.mouth,
      reoriented: draft.reoriented,
      borderOverlap,
      prominence:
        0.45 * logNorm(draft.lengthKm, MIN_RIVER_LENGTH_KM, 4000) +
        0.15 * norm(ids.length, 1, 6) +
        0.4 * regionMean,
      difficulty: 'medium',
    });
  }

  const catalogue: Catalogue = {
    index,
    border: band(borderSubjects),
    country: band(countrySubjects),
    river: band(riverSubjects),
    riverLines,
    isoToCountryId,
    landGrid,
    countryGrid,
    rejections,
  };
  return catalogue;
}


/**
 * How much of a shared border runs within `OUTLINE_PROXIMITY_KM` of geometry
 * that will still be on screen once the shared arc has been cut out: the two
 * countries' remaining outlines, and — since SPEC 4.3 put a land context layer
 * in every round — the world's coastline.
 *
 * The land silhouette is passed in rather than rebuilt because it is global and
 * shared; `nearestKm` only visits the cells around the sample, so consulting a
 * planet-sized grid costs the same as consulting a local one.
 *
 * Only the rings near the border are indexed — Norway alone contributes several
 * hundred island rings, and none of them can possibly sit next to a border in
 * the Sahara — which keeps this affordable across every neighbouring pair.
 *
 * This has to agree with `validateRound`'s leak check, or `generateRound` would
 * spend its candidate budget on subjects curation still believes in. Same
 * radius, same trim, same union semantics.
 */
function outlineOverlap(
  index: TopoIndex,
  aId: string,
  bId: string,
  component: BorderComponent,
  land: ProximityGrid,
): number {
  const hidden = new Set(component.arcs);
  const box = boundsOf(component.line);
  const near = (line: Line): boolean => {
    const b = boundsOf(line);
    return !(b[2] + 1 < box[0] || box[2] + 1 < b[0] || b[3] + 1 < box[1] || box[3] + 1 < b[1]);
  };
  const lines: Line[] = [];
  for (const countryId of [aId, bId]) {
    for (const line of outlineExcluding(index, countryId, hidden)) {
      if (near(line)) lines.push(line);
    }
  }
  // The border's own ends touch the outlines by construction, so the same trim
  // the validator applies is applied here.
  const samples = sampleAlong(component.line, 64).slice(3, -3);
  if (samples.length === 0) return 0;
  const grids = lines.length > 0 ? [ProximityGrid.fromLines(lines), land] : [land];
  let hits = 0;
  for (const p of samples) {
    for (const grid of grids) {
      if (grid.nearestKm(p, OUTLINE_PROXIMITY_KM * 1.5) <= OUTLINE_PROXIMITY_KM) {
        hits++;
        break;
      }
    }
  }
  return hits / samples.length;
}

/** Matches the validator's leak tolerance; see `validate.ts`. */
const OUTLINE_PROXIMITY_KM = 6;
