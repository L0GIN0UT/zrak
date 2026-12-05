import { clamp01, finiteOr } from '../math';
import * as C from './constants';

/**
 * The sound the theme sees is one number in 0..1 (`ThemeInput.audioLevel`). From it the theme keeps
 * a slow average, a fast value, an eased envelope and an onset detector (a beat is the fast value
 * jumping above the average). Only these derived values live in memory; nothing is recorded.
 */
export interface AudioState {
  primed: boolean;
  slow: number;
  fast: number;
  env: number;
  armed: boolean;
  /** Seconds since the last accepted onset. */
  sinceOnset: number;
  /** An onset was accepted in this step. */
  onset: boolean;
  /** Size of the last onset, 0..1. */
  strength: number;
  /** 1 at an onset, decaying with `KICK_TC`. */
  kick: number;
  /** Sustained loudness 0..1 (smoothed slow average). */
  loud: number;
}

export function createAudio(): AudioState {
  return {
    primed: false,
    slow: 0,
    fast: 0,
    env: 0,
    armed: true,
    sinceOnset: C.ONSET_GAP,
    onset: false,
    strength: 0,
    kick: 0,
    loud: 0,
  };
}

const chase = (value: number, goal: number, tc: number, dt: number): number =>
  value + (goal - value) * (1 - Math.exp(-dt / tc));

/** Advances the envelopes by one step and flags an onset in `a.onset` for this step only. */
export function stepAudio(a: AudioState, rawLevel: number, dt: number): void {
  const level = clamp01(finiteOr(rawLevel, 0));
  if (!a.primed) {
    // A level already present at the start is the bed, not an onset.
    a.primed = true;
    a.slow = a.fast = a.env = level;
  }
  a.slow = chase(a.slow, level, C.SLOW_TC, dt);
  a.fast = chase(a.fast, level, C.FAST_TC, dt);
  a.env = chase(a.env, level, level > a.env ? C.ENV_RISE_TC : C.ENV_FALL_TC, dt);
  a.sinceOnset += dt;
  a.kick *= Math.exp(-dt / C.KICK_TC);
  if (a.kick < 1e-4) a.kick = 0;
  a.onset = false;
  const jump = a.fast - a.slow;
  if (jump < C.REARM_MARGIN) {
    a.armed = true;
  } else if (
    a.armed &&
    a.fast > C.ONSET_MIN &&
    jump >
      Math.min(
        C.ONSET_MARGIN + C.ONSET_SLOPE * a.slow,
        Math.max(C.ONSET_FLOOR, C.ONSET_HEADROOM * (1 - a.slow)),
      ) &&
    a.sinceOnset >= C.ONSET_GAP
  ) {
    a.armed = false;
    a.sinceOnset = 0;
    a.onset = true;
    a.strength = clamp01(jump * 1.4);
    a.kick = 1;
  }
  // Sustained loudness: smoothstep of the slow average.
  const x = clamp01((a.slow - C.LOUD_FROM) / (C.LOUD_TO - C.LOUD_FROM));
  a.loud = x * x * (3 - 2 * x);
}

/**
 * One loudness number (0..1) from a band array: the low bands (where beats live) count a little
 * more than the overall energy. Used when the host gives bands but a poor `audioLevel`.
 */
export function bandsLevel(bands: ArrayLike<number>): number {
  const n = bands.length;
  if (n === 0) return 0;
  const low = Math.max(1, Math.min(n, Math.round(n / 5)));
  let lo = 0;
  let all = 0;
  for (let i = 0; i < n; i++) {
    const v = clamp01(finiteOr(bands[i] as number, 0));
    all += v;
    if (i < low) lo += v;
  }
  return clamp01(0.65 * (lo / low) + 0.6 * (all / n));
}
