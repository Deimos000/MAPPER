/** @vitest-environment jsdom */

/**
 * The camera, through the real component.
 *
 * ## The test this file exists for
 *
 * "the same geographic line, drawn at several zooms and pans, grades to the
 * same score". If `unproject` ever stops inverting the FULL transform chain —
 * the fitted projection, the camera folded into it, and the part of a gesture
 * that has not been reprojected yet — then nothing looks broken. The ink still
 * follows the finger, the round still grades, a number still appears. It is
 * simply the wrong number, every time, forever. No screenshot catches that and
 * no type prevents it; this does.
 *
 * Everything here runs with `prefers-reduced-motion` on, so a stepped zoom
 * lands synchronously and the assertions are about the camera rather than about
 * an animation's timing. One test at the bottom turns it off again and checks
 * that the animation exists at all.
 */

import { readFileSync } from 'node:fs';
import { createRef } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { generateRound } from '@/game/rounds';
import type { GameData } from '@/game/rounds';
import type { GameMode, Round } from '@/game/types';
import type { DrawnStroke, Line, Position } from '@/geo/types';
import { grade } from '@/scoring';
import { useGameStore } from '@/game/store';

import { MapStage } from './MapStage';
import type { MapStageHandle } from './MapStage';
import { MIN_ZOOM, ZOOM_STEP, projectionForCamera } from './camera';
import { SETTLE_MS } from './useMapCamera';
import type { Camera } from './camera';

const WIDTH = 900;
const HEIGHT = 620;

/** See the note in MapStage.test.tsx: `new URL(..., import.meta.url)` is
 *  rewritten by Vite in web mode and cannot read the shipped data. */
const HERE = decodeURIComponent(import.meta.url.replace(/^file:\/\//, ''));
const DATA_DIR = `${HERE.slice(0, HERE.indexOf('/src/'))}/public/data/`;

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(`${DATA_DIR}${file}`, 'utf8')) as T;
}

const data: GameData = {
  countries50: readJson('countries-50m.topo.json'),
  countries110: readJson('countries-110m.topo.json'),
  land50: readJson('land-50m.topo.json'),
  rivers: readJson('rivers-50m.geo.json'),
  riversIndex: readJson('rivers-index.json'),
  capitals: readJson('capitals.geo.json'),
  countryMeta: readJson('country-meta.json'),
};

const ROUNDS: Record<GameMode, Round> = {
  border: generateRound({ mode: 'border', difficulty: 'medium', seed: 'zoom-border' }, data),
  country: generateRound({ mode: 'country', difficulty: 'medium', seed: 'zoom-country' }, data),
  river: generateRound({ mode: 'river', difficulty: 'medium', seed: 'zoom-river' }, data),
};

/** Flipped by the one test that wants the animation back. */
let reduceMotion = true;

