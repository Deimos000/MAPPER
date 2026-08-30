/**
 * "Has this player seen the explainer?" — persisted, and deliberately
 * fail-open.
 *
 * A browser with site data blocked throws on the `localStorage` property
 * access itself, before any read. If that happens the player simply sees the
 * explainer again, which is a much better failure than a boot crash — so every
 * access here is guarded and a failure means "treat them as a first-timer".
 *
 * Kept separate from the game store's persistence: that slice is the session
 * (stats, settings) and is versioned against the game's shape. Whether someone
 * has read a paragraph of onboarding has nothing to do with either.
 */

import { useCallback, useState } from 'react';

export const INTRO_KEY = 'cartographer:intro-seen';

function readSeen(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    return localStorage.getItem(INTRO_KEY) === '1';
  } catch {
    return false;
  }
}

export interface FirstRun {
  /** True while the explainer should be on screen. */
  showIntro: boolean;
  dismissIntro: () => void;
  /** Re-open it from the menu; does not un-persist. */
  openIntro: () => void;
}

export function useFirstRun(): FirstRun {
  const [showIntro, setShowIntro] = useState(() => !readSeen());

  const dismissIntro = useCallback(() => {
    setShowIntro(false);
    try {
      localStorage.setItem(INTRO_KEY, '1');
    } catch {
      // Private mode / full disk. Showing the explainer once more next visit is
      // not worth failing the dismissal the player just asked for.
    }
  }, []);

  const openIntro = useCallback(() => {
    setShowIntro(true);
  }, []);

  return { showIntro, dismissIntro, openIntro };
}
