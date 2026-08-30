/**
 * Imperative painting for the ink overlay.
 *
 * Nothing here touches React. The live stroke is repainted straight from the
 * recorder's mutable pixel path on every revision bump, which is the whole
 * reason the map underneath can be an SVG tree of thousands of vertices without
 * the line stuttering behind the finger.
 *
 * The halo is not decoration. A single-colour stroke that reads well over water
 * disappears over land (and the other way round), and the player cannot see
 * what they are drawing exactly where the drawing is hardest. A contrasting
 * outline under the ink makes it legible over both.
 */

export interface Pt {
  readonly x: number;
  readonly y: number;
}

export interface InkStyle {
  /** The line itself. */
  ink: string;
  /** Halo painted underneath it, so the ink reads over land and over water. */
  glow: string;
  widthPx: number;
  glowWidthPx: number;
}

/**
 * Size a canvas's backing store for the display, without touching its CSS box.
 *
 * Scaling the backing store and then scaling the context is what makes the ink
 * crisp on a retina display; scaling the CSS size instead would just make a
 * blurry canvas bigger. Returns false when nothing had to change, so a resize
 * observation that did not actually resize does not clear the ink.
 */
export function fitCanvasToDisplay(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
  dpr: number,
): boolean {
  const scale = dpr > 0 ? dpr : 1;
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  if (canvas.width === w && canvas.height === h) return false;
  canvas.width = w;
  canvas.height = h;
  return true;
}

/** Reset the transform to CSS-pixel space and wipe the frame. */
export function beginFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  dpr: number,
): void {
  const scale = dpr > 0 ? dpr : 1;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
}

function trace(ctx: CanvasRenderingContext2D, points: readonly Pt[], closed: boolean): void {
  ctx.beginPath();
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p === undefined) continue;
    if (i === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  }
  if (closed && points.length >= 3) ctx.closePath();
}

/** A single-colour stroke with its halo. Used for the live and committed ink. */
export function paintStroke(
  ctx: CanvasRenderingContext2D,
  points: readonly Pt[],
  closed: boolean,
  style: InkStyle,
): void {
  if (points.length === 0) return;
  if (points.length === 1) {
    const p = points[0];
    if (p === undefined) return;
    // A tap is still feedback: without this the first pixel of a stroke shows
    // nothing at all and the surface feels dead.
    ctx.beginPath();
    ctx.arc(p.x, p.y, style.widthPx / 2, 0, Math.PI * 2);
    ctx.fillStyle = style.ink;
    ctx.fill();
    return;
  }
  trace(ctx, points, closed);
  ctx.strokeStyle = style.glow;
  ctx.lineWidth = style.glowWidthPx;
  ctx.stroke();
  ctx.strokeStyle = style.ink;
  ctx.lineWidth = style.widthPx;
  ctx.stroke();
}

/**
 * Extend an already-painted stroke with the samples added since the last call.
 *
 * This is the hot path: repainting the whole polyline on every pointer sample
 * is quadratic over a stroke, and a long careful trace of a coastline is
 * thousands of samples. Appending is O(1) per sample.
 *
 * The halo is drawn with `destination-over` so it lands *behind* what is
 * already on the canvas. Painted normally, each chunk's halo would sit on top
 * of the previous chunk's ink and eat a notch out of the line at every join.
 */
export function paintAppend(
  ctx: CanvasRenderingContext2D,
  points: readonly Pt[],
  fromIndex: number,
  style: InkStyle,
): void {
  const start = Math.max(0, fromIndex);
  if (points.length - start < 2) return;
  ctx.beginPath();
  for (let i = start; i < points.length; i++) {
    const p = points[i];
    if (p === undefined) continue;
    if (i === start) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  }
  ctx.globalCompositeOperation = 'destination-over';
  ctx.strokeStyle = style.glow;
  ctx.lineWidth = style.glowWidthPx;
  ctx.stroke();
  ctx.globalCompositeOperation = 'source-over';
  ctx.strokeStyle = style.ink;
  ctx.lineWidth = style.widthPx;
  ctx.stroke();
}

/**
 * The same stroke, but coloured along its length by how far each sample is from
 * the truth.
 *
 * `errors` is index-parallel to `points` and already normalised to 0..1. The
 * ramp is a list of discrete stops rather than an interpolation: banding reads
 * as a scale the player can actually decode ("this stretch is in the second
 * band"), and it avoids mixing colour spaces by hand in a canvas call.
 */
export function paintGradedStroke(
  ctx: CanvasRenderingContext2D,
  points: readonly Pt[],
  errors: readonly number[],
  closed: boolean,
  style: InkStyle,
  ramp: readonly string[],
): void {
  if (points.length < 2 || ramp.length === 0) {
    paintStroke(ctx, points, closed, style);
    return;
  }

  // Halo first, in one pass over the whole line: drawn per-segment it would
  // paint over the segments already coloured.
  trace(ctx, points, closed);
  ctx.strokeStyle = style.glow;
  ctx.lineWidth = style.glowWidthPx;
  ctx.stroke();

  ctx.lineWidth = style.widthPx;
  const bandOf = (index: number): number => {
    const e = errors[index] ?? 0;
    const band = Math.floor(e * ramp.length);
    return band < 0 ? 0 : band >= ramp.length ? ramp.length - 1 : band;
  };

  const total = closed ? points.length : points.length - 1;
  let i = 0;
  while (i < total) {
    const band = bandOf(i);
    const colour = ramp[band] ?? style.ink;
    ctx.beginPath();
    const start = points[i];
    if (start === undefined) break;
    ctx.moveTo(start.x, start.y);
    let j = i;
    // Extend the run while the band holds, so a long even stretch is one path
    // rather than several hundred.
    do {
      j++;
      const p = points[j % points.length];
      if (p === undefined) break;
      ctx.lineTo(p.x, p.y);
    } while (j < total && bandOf(j) === band);
    ctx.strokeStyle = colour;
    ctx.stroke();
    i = j;
  }
}

/**
 * Hairlines from the attempt to the nearest point on the truth.
 *
 * The colour ramp says how wrong a stretch is; these say in which direction,
 * which is the part a player can actually learn from ("I was consistently
 * south of it", not "I was 40 km out").
 */
export function paintErrorWhiskers(
  ctx: CanvasRenderingContext2D,
  from: readonly Pt[],
  to: readonly Pt[],
  colour: string,
  widthPx: number,
): void {
  const count = Math.min(from.length, to.length);
  if (count === 0) return;
  ctx.beginPath();
  for (let i = 0; i < count; i++) {
    const a = from[i];
    const b = to[i];
    if (a === undefined || b === undefined) continue;
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
  }
  ctx.strokeStyle = colour;
  ctx.lineWidth = widthPx;
  ctx.stroke();
}