function stubRect(width: number, height: number): void {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () =>
      ({
        width,
        height,
        top: 0,
        left: 0,
        right: width,
        bottom: height,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect,
  );
}

beforeAll(() => {
  class StubResizeObserver implements ResizeObserver {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  globalThis.ResizeObserver = StubResizeObserver;
  HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement['getContext'];

  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string): MediaQueryList =>
      ({
        matches: reduceMotion && query.includes('prefers-reduced-motion'),
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList,
  });
});

beforeEach(() => {
  reduceMotion = true;
  useGameStore.setState({ data });
  stubRect(WIDTH, HEIGHT);
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// input helpers
// ---------------------------------------------------------------------------

interface PointerInit {
  pointerId: number;
  clientX: number;
  clientY: number;
  isPrimary?: boolean;
  button?: number;
  pointerType?: string;
}

function pointer(target: Element, type: string, init: PointerInit): void {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, {
    pointerId: init.pointerId,
    pointerType: init.pointerType ?? 'mouse',
    isPrimary: init.isPrimary ?? true,
    button: init.button ?? 0,
    buttons: 1,
    clientX: init.clientX,
    clientY: init.clientY,
  });
  fireEvent(target, event);
}

function wheel(target: Element, deltaY: number, at: [number, number], ctrlKey = false): void {
  const event = new Event('wheel', { bubbles: true, cancelable: true });
  Object.assign(event, {
    deltaY,
    deltaX: 0,
    deltaMode: 0,
    ctrlKey,
    metaKey: false,
    clientX: at[0],
    clientY: at[1],
  });
  fireEvent(target, event);
}

/** Draw a polyline through exactly these screen points. */
function strokeThrough(canvas: Element, points: ReadonlyArray<readonly [number, number]>, id = 1): void {
  const first = points[0];
  const last = points[points.length - 1];
  if (first === undefined || last === undefined) return;
  pointer(canvas, 'pointerdown', { pointerId: id, clientX: first[0], clientY: first[1] });
  for (let i = 1; i < points.length; i++) {
    const p = points[i];
    if (p === undefined) continue;
    pointer(canvas, 'pointermove', { pointerId: id, clientX: p[0], clientY: p[1] });
  }
  pointer(canvas, 'pointerup', { pointerId: id, clientX: last[0], clientY: last[1] });
}

/** Drag with the middle button, which is the desktop pan gesture. */
function panDrag(canvas: Element, from: [number, number], by: [number, number], id = 9): void {
  pointer(canvas, 'pointerdown', {
    pointerId: id,
    clientX: from[0],
    clientY: from[1],
    button: 1,
  });
  for (let i = 1; i <= 4; i++) {
    pointer(canvas, 'pointermove', {
      pointerId: id,
      clientX: from[0] + (by[0] * i) / 4,
      clientY: from[1] + (by[1] * i) / 4,
    });
  }
  pointer(canvas, 'pointerup', { pointerId: id, clientX: from[0] + by[0], clientY: from[1] + by[1] });
}

/** Where `zoomAbout(identity, z, centre)` — every stepped zoom — leaves the camera. */
function centred(zoom: number): Camera {
  return { zoom, x: (WIDTH / 2) * (1 - zoom), y: (HEIGHT / 2) * (1 - zoom) };
}

/** `screen = zoom * base + (x, y)`: the whole camera, in one line, by hand. */
function toScreen(camera: Camera, p: readonly [number, number]): [number, number] {
  return [camera.zoom * p[0] + camera.x, camera.zoom * p[1] + camera.y];
}

function parseSubpaths(d: string): Array<Array<[number, number]>> {
  const out: Array<Array<[number, number]>> = [];
  for (const chunk of d.split(/(?=M)/)) {
    const numbers = chunk.match(/-?\d+(?:\.\d+)?/g);
    if (numbers === null) continue;
    const points: Array<[number, number]> = [];
    for (let i = 0; i + 1 < numbers.length; i += 2) {
      const x = Number(numbers[i]);
      const y = Number(numbers[i + 1]);
      if (Number.isFinite(x) && Number.isFinite(y)) points.push([x, y]);
    }
    if (points.length >= 2) out.push(points);
  }
  return out;
}

const noop = (): void => {};

// ---------------------------------------------------------------------------
// THE test
// ---------------------------------------------------------------------------

/**
 * A believable attempt: the stretch of the round's own answer that runs through
 * the middle of the screen, resampled to an even spacing.
 *
 * Tracing the truth rather than drawing an arbitrary diagonal matters for one
 * reason — a wrong line scores near zero, and near zero the grading curve is
 * flat enough that two DIFFERENT lines would also score the same. The
 * invariance has to be demonstrated somewhere the score is actually sensitive
 * to where the line is.
 *
 * The window is sized so every sample is still on screen at the largest camera
 * the test uses, and the spacing so that the recorder's 3 px thinning drops
 * nothing at the smallest — otherwise the strokes would differ in how many
 * samples survived and the test would be measuring the thinning.
 */
function traceThroughCentre(
  round: Round,
  halfWidth: number,
  halfHeight: number,
  spacingPx: number,
): Array<[number, number]> {
  const projection = projectionForCamera(
    {
      width: WIDTH,
      height: HEIGHT,
      fitTo: round.view.fitTo,
      padding: round.view.padding,
      kind: round.view.kind,
    },
    centred(1),
    32,
  );
  const inside = (p: [number, number]): boolean =>
    Math.abs(p[0] - WIDTH / 2) <= halfWidth && Math.abs(p[1] - HEIGHT / 2) <= halfHeight;

  let best: Array<[number, number]> = [];
  let run: Array<[number, number]> = [];
  for (const position of round.target.truth) {
    const xy = projection.project(position);
    if (xy === null || !inside(xy)) {
      if (run.length > best.length) best = run;
      run = [];
      continue;
    }
    run.push(xy);
  }
  if (run.length > best.length) best = run;

  // Even spacing, walked along the polyline, so no two samples land closer
  // than the recorder's own thinning threshold at any zoom under test.
  const out: Array<[number, number]> = [];
  let carried = 0;
  for (let i = 0; i < best.length - 1; i++) {
    const a = best[i] as [number, number];
    const b = best[i + 1] as [number, number];
    if (out.length === 0) out.push(a);
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let travelled = spacingPx - carried;
    while (travelled <= length) {
      const t = travelled / length;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      travelled += spacingPx;
    }
    carried = length - (travelled - spacingPx);
  }
  return out;
}

describe('a score does not depend on the camera', () => {
  it('grades one geographic line identically zoomed out, framed, zoomed in and panned', () => {
    const round = ROUNDS.border;
    const ref = createRef<MapStageHandle>();
    const commits: DrawnStroke[] = [];

    const zoomIn = ZOOM_STEP ** 2;
    const zoomOut = ZOOM_STEP ** -2;
    // Fits on screen at `zoomIn` even after the pan below, and 10 base pixels
    // apart is still 3.9 on screen at `zoomOut`.
    const BASE = traceThroughCentre(round, 125, 100, 10);
    expect(BASE.length).toBeGreaterThan(10);

    render(
      <MapStage
        ref={ref}
        round={round}
        phase="ready"
        attempt={null}
        onCommitStroke={(stroke) => commits.push(stroke)}
        data={data}
      />,
    );
    const canvas = screen.getByTestId('ink-canvas');

    const drawAt = (camera: Camera, id: number): DrawnStroke => {
      const before = commits.length;
      strokeThrough(canvas, BASE.map((p) => toScreen(camera, p)), id);
      const stroke = commits[before];
      expect(stroke).toBeDefined();
      if (stroke === undefined) throw new Error('no stroke committed');
      return stroke;
    };

    // 1. The round's own framing.
    expect(ref.current?.getZoom()).toBe(1);
    const atOne = drawAt(centred(1), 1);

    // 2. Pulled back, which is the thing the player actually asked for: ocean
    //    and neighbouring land on screen for orientation.
    act(() => {
      ref.current?.zoomOut();
      ref.current?.zoomOut();
    });
    expect(ref.current?.getZoom()).toBeCloseTo(zoomOut, 10);
    const atOut = drawAt(centred(zoomOut), 2);

    // 3. Zoomed in.
    act(() => {
      ref.current?.resetView();
      ref.current?.zoomIn();
      ref.current?.zoomIn();
    });
    expect(ref.current?.getZoom()).toBeCloseTo(zoomIn, 10);
    const atIn = drawAt(centred(zoomIn), 3);

    // 4. And panned, so the camera's TRANSLATION is exercised and not only its
    //    scale — a transform chain can be right about one and wrong about the
    //    other.
    panDrag(canvas, [700, 520], [90, -60]);
    const panned: Camera = {
      zoom: zoomIn,
      x: centred(zoomIn).x + 90,
      y: centred(zoomIn).y - 60,
    };
    const atPanned = drawAt(panned, 4);

    // The geography first: four cameras, one line.
    const reference = atOne.points;
    for (const [name, stroke] of [
      ['0.39x', atOut],
      ['2.56x', atIn],
      ['2.56x panned', atPanned],
    ] as const) {
      expect(stroke.points.length, name).toBe(reference.length);
      let worst = 0;
      for (let i = 0; i < reference.length; i++) {
        const a = reference[i] as Position;
        const b = stroke.points[i] as Position;
        worst = Math.max(worst, Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]));
      }
      expect(worst, `${name}: max lon/lat divergence in degrees`).toBeLessThan(1e-6);
    }

    // And then the thing that actually reaches the player.
    const truth = round.target.truth as Line;
    const ctx = { toleranceKm: round.target.toleranceKm, closed: round.target.closed };
    const scores = [atOne, atOut, atIn, atPanned].map((s) => grade(s, truth, ctx).score);
    // eslint-disable-next-line no-console
    console.log(
      `[zoom invariance] ${BASE.length} samples, scores`
        + ` 1x/${zoomOut.toFixed(2)}x/${zoomIn.toFixed(2)}x/panned = ${scores.join(' / ')}`,
    );
    for (const score of scores) expect(score).toBe(scores[0]);
    // A degenerate 0 everywhere would satisfy the equality without proving
    // anything: the line has to be somewhere the grading curve is steep.
    expect(scores[0]).toBeGreaterThan(20);
  });

  it('is still exact mid-gesture, before the paths have been rebuilt', () => {
    // A wheel gesture defers its reprojection, so for ~130 ms the map on screen
    // is the OLD paths under a cheap transform. A stroke started in that window
    // must land in exactly the same place as one started after it settles.
    const round = ROUNDS.border;
    const commits: DrawnStroke[] = [];
    render(
      <MapStage
        round={round}
        phase="ready"
        attempt={null}
        onCommitStroke={(stroke) => commits.push(stroke)}
        data={data}
      />,
    );
    const canvas = screen.getByTestId('ink-canvas');
    const anchor: [number, number] = [420, 300];

    const probe = (id: number): Position => {
      strokeThrough(
        canvas,
        [anchor, [anchor[0] + 20, anchor[1] + 15], [anchor[0] + 40, anchor[1] + 30]],
        id,
      );
      const stroke = commits[commits.length - 1];
      const first = stroke?.points[0];
      if (first === undefined) throw new Error('no stroke committed');
      return first;
    };

    const before = probe(1);
    // A wheel event zooms about the cursor, which is the anchor itself, so the
    // geography under it must not move at all.
    wheel(canvas, -240, anchor);
    const midGesture = probe(2);

    expect(Math.abs(midGesture[0] - before[0])).toBeLessThan(1e-6);
    expect(Math.abs(midGesture[1] - before[1])).toBeLessThan(1e-6);
  });
});

