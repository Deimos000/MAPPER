import { describe, expect, it } from 'vitest';

import { pathLengthKm } from '@/geo/geometry';
import { grade } from '@/scoring';
import type { Position } from '@/geo/types';
import type { PointerSample, Unproject } from '@/game/types';
import {
  MIN_CLOSE_SNAP_PX,
  StrokeRecorder,
  smoothPolyline,
  type CapturedStroke,
} from './strokeRecorder';

/**
 * A toy "projection": 10 px per degree, origin at the canvas corner. Linear, so
 * every expectation below can be worked out by hand. `unproject` refuses
 * anything outside 0..1000 px, standing in for the corners of a real projected
 * canvas that are not on Earth.
 */
const PX_PER_DEG = 10;
const flatUnproject: Unproject = (x, y) => {
  if (x < 0 || y < 0 || x > 1000 || y > 1000) return null;
  return [x / PX_PER_DEG, y / PX_PER_DEG];
};

/** Nothing is on the globe — the "player drew in the void" case. */
const voidUnproject: Unproject = () => null;

function samples(points: ReadonlyArray<readonly [number, number]>): PointerSample[] {
  return points.map(([x, y], i) => ({ x, y, t: i * 8 }));
}

function play(recorder: StrokeRecorder, points: ReadonlyArray<readonly [number, number]>): CapturedStroke {
  const all = samples(points);
  const first = all[0];
  if (first === undefined) return recorder.end();
  recorder.begin(first);
  for (let i = 1; i < all.length; i++) {
    const s = all[i];
    if (s !== undefined) recorder.extend(s);
  }
  return recorder.end();
}

function openRecorder(overrides: Partial<{ minPointDistancePx: number; smoothing: number }> = {}) {
  return new StrokeRecorder({
    closed: false,
    unproject: flatUnproject,
    minPointDistancePx: overrides.minPointDistancePx ?? 3,
    smoothing: overrides.smoothing ?? 0,
  });
}

describe('StrokeRecorder — thinning', () => {
  it('drops samples closer than minPointDistancePx to the previous kept one', () => {
    const recorder = openRecorder({ minPointDistancePx: 5 });
    // 200 samples half a pixel apart: a realistic burst from a slow finger on a
    // 240 Hz digitiser.
    const dense = Array.from({ length: 200 }, (_, i) => [100 + i * 0.5, 100] as const);
    const stroke = play(recorder, dense);

    expect(dense.length).toBe(200);
    // 99.5 px of travel at a 5 px floor: 20 points, plus the forced first one.
    expect(stroke.points.length).toBeLessThanOrEqual(21);
    expect(stroke.points.length).toBeGreaterThan(15);
    expect(stroke.rawSampleCount).toBe(200);
  });

  it('measures the distance from the last KEPT point, not the last offered one', () => {
    const recorder = openRecorder({ minPointDistancePx: 10 });
    // Each step is 4 px — under the floor — but they accumulate, so points must
    // still be kept every ~10 px rather than the whole stroke collapsing to one.
    const creeping = Array.from({ length: 26 }, (_, i) => [0 + i * 4, 0] as const);
    const stroke = play(recorder, creeping);
    expect(stroke.points.length).toBeGreaterThanOrEqual(9);
    expect(stroke.points.length).toBeLessThanOrEqual(11);
  });

  it('keeps the very first sample whatever the distance rule says', () => {
    const recorder = openRecorder({ minPointDistancePx: 500 });
    const stroke = play(recorder, [[10, 10], [11, 11], [12, 12]]);
    expect(stroke.points).toEqual([[1, 1]]);
  });
});

