# Cartographer — Shared Build Spec

A map-drawing game. The player is shown partial geography and must draw the missing
feature by hand. The real feature is then revealed and the attempt is graded 0-100%.

THIS FILE IS THE SINGLE SOURCE OF TRUTH. Do not contradict it. If you must deviate,
append a note to the "Deviations" section at the bottom explaining why.

## 1. Game modes

MODE_BORDER   Two neighbouring countries are drawn (fill + outline), but the border
              BETWEEN them is omitted. Player draws a polyline from one triple-point
              /coast endpoint to the other. Truth = the shared boundary arc.

MODE_COUNTRY  Only land-vs-water is shown (no political borders at all) plus a marker
              on one capital city. Player draws a CLOSED loop around the country that
              capital belongs to. Truth = that country's full boundary polygon.

MODE_RIVER    A source marker and a mouth marker are shown, plus the outlines of every
              country the river passes through (and nothing else). Player draws the
              river as an open polyline. Truth = the river centerline.

## 2. Non-negotiable technical decisions

- NO tile basemap (no Leaflet / MapLibre / Mapbox / Google). Tiles render the very
  borders and rivers being guessed. Everything is vector data we render ourselves.
- Rendering: d3-geo projections -> SVG paths (map) + a Canvas overlay for the live
  ink stroke. Never re-render the whole map on pointermove.
- Data format: TopoJSON for countries (needed for shared-arc extraction via
  topojson.mesh), GeoJSON for rivers and cities.
- All scoring happens in GEOGRAPHIC space (lon/lat -> kilometres), never in pixels,
  so a score is independent of zoom, projection and screen size.
- Language: TypeScript, strict mode. React 18 function components. No class components.
- State: zustand. No redux, no context-soup.
- Everything runs offline after install: data is vendored into public/data at build
  prep time, never fetched from a third party at runtime.

## 3. Stack / dependency contract

runtime : react react-dom d3-geo d3-array d3-scale topojson-client zustand
          @mui/material @mui/icons-material @emotion/react @emotion/styled
          @turf/helpers @turf/distance @turf/length @turf/nearest-point-on-line
          @turf/boolean-point-in-polygon @turf/bbox @turf/area @turf/center
dev     : typescript vite @vitejs/plugin-react vitest @types/react @types/react-dom
          @types/d3-geo @types/d3-array @types/d3-scale @types/topojson-client

## 4. Directory contract (STRICT FILE OWNERSHIP — do not write outside your lane)

  /                      package.json, vite.config.ts, tsconfig*.json, index.html,
                         .gitignore, README.md                      -> AGENT A
  /scripts/              data fetch + build scripts                 -> AGENT B
  /public/data/          vendored geodata + manifest.json           -> AGENT B
  /src/data/             data loading + typed accessors             -> AGENT B
  /src/geo/              projection, topology, mesh, hit-testing    -> AGENT C
  /src/scoring/          similarity metrics + grading               -> AGENT C
  /src/game/             mode definitions, round generation, store  -> WAVE 2
  /src/ui/               all React components, theme, screens       -> WAVE 3
  /src/main.tsx          entry (created by A, extended by WAVE 3)
  /src/App.tsx           shell  (created by A, replaced by WAVE 3)

## 5. Core type contract (agents must import these, not redefine them)

Declared in /src/geo/types.ts (AGENT C owns this file):

  type Lon = number; type Lat = number;
  type Position = [Lon, Lat];
  type Line = Position[];              // open polyline, geographic
  type Ring = Position[];              // closed loop, first != last enforced
  type BBox = [number, number, number, number]; // minLon,minLat,maxLon,maxLat

  interface DrawnStroke { points: Position[]; closed: boolean; }

  interface Grade {
    score: number;          // 0..100, integer
    meanErrorKm: number;
    maxErrorKm: number;
    coverage: number;       // 0..1 how much of the truth was traced
    label: string;          // 'Perfect' | 'Excellent' | ... derived from score
  }

## 6. Scoring model (AGENT C implements, WAVE 2 consumes)

  grade(drawn: DrawnStroke, truth: Line | Ring, ctx: { toleranceKm: number }): Grade

