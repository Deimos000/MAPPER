/**
 * The one place this lane touches the theme lane's colour-mode control.
 *
 * The settings UI needs exactly two things — the current preference and a way
 * to change it — and stating that here means the components below depend on a
 * three-value union owned by this lane rather than on the shape of somebody
 * else's hook.
 */

import { useColorMode } from '@/ui/theme';
import type { ColorModePreference } from '@/ui/theme';

export type { ColorModePreference };

export interface ColorModeControl {
  preference: ColorModePreference;
  setPreference: (preference: ColorModePreference) => void;
}

export function useColorModeControl(): ColorModeControl {
  const { mode, setMode } = useColorMode();
  return { preference: mode, setPreference: setMode };
}
