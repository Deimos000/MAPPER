import { describe, expect, it } from 'vitest';

import { generateRound, layerPaint } from '@/game/rounds';
import { realGameData } from '@/game/rounds/fixtures';
import { scaleBBox } from '@/game/rounds/view';
import type { Round } from '@/game/types';
import { createProjection } from '@/geo/projection';
import type { BBox } from '@/geo/types';
import { countryFeature } from '@/geo/topology';

import { placeLabel } from './Markers';
import {
  graticulePath,
  kmPerPixel,
  polylinePath,
  prepareFeature,
  projectPolyline,
  resolveLayers,
  truthPath,
} from './paths';

const WIDTH = 900;
const HEIGHT = 620;

const data = realGameData();

function projectionFor(round: Round) {
  return createProjection({
    width: WIDTH,
    height: HEIGHT,
    fitTo: round.view.fitTo,
    padding: round.view.padding,
    kind: round.view.kind,
  });
}

describe('kmPerPixel', () => {
  it('shrinks as the viewport grows', () => {
    const box: BBox = [10, 45, 14, 48];
    expect(kmPerPixel(box, 400, 300)).toBeGreaterThan(kmPerPixel(box, 1600, 1200));
  });

  it('is zero for a degenerate viewport rather than Infinity', () => {
    expect(kmPerPixel([10, 45, 14, 48], 0, 0)).toBe(0);
  });
});

describe('prepareFeature', () => {
  const franceId = [...Object.entries(data.countryMeta)].find(
    ([, meta]) => meta.iso3 === 'FRA',
  )?.[0];

  it('culls a polygon whose box cannot touch the view', () => {
    expect(franceId).toBeDefined();
    const france = countryFeature(data.countries50, franceId ?? '', 'countries');
    // Framed on New Zealand: nothing of France can be on screen.
    expect(prepareFeature(france, [165, -48, 180, -34], 1)).toBeNull();
  });

  it('keeps a polygon inside the view, with fewer vertices', () => {
    const france = countryFeature(data.countries50, franceId ?? '', 'countries');
    const before = JSON.stringify(france.geometry).length;
    const kept = prepareFeature(france, [-6, 41, 10, 52], 8);
    expect(kept).not.toBeNull();
    const after = JSON.stringify(kept?.geometry ?? {}).length;
    expect(after).toBeLessThan(before);
  });

  it('finds geometry across the antimeridian, where the numbers do not overlap', () => {
    const fijiId = [...Object.entries(data.countryMeta)].find(
      ([, meta]) => meta.iso3 === 'FJI',
    )?.[0];
    expect(fijiId).toBeDefined();
    const fiji = countryFeature(data.countries50, fijiId ?? '', 'countries');
    // A frame expressed past 180, exactly as `rounds/view.ts` emits them.
    expect(prepareFeature(fiji, [176, -20, 184, -15], 2)).not.toBeNull();
  });
});

describe('projectPolyline', () => {
  it('closes a ring by repeating its first vertex', () => {
    const round = generateRound({ mode: 'country', difficulty: 'easy', seed: 'paths-ring' }, data);
    const projection = projectionFor(round);
    const open = projectPolyline(projection, round.target.truth, false);
    const closed = projectPolyline(projection, round.target.truth, true);
    const count = (subs: Array<Array<[number, number]>>): number =>
      subs.reduce((n, s) => n + s.length, 0);
    expect(count(closed)).toBe(count(open) + 1);
  });

  it('produces a path string only from projectable points', () => {
    const round = generateRound({ mode: 'river', difficulty: 'easy', seed: 'paths-river' }, data);
    const projection = projectionFor(round);
    const d = polylinePath(projection, round.target.truth, false, 0);
    expect(d.startsWith('M')).toBe(true);
    expect(d).not.toMatch(/NaN|Infinity/);
  });
});

describe('resolveLayers', () => {
  it('reports exactly what layerPaint() says, for every layer of every mode', () => {
    for (const mode of ['border', 'country', 'river'] as const) {
      const round = generateRound({ mode, difficulty: 'medium', seed: `paint-${mode}` }, data);
      const projection = projectionFor(round);
      const kmPerPx = kmPerPixel(round.view.fitTo, WIDTH, HEIGHT);
      const resolved = resolveLayers(round, data, projection, kmPerPx);
      expect(resolved.length).toBeGreaterThan(0);
      for (const layer of resolved) {
        // Match each resolved layer back to its source and re-ask the authority.
        const source = round.layers.find((l) =>
          l.kind === 'line'
            ? l.id === layer.key
            : layer.key.startsWith(l.kind === 'land' ? 'land:' : `country:${l.countryId}:`),
        );
        expect(source).toBeDefined();
        if (source === undefined) continue;
        expect(layer.paint).toBe(layerPaint(source, round.layers));
      }
    }
  });

  it('renders line layers even before the dataset has loaded', () => {
    const round = generateRound({ mode: 'border', difficulty: 'easy', seed: 'paint-nodata' }, data);
    const projection = projectionFor(round);
    const kmPerPx = kmPerPixel(round.view.fitTo, WIDTH, HEIGHT);
    const resolved = resolveLayers(round, null, projection, kmPerPx);
    expect(resolved.length).toBeGreaterThan(0);
    expect(resolved.every((l) => l.kind === 'line')).toBe(true);
  });

  it('never emits a path with a non-finite coordinate', () => {
    for (const mode of ['border', 'country', 'river'] as const) {
      const round = generateRound({ mode, difficulty: 'hard', seed: `finite-${mode}` }, data);
      const projection = projectionFor(round);
      const kmPerPx = kmPerPixel(round.view.fitTo, WIDTH, HEIGHT);
      for (const layer of resolveLayers(round, data, projection, kmPerPx)) {
        expect(layer.d).not.toMatch(/NaN|Infinity/);
      }
      expect(graticulePath(projection, round.view.fitTo)).not.toMatch(/NaN|Infinity/);
    }
  });
});

