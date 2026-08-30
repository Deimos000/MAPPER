/**
 * The contract between round generation, the session store, the input layer and
 * the UI.
 *
 * The governing idea: a `Round` is a COMPLETE, SELF-DESCRIBING description of
 * what to draw on screen, what the player must trace, and how to grade it. The
 * renderer walks `layers` and `markers` without knowing which mode it is in.
 *
 * That matters for more than tidiness. Every mode of this game is defined by
 * what it *withholds* — the border between two countries, the outline of the
 * country a capital sits in, the course of a river. If the UI branched on mode
 * and reached into the data itself to decide what to paint, a single wrong
 * branch would quietly render the answer and the round would be unplayable
 * without anyone noticing. Here the generator decides exactly what is visible,
 * once, and the truth lives in `target` which the renderer must not touch until
 * `phase === 'revealed'`.
 */

import type { BBox, DrawnStroke, Grade, Line, Position, Ring } from '@/geo/types';
import type { ProjectionKind } from '@/geo/projection';

export type GameMode = 'border' | 'country' | 'river';

/** Round difficulty. Drives curation (how obscure / how small) — never tolerance. */
export type Difficulty = 'easy' | 'medium' | 'hard';

export const GAME_MODES: readonly GameMode[] = ['border', 'country', 'river'] as const;
export const DIFFICULTIES: readonly Difficulty[] = ['easy', 'medium', 'hard'] as const;

/**
 * How prominently a layer is painted. The renderer maps these to the theme; the
 * generator uses them to say what the round is ABOUT versus what is mere
 * geographic context.
 */
export type LayerRole = 'primary' | 'secondary' | 'context';

/**
 * Something to paint. `land` is the coastline silhouette (no political data at
 * all — this is the file that must never contain borders). `country` is a
 * single country's filled polygon. `line` is an explicit polyline the generator
 * chose to reveal, e.g. the parts of a country's outline that are NOT the
 * hidden border.
 */
export type RoundLayer =
  | { kind: 'land'; role: LayerRole }
  | { kind: 'country'; countryId: string; role: LayerRole; label?: string }
  | { kind: 'line'; id: string; points: Line; role: LayerRole; label?: string };

export type MarkerKind = 'capital' | 'source' | 'mouth' | 'anchor';

/** A labelled point: a capital to identify, or an anchor saying "start here". */
export interface RoundMarker {
  id: string;
  kind: MarkerKind;
  position: Position;
  label?: string;
}

export interface RoundPrompt {
  /** Short mode headline, e.g. 'Draw the border'. */
  title: string;
  /** The concrete ask, e.g. 'between France and Germany'. */
  subject: string;
  /** One line of how-to, shown smaller. */
  instruction: string;
}

/** What the player must trace, plus everything needed to grade it. */
export interface RoundTarget {
  /** True for a country outline (a closed loop), false for a border or river. */
  closed: boolean;
  /** The real geometry. MUST NOT be rendered before the reveal. */
  truth: Line | Ring;
  /** Derived from the truth's size; see SPEC section 6. */
  toleranceKm: number;
  lengthKm: number;
}

/** Camera framing, decided by the generator so difficulty is not accidental. */
export interface RoundView {
  fitTo: BBox;
  padding: number;
  kind: ProjectionKind;
}

/** Post-answer payload: what this thing actually was. */
export interface RoundReveal {
  title: string;
  facts: string[];
}

export interface Round {
  id: string;
  mode: GameMode;
  difficulty: Difficulty;
  /** The seed this round was generated from; replaying it reproduces it exactly. */
  seed: string;
  prompt: RoundPrompt;
  layers: RoundLayer[];
  markers: RoundMarker[];
  target: RoundTarget;
  view: RoundView;
  reveal: RoundReveal;
}

/**
 * Round lifecycle.
 *   loading  -> generator is picking + assembling a round
 *   ready    -> shown, player has not put the pen down yet
 *   drawing  -> stroke in progress
 *   grading  -> stroke committed, being scored
 *   revealed -> truth painted alongside the attempt, score shown
 */
export type RoundPhase = 'loading' | 'ready' | 'drawing' | 'grading' | 'revealed';

export interface Attempt {
  stroke: DrawnStroke;
  grade: Grade;
  /** Wall-clock ms spent from first ready to commit. */
  elapsedMs: number;
}

export interface PlayedRound {
  round: Round;
  attempt: Attempt;
}

export interface SessionStats {
  played: number;
  meanScore: number;
  bestScore: number;
  /** Consecutive rounds at or above the streak threshold. */
  streak: number;
  bestStreak: number;
  totalScore: number;
}

/** Options a round generator honours. */
export interface RoundRequest {
  mode: GameMode | 'mixed';
  difficulty: Difficulty;
  /** Omit for a random round; supply for a reproducible one (daily challenge). */
  seed?: string;
  /** Round ids already played this session, to avoid immediate repeats. */
  exclude?: readonly string[];
}

/* ------------------------------------------------------------------ input --- */

/** A pointer sample in canvas pixel space. */
export interface PointerSample {
  x: number;
  y: number;
  /** ms since stroke start. */
  t: number;
}

/**
 * Pixel -> geographic conversion, supplied by whatever is rendering the map.
 * Returns null for points off the projected globe (the corners of a Mercator
 * canvas are not on Earth), which the recorder must drop rather than clamp.
 */
export type Unproject = (x: number, y: number) => Position | null;

export interface StrokeOptions {
  /** Player must produce a closed loop (MODE_COUNTRY). */
  closed: boolean;
  /** Drop samples closer than this many pixels to the previous one. */
  minPointDistancePx?: number;
  /** Chaikin/moving-average smoothing strength, 0..1. */
  smoothing?: number;
}
