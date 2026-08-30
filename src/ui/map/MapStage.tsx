/**
 * The map: the thing the player looks at and draws on.
 *
 * ## Two surfaces, and why
 *
 * An `<svg>` carries the map — land, country fills, revealed outlines, the
 * graticule, the markers. It re-renders only when the round, the dataset or the
 * viewport changes, and its expensive part (path strings for a 50 m coastline)
 * is memoised on exactly those three things.
 *
 * A `<canvas>` sits on top and carries the ink. It is painted imperatively from
 * the recorder's mutable pixel path, subscribed to in an effect. **No React
 * state changes while a stroke is in progress**, so no part of the map tree
 * reconciles between pointer samples. A stroke that made the map re-render
 * would visibly lag the finger, and lag is the difference between a drawing app
 * that feels precise and one that feels broken.
 *
 * ## The rule the whole file is organised around
 *
 * `round.target.truth` is in memory from the moment the round is dealt, because
 * the game is offline and the grader needs it. Keeping it out of the DOM is
 * this component's job. It is read in exactly one place — `revealed`, below —
 * and there is no code path that puts it on screen at any other phase, hidden
 * or otherwise. `MapStage.test.tsx` asserts this against real generated rounds.
 *
 * ## Fill versus stroke
 *
 * Never inferred from `layer.kind`. `layerPaint(layer, round.layers)` is the
 * single authority (SPEC D1) and `resolveLayers` calls it; and every `country`
 * layer is filled with the SAME colour whatever its role, because two different
 * fills meeting along a hidden border draw that border as a colour seam
 * (SPEC D2). The two countries are told apart by their LABELS instead, which is
 * the mitigation D2 names and therefore not optional decoration.
 *
 * ## Zoom, and the one thing it must not break
 *
 * The camera (`camera.ts`, `useMapCamera.ts`) is folded into the d3 projection
 * rather than laid over the map as a visual transform, so `project` and
 * `invert` are two directions of ONE chain and cannot drift apart. Where a
 * pending gesture has moved the camera ahead of the last reprojection, the
 * difference is a single similarity transform that is applied to the built
 * pixels *and composed into `unproject`* — see `viewUnproject` below. If that
 * composition were ever dropped, every stroke drawn at any zoom other than 1
 * would be recorded somewhere else on Earth and graded without complaint.
 *
 * Three things deliberately do NOT scale with the camera: stroke widths
 * (`vector-effect: non-scaling-stroke`), marker glyphs and every label — all of
 * which live outside the transformed group. A 4x-zoomed map is a closer map,
 * not a bigger picture of a map.
 */

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';

import type { Attempt, Round, RoundPhase, Unproject } from '@/game/types';
import type { GameData } from '@/game/rounds';
import type { DrawnStroke, Position } from '@/geo/types';
import type { MapProjection } from '@/geo/projection';
import { useStrokeCapture } from '@/game/input';
import type { CapturedStroke } from '@/game/input';
import { useGameStore } from '@/game/store';

import { MapLayers } from './MapLayers';
import { MapLabels } from './MapLabels';
import type { PlacedLabel } from './MapLabels';
import { MapMarkers } from './Markers';
import type { PlacedMarker } from './Markers';
import { MapSkeleton } from './MapSkeleton';
import { ZoomControls } from './ZoomControls';
import { applyRel, projectionForCamera, relTransformAttr, unapplyRel, visibleBBox } from './camera';
import type { RelTransform } from './camera';
import { useMapCamera } from './useMapCamera';
import { everyNth, measureAttemptError } from './error';
import {
  beginFrame,
  fitCanvasToDisplay,
  paintAppend,
  paintErrorWhiskers,
  paintGradedStroke,
  paintStroke,
} from './ink';
import type { Pt } from './ink';
import { graticulePath, kmPerPixel, resolveLayers, truthPath } from './paths';
import { useDevicePixelRatio, useMapMotion, useMapSurfacePalette } from './theme';
import { useElementSize } from './useElementSize';