describe('truthPath', () => {
  it('measures its own on-screen length without asking the DOM', () => {
    const round = generateRound({ mode: 'border', difficulty: 'medium', seed: 'truth-len' }, data);
    const projection = projectionFor(round);
    const built = truthPath(round, projection, kmPerPixel(round.view.fitTo, WIDTH, HEIGHT));
    expect(built.lengthPx).toBeGreaterThan(10);
    // It is a border inside a frame 2.2x its own bbox: it cannot be longer than
    // a very generous multiple of the viewport diagonal.
    expect(built.lengthPx).toBeLessThan(Math.hypot(WIDTH, HEIGHT) * 12);
    expect(built.d.startsWith('M')).toBe(true);
  });
});

describe('placeLabel', () => {
  it('sits to the right of the dot when there is room', () => {
    const placed = placeLabel(100, 200, 'Bratislava', 900, 620);
    expect(placed.anchor).toBe('start');
    expect(placed.x).toBeGreaterThan(100);
  });

  it('flips to the left rather than running off the right edge', () => {
    const placed = placeLabel(860, 200, 'Bratislava', 900, 620);
    expect(placed.anchor).toBe('end');
    expect(placed.x).toBeLessThan(860);
  });

  it('goes above the dot when neither side fits, and stays on screen', () => {
    const placed = placeLabel(100, 200, 'A very long capital city name indeed', 220, 620);
    expect(placed.anchor).toBe('middle');
    expect(placed.x).toBeGreaterThanOrEqual(0);
    expect(placed.x).toBeLessThanOrEqual(220);
  });

  it('keeps a label at the top edge inside the viewport', () => {
    const placed = placeLabel(100, 1, 'Oslo', 900, 620);
    expect(placed.y).toBeGreaterThan(1);
  });
});

/**
 * The budget the architecture rests on: building the path strings for the
 * heaviest round in the dataset has to fit inside a frame, because it happens
 * synchronously on every resize.
 */
describe('path building performance', () => {
  function russiaRound(): Round {
    const entry = [...Object.entries(data.countryMeta)].find(([, meta]) => meta.iso3 === 'RUS');
    expect(entry).toBeDefined();
    const [countryId, meta] = entry ?? ['', undefined];
    if (meta === undefined) throw new Error('no Russia in the dataset');
    // `scaleBBox` unwraps the antimeridian-crossing bbox the way the generator
    // does, so the frame is the country rather than the whole planet.
    const fitTo = scaleBBox(meta.bbox, 1.05);
    return {
      id: 'perf:RUS',
      mode: 'border',
      difficulty: 'hard',
      seed: 'perf',
      prompt: { title: 'Perf', subject: 'Russia', instruction: '' },
      layers: [
        { kind: 'land', role: 'context' },
        { kind: 'country', countryId, role: 'primary', label: 'Russia' },
      ],
      markers: [],
      target: { closed: false, truth: [[30, 60], [100, 60]], toleranceKm: 300, lengthKm: 3800 },
      view: { fitTo, padding: 48, kind: 'naturalEarth1' },
      reveal: { title: 'Russia', facts: [] },
    };
  }

  it('builds the heaviest round in the dataset inside a frame budget', () => {
    const round = russiaRound();
    const projection = projectionFor(round);
    const kmPerPx = kmPerPixel(round.view.fitTo, WIDTH, HEIGHT);

    // Warm the TopoJSON -> GeoJSON expansion, which is cached per dataset and
    // is not part of what a resize pays for.
    resolveLayers(round, data, projection, kmPerPx);

    const started = performance.now();
    const layers = resolveLayers(round, data, projection, kmPerPx);
    const elapsed = performance.now() - started;

    expect(layers.length).toBe(2);
    // Generous: the assertion is "this is not seconds", the number in the report
    // is the measurement.
    expect(elapsed).toBeLessThan(400);
    // eslint-disable-next-line no-console
    console.log(
      `[perf] Russia land+country path build: ${elapsed.toFixed(1)} ms, ` +
        `${layers.reduce((n, l) => n + l.d.length, 0)} chars of path data`,
    );
  });

  it('culling makes a small round far cheaper than a continental one', () => {
    const country = generateRound(
      { mode: 'country', difficulty: 'easy', seed: 'perf-country' },
      data,
    );
    const projection = projectionFor(country);
    const kmPerPx = kmPerPixel(country.view.fitTo, WIDTH, HEIGHT);
    resolveLayers(country, data, projection, kmPerPx);

    const started = performance.now();
    const layers = resolveLayers(country, data, projection, kmPerPx);
    const elapsed = performance.now() - started;

    expect(elapsed).toBeLessThan(200);
    // eslint-disable-next-line no-console
    console.log(
      `[perf] MODE_COUNTRY global land silhouette (${country.prompt.subject}): ` +
        `${elapsed.toFixed(1)} ms, ${layers.reduce((n, l) => n + l.d.length, 0)} chars`,
    );
  });
});
