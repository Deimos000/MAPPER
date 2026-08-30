/**
 * The front door.
 *
 * ## The one-tap rule
 *
 * A returning player who wants a quick round must not have to walk a wizard.
 * So the Play button lives in a bar pinned to the bottom of the viewport: it
 * is on screen the moment the app opens, it is on screen after the player has
 * scrolled to the bottom of the settings, and on a phone it is where the thumb
 * already is. Everything above it is optional. The setup form remembers what
 * was played last time (`useSetupState`), so "one tap" means the match they
 * actually want, not the match we guessed.
 *
 * The bar carries the live summary as well as the button, because a commit
 * control should say what it is committing to — "6 rounds · 2 border, 2
 * country, 2 river · medium" sits directly above the thing that starts it.
 *
 * ## Why the share code is generated here and not on demand
 *
 * The code IS the configuration. Rendering it live, next to the controls that
 * change it, is what teaches the player that the two are the same thing — and
 * it means there is no "generate code" button whose output can be stale
 * against the form above it.
 *
 * ## Why starting a match round-trips through the code
 *
 * `startMatch` is handed `decodeMatchCode(encodeMatchCode(config))` rather than
 * `config`. That looks redundant and is not: it guarantees the host plays
 * exactly the match the code describes, so anything the encoder normalises,
 * truncates or rounds happens to BOTH players or NEITHER. Without it the one
 * person who cannot verify the share promise is the person who made the code.
 * If the round trip fails for any reason the raw config is used — a code that
 * cannot be made is a reason to lose sharing, not a reason to refuse to play.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Divider from '@mui/material/Divider';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import PlayArrowRounded from '@mui/icons-material/PlayArrowRounded';

import type { MatchConfig } from '@/game/match';
import { decodeMatchCode, encodeMatchCode } from '@/game/share';
import type { SessionStats } from '@/game/types';
import { ChoiceChips } from '@/ui/components/ChoiceChips';
import { JoinCodePanel } from '@/ui/components/JoinCodePanel';
import { MatchSetup } from '@/ui/components/MatchSetup';
import { ShareCodeCard } from '@/ui/components/ShareCodeCard';
import { StatsSummary } from '@/ui/components/StatsSummary';
import { useColorModeControl } from './colorMode';
import type { ColorModePreference } from './colorMode';
import { describeConfig, newSeed, toMatchConfig, type SetupState } from './matchSetup';
import { useSetupState } from './useSetupState';

const COLOR_OPTIONS: ReadonlyArray<{ value: ColorModePreference; label: string }> = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
];

/** Height reserved for the pinned Play bar, so nothing scrolls under it. */
const PLAY_BAR_HEIGHT = 116;

/**
 * The config the current form describes, with a seed held steady.
 *
 * The seed must not change while the player fiddles with the chips — the share
 * code would flicker and a code already sent to a friend would stop matching
 * what Play does. It is refreshed only when a match actually starts.
 */
function useConfig(setup: SetupState): { config: MatchConfig; nextSeed: () => void } {
  const [seed, setSeed] = useState(newSeed);
  const config = useMemo(() => toMatchConfig(setup, seed), [setup, seed]);
  return {
    config,
    nextSeed: () => {
      setSeed(newSeed());
    },
  };
}

export interface HomeScreenProps {
  stats: SessionStats;
  /** False while the geodata is still loading; Play waits rather than failing. */
  ready: boolean;
  onStart: (config: MatchConfig) => void;
  onShowIntro: () => void;
  onResetSession: () => void;
}

