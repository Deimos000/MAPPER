/**
 * Where you are in the match: the round counter, and — the whole feel of
 * survival — the health bar.
 *
 * ## The damage animation is the mode
 *
 * Survival's rule is one line ("each round costs 100 minus your score"), and a
 * player who only ever sees the resulting number has to do the subtraction
 * themselves to understand what a mediocre round cost them. Showing `-15`
 * leaving the bar as the bar drains makes the rule visible once, and after
 * that the player *feels* the difference between an 85 and a 70 without ever
 * reading the rule again. That is why this is not a plain number.
 *
 * The bar animates via a CSS `width` transition on a token duration, so
 * `prefers-reduced-motion` is handled by the theme collapsing that duration to
 * 1 ms — the damage still shows, it simply does not travel. The floating `-15`
 * likewise stops floating and just appears: `motion.reduced` is checked for
 * that one, because a 1 ms flight is worse than none.
 *
 * ## Why the previous HP lives in a ref
 *
 * The damage figure is the DIFFERENCE between two renders, and the store only
 * ever holds the current value. Deriving it from `match.results` instead would
 * work for a normal round and break on a retry, which rewrites history.
 *
 * ## Layout stability
 *
 * The counter and the bar occupy the same pill whichever format is running, and
 * the pill's height does not depend on whether damage is being shown — the
 * badge is absolutely positioned. Nothing below it moves when a round lands.
 */

import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import FavoriteRounded from '@mui/icons-material/FavoriteRounded';

import type { MatchState } from '@/game/match';
import { useMapPalette } from '@/ui/theme';
import { useMotion } from '@/ui/app/motion';

/** How long the `-15` stays up. Long enough to read, short enough not to nag. */
export const DAMAGE_MS = 1800;

/** Bar colour thresholds, as a fraction of starting health. */
const HP_HEALTHY = 0.5;
const HP_HURT = 0.25;

export interface MatchHudProps {
  match: MatchState;
  /**
   * Which round is ON SCREEN, 0-based. Defaults to `match.index`.
   *
   * The two are not the same during a reveal: `advanceMatch` increments the
   * index the moment a round is graded, so by the time the score sheet is up
   * the match has already moved on. A counter that read "Round 6 of 6" while
   * the player was still looking at round five's answer would be lying about
   * the thing it exists to say, so the play surface tells the HUD which round
   * the map is showing rather than letting it guess.
   */
  roundIndex?: number;
}

function roundLabel(match: MatchState, index: number): string {
  const current = index + 1;
  if (match.total !== null) return `Round ${current} of ${match.total}`;
  if (match.config.format === 'survival') {
    // `index`, not `results.length`: while the reveal of round one is up the
    // match already holds one result, and "Round 1 · 1 survived" is nonsense.
    // Everything before the round on screen is, by definition, survived.
    return index === 0 ? 'Round 1' : `Round ${current} · ${index} survived`;
  }
  return `Round ${current}`;
}

export function MatchHud({ match, roundIndex = match.index }: MatchHudProps) {
  const motion = useMotion();
  const palette = useMapPalette();

  const hp = match.hp;
  const max = match.config.startingHp;
  const [damage, setDamage] = useState<number | null>(null);
  const previousHpRef = useRef<number | null>(hp);

  useEffect(() => {
    const previous = previousHpRef.current;
    previousHpRef.current = hp;
    if (hp === null || previous === null) return;
    if (hp >= previous) {
      // A rematch or a retry put health back. Nothing was lost, so nothing to
      // report — and a stale `-15` next to a full bar would be a lie.
      setDamage(null);
      return;
    }
    setDamage(previous - hp);
    const timer = setTimeout(() => {
      setDamage(null);
    }, DAMAGE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [hp]);

  const survival = hp !== null && max > 0;
  const fraction = survival ? Math.max(0, Math.min(1, hp / max)) : 0;
  const barColor =
    fraction > HP_HEALTHY
      ? palette.scoreGood
      : fraction > HP_HURT
        ? palette.scoreMid
        : palette.scoreBad;

  return (
    <Paper
      elevation={2}
      component="section"
      aria-label="Match progress"
      sx={{
        borderRadius: '20px',
        px: 2,
        py: survival ? 1 : 0.75,
        pointerEvents: 'auto',
        userSelect: 'none',
        minWidth: 0,
        // Anchors the damage badge, which floats OUT of the pill.
        position: 'relative',
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2 }}>
        <Typography variant="labelLarge" component="p" sx={{ color: 'text.secondary' }}>
          {roundLabel(match, roundIndex)}
        </Typography>
        {survival && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexShrink: 0 }}>
            <FavoriteRounded sx={{ fontSize: 16, color: barColor }} aria-hidden />
            <Typography
              variant="labelLarge"
              component="p"
              sx={{ fontVariantNumeric: 'tabular-nums' }}
            >
              {`${Math.max(0, hp)} / ${max}`}
            </Typography>
          </Box>
        )}
      </Box>

      {survival && (
        <Box sx={{ position: 'relative', mt: 0.75 }}>
          <Box
            // Presentational: the numeric value is already stated above and
            // announced in the live region, so a progressbar role here would
            // make a screen reader say the same thing three times.
            aria-hidden
            sx={{
              height: 8,
              borderRadius: 4,
              overflow: 'hidden',
              bgcolor: (theme) => theme.m3.color.surfaceContainerHighest,
            }}
          >
            <Box
              sx={{
                height: '100%',
                width: `${fraction * 100}%`,
                bgcolor: barColor,
                borderRadius: 4,
                transition: motion.transition(['width', 'background-color'], 'long2'),
              }}
            />
          </Box>

        </Box>
      )}

      {/*
        The damage figure falls OUT of the pill rather than floating up inside
        it: there is nothing but map below, whereas above it the numbers would
        land on top of the "36 / 100" readout they are explaining.
      */}
      {survival && damage !== null && (
        <Typography
          variant="titleMedium"
          component="span"
          aria-hidden
          sx={{
            position: 'absolute',
            right: 16,
            top: '100%',
            color: palette.scoreBad,
            fontVariantNumeric: 'tabular-nums',
            pointerEvents: 'none',
            textShadow: (theme) => `0 1px 3px ${theme.m3.color.surface}`,
            animation: motion.reduced
              ? 'none'
              : `hp-damage ${DAMAGE_MS}ms ${motion.easing.emphasizedDecelerate} forwards`,
            '@keyframes hp-damage': {
              '0%': { transform: 'translateY(-8px)', opacity: 0 },
              '15%': { transform: 'translateY(0)', opacity: 1 },
              '70%': { transform: 'translateY(6px)', opacity: 1 },
              '100%': { transform: 'translateY(14px)', opacity: 0 },
            },
          }}
        >
          {`-${damage}`}
        </Typography>
      )}

      {/* The bar is a picture; this is the same information as a sentence. */}
      <Box
        role="status"
        aria-live="polite"
        sx={{
          position: 'absolute',
          width: 1,
          height: 1,
          overflow: 'hidden',
          clip: 'rect(0 0 0 0)',
          whiteSpace: 'nowrap',
        }}
      >
        {survival && damage !== null ? `Lost ${damage} health. ${Math.max(0, hp)} left.` : ''}
      </Box>
    </Paper>
  );
}
