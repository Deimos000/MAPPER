/**
 * The code you send a friend so both of you play the identical match.
 *
 * ## One live region, and it is the confirmation
 *
 * The code itself is a plain paragraph. Marking it up as an `<output>` would be
 * tempting — it IS a derived value — but `<output>` carries an implicit
 * `role="status"`, so every chip the player touches would spell a fresh
 * fourteen-character code into their ear. What they actually need announced is
 * whether the copy worked, and that is the one live region here.
 *
 * ## The copy button has three states, and the third one is the important one
 *
 * `navigator.clipboard` needs a secure context. On a LAN dev server, in an
 * in-app webview, or after the player has denied the permission, the copy
 * cannot happen — and this is a game whose entire multiplayer story is "copy
 * this and send it". Failing silently would mean the player pastes whatever
 * was on their clipboard before and the friend gets nonsense. So a failed copy
 * switches the card into a manual mode: the code becomes a real, selectable,
 * pre-selected text field with an instruction next to it.
 *
 * The code is rendered in the numeric face and letter-spaced, because it will
 * be read aloud over a call and retyped as often as it is pasted.
 */

import { useEffect, useRef } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import CheckRounded from '@mui/icons-material/CheckRounded';
import ContentCopyRounded from '@mui/icons-material/ContentCopyRounded';

import { useClipboard } from '@/ui/app/useClipboard';

export interface ShareCodeCardProps {
  code: string;
  /** Shown above the code, e.g. "Send this to a friend". */
  title: string;
  /** Small print under the code. */
  helper?: string;
}

export function ShareCodeCard({ code, title, helper }: ShareCodeCardProps) {
  const clipboard = useClipboard();
  const manualRef = useRef<HTMLInputElement | null>(null);
  const { reset } = clipboard;

  // A code that changed under a "Copied!" label is a lie about what is on the
  // clipboard.
  useEffect(() => {
    reset();
  }, [code, reset]);

  // Hand the player a selection they can act on immediately rather than making
  // them drag across a monospace string on a phone.
  useEffect(() => {
    if (clipboard.status !== 'manual') return;
    const input = manualRef.current;
    if (input === null) return;
    input.focus({ preventScroll: true });
    input.select();
  }, [clipboard.status]);

  const manual = clipboard.status === 'manual';

  return (
    <Box
      sx={{
        px: 2,
        py: 2,
        borderRadius: '20px',
        border: 1,
        borderColor: 'divider',
        display: 'flex',
        flexDirection: 'column',
        gap: 1.5,
      }}
    >
      <Typography variant="labelLarge" component="h3" sx={{ color: 'text.secondary' }}>
        {title}
      </Typography>

      <Box
        sx={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 1.5,
          // The code and the button sit side by side on anything wider than a
          // small phone, and stack below that rather than shrinking the code
          // until it truncates.
          justifyContent: 'space-between',
        }}
      >
        {manual ? (
          <Box
            component="input"
            ref={manualRef}
            readOnly
            value={code}
            aria-label="Match code — select and copy"
            sx={{
              flex: '1 1 12ch',
              minWidth: 0,
              font: 'inherit',
              fontFamily: (theme) => theme.m3.type.titleLarge.fontFamily,
              fontSize: (theme) => theme.m3.type.titleLarge.fontSize,
              letterSpacing: '0.08em',
              color: 'text.primary',
              bgcolor: (theme) => theme.m3.color.surfaceContainerHigh,
              border: 0,
              borderRadius: '12px',
              px: 1.5,
              py: 1,
            }}
          />
        ) : (
          <Typography
            // A plain paragraph, NOT an `<output>`. `<output>` carries an
            // implicit `role="status"`, which would make a screen reader spell
            // the whole code out again on every chip the player touches — and
            // the summary line already announces what changed. One live region
            // per surface; here it is the copy confirmation below.
            component="p"
            variant="titleLarge"
            sx={{
              flex: '1 1 auto',
              letterSpacing: '0.08em',
              fontVariantNumeric: 'tabular-nums',
              userSelect: 'all',
              wordBreak: 'break-all',
            }}
          >
            {code}
          </Typography>
        )}

        <Button
          variant={clipboard.status === 'copied' ? 'outlined' : 'contained'}
          disableElevation
          startIcon={clipboard.status === 'copied' ? <CheckRounded /> : <ContentCopyRounded />}
          onClick={() => {
            void clipboard.copy(code);
          }}
          // `ml: auto` rather than relying on `space-between`: when the row
          // wraps on a 360 px phone the button is alone on the second line, and
          // `space-between` would leave it stranded at the left margin under
          // the code instead of aligned with the card's right edge.
          sx={{ borderRadius: '20px', py: 1, flexShrink: 0, ml: 'auto' }}
        >
          {clipboard.status === 'copied' ? 'Copied' : 'Copy'}
        </Button>
      </Box>

      {/* One live region for both outcomes, so nothing is announced twice. */}
      <Typography
        role="status"
        aria-live="polite"
        variant="bodySmall"
        component="p"
        sx={{ color: manual ? 'error.main' : 'text.secondary' }}
      >
        {clipboard.status === 'copied'
          ? 'Code copied to the clipboard.'
          : manual
            ? 'This browser would not let the page use the clipboard. The code is selected — copy it yourself.'
            : (helper ?? 'Your friend enters this code and gets exactly these rounds.')}
      </Typography>
    </Box>
  );
}