// ---------------------------------------------------------------------------
// gestures
// ---------------------------------------------------------------------------

describe('zoom to the cursor', () => {
  it('holds the geography under the wheel, not the centre of the screen', async () => {
    const commits: DrawnStroke[] = [];
    render(
      <MapStage
        round={ROUNDS.border}
        phase="ready"
        attempt={null}
        onCommitStroke={(stroke) => commits.push(stroke)}
        data={data}
      />,
    );
    const canvas = screen.getByTestId('ink-canvas');
    const cursor: [number, number] = [660, 180];

    const probe = (id: number): Position => {
      strokeThrough(canvas, [cursor, [cursor[0] - 25, cursor[1] + 20], [cursor[0] - 50, cursor[1] + 40]], id);
      const first = commits[commits.length - 1]?.points[0];
      if (first === undefined) throw new Error('no stroke committed');
      return first;
    };

    const before = probe(1);
    wheel(canvas, -300, cursor);
    wheel(canvas, -300, cursor);
    // Past the settle, so this exercises the rebuilt projection rather than the
    // pending transform.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, SETTLE_MS + 90));
    });
    const after = probe(2);

    expect(Math.abs(after[0] - before[0])).toBeLessThan(1e-6);
    expect(Math.abs(after[1] - before[1])).toBeLessThan(1e-6);
  });

  it('treats a ctrl+wheel trackpad pinch as a zoom too', () => {
    const ref = createRef<MapStageHandle>();
    render(
      <MapStage ref={ref} round={ROUNDS.border} phase="ready" attempt={null} onCommitStroke={noop} data={data} />,
    );
    wheel(screen.getByTestId('ink-canvas'), -40, [450, 310], true);
    expect(ref.current?.getZoom()).toBeGreaterThan(1);
  });
});

