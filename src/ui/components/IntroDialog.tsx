/**
 * The first-run explainer. One screen, one button, no carousel.
 *
 * A player who has just opened a map-drawing game wants to draw on a map. The
 * only thing they cannot work out for themselves is that the missing feature
 * is the *question* — so that is the one paragraph here, and the three modes
 * get one line each because they change what "the missing feature" means. Then
 * it gets out of the way and does not come back.
 */

import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import Typography from '@mui/material/Typography';

import { useMotion } from '@/ui/app/motion';

export interface IntroDialogProps {
  open: boolean;
  onDismiss: () => void;
}

const MODES: ReadonlyArray<readonly [string, string]> = [
  ['Borders', 'Two countries are drawn; the line between them is missing.'],
  ['Countries', 'Only coastlines and one capital. Draw the country around it.'],
  ['Rivers', 'A source and a mouth. Draw the course between them.'],
];

export function IntroDialog({ open, onDismiss }: IntroDialogProps) {
  const motion = useMotion();

  return (
    <Dialog
      open={open}
      onClose={onDismiss}
      maxWidth="xs"
      fullWidth
      transitionDuration={motion.duration.medium2}
      aria-labelledby="intro-heading"
      slotProps={{
        paper: {
          // MUI expects a DialogContent to do the scrolling and leaves the
          // paper `overflow: hidden`. This dialog is one plain block, and on a
          // short landscape phone it is taller than the viewport — without this
          // the "Start drawing" button is simply unreachable.
          sx: { borderRadius: '28px', m: 2, overflowY: 'auto' },
        },
      }}
    >
      <Box sx={{ px: 3, py: 3 }}>
        <Typography id="intro-heading" variant="headlineSmall" component="h2">
          Draw the missing geography
        </Typography>
        <Typography variant="bodyLarge" sx={{ mt: 1.5, color: 'text.secondary' }}>
          Every round hides one feature of the map. Trace where you think it runs, submit, and
          the real thing is drawn next to your line and scored on how far off you were — in
          kilometres, not pixels.
        </Typography>

        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, mt: 3 }}>
          {MODES.map(([name, what]) => (
            <Box key={name}>
              <Typography variant="titleSmall" component="h3">
                {name}
              </Typography>
              <Typography variant="bodyMedium" sx={{ color: 'text.secondary' }}>
                {what}
              </Typography>
            </Box>
          ))}
        </Box>

        <Button
          variant="contained"
          disableElevation
          onClick={onDismiss}
          fullWidth
          sx={{ mt: 3, borderRadius: '20px', py: 1.25 }}
        >
          Start drawing
        </Button>
      </Box>
    </Dialog>
  );
}
