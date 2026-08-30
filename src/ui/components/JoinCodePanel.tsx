/**
 * The other half of the multiplayer promise: paste your friend's code, play
 * their match.
 *
 * ## Decode, then SHOW, then start
 *
 * Pressing "Play" on a pasted code does not start a match. It decodes it and
 * shows what the code will play — "6 rounds · 2 border, 2 country, 2 river ·
 * medium" — with a second, deliberate button underneath. A share code is
 * opaque by design (that is what makes it short), so starting straight from
 * one would mean the player finds out they have been dropped into 10 hard
 * rivers on round one. One extra tap buys informed consent.
 *
 * ## The stale-version warning is on screen, in words
 *
 * `decodeMatchCode` can succeed and still set `staleVersion`, which means the
 * code was made by a different build of the generator or a different geodata
 * set: the format and the modes will match, the actual countries and rivers
 * may not. That is the one thing that can quietly break the promise the whole
 * feature is making, so it is a caution block the player must read past — not
 * a console warning, and not a subtle italic.
 *
 * ## Input handling
 *
 * The field is `textTransform: uppercase` visually but the value is passed to
 * the decoder exactly as typed: SPEC 4.2 makes the decoder case-insensitive
 * and dash-tolerant, so normalising here would be a second, competing
 * implementation of that rule. Autocorrect, autocapitalise and spellcheck are
 * all turned off — a phone keyboard "helpfully" correcting a base32 code is a
 * real failure mode.
 */

import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import PlayArrowRounded from '@mui/icons-material/PlayArrowRounded';

import type { MatchConfig } from '@/game/match';
import { decodeMatchCode } from '@/game/share';
import { describeConfig } from '@/ui/app/matchSetup';
import { Notice } from './Notice';

export interface JoinCodePanelProps {
  /** Start the match the code describes. */
  onPlay: (config: MatchConfig) => void;
  /** False while the geodata is still loading and a match cannot begin. */
  ready?: boolean;
}

interface Decoded {
  config: MatchConfig;
  staleVersion: boolean;
}

export function JoinCodePanel({ onPlay, ready = true }: JoinCodePanelProps) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [decoded, setDecoded] = useState<Decoded | null>(null);

  const check = (): void => {
    const trimmed = value.trim();
    if (trimmed === '') {
      setDecoded(null);
      setError('Paste a code first.');
      return;
    }
    const result = decodeMatchCode(trimmed);
    if (!result.ok) {
      setDecoded(null);
      setError(result.reason);
      return;
    }
    setError(null);
    setDecoded({ config: result.config, staleVersion: result.staleVersion });
  };

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      <Typography variant="labelLarge" component="h3" sx={{ color: 'text.secondary' }}>
        Play a friend&rsquo;s match
      </Typography>

      <Box
        component="form"
        onSubmit={(event) => {
          event.preventDefault();
          check();
        }}
        sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', flexWrap: 'wrap' }}
      >
        <TextField
          label="Match code"
          placeholder="CTG-0000-0000"
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            // The old verdict belongs to the old text. Leaving a red error
            // under a field the player is actively fixing is nagging.
            setError(null);
            setDecoded(null);
          }}
          size="small"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          slotProps={{ htmlInput: { 'aria-describedby': 'join-code-help' } }}
          sx={{
            flex: '1 1 14ch',
            minWidth: 0,
            '& input': { textTransform: 'uppercase', letterSpacing: '0.06em' },
          }}
        />
        <Button
          type="submit"
          variant="outlined"
          sx={{ borderRadius: '20px', py: 1, mt: 0.25, flexShrink: 0 }}
        >
          Check
        </Button>
      </Box>

      <Typography
        id="join-code-help"
        variant="bodySmall"
        component="p"
        sx={{ color: 'text.secondary' }}
      >
        Dashes and capitals are optional.
      </Typography>

      {error !== null && (
        <Notice tone="error" title="That code did not work">
          {error}
        </Notice>
      )}

      {decoded !== null && (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
          {decoded.staleVersion && (
            <Notice tone="caution" title="This code is from a different version">
              The format and the modes below are right, but the actual countries and rivers may
              not match what your friend is playing. Ask them for a new code if the rounds look
              different.
            </Notice>
          )}
          <Notice tone="info" title="This code plays">
            {describeConfig(decoded.config)}
          </Notice>
          <Button
            variant="contained"
            disableElevation
            disabled={!ready}
            startIcon={<PlayArrowRounded />}
            onClick={() => {
              onPlay(decoded.config);
            }}
            sx={{ borderRadius: '20px', py: 1.25, alignSelf: 'flex-start' }}
          >
            Play these rounds
          </Button>
        </Box>
      )}
    </Box>
  );
}
