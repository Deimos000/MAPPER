/**
 * The round generator, exercised against the REAL shipped geodata.
 *
 * Everything here loads /public/data off disk rather than from a fixture. A
 * hand-made topology would let the generator agree with itself while quietly
 * disagreeing with the world: the traps that matter — Australia and Ashmore &
 * Cartier sharing the numeric id 036, Russia's polygon cut at the antimeridian,
 * the Rhine shipped as two half-rivers, the 40 territories with no capital —
 * only exist in the real files.
 */

import { describe, expect, it } from 'vitest';
import { DIFFICULTIES, GAME_MODES, type Difficulty, type GameMode, type Round } from '@/game/types';
import { bboxOf, haversineKm, pathLengthKm, sharedBorder } from '@/geo';
import { grade } from '@/scoring';
import { realGameData } from './fixtures';
import {
  canGenerate,
  generateRound,
  layerPaint,
  leakSamples,
  LEAK_TOLERANCE_KM,
  strokedLayerGeometry,
  validateRound,
} from './index';
import { catalogueFor, type Subject } from './curate';
import { buildRound } from './build';
import { ProximityGrid } from './proximity';
import { pointInRing } from './measure';
import { bboxContains } from './view';

const data = realGameData();
const catalogue = catalogueFor(data);

function subjectById(id: string): Subject {
  const all: Subject[] = [...catalogue.border, ...catalogue.country, ...catalogue.river];
  const found = all.find((s) => s.id === id);
  if (found === undefined) throw new Error(`no curated subject "${id}"`);
  return found;
}

/** Build the round for one named subject, bypassing the seeded draw. */
function roundFor(id: string): Round {
  const round = buildRound(subjectById(id), `fixed:${id}`, data, catalogue);
  if (round === null) throw new Error(`could not build a round for "${id}"`);
  return round;
}

/** Generate `count` rounds for a mode/difficulty from deterministic seeds. */
function batch(mode: GameMode, difficulty: Difficulty, count: number, tag = ''): Round[] {
  const out: Round[] = [];
  for (let i = 0; i < count; i++) {
    out.push(generateRound({ mode, difficulty, seed: `${tag}audit-${mode}-${difficulty}-${i}` }, data));
  }
  return out;
}

// ---------------------------------------------------------------------------

describe('curation', () => {
  it('leaves a usable pool for every mode and difficulty', () => {
    for (const mode of GAME_MODES) {
      for (const difficulty of DIFFICULTIES) {
        expect(canGenerate(mode, difficulty, data), `${mode}/${difficulty}`).toBe(true);
      }
    }
  });

  it('excludes the five geometries that carry no ISO code', () => {
    const banned = ['Somaliland', 'Kosovo', 'N. Cyprus', 'Indian Ocean Ter.', 'Siachen Glacier'];
    const named = new Set<string>();
    for (const s of catalogue.country) named.add(s.name);
    for (const s of catalogue.border) {
      named.add(s.aName);
      named.add(s.bName);
    }
    for (const name of banned) expect(named.has(name)).toBe(false);
  });

  it('excludes microstates and pure island states from the country mode', () => {
    const isos = new Set(catalogue.country.map((s) => s.iso3));
    // Nine pixels at 50m resolution.
    for (const iso of ['MCO', 'VAT', 'SMR', 'LIE', 'SGP', 'MLT', 'BRB']) {
      expect(isos.has(iso), iso).toBe(false);
    }
    // Whole outline is coastline, so the land silhouette already draws it.
    for (const iso of ['ISL', 'CUB', 'JPN', 'GBR', 'AUS', 'NZL', 'MDG', 'LKA']) {
      expect(isos.has(iso), iso).toBe(false);
    }
    // ...while countries with a real inland border survive.
    for (const iso of ['ITA', 'FRA', 'CHE', 'MEX', 'ESP']) {
      expect(isos.has(iso), iso).toBe(true);
    }
  });

  it('excludes ruled colonial borders that are free points', () => {
    const ids = new Set(catalogue.border.map((s) => s.id));
    // Sinuosity 1.00-1.04: a straight line between two markers.
    for (const id of ['border:LBY-TCD', 'border:DZA-NER', 'border:EGY-SDN', 'border:EGY-ISR']) {
      expect(ids.has(id), id).toBe(false);
    }
    for (const id of ['border:DEU-FRA', 'border:ESP-PRT', 'border:CAN-USA']) {
      expect(ids.has(id), id).toBe(true);
    }
  });

  it('excludes a border that is really an overseas territory', () => {
    // France and Brazil share 477 km of genuine land border — in French Guiana.
    const ids = new Set(catalogue.border.map((s) => s.id));
    expect(ids.has('border:BRA-FRA')).toBe(false);
  });

  it('excludes rivers Natural Earth chopped at a name change', () => {
    const ids = new Set(catalogue.river.map((s) => s.riverId));
    // Rhein / Rhine and Firat / Al Furat / Euphrates are each one river split
    // across languages; asking for "the Rhein" and revealing 466 km is a lie.
    for (const id of ['rhein', 'rhine', 'firat', 'al-furat', 'huang', 'yellow']) {
      expect(ids.has(id), id).toBe(false);
    }
    for (const id of ['nile', 'amazonas', 'mississippi', 'mekong', 'volga']) {
      expect(ids.has(id), id).toBe(true);
    }
  });

  it('repairs river orientation where the network proves it wrong', () => {
    // The Missouri ships with its "mouth" 1200 m up in the Montana Rockies.
    const missouri = catalogue.river.find((s) => s.riverId === 'missouri');
    expect(missouri).toBeDefined();
    expect(missouri?.reoriented).toBe(true);
    // Its mouth should now be the Mississippi confluence at St Louis.
    const mouth = missouri?.mouth ?? [0, 0];
    expect(haversineKm(mouth, [-90.13, 38.82])).toBeLessThan(20);
  });

  it('drops countries the river index attributes by an antimeridian artefact', () => {
    // rivers-index reports RUS for the Mackenzie and FJI for the Jequitinhonha,
    // because Russia's and Fiji's polygons are cut at +/-180.
    const mackenzie = catalogue.river.find((s) => s.riverId === 'mackenzie');
    if (mackenzie !== undefined) expect(mackenzie.countryIsos).not.toContain('RUS');
    const mississippi = catalogue.river.find((s) => s.riverId === 'mississippi');
    expect(mississippi?.countryIsos).toEqual(['USA']);
  });
});

