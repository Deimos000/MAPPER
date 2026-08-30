/**
 * The two states before there is a map: still loading, and could not load.
 *
 * The failure screen matters more than it looks. The geodata is several
 * megabytes of vendored files; if one 404s or the connection dies, the honest
 * outcome is an empty map that will never fill. Showing that empty map — with
 * a prompt card asking for a border over a blank rectangle — would look like a
 * game that is broken in some deep way rather than a download that failed. So
 * a failed load says so, in words, with the reason and a button that tries
 * again.
 */

import type { ReactNode } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Typography from '@mui/material/Typography';
import ReplayRounded from '@mui/icons-material/ReplayRounded';

function Centred({ children }: { children: ReactNode }) {
  return (
    <Box
      sx={{
        position: 'absolute',
        inset: 0,
        display: 'grid',
        placeItems: 'center',
        p: 3,
        bgcolor: 'background.default',
      }}
    >
      <Box sx={{ maxWidth: 420, textAlign: 'center' }}>{children}</Box>
    </Box>
  );
}

export function LoadingScreen() {
  return (
    <Centred>
      <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
        {/* Announced politely rather than assertively: a load is not an alert. */}
        <CircularProgress aria-hidden />
        <Typography variant="bodyLarge" role="status" sx={{ color: 'text.secondary' }}>
          Loading the world…
        </Typography>
      </Box>
    </Centred>
  );
}

export interface ErrorScreenProps {
  message: string;
  onRetry: () => void;
}

export function ErrorScreen({ message, onRetry }: ErrorScreenProps) {
  return (
    <Centred>
      <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
        <Typography variant="headlineSmall" component="h1">
          The map data did not load
        </Typography>
        <Typography variant="bodyMedium" role="alert" sx={{ color: 'text.secondary' }}>
          {message}
        </Typography>
        <Button
          variant="contained"
          disableElevation
          startIcon={<ReplayRounded />}
          onClick={onRetry}
          sx={{ borderRadius: '20px', py: 1.25, mt: 1 }}
        >
          Try again
        </Button>
      </Box>
    </Centred>
  );
}
