/**
 * The camera's input layer: wheel, pinch, drag, double-tap, buttons, keyboard.
 *
 * ## Two cameras, and why there have to be two
 *
 * Rebuilding a round's path strings costs 20-35 ms — a 50 m coastline is
 * thousands of vertices, and MODE_COUNTRY paints the whole world's. A trackpad
 * emits wheel events at 50-120 Hz. Reprojecting per event would turn a smooth
 * gesture into a slideshow.
 *
 * So this hook keeps `camera` (what the player is manipulating, updated per
 * event) and `renderCamera` (what the paths were last built at, updated once
 * the gesture goes quiet). The gap between them is a single similarity
 * transform which the renderer applies for free — an SVG `transform` attribute
 * and two multiplications on the ink.
 *
 * The invariant that makes this safe: `camera` is ALWAYS what is on screen, and
 * `MapStage.unproject` composes the same relative transform. There is no moment
 * where the pixels show one camera and the recorder believes another, including
 * mid-gesture and mid-animation.
 *
 * ## Panning versus drawing — the gesture rules, and why
 *
 * Drawing is the primary action, so it never costs a mode switch or a modifier.
 *
 *   TOUCH   One finger draws. A second finger takes the gesture away from the
 *           recorder and becomes a two-finger pan/zoom, abandoning whatever
 *           partial stroke the first finger had made.
 *
 *           The alternative — ignoring the second finger, which is what the
 *           recorder does on its own — is worse than it sounds: a player who
 *           puts two fingers down to pinch has already, a few milliseconds
 *           earlier, put ONE finger down, so they get a stray dot of ink and no
 *           zoom at all. Reassigning the gesture is what every drawing app with
 *           a canvas does (Procreate, Photoshop, Figma) and it is what a
 *           two-finger gesture already means everywhere else on a touchscreen.
 *           Losing the partial stroke is acceptable because it is recoverable
 *           in one gesture, and because a player mid-trace does not
 *           spontaneously reach for a second finger.
 *
 *   MOUSE   Left-drag draws. Panning is the middle button, or Space held, or
 *           any left-drag once drawing is over (the reveal). The wheel zooms to
 *           the cursor, so the common case — "let me see more around this" —
 *           needs no chord at all.
 *
 * Zoom is refused outright while a stroke is in progress: the recorder assumes
 * a fixed camera, and MapStage abandons a stroke whose camera changed under it.
 * A wheel event during a stroke is therefore ignored rather than allowed to
 * destroy the line the player is drawing.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';

import {
  IDENTITY_CAMERA,
  ZOOM_STEP,
  clampCamera,
  cameraEquals,
  cameraNearlyEquals,
  panBy,
  pinch,
  relativeTransform,
  zoomAbout,
} from './camera';
import type { Camera, RelTransform } from './camera';

/**
 * How long the camera must be quiet before the paths are rebuilt at its scale.
 *
 * Long enough that a trackpad's inertial tail does not trigger a reprojection
 * per flick; short enough that the crisp map arrives before the player has
 * finished looking at where they landed.
 */
export const SETTLE_MS = 130;

/** Pixels an arrow key pans. About a thumb's width on a phone. */
const KEY_PAN_PX = 72;

/**
 * Double-tap window and slop.
 *
 * Detected from pointer events rather than from `dblclick`, for two reasons.
 * `dblclick` does not exist for a touch tap in every engine; and the second tap
 * has to be intercepted at POINTERDOWN, before the recorder sees it, or the two
 * taps each leave a dot of ink behind the newly zoomed map.
 */
const DOUBLE_TAP_MS = 320;
const DOUBLE_TAP_PX = 26;
/** What one double-tap is worth. Two of them is 4x — a recognisable step. */
const DOUBLE_TAP_FACTOR = 2;

/** Wheel delta -> zoom factor. The trackpad's pinch arrives as ctrl+wheel. */
const WHEEL_GAIN = 0.0022;
const PINCH_WHEEL_GAIN = 0.01;
/** No single event may zoom by more than this, whatever the OS reports. */
const MAX_WHEEL_FACTOR = 4;

type GestureKind = 'pan' | 'pinch';