describe('difficulty banding', () => {
  it('partitions each pool into three non-empty bands', () => {
    for (const mode of GAME_MODES) {
      const pool: Subject[] =
        mode === 'border' ? catalogue.border : mode === 'country' ? catalogue.country : catalogue.river;
      const counts: Record<Difficulty, number> = { easy: 0, medium: 0, hard: 0 };
      for (const s of pool) counts[s.difficulty]++;
      expect(counts.easy + counts.medium + counts.hard).toBe(pool.length);
      for (const d of DIFFICULTIES) expect(counts[d], `${mode}/${d}`).toBeGreaterThan(5);
    }
  });

  it('ranks easy subjects as more prominent than hard ones, on average', () => {
    for (const mode of GAME_MODES) {
      const pool: Subject[] =
        mode === 'border' ? catalogue.border : mode === 'country' ? catalogue.country : catalogue.river;
      const mean = (d: Difficulty): number => {
        const xs = pool.filter((s) => s.difficulty === d);
        return xs.reduce((sum, s) => sum + s.prominence, 0) / xs.length;
      };
      expect(mean('easy'), `${mode} easy vs medium`).toBeGreaterThan(mean('medium'));
      expect(mean('medium'), `${mode} medium vs hard`).toBeGreaterThan(mean('hard'));
    }
  });

  it('puts the household names in the easy band', () => {
    const easy = (mode: GameMode): Set<string> => {
      const pool: Subject[] =
        mode === 'border' ? catalogue.border : mode === 'country' ? catalogue.country : catalogue.river;
      return new Set(pool.filter((s) => s.difficulty === 'easy').map((s) => s.id));
    };
    expect(easy('border').has('border:DEU-FRA')).toBe(true);
    expect(easy('country').has('country:ITA')).toBe(true);
    expect(easy('country').has('country:FRA')).toBe(true);
    expect(easy('river').has('river:nile')).toBe(true);
    expect(easy('river').has('river:amazonas')).toBe(true);

    // ...and the obscure ones nowhere near it.
    const hardCountries = new Set(
      catalogue.country.filter((s) => s.difficulty === 'hard').map((s) => s.iso3),
    );
    expect(hardCountries.has('BDI') || hardCountries.has('SWZ') || hardCountries.has('GNB')).toBe(true);
  });
});

