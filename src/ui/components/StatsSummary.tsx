/**
 * Session numbers, stated quietly.
 *
 * Deliberately not a dashboard. The player came to draw maps; four numbers in
 * a row tell them how the session is going without turning the game into a
 * scoreboard they feel they have to defend. Before the first round there is
 * nothing meaningful to average, so it says so in one line instead of showing
 * a wall of zeroes.
 */

import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';

import type { SessionStats } from '@/game/types';

export interface StatsSummaryProps {
  stats: SessionStats;
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <Box>
      <Typography variant="headlineSmall" component="p" sx={{ lineHeight: 1.1 }}>
        {value}
      </Typography>
      <Typography variant="labelSmall" component="p" sx={{ color: 'text.secondary' }}>
        {label}
      </Typography>
    </Box>
  );
}

export function StatsSummary({ stats }: StatsSummaryProps) {
  if (stats.played === 0) {
    return (
      <Typography variant="bodyMedium" sx={{ color: 'text.secondary' }}>
        No rounds played yet — your average, best score and streak will appear here.
      </Typography>
    );
  }

  return (
    <Box
      sx={{
        display: 'grid',
        // Four columns on anything but the narrowest phone; two below that,
        // which is what keeps 360 px free of horizontal scroll.
        gridTemplateColumns: { xs: 'repeat(2, 1fr)', sm: 'repeat(4, 1fr)' },
        gap: 2,
      }}
    >
      <Figure label="Rounds" value={`${stats.played}`} />
      <Figure label="Average" value={`${Math.round(stats.meanScore)}`} />
      <Figure label="Best" value={`${stats.bestScore}`} />
      <Figure
        label={stats.bestStreak > stats.streak ? `Streak (best ${stats.bestStreak})` : 'Streak'}
        value={`${stats.streak}`}
      />
    </Box>
  );
}
