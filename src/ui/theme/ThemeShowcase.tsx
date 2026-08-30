/**
 * Every token in the design system, on one page.
 *
 * Not routed by default — it is a verification surface, not a screen. Mount it
 * from `App.tsx` for a minute when a colour looks wrong, or from a scratch entry
 * point. The reason it exists at all is that a design system's failures are
 * *comparative*: a role is only wrong next to the role it should not look like,
 * and no unit test notices that `surfaceContainerHigh` and `surfaceContainerLow`
 * have drifted to the same value while every contrast assertion still passes.
 *
 * The map section renders real geometry rather than swatches for the same
 * reason. `ink` on a swatch grid tells you nothing; `ink` as a 4px stroke
 * crossing water, land and the truth line tells you everything.
 */

import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import Slider from '@mui/material/Slider';
import Switch from '@mui/material/Switch';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { useTheme } from '@mui/material/styles';

import { contrastRatio, toneOf } from './color/oklch';
import { ROLE_NAMES, roleSpec } from './scheme';
import type { M3ColorScheme } from './scheme';
import { MAP_KEYS, mapSpec } from './mapPalette';
import type { MapPalette } from './mapPalette';
import { M3_TYPE_STYLES, SHAPE } from './tokens';
import { TONE_STOPS } from './color/tonalPalette';
import { useColorMode } from './AppThemeProvider';

function Section({ title, children }: { title: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <Box component="section" sx={{ mb: 6 }}>
      <Typography variant="titleLarge" sx={{ mb: 2 }}>
        {title}
      </Typography>
      {children}
    </Box>
  );
}

/** A role swatch that also states what it is made of and what it contrasts. */
function RoleSwatch({
  name,
  scheme,
}: {
  name: keyof M3ColorScheme;
  scheme: M3ColorScheme;
}): React.JSX.Element {
  const theme = useTheme();
  const value = scheme[name];
  const spec = roleSpec(name, theme.m3.mode);
  // Label in whichever of black/white this swatch can actually carry.
  const onWhite = contrastRatio(value, '#ffffff');
  const onBlack = contrastRatio(value, '#000000');
  const label = onWhite > onBlack ? '#ffffff' : '#000000';
  return (
    <Box
      sx={{
        backgroundColor: value,
        color: label,
        borderRadius: `${SHAPE.small}px`,
        padding: 1.25,
        minHeight: 76,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        border: `1px solid ${scheme.outlineVariant}`,
      }}
    >
      <Typography variant="labelMedium" sx={{ wordBreak: 'break-word' }}>
        {name}
      </Typography>
      <Typography variant="labelSmall" sx={{ opacity: 0.85, wordBreak: 'break-all' }}>
        {spec.palette}·{spec.tone} {value}
      </Typography>
    </Box>
  );
}

function TonalRow({ name }: { name: keyof typeof PALETTE_KEYS }): React.JSX.Element {
  const theme = useTheme();
  const palette = theme.m3.palettes[name];
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.5 }}>
      <Typography variant="labelMedium" sx={{ width: 120, flexShrink: 0 }}>
        {name}
      </Typography>
      <Box sx={{ display: 'flex', flex: 1, borderRadius: `${SHAPE.small}px`, overflow: 'hidden' }}>
        {TONE_STOPS.map((tone) => {
          const hex = palette.tone(tone);
          return (
            <Box
              key={tone}
              title={`${name} ${tone} ${hex} (measured L* ${toneOf(hex).toFixed(1)})`}
              sx={{
                flex: 1,
                height: 44,
                backgroundColor: hex,
                color: tone > 55 ? '#000' : '#fff',
                display: 'grid',
                placeItems: 'center',
                fontSize: 10,
              }}
            >
              {tone}
            </Box>
          );
        })}
      </Box>
    </Box>
  );
}

const PALETTE_KEYS = {
  primary: 1,
  secondary: 1,
  tertiary: 1,
  neutral: 1,
  neutralVariant: 1,
  error: 1,
  ink: 1,
  truth: 1,
  success: 1,
  caution: 1,
} as const;

/**
 * The map colours doing their actual job.
 *
 * Both country fills are painted `countryFill` — the same colour — which is not
 * a simplification of the showcase but the rule the game depends on. See
 * `MapPalette.countryFill`.
 */
