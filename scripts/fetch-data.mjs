#!/usr/bin/env node
/**
 * Cartographer geodata build (AGENT B lane).
 *
 * Downloads world-atlas + Natural Earth sources, transforms them into the small,
 * game-ready files listed in SPEC.md section 7, and writes /public/data/manifest.json.
 *
 * Hard constraints (see SPEC.md and the agent brief):
 *  - PLAIN NODE 22, ZERO third-party imports. This must run on a fresh clone before
 *    `npm install`, and while a sibling agent owns package.json.
 *  - countries-*.topo.json stay TOPOJSON with shared arcs INTACT. The border game mode
 *    extracts the boundary between two countries via topojson.mesh() on shared arcs, so
 *    we never convert to GeoJSON and never re-quantize.
 *  - Idempotent: raw downloads are cached under scripts/.cache, and every transform is
 *    deterministic, so a second run reproduces byte-identical outputs and checksums.
 *
 * Run: node scripts/fetch-data.mjs   (or `npm run fetch:data`)
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, '..');
const CACHE = path.join(SCRIPT_DIR, '.cache');
const OUT = path.join(ROOT, 'public', 'data');

const LICENCE_NE =
  'Natural Earth — public domain (https://www.naturalearthdata.com/about/terms-of-use/)';
const LICENCE_WA =
  'world-atlas (ISC) — derived from Natural Earth, public domain (https://github.com/topojson/world-atlas)';

const NE_RAW =
  'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson';

const SOURCES = {
  countries50: {
    url: 'https://cdn.jsdelivr.net/npm/world-atlas@2/countries-50m.json',
    file: 'countries-50m.json',
    licence: LICENCE_WA,
  },
  countries110: {
    url: 'https://cdn.jsdelivr.net/npm/world-atlas@2/countries-110m.json',
    file: 'countries-110m.json',
    licence: LICENCE_WA,
  },
  neAdmin0: {
    url: `${NE_RAW}/ne_50m_admin_0_countries.geojson`,
    file: 'ne_50m_admin_0_countries.geojson',
    licence: LICENCE_NE,
  },
  neRivers: {
    url: `${NE_RAW}/ne_50m_rivers_lake_centerlines.geojson`,
    file: 'ne_50m_rivers_lake_centerlines.geojson',
    licence: LICENCE_NE,
  },
  nePlaces: {
    url: `${NE_RAW}/ne_10m_populated_places_simple.geojson`,
    file: 'ne_10m_populated_places_simple.geojson',
    licence: LICENCE_NE,
  },
};

/** Rivers shorter than this are fragments of a bigger river, not a drawable feature. */
const MIN_RIVER_KM = 400;
/** The stitched main stem must account for this much of all segments sharing the name. */
const MIN_STEM_COVERAGE = 0.5;
/** Two river segment endpoints closer than this are treated as the same node. */
const STITCH_EPS_KM = 1.0;
/** ~11 m. Far finer than anything this game grades, and it halves the river payload. */
const RIVER_DECIMALS = 4;
/** Ocean-distance raster step in degrees (used only for the source/mouth heuristic). */
const GRID_DEG = 0.25;

// ---------------------------------------------------------------------------
// tiny utils
// ---------------------------------------------------------------------------

const R_EARTH_KM = 6371.0088;
const DEG = Math.PI / 180;

