/** @vitest-environment jsdom */

/**
 * From chips to a `MatchConfig`.
 *
 * The pure rules have their own tests (`ui/app/matchSetup.test.ts`); what is
 * checked here is that the controls are wired to them — that tapping "Rivers"
 * removes rivers rather than selecting only rivers, that the count steppers
 * only appear for the format that uses counts, and that the last mode chip
 * cannot be turned off. Those are exactly the wiring mistakes that type-check
 * cleanly and ship a broken form.
 */

import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';

import { AppThemeProvider } from '@/ui/theme';
import {
  DEFAULT_SETUP,
  describeConfig,
  toMatchConfig,
  type SetupState,
} from '@/ui/app/matchSetup';
import { MatchSetup } from './MatchSetup';

/** The live config, rendered so a test can read it out of the DOM. */
function Harness({ initial = DEFAULT_SETUP }: { initial?: SetupState }) {
  const [setup, setSetup] = useState(initial);
  const [open, setOpen] = useState(true);
  return (
    <AppThemeProvider>
      <MatchSetup
        setup={setup}
        onChange={setSetup}
        detailsOpen={open}
        onDetailsOpenChange={setOpen}
      />
      <p data-testid="summary">{describeConfig(toMatchConfig(setup, 'AB12C'))}</p>
      <p data-testid="quotas">{JSON.stringify(toMatchConfig(setup, 'AB12C').quotas)}</p>
    </AppThemeProvider>
  );
}

const summary = () => screen.getByTestId('summary').textContent;
const quotas = () => JSON.parse(screen.getByTestId('quotas').textContent ?? '[]') as unknown;

afterEach(cleanup);

describe('the default match', () => {
  it('is 2 of each, medium, without touching anything', () => {
    render(<Harness />);
    expect(summary()).toBe('6 rounds · 2 border, 2 country, 2 river · medium');
  });
});

describe('mode chips', () => {
  it('deselects the mode that was pressed', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Rivers' }));
    expect(summary()).toBe('4 rounds · 2 border, 2 country · medium');
    expect(screen.getByRole('button', { name: 'Rivers' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  it('will not let the player empty the match', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Borders' }));
    fireEvent.click(screen.getByRole('button', { name: 'Countries' }));
    fireEvent.click(screen.getByRole('button', { name: 'Rivers' }));
    expect(summary()).toBe('2 rounds · 2 river · medium');
  });
});

describe('the count steppers', () => {
  it('build "5 rounds of rivers"', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Borders' }));
    fireEvent.click(screen.getByRole('button', { name: 'Countries' }));

    const more = screen.getByRole('button', { name: 'One more Rivers round' });
    fireEvent.click(more);
    fireEvent.click(more);
    fireEvent.click(more);

    expect(summary()).toBe('5 rounds · 5 river · medium');
    expect(quotas()).toEqual([{ mode: 'river', count: 5 }]);
  });

  it('only offers a stepper for a selected mode', () => {
    render(<Harness />);
    expect(screen.getByRole('button', { name: 'One more Rivers round' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Rivers' }));
    expect(screen.queryByRole('button', { name: 'One more Rivers round' })).toBeNull();
  });

  it('stops at the floor', () => {
    render(<Harness />);
    const fewer = screen.getByRole('button', { name: 'One fewer Borders round' });
    fireEvent.click(fewer);
    expect(fewer).toBeDisabled();
    expect(summary()).toBe('5 rounds · 1 border, 2 country, 2 river · medium');
  });
});

describe('formats', () => {
  it('swaps the counts for health when survival is chosen', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Survival' }));

    expect(screen.queryByRole('button', { name: 'One more Rivers round' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '50 HP' }));
    expect(summary()).toBe('Survival · 50 HP · border, country, river · medium');
  });

  it('keeps the fixed counts alive across a trip through endless', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'One more Borders round' }));
    fireEvent.click(screen.getByRole('button', { name: 'Endless' }));
    expect(summary()).toBe('Endless · border, country, river · medium');

    fireEvent.click(screen.getByRole('button', { name: 'Fixed' }));
    expect(summary()).toBe('7 rounds · 3 border, 2 country, 2 river · medium');
  });

  it('carries the difficulty into the config', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Hard' }));
    expect(summary()).toBe('6 rounds · 2 border, 2 country, 2 river · hard');
  });
});