function MapPreview({ map }: { map: MapPalette }): React.JSX.Element {
  return (
    <svg viewBox="0 0 400 200" style={{ width: '100%', borderRadius: `${SHAPE.large}px`, display: 'block' }} role="img" aria-label="Map palette preview">
      <rect x={0} y={0} width={400} height={200} fill={map.water} />
      {[40, 80, 120, 160].map((y) => (
        <line key={y} x1={0} y1={y} x2={400} y2={y} stroke={map.graticule} strokeWidth={1} />
      ))}
      <path d="M20 30 L180 20 L200 100 L170 180 L30 170 Z" fill={map.countryFill} />
      <path d="M200 100 L180 20 L340 25 L370 120 L300 185 L170 180 Z" fill={map.countryFill} />
      <path d="M20 30 L180 20" stroke={map.outline} strokeWidth={1.5} fill="none" />
      <path d="M340 25 L370 120 L300 185" stroke={map.outline} strokeWidth={1.5} fill="none" />
      <path
        d="M180 20 Q190 60 200 100 Q186 140 170 180"
        stroke={map.truthHalo}
        strokeWidth={7}
        fill="none"
        strokeLinecap="round"
      />
      <path
        d="M180 20 Q190 60 200 100 Q186 140 170 180"
        stroke={map.truth}
        strokeWidth={3}
        fill="none"
        strokeLinecap="round"
      />
      <path
        d="M176 22 Q205 62 210 104 Q192 146 166 176"
        stroke={map.inkGlow}
        strokeWidth={8}
        fill="none"
        strokeLinecap="round"
      />
      <path
        d="M176 22 Q205 62 210 104 Q192 146 166 176"
        stroke={map.ink}
        strokeWidth={3.5}
        fill="none"
        strokeLinecap="round"
      />
      <circle cx={180} cy={20} r={5} fill={map.markerAnchor} />
      <circle cx={170} cy={180} r={5} fill={map.markerAnchor} />
      <circle cx={90} cy={100} r={6} fill={map.markerCapital} />
      <circle cx={300} cy={70} r={6} fill={map.markerSource} />
    </svg>
  );
}