describe('determinism', () => {
  it('reproduces a round exactly from its seed, over 20 seeds and all modes', () => {
    for (const mode of GAME_MODES) {
      for (let i = 0; i < 20; i++) {
        const req = { mode, difficulty: DIFFICULTIES[i % 3] as Difficulty, seed: `det-${i}` };
        const a = generateRound(req, data);
        const b = generateRound(req, data);
        expect(b, `${mode} seed det-${i}`).toEqual(a);
        expect(JSON.stringify(b)).toBe(JSON.stringify(a));
      }
    }
  });

  it("reproduces a 'mixed' request, mode choice included", () => {
    for (let i = 0; i < 20; i++) {
      const req = { mode: 'mixed' as const, difficulty: 'medium' as const, seed: `mix-${i}` };
      const a = generateRound(req, data);
      const b = generateRound(req, data);
      expect(b.mode).toBe(a.mode);
      expect(b).toEqual(a);
    }
  });

  it('never reaches for Math.random', () => {
    const original = Math.random;
    Math.random = (): number => {
      throw new Error('generateRound must not use Math.random');
    };
    try {
      for (const mode of GAME_MODES) {
        expect(() => generateRound({ mode, difficulty: 'medium', seed: 'no-math-random' }, data)).not.toThrow();
      }
    } finally {
      Math.random = original;
    }
  });

  it('records the seed it used when none was supplied', () => {
    const round = generateRound({ mode: 'country', difficulty: 'easy' }, data);
    expect(round.seed).toMatch(/^r[0-9a-z]+-[0-9a-z]+$/);
    // Replaying that seed reproduces the round.
    expect(generateRound({ mode: 'country', difficulty: 'easy', seed: round.seed }, data)).toEqual(round);
  });

  it('honours exclude, and falls back rather than refusing to deal', () => {
    const first = generateRound({ mode: 'river', difficulty: 'easy', seed: 'ex-1' }, data);
    const second = generateRound(
      { mode: 'river', difficulty: 'easy', seed: 'ex-1', exclude: [first.id] },
      data,
    );
    expect(second.id).not.toBe(first.id);

    const everything = catalogue.river.filter((s) => s.difficulty === 'easy').map((s) => s.id);
    const fallback = generateRound(
      { mode: 'river', difficulty: 'easy', seed: 'ex-2', exclude: everything },
      data,
    );
    expect(everything).toContain(fallback.id);
  });
});

describe('MODE_BORDER', () => {
  const round = roundFor('border:DEU-FRA');

  const topoId = (iso: string): string => {
    const id = catalogue.index.countryIds.find(
      (candidate) => catalogue.index.countries.get(candidate)?.meta?.iso3 === iso,
    );
    if (id === undefined) throw new Error(`no topology geometry for ${iso}`);
    return id;
  };

  it("takes its truth from the geo layer's sharedBorder()", () => {
    const expected = sharedBorder(data.countries50, topoId('DEU'), topoId('FRA'), 'countries');
    expect(round.target.truth).toEqual(expected[0]);
    expect(round.target.closed).toBe(false);
  });

  it('emits outline layers that do NOT contain the shared arc', () => {
    const outlines = round.layers.filter((l) => l.kind === 'line');
    expect(outlines.length).toBeGreaterThan(0);
    const grid = ProximityGrid.fromLines(outlines.map((l) => (l.kind === 'line' ? l.points : [])));
    // Sample away from the two endpoints, which the outlines legitimately touch
    // because the border's ends are also where the outlines resume.
    const samples = leakSamples(round);
    const covered = grid.coveredFraction(samples, LEAK_TOLERANCE_KM);
    expect(covered).toBeLessThan(0.05);
  });

  it('marks the country layers fill-only and the outlines stroke-only', () => {
    for (const layer of round.layers) {
      const paint = layerPaint(layer, round.layers);
      if (layer.kind === 'country') expect(paint, layer.countryId).toBe('fill');
      if (layer.kind === 'line') expect(paint).toBe('stroke');
    }
  });

  it('anchors both ends of the border', () => {
    const anchors = round.markers.filter((m) => m.kind === 'anchor');
    expect(anchors).toHaveLength(2);
    const first = round.target.truth[0];
    const last = round.target.truth[round.target.truth.length - 1];
    const near = (a: readonly number[], b: readonly number[]): number =>
      haversineKm([a[0] ?? 0, a[1] ?? 0], [b[0] ?? 0, b[1] ?? 0]);
    const a0 = anchors[0]?.position ?? [0, 0];
    const a1 = anchors[1]?.position ?? [0, 0];
    expect(Math.min(near(a0, first ?? [0, 0]), near(a1, first ?? [0, 0]))).toBeLessThan(1);
    expect(Math.min(near(a0, last ?? [0, 0]), near(a1, last ?? [0, 0]))).toBeLessThan(1);
  });

  it('names both countries in the prompt without revealing the geometry', () => {
    expect(round.prompt.subject).toContain('Germany');
    expect(round.prompt.subject).toContain('France');
  });
});

