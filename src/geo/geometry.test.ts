import { describe, expect, it } from 'vitest';
import {
  bboxDiagonalKm,
  bboxOf,
  centroidOf,
  createPathIndex,
  densify,
  haversineKm,
  interpolate,
  nearestPointOnPathKm,
  nearestPointOnSegment,
  pathLengthKm,
  ringFromGeoJson,
  simplify,
} from './geometry';
import type { Line, Position } from './types';

const PARIS: Position = [2.3522, 48.8566];
const BERLIN: Position = [13.405, 52.52];
const LONDON: Position = [-0.1276, 51.5074];
const NEW_YORK: Position = [-74.006, 40.7128];
const REYKJAVIK: Position = [-21.9426, 64.1466];

/** Deterministic PRNG so a failing test is reproducible. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A wiggly but realistic-looking polyline across western Europe. */
function wigglyLine(count: number, seed = 7): Line {
  const random = rng(seed);
  const out: Line = [];
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    out.push([
      -5 + t * 25 + (random() - 0.5) * 0.6,
      42 + Math.sin(t * 9) * 6 + (random() - 0.5) * 0.6,
    ]);
  }
  return out;
}

/** Reference implementation: min over every segment, no spatial index. */
function bruteForceNearestKm(p: Position, line: Line): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < line.length - 1; i++) {
    const a = line[i]!;
    const b = line[i + 1]!;
    const d = nearestPointOnSegment(a, b, p).distanceKm;
    if (d < best) best = d;
  }
  return best;
}

describe('haversineKm', () => {
  it('matches published great-circle distances', () => {
    // Paris - Berlin is ~878 km; London - New York is ~5570 km.
    expect(haversineKm(PARIS, BERLIN)).toBeCloseTo(878, -1);
    expect(haversineKm(PARIS, BERLIN)).toBeGreaterThan(868);
    expect(haversineKm(PARIS, BERLIN)).toBeLessThan(888);

    expect(haversineKm(LONDON, NEW_YORK)).toBeGreaterThan(5550);
    expect(haversineKm(LONDON, NEW_YORK)).toBeLessThan(5590);
  });

  it('is symmetric and zero for identical points', () => {
    expect(haversineKm(PARIS, BERLIN)).toBeCloseTo(haversineKm(BERLIN, PARIS), 9);
    expect(haversineKm(REYKJAVIK, REYKJAVIK)).toBe(0);
  });

  it('handles the antimeridian without going the long way round', () => {
    // 2 degrees of longitude at the equator, not 358.
    expect(haversineKm([179, 0], [-179, 0])).toBeCloseTo(222.4, 0);
  });
});

describe('pathLengthKm', () => {
  it('sums segments, and includes the closing segment only when closed', () => {
    const triangle: Line = [[0, 0], [0, 1], [1, 1]];
    const open = pathLengthKm(triangle, false);
    const closed = pathLengthKm(triangle, true);
    expect(closed).toBeGreaterThan(open);
    expect(closed - open).toBeCloseTo(haversineKm([1, 1], [0, 0]), 6);
  });
});

describe('interpolate', () => {
  it('places the midpoint equidistant from both ends', () => {
    const mid = interpolate(PARIS, BERLIN, 0.5);
    expect(haversineKm(PARIS, mid)).toBeCloseTo(haversineKm(mid, BERLIN), 6);
    expect(haversineKm(PARIS, mid)).toBeCloseTo(haversineKm(PARIS, BERLIN) / 2, 3);
  });

  it('crosses the antimeridian correctly', () => {
    const mid = interpolate([179, 0], [-179, 0], 0.5);
    expect(Math.abs(mid[0])).toBeCloseTo(180, 6);
    expect(mid[1]).toBeCloseTo(0, 9);
  });
});

describe('densify', () => {
  it('produces roughly-uniform spacing', () => {
    const spacing = 5;
    const dense = densify(wigglyLine(40), spacing);
    const gaps: number[] = [];
    for (let i = 0; i < dense.length - 1; i++) {
      gaps.push(haversineKm(dense[i]!, dense[i + 1]!));
    }
    const max = Math.max(...gaps);
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    // Each source segment is split into equal pieces of at most `spacing`,
    // so realised spacing lands in (spacing/2, spacing].
    expect(max).toBeLessThanOrEqual(spacing * 1.0001);
    expect(mean).toBeGreaterThan(spacing / 2);
    expect(mean).toBeLessThanOrEqual(spacing);
  });

  it('keeps the original endpoints exactly', () => {
    const line = wigglyLine(12);
    const dense = densify(line, 10);
    expect(dense[0]).toEqual(line[0]);
    expect(dense[dense.length - 1]).toEqual(line[line.length - 1]);
    expect(pathLengthKm(dense)).toBeCloseTo(pathLengthKm(line), 1);
  });

  it('walks the closing segment of a ring without repeating the first vertex', () => {
    const ring: Line = [[0, 0], [2, 0], [2, 2], [0, 2]];
    const dense = densify(ring, 30, true);
    expect(dense[0]).toEqual([0, 0]);
    expect(dense[dense.length - 1]).not.toEqual(dense[0]);
    expect(pathLengthKm(dense, true)).toBeCloseTo(pathLengthKm(ring, true), 1);
  });
});