describe('StrokeRecorder — off-globe samples', () => {
  it('drops unprojectable samples instead of clamping them to the edge', () => {
    const recorder = openRecorder();
    const stroke = play(recorder, [
      [100, 100],
      [5000, 100], // off-globe
      [200, 100],
      [-40, 100], // off-globe
      [300, 100],
    ]);

    expect(stroke.points).toEqual([[10, 10], [20, 10], [30, 10]]);
    expect(stroke.droppedOffGlobe).toBe(2);
    // Nothing was clamped to the 1000 px boundary (lon 100).
    expect(stroke.points.some((p) => p[0] === 100)).toBe(false);
  });

  it('survives a stroke that is entirely off-globe', () => {
    const recorder = new StrokeRecorder({ closed: false, unproject: voidUnproject });
    const stroke = play(recorder, [[1, 1], [2, 2], [3, 3], [4, 4]]);

    expect(stroke.points).toEqual([]);
    expect(stroke.closed).toBe(false);
    expect(stroke.droppedOffGlobe).toBe(4);

    const result = grade(stroke, [[0, 0], [1, 1]], {});
    expect(result.score).toBe(0);
    expect(Number.isNaN(result.score)).toBe(false);
    expect(Number.isFinite(result.meanErrorKm)).toBe(true);
  });
});

describe('StrokeRecorder — degenerate strokes', () => {
  const truth: Position[] = [[0, 0], [1, 0], [2, 0]];

  it('a single tap does not throw and grades to a finite zero', () => {
    const recorder = openRecorder();
    recorder.begin({ x: 100, y: 100, t: 0 });
    const stroke = recorder.end();

    expect(stroke.points).toHaveLength(1);
    const result = grade(stroke, truth, {});
    expect(result.score).toBe(0);
    expect(Number.isFinite(result.meanErrorKm)).toBe(true);
    expect(Number.isFinite(result.maxErrorKm)).toBe(true);
  });

  it('a two-point stroke grades without NaN', () => {
    const recorder = openRecorder();
    const stroke = play(recorder, [[0, 0], [10, 0]]);
    expect(stroke.points).toHaveLength(2);

    const result = grade(stroke, truth, {});
    expect(Number.isFinite(result.score)).toBe(true);
    expect(result.score).toBeGreaterThanOrEqual(0);
    expect(result.score).toBeLessThanOrEqual(100);
  });

  it('end() without begin() returns an empty stroke rather than throwing', () => {
    const recorder = openRecorder();
    const stroke = recorder.end();
    expect(stroke.points).toEqual([]);
    expect(stroke.closed).toBe(false);
    expect(grade(stroke, truth, {}).score).toBe(0);
  });

  it('a duplicated pointerup returns the same committed stroke, not an empty one', () => {
    const recorder = openRecorder();
    const first = play(recorder, [[0, 0], [50, 0], [100, 0]]);
    const second = recorder.end();
    expect(second.points).toEqual(first.points);
  });

  it('extend() before begin() is ignored', () => {
    const recorder = openRecorder();
    expect(recorder.extend({ x: 10, y: 10, t: 0 })).toBe(false);
    expect(recorder.pointCount).toBe(0);
  });

  it('a two-point stroke in a closed mode is not marked closed', () => {
    // A "ring" of two vertices encloses nothing and would be graded as a
    // there-and-back line of double the length: a silently wrong answer.
    const recorder = new StrokeRecorder({ closed: true, unproject: flatUnproject, smoothing: 0 });
    const stroke = play(recorder, [[0, 0], [100, 0]]);
    expect(stroke.points).toHaveLength(2);
    expect(stroke.closed).toBe(false);
  });
});

