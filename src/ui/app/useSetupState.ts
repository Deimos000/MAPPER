/**
 * The home screen's form state, remembered between visits.
 *
 * A returning player almost always wants the match they played last time. If
 * the form reset to the defaults on every load, "one tap to play" would only
 * be true for people who happen to like the defaults, and everyone else would
 * walk the configuration every single session — which is precisely the thing
 * the brief says not to make them do.
 *
 * Persistence is fail-open in both directions, like `useFirstRun`: a browser
 * with site data blocked throws on the `localStorage` property access itself,
 * and a player whose stored form is unreadable should see the defaults rather
 * than a boot failure. Validation is total — every field is checked against
 * the union it belongs to, because this payload is user-editable text and a
 * `format: "banana"` reaching `startMatch` is a crash on the home screen.
 *
 * The seed is deliberately NOT persisted. A seed is one match's identity; a
 * remembered seed would silently hand the player the same rounds every session
 * and they would think the game had run out of geography.
 */

import { useCallback, useState } from 'react';

import { GAME_MODES, type Difficulty, type GameMode } from '@/game/types';
import { DEFAULT_SETUP, MAX_COUNT, MIN_COUNT, type SetupState } from './matchSetup';

export const SETUP_KEY = 'cartographer:setup';
/** Bumped when `SetupState` changes shape; older payloads are discarded. */
export const SETUP_VERSION = 1;

interface PersistedSetup {
  v: number;
  setup: SetupState;
}

function isFormat(value: unknown): value is SetupState['format'] {
  return value === 'endless' || value === 'fixed' || value === 'survival';
}

function isDifficulty(value: unknown): value is Difficulty {
  return value === 'easy' || value === 'medium' || value === 'hard';
}

function countIn(source: Record<string, unknown>, mode: GameMode): number {
  const raw = source[mode];
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_SETUP.counts[mode];
  return Math.min(MAX_COUNT, Math.max(MIN_COUNT, Math.round(raw)));
}

export function parseSetup(value: unknown): SetupState | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  if (!isFormat(record['format'])) return null;
  if (!isDifficulty(record['difficulty'])) return null;

  const rawModes = record['modes'];
  if (!Array.isArray(rawModes)) return null;
  // Filtered through GAME_MODES rather than trusted in order, so a duplicated
  // or reordered stored list cannot produce two "border" quotas.
  const modes = GAME_MODES.filter((mode) => rawModes.includes(mode));
  if (modes.length === 0) return null;

  const rawCounts = record['counts'];
  const counts =
    typeof rawCounts === 'object' && rawCounts !== null
      ? (rawCounts as Record<string, unknown>)
      : {};

  const hp = record['startingHp'];
  const shuffle = record['shuffle'];

  return {
    format: record['format'],
    difficulty: record['difficulty'],
    modes,
    counts: {
      border: countIn(counts, 'border'),
      country: countIn(counts, 'country'),
      river: countIn(counts, 'river'),
    },
    startingHp:
      typeof hp === 'number' && Number.isFinite(hp) && hp > 0
        ? Math.round(hp)
        : DEFAULT_SETUP.startingHp,
    shuffle: typeof shuffle === 'boolean' ? shuffle : DEFAULT_SETUP.shuffle,
  };
}

function read(): SetupState | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(SETUP_KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const record = parsed as Partial<PersistedSetup>;
    if (record.v !== SETUP_VERSION) return null;
    return parseSetup(record.setup);
  } catch {
    return null;
  }
}

function write(setup: SetupState): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const payload: PersistedSetup = { v: SETUP_VERSION, setup };
    localStorage.setItem(SETUP_KEY, JSON.stringify(payload));
  } catch {
    // Private mode, or a full disk. Not a reason to refuse the tap.
  }
}

export interface SetupControl {
  setup: SetupState;
  /** Replace the form, persisting the result. */
  update: (next: SetupState) => void;
}

export function useSetupState(): SetupControl {
  const [setup, setSetup] = useState<SetupState>(() => read() ?? DEFAULT_SETUP);

  const update = useCallback((next: SetupState) => {
    setSetup(next);
    write(next);
  }, []);

  return { setup, update };
}
