import { daylight } from '../daylight';
import { clamp01 } from '../math';
import type { InputScript, ThemeInput } from '../types';

/**
 * The slow "mood" a theme takes from two optional host values: the time of day and the PC load.
 * Both are eased here (the host already smooths them, this keeps a settings toggle from ever
 * jumping). With neither value present the mood stays at its neutral resting values (`day` 1,
 * `warm` 0, `load` 0) and every consumer is written so that neutral means byte-identical output
 * to a theme that knows nothing about the mood.
 */
export interface Mood {
  /** Eased `daylight`: 1 = the accepted (daytime) look, 0 = full night. */
  day: number;
  /** Eased dawn / dusk tint, 0..1 (peaks while daylight is half way). */
  warm: number;
  /** Eased PC load, 0..1 (0 when absent). */
  load: number;
}

export function createMood(): Mood {
  return { day: 1, warm: 0, load: 0 };
}

/** Time constant of the day / dusk easing (s): a toggle takes about ten seconds to settle. */
export const DAY_TC = 3;
/** Load easing (s): quick enough to feel, slow enough that a spike is only a swell. */
export const LOAD_RISE_TC = 1.2;
export const LOAD_FALL_TC = 3;

const settle = (v: number, goal: number): number => (Math.abs(v - goal) < 1e-4 ? goal : v);

/** Sanitises and eases the two inputs; call once per step, after the theme's own `dt` guard. */
export function stepMood(m: Mood, input: ThemeInput, dt: number): void {
  if (!(dt > 0)) return;
  const p = input.dayPhase;
  let dayGoal = 1;
  let warmGoal = 0;
  if (typeof p === 'number' && Number.isFinite(p)) {
    // daylight() wraps a phase outside 0..1 around the day
    dayGoal = daylight(p);
    warmGoal = 4 * dayGoal * (1 - dayGoal);
  }
  const kd = 1 - Math.exp(-dt / DAY_TC);
  m.day = settle(m.day + (dayGoal - m.day) * kd, dayGoal);
  m.warm = settle(m.warm + (warmGoal - m.warm) * kd, warmGoal);
  const l = input.load;
  const loadGoal = typeof l === 'number' && Number.isFinite(l) ? clamp01(l) : 0;
  const kl = 1 - Math.exp(-dt / (loadGoal > m.load ? LOAD_RISE_TC : LOAD_FALL_TC));
  m.load = settle(m.load + (loadGoal - m.load) * kl, loadGoal);
}

/** 0 by day, 1 at full night. */
export const nightOf = (m: Mood): number => (m.day >= 1 ? 0 : m.day <= 0 ? 1 : 1 - m.day);

// --- the grade ----------------------------------------------------------------------------------
/** Night: share of red lost, blue gained, cross-over of red into blue (crimson leans violet), dimming. */
const N_RED = 0.14;
const N_GREEN = 0.04;
const N_BLUE = 0.12;
const N_VIOLET = 0.3;
const N_DIM = 0.18;
/** Dusk / dawn: the warm colour the highlights lean to, and how far at most. */
const W_R = 255;
const W_G = 168;
const W_B = 100;
const W_AMOUNT = 0.55;

/**
 * Colours the cells that carry a glyph for the time of day: a night grade (colder, a violet lean for
 * reds, dimmer) and a dusk tint (amber-pink in the highlights). Does nothing, and touches nothing,
 * at `day` 1 with no warmth, so the neutral frame is exactly the theme's own.
 */
export function gradeCells(
  glyphs: Uint16Array,
  colors: Uint8Array,
  count: number,
  day: number,
  warm: number,
): void {
  if (!(day < 1) && !(warm > 0)) return;
  // the grade ramps in a little late, so a dusk (day about 0.65) is warm rather than dim
  const nl = day >= 1 ? 0 : day <= 0 ? 1 : 1 - day;
  const night = nl * nl * (1.5 - 0.5 * nl);
  const w = warm > 1 ? 1 : warm > 0 ? warm : 0;
  const kr = 1 - N_RED * night;
  const kg = 1 - N_GREEN * night;
  const kb = 1 + N_BLUE * night;
  const kv = N_VIOLET * night;
  const dim = 1 - N_DIM * night;
  const n = Math.min(count, glyphs.length, Math.floor(colors.length / 3));
  for (let i = 0; i < n; i++) {
    if (glyphs[i] === 0) continue;
    const o = i * 3;
    let r = colors[o] as number;
    let g = colors[o + 1] as number;
    let b = colors[o + 2] as number;
    if (w > 0) {
      // only the highlights warm: weight by luminance
      const lum = (0.3 * r + 0.59 * g + 0.11 * b) * (1 / 255);
      const h = lum <= 0.12 ? 0 : lum >= 0.6 ? 1 : (lum - 0.12) * (1 / 0.48);
      const k = W_AMOUNT * w * h * h * (3 - 2 * h);
      r += (W_R - r) * k;
      g += (W_G - g) * k;
      b += (W_B - b) * k;
    }
    if (night > 0) {
      const lean = r > b ? r - b : 0;
      const nr = r * kr;
      const ng = g * kg;
      const nb = b * kb + lean * kv;
      r = nr * dim;
      g = ng * dim;
      b = nb * dim;
    }
    colors[o] = r <= 0 ? 0 : r >= 255 ? 255 : (r + 0.5) | 0;
    colors[o + 1] = g <= 0 ? 0 : g >= 255 ? 255 : (g + 0.5) | 0;
    colors[o + 2] = b <= 0 ? 0 : b >= 255 ? 255 : (b + 0.5) | 0;
  }
}

// --- scripts ------------------------------------------------------------------------------------
/** `script` with fixed `dayPhase` and / or `load` added to every sample (a fresh object per call). */
export function withMood(
  script: InputScript,
  fixed: { readonly dayPhase?: number; readonly load?: number },
): InputScript {
  return (t) => ({ ...script(t), ...fixed });
}

/** The three judged mood scripts of a theme: midnight, dusk (19:12) and full load, on a base script. */
export function moodScripts(base: InputScript): Readonly<Record<string, InputScript>> {
  return {
    night: withMood(base, { dayPhase: 0 }),
    dusk: withMood(base, { dayPhase: 0.8 }),
    'load-high': withMood(base, { load: 1 }),
  };
}