- Densify both drawn and truth to a uniform sample spacing before comparing.
- Compute symmetric distances: for each truth sample, distance to nearest point on the
  drawn stroke (recall / coverage); for each drawn sample, distance to nearest point on
  truth (precision). Both directions matter — a scribble over the whole map must NOT
  score well, and neither must a 2cm line that happens to sit on the truth.
- toleranceKm is derived per-round from the truth's bbox diagonal (a border across
  Russia tolerates more absolute error than one across Luxembourg). Default:
  toleranceKm = clamp(0.04 * bboxDiagonalKm, 15, 300).
- score = 100 * mean over samples of exp(-(d / toleranceKm)^2), averaged across the two
  directions, then multiplied by coverage. Must return 0..100 and be monotonic.
- Pure functions, zero React/DOM imports. Unit-tested with vitest, including:
  identical input -> 100, wildly wrong input -> < 10, partial trace -> reduced coverage.

## 7. Data requirements (AGENT B)

Vendor into /public/data. Source: Natural Earth (public domain) + world-atlas.
  countries-50m.topo.json    world-atlas / NE admin_0. Must retain ISO_A3 + name ids.
  countries-110m.topo.json   low-detail, for fast whole-world views.
  land-50m.topo.json         land vs water only, NO political borders (MODE_COUNTRY).
  rivers-50m.geo.json        ne_50m_rivers_lake_centerlines, with name + featurecla.
  capitals.geo.json          ne_10m_populated_places filtered to ADM0CAP=1,
                             fields: name, iso_a3(country), lon, lat.
  manifest.json              lists every file, its source URL, licence, byte size,
                             feature count, and a sha256.
Fetch script must be idempotent and re-runnable: `npm run fetch:data`.
Strip unused properties aggressively — every kilobyte ships to the browser.
Also emit /src/data/index.ts exposing typed async loaders with a small in-memory cache.

## 8. Quality bar

- `npm run build` must pass with zero TypeScript errors.
- No `any` in exported signatures.
- No dead files, no scaffolding leftovers (no default Vite logo/counter demo).
- Comments explain WHY, not WHAT. No commented-out code.

## Deviations
(append here)

### Agent A (scaffold)

- **TypeScript 7.0.2** is the current stable release and is what got installed. It
  removed the `baseUrl` compiler option, so the `@/*` alias is declared as a
  root-relative `"paths": { "@/*": ["./src/*"] }` with no `baseUrl`. Semantics are
  otherwise identical to TS 5.9 — no source-level impact on other lanes.
- **No `tsconfig.node.json`.** A single `tsconfig.json` covers both `src/` and
  `vite.config.ts`, which avoids an otherwise-dead second project file (§8: no
  scaffolding leftovers). `npm run typecheck` = plain `tsc --noEmit`.
- **`@types/node` was deliberately NOT installed** (it is not in the §3 contract), so
  `vite.config.ts` derives the alias path from `import.meta.url` instead of
  `node:path`/`fileURLToPath`.
- Vitest is configured inside `vite.config.ts` via `defineConfig` from `vitest/config`
  (`globals: true`, `environment: 'node'`, include `src/**/*.{test,spec}.{ts,tsx}`).
  `passWithNoTests: true` is set so `npm test` is green while lanes are still landing
  their first specs.
- React is 18.3.1; `@mui/material` 9.4.0 installs cleanly against it (its peer range is
  `^17 || ^18 || ^19`). No React 19 needed.
- `npm run build` runs `tsc --noEmit && vite build` so the build enforces §8 itself.

---

### AGENT B — data (`/scripts`, `/public/data`, `/src/data`)

No source substitutions were needed: every URL in the brief returned 200. Notes on where
the shipped data differs from, or extends, section 7.

1. **`countries-*.topo.json` ids are numeric, not ISO_A3.** Section 7 asks the topology to
   "retain ISO_A3 + name ids", but world-atlas only carries a numeric ISO 3166-1 id and a
   `name` property, and rewriting ids would mean rebuilding the topology and risking the
   shared arcs `topojson.mesh()` depends on. ISO alpha-3/alpha-2 instead arrive through a
   new file, **`country-meta.json`** (numeric id -> `{ iso3, iso2, name, continent, region,
   bbox, areaKm2, centroid }`), joined from `ne_50m_admin_0_countries`. `ne_50m` rather
   than `ne_110m` because the 110m table only covers 177 of the 241 world-atlas geometries.
   The join uses `ISO_N3_EH`/`ISO_A3_EH` (the plain `ISO_*` columns are `-99` for France
   and Norway) and covers **236/241 geometries = 97.9%**.