interface Gesture {
  kind: GestureKind;
  /** Pointer that owns a pan. */
  id: number;
  /** The other finger of a pinch. */
  idB: number;
  startCamera: Camera;
  a0: [number, number];
  b0: [number, number];
  last: [number, number];
}

export interface UseMapCameraOptions {
  width: number;
  height: number;
  /** Changing this restores the round's own framing. */
  resetKey: string | null;
  /** True while a stroke is in progress. Zoom input is refused. */
  isDrawing: () => boolean;
  /** True when a plain drag should pan because nothing can be drawn. */
  panOnDrag: boolean;
  /** A two-finger gesture is claiming a stroke the recorder had. */
  onTakeOver?: () => void;
  onZoomChange?: ((zoom: number) => void) | undefined;
  /** The surface pointer events land on; used for hit coordinates and focus. */
  surfaceRef: { current: HTMLElement | null };
  reducedMotion: boolean;
  /** Duration of a stepped zoom. Ignored under reduced motion. */
  animMs: number;
}

export interface MapCameraApi {
  /** What is on screen right now. */
  camera: Camera;
  /** What the path strings were built at. */
  renderCamera: Camera;
  /** Carries `renderCamera` pixels onto the `camera` screen. */
  rel: RelTransform;
  getZoom: () => number;
  zoomIn: () => void;
  zoomOut: () => void;
  resetView: () => void;
  /** Native wheel handler — must be registered non-passive to preventDefault. */
  onWheel: (event: WheelEvent) => void;
  /** Each returns true when the camera consumed the event. */
  onPointerDown: (event: ReactPointerEvent<Element>) => boolean;
  onPointerMove: (event: ReactPointerEvent<Element>) => boolean;
  onPointerUp: (event: ReactPointerEvent<Element>) => boolean;
  /** True while a drag/pinch owns the surface, for the cursor. */
  panning: boolean;
}

