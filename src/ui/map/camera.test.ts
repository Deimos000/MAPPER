/**
 * The camera's arithmetic, on its own.
 *
 * The DOM tests in `MapZoom.test.tsx` prove that a stroke drawn at any zoom is
 * graded identically; these prove the three properties that make that possible,
 * one at a time and without a browser:
 *
 *  1. zooming holds the point under the cursor;
 *  2. the deferred "relative" transform is EXACTLY the reprojection it stands
 *     in for, so a gesture that has not settled yet is not an approximation;
 *  3. panning cannot put the round off screen.
 */

import { describe, expect, it } from 'vitest';

import type { BBox, Position } from '@/geo/types';
import {
  IDENTITY_CAMERA,
  MAX_ZOOM,
  MIN_ZOOM,
  applyRel,
  clampCamera,
  clampZoom,
  panBy,
  pinch,
  projectionForCamera,
  relativeTransform,
  unapplyRel,
  visibleBBox,
  zoomAbout,
} from './camera';
import type { Camera } from './camera';

const WIDTH = 900;
const HEIGHT = 620;
/** A France/Germany-sized frame, which is what a border round looks like. */
const FIT: BBox = [1.5, 43.5, 16.5, 55.5];
const OPTS = { width: WIDTH, height: HEIGHT, fitTo: FIT, padding: 24, kind: 'mercator' as const };

function project(camera: Camera, p: Position): [number, number] {
  const xy = projectionForCamera(OPTS, camera, 32).project(p);
  if (xy === null) throw new Error('unprojectable fixture');
  return xy;
}

describe('zoom limits', () => {
  it('clamps to a range that shows a continent and a coastline', () => {
    expect(clampZoom(1000)).toBe(MAX_ZOOM);
    expect(clampZoom(0.0001)).toBe(MIN_ZOOM);
    expect(clampZoom(Number.NaN)).toBe(1);
    // The floor is what answers the player's actual complaint: a quarter of
    // the round's scale is sixteen times its area.
    expect(MIN_ZOOM).toBeLessThanOrEqual(0.25);
  });
});

describe('zooming holds the point under the cursor', () => {
  it('leaves the geography under a wheel event exactly where it was', () => {
    const cursor: [number, number] = [265, 190];
    const before = projectionForCamera(OPTS, IDENTITY_CAMERA, 32).invert(cursor);
    expect(before).not.toBeNull();
    if (before === null) return;

    let camera = IDENTITY_CAMERA;
    for (const factor of [1.6, 1.6, 1.25, 0.5]) {
      camera = zoomAbout(camera, factor, cursor[0], cursor[1], WIDTH, HEIGHT);
      const after = project(camera, before);
      expect(after[0]).toBeCloseTo(cursor[0], 6);
      expect(after[1]).toBeCloseTo(cursor[1], 6);
    }
  });

  it('still holds the anchor when the zoom hits its ceiling', () => {
    const cursor: [number, number] = [700, 500];
    const start = zoomAbout(IDENTITY_CAMERA, MAX_ZOOM / 2, cursor[0], cursor[1], WIDTH, HEIGHT);
    const geo = projectionForCamera(OPTS, start, 32).invert(cursor);
    expect(geo).not.toBeNull();
    if (geo === null) return;

    // Asking for 10x more zoom than the ceiling allows: the anchor must not
    // drift by the amount that was clipped off.
    const clipped = zoomAbout(start, 10, cursor[0], cursor[1], WIDTH, HEIGHT);
    expect(clipped.zoom).toBe(MAX_ZOOM);
    const after = project(clipped, geo);
    expect(after[0]).toBeCloseTo(cursor[0], 4);
    expect(after[1]).toBeCloseTo(cursor[1], 4);
  });

  it('holds both fingers of a pinch', () => {
    const a0: [number, number] = [300, 250];
    const b0: [number, number] = [560, 400];
    const a1: [number, number] = [220, 210];
    const b1: [number, number] = [700, 470];
    const start = { zoom: 1.4, x: -60, y: 30 };
    const projected = projectionForCamera(OPTS, start, 32);
    const gA = projected.invert(a0);
    const gB = projected.invert(b0);
    expect(gA).not.toBeNull();
    expect(gB).not.toBeNull();
    if (gA === null || gB === null) return;

    const after = pinch(start, a0, b0, a1, b1, WIDTH, HEIGHT);
    // A pinch is one similarity, so it cannot put both fingers exactly back on
    // their geography unless they moved rigidly; the midpoint and the scale are
    // what it does guarantee.
    const pA = project(after, gA);
    const pB = project(after, gB);
    const mid = [(pA[0] + pB[0]) / 2, (pA[1] + pB[1]) / 2];
    expect(mid[0]).toBeCloseTo((a1[0] + b1[0]) / 2, 4);
    expect(mid[1]).toBeCloseTo((a1[1] + b1[1]) / 2, 4);
    expect(Math.hypot(pB[0] - pA[0], pB[1] - pA[1])).toBeCloseTo(
      Math.hypot(b1[0] - a1[0], b1[1] - a1[1]),
      3,
    );
  });
});