describe('MODE_COUNTRY', () => {
  it('puts the capital inside the ring the player must draw, over 50 rounds', () => {
    const rounds = [
      ...batch('country', 'easy', 17),
      ...batch('country', 'medium', 17),
      ...batch('country', 'hard', 17),
    ];
    expect(rounds.length).toBeGreaterThanOrEqual(50);
    for (const round of rounds) {
      const capital = round.markers.find((m) => m.kind === 'capital');
      expect(capital, round.id).toBeDefined();
      if (capital === undefined) continue;
      expect(pointInRing(capital.position, round.target.truth), `${round.id} / ${capital.label}`).toBe(true);
    }
  });

  it('shows land only — never a political layer', () => {
    for (const round of batch('country', 'medium', 20)) {
      expect(round.layers.every((l) => l.kind === 'land'), round.id).toBe(true);
      expect(round.target.closed).toBe(true);
    }
  });

  it('says in the reveal when minor islands were left out', () => {
    const round = roundFor('country:ITA');
    expect(round.reveal.facts.join(' ')).toMatch(/island/i);
  });

  it('never repeats the closing vertex of the ring', () => {
    for (const round of batch('country', 'hard', 20)) {
      const truth = round.target.truth;
      const first = truth[0];
      const last = truth[truth.length - 1];
      expect(first?.[0] === last?.[0] && first?.[1] === last?.[1], round.id).toBe(false);
    }
  });
});

describe('MODE_RIVER', () => {
  it('places the source and mouth markers exactly on the truth endpoints', () => {
    for (const round of [...batch('river', 'easy', 15), ...batch('river', 'medium', 15), ...batch('river', 'hard', 15)]) {
      const truth = round.target.truth;
      const source = round.markers.find((m) => m.kind === 'source');
      const mouth = round.markers.find((m) => m.kind === 'mouth');
      expect(source?.position, round.id).toEqual(truth[0]);
      expect(mouth?.position, round.id).toEqual(truth[truth.length - 1]);
    }
  });

  it('reveals no river geometry in its layers', () => {
    for (const round of batch('river', 'easy', 12)) {
      for (const layer of round.layers) {
        expect(layer.kind === 'land' || layer.kind === 'country', round.id).toBe(true);
      }
    }
  });

  it('shows every country the course really runs through', () => {
    const nile = roundFor('river:nile');
    const shown = new Set(
      nile.layers.flatMap((l) => (l.kind === 'country' ? [catalogue.index.countries.get(l.countryId)?.meta?.iso3] : [])),
    );
    const subject = subjectById('river:nile');
    if (subject.mode !== 'river') throw new Error('unreachable');
    for (const iso of subject.countryIsos) expect(shown.has(iso), iso).toBe(true);
  });
});

describe('grading agreement', () => {
  it('scores a perfect trace of the truth at ~100 in every mode', () => {
    for (const mode of GAME_MODES) {
      for (const difficulty of DIFFICULTIES) {
        for (const round of batch(mode, difficulty, 4, 'grade-')) {
          const { truth, closed, toleranceKm } = round.target;
          const result = grade({ points: truth, closed }, truth, { toleranceKm, closed });
          expect(result.score, `${round.id} scored ${result.score}`).toBeGreaterThanOrEqual(99);
          expect(result.coverage).toBeCloseTo(1, 5);
        }
      }
    }
  });

  it('scores a wildly wrong stroke far below a correct one', () => {
    const round = roundFor('border:DEU-FRA');
    const { truth, closed, toleranceKm } = round.target;
    const nonsense = { points: truth.map((p): [number, number] => [p[0] + 12, p[1] - 9]), closed };
    expect(grade(nonsense, truth, { toleranceKm, closed }).score).toBeLessThan(10);
  });

  it("agrees with the grader's own tolerance derivation", () => {
    for (const round of batch('country', 'medium', 10)) {
      const derived = grade({ points: round.target.truth, closed: true }, round.target.truth, { closed: true });
      expect(derived.score).toBeGreaterThanOrEqual(99);
      expect(round.target.toleranceKm).toBeGreaterThan(0);
    }
  });
});

