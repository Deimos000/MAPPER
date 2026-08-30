/**
 * Public surface of the game layer. Wave 3 imports from here.
 *
 * The rounds API is re-exported by name rather than with `export *`: two star
 * exports that both surface a `GameMode` would be an ambiguous re-export, and
 * naming the four members also states, in one place, exactly how big the
 * round-generation contract is.
 */
export * from './types';
export * from './store';
export * from './input';

export { canGenerate, generateRound, loadGameData } from './rounds';
export type { GameData } from './rounds';

export * from './match';
export * from './share';
