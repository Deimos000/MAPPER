/** @vitest-environment jsdom */

/**
 * The share flow, which is the whole of "multiplayer" in this build.
 *
 * Four things must be true or the feature is a lie:
 *   1. the code can be copied, and SAYS SO;
 *   2. when it cannot be copied, it says that too and hands the player the text
 *      (a non-secure origin is the normal case for a LAN demo, not an edge one);
 *   3. a bad code is rejected with words, not a shrug;
 *   4. a code from another version WARNS, on screen, and still shows what it
 *      will play.
 *
 * `@/game/share` is mocked so these tests are about the interface's behaviour
 * rather than the codec's — the codec has its own tests in the game lane, and a
 * real encoder here would mean a UI test that fails when the format changes.
 */

import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import type { MatchConfig } from '@/game/match';
import { AppThemeProvider } from '@/ui/theme';
import { JoinCodePanel } from './JoinCodePanel';
import { ShareCodeCard } from './ShareCodeCard';

const CONFIG: MatchConfig = {
  format: 'fixed',
  difficulty: 'medium',
  quotas: [
    { mode: 'border', count: 2 },
    { mode: 'country', count: 2 },
    { mode: 'river', count: 2 },
  ],
  startingHp: 100,
  shuffle: true,
  seed: 'AB12C',
};

const decode = vi.hoisted(() => vi.fn());

vi.mock('@/game/share', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/game/share')>()),
  encodeMatchCode: () => 'CTG-9F3K-2M7Q',
  decodeMatchCode: decode,
}));

function renderIn(node: React.ReactElement) {
  return render(<AppThemeProvider>{node}</AppThemeProvider>);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ShareCodeCard', () => {
  it('copies the code and confirms it visibly', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    renderIn(<ShareCodeCard code="CTG-9F3K-2M7Q" title="Your code" />);
    fireEvent.click(screen.getByRole('button', { name: /copy/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /copied/i })).toBeInTheDocument();
    });
    expect(writeText).toHaveBeenCalledWith('CTG-9F3K-2M7Q');
    expect(screen.getByRole('status')).toHaveTextContent('Code copied to the clipboard.');
  });

  it('falls back to a selectable field when the clipboard is unavailable', async () => {
    // What a non-secure origin looks like: no async clipboard, and jsdom has no
    // execCommand either, so both paths fail exactly as they would in the wild.
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });

    renderIn(<ShareCodeCard code="CTG-9F3K-2M7Q" title="Your code" />);
    fireEvent.click(screen.getByRole('button', { name: /copy/i }));

    const field = await screen.findByLabelText(/select and copy/i);
    expect(field).toHaveValue('CTG-9F3K-2M7Q');
    expect(screen.getByRole('status')).toHaveTextContent(/would not let the page use the clipboard/i);
  });
});

describe('JoinCodePanel', () => {
  beforeEach(() => {
    decode.mockReset();
  });

  function type(value: string) {
    fireEvent.change(screen.getByLabelText(/match code/i), { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: /check/i }));
  }

  it('shows what a valid code will play before starting it', () => {
    decode.mockReturnValue({ ok: true, config: CONFIG, staleVersion: false });
    const onPlay = vi.fn();
    renderIn(<JoinCodePanel onPlay={onPlay} />);

    type('ctg9f3k2m7q');

    // Passed through untouched: SPEC 4.2 makes the decoder case- and
    // dash-insensitive, so normalising here would be a second implementation.
    expect(decode).toHaveBeenCalledWith('ctg9f3k2m7q');
    expect(screen.getByText('6 rounds · 2 border, 2 country, 2 river · medium')).toBeInTheDocument();
    // Nothing has started yet — the player has to agree to it.
    expect(onPlay).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /play these rounds/i }));
    expect(onPlay).toHaveBeenCalledWith(CONFIG);
  });

  it('reports a corrupted code with the decoder’s reason', () => {
    decode.mockReturnValue({ ok: false, reason: 'Checksum failed — check for a typo.' });
    renderIn(<JoinCodePanel onPlay={vi.fn()} />);

    type('CTG-9F3K-2M7X');

    expect(screen.getByRole('alert')).toHaveTextContent('Checksum failed — check for a typo.');
    expect(screen.queryByRole('button', { name: /play these rounds/i })).toBeNull();
  });

  it('refuses an empty field without calling the decoder', () => {
    renderIn(<JoinCodePanel onPlay={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /check/i }));
    expect(decode).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Paste a code first.');
  });

  it('WARNS ON SCREEN when the code is from another version, and still offers it', () => {
    decode.mockReturnValue({ ok: true, config: CONFIG, staleVersion: true });
    renderIn(<JoinCodePanel onPlay={vi.fn()} />);

    type('CTG-0000-0001');

    expect(screen.getByText(/from a different version/i)).toBeInTheDocument();
    expect(
      screen.getByText(/actual countries and rivers may not match what your friend is playing/i),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /play these rounds/i })).toBeEnabled();
  });

  it('clears a stale verdict as soon as the code is edited', () => {
    decode.mockReturnValue({ ok: false, reason: 'Not a Cartographer code.' });
    renderIn(<JoinCodePanel onPlay={vi.fn()} />);
    type('nonsense');
    expect(screen.getByRole('alert')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/match code/i), { target: { value: 'nonsens' } });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('will not start a match before the geodata is ready', () => {
    decode.mockReturnValue({ ok: true, config: CONFIG, staleVersion: false });
    renderIn(<JoinCodePanel onPlay={vi.fn()} ready={false} />);
    type('CTG-9F3K-2M7Q');
    expect(screen.getByRole('button', { name: /play these rounds/i })).toBeDisabled();
  });
});