function haversineKm(a, b) {
  const dLon = (b[0] - a[0]) * DEG;
  const dLat = (b[1] - a[1]) * DEG;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a[1] * DEG) * Math.cos(b[1] * DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

function lineLengthKm(line) {
  let km = 0;
  for (let i = 1; i < line.length; i++) km += haversineKm(line[i - 1], line[i]);
  return km;
}

function bboxOf(positions, into) {
  const b = into ?? [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of positions) {
    if (p[0] < b[0]) b[0] = p[0];
    if (p[1] < b[1]) b[1] = p[1];
    if (p[0] > b[2]) b[2] = p[0];
    if (p[1] > b[3]) b[3] = p[1];
  }
  return b;
}

/**
 * Antimeridian-aware longitude extent, matching d3.geoBounds semantics: the returned
 * minLon may be GREATER than maxLon, which means the span wraps across ±180°. A plain
 * min/max would give Russia, Fiji and the USA a bbox spanning the entire globe, which is
 * useless for framing a round. Found by taking the widest empty gap on the longitude
 * circle and spanning the rest.
 */
function lonExtent(lons) {
  const sorted = [...new Set(lons)].sort((a, b) => a - b);
  if (!sorted.length) return [0, 0];
  if (sorted.length === 1) return [sorted[0], sorted[0]];
  let widest = -1;
  let at = 0;
  for (let i = 0; i < sorted.length; i++) {
    const next = sorted[(i + 1) % sorted.length];
    const gap = i === sorted.length - 1 ? next + 360 - sorted[i] : next - sorted[i];
    if (gap > widest) {
      widest = gap;
      at = i;
    }
  }
  return [sorted[(at + 1) % sorted.length], sorted[at]];
}

const round = (n, d) => {
  const f = 10 ** d;
  const r = Math.round(n * f) / f;
  return Object.is(r, -0) ? 0 : r;
};

function log(...args) {
  console.log(...args);
}

// ---------------------------------------------------------------------------
// download with on-disk cache (idempotency lives here)
// ---------------------------------------------------------------------------

async function fetchCached(source) {
  const dest = path.join(CACHE, source.file);
  if (fs.existsSync(dest) && fs.statSync(dest).size > 0) {
    try {
      const text = fs.readFileSync(dest, 'utf8');
      const json = JSON.parse(text);
      log(`  cached   ${source.file} (${(text.length / 1024).toFixed(0)} KB)`);
      return json;
    } catch {
      log(`  corrupt cache for ${source.file}, refetching`);
      fs.rmSync(dest, { force: true });
    }
  }
  log(`  download ${source.url}`);
  const res = await fetch(source.url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${source.url}`);
  const text = await res.text();
  const json = JSON.parse(text); // fail loudly before we cache garbage
  fs.writeFileSync(dest, text);
  log(`  saved    ${source.file} (${(text.length / 1024).toFixed(0)} KB)`);
  return json;
}

// ---------------------------------------------------------------------------
// minimal TopoJSON reader (we cannot import topojson-client here)
// ---------------------------------------------------------------------------

function makeTransformer(topology) {
  const t = topology.transform;
  if (!t) return (p) => [p[0], p[1]];
  const [sx, sy] = t.scale;
  const [tx, ty] = t.translate;
  return (p) => [p[0] * sx + tx, p[1] * sy + ty];
}

/** Absolute (delta-decoded, un-quantized) coordinates for every arc. */
function decodeArcs(topology) {
  const project = makeTransformer(topology);
  const quantized = Boolean(topology.transform);
  return topology.arcs.map((arc) => {
    let x = 0;
    let y = 0;
    return arc.map((d) => {
      if (quantized) {
        x += d[0];
        y += d[1];
        return project([x, y]);
      }
      return [d[0], d[1]];
    });
  });
}

/** Stitch one topology ring (list of signed arc indices) into a coordinate ring. */
function ringFromArcs(arcIndexes, arcs) {
  const ring = [];
  for (const idx of arcIndexes) {
    const forward = idx >= 0;
    const arc = arcs[forward ? idx : ~idx];
    const pts = forward ? arc : arc.slice().reverse();
    for (let i = ring.length ? 1 : 0; i < pts.length; i++) ring.push(pts[i]);
  }
  return ring;
}

/** Decode a topology geometry into an array of polygons (each = [outer, ...holes]). */
function polygonsOf(geometry, arcs) {
  if (geometry.type === 'Polygon') return [geometry.arcs.map((r) => ringFromArcs(r, arcs))];
  if (geometry.type === 'MultiPolygon')
    return geometry.arcs.map((poly) => poly.map((r) => ringFromArcs(r, arcs)));
  return [];
}

/** Every arc index (positive form) referenced anywhere inside a geometry object. */
function collectArcIndexes(geometry, into = new Set()) {
  if (!geometry) return into;
  if (geometry.type === 'GeometryCollection') {
    for (const g of geometry.geometries) collectArcIndexes(g, into);
    return into;
  }
  const walk = (node) => {
    if (typeof node === 'number') into.add(node < 0 ? ~node : node);
    else if (Array.isArray(node)) for (const n of node) walk(n);
  };
  walk(geometry.arcs);
  return into;
}

function remapArcIndexes(geometry, map) {
  if (geometry.type === 'GeometryCollection')
    return { ...geometry, geometries: geometry.geometries.map((g) => remapArcIndexes(g, map)) };
  const walk = (node) => {
    if (typeof node === 'number') {
      const next = map.get(node < 0 ? ~node : node);
      return node < 0 ? ~next : next;
    }
    return node.map(walk);
  };
  return { ...geometry, arcs: walk(geometry.arcs) };
}

/**
 * Build a standalone topology containing only `keep` objects, dropping arcs nothing
 * references. Arc SHARING between the kept objects is preserved (indices are merely
 * renumbered), which is what topojson.mesh() needs.
 */
function subsetTopology(topology, keep) {
  const used = new Set();
  for (const name of keep) collectArcIndexes(topology.objects[name], used);
  const ordered = [...used].sort((a, b) => a - b);
  const map = new Map(ordered.map((old, i) => [old, i]));
  const objects = {};
  for (const name of keep) objects[name] = remapArcIndexes(topology.objects[name], map);
  const out = { type: 'Topology' };
  if (topology.bbox) out.bbox = topology.bbox;
  if (topology.transform) out.transform = topology.transform;
  out.objects = objects;
  out.arcs = ordered.map((i) => topology.arcs[i]);
  return out;
}

// ---------------------------------------------------------------------------
// geometry maths
// ---------------------------------------------------------------------------

/**
 * Spherical excess area of a ring, in km². Sign follows winding.
 * Longitude steps are normalised to (-180, 180] because world-atlas leaves a few rings
 * (Russia, Fiji) crossing the antimeridian as a single ~360° jump, which would otherwise
 * dominate the sum — Russia came out at 63% of its true area before this.
 */
function sphericalRingAreaKm2(ring) {
  if (ring.length < 3) return 0;
  let total = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    let dLon = b[0] - a[0];
    if (dLon > 180) dLon -= 360;
    else if (dLon < -180) dLon += 360;
    total += dLon * DEG * (2 + Math.sin(a[1] * DEG) + Math.sin(b[1] * DEG));
  }
  return (total * R_EARTH_KM * R_EARTH_KM) / 2;
}

/** Outer ring minus holes, for a list of polygons. */
function polygonsAreaKm2(polygons) {
  let km2 = 0;
  for (const rings of polygons) {
    km2 += Math.abs(sphericalRingAreaKm2(rings[0]));
    for (let i = 1; i < rings.length; i++) km2 -= Math.abs(sphericalRingAreaKm2(rings[i]));
  }
  return Math.max(0, km2);
}

/** Planar (lon/lat) area centroid of a ring — good enough for a label point. */
function ringCentroid(ring) {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x0, y0] = ring[i];
    const [x1, y1] = ring[(i + 1) % ring.length];
    const f = x0 * y1 - x1 * y0;
    a += f;
    cx += (x0 + x1) * f;
    cy += (y0 + y1) * f;
  }
  if (Math.abs(a) < 1e-12) return ring[0];
  return [cx / (3 * a), cy / (3 * a)];
}

/** Even-odd ray casting against every ring of one polygon (holes handled for free). */
function pointInPolygon(point, rings) {
  const [px, py] = point;
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

// ---------------------------------------------------------------------------
// ocean-distance raster (source vs mouth heuristic)
// ---------------------------------------------------------------------------

/**
 * We have no elevation data, so "which end is the mouth?" is decided by proximity to
 * open water: rasterise the land polygons onto a lon/lat grid, run a multi-source BFS
 * outward from every water cell recording the nearest water cell, and call the endpoint
 * with the smaller distance-to-water the MOUTH.
 *
 * Why this works: a river's mouth is by definition on a coast, a lake or a delta, so its
 * distance-to-water is ~0, while its source sits inland on a watershed. Natural Earth's
 * land polygons exclude the Caspian and the Great Lakes, so endorheic rivers (Volga,
 * Syr Darya) and the St. Lawrence basin resolve correctly too. It fails only for rivers
 * whose source also happens to sit next to water (a glacial lake near a coast); those
 * show up as near-ties and are reported at the end of the run.
 */
function buildWaterDistanceField(landPolygons) {
  const nx = Math.round(360 / GRID_DEG);
  const ny = Math.round(180 / GRID_DEG);
  const isLand = new Uint8Array(nx * ny);

  // Scanline fill: for each grid row, intersect the constant-latitude line with every
  // polygon edge and fill between even-odd crossing pairs.
  const edges = [];
  for (const rings of landPolygons) for (const ring of rings) edges.push(ring);

  for (let j = 0; j < ny; j++) {
    const lat = -90 + (j + 0.5) * GRID_DEG;
    const xs = [];
    for (const ring of edges) {
      for (let i = 0, k = ring.length - 1; i < ring.length; k = i++) {
        const y0 = ring[k][1];
        const y1 = ring[i][1];
        if (y0 > lat !== y1 > lat) {
          xs.push(ring[k][0] + ((lat - y0) * (ring[i][0] - ring[k][0])) / (y1 - y0));
        }
      }
    }
    if (!xs.length) continue;
    xs.sort((a, b) => a - b);
    for (let s = 0; s + 1 < xs.length; s += 2) {
      let i0 = Math.ceil((xs[s] + 180) / GRID_DEG - 0.5);
      const i1 = Math.floor((xs[s + 1] + 180) / GRID_DEG - 0.5);
      for (let i = Math.max(0, i0); i <= Math.min(nx - 1, i1); i++) isLand[j * nx + i] = 1;
    }
  }

  // Multi-source BFS from water cells, remembering which water cell we came from.
  const nearest = new Int32Array(nx * ny).fill(-1);
  let frontier = [];
  for (let c = 0; c < isLand.length; c++) {
    if (!isLand[c]) {
      nearest[c] = c;
      frontier.push(c);
    }
  }
  while (frontier.length) {
    const next = [];
    for (const c of frontier) {
      const j = (c / nx) | 0;
      const i = c - j * nx;
      for (const [di, dj] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const nj = j + dj;
        if (nj < 0 || nj >= ny) continue;
        const ni = (i + di + nx) % nx; // longitude wraps
        const n = nj * nx + ni;
        if (nearest[n] !== -1) continue;
        nearest[n] = nearest[c];
        next.push(n);
      }
    }
    frontier = next;
  }

  const cellCentre = (c) => {
    const j = (c / nx) | 0;
    const i = c - j * nx;
    return [-180 + (i + 0.5) * GRID_DEG, -90 + (j + 0.5) * GRID_DEG];
  };

  return function distanceToWaterKm(lon, lat) {
    const i = Math.min(nx - 1, Math.max(0, Math.floor((lon + 180) / GRID_DEG)));
    const j = Math.min(ny - 1, Math.max(0, Math.floor((lat + 90) / GRID_DEG)));
    const c = j * nx + i;
    if (!isLand[c]) return 0;
    const src = nearest[c];
    return src === -1 ? Infinity : haversineKm([lon, lat], cellCentre(src));
  };
}

// ---------------------------------------------------------------------------
// river stitching
// ---------------------------------------------------------------------------

/**
 * Natural Earth chops a river into many segments that share a name, and mixes in
 * "Lake Centerline" pieces where the course crosses a lake. We rebuild ONE ordered
 * source-to-mouth polyline per name:
 *   1. cluster segment endpoints that are within STITCH_EPS_KM (NE leaves sub-km gaps),
 *   2. treat segments as edges of a small graph,
 *   3. take the LONGEST simple path through that graph — the main stem — and discard
 *      tributaries, distributaries and delta braids that share the name.
 * A name is kept only if the stem is long enough and accounts for most of the segments,
 * so ambiguous names (two unrelated "Colorado"s) and pure deltas fall out on their own.
 */
function longestStem(parts) {
  const segs = parts.filter((p) => p.length > 1);
  if (!segs.length) return null;

  const ends = [];
  segs.forEach((p, i) => {
    ends.push({ i, at: 0, c: p[0] });
    ends.push({ i, at: 1, c: p[p.length - 1] });
  });

  const parent = ends.map((_, i) => i);
  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  for (let i = 0; i < ends.length; i++) {
    for (let j = i + 1; j < ends.length; j++) {
      if (haversineKm(ends[i].c, ends[j].c) <= STITCH_EPS_KM) {
        const a = find(i);
        const b = find(j);
        if (a !== b) parent[b] = a;
      }
    }
  }
  ends.forEach((e, k) => {
    e.node = find(k);
  });

  const edges = segs.map((p, i) => ({
    i,
    a: ends[2 * i].node,
    b: ends[2 * i + 1].node,
    km: lineLengthKm(p),
  }));
  const totalKm = edges.reduce((s, e) => s + e.km, 0);

  const adjacency = new Map();
  for (const e of edges) {
    for (const n of [e.a, e.b]) {
      if (!adjacency.has(n)) adjacency.set(n, []);
      adjacency.get(n).push(e);
    }
  }

  // Exhaustive DFS is fine: the largest name group in NE 50m has ~16 segments.
  const used = new Array(edges.length).fill(false);
  let best = { km: -1, path: [] };
  let steps = 0;
  const STEP_LIMIT = 500000;
  const dfs = (node, km, path) => {
    if (++steps > STEP_LIMIT) return;
    if (km > best.km) best = { km, path: path.slice() };
    for (const e of adjacency.get(node) ?? []) {
      if (used[e.i]) continue;
      used[e.i] = true;
      path.push({ e, from: node });
      dfs(e.a === node ? e.b : e.a, km + e.km, path);
      path.pop();
      used[e.i] = false;
    }
  };
  for (const node of adjacency.keys()) dfs(node, 0, []);

  let line = [];
  for (const { e, from } of best.path) {
    let pts = segs[e.i];
    if (ends[2 * e.i].node !== from || ends[2 * e.i].at !== 0) {
      if (ends[2 * e.i + 1].node === from) pts = pts.slice().reverse();
    }
    if (line.length) pts = pts.slice(1);
    line = line.concat(pts);
  }
  return { line, km: best.km, totalKm, segments: segs.length, usedSegments: best.path.length };
}

// ---------------------------------------------------------------------------
// output helpers
// ---------------------------------------------------------------------------

const emitted = [];

function emit(filename, value, sourceUrl, licence, featureCount) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  const file = path.join(OUT, filename);
  fs.writeFileSync(file, text);
  emitted.push({
    file: filename,
    bytes: Buffer.byteLength(text),
    features: featureCount,
    source: sourceUrl,
    licence,
    sha256: createHash('sha256').update(text).digest('hex'),
  });
  return text;
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

async function main() {
  fs.mkdirSync(CACHE, { recursive: true });
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(CACHE, '.gitignore'), '*\n'); // raw downloads stay out of git

  log('\n== sources');
  const raw = {};
  for (const [key, src] of Object.entries(SOURCES)) raw[key] = await fetchCached(src);

  const notes = { unjoined: [], capitalIssues: [], riversDropped: [], mouthChecks: [] };

  // -- 1/2. countries topologies (arcs untouched, `land` split out) ---------
  log('\n== countries');
  const countries50 = subsetTopology(raw.countries50, ['countries']);
  const countries110 = subsetTopology(raw.countries110, ['countries']);
  const geoms50 = countries50.objects.countries.geometries;
  emit(
    'countries-50m.topo.json',
    countries50,
    SOURCES.countries50.url,
    SOURCES.countries50.licence,
    geoms50.length,
  );
  emit(
    'countries-110m.topo.json',
    countries110,
    SOURCES.countries110.url,
    SOURCES.countries110.licence,
    countries110.objects.countries.geometries.length,
  );
  log(`  countries-50m  ${geoms50.length} geometries, ${countries50.arcs.length} arcs`);
  log(
    `  countries-110m ${countries110.objects.countries.geometries.length} geometries, ${countries110.arcs.length} arcs`,
  );

  // -- 3. land only (no political boundaries at all) ------------------------
  const land50 = subsetTopology(raw.countries50, ['land']);
  emit('land-50m.topo.json', land50, SOURCES.countries50.url, SOURCES.countries50.licence, 1);
  log(`  land-50m       ${land50.arcs.length} coastline arcs`);

  // -- 4. country-meta: numeric topo id -> ISO codes, region, bbox, area ----
  log('\n== country metadata');
  const arcs50 = decodeArcs(countries50);
  const neByNumeric = new Map();
  const neByAdm0 = new Map();
  const neByName = new Map();
  for (const f of raw.neAdmin0.features) {
    const p = f.properties;
    // ISO_*_EH are the "de facto" variants; plain ISO_A3/ISO_N3 are -99 for France,
    // Norway and a few others because of dependency-handling in Natural Earth.
    const iso3 = p.ISO_A3_EH && p.ISO_A3_EH !== '-99' ? p.ISO_A3_EH : p.ADM0_A3;
    const iso2 = p.ISO_A2_EH && p.ISO_A2_EH !== '-99' ? p.ISO_A2_EH : null;
    const n3 = p.ISO_N3_EH && p.ISO_N3_EH !== '-99' ? p.ISO_N3_EH : p.ISO_N3;
    const rec = {
      iso3,
      iso2,
      adm0a3: p.ADM0_A3,
      name: p.NAME_EN || p.NAME,
      continent: p.CONTINENT,
      region: p.SUBREGION || p.REGION_UN,
      labelPoint:
        Number.isFinite(p.LABEL_X) && Number.isFinite(p.LABEL_Y) ? [p.LABEL_X, p.LABEL_Y] : null,
    };
    if (n3 && String(n3) !== '-99') {
      const key = String(Number(n3)).padStart(3, '0');
      if (!neByNumeric.has(key)) neByNumeric.set(key, rec);
    }
    if (!neByAdm0.has(p.ADM0_A3)) neByAdm0.set(p.ADM0_A3, rec);
    if (!neByName.has(rec.name)) neByName.set(rec.name, rec);
    if (p.NAME && !neByName.has(p.NAME)) neByName.set(p.NAME, rec);
  }

  const meta = {};
  const shapeById = new Map(); // id -> decoded polygons, reused for river/country tests
  let joined = 0;
  for (const g of geoms50) {
    const polys = polygonsOf(g, arcs50);
    const waName = g.properties?.name;
    const id = g.id === undefined || g.id === null ? null : String(g.id).padStart(3, '0');
    if (id === null) {
      notes.unjoined.push(`${waName} (no ISO numeric id in world-atlas)`);
      continue;
    }
    if (shapeById.has(id)) shapeById.get(id).push(...polys);
    else shapeById.set(id, polys);

    const ne = neByNumeric.get(id) ?? (waName ? neByName.get(waName) : undefined);
    if (!ne) {
      notes.unjoined.push(`${id} ${waName}`);
      continue;
    }
    joined++;
    if (meta[id]) continue; // world-atlas can list a country as two geometries
    meta[id] = { iso3: ne.iso3, iso2: ne.iso2, name: waName || ne.name, continent: ne.continent, region: ne.region };
  }
  // bbox / area / centroid need every geometry of the country, so finish in a 2nd pass.
  for (const [id, polys] of shapeById) {
    if (!meta[id]) continue;
    const lons = [];
    let minLat = Infinity;
    let maxLat = -Infinity;
    let largest = null;
    let largestArea = -1;
    for (const rings of polys) {
      for (const p of rings[0]) {
        lons.push(p[0]);
        if (p[1] < minLat) minLat = p[1];
        if (p[1] > maxLat) maxLat = p[1];
      }
      const a = Math.abs(sphericalRingAreaKm2(rings[0]));
      if (a > largestArea) {
        largestArea = a;
        largest = rings[0];
      }
    }
    const [minLon, maxLon] = lonExtent(lons);
    const ne = neByNumeric.get(id);
    const centroid = ne?.labelPoint ?? ringCentroid(largest);
    meta[id].bbox = [minLon, minLat, maxLon, maxLat].map((v) => round(v, 4));
    meta[id].areaKm2 = Math.round(polygonsAreaKm2(polys));
    meta[id].centroid = [round(centroid[0], 4), round(centroid[1], 4)];
  }
  const metaCount = Object.keys(meta).length;
  emit(
    'country-meta.json',
    meta,
    SOURCES.neAdmin0.url,
    `${LICENCE_NE} joined to ${LICENCE_WA}`,
    metaCount,
  );
  log(
    `  joined ${joined}/${geoms50.length} geometries -> ${metaCount} countries ` +
      `(${((joined / geoms50.length) * 100).toFixed(1)}%)`,
  );
  if (notes.unjoined.length) log(`  unjoined: ${notes.unjoined.join(', ')}`);

  // -- 5. rivers ------------------------------------------------------------
  log('\n== rivers');
  const groups = new Map();
  for (const f of raw.neRivers.features) {
    const p = f.properties;
    if (p.featurecla !== 'River' && p.featurecla !== 'Lake Centerline') continue;
    const name = p.name_en || p.name;
    if (!name) continue;
    if (!groups.has(name)) groups.set(name, { parts: [], props: null });
    const grp = groups.get(name);
    if (p.featurecla === 'River' && !grp.props) grp.props = p;
    const parts =
      f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.coordinates;
    for (const part of parts) if (part.length > 1) grp.parts.push(part);
  }

  const rivers = [];
  for (const [name, grp] of groups) {
    if (!grp.props) continue; // lake-centerline-only names are not rivers
    const stem = longestStem(grp.parts);
    if (!stem || stem.line.length < 8) {
      notes.riversDropped.push([name, 'too few vertices']);
      continue;
    }
    if (stem.km < MIN_RIVER_KM) {
      notes.riversDropped.push([name, `only ${Math.round(stem.km)} km`]);
      continue;
    }
    const coverage = stem.km / stem.totalKm;
    if (coverage < MIN_STEM_COVERAGE) {
      notes.riversDropped.push([name, `stem is only ${(coverage * 100).toFixed(0)}% of segments`]);
      continue;
    }
    rivers.push({
      name,
      featurecla: grp.props.featurecla,
      scalerank: grp.props.scalerank ?? null,
      line: stem.line.map((p) => [round(p[0], RIVER_DECIMALS), round(p[1], RIVER_DECIMALS)]),
      km: stem.km,
    });
  }
  rivers.sort((a, b) => b.km - a.km || a.name.localeCompare(b.name));

  // Deterministic ids so re-runs (and saved rounds) stay stable.
  const slug = (s) =>
    s
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
  const seen = new Map();
  for (const r of rivers) {
    let id = slug(r.name) || 'river';
    const n = (seen.get(id) ?? 0) + 1;
    seen.set(id, n);
    r.id = n === 1 ? id : `${id}-${n}`;
  }

  // -- 6. orient each river source -> mouth, then emit geometry + index -----
  const landPolys = polygonsOf(land50.objects.land.geometries[0], decodeArcs(land50));
  const distanceToWaterKm = buildWaterDistanceField(landPolys);

  const countryShapes = [];
  for (const [id, polys] of shapeById) {
    if (!meta[id]) continue;
    for (const rings of polys) {
      countryShapes.push({ iso3: meta[id].iso3, rings, bbox: bboxOf(rings[0]) });
    }
  }
  const iso3At = (lon, lat) => {
    for (const s of countryShapes) {
      if (lon < s.bbox[0] || lon > s.bbox[2] || lat < s.bbox[1] || lat > s.bbox[3]) continue;
      if (pointInPolygon([lon, lat], s.rings)) return s.iso3;
    }
    return null;
  };

  for (const r of rivers) {
    const dStart = distanceToWaterKm(r.line[0][0], r.line[0][1]);
    const last = r.line[r.line.length - 1];
    const dEnd = distanceToWaterKm(last[0], last[1]);
    // The stitcher's direction is arbitrary; store every river source -> mouth.
    if (dStart < dEnd) r.line.reverse();
    r.dSource = Math.max(dStart, dEnd);
    r.dMouth = Math.min(dStart, dEnd);
  }

  const riversGeo = {
    type: 'FeatureCollection',
    features: rivers.map((r) => ({
      type: 'Feature',
      id: r.id,
      properties: { name: r.name, featurecla: r.featurecla, scalerank: r.scalerank },
      geometry: { type: 'LineString', coordinates: r.line },
    })),
  };
  emit(
    'rivers-50m.geo.json',
    riversGeo,
    SOURCES.neRivers.url,
    SOURCES.neRivers.licence,
    rivers.length,
  );
  log(`  kept ${rivers.length} rivers, dropped ${notes.riversDropped.length} name groups`);

  const riversIndex = rivers.map((r) => {
    const line = r.line;
    const source = line[0];
    const mouth = line[line.length - 1];

    const iso3s = new Set();
    const samples = Math.min(line.length, 60);
    for (let i = 0; i < samples; i++) {
      const p = line[Math.round((i * (line.length - 1)) / (samples - 1))];
      const iso3 = iso3At(p[0], p[1]);
      if (iso3) iso3s.add(iso3);
    }
    notes.mouthChecks.push({
      name: r.name,
      dSource: r.dSource,
      dMouth: r.dMouth,
      mouthIso3: iso3At(mouth[0], mouth[1]),
    });
    return {
      id: r.id,
      name: r.name,
      lengthKm: round(r.km, 1),
      bbox: bboxOf(line).map((v) => round(v, 4)),
      sourceLonLat: source,
      mouthLonLat: mouth,
      countries: [...iso3s].sort(),
    };
  });
  emit(
    'rivers-index.json',
    riversIndex,
    SOURCES.neRivers.url,
    SOURCES.neRivers.licence,
    riversIndex.length,
  );
  const noCountry = riversIndex.filter((r) => r.countries.length === 0).length;
  log(`  rivers-index: ${riversIndex.length} entries, ${noCountry} with no country match`);

  // -- 7. capitals ----------------------------------------------------------
  log('\n== capitals');
  const capsRaw = raw.nePlaces.features.filter(
    (f) =>
      f.properties.adm0cap === 1 ||
      String(f.properties.featurecla ?? '').includes('Admin-0 capital'),
  );
  const byCountry = new Map();
  for (const f of capsRaw) {
    const p = f.properties;
    const ne = neByAdm0.get(p.adm0_a3) ?? neByAdm0.get(p.sov_a3);
    const iso3 = ne?.iso3 ?? p.adm0_a3;
    const cand = {
      name: p.name,
      iso3,
      countryName: ne?.name ?? p.adm0name,
      lon: round(f.geometry.coordinates[0], 4),
      lat: round(f.geometry.coordinates[1], 4),
      population: p.pop_max ?? p.pop_min ?? 0,
      // capalt=1 marks a secondary seat of government (Cape Town, Sucre, Dodoma...).
      primary: p.capalt === 0 || p.capalt === null,
    };
    const list = byCountry.get(iso3) ?? [];
    list.push(cand);
    byCountry.set(iso3, list);
  }
  const capitals = [];
  for (const [iso3, list] of byCountry) {
    if (list.length > 1) {
      notes.capitalIssues.push(
        `${iso3}: ${list.length} candidates (${list.map((c) => c.name).join(', ')})`,
      );
    }
    list.sort(
      (a, b) => Number(b.primary) - Number(a.primary) || b.population - a.population ||
        a.name.localeCompare(b.name),
    );
    const c = list[0];
    capitals.push({ name: c.name, iso3, countryName: c.countryName, lon: c.lon, lat: c.lat, population: c.population });
  }
  capitals.sort((a, b) => a.iso3.localeCompare(b.iso3));
  const metaIso3 = new Set(Object.values(meta).map((m) => m.iso3));
  const capIso3 = new Set(capitals.map((c) => c.iso3));
  const missingCapital = [...metaIso3].filter((i) => !capIso3.has(i));

  emit(
    'capitals.geo.json',
    {
      type: 'FeatureCollection',
      features: capitals.map((c) => ({
        type: 'Feature',
        id: c.iso3,
        properties: {
          name: c.name,
          iso3: c.iso3,
          countryName: c.countryName,
          population: c.population,
        },
        geometry: { type: 'Point', coordinates: [c.lon, c.lat] },
      })),
    },
    SOURCES.nePlaces.url,
    SOURCES.nePlaces.licence,
    capitals.length,
  );
  log(`  ${capitals.length} capitals, ${notes.capitalIssues.length} countries had >1 candidate`);
  log(`  ${missingCapital.length} mapped countries have no capital in NE`);

  // -- 8. manifest + README -------------------------------------------------
  const manifest = {
    generatedBy: 'scripts/fetch-data.mjs',
    generator: 'Cartographer data build',
    files: emitted
      .slice()
      .sort((a, b) => a.file.localeCompare(b.file))
      .map((e) => ({
        file: e.file,
        bytes: e.bytes,
        features: e.features,
        source: e.source,
        licence: e.licence,
        sha256: e.sha256,
      })),
  };
  const manifestText = JSON.stringify(manifest, null, 2) + '\n';
  fs.writeFileSync(path.join(OUT, 'manifest.json'), manifestText);

  writeReadme(manifest);

  // -- summary --------------------------------------------------------------
  const rows = manifest.files.map((f) => [f.file, String(f.features), (f.bytes / 1024).toFixed(1)]);
  rows.push([
    'manifest.json',
    String(manifest.files.length),
    (Buffer.byteLength(manifestText) / 1024).toFixed(1),
  ]);
  const totalKb = rows.reduce((s, r) => s + Number(r[2]), 0);
  rows.push(['TOTAL', '', totalKb.toFixed(1)]);
  const head = ['file', 'features', 'KB'];
  const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (cells) =>
    '  ' + cells.map((c, i) => (i === 0 ? c.padEnd(w[i]) : c.padStart(w[i]))).join('  ');
  log('\n== output');
  log(line(head));
  log('  ' + w.map((n) => '-'.repeat(n)).join('  '));
  for (const r of rows) log(line(r));
  log(`\n  total ${(totalKb / 1024).toFixed(2)} MB in public/data`);

  // -- diagnostics ----------------------------------------------------------
  log('\n== checks');
  log('  river           length  source (km to water)   ->  mouth (km to water)  in');
  for (const name of ['Nile', 'Amazonas', 'Danube', 'Mississippi', 'Volga', 'Congo', 'Ganges']) {
    const idx = riversIndex.find((r) => r.name === name);
    const chk = notes.mouthChecks.find((c) => c.name === name);
    if (!idx) {
      log(`  ${name.padEnd(14)} not in kept set`);
      continue;
    }
    log(
      `  ${name.padEnd(14)}${String(Math.round(idx.lengthKm)).padStart(5)} km  ` +
        `${fmtPt(idx.sourceLonLat).padStart(14)} (${chk.dSource.toFixed(0).padStart(4)})  ->  ` +
        `${fmtPt(idx.mouthLonLat).padStart(14)} (${chk.dMouth.toFixed(0).padStart(4)})  ` +
        `${chk.mouthIso3 ?? '--'}`,
    );
  }
  const decisive = notes.mouthChecks.filter((c) => c.dSource - c.dMouth >= 40).length;
  log(
    `  source/mouth decided by a >=40 km margin for ${decisive}/${riversIndex.length} rivers ` +
      `(${((decisive / riversIndex.length) * 100).toFixed(0)}%)`,
  );
  if (notes.capitalIssues.length)
    log(`  multi-capital countries resolved: ${notes.capitalIssues.length}`);
  if (missingCapital.length)
    log(`  no NE capital for ${missingCapital.length} mapped entries (dependencies/territories)`);

  return { notes, riversIndex, capitals, meta, manifest };
}

const fmtPt = (p) => `${p[0].toFixed(2)},${p[1].toFixed(2)}`;

function writeReadme(manifest) {
  const rows = manifest.files
    .map((f) => `| \`${f.file}\` | ${f.features} | ${(f.bytes / 1024).toFixed(1)} KB |`)
    .join('\n');
  const text = `# public/data — vendored geodata

Generated by \`node scripts/fetch-data.mjs\` (\`npm run fetch:data\`). **These files are
committed on purpose.** SPEC.md section 2 requires the game to run offline after install,
so nothing here is fetched from a third party at runtime. Re-running the script is
idempotent and reproduces byte-identical files, so a regeneration shows up as an empty
diff unless a source actually changed.

| file | features | size |
| --- | ---: | ---: |
${rows}

\`manifest.json\` records the source URL, licence, byte size, feature count and sha256 of
every file above.

## Provenance and licence

All geometry originates from **Natural Earth**, which is in the **public domain**
(https://www.naturalearthdata.com/about/terms-of-use/) — no attribution is required,
though it is given here gladly.

- \`countries-*.topo.json\`, \`land-50m.topo.json\` — repackaged from
  [world-atlas](https://github.com/topojson/world-atlas) (ISC-licensed build scripts over
  public-domain Natural Earth admin-0 data). Kept as TopoJSON with **shared arcs intact**:
  the border game mode extracts the boundary between two countries with
  \`topojson.mesh()\`, which only works while neighbouring polygons reference the same arc.
- \`country-meta.json\` — Natural Earth \`ne_50m_admin_0_countries\` joined to the
  world-atlas numeric ids, plus bbox/area/centroid computed from the 50m geometry.
- \`rivers-50m.geo.json\`, \`rivers-index.json\` — Natural Earth
  \`ne_50m_rivers_lake_centerlines\`, with the segments that share a river name stitched
  into a single ordered source-to-mouth polyline.
- \`capitals.geo.json\` — Natural Earth \`ne_10m_populated_places_simple\`, filtered to
  national capitals, one per country.

Raw downloads are cached in \`scripts/.cache/\` and are git-ignored.
`;
  fs.writeFileSync(path.join(OUT, 'README.md'), text);
}

main().catch((err) => {
  console.error('\nfetch-data failed:', err);
  process.exit(1);
});