export function HomeScreen({
  stats,
  ready,
  onStart,
  onShowIntro,
  onResetSession,
}: HomeScreenProps) {
  const { setup, update } = useSetupState();
  const { config, nextSeed } = useConfig(setup);
  const colorMode = useColorModeControl();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const headingRef = useRef<HTMLHeadingElement | null>(null);

  // Coming back from a match must land the player at the top of this screen
  // with focus on it, not wherever the results screen's last button was.
  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, []);

  const summary = describeConfig(config);

  /** See the module docblock: the host plays the code, not the config. */
  const start = (chosen: MatchConfig): void => {
    let toPlay = chosen;
    try {
      const decoded = decodeMatchCode(encodeMatchCode(chosen));
      if (decoded.ok) toPlay = decoded.config;
    } catch {
      // An unencodable config is still a playable one.
    }
    nextSeed();
    onStart(toPlay);
  };

  let shareCode: string | null;
  try {
    shareCode = encodeMatchCode(config);
  } catch {
    shareCode = null;
  }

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
          pb: `calc(env(safe-area-inset-bottom, 0px) + ${PLAY_BAR_HEIGHT}px)`,
        }}
      >
        <Box sx={{ mb: 3 }}>
          <Typography
            ref={headingRef}
            tabIndex={-1}
            variant="displaySmall"
            component="h1"
            sx={{ outline: 'none' }}
          >
            Cartographer
          </Typography>
          <Typography variant="bodyLarge" sx={{ color: 'text.secondary', mt: 0.5 }}>
            Draw the border, the country or the river the map is missing. Scored in kilometres,
            not pixels.
          </Typography>
        </Box>

        <Paper
          elevation={1}
          sx={{
            borderRadius: '28px',
            p: { xs: 2, sm: 3 },
            bgcolor: (theme) => theme.m3.color.surfaceContainerLow,
          }}
        >
          <MatchSetup
            setup={setup}
            onChange={update}
            detailsOpen={detailsOpen}
            onDetailsOpenChange={setDetailsOpen}
          />
        </Paper>

        <Box sx={{ mt: 3, display: 'flex', flexDirection: 'column', gap: 3 }}>
          <Box>
            <Typography variant="titleMedium" component="h2" sx={{ mb: 1.5 }}>
              Play with a friend
            </Typography>
            <Typography variant="bodyMedium" sx={{ color: 'text.secondary', mb: 2 }}>
              A code is the whole match — the format, the modes and the exact rounds. Whoever
              plays it gets the identical geography.
            </Typography>
            {shareCode !== null ? (
              <ShareCodeCard code={shareCode} title="Your code for the match above" />
            ) : (
              <Typography variant="bodyMedium" sx={{ color: 'error.main' }}>
                This match cannot be turned into a code.
              </Typography>
            )}
          </Box>

          <JoinCodePanel ready={ready} onPlay={onStart} />

          <Divider />

          <Box>
            <Typography variant="titleMedium" component="h2" sx={{ mb: 1.5 }}>
              This session
            </Typography>
            <StatsSummary stats={stats} />
            {stats.played > 0 && (
              <Button variant="text" size="small" onClick={onResetSession} sx={{ mt: 1.5, ml: -1 }}>
                Reset session
              </Button>
            )}
          </Box>

          <Divider />

          <ChoiceChips
            label="Appearance"
            options={COLOR_OPTIONS}
            value={colorMode.preference}
            onChange={colorMode.setPreference}
          />

          <Button variant="text" onClick={onShowIntro} sx={{ alignSelf: 'flex-start', ml: -1 }}>
            How to play
          </Button>
        </Box>
      </Box>

      <Box
        sx={{
          position: 'fixed',
          left: 0,
          right: 0,
          bottom: 0,
          // Opaque, not translucent: the settings scroll underneath it and a
          // frosted bar over chips is unreadable at 360 px.
          bgcolor: (theme) => theme.m3.color.surfaceContainer,
          borderTop: 1,
          borderColor: 'divider',
          px: { xs: 2, sm: 3 },
          pt: 1.5,
          pb: 'calc(env(safe-area-inset-bottom, 0px) + 12px)',
        }}
      >
        <Box sx={{ maxWidth: 680 - 48, mx: 'auto' }}>
          <Typography
            role="status"
            aria-live="polite"
            variant="labelLarge"
            component="p"
            sx={{ color: 'text.secondary', mb: 1, textAlign: 'center' }}
          >
            {summary}
          </Typography>
          <Button
            variant="contained"
            disableElevation
            fullWidth
            disabled={!ready}
            startIcon={<PlayArrowRounded />}
            onClick={() => {
              start(config);
            }}
            sx={{ borderRadius: '20px', py: 1.5 }}
          >
            {ready ? 'Play' : 'Loading the world…'}
          </Button>
        </Box>
      </Box>
    </Box>
  );
}