describe('a stroke in progress owns the camera', () => {
  it('ignores a wheel event mid-stroke, and does NOT abandon the stroke', () => {
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const ref = createRef<MapStageHandle>();
    render(
      <MapStage
        ref={ref}
        round={ROUNDS.border}
        phase="drawing"
        attempt={null}
        onCommitStroke={onCommit}
        onCancelStroke={onCancel}
        data={data}
      />,
    );
    const canvas = screen.getByTestId('ink-canvas');

    pointer(canvas, 'pointerdown', { pointerId: 1, clientX: 260, clientY: 220 });
    for (let i = 1; i <= 20; i++) {
      pointer(canvas, 'pointermove', { pointerId: 1, clientX: 260 + i * 9, clientY: 220 + i * 4 });
    }
    // The player rolls the wheel by accident with the pen down. Applying it
    // would change the projection under a half-drawn line, and MapStage would
    // then throw the line away — so it is refused outright.
    wheel(canvas, -400, [400, 260]);
    for (let i = 21; i <= 40; i++) {
      pointer(canvas, 'pointermove', { pointerId: 1, clientX: 260 + i * 9, clientY: 220 + i * 4 });
    }
    pointer(canvas, 'pointerup', { pointerId: 1, clientX: 620, clientY: 380 });

    expect(ref.current?.getZoom()).toBe(1);
    expect(onCancel).not.toHaveBeenCalled();
    expect(onCommit).toHaveBeenCalledTimes(1);
    const stroke = onCommit.mock.calls[0]?.[0] as DrawnStroke;
    expect(stroke.points.length).toBeGreaterThan(20);
  });

  it('refuses the keyboard and the buttons while the pen is down', () => {
    const ref = createRef<MapStageHandle>();
    render(
      <MapStage ref={ref} round={ROUNDS.border} phase="drawing" attempt={null} onCommitStroke={noop} data={data} />,
    );
    const canvas = screen.getByTestId('ink-canvas');
    pointer(canvas, 'pointerdown', { pointerId: 1, clientX: 300, clientY: 240 });
    pointer(canvas, 'pointermove', { pointerId: 1, clientX: 360, clientY: 280 });

    act(() => {
      ref.current?.zoomIn();
    });
    fireEvent.keyDown(document.body, { key: '+' });
    expect(ref.current?.getZoom()).toBe(1);

    pointer(canvas, 'pointerup', { pointerId: 1, clientX: 420, clientY: 320 });
  });

  it('hands a two-finger gesture the camera, and reports the stroke it took', () => {
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const ref = createRef<MapStageHandle>();
    render(
      <MapStage
        ref={ref}
        round={ROUNDS.border}
        phase="drawing"
        attempt={null}
        onCommitStroke={onCommit}
        onCancelStroke={onCancel}
        data={data}
      />,
    );
    const canvas = screen.getByTestId('ink-canvas');

    pointer(canvas, 'pointerdown', { pointerId: 1, clientX: 380, clientY: 300, pointerType: 'touch' });
    for (let i = 1; i <= 8; i++) {
      pointer(canvas, 'pointermove', {
        pointerId: 1,
        clientX: 380 + i * 8,
        clientY: 300,
        pointerType: 'touch',
      });
    }
    // Second finger: the gesture becomes a pinch and the partial stroke goes.
    pointer(canvas, 'pointerdown', {
      pointerId: 2,
      clientX: 520,
      clientY: 380,
      pointerType: 'touch',
      isPrimary: false,
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(ref.current?.hasInk()).toBe(false);

    // Spread the fingers apart: that is a zoom in.
    pointer(canvas, 'pointermove', { pointerId: 1, clientX: 300, clientY: 240, pointerType: 'touch' });
    pointer(canvas, 'pointermove', { pointerId: 2, clientX: 640, clientY: 470, pointerType: 'touch' });
    pointer(canvas, 'pointerup', { pointerId: 2, clientX: 640, clientY: 470, pointerType: 'touch' });
    pointer(canvas, 'pointerup', { pointerId: 1, clientX: 300, clientY: 240, pointerType: 'touch' });

    expect(ref.current?.getZoom()).toBeGreaterThan(1.2);
    // The abandoned stroke is not an answer, so it was never graded.
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('lets the finger that ended a pinch draw again once it lifts', () => {
    const onCommit = vi.fn();
    render(
      <MapStage
        round={ROUNDS.border}
        phase="ready"
        attempt={null}
        onCommitStroke={onCommit}
        data={data}
      />,
    );
    const canvas = screen.getByTestId('ink-canvas');
    pointer(canvas, 'pointerdown', { pointerId: 1, clientX: 380, clientY: 300, pointerType: 'touch' });
    pointer(canvas, 'pointerdown', {
      pointerId: 2,
      clientX: 520,
      clientY: 380,
      pointerType: 'touch',
      isPrimary: false,
    });
    pointer(canvas, 'pointermove', { pointerId: 2, clientX: 600, clientY: 440, pointerType: 'touch' });
    // One finger lifts; the one still down must NOT start drawing from the
    // middle of a pinch.
    pointer(canvas, 'pointerup', { pointerId: 2, clientX: 600, clientY: 440, pointerType: 'touch' });
    pointer(canvas, 'pointermove', { pointerId: 1, clientX: 300, clientY: 250, pointerType: 'touch' });
    pointer(canvas, 'pointerup', { pointerId: 1, clientX: 300, clientY: 250, pointerType: 'touch' });
    expect(onCommit).not.toHaveBeenCalled();

    strokeThrough(canvas, [
      [260, 220],
      [340, 260],
      [420, 300],
      [500, 340],
    ], 7);
    expect(onCommit).toHaveBeenCalledTimes(1);
  });
});

describe('panning', () => {
  it('cannot push the round off the screen', () => {
    const commits: DrawnStroke[] = [];
    render(
      <MapStage
        round={ROUNDS.border}
        phase="ready"
        attempt={null}
        onCommitStroke={(stroke) => commits.push(stroke)}
        data={data}
      />,
    );
    const canvas = screen.getByTestId('ink-canvas');
    // A pan far beyond anything a hand could produce, four times over.
    for (const by of [
      [9000, 9000],
      [9000, -9000],
      [-9000, 9000],
      [-9000, -9000],
    ] as Array<[number, number]>) {
      panDrag(canvas, [450, 310], by);
    }

    // The clamp rule stated as the player would state it: the middle of the
    // screen is still inside the round's own framing.
    strokeThrough(canvas, [
      [450, 310],
      [480, 330],
      [510, 350],
    ]);
    const centre = commits[commits.length - 1]?.points[0];
    expect(centre).toBeDefined();
    if (centre === undefined) return;

    const framing = projectionForCamera(
      {
        width: WIDTH,
        height: HEIGHT,
        fitTo: ROUNDS.border.view.fitTo,
        padding: ROUNDS.border.view.padding,
        kind: ROUNDS.border.view.kind,
      },
      centred(1),
      32,
    );
    const back = framing.project(centre);
    expect(back).not.toBeNull();
    if (back === null) return;
    expect(back[0]).toBeGreaterThanOrEqual(-0.5);
    expect(back[0]).toBeLessThanOrEqual(WIDTH + 0.5);
    expect(back[1]).toBeGreaterThanOrEqual(-0.5);
    expect(back[1]).toBeLessThanOrEqual(HEIGHT + 0.5);
  });

  it('pans on a plain drag once there is nothing left to draw', () => {
    const onCommit = vi.fn();
    const ref = createRef<MapStageHandle>();
    render(
      <MapStage
        ref={ref}
        round={ROUNDS.border}
        phase="revealed"
        attempt={null}
        onCommitStroke={onCommit}
        data={data}
      />,
    );
    const canvas = screen.getByTestId('ink-canvas');
    pointer(canvas, 'pointerdown', { pointerId: 1, clientX: 400, clientY: 300 });
    pointer(canvas, 'pointermove', { pointerId: 1, clientX: 460, clientY: 340 });
    pointer(canvas, 'pointerup', { pointerId: 1, clientX: 460, clientY: 340 });
    expect(onCommit).not.toHaveBeenCalled();
  });
});

describe('the framing', () => {
  it('comes back on resetView, and with it the geography under every pixel', () => {
    const commits: DrawnStroke[] = [];
    const ref = createRef<MapStageHandle>();
    render(
      <MapStage
        ref={ref}
        round={ROUNDS.border}
        phase="ready"
        attempt={null}
        onCommitStroke={(stroke) => commits.push(stroke)}
        data={data}
      />,
    );
    const canvas = screen.getByTestId('ink-canvas');
    const probe = (id: number): Position => {
      strokeThrough(canvas, [[300, 240], [350, 280], [400, 320]], id);
      const first = commits[commits.length - 1]?.points[0];
      if (first === undefined) throw new Error('no stroke committed');
      return first;
    };

    const framed = probe(1);
    act(() => {
      ref.current?.zoomIn();
      ref.current?.zoomIn();
    });
    panDrag(canvas, [500, 400], [-140, 90]);
    expect(ref.current?.getZoom()).toBeGreaterThan(2);

    act(() => {
      ref.current?.resetView();
    });
    expect(ref.current?.getZoom()).toBe(1);

    const restored = probe(2);
    expect(Math.abs(restored[0] - framed[0])).toBeLessThan(1e-9);
    expect(Math.abs(restored[1] - framed[1])).toBeLessThan(1e-9);
  });

  it('resets when a new round is dealt', () => {
    const ref = createRef<MapStageHandle>();
    const props = { ref, phase: 'ready' as const, attempt: null, onCommitStroke: noop, data };
    const { rerender } = render(<MapStage {...props} round={ROUNDS.border} />);
    act(() => {
      ref.current?.zoomIn();
      ref.current?.zoomIn();
    });
    expect(ref.current?.getZoom()).toBeGreaterThan(2);

    rerender(<MapStage {...props} round={ROUNDS.river} />);
    // A round arriving under the last one's camera would be framed by
    // accident, which is the one thing the generator's framing exists to
    // prevent.
    expect(ref.current?.getZoom()).toBe(1);
  });

  it('reports every change of zoom to the shell', () => {
    const onZoomChange = vi.fn();
    const ref = createRef<MapStageHandle>();
    render(
      <MapStage
        ref={ref}
        round={ROUNDS.border}
        phase="ready"
        attempt={null}
        onCommitStroke={noop}
        onZoomChange={onZoomChange}
        data={data}
      />,
    );
    onZoomChange.mockClear();
    act(() => {
      ref.current?.zoomIn();
    });
    expect(onZoomChange).toHaveBeenLastCalledWith(ZOOM_STEP);
    act(() => {
      ref.current?.resetView();
    });
    expect(onZoomChange).toHaveBeenLastCalledWith(1);
  });

  it('drives the keyboard from +, - and 0', () => {
    const ref = createRef<MapStageHandle>();
    render(
      <MapStage ref={ref} round={ROUNDS.border} phase="ready" attempt={null} onCommitStroke={noop} data={data} />,
    );
    fireEvent.keyDown(document.body, { key: '+' });
    expect(ref.current?.getZoom()).toBeCloseTo(ZOOM_STEP, 10);
    fireEvent.keyDown(document.body, { key: '-' });
    expect(ref.current?.getZoom()).toBeCloseTo(1, 10);
    fireEvent.keyDown(document.body, { key: '+' });
    fireEvent.keyDown(document.body, { key: '0' });
    expect(ref.current?.getZoom()).toBe(1);
  });

  it('leaves the keyboard alone when something else is focused', () => {
    const ref = createRef<MapStageHandle>();
    render(
      <MapStage ref={ref} round={ROUNDS.border} phase="ready" attempt={null} onCommitStroke={noop} data={data} />,
    );
    const input = document.createElement('input');
    document.body.appendChild(input);
    fireEvent.keyDown(input, { key: '+' });
    expect(ref.current?.getZoom()).toBe(1);
    input.remove();
  });

  it('offers on-screen controls, and lets a shell turn them off', () => {
    const ref = createRef<MapStageHandle>();
    const { unmount } = render(
      <MapStage ref={ref} round={ROUNDS.border} phase="ready" attempt={null} onCommitStroke={noop} data={data} />,
    );
    fireEvent.click(screen.getByLabelText('Zoom in'));
    expect(ref.current?.getZoom()).toBeCloseTo(ZOOM_STEP, 10);
    fireEvent.click(screen.getByLabelText("Reset the view to this round's framing"));
    expect(ref.current?.getZoom()).toBe(1);
    unmount();

    render(
      <MapStage
        round={ROUNDS.border}
        phase="ready"
        attempt={null}
        onCommitStroke={noop}
        data={data}
        zoomControls={false}
      />,
    );
    expect(screen.queryByTestId('zoom-controls')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// culling
// ---------------------------------------------------------------------------

describe('geometry that scrolls into view', () => {
  it('renders the coast and islands the round was never framed on', () => {
    const round = ROUNDS.country;
    const ref = createRef<MapStageHandle>();
    const { container } = render(
      <MapStage ref={ref} round={round} phase="ready" attempt={null} onCommitStroke={noop} data={data} />,
    );

    const landPath = (): string =>
      container.querySelector('[data-layer="land"]')?.getAttribute('d') ?? '';
    const framedSubpaths = parseSubpaths(landPath()).length;
    expect(framedSubpaths).toBeGreaterThan(0);

    act(() => {
      for (let i = 0; i < 4; i++) ref.current?.zoomOut();
    });
    expect(ref.current?.getZoom()).toBe(MIN_ZOOM);

    const zoomedOut = parseSubpaths(landPath());
    // Culling is re-evaluated against what is on screen NOW, so pulling back
    // has to bring more land in, not merely shrink what was already there.
    expect(zoomedOut.length).toBeGreaterThan(framedSubpaths);

    // And it really is geography outside the round's own framing.
    const projection = projectionForCamera(
      {
        width: WIDTH,
        height: HEIGHT,
        fitTo: round.view.fitTo,
        padding: round.view.padding,
        kind: round.view.kind,
      },
      centred(MIN_ZOOM),
      32,
    );
    let minLon = Infinity;
    let maxLon = -Infinity;
    for (const subpath of zoomedOut) {
      for (const [x, y] of subpath) {
        const g = projection.invert([x, y]);
        if (g === null) continue;
        minLon = Math.min(minLon, g[0]);
        maxLon = Math.max(maxLon, g[0]);
      }
    }
    expect(maxLon - minLon).toBeGreaterThan(
      (round.view.fitTo[2] - round.view.fitTo[0]) * 1.5,
    );
  });

  it('keeps stroke widths off the camera transform', () => {
    const { container } = render(
      <MapStage round={ROUNDS.river} phase="ready" attempt={null} onCommitStroke={noop} data={data} />,
    );
    // Everything geographic is inside the scaled group, so every stroke in
    // there has to opt out of scaling or a 4x zoom draws 4x-thick coastlines.
    const group = container.querySelector('[data-testid="map-camera"]');
    expect(group).not.toBeNull();
    for (const path of group?.querySelectorAll('path') ?? []) {
      if (path.getAttribute('stroke') === 'none') continue;
      expect(path.getAttribute('vector-effect')).toBe('non-scaling-stroke');
    }
    // Labels and markers are captions, not geography: they live outside it.
    expect(group?.querySelector('text')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// labels (SPEC D2's mitigation)
// ---------------------------------------------------------------------------

describe('country labels', () => {
  it('names both countries of a border round', () => {
    const round = ROUNDS.border;
    const names = round.layers
      .filter((layer) => layer.kind === 'country')
      .map((layer) => (layer.kind === 'country' ? layer.label : undefined));
    expect(names.length).toBe(2);

    const { container } = render(
      <MapStage round={round} phase="ready" attempt={null} onCommitStroke={noop} data={data} />,
    );
    const drawn = [...container.querySelectorAll('[data-map-label]')].map((el) => el.textContent);
    // SPEC D2 forbids telling the two apart by colour; the label is the whole
    // of the mitigation, so its absence makes the round unreadable.
    for (const name of names) expect(drawn).toContain(name);
  });

  it('puts each name inside its own country, not in the neighbour', () => {
    const round = ROUNDS.border;
    const { container } = render(
      <MapStage round={round} phase="ready" attempt={null} onCommitStroke={noop} data={data} />,
    );
    const projection = projectionForCamera(
      {
        width: WIDTH,
        height: HEIGHT,
        fitTo: round.view.fitTo,
        padding: round.view.padding,
        kind: round.view.kind,
      },
      centred(1),
      32,
    );

    for (const element of container.querySelectorAll('[data-map-label]')) {
      const x = Number(element.getAttribute('x'));
      const y = Number(element.getAttribute('y'));
      expect(x).toBeGreaterThan(0);
      expect(x).toBeLessThan(WIDTH);
      expect(y).toBeGreaterThan(0);
      expect(y).toBeLessThan(HEIGHT);

      const here = projection.invert([x, y]);
      expect(here).not.toBeNull();
      if (here === null) continue;
      // Far from the answer, because the anchor is the point furthest from the
      // country's own edges and the hidden border is one of them.
      let nearest = Infinity;
      for (const p of round.target.truth) {
        nearest = Math.min(nearest, Math.hypot(p[0] - here[0], p[1] - here[1]));
      }
      expect(nearest).toBeGreaterThan(0.15);
    }
  });

  it('drops a label whose country is no longer on the screen', () => {
    const round = ROUNDS.border;
    const ref = createRef<MapStageHandle>();
    const { container } = render(
      <MapStage
        ref={ref}
        round={round}
        phase="ready"
        attempt={null}
        onCommitStroke={noop}
        data={data}
      />,
    );
    expect(container.querySelectorAll('[data-map-label]').length).toBe(2);

    // Zoomed right in and shoved into the corner, the viewport is showing the
    // sea beyond the top-left of the framing and neither country is in it.
    act(() => {
      for (let i = 0; i < 4; i++) ref.current?.zoomIn();
    });
    panDrag(screen.getByTestId('ink-canvas'), [450, 310], [9000, 9000]);

    // A name floating over open water beside the country it belongs to is
    // worse than no name.
    expect(container.querySelectorAll('[data-map-label]').length).toBeLessThan(2);
  });
});

// ---------------------------------------------------------------------------
// motion
// ---------------------------------------------------------------------------

describe('prefers-reduced-motion', () => {
  it('arrives instantly when the player asked for less motion', () => {
    const ref = createRef<MapStageHandle>();
    render(
      <MapStage ref={ref} round={ROUNDS.border} phase="ready" attempt={null} onCommitStroke={noop} data={data} />,
    );
    act(() => {
      ref.current?.zoomIn();
    });
    // No intermediate state at all: a 1 ms animation is a flicker, not a
    // shortened animation.
    expect(ref.current?.getZoom()).toBeCloseTo(ZOOM_STEP, 10);
  });

  it('eases into the new zoom otherwise', async () => {
    reduceMotion = false;
    const ref = createRef<MapStageHandle>();
    render(
      <MapStage ref={ref} round={ROUNDS.border} phase="ready" attempt={null} onCommitStroke={noop} data={data} />,
    );
    act(() => {
      ref.current?.zoomIn();
    });
    expect(ref.current?.getZoom()).toBe(1);
    await waitFor(() => {
      expect(ref.current?.getZoom()).toBeCloseTo(ZOOM_STEP, 10);
    });
  });
});
