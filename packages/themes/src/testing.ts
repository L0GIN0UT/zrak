import { DEFAULT_EFFECTS, buildRamp, type MutableEffects } from '@asci/engine';
import type { MutableThemeSurface, ThemeDefinition } from './types';

/** Test helper: a surface for a theme with a synthetic ramp (coverage grows linearly with the char code). */
export function makeSurface(
  theme: Pick<ThemeDefinition<unknown>, 'grid' | 'charset' | 'cellAspect'>,
  grid: { cols: number; rows: number } = theme.grid,
): MutableThemeSurface {
  const { cols, rows } = grid;
  const chars = [...new Set([...theme.charset].filter((ch) => ch.trim() !== ''))];
  // Coverage rises linearly with the char code, roughly like a measured ramp (0.01 .. 0.35).
  const ramp = buildRamp(
    chars,
    chars.map((ch) => 0.01 + (Math.max(0, (ch.codePointAt(0) ?? 33) - 33) / 93) * 0.34),
  );
  return {
    cols,
    rows,
    cellAspect: theme.cellAspect ?? 2 / 3,
    glyphs: new Uint16Array(cols * rows),
    colors: new Uint8Array(cols * rows * 3),
    chars: Object.freeze([...ramp.chars]),
    coverage: Object.freeze(Array.from(ramp.coverage)),
  };
}

/** Effects object as a host would hold it (all levels at their defaults). */
export const makeEffects = (): MutableEffects => ({ ...DEFAULT_EFFECTS });
