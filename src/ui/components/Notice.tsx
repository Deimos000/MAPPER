/**
 * A tonal message block: error, caution, or plain information.
 *
 * Exists so that the three places that have to say something urgent — a
 * rejected share code, a code from a different build, a match that could not
 * be started — say it the same way, out of the same M3 container roles, with
 * the same live-region semantics. A caution rendered as grey body text on one
 * screen and a red banner on another teaches the player that the colour is
 * decoration.
 *
 * `role` matters and is not uniform: an error the player just caused by
 * pressing a button is an `alert` (interrupt them, they are waiting for the
 * result), while a caution attached to something that succeeded is a `status`
 * (do not cut across whatever is being read).
 */

import type { ReactNode } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import ErrorOutlineRounded from '@mui/icons-material/ErrorOutlineRounded';
import WarningAmberRounded from '@mui/icons-material/WarningAmberRounded';
import InfoOutlined from '@mui/icons-material/InfoOutlined';

export type NoticeTone = 'error' | 'caution' | 'info';

export interface NoticeProps {
  tone: NoticeTone;
  /** Bold first line. Omit for a single-paragraph notice. */
  title?: string;
  children: ReactNode;
  /** Defaults to 'alert' for errors and 'status' for everything else. */
  role?: 'alert' | 'status';
}

const ICONS = {
  error: ErrorOutlineRounded,
  caution: WarningAmberRounded,
  info: InfoOutlined,
} as const;

export function Notice({ tone, title, children, role }: NoticeProps) {
  const Icon = ICONS[tone];
  return (
    <Box
      role={role ?? (tone === 'error' ? 'alert' : 'status')}
      sx={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 1.5,
        px: 2,
        py: 1.5,
        borderRadius: '16px',
        bgcolor: (theme) =>
          tone === 'error'
            ? theme.m3.color.errorContainer
            : tone === 'caution'
              ? theme.m3.color.cautionContainer
              : theme.m3.color.surfaceContainerHigh,
        color: (theme) =>
          tone === 'error'
            ? theme.m3.color.onErrorContainer
            : tone === 'caution'
              ? theme.m3.color.onCautionContainer
              : theme.m3.color.onSurface,
      }}
    >
      <Icon fontSize="small" sx={{ mt: 0.25, flexShrink: 0 }} aria-hidden />
      <Box sx={{ minWidth: 0 }}>
        {title !== undefined && (
          <Typography variant="titleSmall" component="p">
            {title}
          </Typography>
        )}
        <Typography variant="bodyMedium" component="p">
          {children}
        </Typography>
      </Box>
    </Box>
  );
}
