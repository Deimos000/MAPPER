/**
 * React binding for `StrokeRecorder`.
 *
 * ## Keeping pointermove off the React render path
 *
 * This is the part that decides whether the game feels good. A stroke produces
 * 100-250 pointer events a second; the map underneath it is an SVG tree of
 * country paths with thousands of vertices. If each move set React state, React
 * would reconcile that tree between every pair of samples and the line would
 * visibly stutter behind the finger.
 *
 * So the live path never lives in React state. It lives inside the recorder,
 * in a ref, mutated in place. The hook exposes an external-store pair —
 * `subscribe(listener)` and `getRevision()` — and the ink canvas uses it one of
 * two ways:
 *
 *   Preferred, zero renders: subscribe in an effect and paint imperatively
 *   from `pixelPath` into the 2D context. Nothing in React re-renders at all.
 *
 *     useEffect(() => capture.subscribe(draw), [capture, draw]);
 *
 *   Or, when a component really does want to re-render (a point counter, say),
 *   `useSyncExternalStore(capture.subscribe, capture.getRevision)` — which
 *   still re-renders only that component, not the map.
 *
 * React state here changes exactly twice per stroke: `isDrawing` at pointerdown
 * and at pointerup. Those two renders are unavoidable and are cheap.
 *
 * ## The canvas element needs `touch-action: none`
 *
 * WAVE 3: the drawing surface must carry `style={{ touchAction: 'none' }}` (and
 * ideally `userSelect: 'none'`). Without it a touch drag is claimed by the
 * browser's scroll/pinch gesture before it ever reaches JavaScript, and
 * `preventDefault` on pointermove cannot take it back — by then the browser has
 * already decided the gesture is a scroll and stops sending pointer events at
 * all. This is not a nice-to-have; drawing is simply broken on touch without it.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';

import type { PointerSample, StrokeOptions, Unproject } from '@/game/types';
import { StrokeRecorder } from './strokeRecorder';
import type { CapturedStroke } from './strokeRecorder';

export interface UseStrokeCaptureOptions extends StrokeOptions {
  /** Pixel -> lon/lat for the projection currently on screen. */
  unproject: Unproject;
  /** Called once per completed stroke, with the graded-ready result. */
  onCommit?: (stroke: CapturedStroke) => void;
  /** Called when the pen goes down and a stroke actually starts. */
  onBegin?: () => void;
  /** Swallow all input — e.g. while grading or during the reveal. */
  disabled?: boolean;
  /** Override the automatic close-snap radius. */
  closeSnapPx?: number;
}

export interface StrokeCapture {
  onPointerDown: (event: ReactPointerEvent<Element>) => void;
  onPointerMove: (event: ReactPointerEvent<Element>) => void;
  onPointerUp: (event: ReactPointerEvent<Element>) => void;
  onPointerCancel: (event: ReactPointerEvent<Element>) => void;

  isDrawing: boolean;
  /**
   * Live pixel path. Mutated in place, so its identity never changes — use
   * `subscribe` to learn that it moved, never `useEffect` on this value.
   */
  pixelPath: readonly PointerSample[];
  /** Gap of the last committed loop in pixels; null when not a closed mode. */
  gapPx: number | null;

  undo: () => void;
  clear: () => void;

  /** External-store pair for the ink canvas. See the module header. */
  subscribe: (listener: () => void) => () => void;
  getRevision: () => number;

  /** Escape hatch for tests and for imperative canvas code. */
  recorder: StrokeRecorder;
}

