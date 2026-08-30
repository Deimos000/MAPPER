/**
 * Turning a finger into geography.
 *
 * `StrokeRecorder` is deliberately framework-free: no React, no DOM types, no
 * projection knowledge beyond the `Unproject` callback it is handed. That is
 * not purity for its own sake — it is what lets the whole feel of the game be
 * unit-tested in node, at speed, without a browser or a canvas.
 *
 * ## The two paths
 *
 * A stroke exists in two spaces at once and both are needed:
 *
 *   pixels — what the ink canvas paints. Kept verbatim so a redraw is a loop
 *            over an array, never a re-projection of hundreds of lon/lat pairs
 *            sixty times a second.
 *   geo    — what the grader scores. All scoring happens in kilometres
 *            (SPEC section 2), so the conversion must happen at capture time,
 *            while the projection that produced the pixel is still the current
 *            one.
 *
 * The two arrays are strictly index-parallel. Anything dropped is dropped from
 * both, so the line the player sees is exactly the line that gets graded —
 * a player who is shown ink they were never scored on has been lied to.
 *
 * ## Why smoothing happens on commit and never during capture
 *
 * Smoothing a live stroke means the rendered line is an average of samples the
 * player has already moved past, so the ink visibly trails the finger. It
 * reads as lag, and lag reads as a broken app — much worse than the slight
 * raggedness it removes. So capture stays raw and honest, and the single
 * smoothing pass runs once, at `end()`, on both paths together.
 */

import type { DrawnStroke, Position } from '@/geo/types';
import type { PointerSample, StrokeOptions, Unproject } from '@/game/types';

/**
 * Minimum pixel travel between kept samples.
 *
 * A pointer stream at 120-240 Hz emits a cluster of samples per millimetre of
 * finger travel; below a few pixels those samples describe sensor noise and a
 * fingertip's contact patch wandering, not intent. Three pixels is under the
 * width of a drawn line, so nothing visible is lost, and it typically thins a
 * raw stream by 5-10x — which is felt everywhere downstream, because the
 * grader densifies whatever it is given.
 */
export const DEFAULT_MIN_POINT_DISTANCE_PX = 3;

/** Middling by default: visibly de-noised, still recognisably the player's line. */
export const DEFAULT_SMOOTHING = 0.5;

/**
 * The snap radius for closing a loop scales with the loop itself: 30 px is a
 * rounding error around a trace of Russia and an enormous concession around
 * one of Luxembourg. Fraction of the stroke's own bbox diagonal, clamped.
 */
export const CLOSE_SNAP_FRACTION = 0.1;
/** ~4 mm at 96 dpi — under half a fingertip contact patch, so it never swallows
 *  a gap the player left on purpose. */
export const MIN_CLOSE_SNAP_PX = 16;
/** Beyond this the "loop" has an opening a player cannot claim not to see. */
export const MAX_CLOSE_SNAP_PX = 64;

/**
 * A ring needs three distinct vertices to enclose anything. Fewer and `closed`
 * stays false: a two-point "ring" would be graded as a there-and-back line of
 * double the length, which is a silently wrong answer rather than a bad one.
 */
export const MIN_CLOSED_VERTICES = 3;

/** Options the recorder needs on top of the shared `StrokeOptions` contract. */
export interface StrokeRecorderOptions extends StrokeOptions {
  /** Pixel -> lon/lat, from whatever projection is currently on screen. */
  unproject: Unproject;
  /** Override the automatic close-snap radius (test hook / UI tuning). */
  closeSnapPx?: number;
}

/**
 * A committed stroke: the `DrawnStroke` the grader wants, plus everything the
 * UI needs to draw it and to talk about how it went.
 */
export interface CapturedStroke extends DrawnStroke {
  /** Index-parallel to `points`. Pixel space of the projection that captured it. */
  pixels: PointerSample[];
  /**
   * Pixel distance from the last sample back to the first. `null` when the
   * mode did not ask for a loop, so "no gap" and "not applicable" stay
   * distinguishable.
   */
  gapPx: number | null;
  /** True when `gapPx` was inside the snap radius and the loop closed silently. */
  snapped: boolean;
  /** The radius `snapped` was judged against, so the UI can explain itself. */
  snapRadiusPx: number;
  /** Wall-clock span of the stroke, from the first sample's `t` to the last. */
  durationMs: number;
  /** Samples thrown away because `unproject` said they were not on Earth. */
  droppedOffGlobe: number;
  /** Samples offered to `extend`, before min-distance thinning. */
  rawSampleCount: number;
}

