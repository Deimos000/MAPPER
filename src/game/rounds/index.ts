/**
 * Round generation — the public surface the session store and the UI code
 * against.
 *
 * Three guarantees this module makes, in order of importance:
 *
 *  1. **`generateRound` is synchronous.** The store can produce the next round
 *     inside a state transition, with no await and no loading flicker.
 *  2. **`generateRound` is pure.** Same `(request, data)` in, byte-identical
 *     `Round` out. Every choice runs through a seeded PRNG (`@/game/random`);
 *     `Math.random` appears nowhere in this lane. That is what makes a daily
 *     challenge, a shareable replay and the audit test possible.
 *  3. **Nothing unplayable escapes.** Every candidate is run through
 *     `validateRound` — including an anti-leak check against the round's own
 *     truth — and a failing candidate is skipped, not shipped.
 *
 * `GameData` is injected rather than fetched here (see `./data` for why).
 */

import type {
  Difficulty,
  GameMode,
  Round,
  RoundRequest,
} from '@/game/types';
import { GAME_MODES } from '@/game/types';
import { makeRng, nextSeed } from '@/game/random';
import type { GameData } from './data';
import { catalogueFor } from './curate';
import { buildRound, subjectsFor } from './build';
import { validateRound } from './validate';

export type { GameData } from './data';
export { loadGameData } from './data';
export { validateRound } from './validate';
export {
  leakSamples,
  LEAK_LIMITS,
  LEAK_SAMPLES,
  LEAK_TOLERANCE_KM,
  strokedLayerGeometry,
} from './validate';
export { buildRound, layerPaint, OUTLINE_LAYER_PREFIX, subjectsFor } from './build';
export type { LayerPaint } from './build';
export { catalogueFor } from './curate';
export type {
  BorderSubject,
  Catalogue,
  CountrySubject,
  RiverSubject,
  Subject,
} from './curate';

/**
 * How many candidates to try before giving up.
 *
 * A bound rather than "the whole pool" so a pathological dataset cannot make
 * round generation take unbounded time; large enough that it never bites in
 * practice, since validation failures are rare once curation has run.
 */
const MAX_CANDIDATES = 40;

/** Is there at least one playable subject for this mode and difficulty? */
export function canGenerate(mode: GameMode, difficulty: Difficulty, data: GameData): boolean {
  return subjectsFor(catalogueFor(data), mode, difficulty).length > 0;
}

/**
 * Produce a round.
 *
 * `req.seed` makes the result reproducible; omitting it draws a fresh seed,
 * which is recorded on the Round so the round can still be replayed exactly.
 * `req.exclude` holds round ids already played this session — a round's id is
 * derived from its SUBJECT (`border:FRA-DEU`, `country:ITA`, `river:nile`), not
 * from its seed, so excluding one excludes that subject however it was reached.
 * If everything in the pool has been played the exclusion is dropped rather than
 * failing: repeating a round beats refusing to deal one.
 */
export function generateRound(req: RoundRequest, data: GameData): Round {
  const seed = req.seed ?? nextSeed();
  const rng = makeRng(seed);
  const catalogue = catalogueFor(data);

  // Draw the mode before anything else so a 'mixed' request is reproducible
  // from the seed alone.
  const mode: GameMode = req.mode === 'mixed' ? pickMode(rng, req.difficulty, data) : req.mode;

  const pool = subjectsFor(catalogue, mode, req.difficulty);
  if (pool.length === 0) {
    throw new Error(
      `no ${req.difficulty} subjects survive curation for mode "${mode}" — the dataset cannot support this round`,
    );
  }

  const exclude = new Set(req.exclude ?? []);
  const order = rng.shuffled(pool);
  const fresh = order.filter((s) => !exclude.has(s.id));
  const attempts = fresh.length > 0 ? fresh : order;

  const failures: string[] = [];
  for (const subject of attempts.slice(0, MAX_CANDIDATES)) {
    const round = buildRound(subject, seed, data, catalogue);
    if (round === null) {
      failures.push(`${subject.id}: geometry could not be assembled`);
      continue;
    }
    const problems = validateRound(round, data);
    if (problems.length === 0) return round;
    failures.push(`${subject.id}: ${problems.join('; ')}`);
  }

  throw new Error(
    `could not generate a valid ${req.difficulty} ${mode} round from ${attempts.length} candidates:\n` +
      failures.slice(0, 5).map((f) => `  - ${f}`).join('\n'),
  );
}

/** Uniform over the modes that actually have subjects at this difficulty. */
function pickMode(
  rng: ReturnType<typeof makeRng>,
  difficulty: Difficulty,
  data: GameData,
): GameMode {
  const available = GAME_MODES.filter((mode) => canGenerate(mode, difficulty, data));
  if (available.length === 0) {
    throw new Error(`no mode can produce a ${difficulty} round from this dataset`);
  }
  return rng.pick(available);
}