/** Monotonic clock in ms; `performance` is absent in node test environments. */
function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export function useStrokeCapture(options: UseStrokeCaptureOptions): StrokeCapture {
  const {
    closed,
    minPointDistancePx,
    smoothing,
    closeSnapPx,
    unproject,
    onCommit,
    onBegin,
    disabled = false,
  } = options;

  // Callbacks and the projection go through refs so that a new inline arrow on
  // every parent render does not rebuild the recorder or the handlers. The
  // projection in particular changes on every window resize, and rebuilding the
  // recorder mid-stroke would throw away the stroke in progress.
  const unprojectRef = useRef<Unproject>(unproject);
  const onCommitRef = useRef<UseStrokeCaptureOptions['onCommit']>(onCommit);
  const onBeginRef = useRef<UseStrokeCaptureOptions['onBegin']>(onBegin);
  const disabledRef = useRef<boolean>(disabled);
  // Updated in an effect rather than during render: a render that React
  // discards must not leave its projection behind in a ref. Handlers only fire
  // after a commit, so they always see the current values.
  useEffect(() => {
    unprojectRef.current = unproject;
    onCommitRef.current = onCommit;
    onBeginRef.current = onBegin;
    disabledRef.current = disabled;
  });

  // Rebuilt only for options the recorder reads once, in its constructor.
  // Those are round-level settings, so losing the ink when they change is
  // correct: a different round is a different stroke.
  const recorder = useMemo(
    () =>
      new StrokeRecorder({
        closed,
        minPointDistancePx,
        smoothing,
        closeSnapPx,
        unproject: (x, y) => unprojectRef.current(x, y),
      }),
    [closed, minPointDistancePx, smoothing, closeSnapPx],
  );

  const [isDrawing, setIsDrawing] = useState(false);
  const [gapPx, setGapPx] = useState<number | null>(null);

  /** The one pointer that owns the stroke. Everything else is ignored. */
  const activePointerRef = useRef<number | null>(null);
  /**
   * Canvas rect captured at pointerdown. The map cannot move during a stroke
   * (touch-action: none stops the page scrolling), so reading it once beats
   * forcing a layout flush on every move.
   */
  const rectRef = useRef<{ left: number; top: number } | null>(null);
  const startTimeRef = useRef<number>(0);

  // A recorder swapped out under an in-flight stroke leaves `isDrawing` stuck.
  useEffect(() => {
    activePointerRef.current = null;
    setIsDrawing(false);
    setGapPx(null);
    return () => {
      recorder.clear();
    };
  }, [recorder]);

  const sampleFrom = useCallback((clientX: number, clientY: number): PointerSample => {
    const rect = rectRef.current;
    return {
      x: clientX - (rect?.left ?? 0),
      y: clientY - (rect?.top ?? 0),
      t: nowMs() - startTimeRef.current,
    };
  }, []);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<Element>) => {
      if (disabledRef.current) return;
      // Secondary buttons (right-click, pen eraser, back/forward) are not
      // drawing gestures; `isPrimary` is false for every finger after the first,
      // so a second finger landing mid-stroke cannot corrupt the line.
      if (event.button !== 0 || !event.isPrimary) return;
      if (activePointerRef.current !== null) return;

      const target = event.currentTarget;
      // Keeps receiving moves after the finger leaves the canvas, so a stroke
      // that overshoots the edge is still recorded instead of ending abruptly.
      if (typeof target.setPointerCapture === 'function') {
        try {
          target.setPointerCapture(event.pointerId);
        } catch {
          // Pointer already gone; capture is an optimisation, not a requirement.
        }
      }
      // Stops text selection and the browser's native drag from starting.
      event.preventDefault();

      const box = target.getBoundingClientRect();
      rectRef.current = { left: box.left, top: box.top };
      startTimeRef.current = nowMs();
      activePointerRef.current = event.pointerId;

      recorder.begin(sampleFrom(event.clientX, event.clientY));
      setIsDrawing(true);
      setGapPx(null);
      onBeginRef.current?.();
    },
    [recorder, sampleFrom],
  );

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<Element>) => {
      if (activePointerRef.current !== event.pointerId) return;
      event.preventDefault();

      // Coalesced events carry the samples the browser batched into this frame.
      // Using them roughly triples the fidelity of a fast stroke at no cost:
      // the recorder's min-distance filter throws away whatever is redundant.
      const native = event.nativeEvent;
      const coalesced =
        typeof native.getCoalescedEvents === 'function' ? native.getCoalescedEvents() : null;
      if (coalesced !== null && coalesced.length > 0) {
        for (const point of coalesced) {
          recorder.extend(sampleFrom(point.clientX, point.clientY));
        }
      } else {
        recorder.extend(sampleFrom(event.clientX, event.clientY));
      }
    },
    [recorder, sampleFrom],
  );

  const finish = useCallback(
    (event: ReactPointerEvent<Element>, commit: boolean) => {
      if (activePointerRef.current !== event.pointerId) return;
      activePointerRef.current = null;

      const target = event.currentTarget;
      if (typeof target.releasePointerCapture === 'function') {
        try {
          target.releasePointerCapture(event.pointerId);
        } catch {
          // Already released by the browser (pointercancel does this for us).
        }
      }

      if (!commit) {
        recorder.cancel();
        setIsDrawing(false);
        setGapPx(null);
        return;
      }

      recorder.extend(sampleFrom(event.clientX, event.clientY));
      const stroke = recorder.end();
      setIsDrawing(false);
      setGapPx(stroke.gapPx);
      onCommitRef.current?.(stroke);
    },
    [recorder, sampleFrom],
  );

  const onPointerUp = useCallback(
    (event: ReactPointerEvent<Element>) => {
      finish(event, true);
    },
    [finish],
  );

  const onPointerCancel = useCallback(
    (event: ReactPointerEvent<Element>) => {
      // The OS took the gesture (a system edge swipe, an incoming call). The
      // partial stroke is not an answer, so it is discarded rather than graded.
      finish(event, false);
    },
    [finish],
  );

  const undo = useCallback(() => {
    if (recorder.undo()) {
      setIsDrawing(recorder.isDrawing);
      setGapPx(recorder.gapPx);
    }
  }, [recorder]);

  const clear = useCallback(() => {
    recorder.clear();
    activePointerRef.current = null;
    setIsDrawing(false);
    setGapPx(null);
  }, [recorder]);

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    isDrawing,
    pixelPath: recorder.pixelPath,
    gapPx,
    undo,
    clear,
    subscribe: recorder.subscribe,
    getRevision: recorder.getRevision,
    recorder,
  };
}
