/**
 * "What are we playing?" — format, modes, difficulty, and the numbers behind
 * them.
 *
 * ## The shape of the decision
 *
 * There are two very different players in front of this panel. One wants a
 * quick round and should never see a number; one wants "5 rounds of rivers,
 * hard" and should be able to say exactly that. The panel is therefore laid
 * out as *three rows of chips the first player can ignore entirely*, with the
 * per-mode counts and the HP presets folded into a disclosure underneath.
 *
 * The disclosure is not hiding anything the first player needs: the summary
 * line spells out the numbers in words ("6 rounds · 2 border, 2 country, 2
 * river · medium"), so what the fold hides is the ability to CHANGE them, not
 * the ability to know them.
 *
 * The summary itself is NOT rendered here. It belongs to the Play button — the
 * thing it describes — and lives in the home screen's bar alongside it, as a
 * live region so that a screen-reader player who taps "Rivers" hears the match
 * go from four rounds to six instead of just "Rivers, pressed".
 *
 * ## No layout shift
 *
 * The detail block swaps its contents when the format changes — three
 * steppers for fixed, three HP chips for survival, a sentence for endless.
 * Those have different natural heights, and a panel that jumps when you tap
 * "Survival" reads as a glitch. `minHeight` on the block holds the tallest of
 * them, so the Play button below never moves.
 */

import Box from '@mui/material/Box';
import Collapse from '@mui/material/Collapse';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import AddRounded from '@mui/icons-material/AddRounded';
import RemoveRounded from '@mui/icons-material/RemoveRounded';
import ExpandMoreRounded from '@mui/icons-material/ExpandMoreRounded';

import { GAME_MODES, DIFFICULTIES, type Difficulty, type GameMode } from '@/game/types';
import type { MatchFormat } from '@/game/match';
import {
  DIFFICULTY_LABELS,
  FORMAT_BLURBS,
  FORMAT_LABELS,
  HP_CHOICES,
  MATCH_FORMATS,
  MAX_COUNT,
  MIN_COUNT,
  MODE_LABELS,
  setCount,
  toggleMode,
  type SetupState,
} from '@/ui/app/matchSetup';
import { ChoiceChips, MultiChoiceChips } from './ChoiceChips';
import type { Choice } from './ChoiceChips';

const FORMAT_OPTIONS: ReadonlyArray<Choice<MatchFormat>> = MATCH_FORMATS.map((format) => ({
  value: format,
  label: FORMAT_LABELS[format],
}));

const MODE_OPTIONS: ReadonlyArray<Choice<GameMode>> = GAME_MODES.map((mode) => ({
  value: mode,
  label: MODE_LABELS[mode],
}));

const DIFFICULTY_OPTIONS: ReadonlyArray<Choice<Difficulty>> = DIFFICULTIES.map((difficulty) => ({
  value: difficulty,
  label: DIFFICULTY_LABELS[difficulty],
}));

const HP_OPTIONS: ReadonlyArray<Choice<string>> = HP_CHOICES.map((hp) => ({
  value: `${hp}`,
  label: `${hp} HP`,
}));

/** Tall enough for three steppers, which is the tallest of the three panels. */
const DETAIL_MIN_HEIGHT = 168;

/**
 * What a decent human attempt scores, used only to turn an HP preset into a
 * number of rounds the player can picture.
 *
 * Not a guess: it is the middle of the grader's own "decent human" calibration
 * band after the wave-4 retune (SPEC 4.5 targets 84-91 for a 10 km attempt).
 * If the grader is ever recalibrated again this constant moves with it —
 * otherwise the estimate quietly becomes a lie, which is worse than no
 * estimate at all.
 */
const DECENT_SCORE = 85;

function Stepper({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2 }}>
      <Typography variant="bodyLarge" component="span" id={`count-${label}`}>
        {label}
      </Typography>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
        <IconButton
          size="small"
          aria-label={`One fewer ${label} round`}
          disabled={value <= MIN_COUNT}
          onClick={() => {
            onChange(value - 1);
          }}
        >
          <RemoveRounded fontSize="small" />
        </IconButton>
        {/*
          `aria-live` on the number itself rather than relying on the button's
          name: the count is what changed, and a tabular width keeps 9 -> 10
          from nudging the buttons sideways.
        */}
        <Typography
          variant="titleMedium"
          component="span"
          aria-live="polite"
          aria-labelledby={`count-${label}`}
          sx={{ minWidth: 28, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}
        >
          {value}
        </Typography>
        <IconButton
          size="small"
          aria-label={`One more ${label} round`}
          disabled={value >= MAX_COUNT}
          onClick={() => {
            onChange(value + 1);
          }}
        >
          <AddRounded fontSize="small" />
        </IconButton>
      </Box>
    </Box>
  );
}