/** Ink weight in CSS pixels, and the halo that keeps it legible over land. */
const INK_WIDTH_PX = 3;
const INK_GLOW_EXTRA_PX = 4;
const TRUTH_WIDTH_PX = 2.75;
const TRUTH_GLOW_EXTRA_PX = 4;
/** Error hairlines drawn between the attempt and the truth. More is a smear. */
const MAX_WHISKERS = 56;

/**
 * How far outside the viewport the projection stream is clipped.
 *
 * Clipping at the edge exactly would let a thick stroke's own width show the
 * cut; a margin puts the seam off screen. This is what stops a global land
 * silhouette from becoming a megabyte of path data for a round about Slovakia.
 */
const CLIP_MARGIN_PX = 32;

export interface MapStageProps {
  round: Round | null;
  phase: RoundPhase;
  attempt: Attempt | null;
  onCommitStroke: (stroke: DrawnStroke) => void;
  onBeginStroke?: () => void;
  /**
   * The OS took the gesture back — an edge swipe, an incoming call, a palm
   * rejection. The partial stroke is discarded rather than graded, and the shell
   * needs to hear about it or the session store is left in `drawing` with no
   * stroke in progress.
   *
   * Additive to the agreed props and optional; wire it to `cancelStroke()`.
   */
  onCancelStroke?: () => void;
  className?: string;
  /**
   * The geodata to resolve `land` and `country` layers against.
   *
   * Additive to the agreed props and optional: it defaults to the session
   * store's dataset, which is where the app's copy lives. Passing it explicitly
   * is for tests and for any second map rendered outside the session.
   */
  data?: GameData | null;
  /** Fired whenever the camera's zoom changes. 1 is the round's own framing. */
  onZoomChange?: (zoom: number) => void;
  /**
   * The built-in +/-/reset cluster on the map surface. Pass `false` if the
   * shell draws its own controls against the imperative handle, so the player
   * is not given two.
   */
  zoomControls?: boolean;
}

export interface MapStageHandle {
  undo(): void;
  clear(): void;
  hasInk(): boolean;
  zoomIn(): void;
  zoomOut(): void;
  /** Back to the round's own framing. */
  resetView(): void;
  getZoom(): number;
}

/**
 * Project a geographic path, reporting which input indices survived.
 *
 * The indices matter at the reveal: the per-point error array is
 * index-parallel to the ATTEMPT, so dropping an unprojectable point from the
 * pixels without dropping it from the errors would shift every colour band
 * downstream of it.
 */
function projectPoints(
  projection: MapProjection,
  rel: RelTransform,
  points: readonly Position[],
): { pixels: Pt[]; indices: number[] } {
  const pixels: Pt[] = [];
  const indices: number[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p === undefined) continue;
    const xy = projection.project(p);
    if (xy === null) continue;
    const [x, y] = applyRel(rel, xy[0], xy[1]);
    pixels.push({ x, y });
    indices.push(i);
  }
  return { pixels, indices };
}

/** What a screen reader is told the map shows. Never mentions the answer. */
function describeRound(round: Round): string {
  const parts = [`${round.prompt.title} ${round.prompt.subject}.`, round.prompt.instruction];
  const labelled = round.markers.filter((m) => m.label !== undefined && m.label.length > 0);
  if (labelled.length > 0) {
    parts.push(
      `Marked on the map: ${labelled.map((m) => `${m.label} (${m.kind})`).join(', ')}.`,
    );
  }
  parts.push('Draw on the map surface, or use the drawing controls.');
  return parts.join(' ');
}

