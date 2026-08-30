/**
 * How the match went, and the three ways out of it.
 *
 * ## Rematch is the point of the seed
 *
 * "Play again" here keeps `config.seed` untouched, which means the identical
 * sequence of rounds. That is not a nicety: it is the only way a player can
 * tell whether they got better, and it is what a friend playing the shared
 * code is doing anyway. "New match" reseeds. The two are separate buttons with
 * separate labels because getting them the wrong way round would silently
 * destroy the comparison the player came here for.
 *
 * ## Why the code is on this screen too
 *
 * The moment a player most wants to send a match to someone is straight after
 * playing it — "try this, I got 74". Making them go home and rebuild the same
 * configuration to get the code back would mean nobody ever does it.
 *
 * ## Survival leads with rounds, not points
 *
 * SPEC 4.1: the score that matters is rounds survived, then total score, so
 * that figure comes first and the points follow.
 *
 * "Survived" means the rounds the player came out of with health left — the
 * one that killed them was played, not survived. That has to match what the
 * HUD was saying a moment earlier ("Round 2 · 1 survived"), because the player
 * watched that number all match and a results screen that adds one to it looks
 * like a bug in the thing being celebrated. Rounds played is shown next to it
 * so nothing is hidden, and the fatal row is marked, because a column of
 * scores with no indication of which one ended the run is a puzzle rather than
 * a result.
 */

import { useEffect, useRef } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Divider from '@mui/material/Divider';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import HomeRounded from '@mui/icons-material/HomeRounded';
import ReplayRounded from '@mui/icons-material/ReplayRounded';
import AutoAwesomeRounded from '@mui/icons-material/AutoAwesomeRounded';

import { matchTotalScore, type MatchConfig, type MatchState } from '@/game/match';
import { encodeMatchCode } from '@/game/share';
import { useMapPalette } from '@/ui/theme';
import { Notice } from '@/ui/components/Notice';
import { ShareCodeCard } from '@/ui/components/ShareCodeCard';
import { describeConfig, MODE_LABELS, newSeed } from './matchSetup';
import { scoreColorFrom } from './scoreColor';
import { useCountUp } from './useCountUp';

export interface ResultsScreenProps {
  match: MatchState;
  /** Same config, same seed: the identical rounds again. */
  onRematch: (config: MatchConfig) => void;
  /** Same setup, fresh seed. */
  onNewMatch: (config: MatchConfig) => void;
  onHome: () => void;
}

function Figure({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <Box>
      <Typography
        variant="headlineMedium"
        component="p"
        sx={{ lineHeight: 1.1, color, fontVariantNumeric: 'tabular-nums' }}
      >
        {value}
      </Typography>
      <Typography variant="labelSmall" component="p" sx={{ color: 'text.secondary' }}>
        {label}
      </Typography>
    </Box>
  );
}