describe('StrokeRecorder — closing a loop', () => {
  const square = [
    [100, 100],
    [300, 100],
    [300, 300],
    [100, 300],
  ] as const;

  function closedRecorder(closeSnapPx?: number) {
    return new StrokeRecorder({
      closed: true,
      unproject: flatUnproject,
      smoothing: 0,
      minPointDistancePx: 3,
      ...(closeSnapPx === undefined ? {} : { closeSnapPx }),
    });
  }

  it('closes silently when the endpoint lands inside the snap radius', () => {
    const recorder = closedRecorder(40);
    const stroke = play(recorder, [...square, [110, 108]]);

    expect(stroke.closed).toBe(true);
    expect(stroke.snapped).toBe(true);
    expect(stroke.gapPx).toBeCloseTo(Math.hypot(10, 8), 6);
  });

  it('still closes but reports the gap when the endpoint is far from the start', () => {
    const recorder = closedRecorder(40);
    const stroke = play(recorder, [...square, [100, 220]]);

    expect(stroke.closed).toBe(true);
    expect(stroke.snapped).toBe(false);
    expect(stroke.gapPx).toBeCloseTo(120, 6);
    expect(stroke.snapRadiusPx).toBe(40);
  });

  it('never repeats the closing vertex — first !== last (@/geo/types ring convention)', () => {
    const recorder = closedRecorder(40);
    const stroke = play(recorder, [...square, [100, 100.5]]);

    const first = stroke.points[0];
    const last = stroke.points[stroke.points.length - 1];
    expect(first).toBeDefined();
    expect(last).toBeDefined();
    expect(first).not.toEqual(last);
    // The final sample was essentially the first one, so it was dropped rather
    // than kept as a duplicate vertex.
    expect(stroke.points).toHaveLength(4);
  });

  it('scales the automatic snap radius with the size of the loop', () => {
    const tiny = new StrokeRecorder({ closed: true, unproject: flatUnproject, smoothing: 0 });
    const tinyStroke = play(tiny, [[500, 500], [520, 500], [520, 520], [500, 520], [508, 505]]);
    // 10% of a ~28 px diagonal is below the floor, so the floor applies.
    expect(tinyStroke.snapRadiusPx).toBe(MIN_CLOSE_SNAP_PX);

    const big = new StrokeRecorder({ closed: true, unproject: flatUnproject, smoothing: 0 });
    const bigStroke = play(big, [[0, 0], [800, 0], [800, 800], [0, 800], [30, 30]]);
    // 10% of a ~1131 px diagonal, clamped to the ceiling.
    expect(bigStroke.snapRadiusPx).toBe(64);
    expect(bigStroke.snapped).toBe(true);
  });

  it('gapPx is null for an open-mode stroke, so "no gap" and "no loop" stay distinct', () => {
    const stroke = play(openRecorder(), [[0, 0], [100, 0], [200, 0]]);
    expect(stroke.gapPx).toBeNull();
    expect(stroke.closed).toBe(false);
  });
});

describe('smoothing', () => {
  const zigzag = Array.from({ length: 21 }, (_, i) => [i * 20, i % 2 === 0 ? 100 : 140] as const);

  it('shortens the path but leaves the endpoints exactly where they were', () => {
    const raw = play(openRecorder({ smoothing: 0 }), zigzag);
    const smooth = play(openRecorder({ smoothing: 1 }), zigzag);

    expect(smooth.points).toHaveLength(raw.points.length);
    expect(pathLengthKm(smooth.points)).toBeLessThan(pathLengthKm(raw.points));

    expect(smooth.points[0]).toEqual(raw.points[0]);
    expect(smooth.points[smooth.points.length - 1]).toEqual(raw.points[raw.points.length - 1]);
    expect(smooth.pixels[0]).toEqual(raw.pixels[0]);
  });

  it('smoothing 0 is the identity', () => {
    const raw = play(openRecorder({ smoothing: 0 }), zigzag);
    const same = play(openRecorder({ smoothing: 0 }), zigzag);
    expect(same.points).toEqual(raw.points);
  });

  it('keeps the pixel path index-parallel with the geographic path', () => {
    const stroke = play(openRecorder({ smoothing: 0.7 }), zigzag);
    expect(stroke.pixels).toHaveLength(stroke.points.length);
    for (let i = 0; i < stroke.points.length; i++) {
      const px = stroke.pixels[i];
      const geo = stroke.points[i];
      expect(px).toBeDefined();
      expect(geo).toBeDefined();
      if (px === undefined || geo === undefined) continue;
      // The same weights were applied in both spaces, so the linear toy
      // projection must still hold exactly.
      expect(geo[0]).toBeCloseTo(px.x / PX_PER_DEG, 9);
      expect(geo[1]).toBeCloseTo(px.y / PX_PER_DEG, 9);
    }
  });

  it('smooths a ring all the way round, including across the seam', () => {
    const ring: Array<readonly [number, number]> = [
      [0, 0], [10, 0], [20, 0], [20, 10], [20, 20], [10, 20], [0, 20], [0, 10],
    ];
    const smoothed = smoothPolyline(ring, 1, true);
    // Every vertex moved, the first included — a closed path has no endpoints
    // to protect.
    expect(smoothed[0]).not.toEqual(ring[0]);
    expect(smoothed).toHaveLength(ring.length);
  });

  it('leaves a path of fewer than three points untouched', () => {
    expect(smoothPolyline([[0, 0], [10, 10]], 1, false)).toEqual([[0, 0], [10, 10]]);
  });
});

