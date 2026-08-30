/**
 * Motion for the chrome, on top of the theme lane's `useMotion()`.
 *
 * The theme already reconciles the M3 duration tokens with
 * `prefers-reduced-motion` (every duration becomes 1 ms), so nothing here has
 * to check that setting — which is precisely the point: a component that gets
 * its numbers from this module cannot forget. All this adds is a `transition()`
 * builder, because the alternative is every surface hand-assembling the same
 * `"opacity 200ms cubic-bezier(...)"` string and drifting apart as they do.
 *
 * `reduced` is passed through for the cases where 1 ms is not the right answer
 * — an entrance animation should simply not play rather than play instantly.
 */

import { useMemo } from 'react';

import { useMotion as useThemeMotion } from '@/ui/theme';
import type { DurationName, DurationTokens, EasingTokens } from '@/ui/theme';

export interface AppMotion {
  reduced: boolean;
  duration: DurationTokens;
  easing: EasingTokens;
  /** Build a CSS `transition` value from the tokens. */
  transition: (
    properties: string | readonly string[],
    duration?: DurationName,
    easing?: keyof EasingTokens,
  ) => string;
}

export function useMotion(): AppMotion {
  const { duration, easing, reduced } = useThemeMotion();

  return useMemo<AppMotion>(
    () => ({
      reduced,
      duration,
      easing,
      transition: (properties, name = 'short4', curve = 'emphasized') => {
        const list = typeof properties === 'string' ? [properties] : properties;
        return list.map((property) => `${property} ${duration[name]}ms ${easing[curve]}`).join(', ');
      },
    }),
    [duration, easing, reduced],
  );
}