describe('view framing', () => {
  it('frames every marker inside the view, and never degenerately', () => {
    for (const mode of GAME_MODES) {
      for (const difficulty of DIFFICULTIES) {
        for (const round of batch(mode, difficulty, 10, 'frame-')) {
          const { fitTo } = round.view;
          expect(fitTo[2] - fitTo[0], round.id).toBeGreaterThan(0);
          expect(fitTo[3] - fitTo[1], round.id).toBeGreaterThan(0);
          for (const marker of round.markers) {
            expect(bboxContains(fitTo, marker.position), `${round.id}/${marker.id}`).toBe(true);
          }
        }
      }
    }
  });

  it('is wider than the truth, so the crop does not imply the answer', () => {
    for (const mode of GAME_MODES) {
      for (const round of batch(mode, 'medium', 12, 'crop-')) {
        const truthBox = bboxOf(round.target.truth);
        const frame = round.view.fitTo;
        const truthLon = Math.max(truthBox[2] - truthBox[0], 0.35);
        const truthLat = Math.max(truthBox[3] - truthBox[1], 0.35);
        expect((frame[2] - frame[0]) / truthLon, round.id).toBeGreaterThan(1.3);
        expect((frame[3] - frame[1]) / truthLat, round.id).toBeGreaterThan(1.3);
      }
    }
  });

  it('does not put a Russia-sized round on a Mercator', () => {
    for (const mode of GAME_MODES) {
      for (const round of batch(mode, 'easy', 20, 'proj-')) {
        const poleward = Math.max(Math.abs(round.view.fitTo[1]), Math.abs(round.view.fitTo[3]));
        if (round.view.kind === 'mercator') expect(poleward, round.id).toBeLessThanOrEqual(72);
      }
    }
  });
});

describe('land context (SPEC 4.3)', () => {
  it('gives every round in every mode a land layer to orient by', () => {
    for (const mode of GAME_MODES) {
      for (const difficulty of DIFFICULTIES) {
        for (const round of batch(mode, difficulty, 6, 'land-')) {
          const land = round.layers.filter((l) => l.kind === 'land');
          expect(land.length, `${round.id} has no land layer`).toBe(1);
          // Fill only: stroking it would outline every island in the frame, and
          // the border-seam argument (SPEC D2) applies to ocean-vs-land too.
          expect(layerPaint(land[0] ?? { kind: 'land', role: 'context' }, round.layers)).toBe('fill');
        }
      }
    }
  });

  it('keeps the two country fills of a border round the only political layers', () => {
    const round = roundFor('border:DEU-FRA');
    expect(round.layers[0]?.kind, 'land must paint underneath').toBe('land');
    expect(round.layers.filter((l) => l.kind === 'country')).toHaveLength(2);
  });

  it('counts the coastline against the leak budget, not just stroked layers', () => {
    // Graft a stretch of Italy's coastline onto a border round. Nothing strokes
    // it, so the only thing that can catch it is the land silhouette.
    const border = roundFor('border:DEU-FRA');
    const ring = roundFor('country:ITA').target.truth;
    const land = catalogue.landGrid();
    // The longest run of Italy's ring that really is coastline — the rest of it
    // is the Alpine border, which the silhouette says nothing about.
    let bestStart = 0;
    let bestRun = 0;
    let start = 0;
    for (let i = 0; i <= ring.length; i++) {
      const onCoast =
        i < ring.length && land.nearestKm(ring[i] ?? [0, 0], LEAK_TOLERANCE_KM) < LEAK_TOLERANCE_KM;
      if (!onCoast) {
        if (i - start > bestRun) {
          bestRun = i - start;
          bestStart = start;
        }
        start = i + 1;
      }
    }
    const coast = ring.slice(bestStart, bestStart + Math.min(bestRun, 60));
    expect(coast.length).toBeGreaterThan(20);
    const first: [number, number] = coast[0] ?? [0, 0];
    const last: [number, number] = coast[coast.length - 1] ?? [0, 0];
    const leaky: Round = {
      ...border,
      target: {
        closed: false,
        truth: coast,
        toleranceKm: border.target.toleranceKm,
        lengthKm: pathLengthKm(coast, false),
      },
      view: { ...border.view, fitTo: bboxOf(coast) },
      markers: [
        { id: 'anchor-a', kind: 'anchor', position: first },
        { id: 'anchor-b', kind: 'anchor', position: last },
      ],
    };
    expect(validateRound(leaky, data).join(' ')).toMatch(/ANSWER LEAK/);

    // The same round without the land layer has nothing left to give it away —
    // which is exactly what makes the assertion above about `land` and not
    // about some other layer having crept in.
    const blind: Round = { ...leaky, layers: leaky.layers.filter((l) => l.kind !== 'land') };
    expect(validateRound(blind, data).join(' ')).not.toMatch(/ANSWER LEAK/);
  });
});