describe('StrokeRecorder — undo, cancel, clear', () => {
  it('undo removes the committed stroke and the ink with it', () => {
    const recorder = openRecorder();
    play(recorder, [[0, 0], [50, 0], [100, 0]]);
    expect(recorder.lastStroke).not.toBeNull();
    expect(recorder.pixelPath.length).toBe(3);

    expect(recorder.undo()).toBe(true);
    expect(recorder.lastStroke).toBeNull();
    expect(recorder.pixelPath).toHaveLength(0);
    expect(recorder.undo()).toBe(false);
  });

  it('undo mid-stroke abandons the stroke in progress', () => {
    const recorder = openRecorder();
    recorder.begin({ x: 0, y: 0, t: 0 });
    recorder.extend({ x: 50, y: 0, t: 8 });
    expect(recorder.isDrawing).toBe(true);

    expect(recorder.undo()).toBe(true);
    expect(recorder.isDrawing).toBe(false);
    expect(recorder.pixelPath).toHaveLength(0);
  });

  it('cancel discards the live stroke but keeps the previous commit', () => {
    const recorder = openRecorder();
    const committed = play(recorder, [[0, 0], [50, 0], [100, 0]]);
    recorder.begin({ x: 500, y: 500, t: 0 });
    recorder.extend({ x: 560, y: 500, t: 8 });
    recorder.cancel();

    expect(recorder.isDrawing).toBe(false);
    expect(recorder.lastStroke?.points).toEqual(committed.points);
  });

  it('a new begin() hides the old ink at once, and end() replaces the attempt', () => {
    const recorder = openRecorder();
    const first = play(recorder, [[0, 0], [50, 0], [100, 0]]);
    recorder.begin({ x: 500, y: 500, t: 0 });
    // The screen shows the new line, not the old one...
    expect(recorder.pixelPath).toHaveLength(1);
    // ...but the old attempt is only destroyed once the new one is committed.
    expect(recorder.lastStroke?.points).toEqual(first.points);

    recorder.extend({ x: 600, y: 500, t: 8 });
    const second = recorder.end();
    expect(recorder.lastStroke?.points).toEqual(second.points);
    expect(second.points).not.toEqual(first.points);
  });

  it('clear forgets everything', () => {
    const recorder = openRecorder();
    play(recorder, [[0, 0], [50, 0], [100, 0]]);
    recorder.clear();
    expect(recorder.lastStroke).toBeNull();
    expect(recorder.pixelPath).toHaveLength(0);
    expect(recorder.gapPx).toBeNull();
  });
});

describe('StrokeRecorder — subscription', () => {
  it('notifies once per kept sample and not at all for dropped ones', () => {
    const recorder = openRecorder({ minPointDistancePx: 10 });
    let notifications = 0;
    const unsubscribe = recorder.subscribe(() => {
      notifications++;
    });

    recorder.begin({ x: 0, y: 0, t: 0 }); // 1
    recorder.extend({ x: 1, y: 0, t: 8 }); // dropped, too close
    recorder.extend({ x: 2, y: 0, t: 16 }); // dropped
    recorder.extend({ x: 40, y: 0, t: 24 }); // 2
    recorder.end(); // 3

    expect(notifications).toBe(3);
    expect(recorder.getRevision()).toBe(3);

    unsubscribe();
    recorder.clear();
    expect(notifications).toBe(3);
  });

  it('exposes the live path while drawing and the committed path afterwards', () => {
    const recorder = openRecorder();
    recorder.begin({ x: 0, y: 0, t: 0 });
    recorder.extend({ x: 100, y: 0, t: 8 });
    expect(recorder.pixelPath).toHaveLength(2);
    expect(recorder.isDrawing).toBe(true);

    const stroke = recorder.end();
    expect(recorder.isDrawing).toBe(false);
    expect(recorder.pixelPath).toEqual(stroke.pixels);
  });
});
