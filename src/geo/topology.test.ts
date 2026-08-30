import { describe, expect, it } from 'vitest';
import {
  borderEndpoints,
  countryFeature,
  idOf,
  landFeature,
  neighbors,
  sharedBorder,
} from './topology';
import type { AnyTopology } from './topology';
import { pathLengthKm } from './geometry';

/**
 * Hand-built topologies. Real world-atlas files are agent B's job and are far
 * too large to reason about; these encode the exact arc-sharing situations
 * `sharedBorder` has to survive, with coordinates simple enough that the
 * expected answer is obvious by inspection.
 *
 * No `transform` member, so arc coordinates are absolute (TopoJSON spec 2.1.2).
 */

/** Two squares meeting along lon=10, plus an unrelated square far to the east. */
const SIMPLE: AnyTopology = {
  type: 'Topology',
  arcs: [
    [[10, 0], [10, 10]],                       // 0: shared A|B
    [[10, 10], [0, 10], [0, 0], [10, 0]],      // 1: A exterior
    [[10, 0], [20, 0], [20, 10], [10, 10]],    // 2: B exterior
    [[30, 0], [40, 0], [40, 10], [30, 10], [30, 0]], // 3: C, disjoint
  ],
  objects: {
    countries: {
      type: 'GeometryCollection',
      geometries: [
        { type: 'Polygon', id: 'AAA', properties: { name: 'Aland' }, arcs: [[0, 1]] },
        { type: 'Polygon', id: 'BBB', properties: { name: 'Bland' }, arcs: [[2, -1]] },
        { type: 'Polygon', id: 'CCC', properties: { name: 'Cland' }, arcs: [[3]] },
      ],
    },
  },
};

/**
 * The same two countries, but their shared boundary is stored as TWO arcs that
 * meet at [10,4] — which is what really happens wherever a third country or a
 * coastline touches the border. `sharedBorder` must stitch them back together.
 */
const SPLIT_ARCS: AnyTopology = {
  type: 'Topology',
  arcs: [
    [[10, 0], [10, 4]],                     // 0: shared, southern half
    [[10, 4], [10, 10]],                    // 1: shared, northern half
    [[10, 10], [0, 10], [0, 0], [10, 0]],   // 2: A exterior
    [[10, 0], [20, 0], [20, 10], [10, 10]], // 3: B exterior
  ],
  objects: {
    countries: {
      type: 'GeometryCollection',
      geometries: [
        { type: 'Polygon', id: 'AAA', properties: {}, arcs: [[0, 1, 2]] },
        { type: 'Polygon', id: 'BBB', properties: {}, arcs: [[3, -2, -1]] },
      ],
    },
  },
};

/**
 * A border interrupted by a lake (lat 3..5): A and B share two genuinely
 * disjoint segments, 3 degrees and 5 degrees long. This is the enclave /
 * split-border case the game has to render as two separate anchored arcs.
 */
const LAKE_SPLIT: AnyTopology = {
  type: 'Topology',
  arcs: [
    [[10, 0], [10, 3]],                       // 0: shared A|B, southern (3 deg)
    [[10, 3], [9, 3], [9, 5], [10, 5]],       // 1: A|lake
    [[10, 5], [10, 10]],                      // 2: shared A|B, northern (5 deg)
    [[10, 10], [0, 10], [0, 0], [10, 0]],     // 3: A exterior
    [[10, 3], [11, 3], [11, 5], [10, 5]],     // 4: B|lake
    [[10, 0], [20, 0], [20, 10], [10, 10]],   // 5: B exterior
  ],
  objects: {
    countries: {
      type: 'GeometryCollection',
      geometries: [
        { type: 'Polygon', id: 'AAA', properties: {}, arcs: [[0, 1, 2, 3]] },
        { type: 'Polygon', id: 'BBB', properties: {}, arcs: [[5, -3, -5, -1]] },
        { type: 'Polygon', id: 'LAKE', properties: {}, arcs: [[1, -5]] },
      ],
    },
  },
};