export const MapStage = forwardRef<MapStageHandle, MapStageProps>(function MapStage(
  {
    round,
    phase,
    attempt,
    onCommitStroke,
    onBeginStroke,
    onCancelStroke,
    className,
    data: dataProp,
    onZoomChange,
    zoomControls = true,
  },
  ref,
) {
  const storeData = useGameStore((state) => state.data);
  const data = dataProp === undefined ? storeData : dataProp;

  const [containerRef, size] = useElementSize<HTMLDivElement>();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const palette = useMapSurfacePalette();
  const motion = useMapMotion();
  const reducedMotion = motion.reduced;
  const dpr = useDevicePixelRatio();

  const { width, height } = size;
  const drawable = phase === 'ready' || phase === 'drawing';

  // ---------------------------------------------------------------- camera --
  /**
   * Read at gesture time rather than from React state: `isDrawing` state lags
   * the recorder by a render, and "is a stroke in progress" is the question
   * that decides whether a wheel event is allowed to destroy it.
   */
  const drawingRef = useRef(false);
  const isDrawing = useCallback(() => drawingRef.current, []);

  const takeOverRef = useRef<() => void>(() => {});
  const onTakeOver = useCallback(() => {
    takeOverRef.current();
  }, []);

  const cameraApi = useMapCamera({
    width,
    height,
    resetKey: round?.id ?? null,
    isDrawing,
    panOnDrag: !drawable,
    onTakeOver,
    onZoomChange,
    surfaceRef: canvasRef,
    reducedMotion,
    animMs: motion.zoomMs,
  });
  const { camera, renderCamera, rel } = cameraApi;

  const projection = useMemo<MapProjection | null>(() => {
    if (round === null || width <= 0 || height <= 0) return null;
    return projectionForCamera(
      {
        width,
        height,
        // The generator decided the framing; re-deriving it here (with a
        // min/max over the truth, say) would both leak the answer's extent and
        // disagree with what `validateRound` checked the markers against. The
        // camera is applied ON TOP of that framing, never instead of it.
        fitTo: round.view.fitTo,
        padding: round.view.padding,
        kind: round.view.kind,
      },
      renderCamera,
      CLIP_MARGIN_PX,
    );
  }, [round, width, height, renderCamera]);

  /**
   * Kilometres per pixel AT THE CURRENT ZOOM.
   *
   * This is what makes `simplify()` track the camera: zoomed out, a vertex has
   * to move further to be worth keeping, so a world's worth of coastline stays
   * affordable; zoomed in, the tolerance shrinks and a coast stops looking
   * faceted. Getting this wrong is invisible in a screenshot and obvious the
   * moment anybody plays.
   */
  const kmPerPx = useMemo(
    () => (round === null ? 0 : kmPerPixel(round.view.fitTo, width, height) / renderCamera.zoom),
    [round, width, height, renderCamera.zoom],
  );

  /**
   * What is actually on screen, which is what culling is measured against.
   * At zoom 1 this contains the round's framing; zoomed out it is the larger
   * region the player asked to see, and the geometry in it must render or the
   * feature does nothing.
   */
  const viewBox = useMemo(
    () =>
      round === null || projection === null
        ? null
        : visibleBBox(projection, width, height, CLIP_MARGIN_PX),
    [round, projection, width, height],
  );

  // ---------------------------------------------------------------- layers --
  /** Marker positions in the pixel space the paths were built in. */
  const baseMarkers = useMemo(() => {
    if (round === null || projection === null) return [];
    const out: Array<{ id: string; kind: PlacedMarker['kind']; xy: [number, number]; label: string | undefined }> = [];
    for (const marker of round.markers) {
      const xy = projection.project(marker.position);
      if (xy === null) continue;
      out.push({ id: marker.id, kind: marker.kind, xy, label: marker.label });
    }
    return out;
  }, [round, projection]);

  const layers = useMemo(
    () =>
      round === null || projection === null || viewBox === null
        ? []
        : resolveLayers(round, data, projection, kmPerPx, {
            view: viewBox,
            width,
            height,
            // A country's name must not land on the crosshair telling the
            // player where to start drawing.
            avoid: baseMarkers.map((m) => m.xy),
          }),
    [round, data, projection, kmPerPx, viewBox, width, height, baseMarkers],
  );

  const graticule = useMemo(
    () => (projection === null || viewBox === null ? null : graticulePath(projection, viewBox)),
    [projection, viewBox],
  );

  const markers = useMemo<PlacedMarker[]>(
    () =>
      baseMarkers.map((m) => {
        const [x, y] = applyRel(rel, m.xy[0], m.xy[1]);
        return { id: m.id, kind: m.kind, x, y, label: m.label };
      }),
    [baseMarkers, rel],
  );

  /**
   * Labels live in screen space, outside the transformed group, so they keep
   * one size at every zoom. A label whose country has been panned off the
   * viewport is dropped rather than left hovering over open sea.
   */
  const labels = useMemo<PlacedLabel[]>(() => {
    const out: PlacedLabel[] = [];
    for (const layer of layers) {
      const at = layer.labelAt;
      const text = layer.label;
      if (at === null || text === undefined || text.length === 0) continue;
      const [x, y] = applyRel(rel, at.x, at.y);
      if (x < 0 || x > width || y < 0 || y > height) continue;
      out.push({ key: layer.key, x, y, text, role: layer.role });
    }
    return out;
  }, [layers, rel, width, height]);

  // ----------------------------------------------------------------- input --
  /**
   * THE INVERSE OF THE WHOLE CHAIN.
   *
   * `projection` already carries the camera the paths were built at; `rel`
   * carries the part of a gesture that has not been reprojected yet. Dropping
   * either term produces a game that keeps working and quietly scores the
   * wrong line — see `MapZoom.test.tsx`, which draws one geographic line at
   * several zooms and pans and demands one score.
   */
  const relRef = useRef<RelTransform>(rel);
  useEffect(() => {
    relRef.current = rel;
  });
  const unproject = useCallback<Unproject>(
    (x, y) => {
      if (projection === null) return null;
      const [bx, by] = unapplyRel(relRef.current, x, y);
      return projection.invert([bx, by]);
    },
    [projection],
  );

  const handleCommit = useCallback(
    (stroke: CapturedStroke) => {
      onCommitStroke(stroke);
    },
    [onCommitStroke],
  );

  const capture = useStrokeCapture({
    closed: round?.target.closed ?? false,
    unproject,
    onCommit: handleCommit,
    onBegin: onBeginStroke,
    // Everything except 'ready' and 'drawing' swallows input: a stroke started
    // during grading would be graded against a round that has already moved on.
    disabled: projection === null || (phase !== 'ready' && phase !== 'drawing'),
  });

  const onPointerCancel = capture.onPointerCancel;
  const releaseGesture = cameraApi.onPointerUp;
  const handlePointerCancel = useCallback(
    (event: ReactPointerEvent<Element>) => {
      // A cancelled pointer ends a pan or a pinch exactly as a lift does; the
      // camera keeps whatever it had reached.
      if (releaseGesture(event)) return;
      const wasDrawing = capture.recorder.isDrawing;
      onPointerCancel(event);
      if (wasDrawing) onCancelStroke?.();
    },
    [capture, onPointerCancel, onCancelStroke, releaseGesture],
  );

  const recorder = capture.recorder;
  const clearInk = capture.clear;
  const roundId = round?.id ?? null;

  // The camera asks these two questions on every gesture; both have to answer
  // for the CURRENT render without the hook depending on this component.
  drawingRef.current = recorder.isDrawing;
  takeOverRef.current = () => {
    // Unconditional clear: this fires both when a two-finger gesture steals a
    // live stroke AND on the second tap of a double-tap, where the first tap
    // has already committed a dot the player did not mean to leave.
    const wasDrawing = recorder.isDrawing;
    clearInk();
    if (wasDrawing) onCancelStroke?.();
  };

  /**
   * The wheel listener has to be native and non-passive.
   *
   * React attaches `wheel` at the root as a PASSIVE listener, so
   * `preventDefault` from `onWheel` is ignored and the page scrolls (or, on a
   * trackpad, the browser's own pinch-zoom fires) underneath the map.
   */
  const onWheel = cameraApi.onWheel;
  useEffect(() => {
    const node = canvasRef.current;
    if (node === null) return undefined;
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      node.removeEventListener('wheel', onWheel);
    };
  }, [onWheel, projection]);

  // Camera first, recorder second: a gesture that has claimed the surface must
  // not also reach the ink.
  const cameraPointerDown = cameraApi.onPointerDown;
  const cameraPointerMove = cameraApi.onPointerMove;
  const cameraPointerUp = cameraApi.onPointerUp;
  const capturePointerDown = capture.onPointerDown;
  const capturePointerMove = capture.onPointerMove;
  const capturePointerUp = capture.onPointerUp;

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<Element>) => {
      if (cameraPointerDown(event)) return;
      capturePointerDown(event);
    },
    [cameraPointerDown, capturePointerDown],
  );
  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<Element>) => {
      if (cameraPointerMove(event)) return;
      capturePointerMove(event);
    },
    [cameraPointerMove, capturePointerMove],
  );
  const handlePointerUp = useCallback(
    (event: ReactPointerEvent<Element>) => {
      if (cameraPointerUp(event)) return;
      capturePointerUp(event);
    },
    [cameraPointerUp, capturePointerUp],
  );

  // A new round must not inherit the last one's ink. The recorder survives a
  // round change whenever `target.closed` happens to match, so this cannot be
  // left to `useStrokeCapture`'s own remount.
  useEffect(() => {
    clearInk();
  }, [clearInk, roundId]);

  /**
   * A camera change mid-stroke abandons the stroke.
   *
   * The recorder converts each sample to lon/lat at capture time, against
   * whatever projection is current. If the viewport resizes while the finger is
   * down — an on-screen keyboard, a rotation, a panel opening — the samples
   * before and after the resize come from two different cameras, and the
   * committed line would be a chimera that matches neither what the player saw
   * nor what they drew. `clear()` rather than `recorder.cancel()`: it also
   * releases the hook's active pointer, so the pointerup that follows commits
   * nothing at all instead of committing an empty stroke.
   */
  const previousProjection = useRef<MapProjection | null>(projection);
  useEffect(() => {
    if (previousProjection.current !== projection && recorder.isDrawing) {
      clearInk();
      onCancelStroke?.();
    }
    previousProjection.current = projection;
  }, [projection, recorder, clearInk, onCancelStroke]);

  // A retry (revealed -> ready) is the other way the same round comes back.
  const previousPhase = useRef<RoundPhase>(phase);
  useEffect(() => {
    const prior = previousPhase.current;
    previousPhase.current = phase;
    if (prior === 'revealed' && phase === 'ready') clearInk();
  }, [phase, clearInk]);

  useImperativeHandle(
    ref,
    () => ({
      undo: () => {
        capture.undo();
      },
      clear: () => {
        capture.clear();
      },
      hasInk: () => recorder.pointCount > 0,
      zoomIn: cameraApi.zoomIn,
      zoomOut: cameraApi.zoomOut,
      resetView: cameraApi.resetView,
      getZoom: cameraApi.getZoom,
    }),
    [capture, recorder, cameraApi],
  );

  // ---------------------------------------------------------------- reveal --
  /**
   * THE ONE PLACE `target.truth` IS READ FOR RENDERING. Guarded on the phase,
   * so at any other phase the truth has no representation anywhere in this
   * component — not a path string, not a hidden node, nothing.
   */
  const truth = useMemo(
    () =>
      phase === 'revealed' && round !== null && projection !== null
        ? truthPath(round, projection, kmPerPx)
        : null,
    [phase, round, projection, kmPerPx],
  );

  const revealError = useMemo(
    () =>
      phase === 'revealed' && round !== null && attempt !== null && attempt.stroke.points.length > 0
        ? measureAttemptError(
            attempt.stroke.points,
            round.target.truth,
            round.target.closed,
            round.target.toleranceKm,
          )
        : null,
    [phase, round, attempt],
  );

  const [dashOn, setDashOn] = useState(false);
  useEffect(() => {
    if (truth === null) {
      setDashOn(false);
      return undefined;
    }
    if (reducedMotion || typeof requestAnimationFrame !== 'function') {
      setDashOn(true);
      return undefined;
    }
    setDashOn(false);
    // One frame with the line fully hidden, so the transition has something to
    // transition from. Without it the browser collapses both values into the
    // same style recalculation and the stroke simply appears.
    const frame = requestAnimationFrame(() => {
      setDashOn(true);
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [truth, reducedMotion]);

  const dashStyle = useMemo<CSSProperties | undefined>(() => {
    if (truth === null || !(truth.lengthPx > 0)) return undefined;
    return {
      strokeDasharray: truth.lengthPx,
      strokeDashoffset: dashOn ? 0 : truth.lengthPx,
      transition: reducedMotion
        ? 'none'
        : `stroke-dashoffset ${motion.revealMs}ms ${motion.revealEasing}`,
    };
  }, [truth, dashOn, reducedMotion, motion]);

  // ------------------------------------------------------------------- ink --
  const inkStyle = useMemo(
    () => ({
      ink: palette.ink,
      glow: palette.inkGlow,
      widthPx: INK_WIDTH_PX,
      glowWidthPx: INK_WIDTH_PX + INK_GLOW_EXTRA_PX,
    }),
    [palette],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null || width <= 0 || height <= 0) return undefined;
    const ctx = canvas.getContext('2d');
    // jsdom has no 2D context. The ink is verified through the recorder, not
    // through pixels, so there is nothing to fall back to here.
    if (ctx === null) return undefined;

    fitCanvasToDisplay(canvas, width, height, dpr);

    /** How many samples of the current path are already on the canvas. */
    let painted = 0;

    const drawFull = (): void => {
      beginFrame(ctx, width, height, dpr);
      painted = 0;

      if (recorder.isDrawing) {
        const live = recorder.pixelPath;
        paintStroke(ctx, live, false, inkStyle);
        painted = live.length;
        return;
      }

      // Not drawing: re-project from geography rather than reusing the captured
      // pixels, so the committed stroke stays where it belongs across a resize.
      const committed: DrawnStroke | null = attempt?.stroke ?? recorder.lastStroke;
      const projected =
        committed !== null && projection !== null
          ? projectPoints(projection, rel, committed.points)
          : {
              pixels: recorder.pixelPath.map((p): Pt => ({ x: p.x, y: p.y })),
              indices: recorder.pixelPath.map((_, i) => i),
            };
      const points = projected.pixels;
      const closed = committed?.closed ?? false;
      if (points.length === 0) return;

      if (revealError !== null && projection !== null) {
        // Same index set for the line, its errors and its whiskers, so a point
        // that failed to project cannot shift the colours along the stroke.
        const errors = projected.indices.map((i) => revealError.normalised[i] ?? 0);
        const nearest = projected.indices.map((i) => revealError.nearest[i]);
        const whiskerFrom: Pt[] = [];
        const whiskerTo: Pt[] = [];
        for (let i = 0; i < points.length; i++) {
          const target = nearest[i];
          const origin = points[i];
          if (target === undefined || origin === undefined) continue;
          const xy = projection.project(target);
          if (xy === null) continue;
          const [wx, wy] = applyRel(rel, xy[0], xy[1]);
          whiskerFrom.push(origin);
          whiskerTo.push({ x: wx, y: wy });
        }
        paintErrorWhiskers(
          ctx,
          everyNth(whiskerFrom, MAX_WHISKERS),
          everyNth(whiskerTo, MAX_WHISKERS),
          palette.whisker,
          1,
        );
        paintGradedStroke(ctx, points, errors, closed, inkStyle, palette.errorRamp);
      } else {
        paintStroke(ctx, points, closed, inkStyle);
      }
      painted = points.length;
    };

    const onRevision = (): void => {
      const live = recorder.pixelPath;
      if (recorder.isDrawing && painted > 0 && live.length > painted) {
        // The append-only fast path: one segment's worth of work per sample,
        // instead of redrawing a stroke that may already be thousands long.
        paintAppend(ctx, live, painted - 1, inkStyle);
        painted = live.length;
        return;
      }
      drawFull();
    };

    drawFull();
    return recorder.subscribe(onRevision);
    // `rel` is in here because committed ink is re-projected from geography: a
    // pending pan/zoom has to carry it too, or the map slides out from under
    // the player's own line until the gesture settles.
  }, [recorder, width, height, dpr, inkStyle, palette, projection, attempt, revealError, rel]);

  // ---------------------------------------------------------------- render --
  const containerStyle: CSSProperties = {
    position: 'relative',
    width: '100%',
    height: '100%',
    overflow: 'hidden',
    background: palette.water,
  };

  const canvasStyle: CSSProperties = {
    position: 'absolute',
    inset: 0,
    width: '100%',
    height: '100%',
    // Without `touchAction: none` the browser claims a touch drag as a scroll
    // before JavaScript ever sees it, and `preventDefault` cannot take it back.
    // Drawing is simply broken on touch without this line.
    touchAction: 'none',
    userSelect: 'none',
    cursor: cameraApi.panning ? 'grabbing' : drawable ? 'crosshair' : 'grab',
  };

  const groupTransform = relTransformAttr(rel);

  return (
    <div ref={containerRef} className={className} style={containerStyle} data-testid="map-stage">
      {round === null || projection === null ? (
        <MapSkeleton
          width={width}
          height={height}
          palette={palette}
          animated={!reducedMotion}
        />
      ) : (
        <>
          <svg
            width={width}
            height={height}
            viewBox={`0 0 ${width} ${height}`}
            style={{ position: 'absolute', inset: 0, display: 'block' }}
            role="img"
            aria-label={describeRound(round)}
            data-testid="map-svg"
            data-phase={phase}
          >
            <title>{`${round.prompt.title} ${round.prompt.subject}`}</title>
            <desc>{describeRound(round)}</desc>
            {/* Everything that is geography lives in here, and only this group
                is moved by a gesture the reprojection has not caught up with
                yet. Strokes inside carry `vector-effect: non-scaling-stroke`
                so a 4x zoom does not draw 4x-thick coastlines. */}
            <g data-testid="map-camera" transform={groupTransform}>
              <MapLayers layers={layers} palette={palette} graticule={graticule} />
              {truth !== null && truth.d.length > 0 && (
                <g data-testid="truth-layer" aria-hidden="true">
                  <path
                    d={truth.d}
                    fill="none"
                    stroke={palette.truthHalo}
                    strokeWidth={TRUTH_WIDTH_PX + TRUTH_GLOW_EXTRA_PX}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    vectorEffect="non-scaling-stroke"
                    style={dashStyle}
                  />
                  <path
                    data-truth="true"
                    d={truth.d}
                    fill="none"
                    stroke={palette.truth}
                    strokeWidth={TRUTH_WIDTH_PX}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    vectorEffect="non-scaling-stroke"
                    style={dashStyle}
                  />
                </g>
              )}
            </g>
            {/* Captions, not geography: one size at every zoom. */}
            <MapLabels labels={labels} palette={palette} width={width} height={height} />
            <MapMarkers markers={markers} palette={palette} width={width} height={height} />
          </svg>
          <canvas
            ref={canvasRef}
            style={canvasStyle}
            data-testid="ink-canvas"
            aria-hidden="true"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
          />
          {zoomControls && (
            <ZoomControls
              zoom={camera.zoom}
              onZoomIn={cameraApi.zoomIn}
              onZoomOut={cameraApi.zoomOut}
              onReset={cameraApi.resetView}
              disabled={phase === 'drawing'}
              palette={palette}
            />
          )}
        </>
      )}
    </div>
  );
});