const EMPTY_PIXELS: readonly PointerSample[] = [];

function emptyCapture(closed: boolean): CapturedStroke {
  return {
    points: [],
    // An empty point list cannot be a ring whatever the mode wanted.
    closed: false,
    pixels: [],
    gapPx: closed ? 0 : null,
    snapped: closed,
    snapRadiusPx: 0,
    durationMs: 0,
    droppedOffGlobe: 0,
    rawSampleCount: 0,
  };
}

/**
 * One-pass 3-tap moving average, blended by `strength`.
 *
 * Chosen over Chaikin because it is continuous in the strength parameter
 * (Chaikin only comes in whole iterations), keeps the vertex count and index
 * correspondence — which is what lets the same weights be applied to the pixel
 * and geographic paths so they cannot drift apart — and leaves the endpoints of
 * an open stroke exactly where the player put them. Endpoints matter: in
 * MODE_BORDER they are the triple points the round is anchored on.
 *
 * A single pass on purpose. Repeated passes keep eating curvature, and past a
 * point they stop removing hand tremor and start removing the sharp bend in a
 * river that the player correctly drew.
 */
export function smoothPolyline(
  points: ReadonlyArray<readonly [number, number]>,
  strength: number,
  closed: boolean,
): Array<[number, number]> {
  const n = points.length;
  const copy = (): Array<[number, number]> => points.map((p) => [p[0], p[1]]);
  if (n < 3 || !(strength > 0)) return copy();

  const s = Math.min(1, strength);
  const at = (i: number): readonly [number, number] => {
    const j = closed ? ((i % n) + n) % n : Math.max(0, Math.min(n - 1, i));
    const p = points[j];
    // Unreachable: j is clamped/wrapped into range. Present so the function
    // has no index-out-of-range branch for the type system to worry about.
    return p ?? [0, 0];
  };

  const out: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) {
    const cur = at(i);
    if (!closed && (i === 0 || i === n - 1)) {
      out.push([cur[0], cur[1]]);
      continue;
    }
    const prev = at(i - 1);
    const next = at(i + 1);
    const mx = (prev[0] + cur[0] + next[0]) / 3;
    const my = (prev[1] + cur[1] + next[1]) / 3;
    out.push([cur[0] + (mx - cur[0]) * s, cur[1] + (my - cur[1]) * s]);
  }
  return out;
}

/**
 * True when consecutive longitudes jump more than half the globe, i.e. the
 * path crosses the antimeridian. Averaging lon/lat across such a jump would
 * fling the smoothed vertex to the far side of the planet, so smoothing is
 * skipped entirely for those strokes — a slightly ragged line is a far smaller
 * error than a vertex in the wrong ocean.
 */
function wrapsAntimeridian(points: readonly Position[], closed: boolean): boolean {
  const n = points.length;
  for (let i = 1; i < n; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (a === undefined || b === undefined) continue;
    if (Math.abs(b[0] - a[0]) > 180) return true;
  }
  if (closed && n > 1) {
    const first = points[0];
    const last = points[n - 1];
    if (first !== undefined && last !== undefined && Math.abs(last[0] - first[0]) > 180) {
      return true;
    }
  }
  return false;
}

function bboxDiagonalPx(pixels: readonly PointerSample[]): number {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pixels) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return 0;
  return Math.hypot(maxX - minX, maxY - minY);
}

/**
 * Records one stroke at a time.
 *
 * Lifecycle: `begin` -> `extend`* -> `end` | `cancel`. Every method is safe to
 * call in any order; out-of-sequence calls are ignored rather than throwing,
 * because the caller is a pointer event stream and pointer event streams lose
 * events (the pointer leaves the window, the OS steals it for a gesture, the
 * tab is backgrounded mid-drag).
 */
export class StrokeRecorder {
  private readonly unproject: Unproject;
  private readonly wantClosed: boolean;
  private readonly minDistancePx: number;
  private readonly smoothing: number;
  private readonly closeSnapPx: number | null;

  /** Live, in-progress paths. Index-parallel. Mutated in place while drawing. */
  private livePixels: PointerSample[] = [];
  private liveGeo: Position[] = [];

  private drawing = false;
  private startT = 0;
  private droppedOffGlobe = 0;
  private rawSampleCount = 0;
  private committed: CapturedStroke | null = null;

  private readonly listeners = new Set<() => void>();
  private revision = 0;