export interface MatchSetupProps {
  setup: SetupState;
  onChange: (setup: SetupState) => void;
  /** Whether the detail disclosure is open; owned by the caller so it survives a re-render. */
  detailsOpen: boolean;
  onDetailsOpenChange: (open: boolean) => void;
}

export function MatchSetup({
  setup,
  onChange,
  detailsOpen,
  onDetailsOpenChange,
}: MatchSetupProps) {
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2.5 }}>
      <ChoiceChips
        label="Format"
        options={FORMAT_OPTIONS}
        value={setup.format}
        onChange={(format) => {
          onChange({ ...setup, format });
        }}
        helper={FORMAT_BLURBS[setup.format]}
      />

      <MultiChoiceChips
        label="What to draw"
        options={MODE_OPTIONS}
        values={setup.modes}
        onToggle={(mode) => {
          onChange(toggleMode(setup, mode));
        }}
        helper="Pick any combination — at least one."
      />

      <ChoiceChips
        label="Difficulty"
        options={DIFFICULTY_OPTIONS}
        value={setup.difficulty}
        onChange={(difficulty) => {
          onChange({ ...setup, difficulty });
        }}
        helper="Chooses how well-known the subject is — never how forgiving the scoring is."
      />

      <Box>
        <Button
          variant="text"
          onClick={() => {
            onDetailsOpenChange(!detailsOpen);
          }}
          aria-expanded={detailsOpen}
          aria-controls="match-detail"
          endIcon={
            <ExpandMoreRounded
              sx={{
                transform: detailsOpen ? 'rotate(180deg)' : 'none',
                transition: (theme) => theme.transitions.create('transform'),
              }}
            />
          }
          sx={{ ml: -1 }}
        >
          {setup.format === 'survival' ? 'Health' : 'Rounds'}
        </Button>

        <Collapse in={detailsOpen} unmountOnExit={false}>
          <Box
            id="match-detail"
            sx={{
              // See the header: the three formats' panels are different
              // heights and the Play button must not move under the thumb.
              minHeight: DETAIL_MIN_HEIGHT,
              pt: 1,
              display: 'flex',
              flexDirection: 'column',
              gap: 1,
            }}
          >
            {setup.format === 'fixed' && (
              <>
                {GAME_MODES.filter((mode) => setup.modes.includes(mode)).map((mode) => (
                  <Stepper
                    key={mode}
                    label={MODE_LABELS[mode]}
                    value={setup.counts[mode]}
                    onChange={(count) => {
                      onChange(setCount(setup, mode, count));
                    }}
                  />
                ))}
                <Divider sx={{ my: 1 }} />
                <ChoiceChips
                  label="Order"
                  options={[
                    { value: 'shuffle', label: 'Interleaved' },
                    { value: 'blocks', label: 'One mode at a time' },
                  ]}
                  value={setup.shuffle ? 'shuffle' : 'blocks'}
                  onChange={(value) => {
                    onChange({ ...setup, shuffle: value === 'shuffle' });
                  }}
                />
              </>
            )}

            {setup.format === 'survival' && (
              <>
                <ChoiceChips
                  label="Starting health"
                  options={HP_OPTIONS}
                  value={`${setup.startingHp}`}
                  onChange={(value) => {
                    onChange({ ...setup, startingHp: Number(value) });
                  }}
                  helper="Each round costs you 100 minus your score. A perfect round is free."
                />
                <Typography variant="bodySmall" sx={{ color: 'text.secondary', mt: 1 }}>
                  {`At ${setup.startingHp} HP, averaging ${DECENT_SCORE} out of 100 gets you about ${Math.max(
                    1,
                    Math.round(setup.startingHp / (100 - DECENT_SCORE)),
                  )} rounds.`}
                </Typography>
              </>
            )}

            {setup.format === 'endless' && (
              <Typography variant="bodyMedium" sx={{ color: 'text.secondary' }}>
                An endless match has no round count and no health — it runs until you go back
                to the menu. Your session average is still kept.
              </Typography>
            )}
          </Box>
        </Collapse>
      </Box>
    </Box>
  );
}
