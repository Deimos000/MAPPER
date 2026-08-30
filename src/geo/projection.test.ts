import { describe, expect, it } from 'vitest';
import { MERCATOR_MAX_LAT, createProjection } from './projection';
import type { BBox, Position } from './types';

const FRANCE_ISH: BBox = [-5.2, 41.3, 9.6, 51.1];
const WORLD: BBox = [-180, -85, 180, 85];
const ARCTIC: BBox = [-60, 70, 60, 84];

describe('createProjection', () => {
  it('fits the target inside the viewport, respecting padding', () => {
    const width = 800;
    const height = 600;
    const padding = 24;
    const p = createProjection({ width, height, fitTo: FRANCE_ISH, padding });

    const corners: Position[] = [
      [FRANCE_ISH[0], FRANCE_ISH[1]],
      [FRANCE_ISH[2], FRANCE_ISH[1]],
      [FRANCE_ISH[2], FRANCE_ISH[3]],
      [FRANCE_ISH[0], FRANCE_ISH[3]],
    ];
    for (const corner of corners) {
      const xy = p.project(corner);
      expect(xy).not.toBeNull();
      if (xy === null) throw new Error('unreachable');
      expect(xy[0]).toBeGreaterThanOrEqual(padding - 0.5);
      expect(xy[0]).toBeLessThanOrEqual(width - padding + 0.5);
      expect(xy[1]).toBeGreaterThanOrEqual(padding - 0.5);
      expect(xy[1]).toBeLessThanOrEqual(height - padding + 0.5);
    }
  });

  it('actually fills the viewport rather than shrinking to a dot', () => {
    const p = createProjection({ width: 800, height: 600, fitTo: FRANCE_ISH, padding: 24 });
    const west = p.project([FRANCE_ISH[0], 46]);
    const east = p.project([FRANCE_ISH[2], 46]);
    if (west === null || east === null) throw new Error('unreachable');
    expect(east[0] - west[0]).toBeGreaterThan(400);
  });

  it('round-trips project -> invert', () => {
    const p = createProjection({ width: 800, height: 600, fitTo: FRANCE_ISH });
    const original: Position = [2.3522, 48.8566];
    const xy = p.project(original);
    if (xy === null) throw new Error('unreachable');
    const back = p.invert(xy);
    if (back === null) throw new Error('unreachable');
    expect(back[0]).toBeCloseTo(original[0], 6);
    expect(back[1]).toBeCloseTo(original[1], 6);
  });

  it('clamps Mercator near the poles instead of returning infinity', () => {
    const p = createProjection({ width: 800, height: 600, fitTo: WORLD, kind: 'mercator' });
    for (const lat of [90, -90, 89.999, MERCATOR_MAX_LAT + 1]) {
      const xy = p.project([0, lat]);
      expect(xy).not.toBeNull();
      if (xy === null) throw new Error('unreachable');
      expect(Number.isFinite(xy[0])).toBe(true);
      expect(Number.isFinite(xy[1])).toBe(true);
    }
    // The clamp collapses everything past the limit onto the same y.
    const atLimit = p.project([0, MERCATOR_MAX_LAT]);
    const atPole = p.project([0, 90]);
    if (atLimit === null || atPole === null) throw new Error('unreachable');
    expect(atPole[1]).toBeCloseTo(atLimit[1], 6);
  });

  it('defaults to Mercator but honours an explicit kind', () => {
    expect(createProjection({ width: 400, height: 400, fitTo: FRANCE_ISH }).kind)
      .toBe('mercator');
    expect(createProjection({ width: 400, height: 400, fitTo: FRANCE_ISH, kind: 'equalEarth' }).kind)
      .toBe('equalEarth');
  });

  it('auto-selects an equal-area projection for polar and world-scale rounds', () => {
    expect(createProjection({ width: 400, height: 400, fitTo: ARCTIC, kind: 'auto' }).kind)
      .toBe('azimuthalEqualArea');
    expect(createProjection({ width: 400, height: 400, fitTo: WORLD, kind: 'auto' }).kind)
      .toBe('naturalEarth1');
    expect(createProjection({ width: 400, height: 400, fitTo: FRANCE_ISH, kind: 'auto' }).kind)
      .toBe('mercator');
  });

  it('keeps a polar round near the centre of the canvas, not at the rim', () => {
    const p = createProjection({ width: 600, height: 600, fitTo: ARCTIC, kind: 'auto' });
    const centre = p.project([0, 77]);
    if (centre === null) throw new Error('unreachable');
    expect(Math.abs(centre[0] - 300)).toBeLessThan(60);
    expect(Math.abs(centre[1] - 300)).toBeLessThan(120);
  });

  it('accepts GeoJSON as the fit target and produces a drawable path', () => {
    const feature: GeoJSON.Feature<GeoJSON.Polygon> = {
      type: 'Feature',
      properties: null,
      geometry: {
        type: 'Polygon',
        coordinates: [[[0, 40], [10, 40], [10, 50], [0, 50], [0, 40]]],
      },
    };
    const p = createProjection({ width: 500, height: 500, fitTo: feature });
    const d = p.path(feature);
    expect(typeof d).toBe('string');
    expect(d ?? '').toMatch(/^M/);
    expect(p.scale).toBeGreaterThan(0);
    expect(p.fittedBBox).toEqual([0, 40, 10, 50]);
  });

  it('survives a degenerate viewport without producing NaN', () => {
    const p = createProjection({ width: 10, height: 10, fitTo: FRANCE_ISH, padding: 24 });
    const xy = p.project([2.35, 48.85]);
    if (xy === null) throw new Error('unreachable');
    expect(Number.isFinite(xy[0])).toBe(true);
    expect(Number.isFinite(xy[1])).toBe(true);
  });
});