  constructor(opts: StrokeRecorderOptions) {
    this.unproject = opts.unproject;
    this.wantClosed = opts.closed;
    this.minDistancePx = Math.max(0, opts.minPointDistancePx ?? DEFAULT_MIN_POINT_DISTANCE_PX);
    this.smoothing = Math.min(1, Math.max(0, opts.smoothing ?? DEFAULT_SMOOTHING));
    this.closeSnapPx = opts.closeSnapPx ?? null;
  }

  get isDrawing(): boolean {
    return this.drawing;
  }

  /**
   * The path to paint: the live stroke while drawing, otherwise the last
   * committed one so the ink stays on screen through the reveal.
   *
   * The returned array is the recorder's own and is mutated in place during a
   * stroke — deliberately, so that sixty repaints a second allocate nothing.
   * Consumers must therefore not use its identity to detect change; that is
   * what `subscribe`/`getRevision` are for.
   */
  get pixelPath(): readonly PointerSample[] {
    if (this.drawing) return this.livePixels;
    return this.committed?.pixels ?? EMPTY_PIXELS;
  }

  /** Geographic path matching `pixelPath`, index for index. */
  get geoPath(): readonly Position[] {
    if (this.drawing) return this.liveGeo;
    return this.committed?.points ?? [];
  }

  get pointCount(): number {
    return this.pixelPath.length;
  }

  get lastStroke(): CapturedStroke | null {
    return this.committed;
  }

  /** Gap of the last committed loop, or null when there isn't one to report. */
  get gapPx(): number | null {
    return this.committed?.gapPx ?? null;
  }

  /** Monotonic counter; changes whenever `pixelPath` changed. */
  getRevision = (): number => this.revision;

  /**
   * Subscribe to path mutations. The ink canvas uses this to redraw itself
   * without React being involved; `useSyncExternalStore(subscribe, getRevision)`
   * also works when a component genuinely wants to re-render.
   */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  begin(sample: PointerSample): void {
    // A `begin` without a matching `end` means the previous pointerup was
    // lost; starting clean is the only recoverable interpretation.
    //
    // The previously committed stroke is deliberately NOT dropped here, only at
    // `end()`. `pixelPath` already switches to the live path the moment drawing
    // starts, so the old ink disappears from screen immediately — but if this
    // new stroke turns out to be a stray tap that gets cancelled, the player's
    // actual attempt is still there instead of having been destroyed by a
    // gesture they did not mean to make.
    this.livePixels = [];
    this.liveGeo = [];
    this.droppedOffGlobe = 0;
    this.rawSampleCount = 1;
    this.drawing = true;
    this.startT = sample.t;
    this.accept(sample, true);
    this.bump();
  }

  /** Returns true when the sample survived thinning and projection. */
  extend(sample: PointerSample): boolean {
    if (!this.drawing) return false;
    this.rawSampleCount++;
    const kept = this.accept(sample, false);
    if (kept) this.bump();
    return kept;
  }

  /**
   * Commit the stroke. Always returns something the grader can survive: a
   * single tap yields one point, a stroke entirely off-globe yields none, and
   * `grade()` scores both as zero rather than NaN.
   *
   * Calling `end()` twice returns the same committed stroke rather than a
   * second, empty one — a duplicated pointerup must not erase the attempt.
   */
  end(): CapturedStroke {
    if (!this.drawing) return this.committed ?? emptyCapture(this.wantClosed);
    this.drawing = false;
    const stroke = this.buildCapture();
    this.livePixels = [];
    this.liveGeo = [];
    this.committed = stroke;
    this.bump();
    return stroke;
  }

  /** Abandon the in-progress stroke, keeping any previously committed one. */
  cancel(): void {
    if (!this.drawing) return;
    this.drawing = false;
    this.livePixels = [];
    this.liveGeo = [];
    this.bump();
  }

  /**
   * Undo the last thing that happened: an in-progress stroke if there is one,
   * otherwise the committed stroke. Returns true when something was undone, so
   * a UI can grey the control out.
   */
  undo(): boolean {
    if (this.drawing) {
      this.cancel();
      return true;
    }
    if (this.committed === null) return false;
    this.committed = null;
    this.bump();
    return true;
  }

  /** Forget everything — used when the round changes under the recorder. */
  clear(): void {
    const hadSomething = this.drawing || this.committed !== null;
    this.drawing = false;
    this.livePixels = [];
    this.liveGeo = [];
    this.committed = null;
    this.droppedOffGlobe = 0;
    this.rawSampleCount = 0;
    if (hadSomething) this.bump();
  }