describe('the relative transform is the reprojection, not an approximation', () => {
  it('agrees with a full reprojection to within floating point', () => {
    const rendered: Camera = { zoom: 1.7, x: -120, y: 40 };
    const live: Camera = { zoom: 3.1, x: -410, y: -180 };
    const rel = relativeTransform(rendered, live);

    for (let lon = 2; lon <= 16; lon += 2) {
      for (let lat = 44; lat <= 55; lat += 2) {
        const g: Position = [lon, lat];
        const soft = applyRel(rel, ...project(rendered, g));
        const hard = project(live, g);
        expect(soft[0]).toBeCloseTo(hard[0], 6);
        expect(soft[1]).toBeCloseTo(hard[1], 6);
      }
    }
  });

  it('inverts, which is the direction a score depends on', () => {
    const rel = relativeTransform({ zoom: 0.8, x: 40, y: 12 }, { zoom: 2.6, x: -300, y: -95 });
    for (const [x, y] of [
      [0, 0],
      [450, 310],
      [899, 619],
    ] as const) {
      const [bx, by] = unapplyRel(rel, x, y);
      const [rx, ry] = applyRel(rel, bx, by);
      expect(rx).toBeCloseTo(x, 9);
      expect(ry).toBeCloseTo(y, 9);
    }
  });

  it('is the identity when the two cameras agree', () => {
    const rel = relativeTransform(IDENTITY_CAMERA, IDENTITY_CAMERA);
    expect(rel).toEqual({ k: 1, x: 0, y: 0 });
  });
});

describe('panning cannot lose the map', () => {
  it('keeps the round framing over the middle of the screen at every zoom', () => {
    for (const zoom of [MIN_ZOOM, 0.5, 1, 3, MAX_ZOOM]) {
      for (const [dx, dy] of [
        [1e6, 1e6],
        [-1e6, -1e6],
        [1e6, -1e6],
      ] as const) {
        const camera = panBy({ zoom, x: 0, y: 0 }, dx, dy, WIDTH, HEIGHT);
        // The framed rectangle, in screen pixels.
        const left = camera.x;
        const top = camera.y;
        const right = camera.x + zoom * WIDTH;
        const bottom = camera.y + zoom * HEIGHT;
        expect(left).toBeLessThanOrEqual(WIDTH / 2 + 1e-9);
        expect(right).toBeGreaterThanOrEqual(WIDTH / 2 - 1e-9);
        expect(top).toBeLessThanOrEqual(HEIGHT / 2 + 1e-9);
        expect(bottom).toBeGreaterThanOrEqual(HEIGHT / 2 - 1e-9);
      }
    }
  });

  it('leaves a legal camera alone', () => {
    const camera = { zoom: 2, x: -300, y: -200 };
    expect(clampCamera(camera, WIDTH, HEIGHT)).toEqual(camera);
  });

  it('survives a viewport with no size yet', () => {
    expect(clampCamera({ zoom: 3, x: 12, y: 8 }, 0, 0)).toEqual({ zoom: 3, x: 12, y: 8 });
  });
});

describe('what is on screen', () => {
  it('contains the round framing at zoom 1 and grows as the camera pulls back', () => {
    const framed = visibleBBox(projectionForCamera(OPTS, IDENTITY_CAMERA, 32), WIDTH, HEIGHT, 32);
    // The viewport is the framing plus padding, so the visible box must contain
    // it — otherwise culling would throw away geometry that IS on screen.
    expect(framed[0]).toBeLessThanOrEqual(FIT[0]);
    expect(framed[1]).toBeLessThanOrEqual(FIT[1]);
    expect(framed[2]).toBeGreaterThanOrEqual(FIT[2]);
    expect(framed[3]).toBeGreaterThanOrEqual(FIT[3]);

    const out = visibleBBox(
      projectionForCamera(OPTS, { zoom: MIN_ZOOM, x: 337.5, y: 232.5 }, 32),
      WIDTH,
      HEIGHT,
      32,
    );
    // Zoomed out to the floor, the view has to reach far beyond the round —
    // this is the ocean and the neighbouring land the player asked for.
    expect(out[2] - out[0]).toBeGreaterThan((framed[2] - framed[0]) * 3);
    expect(out[3] - out[1]).toBeGreaterThan((framed[3] - framed[1]) * 3);
    expect(out[0]).toBeLessThan(FIT[0] - 10);
    expect(out[2]).toBeGreaterThan(FIT[2] + 10);
  });
});
