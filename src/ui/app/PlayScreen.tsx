/**
 * The play surface — which is, deliberately, the whole screen.
 *
 * ## The layout rule
 *
 * The map is full-bleed and everything else floats over it in a single
 * absolutely-positioned column: prompt and match HUD at the top, actions at
 * the bottom, the middle left entirely alone.
 * Nothing here participates in document flow, so chrome appearing or
 * disappearing (the reveal sheet, the dismissed-score bar, the damage badge)
 * cannot move the map by a pixel — the two lines being compared stay exactly
 * where the player last looked at them.
 *
 * `pointerEvents: 'none'` on the overlay column with `'auto'` re-enabled on the
 * individual surfaces is what makes the map drawable everywhere the chrome is
 * not literally sitting.
 *
 * ## Why the chrome fades while drawing
 *
 * A stroke is a continuous gesture the player is watching closely. Chrome at
 * full contrast during it competes with the ink for attention and, worse,
 * makes the drawable region feel smaller than it is. Dropping the chrome to a
 * whisper for the duration costs nothing (nobody reads the prompt while their
 * finger is down) and hands the screen to the drawing.
 *
 * ## Zoom is the map's own
 *
 * `MapStage` draws the +/-/reset cluster itself, against its own camera and in
 * the map palette, and disables it while a stroke is in progress (SPEC 4.4
 * locks the camera mid-stroke). A second cluster up here driving the same
 * imperative handle would be two controls for one camera that can disagree
 * about the current zoom — so this screen leaves `zoomControls` at its
 * default and does not shadow the camera's state at all.
 *
 * ## Why the stroke is parked rather than graded on pen-up
 *
 * `MapStage` reports a finished stroke; this screen keeps it and returns the
 * store to `ready` rather than to `grading`. Submitting is a separate,
 * deliberate act, which is what makes Undo and Clear meaningful — a game that
 * graded the instant you lifted your finger would punish a slip of the hand
 * with a permanent score.
 *
 * ## No Skip, no Try again
 *
 * Both are no-ops inside an active match and the store says so explicitly: a
 * skipped slot would leave the match's `results.length` and `index`
 * permanently out of step, and replaying a round whose answer is on screen
 * produces a score no friend playing the same code can be compared against.
 * Rendering either as a live button would give the player a control that does
 * nothing, so neither is rendered — `Quit match` is the way out, and it is the
 * only one.
 *
 * ## Leaving a match is a two-step
 *
 * The quit control is the only button on this screen that destroys something
 * the player cannot get back (a match in progress; on a shared code, the run
 * their friend is comparing against). It sits top-left, mirroring Options, and
 * it asks first.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import IconButton from '@mui/material/IconButton';
import Paper from '@mui/material/Paper';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import TuneRounded from '@mui/icons-material/TuneRounded';
import CloseRounded from '@mui/icons-material/CloseRounded';
import ArrowForwardRounded from '@mui/icons-material/ArrowForwardRounded';

import type { DrawnStroke } from '@/geo/types';
import type { Round, RoundPhase } from '@/game/types';
import type { MatchState } from '@/game/match';
import { useGameStore } from '@/game/store';
import { MapStage } from '@/ui/map';
import type { MapStageHandle } from '@/ui/map';
import { ActionBar } from '@/ui/components/ActionBar';
import { MatchHud } from '@/ui/components/MatchHud';
import { Notice } from '@/ui/components/Notice';
import { OptionsSheet } from '@/ui/components/OptionsSheet';
import { PromptCard } from '@/ui/components/PromptCard';
import { REVEAL_PANEL_WIDTH, RevealSheet } from '@/ui/components/RevealSheet';
import { useColorModeControl } from './colorMode';
import { describeConfig } from './matchSetup';
import { useMotion } from './motion';

/** How far the chrome recedes while a stroke is in progress. */
const DRAWING_OPACITY = 0.28;