  // -- internals ------------------------------------------------------------

  private bump(): void {
    this.revision++;
    for (const listener of this.listeners) listener();
  }

  /**
   * Thin, project, store. `force` skips the distance test for the first sample
   * of a stroke, which has nothing to be far from.
   */
  private accept(sample: PointerSample, force: boolean): boolean {
    const { x, y } = sample;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;

    if (!force) {
      const prev = this.livePixels[this.livePixels.length - 1];
      if (prev !== undefined) {
        const dx = x - prev.x;
        const dy = y - prev.y;
        // Squared comparison: this runs on every pointermove.
        if (dx * dx + dy * dy < this.minDistancePx * this.minDistancePx) return false;
      }
    }

    // Off-globe samples are dropped, not clamped. Clamping would invent a
    // coastline-hugging vertex the player never drew and then grade them on it.
    const geo = this.unproject(x, y);
    if (geo === null || !Number.isFinite(geo[0]) || !Number.isFinite(geo[1])) {
      this.droppedOffGlobe++;
      return false;
    }

    this.livePixels.push({ x, y, t: sample.t });
    this.liveGeo.push([geo[0], geo[1]]);
    return true;
  }

  private snapRadiusFor(pixels: readonly PointerSample[]): number {
    if (this.closeSnapPx !== null) return this.closeSnapPx;
    const scaled = CLOSE_SNAP_FRACTION * bboxDiagonalPx(pixels);
    return Math.min(MAX_CLOSE_SNAP_PX, Math.max(MIN_CLOSE_SNAP_PX, scaled));
  }

  private buildCapture(): CapturedStroke {
    const pixels = this.livePixels.map((p): PointerSample => ({ x: p.x, y: p.y, t: p.t }));
    const geo = this.liveGeo.map((p): Position => [p[0], p[1]]);
    const droppedOffGlobe = this.droppedOffGlobe;
    const rawSampleCount = this.rawSampleCount;

    if (pixels.length === 0) {
      return {
        ...emptyCapture(this.wantClosed),
        droppedOffGlobe,
        rawSampleCount,
      };
    }

    let gapPx: number | null = null;
    let snapped = false;
    let snapRadiusPx = 0;

    if (this.wantClosed) {
      snapRadiusPx = this.snapRadiusFor(pixels);
      const first = pixels[0];
      const last = pixels[pixels.length - 1];
      if (first !== undefined && last !== undefined) {
        gapPx = Math.hypot(last.x - first.x, last.y - first.y);
        snapped = gapPx <= snapRadiusPx;
      } else {
        gapPx = 0;
        snapped = true;
      }
      // The mode demands a loop, so the loop is closed either way — but a gap
      // the player can see must be reported, not silently papered over, or the
      // score looks unfair for a reason they were never told about.

      // Ring convention (@/geo/types): first !== last, the closing vertex is
      // never repeated. If the player did land essentially on their start, that
      // final vertex IS the first one and has to go.
      if (pixels.length >= MIN_CLOSED_VERTICES + 1 && gapPx <= Math.max(this.minDistancePx, 1)) {
        pixels.pop();
        geo.pop();
      }
    }

    const closed = this.wantClosed && geo.length >= MIN_CLOSED_VERTICES;

    let smoothedGeo = geo;
    let smoothedPixels = pixels;
    if (this.smoothing > 0 && geo.length >= 3 && !wrapsAntimeridian(geo, closed)) {
      // Same kernel, same indices, applied to both spaces: the ink the player
      // is left looking at is exactly the line that was graded.
      const g = smoothPolyline(geo, this.smoothing, closed);
      smoothedGeo = g.map((p): Position => [p[0], p[1]]);
      const px = smoothPolyline(pixels.map((p) => [p.x, p.y] as const), this.smoothing, closed);
      smoothedPixels = px.map((p, i): PointerSample => ({
        x: p[0],
        y: p[1],
        t: pixels[i]?.t ?? 0,
      }));
    }

    const lastPixel = pixels[pixels.length - 1];
    const durationMs = lastPixel === undefined ? 0 : Math.max(0, lastPixel.t - this.startT);

    return {
      points: smoothedGeo,
      closed,
      pixels: smoothedPixels,
      gapPx,
      snapped,
      snapRadiusPx,
      durationMs,
      droppedOffGlobe,
      rawSampleCount,
    };
  }
}
