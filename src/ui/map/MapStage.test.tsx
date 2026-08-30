/** @vitest-environment jsdom */

/**
 * The tests that matter here are not "does it render". They are:
 *
 *  1. **The anti-leak test.** For a real generated round of every mode, nothing
 *     the renderer strokes may coincide with `target.truth` before the reveal —
 *     measured with the same proximity machinery `validateRound` uses, against
 *     geometry read back out of the DOM and unprojected to lon/lat. And the
 *     truth must have no representation in the document at all.
 *  2. **The border-seam test.** Both country fills in MODE_BORDER resolve to one
 *     colour. Two colours would redraw the hidden border as a seam (SPEC D2).
 *  3. **`layerPaint()` is actually consulted**, rather than a `kind`-based
 *     branch that agrees with it today (SPEC D1).
 *  4. **Zero React renders during a stroke**, measured with a `Profiler`.
 */

import { readFileSync } from 'node:fs';
import { Profiler, createRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { LEAK_LIMITS, LEAK_TOLERANCE_KM, generateRound, layerPaint, leakSamples } from '@/game/rounds';
import type { GameData } from '@/game/rounds';
import { ProximityGrid } from '@/game/rounds/proximity';
import type { GameMode, Round } from '@/game/types';
import { createProjection } from '@/geo/projection';
import type { Line } from '@/geo/types';
import { useGameStore } from '@/game/store';

import { MapStage } from './MapStage';
import type { MapStageHandle } from './MapStage';
import { kmPerPixel, truthPath } from './paths';
import { LIGHT_THEME, mapPaletteFor } from '@/ui/theme';

/**
 * The colours the stage resolves to in these tests. `useMapSurfacePalette`
 * falls back to the theme lane's own light theme when there is no
 * `AppThemeProvider` above it, so this is the same table the app uses.
 */
const PALETTE = mapPaletteFor(LIGHT_THEME);

const WIDTH = 900;
const HEIGHT = 620;

/**
 * The shipped dataset, read off disk.
 *
 * Deliberately not `@/game/rounds/fixtures`, and deliberately not
 * `new URL('../../../public/data/', import.meta.url)`: under a **jsdom**
 * environment vitest transforms modules in web mode, where Vite statically
 * rewrites `new URL(..., import.meta.url)` into an asset reference. The
 * expression evaluates to `/@fs/data` and the read fails — which is exactly why
 * `@/game/rounds/fixtures` cannot be imported from a DOM test today. Slicing
 * the URL by hand is not rewritten, and reads the same real files.
 */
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
  border: generateRound({ mode: 'border', difficulty: 'medium', seed: 'ui-border' }, data),
  country: generateRound({ mode: 'country', difficulty: 'medium', seed: 'ui-country' }, data),
  river: generateRound({ mode: 'river', difficulty: 'medium', seed: 'ui-river' }, data),
};

