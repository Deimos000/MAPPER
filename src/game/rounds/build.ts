/**
 * Turning a curated subject into a `Round`.
 *
 * The governing rule from `game/types.ts`: a Round is a COMPLETE,
 * self-describing description of what to paint, what to trace and how to grade
 * it, and the generator — not the renderer — decides what is withheld. Every
 * function here therefore emits explicit geometry for anything that needs to be
 * cut down (the border outlines), and nothing at all for the truth beyond
 * `target.truth`.
 *
 * ## Fill versus stroke — read this before writing the renderer
 *
 * `RoundLayer` has no paint field (that type is owned elsewhere), so the
 * convention is structural and `layerPaint()` below is its single source of
 * truth:
 *
 *   - `land`     -> FILL only. It is the silhouette, never an outline.
 *   - `line`     -> STROKE only. Explicit geometry the generator chose to show.
 *   - `country`  -> FILL only IF the round also carries a `line` layer whose id
 *                   is `outline:<that country id>:<n>`; otherwise fill + stroke.
 *
 * The border mode depends on this completely. Stroking a `country` layer there
 * would draw the hidden border, because the border is part of both countries'
 * rings — that is the entire reason the outlines are emitted as separate `line`
 * layers with the shared arcs removed.
 *
 * **And one more, which no type can express:** in MODE_BORDER the two country
 * fills must be painted the SAME colour. Two different fills meeting along the
 * hidden border render it as a colour seam, which gives the answer away just as
 * surely as stroking it would. `role` there says which country the prompt names
 * first; it must not drive fill colour.
 */

import type {
  Difficulty,
  GameMode,
  Round,
  RoundLayer,
  RoundMarker,
  RoundTarget,
} from '@/game/types';
import type { BBox, Line, Ring } from '@/geo/types';
import { bboxOf, borderEndpoints, pathLengthKm, sharedBorder } from '@/geo';
import { toleranceForTruth } from '@/scoring';
import type { GameData } from './data';
import type { BorderSubject, Catalogue, CountrySubject, RiverSubject, Subject } from './curate';
import { outlineExcluding } from './topo';
import { frameRound, projectionKindFor, VIEW_PADDING_PX } from './view';
import { boundsOf } from './measure';

/**
 * Framing, as multiples of the truth's own bounding box.
 *
 * A tight crop is a hint — the edge of the map tells the player where the answer
 * stops — so every mode is framed well outside its truth. Where there is other
 * geometry on screen the frame grows toward it, up to `cap`.
 *
 * MODE_BORDER gets the widest minimum: the border is a thin thing inside two big
 * countries, and cropping to it would draw the answer as a rectangle. The cap
 * then stops "grow toward the two countries" from framing a Finland/Russia round
 * to the whole of Eurasia.
 *
 * MODE_COUNTRY has no other geometry to grow into (the land silhouette is
 * global), so margin and cap are the same number, and it is the tightest of the
 * three: the capital marker sits inside the answer anyway, so the crop gives
 * away much less here than it would elsewhere.
 */
const BORDER_FRAME = { margin: 2.2, cap: 3.2 } as const;
const COUNTRY_FRAME = { margin: 1.7, cap: 1.7 } as const;
const RIVER_FRAME = { margin: 1.6, cap: 2.2 } as const;

/** Prefix marking a `line` layer as "this country's outline, minus the answer". */
export const OUTLINE_LAYER_PREFIX = 'outline:';

export type LayerPaint = 'fill' | 'stroke' | 'fill+stroke';

/**
 * How a layer must be painted. See the module header — this is the authority,
 * not the `role` field and not the mode.
 */
export function layerPaint(layer: RoundLayer, layers: readonly RoundLayer[]): LayerPaint {
  if (layer.kind === 'land') return 'fill';
  if (layer.kind === 'line') return 'stroke';
  const prefix = `${OUTLINE_LAYER_PREFIX}${layer.countryId}:`;
  const hasExplicitOutline = layers.some((l) => l.kind === 'line' && l.id.startsWith(prefix));
  return hasExplicitOutline ? 'fill' : 'fill+stroke';
}

function outlineLayers(
  catalogue: Catalogue,
  countryId: string,
  hidden: ReadonlySet<number>,
  role: 'primary' | 'secondary' | 'context',
  label: string,
): RoundLayer[] {
  return outlineExcluding(catalogue.index, countryId, hidden).map((points, i) => ({
    kind: 'line',
    id: `${OUTLINE_LAYER_PREFIX}${countryId}:${i}`,
    points,
    role,
    label,
  }));
}

