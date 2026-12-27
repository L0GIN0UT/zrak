import type { MutableEffects, RGB } from '@asci/engine';
import { createSchemeRemap, type ColorScheme, type SchemeRemap } from './common/scheme';
import type { InputScript, ThemeDefinition, ThemeInput, ThemeSurface } from './types';

/** At most this many fixed steps run in one `advance` call; the rest of a long stall is skipped. */
export const MAX_CATCH_UP_STEPS = 120;

/** `runScript` never simulates more than this many seconds (a huge `t=` must not hang a tab). */
export const MAX_SCRIPT_SECONDS = 600;

export interface ThemeRunner<S> {
  /** Simulated time in seconds: a whole number of steps. */
  readonly time: number;
  readonly state: S;
  /**
   * Runs whole fixed steps up to `toTime` with the input held constant (sample and hold).
   * Returns the number of steps simulated. Going backwards is a no-op.
   */
  advance(toTime: number, input: ThemeInput): number;
  render(surface: ThemeSurface, effects: MutableEffects): void;
  /** Recolours every later `render` (see `ColorScheme`); `null` is the theme's own colours. */
  setScheme(scheme: ColorScheme | null): void;
  /** The background the scheme asks for, or `null` to keep the theme's own. */
  readonly background: RGB | null;
  /** The theme's debug read-out (empty when it has none). */
  describe(): string;
}

/** Tolerance so that `0.3 / (1 / 120)` (35.999...) still counts as 36 whole steps. */
const STEP_EPSILON = 1e-6;

export function createThemeRunner<S>(theme: ThemeDefinition<S>, seed: number): ThemeRunner<S> {
  const { step } = theme;
  if (!Number.isFinite(step) || step <= 0) throw new Error('Theme step must be finite and > 0');
  const state = theme.create(seed);
  let steps = 0;
  let remap: SchemeRemap | null = null;
  return {
    get time() {
      return steps * step;
    },
    get state() {
      return state;
    },
    advance(toTime, input) {
      if (!Number.isFinite(toTime)) return 0;
      const target = Math.floor(toTime / step + STEP_EPSILON);
      let n = target - steps;
      if (n <= 0) return 0;
      if (n > MAX_CATCH_UP_STEPS) n = MAX_CATCH_UP_STEPS;
      for (let i = 0; i < n; i++) theme.update(state, input, step);
      steps = target; // steps beyond the cap are dropped, so a stall never snowballs
      return n;
    },
    render(surface, effects) {
      theme.render(state, surface, effects);
      remap?.apply(surface.colors);
    },
    setScheme(scheme) {
      remap = scheme ? createSchemeRemap(scheme) : null;
    },
    get background() {
      return remap?.background ?? null;
    },
    describe() {
      return theme.describe ? theme.describe(state) : '';
    },
  };
}

/**
 * Deterministic mode: runs the theme with the input sampled at the start of every step until
 * `untilTime` (clamped to 0..MAX_SCRIPT_SECONDS; NaN is 0). The same (theme, seed, script) always
 * yields the same runner state.
 */
export function runScript<S>(
  theme: ThemeDefinition<S>,
  seed: number,
  script: InputScript,
  untilTime: number,
): ThemeRunner<S> {
  const runner = createThemeRunner(theme, seed);
  const until = Number.isNaN(untilTime) ? 0 : Math.min(MAX_SCRIPT_SECONDS, Math.max(0, untilTime));
  const total = Math.round(until / theme.step);
  for (let i = 0; i < total; i++) runner.advance((i + 1) * theme.step, script(i * theme.step));
  return runner;
}
