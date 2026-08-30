/**
 * Where to put a country's name.
 *
 * SPEC D2 forbids telling the two countries of a border round apart by colour —
 * two different fills meeting along the hidden border would redraw that border
 * as a seam. The mitigation D2 names is the label, so the label is not
 * decoration here: without it the round is playable but the player cannot tell
 * which shape is which, which is most of the question.
 *
 * A bbox centre is the obvious placement and the wrong one. Norway's bbox
 * centre is in Sweden; Croatia's is in Bosnia; an archipelago's is at sea. For
 * a BORDER round the failure is worse than cosmetic — a label that lands in the
 * neighbour names the wrong country.
 *
 * So the anchor is the pole of inaccessibility: the interior point furthest
 * from the polygon's own boundary, found by grid search and refinement. Two
 * useful properties fall out of that definition for free:
 *
 *  - it is inside the country, including for concave and multi-part shapes;
 *  - it is as far as possible from every edge, and the hidden border IS one of
 *    those edges, so the label cannot sit on the stretch the player has to draw
 *    through.
 *
 * Markers are fed in as points to stay away from, so a label never lands on the
 * crosshair saying "start here".
 *
 * Everything here is pure and in PIXEL space: no React, no DOM, no projection.
 */

export type PixelRing = ReadonlyArray<readonly [number, number]>;
export type PixelPolygon = ReadonlyArray<PixelRing>;

export interface LabelSpot {
  x: number;
  y: number;
  /** Distance to the nearest edge or avoided point. The label's breathing room. */
  clearance: number;
}

/**
 * Below this the label has nowhere to sit that is not touching an edge or a
 * marker, and a name jammed into a sliver is worse than no name. It is also
 * what keeps a country that has been panned almost off-screen from having its
 * label hover in the corner over open sea.
 */
export const MIN_LABEL_CLEARANCE_PX = 21;

/** Cap on the segments any one polygon contributes to the distance test. */
const MAX_SEGMENTS = 480;
/** Initial grid resolution across the polygon's visible box. */
const GRID = 14;
/** Local refinements around the best cell, each on a shrinking step. */
const REFINE_PASSES = 4;

function ringArea(ring: PixelRing): number {
  let sum = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    if (a === undefined || b === undefined) continue;
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(sum) / 2;
}

/** Flattened `[ax, ay, bx, by, ...]`, thinned so the search stays linear-ish. */
function segmentsOf(polygon: PixelPolygon): Float64Array {
  let total = 0;
  for (const ring of polygon) total += ring.length;
  const stride = Math.max(1, Math.ceil(total / MAX_SEGMENTS));
  const out: number[] = [];
  for (const ring of polygon) {
    const n = ring.length;
    if (n < 2) continue;
    for (let i = 0; i < n; i += stride) {
      const a = ring[i];
      const b = ring[Math.min(i + stride, n - 1)];
      if (a === undefined || b === undefined) continue;
      out.push(a[0], a[1], b[0], b[1]);
    }
    // Close the loop back to the first vertex; the thinning above can leave a
    // long final gap, and a gap in the edge set is a hole the search falls in.
    const first = ring[0];
    const last = ring[n - 1];
    if (first !== undefined && last !== undefined) out.push(last[0], last[1], first[0], first[1]);
  }
  return Float64Array.from(out);
}

function pointToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function distanceToEdges(segments: Float64Array, x: number, y: number, ceiling: number): number {
  let best = ceiling;
  for (let i = 0; i + 3 < segments.length; i += 4) {
    const d = pointToSegment(
      x,
      y,
      segments[i] ?? 0,
      segments[i + 1] ?? 0,
      segments[i + 2] ?? 0,
      segments[i + 3] ?? 0,
    );
    if (d < best) {
      best = d;
      // Nothing below the current best can win, and a country's outline is
      // hundreds of segments checked hundreds of times.
      if (best === 0) return 0;
    }
  }
  return best;
}

/** Even-odd ray cast across every ring, so holes correctly read as outside. */
function contains(polygon: PixelPolygon, x: number, y: number): boolean {
  let inside = false;
  for (const ring of polygon) {
    const n = ring.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const a = ring[i];
      const b = ring[j];
      if (a === undefined || b === undefined) continue;
      const ay = a[1];
      const by = b[1];
      if (ay > y !== by > y) {
        const t = (y - ay) / (by - ay);
        if (x < a[0] + t * (b[0] - a[0])) inside = !inside;
      }
    }
  }
  return inside;
}

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function boxOf(polygon: PixelPolygon): Box | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const exterior = polygon[0];
  if (exterior === undefined) return null;
  for (const p of exterior) {
    if (p[0] < x0) x0 = p[0];
    if (p[0] > x1) x1 = p[0];
    if (p[1] < y0) y0 = p[1];
    if (p[1] > y1) y1 = p[1];
  }
  return Number.isFinite(x0) ? { x0, y0, x1, y1 } : null;
}

