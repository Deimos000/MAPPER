/**
 * The quality gate.
 *
 * Two passes over the real data:
 *
 *  1. **Exhaustive.** Build a round for EVERY curated subject and demand a clean
 *     `validateRound`. Sampling would let a single bad subject hide behind the
 *     seeded draw for a hundred runs and then ruin someone's game; there are only
 *     a few hundred subjects, so there is no reason not to check all of them.
 *  2. **Seeded.** Generate 150+ rounds per mode the way the app will, spread
 *     across all three difficulties, and demand the same.
 *
 * When this finds something, the fix belongs in `curate.ts` — a subject that
 * cannot produce a clean round is a subject the game should not offer.
 */

import { describe, expect, it } from 'vitest';
import { DIFFICULTIES, GAME_MODES, type Difficulty, type GameMode, type Round } from '@/game/types';
import { realGameData } from './fixtures';
import { generateRound, validateRound } from './index';
import { catalogueFor, type Subject } from './curate';
import { buildRound } from './build';

const data = realGameData();
const catalogue = catalogueFor(data);

function poolFor(mode: GameMode): Subject[] {
  return mode === 'border' ? catalogue.border : mode === 'country' ? catalogue.country : catalogue.river;
}

describe('audit: every curated subject produces a valid round', () => {
  for (const mode of GAME_MODES) {
    it(`${mode}: all ${poolFor(mode).length} subjects`, () => {
      const failures: string[] = [];
      let built = 0;
      for (const subject of poolFor(mode)) {
        const round = buildRound(subject, `audit:${subject.id}`, data, catalogue);
        if (round === null) {
          failures.push(`${subject.id}: could not be assembled`);
          continue;
        }
        built++;
        const problems = validateRound(round, data);
        if (problems.length > 0) failures.push(`${subject.id}: ${problems.join('; ')}`);
      }
      expect(failures, failures.slice(0, 10).join('\n')).toEqual([]);
      expect(built).toBe(poolFor(mode).length);
    });
  }
});

describe('audit: 150+ generated rounds per mode', () => {
  for (const mode of GAME_MODES) {
    it(`${mode}: 60 seeds x 3 difficulties`, () => {
      const failures: string[] = [];
      const seen = new Set<string>();
      const byDifficulty: Record<Difficulty, number> = { easy: 0, medium: 0, hard: 0 };
      let total = 0;

      for (const difficulty of DIFFICULTIES) {
        for (let i = 0; i < 60; i++) {
          const round: Round = generateRound({ mode, difficulty, seed: `gate-${mode}-${difficulty}-${i}` }, data);
          total++;
          byDifficulty[difficulty]++;
          seen.add(round.id);
          expect(round.mode).toBe(mode);
          expect(round.difficulty).toBe(difficulty);
          const problems = validateRound(round, data);
          if (problems.length > 0) failures.push(`${round.id} (${difficulty}): ${problems.join('; ')}`);
        }
      }

      expect(total).toBeGreaterThanOrEqual(150);
      expect(failures, failures.slice(0, 10).join('\n')).toEqual([]);
      // The seeded draw should reach a wide slice of the pool, not the same
      // handful of subjects: a generator that always deals France is not a game.
      expect(seen.size).toBeGreaterThan(40);
    });
  }
});

describe('audit: report', () => {
  it('prints the curated pool and ten example rounds', () => {
    const lines: string[] = [];
    lines.push('SUBJECTS SURVIVING CURATION');
    for (const mode of GAME_MODES) {
      const pool = poolFor(mode);
      const counts: Record<Difficulty, number> = { easy: 0, medium: 0, hard: 0 };
      for (const s of pool) counts[s.difficulty]++;
      lines.push(
        `  ${mode.padEnd(8)} total ${String(pool.length).padStart(3)}   easy ${String(counts.easy).padStart(3)}   medium ${String(counts.medium).padStart(3)}   hard ${String(counts.hard).padStart(3)}`,
      );
      const rejected = [...catalogue.rejections[mode]].sort((a, b) => b[1] - a[1]);
      lines.push(`           rejected: ${rejected.map(([why, n]) => `${why} (${n})`).join(', ')}`);
    }

    lines.push('');
    lines.push('EXAMPLE ROUNDS');
    lines.push('  mode     difficulty  subject                                   truth km   tol km');
    const examples: Round[] = [];
    for (const mode of GAME_MODES) {
      for (const difficulty of DIFFICULTIES) {
        examples.push(generateRound({ mode, difficulty, seed: `example-${mode}-${difficulty}` }, data));
      }
    }
    examples.push(generateRound({ mode: 'mixed', difficulty: 'easy', seed: 'example-mixed' }, data));
    for (const r of examples) {
      const subject = `${r.prompt.title} ${r.prompt.subject}`;
      lines.push(
        `  ${r.mode.padEnd(8)} ${r.difficulty.padEnd(11)} ${subject.padEnd(41)} ${r.target.lengthKm.toFixed(0).padStart(8)} ${r.target.toleranceKm.toFixed(1).padStart(8)}`,
      );
    }
    console.log(lines.join('\n'));
    expect(examples).toHaveLength(10);
  });
});