function targetFor(truth: Line | Ring, closed: boolean): RoundTarget {
  return {
    closed,
    truth,
    toleranceKm: toleranceForTruth(truth),
    lengthKm: pathLengthKm(truth, closed),
  };
}

function metaBBox(catalogue: Catalogue, countryId: string): BBox | null {
  return catalogue.index.countries.get(countryId)?.meta?.bbox ?? null;
}

function roundedKm(km: number): string {
  return km >= 1000 ? `${Math.round(km / 10) * 10} km` : `${Math.round(km)} km`;
}

// ---------------------------------------------------------------------------
// MODE_BORDER
// ---------------------------------------------------------------------------

function buildBorder(
  subject: BorderSubject,
  seed: string,
  data: GameData,
  catalogue: Catalogue,
): Round | null {
  // The truth comes from the geo layer's `sharedBorder`, not from our own arc
  // stitching, so that what the player is graded against is the same geometry
  // the rest of the app would compute for this pair. Our arc set only decides
  // what to REMOVE from the outlines; if the two ever disagreed about which
  // component is longest we would draw the answer, so bail instead.
  const components = sharedBorder(data.countries50, subject.aId, subject.bId, 'countries');
  const truth = components[0];
  if (truth === undefined || truth.length < 2) return null;
  const truthKm = pathLengthKm(truth);
  if (Math.abs(truthKm - subject.lengthKm) > Math.max(1, subject.lengthKm * 0.01)) return null;

  const anchors = borderEndpoints(components);
  if (anchors === null) return null;

  const hidden = new Set(subject.hiddenArcs);
  const layers: RoundLayer[] = [
    // SPEC 4.3: the ocean and the coastline are what tell the player WHERE on
    // Earth they are. Without it a border round is two abstract shapes floating
    // in nothing. It goes first so it paints underneath the two country fills,
    // and it carries no political data — but it does carry every coastline, so
    // a pair whose border runs along one is now caught by the leak check.
    { kind: 'land', role: 'context' },
    { kind: 'country', countryId: subject.aId, role: 'primary', label: subject.aName },
    { kind: 'country', countryId: subject.bId, role: 'secondary', label: subject.bName },
    ...outlineLayers(catalogue, subject.aId, hidden, 'primary', subject.aName),
    ...outlineLayers(catalogue, subject.bId, hidden, 'secondary', subject.bName),
  ];

  const markers: RoundMarker[] = [
    { id: 'anchor-a', kind: 'anchor', position: anchors[0] },
    { id: 'anchor-b', kind: 'anchor', position: anchors[1] },
  ];

  const core = bboxOf(truth);
  const context: BBox[] = [];
  for (const id of [subject.aId, subject.bId]) {
    const box = metaBBox(catalogue, id);
    if (box !== null) context.push(box);
  }
  // A generous margin is a fairness requirement: a crop hugging the border would
  // trace its extent for the player before they draw anything.
  const fitTo = frameRound(core, context, BORDER_FRAME);

  const facts = [
    `${roundedKm(subject.lengthKm)} of shared boundary.`,
    `${subject.aName} and ${subject.bName}, ${subject.region}.`,
  ];
  if (subject.componentCount > 1) {
    facts.push(
      `The two countries meet in ${subject.componentCount} separate places; this is the longest.`,
    );
  }

  return {
    id: subject.id,
    mode: 'border',
    difficulty: subject.difficulty,
    seed,
    prompt: {
      title: 'Draw the border',
      subject: `between ${subject.aName} and ${subject.bName}`,
      instruction: 'Trace from one marker to the other. The border itself is not drawn.',
    },
    layers,
    markers,
    target: targetFor(truth, false),
    view: { fitTo, padding: VIEW_PADDING_PX, kind: projectionKindFor(fitTo) },
    reveal: { title: `${subject.aName} – ${subject.bName}`, facts },
  };
}

// ---------------------------------------------------------------------------
// MODE_COUNTRY
// ---------------------------------------------------------------------------

