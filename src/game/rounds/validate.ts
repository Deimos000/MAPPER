/**
 * Every Round is checked before it leaves the generator.
 *
 * WHY a validator rather than careful builders: the failure mode this game has
 * to avoid is not a crash, it is a round that renders the answer, or frames a
 * marker off screen, or hands the grader a NaN — all of which look fine until a
 * player notices. Those are cheap to *detect* and expensive to reason about
 * case by case, so the builders stay simple and this runs on every candidate.
 * `generateRound` moves to the next subject when anything here complains.
 *
 * The anti-leak check is the important one. It samples the truth and asks how
 * much of it coincides with geometry the renderer is going to paint. What counts
 * as painted follows `layerPaint()` — a `country` layer that the border mode
 * emits as a fill-only hint contributes nothing to a stroke, so it is exempt,
 * whereas the same layer in the river mode is stroked and is checked.
 *
 * A `land` layer is fill-only and yet it IS checked, because a fill has an edge:
 * the boundary of the land silhouette is the world's coastline, drawn as
 * unmistakably as any stroke. That is fine — required, even (SPEC 4.3) — right
 * up until the answer runs along a coast. So the land silhouette is folded into
 * the same leak measurement as the stroked layers, for every mode that shows it,
 * and the fraction is measured over their UNION: what matters is how much of the
 * truth the player can read off the screen, not which layer happens to give it
 * away.
 */

import type { GameMode, Round } from '@/game/types';
import type { Line, Position } from '@/geo/types';
import { pathLengthKm } from '@/geo';
import type { GameData } from './data';
import { catalogueFor } from './curate';
import { countryOutline } from './topo';
import { ProximityGrid, PROXIMITY_SPACING_KM } from './proximity';
import { layerPaint } from './build';
import { bboxContains } from './view';
import { isSaneGeometry, sampleAlong } from './measure';

/** Number of truth samples the leak check uses. Even spacing, not vertices. */
const LEAK_SAMPLES = 64;

/**
 * How close a truth sample must be to painted geometry to count as leaked.
 *
 * Fixed and small on purpose. The leak this catches is *coincidence* — the same
 * line drawn twice — and coincident geometry is metres apart, not kilometres.
 * Scaling it with the round's size backfires: a 25 km radius around Panama's
 * coastline swallows Panama's inland border too, because the country is only
 * 60 km wide. Merely-nearby geometry is curation's problem, not this check's.
 *
 * The value stays comfortably above the proximity grid's own error (half of
 * `PROXIMITY_SPACING_KM`), so geometry that genuinely coincides with the truth
 * can never slip past.
 */
export const LEAK_TOLERANCE_KM = Math.max(6, PROXIMITY_SPACING_KM * 1.5);

/**
 * Samples at each end of an OPEN truth that the leak check ignores.
 *
 * The border mode cuts the hidden arc out of both countries' outlines, so the
 * outlines necessarily resume exactly where the border ends. The first and last
 * few samples therefore sit on painted geometry by construction, and counting
 * them would mean every short border reported a leak it does not have.
 */
const LEAK_END_TRIM = 3;

/**
 * The most of the truth that may already be on screen, per mode.
 *
 * - **border**: essentially none. The outlines have the shared arcs cut out of
 *   them, so anything above a couple of junction vertices means the subtraction
 *   went wrong and we are drawing the answer. Since SPEC 4.3 this budget also
 *   has to cover the land silhouette, which is why a border running along a
 *   coast now fails here.
 * - **country**: high, and that is the mode working as SPEC section 1 designs
 *   it — the land silhouette shows every metre of coastline by definition. What
 *   this catches is an island state whose whole outline is traceable; curation
 *   guarantees at least `MIN_LAND_BORDER_FRACTION` of inland border, which caps
 *   the honest leak at 0.80.
 * - **river**: the round must show the countries the river crosses, and rivers
 *   are often borders. Curation rejects above 0.40 overlap; this is the backstop
 *   for the measurement disagreeing with curation's coarser sampling.
 */
