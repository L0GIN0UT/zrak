import { chase } from '../common/ease';
import { clamp01, finiteOr } from '../math';
import type { ThemeInput } from '../types';
import * as C from './constants';

/** Derived sound values only: eased low-band energy, loudness and an onset detector. */
export interface AudioState {
  bass: number;
  loud: number;
  fast: number;
  slow: number;
  sinceOnset: number;
  armed: boolean;
  onset: boolean;
}

export function createAudio(): AudioState {
  return { bass: 0, loud: 0, fast: 0, slow: 0, sinceOnset: 1, armed: true, onset: false };
}

export function stepAudio(a: AudioState, input: ThemeInput, dt: number): void {
  const level = clamp01(finiteOr(input.audioLevel, 0));
  const bands = input.audioBands;
  let low = level;
  if (bands && bands.length >= C.BASS_BANDS) {
    let sum = 0;
    for (let i = 0; i < C.BASS_BANDS; i++) sum += clamp01(finiteOr(bands[i] as number, 0));
    low = clamp01((1.25 * sum) / C.BASS_BANDS);
  }
  a.bass = chase(a.bass, low, low > a.bass ? 0.03 : 0.22, dt);
  a.loud = chase(a.loud, Math.max(level, low * 0.6), 0.4, dt);
  a.fast = chase(a.fast, low, 0.02, dt);
  a.slow = chase(a.slow, low, 0.3, dt);
  a.sinceOnset += dt;
  a.onset = false;
  const jump = a.fast - a.slow;
  if (jump < C.ONSET_MARGIN * 0.3) {
    a.armed = true;
  } else if (
    a.armed &&
    a.fast > C.ONSET_MIN &&
    jump > C.ONSET_MARGIN &&
    a.sinceOnset >= C.ONSET_GAP
  ) {
    a.armed = false;
    a.sinceOnset = 0;
    a.onset = true;
  }
}
