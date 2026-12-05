import { clamp01, rand4 } from '../math';
import * as C from './constants';

/**
 * A seeded pseudo-song as a function of time: 32 log-spaced band energies (0..1) the way a real
 * analyser would report them. 120 BPM, a 32 s loop: intro (pad and arpeggio), verse (kick, snare on
 * the backbeat, off-beat hats), build (snare roll, a rising noise sweep), drop (hard kick, bass line,
 * 16th hats, melody) and a short outro. Used by the scripts and by hosts that want demo audio.
 */
export const SONG_LENGTH = 32;
const BEAT = 0.5;
const SEED = 7;

const U = Float32Array.from({ length: C.BANDS }, (_, b) => b / (C.BANDS - 1));
const gauss = (u: number, c: number, w: number): number => Math.exp(-((u - c) * (u - c)) / (w * w));
/** A pentatonic scale as band positions of the melody note (semitone steps ~ 0.03 of the axis). */
const SCALE = [0, 2, 4, 7, 9, 12, 14, 16];
const BASS = [0.07, 0.07, 0.1, 0.07, 0.09, 0.07, 0.12, 0.1];

export function songBands(time: number, out: { [i: number]: number }): void {
  const t = ((time % SONG_LENGTH) + SONG_LENGTH) % SONG_LENGTH;
  const beatPos = t / BEAT;
  const k = Math.floor(beatPos);
  const tau = (beatPos - k) * BEAT;

  const kickOn = t < 2 || t >= 30 ? 0 : t >= 28 ? 0.6 : t >= 16 ? 1 : 0.78;
  const snareOn = t >= 4 && t < 28 ? (t >= 16 ? 1 : 0.7) : 0;
  const hatOn = t >= 4 && t < 28 ? (t >= 16 ? 1 : 0.6) : 0;
  const bassOn = t >= 16 && t < 28 ? 1 : t >= 8 && t < 16 ? 0.45 : 0;
  const melOn = t >= 2 && t < 30 ? (t >= 16 ? 1 : t >= 8 ? 0.7 : 0.45) : 0;
  const riser = t >= 12 && t < 16 ? (t - 12) / 4 : 0;
  const pad = t < 2 ? 0.6 + 0.2 * t : t >= 28 ? 0.8 * (1 - (t - 28) / 4) : 0.8;

  // Kick on every beat: a soft attack, a body in the lows and a short broadband click.
  const kickEnv = (1 - Math.exp(-tau / 0.006)) * Math.exp(-tau / 0.11);
  const click = Math.exp(-tau / 0.018);
  const kickAmp = kickOn * (0.82 + 0.18 * rand4(k, 0, SEED, 1)) * (k % 8 === 7 && t < 16 ? 0 : 1);
  // Snare on the backbeat (and a roll in the build): broadband mid and high noise.
  const roll = t >= 12 && t < 16;
  const snareBeat = roll ? beatPos * 2 : beatPos;
  const sk = Math.floor(snareBeat);
  const sTau = (snareBeat - sk) * (roll ? BEAT / 2 : BEAT);
  const snareHit = roll ? 0.5 + 0.5 * riser : (k & 1) === 1 ? 1 : 0;
  const snareEnv =
    snareOn > 0 || roll ? Math.exp(-sTau / 0.12) * snareHit * Math.max(snareOn, roll ? 0.8 : 0) : 0;
  // Hats: off-beats (8ths in the verse, 16ths in the drop).
  const hatStep = t >= 16 && t < 28 ? BEAT / 2 : BEAT;
  const hatPhase = (tau + (hatStep === BEAT ? BEAT / 2 : 0)) % hatStep;
  const hatEnv =
    hatOn > 0
      ? Math.exp(-hatPhase / 0.04) *
        (0.7 + 0.3 * rand4(Math.floor(t / hatStep), 3, SEED, 4)) *
        hatOn
      : 0;
  // Bass line (one note per beat) and a melody (one note per 8th, with a decaying pluck).
  const bassU = BASS[k & 7] as number;
  const bassEnv = bassOn * (0.55 + 0.45 * Math.exp(-tau / 0.35));
  const j = Math.floor(t * 4);
  const jTau = (t * 4 - j) * 0.25;
  const noteIdx = Math.floor(rand4(j, 0, SEED, 5) * SCALE.length);
  const melU = 0.36 + 0.0125 * (SCALE[noteIdx] as number) + 0.03 * Math.sin(t * 0.7);
  const melEnv =
    melOn * (0.45 + 0.55 * Math.exp(-jTau / 0.22)) * (rand4(j, 1, SEED, 6) < 0.18 ? 0.25 : 1);
  const sway = 0.9 + 0.1 * Math.sin(t * 1.3);

  for (let b = 0; b < C.BANDS; b++) {
    const u = U[b] as number;
    let v = 0;
    v +=
      kickAmp *
      (kickEnv * (gauss(u, 0.05, 0.085) + 0.16 * gauss(u, 0.18, 0.07)) +
        0.2 * click * Math.exp(-7 * u));
    const nz = 0.7 + 0.3 * rand4(b, sk, SEED, 2);
    v += 0.62 * snareEnv * nz * (0.55 * gauss(u, 0.3, 0.12) + 0.65 * gauss(u, 0.62, 0.28));
    const hz = 0.6 + 0.4 * rand4(b, Math.floor(t / hatStep), SEED, 3);
    v += 0.5 * hatEnv * hz * (0.15 + 0.85 * clamp01((u - 0.5) / 0.3));
    v += 0.7 * bassEnv * (gauss(u, bassU, 0.045) + 0.35 * gauss(u, bassU + 0.12, 0.05));
    v +=
      0.5 *
      melEnv *
      (gauss(u, melU, 0.035) +
        0.5 * gauss(u, melU + 0.17, 0.04) +
        0.2 * gauss(u, melU + 0.3, 0.05));
    v += 0.13 * pad * sway * (gauss(u, 0.2, 0.17) + 0.7 * gauss(u, 0.5, 0.2));
    v +=
      riser * 0.4 * clamp01((u - 0.3) / 0.4) * (0.6 + 0.4 * rand4(b, Math.floor(t * 20), SEED, 7));
    v *= 1 - 0.3 * u;
    out[b] = v > 1 ? 1 : v;
  }
}
