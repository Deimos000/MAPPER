/**
 * The floating card that says what to draw.
 *
 * This is the only chrome the player MUST read, so it sits at the top where
 * the eye lands first — and it is as short as it can be, because every pixel
 * it occupies is map the player cannot see. That is not an abstract concern:
 * the round's own markers (a river's source, a capital) are placed by the
 * generator's framing, and a tall card lands on top of them. Three tight lines
 * is the budget.
 *
 * Two details that are easy to get wrong:
 *
 * - **The text is top-anchored, not centred vertically.** Subjects run from
 *   "the Godāvari" to "between Bosnia and Herzegovina and Montenegro". If the
 *   block were centred, a subject that wraps to two lines would sit at a
 *   different height from one that does not, and the player's eye would have
 *   to re-find the answer to "what am I drawing" every round. Anchored at the
 *   top, the first line is always in exactly the same place and only the
 *   card's bottom edge moves.
 * - **`pointerEvents: none`.** The card floats over the drawing surface; a
 *   stroke that begins under it should be a stroke, not a text selection.
 */

import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import type { SxProps, Theme } from '@mui/material/styles';

import type { RoundPrompt } from '@/game/types';

export interface PromptCardProps {
  prompt: RoundPrompt;
  sx?: SxProps<Theme>;
}

export function PromptCard({ prompt, sx }: PromptCardProps) {
  return (
    <Paper
      elevation={3}
      sx={[
        {
          borderRadius: '28px',
          px: { xs: 2, sm: 3 },
          py: { xs: 1, sm: 1.25 },
          textAlign: 'center',
          // The card is a label, not a control: let strokes start beneath it.
          pointerEvents: 'none',
          userSelect: 'none',
        },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    >
      <Typography variant="labelMedium" component="p" sx={{ color: 'text.secondary' }}>
        {prompt.title}
      </Typography>
      <Typography
        variant="titleLarge"
        component="h1"
        sx={{ lineHeight: 1.2, textWrap: 'balance' }}
      >
        {prompt.subject}
      </Typography>
      <Typography variant="bodySmall" component="p" sx={{ color: 'text.secondary' }}>
        {prompt.instruction}
      </Typography>
    </Paper>
  );
}
