/**
 * A number that climbs to its target over one animation.
 *
 * The score is the payoff of a round, and a number that lands instantly reads
 * as a fact rather than a result. The count-up buys a beat of anticipation for
 * free — but only for players who want motion, so under reduced motion the
 * hook returns the target on the very first render and never schedules a frame
 * at all.
 *
 * Driven by rAF rather than a CSS transition because the value is text: there
 * is nothing to interpolate but the number itself.
 */

import { useEffect, useRef, useState } from 'react';

import { useMotion } from './motion';

/** Ease-out cubic: fast at the start, settles gently — the score "arrives". */
function easeOut(t: number): number {
  const inverse = 1 - t;
  return 1 - inverse * inverse * inverse;
}

export function useCountUp(target: number): number {
  const { reduced, duration } = useMotion();
  // The longest M3 duration token there is: a count-up is a deliberate
  // flourish, not a transition between two states. Under reduced motion the
  // theme has already collapsed it to 1ms, which this treats as "no animation"
  // — a one-millisecond odometer is worse than none.
  const totalMs = reduced ? 0 : duration.extraLong4;

  const [value, setValue] = useState(() => (totalMs === 0 ? target : 0));
  const frameRef = useRef<number | null>(null);

  useEffect(() => {
    if (totalMs === 0) {
      setValue(target);
      return;
    }

    let cancelled = false;
    const startedAt = performance.now();
    setValue(0);

    const step = (now: number): void => {
      if (cancelled) return;
      const t = Math.min(1, (now - startedAt) / totalMs);
      setValue(Math.round(target * easeOut(t)));
      if (t < 1) frameRef.current = requestAnimationFrame(step);
    };
    frameRef.current = requestAnimationFrame(step);

    return () => {
      cancelled = true;
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    };
  }, [target, totalMs]);

  return value;
}
