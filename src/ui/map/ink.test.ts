import { describe, expect, it } from 'vitest';

import { generateRound } from '@/game/rounds';
import { realGameData } from '@/game/rounds/fixtures';
import type { Position } from '@/geo/types';

import { ERROR_SATURATION_TOLERANCES, everyNth, measureAttemptError } from './error';
import {
  beginFrame,
  fitCanvasToDisplay,
  paintAppend,
  paintErrorWhiskers,
  paintGradedStroke,
  paintStroke,
} from './ink';
import type { Pt } from './ink';

/**
 * A 2D context that records what was asked of it.
 *
 * jsdom has no canvas, and pulling in the native `canvas` package to assert on
 * pixels would test the rasteriser rather than the drawing logic. What matters
 * here is the sequence of stroke styles and widths — which is exactly what a
 * recorder can check.
 */
interface Call {
  op: string;
  detail?: string;
}

class RecordingContext {
  readonly calls: Call[] = [];
  strokeStyle = '';
  fillStyle = '';
  lineWidth = 0;
  lineCap = '';
  lineJoin = '';
  globalCompositeOperation = 'source-over';

  setTransform(): void {
    this.calls.push({ op: 'setTransform' });
  }
  clearRect(): void {
    this.calls.push({ op: 'clearRect' });
  }
  beginPath(): void {
    this.calls.push({ op: 'beginPath' });
  }
  moveTo(x: number, y: number): void {
    this.calls.push({ op: 'moveTo', detail: `${x},${y}` });
  }
  lineTo(x: number, y: number): void {
    this.calls.push({ op: 'lineTo', detail: `${x},${y}` });
  }
  closePath(): void {
    this.calls.push({ op: 'closePath' });
  }
  arc(): void {
    this.calls.push({ op: 'arc' });
  }
  fill(): void {
    this.calls.push({ op: 'fill', detail: this.fillStyle });
  }
  stroke(): void {
    this.calls.push({
      op: 'stroke',
      detail: `${this.strokeStyle}|${this.lineWidth}|${this.globalCompositeOperation}`,
    });
  }
}

function asContext(recorder: RecordingContext): CanvasRenderingContext2D {
  return recorder as unknown as CanvasRenderingContext2D;
}

const STYLE = { ink: 'INK', glow: 'GLOW', widthPx: 3, glowWidthPx: 7 };

function line(count: number): Pt[] {
  return Array.from({ length: count }, (_, i) => ({ x: i * 10, y: 100 }));
}

describe('fitCanvasToDisplay', () => {
  it('scales the backing store, not the CSS box', () => {
    const canvas = { width: 0, height: 0 } as HTMLCanvasElement;
    expect(fitCanvasToDisplay(canvas, 400, 300, 2)).toBe(true);
    expect(canvas.width).toBe(800);
    expect(canvas.height).toBe(600);
  });

  it('does nothing — and so does not wipe the ink — when nothing changed', () => {
    const canvas = { width: 800, height: 600 } as HTMLCanvasElement;
    expect(fitCanvasToDisplay(canvas, 400, 300, 2)).toBe(false);
  });

  it('survives a zero devicePixelRatio', () => {
    const canvas = { width: 0, height: 0 } as HTMLCanvasElement;
    fitCanvasToDisplay(canvas, 400, 300, 0);
    expect(canvas.width).toBe(400);
  });
});

describe('paintStroke', () => {
  it('lays the halo down before the ink, so the line stays legible', () => {
    const ctx = new RecordingContext();
    paintStroke(asContext(ctx), line(5), false, STYLE);
    const strokes = ctx.calls.filter((c) => c.op === 'stroke');
    expect(strokes.map((s) => s.detail)).toEqual([
      'GLOW|7|source-over',
      'INK|3|source-over',
    ]);
  });

  it('shows something for a single sample rather than nothing at all', () => {
    const ctx = new RecordingContext();
    paintStroke(asContext(ctx), line(1), false, STYLE);
    expect(ctx.calls.some((c) => c.op === 'arc')).toBe(true);
    expect(ctx.calls.some((c) => c.op === 'fill')).toBe(true);
  });

  it('closes the path for a loop', () => {
    const ctx = new RecordingContext();
    paintStroke(asContext(ctx), line(6), true, STYLE);
    expect(ctx.calls.some((c) => c.op === 'closePath')).toBe(true);
  });
});