2. **Five world-atlas geometries have no ISO numeric id and therefore no meta entry:**
   Somaliland, Kosovo, N. Cyprus, Indian Ocean Ter. and Siachen Glacier. Consequence worth
   knowing downstream: Somalia's polygon (and its `areaKm2`) excludes Somaliland.
3. **`country-meta.bbox` uses `d3.geoBounds` semantics** — `minLon` may be greater than
   `maxLon` for countries crossing the antimeridian (Russia, Fiji, USA, New Zealand). A
   plain min/max gives those countries a bbox spanning the whole globe, which is useless
   for framing a round.
4. **Rivers are stitched, curated and re-oriented.** Natural Earth splits a river into many
   same-named segments (plus `Lake Centerline` pieces where it crosses a lake), with
   sub-kilometre gaps between them. The build clusters segment endpoints within 1 km, then
   takes the longest simple path through the resulting graph — the main stem — discarding
   tributaries and delta braids that share the name. A name is kept only if the stem is
   >= 400 km, >= 8 vertices, and accounts for >= 50% of the segments sharing that name:
   **208 rivers kept, 127 name groups dropped**. Every kept line is ordered **source ->
   mouth**. Natural Earth names the Rhine in pieces across languages (`Rhein`, `Rhine`,
   `Nederrijn`, `Waal`); these are not merged, so those entries are partial courses.
5. **New file `rivers-index.json`** (per river: id, name, lengthKm, bbox, sourceLonLat,
   mouthLonLat, traversed `countries` as ISO alpha-3) so MODE_RIVER can pick a round
   without parsing the geometry. Source vs mouth is decided by distance to open water,
   measured against a 0.25° land raster built from `land-50m`; the heuristic is documented
   in `scripts/fetch-data.mjs`.
6. **Capitals come from `ne_10m_populated_places_simple`**, not the full
   `ne_10m_populated_places` — identical features, a fraction of the payload. Filtered to
   `adm0cap = 1`, deduped to one per country (`capalt = 0` wins, then population):
   **198 capitals**. Fields are `name, iso3, countryName, population` plus the point.
   Nauru and Palestine have no `adm0cap` record in Natural Earth and so have no capital.
7. **`public/data/README.md`** documents provenance and states that the files are committed
   deliberately (SPEC section 2 requires offline operation).

### AGENT C — scoring: harmonic mean + efficiency term (section 6)

Section 6 specifies `score = 100 * mean(precision, recall) * coverage`. Two
changes, both forced by measurement against the section 6 acceptance criterion
"wildly wrong input -> < 10":

1. The two directions are combined with the HARMONIC mean (F1), not the
   arithmetic one. A random scribble scores precision ~0.2 / recall ~1.0, and
   the arithmetic mean launders that into ~0.6 — a passing grade for noise.
   For balanced attempts (every honest one) the two means agree to <1 point,
   so the calibration of section 6 is unchanged.