function now(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/** Zoom moves geometrically, pan linearly — a linear zoom ramp reads as easing
 *  into the target and then rushing, because scale is perceived as a ratio. */
function lerpCamera(from: Camera, to: Camera, t: number): Camera {
  return {
    zoom: from.zoom * (to.zoom / from.zoom) ** t,
    x: from.x + (to.x - from.x) * t,
    y: from.y + (to.y - from.y) * t,
  };
}

export function useMapCamera(options: UseMapCameraOptions): MapCameraApi {
  // Only these three are read during render; the rest are read at gesture time
  // through `latest`, so that a parent's inline arrow cannot rebuild a handler
  // a live gesture is running on.
  const { width, height, resetKey } = options;

  const [camera, setCamera] = useState<Camera>(IDENTITY_CAMERA);
  const [renderCamera, setRenderCamera] = useState<Camera>(IDENTITY_CAMERA);
  const [panning, setPanning] = useState(false);

  const cameraRef = useRef<Camera>(camera);
  const sizeRef = useRef({ width, height });
  sizeRef.current = { width, height };

  // Callbacks and live flags through refs, so a new inline arrow on a parent
  // render never rebuilds a handler that a gesture is currently running on.
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });

  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const frame = useRef<number | null>(null);

  const cancelSettle = useCallback(() => {
    if (settleTimer.current !== null) {
      clearTimeout(settleTimer.current);
      settleTimer.current = null;
    }
  }, []);

  const cancelAnimation = useCallback(() => {
    if (frame.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(frame.current);
    }
    frame.current = null;
  }, []);

  /**
   * Move the camera.
   *
   * `settle: 'now'` rebuilds the paths in the same React batch — right for a
   * discrete act (a button, a key, the end of a gesture), where one 30 ms
   * reprojection is invisible and a soft map for another 130 ms would not be.
   * `'defer'` is for the frames of a gesture, where the reprojection is the
   * thing we are avoiding.
   */
  const commit = useCallback(
    (next: Camera, settle: 'now' | 'defer') => {
      cameraRef.current = next;
      setCamera(next);
      cancelSettle();
      if (settle === 'now') {
        setRenderCamera(next);
        return;
      }
      settleTimer.current = setTimeout(() => {
        settleTimer.current = null;
        setRenderCamera(cameraRef.current);
      }, SETTLE_MS);
    },
    [cancelSettle],
  );

  useEffect(
    () => () => {
      cancelSettle();
      cancelAnimation();
    },
    [cancelSettle, cancelAnimation],
  );

  const animateTo = useCallback(
    (target: Camera) => {
      cancelAnimation();
      const from = cameraRef.current;
      if (cameraNearlyEquals(from, target)) {
        commit(target, 'now');
        return;
      }
      const ms = latest.current.reducedMotion ? 0 : latest.current.animMs;
      if (ms <= 0 || typeof requestAnimationFrame !== 'function') {
        // Not a shortened animation — the final state, immediately. A 1 ms
        // zoom is a flicker, which is the thing reduced motion asks us to
        // stop doing.
        commit(target, 'now');
        return;
      }
      const started = now();
      const step = (): void => {
        const t = Math.min(1, (now() - started) / ms);
        if (t >= 1) {
          frame.current = null;
          commit(target, 'now');
          return;
        }
        // Emphasized-decelerate in spirit: quick off the mark, long settle.
        commit(lerpCamera(from, target, 1 - (1 - t) ** 3), 'defer');
        frame.current = requestAnimationFrame(step);
      };
      frame.current = requestAnimationFrame(step);
    },
    [cancelAnimation, commit],
  );

  const stepZoom = useCallback(
    (factor: number, px?: number, py?: number) => {
      const { width: w, height: h } = sizeRef.current;
      if (!(w > 0) || !(h > 0)) return;
      animateTo(zoomAbout(cameraRef.current, factor, px ?? w / 2, py ?? h / 2, w, h));
    },
    [animateTo],
  );

  const zoomIn = useCallback(() => {
    if (latest.current.isDrawing()) return;
    stepZoom(ZOOM_STEP);
  }, [stepZoom]);

  const zoomOut = useCallback(() => {
    if (latest.current.isDrawing()) return;
    stepZoom(1 / ZOOM_STEP);
  }, [stepZoom]);

  const resetView = useCallback(() => {
    if (latest.current.isDrawing()) return;
    animateTo(IDENTITY_CAMERA);
  }, [animateTo]);

  // A new round is a new framing. Not animated: there is nothing on screen yet
  // that a movement could explain.
  useEffect(() => {
    cancelAnimation();
    cancelSettle();
    cameraRef.current = IDENTITY_CAMERA;
    setCamera(IDENTITY_CAMERA);
    setRenderCamera(IDENTITY_CAMERA);
  }, [resetKey, cancelAnimation, cancelSettle]);

  // A resize changes what "off screen" means, so a pan that was legal may not
  // be any more.
  useEffect(() => {
    const clamped = clampCamera(cameraRef.current, width, height);
    if (!cameraEquals(clamped, cameraRef.current)) commit(clamped, 'now');
  }, [width, height, commit]);

  const onZoomChange = options.onZoomChange;
  const zoom = camera.zoom;
  useEffect(() => {
    onZoomChange?.(zoom);
  }, [onZoomChange, zoom]);

  // ------------------------------------------------------------- pointers --

  /** Space is the conventional "temporarily, this drag is a pan" in every
   *  drawing tool; it is the only pan chord that leaves both mouse buttons
   *  free for what they already do. */
  const spaceHeld = useRef(false);

  const pointers = useRef(new Map<number, [number, number]>());
  const downAt = useRef(new Map<number, { t: number; x: number; y: number }>());
  const lastTap = useRef<{ t: number; x: number; y: number } | null>(null);
  const gesture = useRef<Gesture | null>(null);
  /** Once a gesture has claimed the surface, no pointer draws until all lift. */
  const blocked = useRef(false);
  const rect = useRef<{ left: number; top: number }>({ left: 0, top: 0 });

  const readRect = useCallback(() => {
    const node = latest.current.surfaceRef.current;
    if (node === null) return;
    const box = node.getBoundingClientRect();
    rect.current = { left: box.left, top: box.top };
  }, []);

  const localOf = useCallback(
    (event: { clientX: number; clientY: number }): [number, number] => [
      event.clientX - rect.current.left,
      event.clientY - rect.current.top,
    ],
    [],
  );

  const endGesture = useCallback(() => {
    if (gesture.current === null) return;
    gesture.current = null;
    setPanning(false);
    // The paths have been soft-scaled for the whole gesture; rebuild them at
    // the scale the player actually landed on.
    commit(cameraRef.current, 'now');
  }, [commit]);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<Element>): boolean => {
      if (blocked.current) {
        pointers.current.set(event.pointerId, localOf(event));
        return true;
      }
      if (pointers.current.size === 0) readRect();
      const point = localOf(event);
      pointers.current.set(event.pointerId, point);
      downAt.current.set(event.pointerId, { t: now(), x: point[0], y: point[1] });

      // The second tap of a double-tap, caught before the recorder can turn it
      // into a second dot of ink. `onTakeOver` wipes the first tap's dot too,
      // so a double-tap zooms and leaves a clean canvas.
      const previous = lastTap.current;
      if (
        previous !== null
        && pointers.current.size === 1
        && now() - previous.t <= DOUBLE_TAP_MS
        && Math.hypot(point[0] - previous.x, point[1] - previous.y) <= DOUBLE_TAP_PX
      ) {
        lastTap.current = null;
        blocked.current = true;
        latest.current.onTakeOver?.();
        stepZoom(DOUBLE_TAP_FACTOR, point[0], point[1]);
        event.preventDefault();
        return true;
      }

      const touch = event.pointerType === 'touch';
      const two = touch && pointers.current.size >= 2;

      if (two) {
        const ids = [...pointers.current.keys()];
        const idA = ids[0];
        const idB = ids[1];
        const a = idA === undefined ? undefined : pointers.current.get(idA);
        const b = idB === undefined ? undefined : pointers.current.get(idB);
        if (idA === undefined || idB === undefined || a === undefined || b === undefined) {
          return false;
        }
        cancelAnimation();
        // The first finger may have been drawing. Take the stroke away before
        // touching the camera: MapStage abandons a stroke whose projection
        // changed under it, and this way there is no stroke left to abandon.
        if (latest.current.isDrawing()) latest.current.onTakeOver?.();
        gesture.current = {
          kind: 'pinch',
          id: idA,
          idB,
          startCamera: cameraRef.current,
          a0: a,
          b0: b,
          last: point,
        };
        blocked.current = true;
        setPanning(true);
        return true;
      }

      const wantsPan = touch
        ? latest.current.panOnDrag
        : event.button === 1 || spaceHeld.current || latest.current.panOnDrag;
      if (!wantsPan) return false;
      if (!touch && event.button !== 0 && event.button !== 1) return false;

      cancelAnimation();
      gesture.current = {
        kind: 'pan',
        id: event.pointerId,
        idB: -1,
        startCamera: cameraRef.current,
        a0: point,
        b0: point,
        last: point,
      };
      blocked.current = true;
      setPanning(true);
      const target = event.currentTarget;
      if (typeof target.setPointerCapture === 'function') {
        try {
          target.setPointerCapture(event.pointerId);
        } catch {
          // Pointer already gone; capture is an optimisation, not a requirement.
        }
      }
      event.preventDefault();
      return true;
    },
    [cancelAnimation, localOf, readRect, stepZoom],
  );

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<Element>): boolean => {
      const active = gesture.current;
      if (active === null) return blocked.current;
      if (!pointers.current.has(event.pointerId)) return blocked.current;

      const point = localOf(event);
      pointers.current.set(event.pointerId, point);
      const { width: w, height: h } = sizeRef.current;

      if (active.kind === 'pan') {
        if (event.pointerId !== active.id) return true;
        commit(
          panBy(cameraRef.current, point[0] - active.last[0], point[1] - active.last[1], w, h),
          'defer',
        );
        active.last = point;
        return true;
      }

      const a = pointers.current.get(active.id);
      const b = pointers.current.get(active.idB);
      if (a === undefined || b === undefined) return true;
      commit(pinch(active.startCamera, active.a0, active.b0, a, b, w, h), 'defer');
      return true;
    },
    [commit, localOf],
  );

  const onPointerUp = useCallback(
    (event: ReactPointerEvent<Element>): boolean => {
      const wasBlocked = blocked.current;
      pointers.current.delete(event.pointerId);
      const down = downAt.current.get(event.pointerId);
      downAt.current.delete(event.pointerId);

      // A tap is a pointer that went down and came up in the same place. A
      // stroke is not, so tracing a coastline can never arm a zoom.
      const point = localOf(event);
      lastTap.current =
        !wasBlocked
        && down !== undefined
        && now() - down.t <= DOUBLE_TAP_MS
        && Math.hypot(point[0] - down.x, point[1] - down.y) <= DOUBLE_TAP_PX
          ? { t: now(), x: point[0], y: point[1] }
          : null;

      const active = gesture.current;
      if (active !== null) {
        if (active.kind === 'pan' ? event.pointerId === active.id : pointers.current.size < 2) {
          endGesture();
        }
      }
      if (pointers.current.size === 0) blocked.current = false;
      return wasBlocked;
    },
    [endGesture, localOf],
  );

  // ---------------------------------------------------------------- wheel --

  const onWheel = useCallback(
    (event: WheelEvent) => {
      // A wheel event during a stroke must be ignored, not applied: applying it
      // would change the projection under a half-drawn line and the stroke
      // would be thrown away. Ignoring it costs the player nothing.
      if (latest.current.isDrawing()) return;
      const { width: w, height: h } = sizeRef.current;
      if (!(w > 0) || !(h > 0)) return;
      event.preventDefault();
      readRect();
      const [px, py] = localOf(event);

      let delta = event.deltaY;
      if (event.deltaMode === 1) delta *= 16;
      else if (event.deltaMode === 2) delta *= h;
      // A trackpad pinch arrives as ctrl+wheel with much smaller deltas; the
      // browsers all agree on this and none of them say so.
      const gain = event.ctrlKey || event.metaKey ? PINCH_WHEEL_GAIN : WHEEL_GAIN;
      const factor = Math.min(
        MAX_WHEEL_FACTOR,
        Math.max(1 / MAX_WHEEL_FACTOR, Math.exp(-delta * gain)),
      );
      cancelAnimation();
      commit(zoomAbout(cameraRef.current, factor, px, py, w, h), 'defer');
    },
    [cancelAnimation, commit, localOf, readRect],
  );

  // ------------------------------------------------------------- keyboard --

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    /**
     * Only when nothing else is focused.
     *
     * The map has no focusable parts of its own, so `document.body` is where
     * a key lands when the player is just looking at the map. Anything else —
     * a dialog, a text field, a menu — owns its own arrow keys, and stealing
     * them would break the options sheet.
     */
    const forUs = (event: KeyboardEvent): boolean => {
      const target = event.target;
      return target === document.body || target === document.documentElement || target === null;
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (!forUs(event)) return;
      if (event.key === ' ' || event.code === 'Space') {
        spaceHeld.current = true;
        return;
      }
      if (latest.current.isDrawing()) return;
      const { width: w, height: h } = sizeRef.current;
      switch (event.key) {
        case '+':
        case '=':
          zoomIn();
          break;
        case '-':
        case '_':
          zoomOut();
          break;
        case '0':
          resetView();
          break;
        case 'ArrowLeft':
          commit(panBy(cameraRef.current, KEY_PAN_PX, 0, w, h), 'now');
          break;
        case 'ArrowRight':
          commit(panBy(cameraRef.current, -KEY_PAN_PX, 0, w, h), 'now');
          break;
        case 'ArrowUp':
          commit(panBy(cameraRef.current, 0, KEY_PAN_PX, w, h), 'now');
          break;
        case 'ArrowDown':
          commit(panBy(cameraRef.current, 0, -KEY_PAN_PX, w, h), 'now');
          break;
        default:
          return;
      }
      event.preventDefault();
    };

    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.key === ' ' || event.code === 'Space') spaceHeld.current = false;
    };
    const onBlur = (): void => {
      spaceHeld.current = false;
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [commit, resetView, zoomIn, zoomOut]);

  const rel = useMemo(() => relativeTransform(renderCamera, camera), [renderCamera, camera]);
  const getZoom = useCallback(() => cameraRef.current.zoom, []);

  return {
    camera,
    renderCamera,
    rel,
    getZoom,
    zoomIn,
    zoomOut,
    resetView,
    onWheel,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    panning,
  };
}
