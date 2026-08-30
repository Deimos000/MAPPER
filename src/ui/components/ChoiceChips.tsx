/**
 * A row of single-select chips — M3's filter chips, used as a segmented
 * choice.
 *
 * Chips rather than a segmented button because a segmented button is a fixed
 * row of equal slices, and four mode labels do not fit in 360 px of phone
 * without truncating to initials. Chips wrap. The semantics stay honest: this
 * is a group of toggle buttons (`aria-pressed`), not a `radiogroup` — a
 * radiogroup promises arrow-key roving focus, and promising that without
 * implementing it is worse for a keyboard user than not claiming it.
 */

import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Typography from '@mui/material/Typography';

export interface Choice<T extends string> {
  value: T;
  label: string;
}

export interface ChoiceChipsProps<T extends string> {
  /** Visible group label. */
  label: string;
  options: ReadonlyArray<Choice<T>>;
  value: T;
  onChange: (value: T) => void;
  /** Small print under the row, e.g. "Applies from the next round". */
  helper?: string;
}

export function ChoiceChips<T extends string>({
  label,
  options,
  value,
  onChange,
  helper,
}: ChoiceChipsProps<T>) {
  return (
    <Box>
      <Typography variant="labelLarge" component="p" sx={{ color: 'text.secondary', mb: 1 }}>
        {label}
      </Typography>
      <Box role="group" aria-label={label} sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
        {options.map((option) => {
          const selected = option.value === value;
          return (
            <Chip
              key={option.value}
              component="button"
              type="button"
              clickable
              aria-pressed={selected}
              label={option.label}
              color={selected ? 'primary' : 'default'}
              variant={selected ? 'filled' : 'outlined'}
              onClick={() => {
                onChange(option.value);
              }}
            />
          );
        })}
      </Box>
      {helper !== undefined && (
        <Typography variant="bodySmall" component="p" sx={{ color: 'text.secondary', mt: 1 }}>
          {helper}
        </Typography>
      )}
    </Box>
  );
}

export interface MultiChoiceChipsProps<T extends string> {
  label: string;
  options: ReadonlyArray<Choice<T>>;
  /** Every currently selected value. */
  values: readonly T[];
  /** Called with the chip that was pressed; the caller decides what that means. */
  onToggle: (value: T) => void;
  helper?: string;
}

/**
 * The same row, but any number of chips may be on at once.
 *
 * Split from `ChoiceChips` rather than folded into it with a `multiple` flag
 * because the two have genuinely different contracts: single-select reports
 * the NEW VALUE, multi-select reports WHICH CHIP WAS PRESSED and leaves the
 * "you cannot untick the last one" rule to the caller, where the rest of the
 * match's validity already lives (`toggleMode` in matchSetup.ts).
 *
 * Still `aria-pressed` toggle buttons, for the reason in the file header: this
 * is not a `radiogroup` and never claims to be.
 */
export function MultiChoiceChips<T extends string>({
  label,
  options,
  values,
  onToggle,
  helper,
}: MultiChoiceChipsProps<T>) {
  return (
    <Box>
      <Typography variant="labelLarge" component="p" sx={{ color: 'text.secondary', mb: 1 }}>
        {label}
      </Typography>
      <Box role="group" aria-label={label} sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
        {options.map((option) => {
          const selected = values.includes(option.value);
          return (
            <Chip
              key={option.value}
              component="button"
              type="button"
              clickable
              aria-pressed={selected}
              label={option.label}
              color={selected ? 'primary' : 'default'}
              variant={selected ? 'filled' : 'outlined'}
              onClick={() => {
                onToggle(option.value);
              }}
            />
          );
        })}
      </Box>
      {helper !== undefined && (
        <Typography variant="bodySmall" component="p" sx={{ color: 'text.secondary', mt: 1 }}>
          {helper}
        </Typography>
      )}
    </Box>
  );
}
