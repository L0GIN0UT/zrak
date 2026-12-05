import { clamp01, finiteOr } from '../math';
import type { ThemeInput } from '../types';
import * as C from './constants';

/**
 * Derived sound values only (nothing is recorded): low / high band energy with eased envelopes and
 * an onset detector on the lows. Without bands the level stands in for all of them.
 */
export interface AudioState {
  primed: boolean;
  /** Eased low-band energy (fast attack, slower release), 0..1. */
  bass: number;
  /** Eased high-band energy, 0..1. */
  high: number;
  /** Slow loudness average, 0..1. */
  loud: number;
  fast: number;
  slow: number;
  armed: boolean;
  sinceOnset: number;
  /** An onset was accepted in this step. */
  onset: boolean;
  strength: number;
}

export function createAudio(): AudioState {
  return {
    primed: false,
    bass: 0,
    high: 0,
    loud: 0,
    fast: 0,
    slow: 0,
    armed: true,
    sinceOnset: C.ONSET_GAP,
    onset: false,
    strength: 0,
  };
}

const chase = (value: number, goal: number, tc: number, dt: number): number =>
  value + (goal - value) * (1 - Math.exp(-dt / tc));

/** Mean of `bands[from, to)` clamped to 0..1. */
function meanBands(b: ArrayLike<number>, from: number, to: number): number {
  const hi = Math.min(to, b.length);
  if (hi <= from) return 0;
  let sum = 0;
  for (let i = from; i < hi; i++) sum += clamp01(finiteOr(b[i] as number, 0));
  return sum / (hi - from);
}

export function stepAudio(a: AudioState, input: ThemeInput, dt: number): void {
  const bands = input.audioBands;
  let lo: number;
  let hi: number;
  if (bands && bands.length >= 8) {
    lo = clamp01(1.25 * meanBands(bands, 0, C.BASS_BANDS));
    hi = clamp01(2 * meanBands(bands, Math.min(C.HIGH_FROM, bands.length - 1), bands.length));
  } else {
    const level = clamp01(finiteOr(input.audioLevel, 0));
    lo = level;
    hi = level * 0.5;
  }
  if (!a.primed) {
    a.primed = true;
    a.fast = a.slow = a.bass = lo;
    a.high = hi;
  }
  a.bass = chase(a.bass, lo, lo > a.bass ? C.ATTACK_TC : C.RELEASE_TC, dt);
  a.high = chase(a.high, hi, hi > a.high ? C.ATTACK_TC : C.RELEASE_TC * 0.6, dt);
  a.fast = chase(a.fast, lo, C.FAST_TC, dt);
  a.slow = chase(a.slow, lo, C.SLOW_TC, dt);
  a.loud = chase(a.loud, (lo + hi) * 0.5, 1.2, dt);
  a.sinceOnset += dt;
  a.onset = false;
  const jump = a.fast - a.slow;
  if (jump < C.REARM_MARGIN) {
    a.armed = true;
  } else if (
    a.armed &&
    a.fast > C.ONSET_MIN &&
    jump > C.ONSET_MARGIN * (1 - 0.4 * a.slow) &&
    a.sinceOnset >= C.ONSET_GAP
  ) {
    a.armed = false;
    a.sinceOnset = 0;
    a.onset = true;
    a.strength = clamp01(jump * 1.5);
  }
}