function buildCountry(subject: CountrySubject, seed: string): Round | null {
  const ring = subject.shape.ring;
  if (ring.length < 3) return null;

  const layers: RoundLayer[] = [{ kind: 'land', role: 'primary' }];
  const markers: RoundMarker[] = [
    {
      id: `capital-${subject.iso3}`,
      kind: 'capital',
      position: subject.capitalPosition,
      label: subject.capitalName,
    },
  ];

  // Framed off the answer's own bbox, so the margin has to be wide enough that
  // the crop is not itself the answer; there is no other geometry to grow into,
  // because the land silhouette is global.
  const fitTo = frameRound(boundsOf(ring), [], COUNTRY_FRAME);

  const facts = [
    `${subject.name}, ${subject.region}.`,
    `${Math.round(subject.areaKm2).toLocaleString('en-US')} km² in total.`,
  ];
  if (subject.shape.polygonCount > 1) {
    const dropped = subject.shape.polygonCount - 1;
    const share = Math.round(subject.shape.largestFraction * 100);
    facts.push(
      `You were asked for the mainland only: ${dropped} smaller island${dropped === 1 ? '' : 's'} ` +
        `were left out, and the outline you drew is ${share}% of the country's area.`,
    );
  }
  if (subject.capitalPopulation > 0) {
    facts.push(
      `${subject.capitalName} has about ${Math.round(subject.capitalPopulation).toLocaleString('en-US')} people.`,
    );
  }

  return {
    id: subject.id,
    mode: 'country',
    difficulty: subject.difficulty,
    seed,
    prompt: {
      title: 'Draw the country',
      subject: `whose capital is ${subject.capitalName}`,
      instruction: 'Draw one closed loop around it. Only land and water are shown.',
    },
    layers,
    markers,
    target: targetFor(ring, true),
    view: { fitTo, padding: VIEW_PADDING_PX, kind: projectionKindFor(fitTo) },
    reveal: { title: subject.name, facts },
  };
}

// ---------------------------------------------------------------------------
// MODE_RIVER
// ---------------------------------------------------------------------------

function buildRiver(
  subject: RiverSubject,
  seed: string,
  catalogue: Catalogue,
): Round | null {
  const truth = catalogue.riverLines.get(subject.riverId);
  if (truth === undefined || truth.length < 2) return null;
  const source = truth[0];
  const mouth = truth[truth.length - 1];
  if (source === undefined || mouth === undefined) return null;

  const layers: RoundLayer[] = [{ kind: 'land', role: 'context' }];
  for (const countryId of subject.countryIds) {
    const entry = catalogue.index.countries.get(countryId);
    layers.push({
      kind: 'country',
      countryId,
      role: 'context',
      label: entry?.meta?.name ?? entry?.name ?? countryId,
    });
  }

  const markers: RoundMarker[] = [
    { id: `${subject.riverId}-source`, kind: 'source', position: source, label: 'Source' },
    { id: `${subject.riverId}-mouth`, kind: 'mouth', position: mouth, label: 'Mouth' },
  ];

  const context: BBox[] = [];
  for (const countryId of subject.countryIds) {
    const box = metaBBox(catalogue, countryId);
    if (box !== null) context.push(box);
  }
  const fitTo = frameRound(bboxOf(truth), context, RIVER_FRAME);

  const names = subject.countryIsos
    .map((iso) => {
      const id = catalogue.isoToCountryId.get(iso);
      return id === undefined ? iso : catalogue.index.countries.get(id)?.meta?.name ?? iso;
    })
    .sort((a, b) => a.localeCompare(b));

  const facts = [
    `${roundedKm(subject.lengthKm)} from source to mouth.`,
    names.length === 1
      ? `It runs through ${names[0]}.`
      : `It runs through ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}.`,
  ];

  return {
    id: subject.id,
    mode: 'river',
    difficulty: subject.difficulty,
    seed,
    prompt: {
      title: 'Draw the river',
      subject: `the ${subject.name}`,
      instruction: 'Trace it from the source marker to the mouth marker.',
    },
    layers,
    markers,
    target: targetFor(truth, false),
    view: { fitTo, padding: VIEW_PADDING_PX, kind: projectionKindFor(fitTo) },
    reveal: { title: subject.name, facts },
  };
}

// ---------------------------------------------------------------------------

/** Assemble a Round for a curated subject, or `null` if the data will not allow it. */
export function buildRound(
  subject: Subject,
  seed: string,
  data: GameData,
  catalogue: Catalogue,
): Round | null {
  switch (subject.mode) {
    case 'border':
      return buildBorder(subject, seed, data, catalogue);
    case 'country':
      return buildCountry(subject, seed);
    case 'river':
      return buildRiver(subject, seed, catalogue);
  }
}

/** Subjects of one mode and difficulty, in catalogue (prominence) order. */
export function subjectsFor(
  catalogue: Catalogue,
  mode: GameMode,
  difficulty: Difficulty,
): Subject[] {
  const pool: Subject[] =
    mode === 'border' ? catalogue.border : mode === 'country' ? catalogue.country : catalogue.river;
  return pool.filter((s) => s.difficulty === difficulty);
}