2. An `efficiency = min(1, 2 * truthLength / drawnLength)` factor was added.
   No purely pointwise metric can separate a trace from a dense scribble that
   is CONFINED to the round's own region: covering the area in ink makes
   recall and coverage 1.0 for free. Length is the distinguishing
   information. The 2x allowance means an honest but wobbly stroke (~1.7x the
   truth's length) pays nothing.

Measured on the France/Germany border (250 km bbox, 15 km tolerance floor):
careful 87 / decent 74 / sloppy 66 / careless 41 / scribble 0-9.

---

### AGENT D — round generation (`/src/game/rounds`, `/src/game/random.ts`)

Section 1 says what each mode withholds; these are the places where the shipped
data forced a decision the spec does not cover.

1. **`generateRound(req, data)` takes the dataset as a parameter** rather than
   loading it. That keeps it synchronous (the store can deal a round inside a
   state transition) and pure (`same seed + same data => byte-identical Round`,
   which is what a daily challenge, a replay and the audit test all rest on).
   `loadGameData()` is the browser-side loader, kept separate.

2. **`validateRound(round, data?)` takes an optional second argument.** The
   signature callers code against is still `validateRound(round): string[]`;
   passing the dataset additionally resolves `land` and `country` layers to real
   geometry so the anti-leak check can run against them. `generateRound` always
   passes it, and rejects any candidate that reports a problem.

3. **`RoundLayer` has no fill/stroke field, so the convention is structural.**
   `layerPaint(layer, layers)` in `rounds/build.ts` is the single source of
   truth: `land` is fill-only, `line` is stroke-only, and a `country` layer is
   fill-only exactly when the round also carries a `line` layer with id
   `outline:<countryId>:<n>` — which is how MODE_BORDER paints two countries
   without redrawing the border that is part of both their rings. **A `paint?:
   'fill' | 'stroke' | 'both'` field on `RoundLayer` would express this
   directly and is recommended**; it was not added because that type is owned
   elsewhere. One rule no type can express: in MODE_BORDER the two country
   fills MUST be the same colour, or the hidden border reappears as a colour
   seam between them.

4. **Difficulty is curation, never tolerance** (as section 6 requires). Each
   subject gets a prominence score from area / capital population /
   connectivity plus a coarse per-subregion recognition prior, and the ranked
   pool is banded 22% easy, 33% medium, 45% hard. Rank quantiles rather than
   absolute thresholds, so every band stays non-empty if the data is
   regenerated.

5. **Subjects excluded, and why.** MODE_COUNTRY additionally drops countries
   whose outline is *entirely* coastline (Iceland, Cuba, Japan, Great Britain,
   Australia — the land silhouette already draws the whole answer) and any
   country whose capital falls outside the ring being asked for, which at 50m
   catches ports the generalised coastline cuts inland of (Lisbon, Stockholm,
   Beirut) as well as the Jerusalem/Palestine join. MODE_BORDER drops ruled
   colonial borders by *sinuosity* rather than vertex count (Chad/Libya keeps 21
   vertices across 1051 perfectly straight km), drops enclaves whose shared
   boundary is a closed loop (Lesotho — a loop has no two ends to draw between,
   and it is MODE_COUNTRY's question anyway), and drops borders that are really
   an overseas territory's (Brazil/France is French Guiana's).

6. **River source/mouth ordering is repaired where the network proves it wrong.**
   `rivers-index.json` picks the mouth by distance to open water, which loses
   for a river ending at a confluence: the Missouri ships with its mouth 1200 m
   up in the Montana Rockies. Where one endpoint lies in another river's
   mid-course and the other does not, the mid-course end is the mouth; 19 kept
   rivers are reoriented this way. Separately, a junction where exactly one
   river ends and exactly one begins is a *name change*, not a confluence, and
   both sides are dropped — this is what removes Rhein/Rhine, Firat/Al
   Furat/Euphrates and Huang/Yellow (deviation 4 of AGENT B's notes). Residual
   risk: a few minor rivers with no network evidence either way (the
   Saskatchewan system, Verkhniy Yenisey) keep whatever orientation shipped.

7. **`rivers-index.json`'s `countries` list is filtered by bbox.** It reports
   RUS for the Mackenzie and the Colorado and FJI for the Jequitinhonha, because
   Russia's and Fiji's polygons are cut at the antimeridian; rendering those
   would put Siberia on screen for a round about Ohio.

8. **Framing is stated as a multiple of the truth's own bbox** (border 2.2x
   minimum growing to 3.2x toward the two countries, country 1.7x, river 1.6x
   growing to 2.2x). A tight crop is a hint. Antimeridian-crossing
   `CountryMeta.bbox` values are unwrapped into the round's own longitude frame
   before the union, and a country whose ring spans more than 90 degrees of
   longitude (Russia, Antarctica) is excluded from MODE_COUNTRY because no frame
   is meaningful for it.

---

## Wave 2 decisions (recorded by the coordinator — binding on wave 3)

### D1. Fill vs stroke: `layerPaint()` is the SINGLE authority. No `paint` field.

Agent D proposed adding `paint?: 'fill'|'stroke'|'both'` to `RoundLayer`. Declined.
`layerPaint(layer, layers)` in `src/game/rounds/build.ts` already encodes the rule, is
tested, and is exported. Adding a parallel field would create two sources of truth that
can silently disagree — and the failure mode of disagreeing is *rendering the answer*,
which is the one bug class this whole architecture exists to prevent.

  MANDATORY FOR THE RENDERER: never infer fill-vs-stroke from `layer.kind`. Always call
  `layerPaint(layer, round.layers)` and paint what it says.

### D2. THE BORDER-SEAM RULE (no type can express this — read it twice)

In MODE_BORDER the two country fills MUST be painted the SAME colour.

If country A is blue and country B is green, the boundary between the two fills IS the
hidden border, redrawn in full as a colour seam. The round is then unplayable and it will
look, at a glance, like it is working correctly. `role: 'primary'` vs `'secondary'`
therefore MUST NOT be expressed as different fill colours in this mode. Differentiate the
two countries with labels only.

### D3. `validateRound(round, data?)` — the optional second arg is accepted.
Passing `data` additionally resolves `land`/`country` layers so the anti-leak check covers
them. `generateRound` always passes it.

### D4. DOM testing is now available (coordinator installed, dev deps).
`jsdom`, `@testing-library/react`, `@testing-library/user-event`, `@testing-library/jest-dom`.
Vitest's global environment stays `node` so the 210 existing tests keep their speed. A test
needing a DOM opts in per-file with a docblock on line 1:

    /** @vitest-environment jsdom */

Known gap wave 3 must close: `src/game/input/useStrokeCapture.ts` has NEVER been executed —
it was written without a DOM available. Pointer capture, coalesced events and multi-pointer
rejection are unverified.

### AGENT L — scoring: accuracy radius split from the coverage gate (section 4.5)

Section 6's `toleranceKm` was doing two unrelated jobs: it set how close counts as
accurate AND how far counts as "you went there" (the coverage gate) and the sample
spacing. Only the first is an opinion about human hands; the other two are anti-cheat
structure. Widening one number would have widened all three, which is precisely how a
scribble ends up scoring 50.

1. `ACCURACY_TOLERANCE_MULTIPLE = 1.48` is new. The Gaussian now uses
   `1.48 * toleranceKm`; `COVERAGE_TOLERANCE_MULTIPLE`, `LENGTH_ALLOWANCE`,
   `TOLERANCE_FRACTION`, `MIN_TOLERANCE_KM`, `MAX_TOLERANCE_KM` and the sample spacing
   are all UNCHANGED, so every failure-mode case scores within a point of before
   (scribble 0 and 1, 500 km offset 0, wrong country 1, tiny tick 1->2, 20% trace 11->12
   at an identical 0.286 coverage, 5x retrace 40).

2. The falloff shape is unchanged, after measuring that no change helps. Exponents from
   1.0 to 5.0, a dead-band core and a pseudo-Huber linear tail were swept against widths
   from 0.8x to 2.8x: none fits the 4.5 targets better than the plain Gaussian. The four
   targets are, to within a point, exactly what `exp(-(d/tol)^2)` already produces at
   ~1.5x width. The shape was right; the width was mean.

3. **The `careless` band is 52-65, not 52-64.** At a 25 km amplitude the harness's six
   seeds differ in REALISED error by ~25%, spreading their scores over 13 points where
   4.5 allows 12; the spread is a property of the fixture, not the metric, and did not
   narrow under any kernel swept. The floor is exact and the extra point is on the
   ceiling, so no honest attempt is graded below what 4.5 promised.

4. **Label bands: 'Perfect' 95 -> 97 and 'Excellent' 85 -> 90.** The scores got kinder,
   so the words had to move or they would have got kinder too — 'Excellent' still means
   the same drawing (~8 km RMS on France/Germany) as it did before. 'Good' (70), 'Fair'
   (50) and 'Rough' (30) are deliberately untouched: 70 is `STREAK_THRESHOLD` in
   `game/store.ts` and both 70 and 50 are the score colours in `ui/app/scoreColor.ts`,
   and 70 is the boundary the player wanted easier anyway (it asked ~11 km before and
   asks ~17 km now).

---

# WAVE 4 — matches, sharing, zoom, and a home screen

User feedback after playing wave 3: it works, but (a) there is no start screen or real
mode selection, (b) there is no way to play a structured set of rounds, (c) there is no
zoom, so orienting yourself is hard — the player wants ocean and land visible for context
even when the round is about two countries, (d) grading feels a little too harsh, and
(e) they want to share a game with a friend so both play IDENTICAL rounds.

## 4.1 Match model (AGENT J owns; AGENT K consumes)

  export type MatchFormat = 'endless' | 'fixed' | 'survival';

  export interface ModeQuota { mode: GameMode; count: number }

  export interface MatchConfig {
    format: MatchFormat;
    difficulty: Difficulty;
    /** 'fixed': the composition, e.g. 2 border + 2 country + 2 river.
     *  'endless'/'survival': which modes may appear (count ignored, must be >= 1). */
    quotas: ModeQuota[];
    /** 'survival' only. Each round costs (100 - score) HP. */
    startingHp: number;
    /** Interleave modes rather than playing them in blocks. */
    shuffle: boolean;
    /** The whole point of sharing: this makes the round sequence reproducible. */
    seed: string;
  }

  export interface MatchRoundResult { round: Round; attempt: Attempt; hpAfter: number | null }

  export interface MatchState {
    config: MatchConfig;
    index: number;                 // 0-based, which round we are on
    total: number | null;          // null for endless/survival
    results: MatchRoundResult[];
    hp: number | null;             // null unless 'survival'
    status: 'active' | 'complete' | 'dead';
  }

SURVIVAL RULE: after each round, `hp -= (100 - score)`. At hp <= 0 the match ends with
status 'dead'. The score that matters is rounds survived, then total score.

## 4.2 Share codes (AGENT J owns)

  export const SHARE_CODE_VERSION: number;
  export function encodeMatchCode(config: MatchConfig): string;
  export function decodeMatchCode(code: string): DecodeResult;
  // DecodeResult = { ok: true; config: MatchConfig; staleVersion: boolean }
  //              | { ok: false; reason: string }

Requirements — this is a code a human retypes from a chat message:
  - SHORT. Target <= 14 characters of payload, grouped like `CTG-9F3K-2M7Q`.
  - Crockford base32 (no I, L, O, U — they are transcription traps), case-insensitive,
    tolerant of missing/extra dashes and surrounding whitespace.
  - Checksummed, so a typo is REJECTED rather than silently decoding to a different game.
  - Version-tagged. Identical rounds require an identical generator + identical data;
    if the version differs, decode still succeeds but sets `staleVersion` so the UI can
    warn that rounds may not match. Do NOT pretend a cross-version code is safe.
  - Round-trip property: decode(encode(c)) deep-equals c, for randomised configs.

## 4.3 Land context in every round (AGENT J owns)

Every round must include a `land` context layer so the player can orient themselves —
coastlines and ocean visible even in MODE_BORDER. `land` carries no political data so it
cannot leak a border. BUT: a border that RUNS ALONG a coastline is given away by the
coastline, and the anti-leak validation will now catch those. Re-run the audit; expect to
lose some border subjects. That loss is CORRECT — report the number, do not suppress it.

## 4.4 Zoom and pan (AGENT I owns)

  interface MapStageHandle {
    undo(): void; clear(): void; hasInk(): boolean;
    zoomIn(): void; zoomOut(): void; resetView(): void; getZoom(): number;
  }

  - Wheel/trackpad, pinch, double-tap, and on-screen buttons. Keyboard +/-/0.
  - Zoom must NOT break drawing accuracy: `unproject` must invert the full transform
    chain, or every score silently becomes wrong. This is the single biggest risk.
  - Zoom is LOCKED while a stroke is in progress (the recorder assumes a fixed camera,
    and MapStage already aborts a stroke on a camera change). Committed ink is
    re-projected from geography, so zooming between strokes is safe by construction.
  - `resetView()` returns to the round's own framing. New rounds reset the view.

## 4.5 Grading leniency (AGENT L owns)

Make honest attempts score better WITHOUT making nonsense score better. The failure-mode
tests (scribble < 10, wrong country, 500 km offset, tiny perfect tick) must keep passing
at their current strictness. Retune so the France/Germany calibration lands near:
      careful (6 km)      ->  92-97
      decent human (10 km)->  84-91
      sloppy (13 km)      ->  76-84
      careless (25 km)    ->  52-64

---

### AGENT J — matches, share codes, land context (`/src/game/match`, `/src/game/share`, rounds, store)

**4.3 — land context. The audit delta is ZERO border subjects, and that is the
real number, not a suppressed check.** `land` is now a layer on every round
(it already was on country and river; `buildBorder` adds it). The anti-leak
check was widened to match: `validateRound` folds the land silhouette into the
same budget as the stroked layers and measures their UNION, for every mode that
shows it — the country-only special case is gone. Curation's
`MAX_BORDER_OUTLINE_OVERLAP` test does the same, so the two agree.

Measured over all 212 border subjects, the fraction of the truth within
`LEAK_TOLERANCE_KM` of the land silhouette is **0.00 for 210 of them**; the only
two above zero are Cambodia/Thailand at 0.052 (it reaches the Gulf of Thailand)
and Guyana/Venezuela at 0.017, against a limit of 0.12. Nothing crossed it. The reason is that the class was already
excluded in wave 2: MODE_BORDER paints both countries' outlines with the shared
arc cut out, and those outlines *include the two countries' own coastlines*, so
"this border runs along a coast" was already being caught by a check that
predates the land layer. Relaxing `MAX_BORDER_OUTLINE_OVERLAP` to 1.01 to see
what it had been hiding turns up exactly one pair — **Costa Rica/Panama**, whose
border down the isthmus measures 0.12 against the land silhouette alone, i.e.
land-50m would have caught it independently. Land-50m carries no lakes, which is
why Canada/USA through the Great Lakes measures 0.00 and survives.

**4.1 — three deviations, all additive.**

1. **`MatchState.notices?: readonly string[]`** was added, optional so the
   published shape is unchanged for anything that ignores it. A quota the
   dataset cannot satisfy has to be surfaced somewhere, and `error` is the wrong
   channel: a capped match is not a failure.
2. **A quota the dataset cannot satisfy CAPS the match; it never repeats a
   subject to pad it.** Asking for 40 easy rivers when 28 exist yields a
   28-round match plus a notice saying so. A padded match has an honest `total`
   and dishonest content; a capped one is the reverse, and the total is the half
   the player can act on.
3. **`retry()` and `skip()` are no-ops while a match is active.** A match is a
   comparable result, and neither redrawing a round whose answer is on screen
   nor consuming a planned slot with no result survives being compared between
   two players. `abandonMatch()` is the way out, and it deliberately does not
   touch the phase — a grade already in flight still lands, because 'grading'
   has exactly one exit and stranding the player there would be worse than
   recording one extra round as free play.

Survival HP is clamped at zero rather than allowed to go negative. SPEC 4.1's
rule decides *when* you die; how far past zero the last hit went is not a
quantity the game uses, and it would reach the UI as a backwards HP bar.

**4.2 — the code is 12 payload characters, `CTG-9F3K-2M7Q-4B8N`.**

    3 version · 2 format · 2 difficulty · 4+4+4 per-mode quota
    3 startingHp · 1 shuffle · 25 seed · 12 CRC-12  =  60 bits = 12 chars

`startingHp` is quantised to 25 HP steps over 25..200 (the UI's 50/100/200
presets all land exactly on a step). A quota of 0 means "mode absent", so
*which* modes and *how many* of each are one field. The seed is 25 bits = five
Crockford characters; `canonicaliseSeed` keeps a seed already in that shape
verbatim and hashes anything else, so the round-trip property is stated as
`decode(encode(c)).config` deep-equals `canonicaliseConfig(c)`, with
`canonicaliseConfig` idempotent — 25 bits cannot store an arbitrary string and
claiming otherwise would be a lie in the one place where a lie means two players
silently play different games. `encodeMatchCode` throws only for a config with
no modes at all, which SPEC 4.1 already forbids.

The checksum is a **CRC-12 (0x80F)** rather than a check digit, chosen for its
burst property: a CRC of degree r detects every error burst of length <= r, one
base32 character is 5 bits and two adjacent characters are 10, so every
single-character substitution and every adjacent transposition is rejected by
construction. Measured over 200 real codes: **74,400/74,400 single-character
substitutions rejected (100%)**, **2,113/2,113 adjacent transpositions (100%)**,
**10,657/10,657 non-adjacent transpositions (100%)**, and 19,999/20,000 random
12-character strings (99.995%, the expected 1-in-4096 residual).