export interface PlayScreenProps {
  round: Round;
  phase: RoundPhase;
  match: MatchState;
  /** Advance: the next round, or the results if this was the last one. */
  onNext: () => void;
  /** True when `onNext` ends the match rather than dealing another round. */
  lastRound: boolean;
  onQuitMatch: () => void;
  onShowIntro: () => void;
}

export function PlayScreen({
  round,
  phase,
  match,
  onNext,
  lastRound,
  onQuitMatch,
  onShowIntro,
}: PlayScreenProps) {
  const attempt = useGameStore((state) => state.attempt);
  const stats = useGameStore((state) => state.stats);
  const beginStroke = useGameStore((state) => state.beginStroke);
  const cancelStroke = useGameStore((state) => state.cancelStroke);
  const commitStroke = useGameStore((state) => state.commitStroke);

  const motion = useMotion();
  const colorMode = useColorModeControl();

  const stageRef = useRef<MapStageHandle | null>(null);
  /**
   * The stroke that Submit would send. The stage keeps exactly one finished
   * stroke — drawing again replaces it — so this is a single slot rather than
   * a stack, and `hasInk()` on the handle is the authority for whether it is
   * still there after an undo.
   */
  const strokeRef = useRef<DrawnStroke | null>(null);
  const [hasInk, setHasInk] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [quitOpen, setQuitOpen] = useState(false);
  const [scoreVisible, setScoreVisible] = useState(true);
  const [noticesDismissed, setNoticesDismissed] = useState(false);
  const showScoreRef = useRef<HTMLButtonElement | null>(null);

  const roundId = round.id;

  // A new round means a clean canvas. The stage very likely resets itself, but
  // this screen owns the stroke stack and must not carry the last round's
  // stroke into the next one's Submit button.
  useEffect(() => {
    strokeRef.current = null;
    setHasInk(false);
    stageRef.current?.clear();
  }, [roundId]);

  // Re-open the score every time a grade lands, including after a retry.
  useEffect(() => {
    if (phase === 'revealed') setScoreVisible(true);
  }, [phase]);

  // Dismissing the sheet destroys the element that had focus, which would drop
  // a keyboard player back to the top of the document. Hand focus to the
  // control that brings the sheet back.
  useEffect(() => {
    if (phase === 'revealed' && !scoreVisible) {
      showScoreRef.current?.focus({ preventScroll: true });
    }
  }, [phase, scoreVisible]);

  const handleBeginStroke = useCallback(() => {
    beginStroke();
  }, [beginStroke]);

  /**
   * The stage abandoned a stroke: the OS took the gesture, or the viewport
   * resized mid-stroke and the samples either side of it came from two
   * different cameras. Either way there is nothing to grade, and the store has
   * to leave 'drawing' or every control stays dead until the player draws
   * again.
   */
  const handleCancelStroke = useCallback(() => {
    cancelStroke();
  }, [cancelStroke]);

  const handleStrokeDone = useCallback(
    (stroke: DrawnStroke) => {
      strokeRef.current = stroke;
      setHasInk(true);
      // 'drawing' -> 'ready'. The ink is parked on the canvas; grading waits
      // for Submit.
      cancelStroke();
    },
    [cancelStroke],
  );

  const handleUndo = useCallback(() => {
    const stage = stageRef.current;
    stage?.undo();
    // The stage, not this component, decides what is left on the canvas. If it
    // says the ink is gone then there is nothing to submit, whatever this
    // component last saw come out of a stroke.
    const stillHasInk = stage?.hasInk() ?? false;
    if (!stillHasInk) strokeRef.current = null;
    setHasInk(stillHasInk);
  }, []);

  const handleClear = useCallback(() => {
    stageRef.current?.clear();
    strokeRef.current = null;
    setHasInk(false);
  }, []);

  const handleSubmit = useCallback(() => {
    const stroke = strokeRef.current;
    if (stroke === null) return;
    commitStroke(stroke);
  }, [commitStroke]);

  const handleNext = useCallback(() => {
    handleClear();
    onNext();
  }, [handleClear, onNext]);

  const drawing = phase === 'drawing';
  const grading = phase === 'grading';
  const revealed = phase === 'revealed';
  // Same rule the sheets use to pick an edge; see RevealSheet.
  const wide = useMediaQuery('(min-width:900px)');
  const panelOpen = revealed && attempt !== null && scoreVisible;
  const nextLabel = lastRound ? 'See results' : 'Next round';
  /**
   * The match's index advances at grading time, so while a reveal is up it
   * already points past the round on the map. If the last recorded result IS
   * this round, the map is showing the previous position.
   */
  const lastResult = match.results[match.results.length - 1];
  const graded = lastResult !== undefined && lastResult.round.id === round.id;
  const roundIndex = graded ? Math.max(0, match.index - 1) : match.index;
  const notices = match.notices ?? [];
  const showNotices = notices.length > 0 && !noticesDismissed && match.results.length === 0;

  return (
    <Box sx={{ position: 'fixed', inset: 0, overflow: 'hidden', bgcolor: 'background.default' }}>
      <MapStage
        ref={stageRef}
        round={round}
        phase={phase}
        attempt={attempt}
        onBeginStroke={handleBeginStroke}
        onCancelStroke={handleCancelStroke}
        onCommitStroke={handleStrokeDone}
      />

      <Box
        sx={{
          position: 'absolute',
          inset: 0,
          display: 'flex',
          flexDirection: 'column',
          // The overlay is a layout, not a surface: only its children take
          // pointer input, so the map is drawable everywhere between them.
          pointerEvents: 'none',
          // `pl`/`pr` rather than the `px` shorthand on purpose: a responsive
          // `px` emits its values inside a media block, which then wins over
          // any plain `pr` written after it however the object is ordered.
          pl: { xs: 1.5, sm: 2 },
          // The side panel is opaque and sits on the right. Without this the
          // prompt card would be centred on the whole viewport and half of it
          // would be behind the score.
          pr: panelOpen && wide ? `${REVEAL_PANEL_WIDTH + 32}px` : { xs: 1.5, sm: 2 },
          pt: 'calc(env(safe-area-inset-top, 0px) + 8px)',
          pb: 'calc(env(safe-area-inset-bottom, 0px) + 12px)',
          opacity: drawing ? DRAWING_OPACITY : 1,
          transition: motion.transition(['opacity', 'padding-right'], 'short4'),
        }}
      >
        <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
          <Tooltip title="Quit match">
            <IconButton
              aria-label="Quit match"
              onClick={() => {
                setQuitOpen(true);
              }}
              sx={{
                pointerEvents: 'auto',
                flexShrink: 0,
                bgcolor: 'background.paper',
                boxShadow: 3,
                '&:hover': { bgcolor: 'background.paper' },
              }}
            >
              <CloseRounded />
            </IconButton>
          </Tooltip>
          <Box
            sx={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 1,
              minWidth: 0,
            }}
          >
            <PromptCard prompt={round.prompt} sx={{ width: '100%', maxWidth: 480 }} />
            <Box sx={{ width: '100%', maxWidth: 480, display: 'flex', justifyContent: 'center' }}>
              <MatchHud match={match} roundIndex={roundIndex} />
            </Box>
            {/*
              The planner caps a quota the dataset cannot fill ("asked for 5
              rivers, only 3 exist"). The player agreed to a different match on
              the home screen, so they are told before they have played a
              round — not silently given a shorter one. It floats over the map,
              so showing and dismissing it moves nothing.
            */}
            {showNotices && (
              <Box sx={{ width: '100%', maxWidth: 480, pointerEvents: 'auto' }}>
                <Notice tone="caution" title="The match had to be adjusted">
                  {notices.join(' ')}
                  <Button
                    variant="text"
                    size="small"
                    color="inherit"
                    onClick={() => {
                      setNoticesDismissed(true);
                    }}
                    sx={{ ml: 1 }}
                  >
                    Got it
                  </Button>
                </Notice>
              </Box>
            )}
          </Box>
          <Tooltip title="Options">
            <IconButton
              aria-label="Options"
              onClick={() => {
                setOptionsOpen(true);
              }}
              sx={{
                pointerEvents: 'auto',
                flexShrink: 0,
                bgcolor: 'background.paper',
                boxShadow: 3,
                '&:hover': { bgcolor: 'background.paper' },
              }}
            >
              <TuneRounded />
            </IconButton>
          </Tooltip>
        </Box>

        {/* The middle belongs to the map. The zoom cluster lives inside the
            stage, below this overlay, so nothing is drawn here. */}
        <Box sx={{ flex: 1 }} />

        <Box sx={{ display: 'flex', justifyContent: 'center' }}>
          <Box sx={{ width: '100%', maxWidth: 560, pointerEvents: 'auto' }}>
            {revealed ? (
              // While the score sheet is up it carries the round's actions; the
              // bar only comes back if the player dismissed the sheet to look
              // at the map.
              !scoreVisible && (
                <Paper
                  elevation={3}
                  sx={{ borderRadius: '28px', p: 1, display: 'flex', gap: 1 }}
                >
                  <Button
                    ref={showScoreRef}
                    variant="outlined"
                    onClick={() => {
                      setScoreVisible(true);
                    }}
                    sx={{ borderRadius: '20px', py: 1.25 }}
                  >
                    Show score
                  </Button>
                  <Button
                    variant="contained"
                    disableElevation
                    endIcon={<ArrowForwardRounded />}
                    onClick={handleNext}
                    sx={{ flex: 1, borderRadius: '20px', py: 1.25 }}
                  >
                    {nextLabel}
                  </Button>
                </Paper>
              )
            ) : (
              <ActionBar
                hasInk={hasInk}
                busy={grading}
                onUndo={handleUndo}
                onClear={handleClear}
                onSubmit={handleSubmit}
              />
            )}
          </Box>
        </Box>
      </Box>

      {panelOpen && attempt !== null && (
        <RevealSheet
          grade={attempt.grade}
          reveal={round.reveal}
          onNext={handleNext}
          nextLabel={nextLabel}
          escapeEnabled={!optionsOpen && !quitOpen}
          onDismiss={() => {
            setScoreVisible(false);
          }}
        />
      )}

      <OptionsSheet
        open={optionsOpen}
        onClose={() => {
          setOptionsOpen(false);
        }}
        colorMode={colorMode.preference}
        onColorModeChange={colorMode.setPreference}
        stats={stats}
        matchSummary={describeConfig(match.config)}
        onQuitMatch={() => {
          setOptionsOpen(false);
          setQuitOpen(true);
        }}
        onShowIntro={() => {
          setOptionsOpen(false);
          onShowIntro();
        }}
      />

      <Dialog
        open={quitOpen}
        onClose={() => {
          setQuitOpen(false);
        }}
        maxWidth="xs"
        fullWidth
        aria-labelledby="quit-heading"
        slotProps={{ paper: { sx: { borderRadius: '28px', m: 2 } } }}
      >
        <Box sx={{ px: 3, py: 3 }}>
          <Typography id="quit-heading" variant="headlineSmall" component="h2">
            Leave this match?
          </Typography>
          <Typography variant="bodyMedium" sx={{ mt: 1, color: 'text.secondary' }}>
            The rounds you have played so far stay in your session average, but the match itself
            is gone.
          </Typography>
          <Box sx={{ display: 'flex', gap: 1, mt: 3, justifyContent: 'flex-end' }}>
            <Button
              variant="text"
              onClick={() => {
                setQuitOpen(false);
              }}
              sx={{ borderRadius: '20px' }}
            >
              Keep playing
            </Button>
            <Button
              variant="contained"
              disableElevation
              color="error"
              onClick={() => {
                setQuitOpen(false);
                onQuitMatch();
              }}
              sx={{ borderRadius: '20px' }}
            >
              Leave
            </Button>
          </Box>
        </Box>
      </Dialog>
    </Box>
  );
}
