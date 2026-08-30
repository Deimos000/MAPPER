/**
 * The payoff surface: the score, the error, and what the thing actually was.
 *
 * ## Why this is not a modal
 *
 * The feedback in this game is not the number — it is the two lines on the
 * map, the player's stroke and the truth, sitting next to each other. A
 * full-screen dialog would hide the only part of the reveal that teaches
 * anything. So this is a non-modal sheet: it takes the bottom of a phone or a
 * floating column on a desktop, and the map stays visible and legible beside
 * it. Escape dismisses it entirely, leaving the comparison alone on screen.
 *
 * Because it is non-modal there is no focus trap, which is correct — the
 * player may want to tab back to the map controls. What it does do is take
 * focus when it opens (so a keyboard user is not left behind at the Submit
 * button that has just vanished) and announce the score in a live region (so a
 * screen-reader user gets the result without hunting for it).
 *
 * ## Why the score counts up
 *
 * A number that simply appears reads as a fact. A number that climbs reads as
 * a result. It costs one animation and it is the difference between the round
 * ending and the round paying off — and under `prefers-reduced-motion`
 * `useCountUp` returns the final value on the first frame, so nobody who has
 * asked for stillness gets a spinning odometer.
 */

import { useEffect, useRef } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import CloseRounded from '@mui/icons-material/CloseRounded';
import ReplayRounded from '@mui/icons-material/ReplayRounded';
import ArrowForwardRounded from '@mui/icons-material/ArrowForwardRounded';
import useMediaQuery from '@mui/material/useMediaQuery';

import type { Grade } from '@/geo/types';
import type { RoundReveal } from '@/game/types';
import { useCountUp } from '@/ui/app/useCountUp';
import { useMotion } from '@/ui/app/motion';
import { useScoreColor } from '@/ui/app/scoreColor';

export interface RevealSheetProps {
  grade: Grade;
  reveal: RoundReveal;
  onNext: () => void;
  /**
   * Redraw this round. OMIT IT INSIDE A MATCH: a match is a result two people
   * compare, so the store refuses to replay a round whose answer is already on
   * screen, and the button would silently do nothing.
   */
  onRetry?: () => void;
  /** Escape, or the close button: hide the sheet, keep the map comparison. */
  onDismiss: () => void;
  /**
   * False while another surface owns Escape (the options drawer). Without
   * this, one Escape would close the drawer AND hide the score behind it.
   */
  escapeEnabled?: boolean;
  /**
   * What the forward button says. The last round of a match does not lead to
   * another round, and a button labelled "Next round" that ends the match is a
   * button that lied.
   */
  nextLabel?: string;
}

/**
 * Width of the side panel, in px. Exported because the play surface has to
 * inset its own chrome by exactly this much when the panel is up — two
 * independent numbers would drift and the prompt card would end up half under
 * the score.
 */
export const REVEAL_PANEL_WIDTH = 380;

/** Round to a sensible number of digits: 3 km, but 0.4 km. */
function km(value: number): string {
  if (!Number.isFinite(value)) return '—';
  return value >= 10 ? `${Math.round(value)} km` : `${value.toFixed(1)} km`;
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="titleMedium" component="p" sx={{ lineHeight: 1.2 }}>
        {value}
      </Typography>
      <Typography variant="labelSmall" component="p" sx={{ color: 'text.secondary' }}>
        {label}
      </Typography>
    </Box>
  );
}