const MAX_LEAK_FRACTION: Readonly<Record<GameMode, number>> = {
  border: 0.12,
  country: 0.85,
  river: 0.52,
};

/** Does the round put the land silhouette — and so every coastline — on screen? */
function showsLand(round: Round): boolean {
  return round.layers.some((layer) => layer.kind === 'land');
}

/**
 * Fraction of `samples` within `toleranceKm` of ANY of the grids.
 *
 * Asking each grid separately and taking the maximum would under-report the real
 * leak: a border that is half traceable off a coastline and half off a
 * neighbour's outline is fully given away, and neither grid alone would say so.
 */
function unionCoveredFraction(
  samples: readonly Position[],
  grids: readonly ProximityGrid[],
  toleranceKm: number,
): number {
  if (samples.length === 0 || grids.length === 0) return 0;
  let hits = 0;
  for (const sample of samples) {
    for (const grid of grids) {
      if (grid.nearestKm(sample, toleranceKm * 1.5) <= toleranceKm) {
        hits++;
        break;
      }
    }
  }
  return hits / samples.length;
}

/** Geometry the renderer will actually stroke, resolved against the data. */
function strokedGeometry(round: Round, data: GameData | undefined): Line[] {
  const out: Line[] = [];
  for (const layer of round.layers) {
    const paint = layerPaint(layer, round.layers);
    if (paint === 'fill') continue;
    if (layer.kind === 'line') {
      out.push(layer.points);
    } else if (layer.kind === 'country' && data !== undefined) {
      out.push(...countryOutline(catalogueFor(data).index, layer.countryId));
    }
  }
  return out;
}

/**
 * Problems with a Round, as human-readable strings. Empty means it is playable.
 *
 * `data` is optional so the signature the store codes against stays
 * `validateRound(round)`. Pass it — `generateRound` always does — and the checks
 * that need to resolve a `land` or `country` layer to real geometry run too.
 */