export function ThemeShowcase(): React.JSX.Element {
  const theme = useTheme();
  const scheme = theme.m3.color;
  const map = theme.m3.map;
  const { mode, resolved, setMode } = useColorMode();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [checked, setChecked] = useState(true);

  return (
    <Box
      sx={{
        backgroundColor: scheme.surface,
        color: scheme.onSurface,
        minHeight: '100%',
        padding: 4,
      }}
    >
      <Typography variant="displaySmall" sx={{ mb: 1 }}>
        Cartographer design system
      </Typography>
      <Typography variant="bodyLarge" sx={{ color: scheme.onSurfaceVariant, mb: 4 }}>
        Material 3, generated from {theme.m3.seed}. Currently {resolved} ({mode}).
      </Typography>

      <Section title="Colour mode">
        <ToggleButtonGroup
          exclusive
          value={mode}
          onChange={(_, next: unknown) => {
            if (next === 'light' || next === 'dark' || next === 'system') setMode(next);
          }}
        >
          <ToggleButton value="light">Light</ToggleButton>
          <ToggleButton value="system">System</ToggleButton>
          <ToggleButton value="dark">Dark</ToggleButton>
        </ToggleButtonGroup>
      </Section>

      <Section title="Tonal palettes">
        {(Object.keys(PALETTE_KEYS) as (keyof typeof PALETTE_KEYS)[]).map((key) => (
          <TonalRow key={key} name={key} />
        ))}
      </Section>

      <Section title="Colour roles">
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))',
            gap: 1,
          }}
        >
          {ROLE_NAMES.map((name) => (
            <RoleSwatch key={name} name={name} scheme={scheme} />
          ))}
        </Box>
      </Section>

      <Section title="The map">
        <MapPreview map={map} />
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))',
            gap: 1,
            mt: 2,
          }}
        >
          {MAP_KEYS.map((key) => {
            const spec = mapSpec(key, theme.m3.mode);
            return (
              <Box key={key} sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <Box
                  sx={{
                    width: 28,
                    height: 28,
                    flexShrink: 0,
                    borderRadius: `${SHAPE.extraSmall}px`,
                    backgroundColor: map[key],
                    border: `1px solid ${scheme.outlineVariant}`,
                  }}
                />
                <Box sx={{ minWidth: 0 }}>
                  <Typography variant="labelMedium" noWrap>
                    {key}
                  </Typography>
                  <Typography variant="labelSmall" sx={{ color: scheme.onSurfaceVariant }} noWrap>
                    {spec.palette}·{spec.tone} {map[key]}
                  </Typography>
                </Box>
              </Box>
            );
          })}
        </Box>
      </Section>

      <Section title="Tonal elevation">
        <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap' }}>
          {[0, 1, 2, 3, 4, 5].map((level) => (
            <Box
              key={level}
              sx={{
                width: 140,
                height: 90,
                borderRadius: `${SHAPE.medium}px`,
                backgroundColor: theme.m3.elevation(level),
                boxShadow: theme.shadows[level] ?? 'none',
                display: 'grid',
                placeItems: 'center',
                color: scheme.onSurface,
              }}
            >
              <Typography variant="labelLarge">Level {level}</Typography>
            </Box>
          ))}
        </Box>
        <Typography variant="bodySmall" sx={{ color: scheme.onSurfaceVariant, mt: 1 }}>
          Surface container levels, which is how a real M3 layout stacks:
        </Typography>
        <Box sx={{ display: 'flex', gap: 1, mt: 1, flexWrap: 'wrap' }}>
          {(
            [
              'surfaceContainerLowest',
              'surfaceContainerLow',
              'surfaceContainer',
              'surfaceContainerHigh',
              'surfaceContainerHighest',
            ] as const
          ).map((name) => (
            <Box
              key={name}
              sx={{
                px: 2,
                py: 1.5,
                borderRadius: `${SHAPE.medium}px`,
                backgroundColor: scheme[name],
                color: scheme.onSurface,
                border: `1px solid ${scheme.outlineVariant}`,
              }}
            >
              <Typography variant="labelMedium">{name.replace('surfaceContainer', '') || 'base'}</Typography>
            </Box>
          ))}
        </Box>
      </Section>

      <Section title="Shape scale">
        <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap' }}>
          {(Object.keys(SHAPE) as (keyof typeof SHAPE)[]).map((name) => (
            <Box key={name} sx={{ textAlign: 'center' }}>
              <Box
                sx={{
                  width: 88,
                  height: 88,
                  backgroundColor: scheme.primaryContainer,
                  borderRadius: `${SHAPE[name]}px`,
                }}
              />
              <Typography variant="labelSmall" sx={{ color: scheme.onSurfaceVariant }}>
                {name} · {SHAPE[name]}
              </Typography>
            </Box>
          ))}
        </Box>
      </Section>

      <Section title="Type scale">
        {M3_TYPE_STYLES.map((name) => (
          <Box key={name} sx={{ mb: 1.5 }}>
            <Typography variant="labelSmall" sx={{ color: scheme.onSurfaceVariant }}>
              {name}
            </Typography>
            <Typography variant={name}>Boundaries, rivers and coasts</Typography>
          </Box>
        ))}
      </Section>

      <Section title="Buttons">
        <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap', alignItems: 'center' }}>
          <Button variant="filled">Filled</Button>
          <Button variant="tonal">Tonal</Button>
          <Button variant="elevated">Elevated</Button>
          <Button variant="outlined">Outlined</Button>
          <Button variant="text">Text</Button>
          <Button variant="filled" disabled>
            Disabled
          </Button>
          <Tooltip title="An M3 plain tooltip">
            <IconButton aria-label="info">
              <Box component="span" sx={{ fontSize: 20 }}>
                ?
              </Box>
            </IconButton>
          </Tooltip>
          <Switch checked={checked} onChange={(_, v) => setChecked(v)} />
        </Box>
      </Section>

      <Section title="Containers">
        <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <Card sx={{ maxWidth: 320 }}>
            <CardContent>
              <Typography variant="titleMedium">Draw the border</Typography>
              <Typography variant="bodyMedium" sx={{ color: scheme.onSurfaceVariant, mt: 0.5 }}>
                between France and Germany
              </Typography>
              <Divider sx={{ my: 2 }} />
              <Box sx={{ display: 'flex', gap: 1 }}>
                <Chip label="Border" />
                <Chip label="Medium" variant="filled" />
              </Box>
            </CardContent>
          </Card>
          <Card sx={{ minWidth: 260 }}>
            <CardContent>
              <Typography variant="labelMedium" sx={{ color: scheme.onSurfaceVariant }}>
                Score ramp
              </Typography>
              {(
                [
                  ['scoreGood', 'Excellent', 92],
                  ['scoreMid', 'Fair', 61],
                  ['scoreBad', 'Way off', 18],
                ] as const
              ).map(([key, label, value]) => (
                <Box key={key} sx={{ display: 'flex', alignItems: 'baseline', gap: 1.5, mt: 1 }}>
                  <Typography variant="headlineSmall" sx={{ color: map[key], minWidth: 56 }}>
                    {value}
                  </Typography>
                  <Typography variant="bodyMedium" sx={{ color: scheme.onSurfaceVariant }}>
                    {label}
                  </Typography>
                </Box>
              ))}
            </CardContent>
          </Card>
          <Box>
            <Slider defaultValue={40} valueLabelDisplay="auto" sx={{ width: 220 }} />
            <Button variant="tonal" onClick={() => setDialogOpen(true)}>
              Open dialog
            </Button>
          </Box>
        </Box>
      </Section>

      <Dialog open={dialogOpen} onClose={() => setDialogOpen(false)}>
        <DialogTitle>Reset this session?</DialogTitle>
        <DialogContent>
          <DialogContentText>
            Your score history is cleared. Settings and the loaded map data are kept.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button variant="text" onClick={() => setDialogOpen(false)}>
            Cancel
          </Button>
          <Button variant="filled" onClick={() => setDialogOpen(false)}>
            Reset
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