describe('paintAppend', () => {
  it('touches only the new samples', () => {
    const ctx = new RecordingContext();
    paintAppend(asContext(ctx), line(50), 47, STYLE);
    expect(ctx.calls.filter((c) => c.op === 'lineTo').length).toBe(2);
  });

  it('puts the halo behind what is already painted', () => {
    const ctx = new RecordingContext();
    paintAppend(asContext(ctx), line(10), 4, STYLE);
    const strokes = ctx.calls.filter((c) => c.op === 'stroke');
    // Painted normally the halo would sit on top of the previous chunk's ink
    // and bite a notch out of the line at every join.
    expect(strokes[0]?.detail).toBe('GLOW|7|destination-over');
    expect(strokes[1]?.detail).toBe('INK|3|source-over');
    expect(ctx.globalCompositeOperation).toBe('source-over');
  });

  it('does nothing when there is no new segment', () => {
    const ctx = new RecordingContext();
    paintAppend(asContext(ctx), line(10), 9, STYLE);
    expect(ctx.calls.length).toBe(0);
  });
});

describe('paintGradedStroke', () => {
  const ramp = ['A', 'B', 'C', 'D'] as const;

  it('colours each run by its error band and merges even stretches', () => {
    const ctx = new RecordingContext();
    const points = line(9);
    // First half perfect, second half far out.
    const errors = [0, 0, 0, 0, 0.99, 0.99, 0.99, 0.99, 0.99];
    paintGradedStroke(asContext(ctx), points, errors, false, STYLE, [...ramp]);
    const strokes = ctx.calls.filter((c) => c.op === 'stroke').map((c) => c.detail);
    expect(strokes[0]).toBe('GLOW|7|source-over');
    const colours = strokes.slice(1).map((s) => s?.split('|')[0]);
    expect(colours).toEqual(['A', 'D']);
  });

  it('falls back to a plain stroke when there is no ramp', () => {
    const ctx = new RecordingContext();
    paintGradedStroke(asContext(ctx), line(5), [0, 0, 0, 0, 0], false, STYLE, []);
    const strokes = ctx.calls.filter((c) => c.op === 'stroke').map((c) => c.detail);
    expect(strokes).toEqual(['GLOW|7|source-over', 'INK|3|source-over']);
  });
});

describe('paintErrorWhiskers', () => {
  it('draws one hairline per pair', () => {
    const ctx = new RecordingContext();
    const from = line(4);
    const to = from.map((p) => ({ x: p.x, y: p.y + 30 }));
    paintErrorWhiskers(asContext(ctx), from, to, 'W', 1);
    expect(ctx.calls.filter((c) => c.op === 'moveTo').length).toBe(4);
    expect(ctx.calls.filter((c) => c.op === 'lineTo').length).toBe(4);
  });
});

describe('beginFrame', () => {
  it('resets the transform to CSS pixels and wipes the canvas', () => {
    const ctx = new RecordingContext();
    beginFrame(asContext(ctx), 400, 300, 2);
    expect(ctx.calls.map((c) => c.op)).toEqual(['setTransform', 'clearRect']);
    expect(ctx.lineCap).toBe('round');
  });
});

describe('measureAttemptError', () => {
  const data = realGameData();
  const round = generateRound({ mode: 'border', difficulty: 'medium', seed: 'ink-err' }, data);

  it('reports zero error for the truth traced exactly', () => {
    const measured = measureAttemptError(
      round.target.truth,
      round.target.truth,
      round.target.closed,
      round.target.toleranceKm,
    );
    expect(measured.normalised.length).toBe(round.target.truth.length);
    expect(Math.max(...measured.normalised)).toBeLessThan(1e-6);
  });

  it('saturates rather than spending its range on a wild miss', () => {
    const truth = round.target.truth;
    const first = truth[0];
    expect(first).toBeDefined();
    if (first === undefined) return;
    // A degree of latitude away is far more than any sane tolerance.
    const off: Position[] = truth.map((p) => [p[0], p[1] + 12]);
    const measured = measureAttemptError(off, truth, false, round.target.toleranceKm);
    expect(Math.min(...measured.normalised)).toBe(1);
    expect(ERROR_SATURATION_TOLERANCES).toBeGreaterThan(1);
  });

  it('returns a nearest point on the truth for every sample', () => {
    const sample = round.target.truth.slice(0, 20).map((p): Position => [p[0] + 0.05, p[1] + 0.05]);
    const measured = measureAttemptError(sample, round.target.truth, false, round.target.toleranceKm);
    expect(measured.nearest.length).toBe(sample.length);
    expect(measured.distancesKm.every((d) => d > 0 && Number.isFinite(d))).toBe(true);
  });

  it('is empty, not NaN, for an empty attempt', () => {
    const measured = measureAttemptError([], round.target.truth, false, 10);
    expect(measured.normalised).toEqual([]);
  });
});

describe('everyNth', () => {
  it('keeps both ends', () => {
    const items = Array.from({ length: 100 }, (_, i) => i);
    const thinned = everyNth(items, 5);
    expect(thinned.length).toBe(5);
    expect(thinned[0]).toBe(0);
    expect(thinned[thinned.length - 1]).toBe(99);
  });

  it('passes short lists through untouched', () => {
    expect(everyNth([1, 2, 3], 10)).toEqual([1, 2, 3]);
  });
});