describe('simplify', () => {
  it('drops vertices while staying inside the tolerance', () => {
    const dense = densify(wigglyLine(60), 2);
    const small = simplify(dense, 10);
    expect(small.length).toBeLessThan(dense.length / 3);
    expect(small.length).toBeGreaterThanOrEqual(2);
    for (const p of dense) {
      expect(nearestPointOnPathKm(p, small)).toBeLessThanOrEqual(10.001);
    }
  });

  it('leaves a two-point line alone', () => {
    expect(simplify([PARIS, BERLIN], 50)).toEqual([PARIS, BERLIN]);
  });
});

describe('nearestPointOnPathKm', () => {
  it('beats vertex-only distance on a sparse polyline', () => {
    // One 878 km segment. A point sitting exactly on it is 0 km from the path
    // but 439 km from the nearest vertex — this is why vertex-only distance
    // would wildly overrate error against coarse truth geometry.
    const sparse: Line = [PARIS, BERLIN];
    const onLine = interpolate(PARIS, BERLIN, 0.5);
    const vertexOnly = Math.min(haversineKm(onLine, PARIS), haversineKm(onLine, BERLIN));

    expect(nearestPointOnPathKm(onLine, sparse)).toBeLessThan(0.001);
    expect(vertexOnly).toBeGreaterThan(430);
  });

  it('measures true perpendicular offset, not the distance to an endpoint', () => {
    const sparse: Line = [PARIS, BERLIN];
    const mid = interpolate(PARIS, BERLIN, 0.5);
    const offset: Position = [mid[0], mid[1] + 0.5]; // ~55.6 km north
    const measured = nearestPointOnPathKm(offset, sparse);
    expect(measured).toBeGreaterThan(30);
    expect(measured).toBeLessThan(56);
    expect(measured).toBeLessThan(haversineKm(offset, PARIS) / 5);
  });

  it('clamps to the endpoints for points beyond the ends', () => {
    const line: Line = [[0, 0], [0, 1]];
    const beyond: Position = [0, 3];
    expect(nearestPointOnPathKm(beyond, line)).toBeCloseTo(haversineKm(beyond, [0, 1]), 3);
  });

  it('treats a ring as closed when asked', () => {
    const ring: Line = [[0, 0], [4, 0], [4, 4], [0, 4]];
    const nearClosingEdge: Position = [0, 2];
    // The closing edge [0,4] -> [0,0] exists only when the ring is closed.
    expect(nearestPointOnPathKm(nearClosingEdge, ring, true)).toBeLessThan(1e-6);
    expect(nearestPointOnPathKm(nearClosingEdge, ring, false)).toBeGreaterThan(200);
    const outside: Position = [-1, 2];
    expect(nearestPointOnPathKm(outside, ring, true)).toBeGreaterThan(100);
  });
});

describe('createPathIndex', () => {
  it('agrees with brute force on a path large enough to use the grid', () => {
    const line = densify(wigglyLine(120, 11), 8);
    const index = createPathIndex(line);
    expect(index.segmentCount).toBeGreaterThan(400);

    const random = rng(99);
    for (let i = 0; i < 250; i++) {
      const p: Position = [-10 + random() * 35, 35 + random() * 20];
      expect(index.nearestKm(p)).toBeCloseTo(bruteForceNearestKm(p, line), 6);
    }
  });

  it('stays comfortably under the interactive budget on a realistic round', () => {
    // 5000-vertex coastline vs a 2000-point stroke is the worst realistic case.
    const truth = densify(wigglyLine(300, 3), 4).slice(0, 5000);
    const stroke = densify(wigglyLine(200, 4), 12).slice(0, 2000);
    const index = createPathIndex(truth);
    const started = performance.now();
    for (const p of stroke) index.nearestKm(p);
    const elapsed = performance.now() - started;
    expect(elapsed).toBeLessThan(200); // generous: CI machines are slow
  });
});

describe('bboxOf / bboxDiagonalKm / centroidOf', () => {
  it('bounds a plain line', () => {
    expect(bboxOf([[1, 2], [5, -3], [-2, 4]])).toEqual([-2, -3, 5, 4]);
  });

  it('bounds GeoJSON features and collections', () => {
    const feature = {
      type: 'Feature',
      properties: null,
      geometry: { type: 'Polygon', coordinates: [[[0, 0], [10, 0], [10, 5], [0, 5], [0, 0]]] },
    };
    expect(bboxOf(feature)).toEqual([0, 0, 10, 5]);
  });

  it('measures the diagonal in kilometres', () => {
    expect(bboxDiagonalKm([2.3522, 48.8566, 13.405, 52.52])).toBeCloseTo(878, -1);
  });

  it('averages across the antimeridian instead of through the wrong hemisphere', () => {
    const centre = centroidOf([[179, 0], [-179, 0]]);
    expect(Math.abs(centre[0])).toBeCloseTo(180, 6);
  });
});

describe('ringFromGeoJson', () => {
  it('drops the repeated closing vertex', () => {
    const ring = ringFromGeoJson([[0, 0], [1, 0], [1, 1], [0, 0]]);
    expect(ring).toEqual([[0, 0], [1, 0], [1, 1]]);
  });
});