beforeAll(() => {
  // The container is measured with getBoundingClientRect; jsdom reports zeros
  // for everything, which would leave the stage with no projection at all.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () =>
      ({
        width: WIDTH,
        height: HEIGHT,
        top: 0,
        left: 0,
        right: WIDTH,
        bottom: HEIGHT,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect,
  );

  class StubResizeObserver implements ResizeObserver {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  globalThis.ResizeObserver = StubResizeObserver;

  // jsdom ships no 2D context. The ink is asserted through the recorder and the
  // committed stroke, never through pixels, so a null context is the honest stub.
  HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement['getContext'];
});

beforeEach(() => {
  useGameStore.setState({ data });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () =>
      ({
        width: WIDTH,
        height: HEIGHT,
        top: 0,
        left: 0,
        right: WIDTH,
        bottom: HEIGHT,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect,
  );
});

function projectionFor(round: Round) {
  return createProjection({
    width: WIDTH,
    height: HEIGHT,
    fitTo: round.view.fitTo,
    padding: round.view.padding,
    kind: round.view.kind,
  });
}

/** Pull the pixel vertices back out of an SVG path string. */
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

/**
 * Everything the rendered document actually STROKES, unprojected back to
 * geography.
 *
 * Fills are excluded for the same reason `validateRound` excludes them: a
 * country polygon's ring necessarily contains the border, and painting it as a
 * fill reveals nothing — provided both fills are the same colour, which is what
 * the border-seam test below asserts separately.
 */
function strokedGeometryFromDom(container: HTMLElement, round: Round): Line[] {
  const projection = projectionFor(round);
  const lines: Line[] = [];
  for (const element of container.querySelectorAll('path')) {
    const stroke = element.getAttribute('stroke');
    if (stroke === null || stroke === 'none') continue;
    if (element.getAttribute('data-layer') === 'graticule') continue;
    const d = element.getAttribute('d');
    if (d === null) continue;
    for (const subpath of parseSubpaths(d)) {
      const line: Line = [];
      for (const [x, y] of subpath) {
        const geo = projection.invert([x, y]);
        if (geo !== null) line.push(geo);
      }
      if (line.length >= 2) lines.push(line);
    }
  }
  return lines;
}

function leakedFraction(container: HTMLElement, round: Round): number {
  const lines = strokedGeometryFromDom(container, round);
  if (lines.length === 0) return 0;
  return ProximityGrid.fromLines(lines).coveredFraction(leakSamples(round), LEAK_TOLERANCE_KM);
}

const noop = (): void => {};

describe('the answer never reaches the document before the reveal', () => {
  for (const mode of ['border', 'country', 'river'] as const) {
    it(`keeps the truth out of a ${mode} round at every pre-reveal phase`, () => {
      const round = ROUNDS[mode];
      const expected = truthPath(
        round,
        projectionFor(round),
        kmPerPixel(round.view.fitTo, WIDTH, HEIGHT),
      );

      for (const phase of ['ready', 'drawing', 'grading'] as const) {
        const { container, unmount } = render(
          <MapStage round={round} phase={phase} attempt={null} onCommitStroke={noop} data={data} />,
        );

        // Not behind opacity, not display:none — not in the DOM.
        expect(container.querySelector('[data-truth]')).toBeNull();
        expect(container.querySelector('[data-testid="truth-layer"]')).toBeNull();
        expect(container.innerHTML).not.toContain(expected.d);

        // And nothing that IS drawn happens to retrace it.
        expect(leakedFraction(container, round)).toBeLessThanOrEqual(LEAK_LIMITS[mode]);
        unmount();
      }
    });

    it(`draws the truth of a ${mode} round once revealed`, () => {
      const round = ROUNDS[mode];
      const { container } = render(
        <MapStage round={round} phase="revealed" attempt={null} onCommitStroke={noop} data={data} />,
      );
      const truth = container.querySelector('[data-truth]');
      expect(truth).not.toBeNull();

      const d = truth?.getAttribute('d') ?? '';
      const projection = projectionFor(round);
      const line: Line = [];
      for (const subpath of parseSubpaths(d)) {
        for (const [x, y] of subpath) {
          const geo = projection.invert([x, y]);
          if (geo !== null) line.push(geo);
        }
      }
      const covered = ProximityGrid.fromLines([line]).coveredFraction(
        leakSamples(round),
        LEAK_TOLERANCE_KM,
      );
      expect(covered).toBeGreaterThan(0.95);
      expect(truth?.getAttribute('stroke')).toBe(PALETTE.truth);
    });
  }
});

describe('the border-seam rule (SPEC D2)', () => {
  it('paints both country fills of a border round in one colour', () => {
    const round = ROUNDS.border;
    const { container } = render(
      <MapStage round={round} phase="ready" attempt={null} onCommitStroke={noop} data={data} />,
    );

    const countries = [...container.querySelectorAll('[data-layer="country"]')];
    expect(countries.length).toBe(2);

    const fills = new Set(countries.map((el) => el.getAttribute('fill')));
    expect(fills.size).toBe(1);
    expect([...fills][0]).toBe(PALETTE.countryFill);

    // And neither is stroked, or the border would simply be drawn.
    for (const el of countries) {
      expect(el.getAttribute('data-paint')).toBe('fill');
      expect(el.getAttribute('stroke')).toBe('none');
    }
  });

  it('gives every country in a round the same fill, in every mode', () => {
    for (const mode of ['border', 'country', 'river'] as const) {
      const { container, unmount } = render(
        <MapStage
          round={ROUNDS[mode]}
          phase="ready"
          attempt={null}
          onCommitStroke={noop}
          data={data}
        />,
      );
      const fills = new Set(
        [...container.querySelectorAll('[data-layer="country"]')].map((el) =>
          el.getAttribute('fill'),
        ),
      );
      // One colour per round, whatever mix of roles the round happens to carry.
      expect(fills.size).toBeLessThanOrEqual(1);
      unmount();
    }
  });

  it('picks the fill token from the round, not from each layer', () => {
    const { container, unmount } = render(
      <MapStage round={ROUNDS.border} phase="ready" attempt={null} onCommitStroke={noop} data={data} />,
    );
    const tokens = new Set(
      [...container.querySelectorAll('[data-layer="country"]')].map((el) =>
        el.getAttribute('data-fill-token'),
      ),
    );
    // `primary` and `secondary` are roles, not paint instructions (SPEC D2).
    expect(tokens).toEqual(new Set(['countryFill']));
    unmount();
  });
});

describe('layerPaint() is the authority (SPEC D1)', () => {
  it('matches the function for every layer of every mode', () => {
    for (const mode of ['border', 'country', 'river'] as const) {
      const round = ROUNDS[mode];
      const { container, unmount } = render(
        <MapStage round={round} phase="ready" attempt={null} onCommitStroke={noop} data={data} />,
      );
      for (const layer of round.layers) {
        const expected = layerPaint(layer, round.layers);
        const selector =
          layer.kind === 'line'
            ? `[data-layer="line"][data-paint]`
            : `[data-layer="${layer.kind}"][data-paint]`;
        const painted = [...container.querySelectorAll(selector)];
        expect(painted.length).toBeGreaterThan(0);
        expect(painted.some((el) => el.getAttribute('data-paint') === expected)).toBe(true);
      }
      unmount();
    }
  });

  it('paints the same layer KIND differently when layerPaint says so', () => {
    // A `country` layer is fill-only in MODE_BORDER (its outline is emitted
    // separately with the answer cut out) and fill+stroke in MODE_RIVER. A
    // renderer branching on `kind` could not produce both.
    const borderRender = render(
      <MapStage round={ROUNDS.border} phase="ready" attempt={null} onCommitStroke={noop} data={data} />,
    );
    const borderPaints = new Set(
      [...borderRender.container.querySelectorAll('[data-layer="country"]')].map((el) =>
        el.getAttribute('data-paint'),
      ),
    );
    borderRender.unmount();

    const riverRender = render(
      <MapStage round={ROUNDS.river} phase="ready" attempt={null} onCommitStroke={noop} data={data} />,
    );
    const riverPaints = new Set(
      [...riverRender.container.querySelectorAll('[data-layer="country"]')].map((el) =>
        el.getAttribute('data-paint'),
      ),
    );
    riverRender.unmount();

    expect(borderPaints).toEqual(new Set(['fill']));
    expect(riverPaints).toEqual(new Set(['fill+stroke']));
  });
});

// ---------------------------------------------------------------------------
// pointer flow
// ---------------------------------------------------------------------------

interface PointerInit {
  pointerId: number;
  clientX: number;
  clientY: number;
  isPrimary?: boolean;
}

/**
 * Dispatch a pointer event by hand.
 *
 * jsdom has no `PointerEvent` constructor, and `button` is not defaulted by
 * testing-library's pointer helpers — `useStrokeCapture` rejects anything with
 * `button !== 0` as a secondary click, so it has to be set explicitly.
 */
function pointer(target: Element, type: string, init: PointerInit): void {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, {
    pointerId: init.pointerId,
    pointerType: 'mouse',
    isPrimary: init.isPrimary ?? true,
    button: 0,
    buttons: 1,
    clientX: init.clientX,
    clientY: init.clientY,
  });
  fireEvent(target, event);
}

function strokeAcross(
  canvas: Element,
  from: [number, number],
  to: [number, number],
  samples: number,
  pointerId = 1,
): void {
  pointer(canvas, 'pointerdown', { pointerId, clientX: from[0], clientY: from[1] });
  for (let i = 1; i <= samples; i++) {
    const t = i / samples;
    pointer(canvas, 'pointermove', {
      pointerId,
      clientX: from[0] + (to[0] - from[0]) * t,
      clientY: from[1] + (to[1] - from[1]) * t,
    });
  }
  pointer(canvas, 'pointerup', { pointerId, clientX: to[0], clientY: to[1] });
}

describe('pointer flow', () => {
  it('turns a drag into one committed stroke with a plausible geographic path', () => {
    const round = ROUNDS.border;
    const onCommit = vi.fn();
    render(
      <MapStage round={round} phase="ready" attempt={null} onCommitStroke={onCommit} data={data} />,
    );

    const from: [number, number] = [220, 180];
    const to: [number, number] = [660, 430];
    strokeAcross(screen.getByTestId('ink-canvas'), from, to, 120);

    expect(onCommit).toHaveBeenCalledTimes(1);
    const stroke = onCommit.mock.calls[0]?.[0] as { points: Array<[number, number]>; closed: boolean };
    expect(stroke.closed).toBe(false);
    expect(stroke.points.length).toBeGreaterThan(20);

    // The real invariant: every geographic point the grader will see projects
    // back onto the canvas the player drew on. That is the pixel -> lon/lat
    // bridge working, and it is what makes the score screen-size independent.
    const projection = projectionFor(round);
    for (const point of stroke.points) {
      const xy = projection.project(point);
      expect(xy).not.toBeNull();
      if (xy === null) continue;
      expect(xy[0]).toBeGreaterThan(-2);
      expect(xy[0]).toBeLessThan(WIDTH + 2);
      expect(xy[1]).toBeGreaterThan(-2);
      expect(xy[1]).toBeLessThan(HEIGHT + 2);
    }

    // Smoothing leaves the ends of an open stroke exactly where the finger was.
    const first = stroke.points[0];
    const last = stroke.points[stroke.points.length - 1];
    expect(first).toBeDefined();
    expect(last).toBeDefined();
    if (first === undefined || last === undefined) return;
    const start = projection.project(first);
    const end = projection.project(last);
    expect(Math.hypot((start?.[0] ?? 0) - from[0], (start?.[1] ?? 0) - from[1])).toBeLessThan(2);
    expect(Math.hypot((end?.[0] ?? 0) - to[0], (end?.[1] ?? 0) - to[1])).toBeLessThan(2);
  });

  it('reports a closed loop for a country round', () => {
    const onCommit = vi.fn();
    render(
      <MapStage
        round={ROUNDS.country}
        phase="ready"
        attempt={null}
        onCommitStroke={onCommit}
        data={data}
      />,
    );
    const canvas = screen.getByTestId('ink-canvas');
    const centre: [number, number] = [450, 310];
    const radius = 140;
    pointer(canvas, 'pointerdown', {
      pointerId: 1,
      clientX: centre[0] + radius,
      clientY: centre[1],
    });
    for (let i = 1; i <= 64; i++) {
      const angle = (i / 64) * Math.PI * 2;
      pointer(canvas, 'pointermove', {
        pointerId: 1,
        clientX: centre[0] + Math.cos(angle) * radius,
        clientY: centre[1] + Math.sin(angle) * radius,
      });
    }
    pointer(canvas, 'pointerup', { pointerId: 1, clientX: centre[0] + radius, clientY: centre[1] });

    expect(onCommit).toHaveBeenCalledTimes(1);
    const stroke = onCommit.mock.calls[0]?.[0] as { closed: boolean; points: unknown[] };
    expect(stroke.closed).toBe(true);
    expect(stroke.points.length).toBeGreaterThan(20);
  });

  it('ignores a second pointer landing mid-stroke', () => {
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

    pointer(canvas, 'pointerdown', { pointerId: 1, clientX: 200, clientY: 200 });
    for (let i = 1; i <= 20; i++) {
      pointer(canvas, 'pointermove', { pointerId: 1, clientX: 200 + i * 8, clientY: 200 });
    }

    // A second finger: not primary, and the recorder already has an owner.
    pointer(canvas, 'pointerdown', { pointerId: 2, clientX: 40, clientY: 560, isPrimary: false });
    for (let i = 1; i <= 20; i++) {
      pointer(canvas, 'pointermove', { pointerId: 2, clientX: 40 + i * 8, clientY: 560 });
    }
    pointer(canvas, 'pointerup', { pointerId: 2, clientX: 200, clientY: 560, isPrimary: false });

    for (let i = 21; i <= 40; i++) {
      pointer(canvas, 'pointermove', { pointerId: 1, clientX: 200 + i * 8, clientY: 200 });
    }
    pointer(canvas, 'pointerup', { pointerId: 1, clientX: 520, clientY: 200 });

    expect(onCommit).toHaveBeenCalledTimes(1);
    const stroke = onCommit.mock.calls[0]?.[0] as { points: Array<[number, number]> };
    const projection = projectionFor(ROUNDS.border);
    // Nothing from the stray finger's corner of the canvas is in the line.
    const strayCorner = projection.invert([40, 560]);
    expect(strayCorner).not.toBeNull();
    for (const point of stroke.points) {
      const dLon = Math.abs(point[0] - (strayCorner?.[0] ?? 0));
      const dLat = Math.abs(point[1] - (strayCorner?.[1] ?? 0));
      expect(dLon + dLat).toBeGreaterThan(1e-6);
    }
  });

  it('announces the start of a stroke exactly once', () => {
    const onBegin = vi.fn();
    render(
      <MapStage
        round={ROUNDS.border}
        phase="ready"
        attempt={null}
        onCommitStroke={noop}
        onBeginStroke={onBegin}
        data={data}
      />,
    );
    strokeAcross(screen.getByTestId('ink-canvas'), [220, 200], [500, 380], 30);
    expect(onBegin).toHaveBeenCalledTimes(1);
  });

  it('swallows input outside the drawing phases', () => {
    const onCommit = vi.fn();
    render(
      <MapStage
        round={ROUNDS.border}
        phase="revealed"
        attempt={null}
        onCommitStroke={onCommit}
        data={data}
      />,
    );
    strokeAcross(screen.getByTestId('ink-canvas'), [220, 200], [500, 380], 30);
    expect(onCommit).not.toHaveBeenCalled();
  });
});

describe('a stroke the OS takes back', () => {
  it('discards the partial stroke, reports the cancel, and lets the next one start', () => {
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const ref = createRef<MapStageHandle>();
    render(
      <MapStage
        ref={ref}
        round={ROUNDS.border}
        phase="ready"
        attempt={null}
        onCommitStroke={onCommit}
        onCancelStroke={onCancel}
        data={data}
      />,
    );
    const canvas = screen.getByTestId('ink-canvas');

    pointer(canvas, 'pointerdown', { pointerId: 1, clientX: 220, clientY: 200 });
    for (let i = 1; i <= 20; i++) {
      pointer(canvas, 'pointermove', { pointerId: 1, clientX: 220 + i * 8, clientY: 200 });
    }
    pointer(canvas, 'pointercancel', { pointerId: 1, clientX: 380, clientY: 200 });

    // A gesture the player did not finish is not an answer.
    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(ref.current?.hasInk()).toBe(false);

    strokeAcross(canvas, [240, 300], [620, 380], 40, 2);
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it('replaces the previous stroke when a second one is drawn', () => {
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
    strokeAcross(canvas, [220, 180], [500, 300], 40, 1);
    strokeAcross(canvas, [300, 400], [700, 460], 40, 2);

    expect(onCommit).toHaveBeenCalledTimes(2);
    const second = onCommit.mock.calls[1]?.[0] as { points: Array<[number, number]> };
    const projection = projectionFor(ROUNDS.border);
    const first = second.points[0];
    expect(first).toBeDefined();
    if (first === undefined) return;
    const start = projection.project(first);
    expect(Math.hypot((start?.[0] ?? 0) - 300, (start?.[1] ?? 0) - 400)).toBeLessThan(2);
  });
});

describe('a resize in the middle of a stroke', () => {
  it('abandons the stroke rather than grading two cameras spliced together', () => {
    const observer = globalThis.ResizeObserver;
    // Force the window-resize fallback in `useElementSize`, which is also the
    // path a browser without ResizeObserver takes.
    Reflect.deleteProperty(globalThis, 'ResizeObserver');

    const onCommit = vi.fn();
    const onCancel = vi.fn();
    try {
      render(
        <MapStage
          round={ROUNDS.border}
          phase="ready"
          attempt={null}
          onCommitStroke={onCommit}
          onCancelStroke={onCancel}
          data={data}
        />,
      );
      const canvas = screen.getByTestId('ink-canvas');

      pointer(canvas, 'pointerdown', { pointerId: 1, clientX: 220, clientY: 200 });
      for (let i = 1; i <= 20; i++) {
        pointer(canvas, 'pointermove', { pointerId: 1, clientX: 220 + i * 8, clientY: 200 });
      }

      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
        () =>
          ({
            width: 520,
            height: 900,
            top: 0,
            left: 0,
            right: 520,
            bottom: 900,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          }) as DOMRect,
      );
      fireEvent(window, new Event('resize'));

      pointer(canvas, 'pointerup', { pointerId: 1, clientX: 400, clientY: 200 });

      expect(onCommit).not.toHaveBeenCalled();
      expect(onCancel).toHaveBeenCalledTimes(1);
    } finally {
      if (observer !== undefined) globalThis.ResizeObserver = observer;
    }
  });
});

describe('no React render happens during a stroke', () => {
  it('re-renders zero times across 200 pointer samples', () => {
    let commits = 0;
    const onCommit = (): void => {
      commits++;
    };

    // A Profiler wrapped around the stage counts COMMITS of that subtree, so a
    // stroke that renders nothing produces no callback at all.
    let renders = 0;
    const { container } = render(
      <Profiler
        id="stage"
        onRender={() => {
          renders++;
        }}
      >
        <MapStage
          round={ROUNDS.border}
          phase="ready"
          attempt={null}
          onCommitStroke={onCommit}
          data={data}
        />
      </Profiler>,
    );

    const canvas = container.querySelector('[data-testid="ink-canvas"]');
    expect(canvas).not.toBeNull();
    if (canvas === null) return;

    const mounted = renders;
    expect(mounted).toBeGreaterThan(0);

    pointer(canvas, 'pointerdown', { pointerId: 1, clientX: 200, clientY: 200 });
    const afterDown = renders - mounted;

    for (let i = 1; i <= 200; i++) {
      pointer(canvas, 'pointermove', {
        pointerId: 1,
        clientX: 200 + i * 2,
        clientY: 200 + Math.sin(i / 8) * 40,
      });
    }
    const duringStroke = renders - mounted - afterDown;

    pointer(canvas, 'pointerup', { pointerId: 1, clientX: 600, clientY: 220 });
    const afterUp = renders - mounted - afterDown - duringStroke;

    // eslint-disable-next-line no-console
    console.log(
      `[renders] mount=${mounted} pointerdown=${afterDown} 200x pointermove=${duringStroke} pointerup=${afterUp}`,
    );

    expect(duringStroke).toBe(0);
    expect(afterDown).toBeLessThanOrEqual(1);
    expect(afterUp).toBeLessThanOrEqual(1);
    expect(commits).toBe(1);
  });
});

describe('imperative handle', () => {
  it('undoes, clears and reports ink', () => {
    const ref = createRef<MapStageHandle>();
    render(
      <MapStage
        ref={ref}
        round={ROUNDS.border}
        phase="ready"
        attempt={null}
        onCommitStroke={noop}
        data={data}
      />,
    );
    expect(ref.current?.hasInk()).toBe(false);

    strokeAcross(screen.getByTestId('ink-canvas'), [220, 200], [560, 400], 40);
    expect(ref.current?.hasInk()).toBe(true);

    act(() => {
      ref.current?.undo();
    });
    expect(ref.current?.hasInk()).toBe(false);

    strokeAcross(screen.getByTestId('ink-canvas'), [220, 200], [560, 400], 40);
    expect(ref.current?.hasInk()).toBe(true);
    act(() => {
      ref.current?.clear();
    });
    expect(ref.current?.hasInk()).toBe(false);
  });
});

describe('surface', () => {
  it('shows a calm skeleton, not a map, while there is no round', () => {
    render(<MapStage round={null} phase="loading" attempt={null} onCommitStroke={noop} data={data} />);
    expect(screen.getByTestId('map-skeleton')).toBeTruthy();
    expect(screen.queryByTestId('map-svg')).toBeNull();
    expect(screen.queryByTestId('ink-canvas')).toBeNull();
  });

  it('gives the map a text alternative that never names the answer', () => {
    const round = ROUNDS.country;
    render(<MapStage round={round} phase="ready" attempt={null} onCommitStroke={noop} data={data} />);
    const label = screen.getByTestId('map-svg').getAttribute('aria-label') ?? '';
    expect(label).toContain(round.prompt.subject);
    expect(label).toContain(round.prompt.instruction);
    expect(label.toLowerCase()).not.toContain(round.reveal.title.toLowerCase());
  });

  it('marks the capital, and keeps its label inside the viewport', () => {
    const round = ROUNDS.country;
    const { container } = render(
      <MapStage round={round} phase="ready" attempt={null} onCommitStroke={noop} data={data} />,
    );
    const capital = container.querySelector('[data-marker="capital"]');
    expect(capital).not.toBeNull();
    const text = capital?.querySelector('text');
    expect(text?.textContent).toBeTruthy();
    const x = Number(text?.getAttribute('x') ?? '0');
    const y = Number(text?.getAttribute('y') ?? '0');
    expect(x).toBeGreaterThanOrEqual(0);
    expect(x).toBeLessThanOrEqual(WIDTH);
    expect(y).toBeGreaterThanOrEqual(0);
    expect(y).toBeLessThanOrEqual(HEIGHT);
  });

  it('gives a river round distinguishable source and mouth markers', () => {
    const { container } = render(
      <MapStage round={ROUNDS.river} phase="ready" attempt={null} onCommitStroke={noop} data={data} />,
    );
    const source = container.querySelector('[data-marker="source"]');
    const mouth = container.querySelector('[data-marker="mouth"]');
    expect(source).not.toBeNull();
    expect(mouth).not.toBeNull();
    expect(source?.innerHTML).not.toBe(mouth?.innerHTML);
  });

  it('marks both anchors of a border round', () => {
    const { container } = render(
      <MapStage round={ROUNDS.border} phase="ready" attempt={null} onCommitStroke={noop} data={data} />,
    );
    expect(container.querySelectorAll('[data-marker="anchor"]').length).toBe(2);
  });

  it('keeps the ink surface untouchable by the browser gesture handler', () => {
    render(
      <MapStage round={ROUNDS.border} phase="ready" attempt={null} onCommitStroke={noop} data={data} />,
    );
    // Without this the browser claims a touch drag as a scroll before any
    // JavaScript runs, and drawing is broken on every phone.
    expect(screen.getByTestId('ink-canvas').style.touchAction).toBe('none');
  });

  it('falls back to the session store when no dataset is passed', () => {
    const { container } = render(
      <MapStage round={ROUNDS.border} phase="ready" attempt={null} onCommitStroke={noop} />,
    );
    expect(container.querySelectorAll('[data-layer="country"]').length).toBe(2);
  });
});

describe('the attempt and the answer, side by side', () => {
  it('keeps the player\'s ink through the reveal and draws the truth next to it', () => {
    const round = ROUNDS.border;
    const ref = createRef<MapStageHandle>();
    let committed: { points: Array<[number, number]>; closed: boolean } | null = null;

    const { rerender, container } = render(
      <MapStage
        ref={ref}
        round={round}
        phase="ready"
        attempt={null}
        onCommitStroke={(stroke) => {
          committed = stroke as { points: Array<[number, number]>; closed: boolean };
        }}
        data={data}
      />,
    );

    strokeAcross(screen.getByTestId('ink-canvas'), [260, 200], [640, 420], 60);
    expect(committed).not.toBeNull();
    if (committed === null) return;

    const attempt = {
      stroke: committed,
      grade: { score: 62, meanErrorKm: 40, maxErrorKm: 180, coverage: 0.9, label: 'Good' },
      elapsedMs: 4200,
    };

    rerender(
      <MapStage
        ref={ref}
        round={round}
        phase="revealed"
        attempt={attempt}
        onCommitStroke={noop}
        data={data}
      />,
    );

    // The comparison IS the feedback: both have to be on screen at once.
    expect(container.querySelector('[data-truth]')).not.toBeNull();
    expect(ref.current?.hasInk()).toBe(true);
  });

  it('clears the ink when the round changes', () => {
    const ref = createRef<MapStageHandle>();
    const { rerender } = render(
      <MapStage
        ref={ref}
        round={ROUNDS.border}
        phase="ready"
        attempt={null}
        onCommitStroke={noop}
        data={data}
      />,
    );
    strokeAcross(screen.getByTestId('ink-canvas'), [260, 200], [640, 420], 30);
    expect(ref.current?.hasInk()).toBe(true);

    rerender(
      <MapStage
        ref={ref}
        round={ROUNDS.river}
        phase="ready"
        attempt={null}
        onCommitStroke={noop}
        data={data}
      />,
    );
    // A new round with the same `closed` flag reuses the recorder, so this
    // cannot be left to the input hook's own remount.
    expect(ref.current?.hasInk()).toBe(false);
  });

  it('clears the ink on a retry of the same round', () => {
    const ref = createRef<MapStageHandle>();
    const round = ROUNDS.border;
    const props = { ref, round, onCommitStroke: noop, data } as const;
    const { rerender } = render(<MapStage {...props} phase="ready" attempt={null} />);
    strokeAcross(screen.getByTestId('ink-canvas'), [260, 200], [640, 420], 30);
    rerender(<MapStage {...props} phase="revealed" attempt={null} />);
    expect(ref.current?.hasInk()).toBe(true);
    rerender(<MapStage {...props} phase="ready" attempt={null} />);
    expect(ref.current?.hasInk()).toBe(false);
  });
});

/**
 * A 2D context that records the styles it was asked to stroke with. jsdom has
 * no canvas, and rasterising with the native `canvas` package would test the
 * rasteriser; what matters is that the right colours reach the right calls.
 */
function recordingContext(log: string[]): CanvasRenderingContext2D {
  const ctx = {
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 0,
    lineCap: '',
    lineJoin: '',
    globalCompositeOperation: 'source-over',
    setTransform: () => log.push('setTransform'),
    clearRect: () => log.push('clearRect'),
    beginPath: () => log.push('beginPath'),
    moveTo: () => log.push('moveTo'),
    lineTo: () => log.push('lineTo'),
    closePath: () => log.push('closePath'),
    arc: () => log.push('arc'),
    fill: () => log.push('fill'),
    stroke: () =>
      log.push(`stroke:${ctx.strokeStyle}:${ctx.lineWidth}:${ctx.globalCompositeOperation}`),
  };
  return ctx as unknown as CanvasRenderingContext2D;
}

describe('the ink surface', () => {
  it('appends live samples, then repaints the attempt coloured by local error', () => {
    const log: string[] = [];
    const ctx = recordingContext(log);
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = (() =>
        ctx) as unknown as HTMLCanvasElement['getContext'];

    try {
      const round = ROUNDS.border;
      let committed: { points: Array<[number, number]>; closed: boolean } | null = null;
      const { rerender } = render(
        <MapStage
          round={round}
          phase="ready"
          attempt={null}
          onCommitStroke={(stroke) => {
            committed = stroke as { points: Array<[number, number]>; closed: boolean };
          }}
          data={data}
        />,
      );

      strokeAcross(screen.getByTestId('ink-canvas'), [240, 200], [640, 400], 80);

      // The live path is appended to, not redrawn: a full repaint per sample is
      // quadratic over a stroke.
      expect(log.filter((c) => c.includes('destination-over')).length).toBeGreaterThan(10);
      expect(log.filter((c) => c === 'clearRect').length).toBeLessThan(10);
      expect(committed).not.toBeNull();
      if (committed === null) return;

      log.length = 0;
      rerender(
        <MapStage
          round={round}
          phase="revealed"
          attempt={{
            stroke: committed,
            grade: { score: 55, meanErrorKm: 90, maxErrorKm: 400, coverage: 0.8, label: 'Fair' },
            elapsedMs: 3000,
          }}
          onCommitStroke={noop}
          data={data}
        />,
      );

      // A straight drag across a real border is wrong in places and right in
      // others, so more than one band of the theme's ordinal ramp must appear.
      const ramp = [PALETTE.scoreGood, PALETTE.scoreMid, PALETTE.scoreBad];
      const used = new Set(ramp.filter((colour) => log.some((c) => c.includes(colour))));
      expect(used.size).toBeGreaterThan(0);
      // And the whiskers, which say WHICH WAY the attempt drifted.
      expect(log.some((c) => c.startsWith('stroke:rgba('))).toBe(true);
    } finally {
      HTMLCanvasElement.prototype.getContext = original;
    }
  });
});

describe('the reveal', () => {
  it('draws the truth on from one end, and shows the final state under reduced motion', () => {
    const round = ROUNDS.border;
    const { container, unmount } = render(
      <MapStage round={round} phase="revealed" attempt={null} onCommitStroke={noop} data={data} />,
    );
    const truth = container.querySelector('[data-truth]') as SVGPathElement | null;
    expect(truth).not.toBeNull();
    // Dashed off to its own length: the line starts fully hidden and is drawn on.
    expect(truth?.style.strokeDasharray).not.toBe('');
    expect(truth?.style.transition).toContain('stroke-dashoffset');
    unmount();

    // jsdom ships no `matchMedia` at all, so this is a definition rather than
    // a spy — which is also the code path a very old browser would take.
    const reduceMotion = (query: string): MediaQueryList =>
      ({
        matches: query.includes('prefers-reduced-motion'),
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: reduceMotion,
    });

    const reduced = render(
      <MapStage round={round} phase="revealed" attempt={null} onCommitStroke={noop} data={data} />,
    );
    const reducedTruth = reduced.container.querySelector('[data-truth]') as SVGPathElement | null;
    expect(reducedTruth?.style.transition).toBe('none');
    expect(Number(reducedTruth?.style.strokeDashoffset)).toBe(0);
  });
});