export function validateRound(round: Round, data?: GameData): string[] {
  const problems: string[] = [];
  const { target, view, layers, markers } = round;
  const truth = target.truth;

  // -- truth ---------------------------------------------------------------
  if (truth.length < 2) {
    problems.push(`truth has ${truth.length} point(s), needs at least 2`);
  }
  if (!isSaneGeometry(truth)) {
    problems.push('truth contains a non-finite or out-of-range coordinate');
  }
  if (target.closed !== (round.mode === 'country')) {
    problems.push(
      `target.closed is ${String(target.closed)} for mode "${round.mode}" (country rounds are closed, others are not)`,
    );
  }
  if (target.closed && truth.length >= 2) {
    const first = truth[0];
    const last = truth[truth.length - 1];
    if (first !== undefined && last !== undefined && first[0] === last[0] && first[1] === last[1]) {
      problems.push('closed truth repeats its first vertex; Ring convention is first !== last');
    }
  }
  if (!(target.toleranceKm > 0) || !Number.isFinite(target.toleranceKm)) {
    problems.push(`toleranceKm is ${String(target.toleranceKm)}`);
  }
  if (!(target.lengthKm > 0) || !Number.isFinite(target.lengthKm)) {
    problems.push(`lengthKm is ${String(target.lengthKm)}`);
  } else {
    const measured = pathLengthKm(truth, target.closed);
    if (Math.abs(measured - target.lengthKm) > Math.max(0.5, measured * 0.01)) {
      problems.push(
        `lengthKm ${target.lengthKm.toFixed(1)} disagrees with the truth's own length ${measured.toFixed(1)}`,
      );
    }
    if (target.lengthKm > 40_075) {
      problems.push(`lengthKm ${target.lengthKm.toFixed(0)} exceeds Earth's circumference`);
    }
  }

  // -- view ----------------------------------------------------------------
  const { fitTo } = view;
  if (!fitTo.every((n) => Number.isFinite(n))) {
    problems.push('view.fitTo contains a non-finite value');
  } else {
    const lonSpan = fitTo[2] - fitTo[0];
    const latSpan = fitTo[3] - fitTo[1];
    if (!(lonSpan > 0) || !(latSpan > 0)) {
      problems.push(`view.fitTo is degenerate (${lonSpan.toFixed(4)} x ${latSpan.toFixed(4)} degrees)`);
    }
    if (lonSpan > 360 || latSpan > 180) {
      problems.push(`view.fitTo spans more than the globe (${lonSpan.toFixed(1)} x ${latSpan.toFixed(1)})`);
    }
    if (fitTo[1] < -90.001 || fitTo[3] > 90.001) {
      problems.push('view.fitTo leaves the latitude domain');
    }
  }
  if (!(view.padding >= 0) || !Number.isFinite(view.padding)) {
    problems.push(`view.padding is ${String(view.padding)}`);
  }

  // -- layers and markers ---------------------------------------------------
  if (layers.length === 0) problems.push('round has no layers');
  if (markers.length === 0) problems.push('round has no markers');
  const layerIds = new Set<string>();
  for (const layer of layers) {
    if (layer.kind !== 'line') continue;
    if (layerIds.has(layer.id)) problems.push(`duplicate layer id "${layer.id}"`);
    layerIds.add(layer.id);
    if (layer.points.length < 2) problems.push(`line layer "${layer.id}" has fewer than 2 points`);
    if (!isSaneGeometry(layer.points)) {
      problems.push(`line layer "${layer.id}" contains a bad coordinate`);
    }
  }
  for (const marker of markers) {
    if (!isSaneGeometry([marker.position])) {
      problems.push(`marker "${marker.id}" has a bad position`);
    } else if (!bboxContains(fitTo, marker.position)) {
      problems.push(
        `marker "${marker.id}" at ${marker.position.map((n) => n.toFixed(2)).join(',')} is outside view.fitTo`,
      );
    }
  }
  if (round.mode === 'country' && !markers.some((m) => m.kind === 'capital')) {
    problems.push('country round has no capital marker');
  }
  if (round.mode === 'river') {
    if (!markers.some((m) => m.kind === 'source')) problems.push('river round has no source marker');
    if (!markers.some((m) => m.kind === 'mouth')) problems.push('river round has no mouth marker');
  }
  if (round.mode === 'border' && markers.filter((m) => m.kind === 'anchor').length !== 2) {
    problems.push('border round needs exactly two anchor markers');
  }

  // -- anti-leak ------------------------------------------------------------
  if (truth.length >= 2) {
    const samples = leakSamples(round);
    const tolerance = LEAK_TOLERANCE_KM;
    const grids: ProximityGrid[] = [];
    const painted = strokedGeometry(round, data);
    if (painted.length > 0) grids.push(ProximityGrid.fromLines(painted));
    // The land silhouette's edge is a drawn coastline whatever mode is showing
    // it, so it enters the same budget rather than getting a mode-specific pass.
    if (data !== undefined && showsLand(round)) grids.push(catalogueFor(data).landGrid());

    const leaked = unionCoveredFraction(samples, grids, tolerance);
    if (leaked > MAX_LEAK_FRACTION[round.mode]) {
      problems.push(
        `ANSWER LEAK: ${(leaked * 100).toFixed(0)}% of the truth coincides with geometry already on ` +
          `screen (limit ${(MAX_LEAK_FRACTION[round.mode] * 100).toFixed(0)}% for mode "${round.mode}")`,
      );
    }
  }

  return problems;
}

/** Exported for tests that want to assert on the same numbers the checks use. */
export const LEAK_LIMITS = MAX_LEAK_FRACTION;
export { LEAK_SAMPLES };

/** Exactly the truth samples the leak check looks at, ends already trimmed. */
export function leakSamples(round: Round): Position[] {
  const samples = sampleAlong(round.target.truth, LEAK_SAMPLES, round.target.closed);
  if (round.target.closed) return samples;
  return samples.slice(LEAK_END_TRIM, Math.max(LEAK_END_TRIM + 1, samples.length - LEAK_END_TRIM));
}

/** All geometry a renderer would stroke for this round. Used by the leak tests. */
export function strokedLayerGeometry(round: Round, data: GameData): Line[] {
  return strokedGeometry(round, data);
}
