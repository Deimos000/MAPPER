/**
 * The in-play sheet: how you are doing, how the app should look, and how the
 * game works.
 *
 * ## What is deliberately NOT here any more
 *
 * Mode and difficulty. They used to live in this sheet because a session was
 * an unstructured stream of rounds and changing them mid-stream was
 * meaningful. A match has a `MatchConfig`, and that config is what produced
 * the share code the player may already have sent to a friend — so letting
 * them switch to "rivers, hard" halfway through would either be ignored (a
 * control that does nothing) or would quietly desynchronise two people playing
 * the same code. Both are worse than choosing before you start. Configuration
 * belongs to the home screen; this sheet is what you can safely change without
 * changing the match.
 *
 * It IS modal (an MUI Drawer): unlike the reveal, nothing here is about the map
 * behind it, and a modal drawer brings a focus trap, Escape-to-close and scroll
 * locking that would otherwise be hand-built and hand-built worse.
 */

import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Divider from '@mui/material/Divider';
import Drawer from '@mui/material/Drawer';
import IconButton from '@mui/material/IconButton';
import Typography from '@mui/material/Typography';
import CloseRounded from '@mui/icons-material/CloseRounded';
import useMediaQuery from '@mui/material/useMediaQuery';

import type { SessionStats } from '@/game/types';
import type { ColorModePreference } from '@/ui/app/colorMode';
import { ChoiceChips } from './ChoiceChips';
import type { Choice } from './ChoiceChips';
import { StatsSummary } from './StatsSummary';

const COLOR_OPTIONS: ReadonlyArray<Choice<ColorModePreference>> = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
];

export interface OptionsSheetProps {
  open: boolean;
  onClose: () => void;
  colorMode: ColorModePreference;
  onColorModeChange: (mode: ColorModePreference) => void;
  stats: SessionStats;
  onShowIntro: () => void;
  /** Leave the match and go back to the menu. */
  onQuitMatch: () => void;
  /** What is being played, e.g. "6 rounds · 2 border… · medium". */
  matchSummary?: string;
}

export function OptionsSheet({
  open,
  onClose,
  colorMode,
  onColorModeChange,
  stats,
  onShowIntro,
  onQuitMatch,
  matchSummary,
}: OptionsSheetProps) {
  // Matches the reveal sheet's rule, so the two never disagree about which
  // edge of the screen a sheet comes from.
  const wide = useMediaQuery('(min-width:900px)');

  return (
    <Drawer
      anchor={wide ? 'right' : 'bottom'}
      open={open}
      onClose={onClose}
      slotProps={{
        paper: {
          sx: {
            borderRadius: wide ? '28px 0 0 28px' : '28px 28px 0 0',
            width: wide ? 400 : 'auto',
            maxHeight: wide ? '100%' : '88dvh',
            pb: wide ? 0 : 'calc(env(safe-area-inset-bottom, 0px) + 8px)',
          },
        },
      }}
    >
      <Box sx={{ px: 3, pt: 2.5, pb: 3 }}>
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            mb: 2,
          }}
        >
          <Typography variant="headlineSmall" component="h2">
            Options
          </Typography>
          <IconButton aria-label="Close options" onClick={onClose} edge="end">
            <CloseRounded />
          </IconButton>
        </Box>

        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          {matchSummary !== undefined && (
            <Box>
              <Typography variant="labelLarge" component="h3" sx={{ color: 'text.secondary' }}>
                Playing
              </Typography>
              <Typography variant="bodyLarge" sx={{ mt: 0.5 }}>
                {matchSummary}
              </Typography>
            </Box>
          )}

          <Box>
            <Typography
              variant="labelLarge"
              component="h3"
              sx={{ color: 'text.secondary', mb: 1.5 }}
            >
              This session
            </Typography>
            <StatsSummary stats={stats} />
          </Box>

          <Divider />

          <ChoiceChips
            label="Appearance"
            options={COLOR_OPTIONS}
            value={colorMode}
            onChange={onColorModeChange}
          />

          <Divider />

          <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
            <Button variant="text" onClick={onShowIntro} sx={{ ml: -1 }}>
              How to play
            </Button>
            <Button variant="text" color="error" onClick={onQuitMatch} sx={{ ml: -1 }}>
              Quit match
            </Button>
          </Box>
        </Box>
      </Box>
    </Drawer>
  );
}