function intersect(a: Box, b: Box): Box | null {
  const box = {
    x0: Math.max(a.x0, b.x0),
    y0: Math.max(a.y0, b.y0),
    x1: Math.min(a.x1, b.x1),
    y1: Math.min(a.y1, b.y1),
  };
  return box.x1 > box.x0 && box.y1 > box.y0 ? box : null;
}

function distanceToAvoided(
  avoid: ReadonlyArray<readonly [number, number]>,
  x: number,
  y: number,
  ceiling: number,
): number {
  let best = ceiling;
  for (const p of avoid) {
    const d = Math.hypot(x - p[0], y - p[1]);
    if (d < best) best = d;
  }
  return best;
}

/**
 * The best place to put a label inside `polygons`, restricted to the viewport.
 *
 * Returns null when nothing inside the shape has room — a country scrolled off
 * screen, or one reduced to a sliver at the edge — which is the caller's cue to
 * draw no label rather than one floating over open water.
 */
export function labelSpot(
  polygons: readonly PixelPolygon[],
  width: number,
  height: number,
  avoid: ReadonlyArray<readonly [number, number]> = [],
  inset = MIN_LABEL_CLEARANCE_PX,
): LabelSpot | null {
  if (polygons.length === 0 || !(width > 0) || !(height > 0)) return null;

  const viewport: Box = { x0: inset, y0: inset, x1: width - inset, y1: height - inset };
  if (viewport.x1 <= viewport.x0 || viewport.y1 <= viewport.y0) return null;

  // Largest first, and only the few biggest: a country's twentieth island can
  // never win the inscribed-circle contest, and testing it is pure cost.
  const ranked = polygons
    .map((polygon) => ({ polygon, area: polygon[0] === undefined ? 0 : ringArea(polygon[0]) }))
    .sort((a, b) => b.area - a.area)
    .slice(0, 4);

  let overall: LabelSpot | null = null;
  // No point in a distance more precise than "further away than the screen".
  const ceiling = Math.hypot(width, height);

  for (const { polygon } of ranked) {
    const box = boxOf(polygon);
    if (box === null) continue;
    const search = intersect(box, viewport);
    if (search === null) continue;

    const segments = segmentsOf(polygon);
    if (segments.length === 0) continue;

    let bestX = 0;
    let bestY = 0;
    let bestClearance = -1;

    const consider = (x: number, y: number): void => {
      if (x < viewport.x0 || x > viewport.x1 || y < viewport.y0 || y > viewport.y1) return;
      if (!contains(polygon, x, y)) return;
      const clearance = Math.min(
        distanceToEdges(segments, x, y, ceiling),
        distanceToAvoided(avoid, x, y, ceiling),
      );
      if (clearance > bestClearance) {
        bestClearance = clearance;
        bestX = x;
        bestY = y;
      }
    };

    let stepX = (search.x1 - search.x0) / GRID;
    let stepY = (search.y1 - search.y0) / GRID;
    for (let i = 0; i <= GRID; i++) {
      for (let j = 0; j <= GRID; j++) {
        consider(search.x0 + stepX * i, search.y0 + stepY * j);
      }
    }
    if (bestClearance < 0) continue;

    // Hill-climb from whatever the grid found, so the anchor is the real centre
    // of the widest part rather than the nearest grid intersection to it.
    for (let pass = 0; pass < REFINE_PASSES; pass++) {
      const seedX = bestX;
      const seedY = bestY;
      stepX /= 2.5;
      stepY /= 2.5;
      for (let i = -2; i <= 2; i++) {
        for (let j = -2; j <= 2; j++) {
          if (i === 0 && j === 0) continue;
          consider(seedX + stepX * i, seedY + stepY * j);
        }
      }
    }

    if (overall === null || bestClearance > overall.clearance) {
      overall = { x: bestX, y: bestY, clearance: bestClearance };
    }
  }

  if (overall === null || overall.clearance < MIN_LABEL_CLEARANCE_PX) return null;
  return overall;
}
