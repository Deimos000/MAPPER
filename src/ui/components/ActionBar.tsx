/**
 * The floating bar the player actually operates: undo, clear, submit.
 *
 * Placed at the bottom because on a phone that is the only part of the screen
 * a thumb reaches without regripping — and because the player's hand is
 * already down there, having just drawn. The safe-area inset is added by the
 * caller, not here, so this component stays a plain piece of chrome.
 *
 * Submit is the one filled button on the screen. M3 reserves the filled style
 * for the single most important action of a surface, and if two things are
 * filled neither of them is emphasised.
 */

import Button from '@mui/material/Button';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import Paper from '@mui/material/Paper';
import Box from '@mui/material/Box';
import Tooltip from '@mui/material/Tooltip';
import CheckRounded from '@mui/icons-material/CheckRounded';
import DeleteOutlineRounded from '@mui/icons-material/DeleteOutlineRounded';
import SkipNextRounded from '@mui/icons-material/SkipNextRounded';
import UndoRounded from '@mui/icons-material/UndoRounded';
import type { SxProps, Theme } from '@mui/material/styles';

export interface ActionBarProps {
  /** False disables undo, clear and submit — there is nothing drawn yet. */
  hasInk: boolean;
  /** True while the grader is running: submit must not fire twice. */
  busy: boolean;
  onUndo: () => void;
  onClear: () => void;
  onSubmit: () => void;
  /**
   * Give up on this round. OMIT IT INSIDE A MATCH: the store refuses to skip
   * while a match is active (a skipped slot would leave `results.length` and
   * `index` disagreeing for the rest of the run), and a button that silently
   * does nothing is worse than no button.
   */
  onSkip?: () => void;
  sx?: SxProps<Theme>;
}

export function ActionBar({ hasInk, busy, onUndo, onClear, onSubmit, onSkip, sx }: ActionBarProps) {
  return (
    <Paper
      elevation={3}
      component="section"
      aria-label="Drawing actions"
      sx={[
        {
          borderRadius: '28px',
          px: 1,
          py: 1,
          display: 'flex',
          alignItems: 'center',
          gap: 0.5,
        },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25 }}>
        {/*
          Tooltips give the icon buttons a visible name for mouse users; the
          aria-label gives them one for everybody else.

          `describeChild` matters here. A disabled button does not fire the
          events a tooltip needs, so each one is wrapped in a span — and by
          default MUI would put its own `aria-label` on that span, leaving two
          elements in the tree carrying the same accessible name. Describing
          rather than labelling leaves exactly one name per control, which is
          the button's own.
        */}
        <Tooltip describeChild title="Undo last stroke">
          <span>
            <IconButton aria-label="Undo last stroke" onClick={onUndo} disabled={!hasInk || busy}>
              <UndoRounded />
            </IconButton>
          </span>
        </Tooltip>
        <Tooltip describeChild title="Clear drawing">
          <span>
            <IconButton aria-label="Clear drawing" onClick={onClear} disabled={!hasInk || busy}>
              <DeleteOutlineRounded />
            </IconButton>
          </span>
        </Tooltip>
        {onSkip !== undefined && (
          <Tooltip describeChild title="Skip this round">
            <span>
              <IconButton aria-label="Skip this round" onClick={onSkip} disabled={busy}>
                <SkipNextRounded />
              </IconButton>
            </span>
          </Tooltip>
        )}
      </Box>

      <Divider orientation="vertical" flexItem sx={{ mx: 0.5, my: 1 }} />

      <Button
        variant="contained"
        disableElevation
        startIcon={<CheckRounded />}
        onClick={onSubmit}
        disabled={!hasInk || busy}
        sx={{ flex: 1, borderRadius: '20px', py: 1.25 }}
      >
        {busy ? 'Scoring…' : 'Submit'}
      </Button>
    </Paper>
  );
}
