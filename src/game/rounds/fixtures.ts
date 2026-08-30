/**
 * Loads the shipped geodata straight off disk for tests.
 *
 * `@/data`'s loaders go through `fetch`, which does not exist in vitest's node
 * environment. Rather than mock it — and risk testing the mock — this reads the
 * very files the browser would receive, so the generator is exercised against
 * the real world: the real Australia/Ashmore id collision, the real five
 * geometries with no ISO code, the real chopped-up Rhine.
 *
 * Test-only, and only ever imported from `*.test.ts`.
 */

import { readFileSync } from 'node:fs';
import type { GameData } from './data';

const DATA_DIR = new URL('../../../public/data/', import.meta.url).pathname;

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(`${DATA_DIR}${file}`, 'utf8')) as T;
}

let cached: GameData | null = null;

/** The real dataset, parsed once per test process. */
export function realGameData(): GameData {
  if (cached !== null) return cached;
  cached = {
    countries50: readJson('countries-50m.topo.json'),
    countries110: readJson('countries-110m.topo.json'),
    land50: readJson('land-50m.topo.json'),
    rivers: readJson('rivers-50m.geo.json'),
    riversIndex: readJson('rivers-index.json'),
    capitals: readJson('capitals.geo.json'),
    countryMeta: readJson('country-meta.json'),
  };
  return cached;
}