describe('countryFeature', () => {
  it('resolves by geometry id and by a name property', () => {
    const byId = countryFeature(SIMPLE, 'AAA');
    expect(byId.type).toBe('Feature');
    expect(byId.geometry.type).toBe('Polygon');

    const byName = countryFeature(SIMPLE, 'Bland');
    expect(byName.properties?.['name']).toBe('Bland');
  });

  it('is case-insensitive, because data sources are not consistent', () => {
    expect(countryFeature(SIMPLE, 'aaa').properties?.['name']).toBe('Aland');
  });

  it('throws for an unknown id rather than silently returning nothing', () => {
    expect(() => countryFeature(SIMPLE, 'ZZZ')).toThrow(/matches id/);
  });
});

describe('landFeature', () => {
  it('merges every country into one border-free outline', () => {
    const land = landFeature(SIMPLE);
    expect(land.type).toBe('Feature');
    expect(land.geometry.type).toBe('MultiPolygon');
    if (land.geometry.type !== 'MultiPolygon') throw new Error('unreachable');
    // A and B dissolve into one polygon; C stays separate.
    expect(land.geometry.coordinates.length).toBe(2);
    // The internal A|B boundary must be gone — that is the whole point.
    const flat = JSON.stringify(land.geometry.coordinates);
    expect(flat).not.toContain('[10,5]');
  });
});

describe('sharedBorder', () => {
  it('extracts only the arc shared by the two named countries', () => {
    const lines = sharedBorder(SIMPLE, 'AAA', 'BBB');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toEqual([[10, 0], [10, 10]]);
  });

  it('is symmetric in its arguments', () => {
    expect(sharedBorder(SIMPLE, 'BBB', 'AAA')).toEqual(sharedBorder(SIMPLE, 'AAA', 'BBB'));
  });

  it('returns nothing for countries that do not touch', () => {
    expect(sharedBorder(SIMPLE, 'AAA', 'CCC')).toEqual([]);
  });

  it('stitches arcs that were split at a junction into one polyline', () => {
    const lines = sharedBorder(SPLIT_ARCS, 'AAA', 'BBB');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toEqual([[10, 0], [10, 4], [10, 10]]);
  });

  it('returns multiple lines, longest first, for a border split by a lake', () => {
    const lines = sharedBorder(LAKE_SPLIT, 'AAA', 'BBB');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toEqual([[10, 5], [10, 10]]);   // 5 degrees
    expect(lines[1]).toEqual([[10, 0], [10, 3]]);    // 3 degrees
    expect(pathLengthKm(lines[0]!)).toBeGreaterThan(pathLengthKm(lines[1]!));
  });
});

describe('borderEndpoints', () => {
  it('returns the ends of the longest arc as the draw-from / draw-to anchors', () => {
    expect(borderEndpoints(sharedBorder(SIMPLE, 'AAA', 'BBB')))
      .toEqual([[10, 0], [10, 10]]);
  });

  it('picks the longest arc when the border is split', () => {
    expect(borderEndpoints(sharedBorder(LAKE_SPLIT, 'AAA', 'BBB')))
      .toEqual([[10, 5], [10, 10]]);
  });

  it('returns an approximate diameter for a fully enclosed (ring) border', () => {
    const ring = [[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]] as Array<[number, number]>;
    const ends = borderEndpoints([ring]);
    expect(ends).not.toBeNull();
    if (ends === null) throw new Error('unreachable');
    // Opposite corners of the square, in some order.
    const asSet = new Set(ends.map((p) => `${p[0]},${p[1]}`));
    expect(asSet.size).toBe(2);
    expect(pathLengthKm([ends[0], ends[1]])).toBeGreaterThan(300);
  });

  it('returns null when there is no shared border at all', () => {
    expect(borderEndpoints([])).toBeNull();
  });
});

describe('neighbors', () => {
  it('reports only countries that actually share a land border', () => {
    const map = neighbors(SIMPLE);
    expect(map.get('aaa')).toEqual(['bbb']);
    expect(map.get('bbb')).toEqual(['aaa']);
    expect(map.get('ccc')).toEqual([]);
  });

  it('includes every country sharing an arc, lakes included', () => {
    const map = neighbors(LAKE_SPLIT);
    expect(map.get('aaa')?.sort()).toEqual(['bbb', 'lake']);
  });
});

describe('idOf', () => {
  it('prefers the geometry id over its properties', () => {
    const geometry = SIMPLE.objects['countries'];
    if (geometry === undefined || geometry.type !== 'GeometryCollection') {
      throw new Error('unreachable');
    }
    expect(idOf(geometry.geometries[0]!)).toBe('aaa');
  });
});
