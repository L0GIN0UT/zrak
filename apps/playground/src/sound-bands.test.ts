import { describe, expect, it } from 'vitest';
import { BAND_MAX_HZ, BAND_MIN_HZ, reduceToBands } from './sound-bands';

const RATE = 48000;
const FFT = 2048;
const binHz = RATE / FFT;

/** Bins with one tone (full scale) at `hz` and silence elsewhere. */
function tone(hz: number, level = 255): Uint8Array {
  const bins = new Uint8Array(FFT / 2);
  bins[Math.round(hz / binHz)] = level;
  return bins;
}

describe('reduceToBands', () => {
  it('maps a tone to the band that contains it, low to high', () => {
    const out = new Float32Array(32);
    let previous = -1;
    for (const hz of [60, 120, 250, 500, 1000, 2000, 4000, 8000, 15000]) {
      reduceToBands(tone(hz), RATE, FFT, out);
      const best = out.indexOf(Math.max(...out));
      const expected = Math.floor(
        32 * (Math.log(hz / BAND_MIN_HZ) / Math.log(BAND_MAX_HZ / BAND_MIN_HZ)),
      );
      expect(Math.abs(best - expected), `${hz} Hz`).toBeLessThanOrEqual(1);
      expect(best).toBeGreaterThanOrEqual(previous);
      previous = best;
    }
  });

  it('is silent for silence and for the floor level, 1 at full scale, and always within 0..1', () => {
    const out = new Float32Array(32);
    reduceToBands(new Uint8Array(FFT / 2), RATE, FFT, out);
    expect(out.every((v) => v === 0)).toBe(true);
    reduceToBands(new Uint8Array(FFT / 2).fill(Math.round(0.3 * 255)), RATE, FFT, out);
    expect(Math.max(...out)).toBeLessThan(0.02);
    reduceToBands(new Uint8Array(FFT / 2).fill(255), RATE, FFT, out);
    expect(out.every((v) => v === 1)).toBe(true);
    reduceToBands(Float64Array.from([NaN, Infinity, -5, 1e9]), RATE, FFT, out);
    expect(out.every((v) => v >= 0 && v <= 1)).toBe(true);
  });

  it('is pure, handles any band count and short bin arrays, and writes only out.length values', () => {
    const bins = tone(440);
    const a = new Float32Array(32);
    const b = new Float32Array(32);
    reduceToBands(bins, RATE, FFT, a);
    reduceToBands(bins, RATE, FFT, b);
    expect(Array.from(a)).toEqual(Array.from(b));
    const small = new Float32Array(8);
    reduceToBands(bins, RATE, FFT, small);
    expect(Math.max(...small)).toBeGreaterThan(0.9);
    const short = new Float32Array(32);
    reduceToBands(new Uint8Array(4).fill(200), RATE, FFT, short);
    expect(short.every((v) => Number.isFinite(v))).toBe(true);
    const empty = new Float32Array(32);
    reduceToBands([], RATE, FFT, empty);
    expect(empty.every((v) => v === 0)).toBe(true);
  });
});