export function ResultsScreen({ match, onRematch, onNewMatch, onHome }: ResultsScreenProps) {
  const palette = useMapPalette();
  const headingRef = useRef<HTMLHeadingElement | null>(null);

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, []);

  const { results, config } = match;
  const died = match.status === 'dead';
  const survival = config.format === 'survival';

  const played = results.length;
  // `matchTotalScore` rather than a local reduce: the match lane already owns
  // this arithmetic, and two implementations of "the total" is one too many.
  const total = matchTotalScore(match);
  const best = results.reduce((max, result) => Math.max(max, result.attempt.grade.score), 0);
  const mean = played === 0 ? 0 : Math.round(total / played);
  const survived = results.filter(
    (result) => result.hpAfter === null || result.hpAfter > 0,
  ).length;
  const notices = match.notices ?? [];

  // The headline number climbs for the same reason a round's score does — and
  // `useCountUp` returns the target immediately under reduced motion.
  const shownTotal = useCountUp(total);

  let shareCode: string | null;
  try {
    shareCode = encodeMatchCode(config);
  } catch {
    shareCode = null;
  }

  const heading = died ? 'Out of health' : played === 0 ? 'Match ended' : 'Match complete';

  return (
    <Box
      sx={{
        position: 'fixed',
        inset: 0,
        overflowY: 'auto',
        overflowX: 'hidden',
        overscrollBehaviorY: 'contain',
        bgcolor: 'background.default',
      }}
    >
      <Box
        sx={{
          maxWidth: 680,
          mx: 'auto',
          px: { xs: 2, sm: 3 },
          pt: 'calc(env(safe-area-inset-top, 0px) + 32px)',
          pb: 'calc(env(safe-area-inset-bottom, 0px) + 32px)',
        }}
      >
        <Typography
          ref={headingRef}
          tabIndex={-1}
          variant="displaySmall"
          component="h1"
          sx={{ outline: 'none' }}
        >
          {heading}
        </Typography>
        <Typography variant="bodyLarge" sx={{ color: 'text.secondary', mt: 0.5 }}>
          {describeConfig(config)}
        </Typography>

        {notices.length > 0 && (
          <Box sx={{ mt: 2 }}>
            <Notice tone="caution" title="This match was not quite what was asked for">
              {notices.join(' ')}
            </Notice>
          </Box>
        )}

        <Paper
          elevation={1}
          sx={{
            borderRadius: '28px',
            p: { xs: 2, sm: 3 },
            mt: 3,
            bgcolor: (theme) => theme.m3.color.surfaceContainerLow,
          }}
        >
          <Box
            sx={{
              display: 'grid',
              gridTemplateColumns: { xs: 'repeat(2, 1fr)', sm: 'repeat(4, 1fr)' },
              gap: 2,
            }}
          >
            {/* Survival is scored on rounds survived first (SPEC 4.1), so
                that is the figure that leads. */}
            {survival && <Figure label="Rounds survived" value={`${survived}`} />}
            <Figure label={survival ? 'Rounds played' : 'Rounds'} value={`${played}`} />
            <Figure label="Total score" value={`${shownTotal}`} />
            <Figure label="Average" value={`${mean}`} color={scoreColorFrom(palette, mean)} />
            {!survival && <Figure label="Best round" value={`${best}`} />}
          </Box>

          {/* One sentence for a screen reader, rather than four unlabelled
              numbers read in grid order. */}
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
            {survival
              ? `${heading}. ${survived} rounds survived out of ${played} played, ` +
                `${total} points in total, average ${mean}.`
              : `${heading}. ${played} rounds, ${total} points in total, average ${mean}.`}
          </Box>

          <Divider sx={{ my: 2.5 }} />

          {played === 0 ? (
            <Typography variant="bodyMedium" sx={{ color: 'text.secondary' }}>
              No rounds were scored in this match.
            </Typography>
          ) : (
            <Box component="ol" sx={{ listStyle: 'none', m: 0, p: 0 }}>
              {results.map((result, index) => {
                const score = result.attempt.grade.score;
                const fatal = survival && result.hpAfter !== null && result.hpAfter <= 0;
                return (
                  <Box
                    key={`${result.round.id}-${index}`}
                    component="li"
                    sx={{
                      display: 'flex',
                      alignItems: 'baseline',
                      gap: 1.5,
                      py: 1,
                      borderBottom: index === results.length - 1 ? 0 : 1,
                      borderColor: 'divider',
                    }}
                  >
                    <Typography
                      variant="labelSmall"
                      sx={{
                        color: 'text.secondary',
                        width: 20,
                        flexShrink: 0,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {index + 1}
                    </Typography>
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                      <Typography variant="bodyLarge" sx={{ wordBreak: 'break-word' }}>
                        {result.round.prompt.subject}
                      </Typography>
                      <Typography variant="labelSmall" sx={{ color: 'text.secondary' }}>
                        {fatal
                          ? `${MODE_LABELS[result.round.mode]} · this one finished you`
                          : survival && result.hpAfter !== null
                            ? `${MODE_LABELS[result.round.mode]} · ${result.hpAfter} HP left`
                            : MODE_LABELS[result.round.mode]}
                      </Typography>
                    </Box>
                    <Typography
                      variant="titleMedium"
                      sx={{
                        color: scoreColorFrom(palette, score),
                        fontVariantNumeric: 'tabular-nums',
                        flexShrink: 0,
                      }}
                    >
                      {score}
                    </Typography>
                  </Box>
                );
              })}
            </Box>
          )}
        </Paper>

        <Box
          sx={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 1,
            mt: 3,
          }}
        >
          <Button
            variant="contained"
            disableElevation
            startIcon={<ReplayRounded />}
            onClick={() => {
              onRematch(config);
            }}
            sx={{ borderRadius: '20px', py: 1.25, flex: '1 1 200px' }}
          >
            Play the same rounds
          </Button>
          <Button
            variant="outlined"
            startIcon={<AutoAwesomeRounded />}
            onClick={() => {
              onNewMatch({ ...config, seed: newSeed() });
            }}
            sx={{ borderRadius: '20px', py: 1.25, flex: '1 1 160px' }}
          >
            New match
          </Button>
          <Button
            variant="text"
            startIcon={<HomeRounded />}
            onClick={onHome}
            sx={{ borderRadius: '20px', py: 1.25 }}
          >
            Menu
          </Button>
        </Box>

        {shareCode !== null && (
          <Box sx={{ mt: 3 }}>
            <ShareCodeCard
              code={shareCode}
              title="Challenge someone to this exact match"
              helper="They will get these same rounds, in this order."
            />
          </Box>
        )}
      </Box>
    </Box>
  );
}