export function RevealSheet({
  grade,
  reveal,
  onNext,
  onRetry,
  onDismiss,
  escapeEnabled = true,
  nextLabel = 'Next round',
}: RevealSheetProps) {
  /**
   * Side panel only when there is genuinely room for one.
   *
   * The round's camera frames the feature in the middle of the canvas, so a
   * 380 px panel has to leave enough width that the middle is still on show:
   * below ~900 px it does not, and the panel would sit squarely on top of the
   * answer. Under that, the sheet takes the bottom and is capped so the map
   * keeps the larger half of the screen.
   */
  const wide = useMediaQuery('(min-width:900px)');
  const motion = useMotion();
  const scoreColor = useScoreColor(grade.score);
  const shown = useCountUp(grade.score);
  const panelRef = useRef<HTMLDivElement | null>(null);

  // Take focus once, on open. Without this a keyboard player is stranded on
  // the Submit button that has just been replaced by this sheet.
  useEffect(() => {
    panelRef.current?.focus({ preventScroll: true });
  }, []);

  // Escape listens at the window rather than on the panel: the sheet is
  // non-modal by design, so focus may legitimately be somewhere else entirely
  // (the options button, the map) when the player decides they have read
  // enough and wants the map to themselves.
  useEffect(() => {
    if (!escapeEnabled) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onDismiss();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onDismiss, escapeEnabled]);

  return (
    <Paper
      ref={panelRef}
      elevation={3}
      role="dialog"
      aria-modal={false}
      aria-labelledby="reveal-heading"
      tabIndex={-1}
      sx={{
        pointerEvents: 'auto',
        position: 'absolute',
        // A column with one scrolling child: the actions stay pinned to the
        // bottom edge. On a short window the facts list is longer than the
        // panel, and "Next round" scrolling out of sight would leave the
        // player looking for the way on.
        display: 'flex',
        flexDirection: 'column',
        ...(wide
          ? {
              top: 16,
              right: 16,
              // Height follows the content rather than the window. A panel
              // stretched to the full height with two buttons stranded halfway
              // up reads as a layout that broke, not as a card.
              maxHeight: 'calc(100% - 32px)',
              width: REVEAL_PANEL_WIDTH,
              borderRadius: '28px',
            }
          : {
              left: 0,
              right: 0,
              bottom: 0,
              // Never more than two thirds of the viewport: the map underneath
              // is half of the feedback and must stay on screen.
              maxHeight: 'min(55dvh, 440px)',
              borderRadius: '28px 28px 0 0',
              pb: 'calc(env(safe-area-inset-bottom, 0px) + 8px)',
            }),
        animation: motion.reduced
          ? 'none'
          : `${wide ? 'reveal-slide-x' : 'reveal-slide-y'} ${motion.duration.long2}ms ${motion.easing.emphasizedDecelerate}`,
        '@keyframes reveal-slide-y': {
          from: { transform: 'translateY(16px)', opacity: 0 },
          to: { transform: 'none', opacity: 1 },
        },
        '@keyframes reveal-slide-x': {
          from: { transform: 'translateX(16px)', opacity: 0 },
          to: { transform: 'none', opacity: 1 },
        },
      }}
    >
      <Box
        sx={{
          px: 3,
          pt: 2.5,
          pb: 1,
          minHeight: 0,
          overflowY: 'auto',
          overscrollBehavior: 'contain',
        }}
      >
        <Box
          sx={{
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: 1,
          }}
        >
          <Box sx={{ minWidth: 0 }}>
            <Typography
              variant="displaySmall"
              component="p"
              sx={{ color: scoreColor, lineHeight: 1, fontVariantNumeric: 'tabular-nums' }}
            >
              {shown}
              <Typography component="span" variant="titleMedium" sx={{ color: 'text.secondary' }}>
                {' / 100'}
              </Typography>
            </Typography>
            <Typography id="reveal-heading" variant="headlineSmall" component="h2" sx={{ mt: 0.5 }}>
              {grade.label}
            </Typography>
          </Box>
          <IconButton aria-label="Hide score and look at the map" onClick={onDismiss} edge="end">
            <CloseRounded />
          </IconButton>
        </Box>

        {/* One sentence, announced once, rather than making a screen-reader
            user walk the metrics to find out how they did. */}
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
          {`Scored ${grade.score} out of 100. ${grade.label}. Mean error ${km(
            grade.meanErrorKm,
          )}, ${Math.round(grade.coverage * 100)} percent of the route covered.`}
        </Box>

        <Box sx={{ display: 'flex', gap: 3, mt: 2.5 }}>
          <Metric label="Mean error" value={km(grade.meanErrorKm)} />
          <Metric label="Worst error" value={km(grade.maxErrorKm)} />
          <Metric label="Covered" value={`${Math.round(grade.coverage * 100)}%`} />
        </Box>

        <Box sx={{ mt: 3 }}>
          <Typography variant="titleMedium" component="h3">
            {reveal.title}
          </Typography>
          <Box
            component="ul"
            sx={{ display: 'flex', flexDirection: 'column', gap: 0.75, mt: 1, pl: 2.5, my: 0 }}
          >
            {reveal.facts.map((fact) => (
              <Typography
                key={fact}
                component="li"
                variant="bodyMedium"
                sx={{ color: 'text.secondary' }}
              >
                {fact}
              </Typography>
            ))}
          </Box>
        </Box>
      </Box>

      <Box sx={{ display: 'flex', gap: 1, px: 3, pt: 2, pb: 3, flexShrink: 0 }}>
          <Button
            variant="contained"
            disableElevation
            endIcon={<ArrowForwardRounded />}
            onClick={onNext}
            sx={{ flex: 1, borderRadius: '20px', py: 1.25 }}
          >
            {nextLabel}
          </Button>
          {onRetry !== undefined && (
            <Button
              variant="outlined"
              startIcon={<ReplayRounded />}
              onClick={onRetry}
              sx={{ borderRadius: '20px', py: 1.25 }}
            >
              Try again
            </Button>
          )}
      </Box>
    </Paper>
  );
}