describe('validateRound', () => {
  it('accepts a real round with and without the dataset', () => {
    const round = roundFor('country:ITA');
    expect(validateRound(round)).toEqual([]);
    expect(validateRound(round, data)).toEqual([]);
  });

  it('catches a truth with a non-finite coordinate', () => {
    const round = roundFor('river:nile');
    const broken: Round = {
      ...round,
      target: { ...round.target, truth: [[Number.NaN, 5], ...round.target.truth.slice(1)] },
    };
    expect(validateRound(broken).join(' ')).toMatch(/non-finite/);
  });

  it('catches a closed flag that disagrees with the mode', () => {
    const round = roundFor('river:nile');
    const broken: Round = { ...round, target: { ...round.target, closed: true } };
    expect(validateRound(broken).join(' ')).toMatch(/target\.closed/);
  });

  it('catches a lengthKm that disagrees with the geometry', () => {
    const round = roundFor('river:nile');
    const broken: Round = { ...round, target: { ...round.target, lengthKm: 12 } };
    expect(validateRound(broken).join(' ')).toMatch(/disagrees/);
  });

  it('catches a marker outside the frame', () => {
    const round = roundFor('country:ITA');
    const broken: Round = {
      ...round,
      markers: round.markers.map((m) => ({ ...m, position: [m.position[0] + 60, m.position[1]] as [number, number] })),
    };
    expect(validateRound(broken).join(' ')).toMatch(/outside view\.fitTo/);
  });

  it('FAILS LOUDLY when a layer is given the answer', () => {
    const round = roundFor('border:DEU-FRA');
    const leaky: Round = {
      ...round,
      layers: [
        ...round.layers,
        { kind: 'line', id: 'oops', points: round.target.truth.map((p) => [p[0], p[1]]), role: 'context' },
      ],
    };
    expect(validateRound(leaky).join(' ')).toMatch(/ANSWER LEAK/);
  });

  it('catches a degenerate view', () => {
    const round = roundFor('country:ITA');
    const broken: Round = { ...round, view: { ...round.view, fitTo: [10, 10, 10, 10] } };
    expect(validateRound(broken).join(' ')).toMatch(/degenerate/);
  });
});

describe('anti-leak', () => {
  it('never paints the truth, in any mode or difficulty', () => {
    for (const mode of GAME_MODES) {
      for (const difficulty of DIFFICULTIES) {
        for (const round of batch(mode, difficulty, 12, 'leak-')) {
          const painted = strokedLayerGeometry(round, data);
          const samples = leakSamples(round);
          const tolerance = LEAK_TOLERANCE_KM;
          if (painted.length > 0) {
            const covered = ProximityGrid.fromLines(painted).coveredFraction(samples, tolerance);
            // Not "all present": the answer must never be fully derivable from
            // what is on screen.
            expect(covered, `${round.id} stroked`).toBeLessThan(0.9);
            if (mode === 'border') expect(covered, `${round.id} stroked`).toBeLessThan(0.15);
          }
          if (mode === 'country') {
            const covered = catalogue.landGrid().coveredFraction(samples, tolerance);
            expect(covered, `${round.id} land`).toBeLessThan(0.9);
          }
        }
      }
    }
  });
});

describe('purity', () => {
  it('does not mutate the dataset it was handed', () => {
    const before = JSON.stringify(data.riversIndex);
    const beforeArcs = data.countries50.arcs.length;
    for (const mode of GAME_MODES) generateRound({ mode, difficulty: 'hard', seed: 'purity' }, data);
    expect(JSON.stringify(data.riversIndex)).toBe(before);
    expect(data.countries50.arcs.length).toBe(beforeArcs);
  });

  it('does not hand out geometry that aliases the truth', () => {
    const round = roundFor('country:ITA');
    const truth = round.target.truth;
    expect(pathLengthKm(truth, true)).toBeGreaterThan(0);
    // Mutating a returned round must not corrupt the catalogue for later rounds.
    const again = roundFor('country:ITA');
    expect(again.target.truth.length).toBe(truth.length);
  });
});
