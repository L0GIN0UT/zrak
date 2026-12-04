import { describe, expect, it } from 'vitest';
import {
  BURST_WEIGHTS,
  SPLIT_MAX_CELLS,
  DEFAULT_EFFECTS,
  TEAR_BLOCK_ROWS,
  ROW_TABLE_STRIDE,
  SCAN_AMPLITUDE,
  burstLevel,
  effectsActive,
  fillRowTable,
  glitchBurst,
  glitchBurstInto,
  mergeEffectsInto,
  hash3,
  normalizeEffects,
  pcg,
  scanGain,
  splitBluePixels,
  splitPixels,
  splitRedPixels,
  tearMaxShift,
  tearShift,
  tearStep,
  tearThreshold,
} from './effects';

describe('integer hash', () => {
  it('matches known PCG vectors (also what the GLSL computes)', () => {
    expect(pcg(0)).toBe(129708002);
    expect(pcg(1)).toBe(2831084092);
    expect(pcg(2)).toBe(2055130248);
    expect(pcg(12345)).toBe(4099845390);
    expect(pcg(4294967295)).toBe(3861530882);
  });
  it('combines three inputs with 32-bit wrap-around', () => {
    expect(hash3(0, 0, 0)).toBe(2145236065);
    expect(hash3(1, 2, 3)).toBe(3847790828);
    expect(hash3(17, 4, 99)).toBe(1187594247);
    expect(hash3(4294967295, 4294967295, 4294967295)).toBe(1763661296);
  });
});

describe('normalizeEffects', () => {
  it('defaults to all zero', () => {
    expect(normalizeEffects({})).toEqual({
      tear: 0,
      split: 0,
      scan: 0,
      seed: 0,
      splitCells: SPLIT_MAX_CELLS,
    });
    expect(effectsActive(DEFAULT_EFFECTS)).toBe(false);
  });
  it('clamps levels to 0..1 and keeps the base for NaN and non-numbers', () => {
    const base = normalizeEffects({ tear: 0.5, split: 0.25 });
    const e = normalizeEffects({ tear: 3, split: -1, scan: Number.NaN }, base);
    expect(e.tear).toBe(1);
    expect(e.split).toBe(0);
    expect(e.scan).toBe(0);
    expect(normalizeEffects({ tear: Number.NaN }, base).tear).toBe(0.5);
    expect(normalizeEffects({ tear: Infinity }, base).tear).toBe(0.5);
  });
  it('reduces the seed to an unsigned 32-bit integer', () => {
    expect(normalizeEffects({ seed: 7.9 }).seed).toBe(7);
    expect(normalizeEffects({ seed: -1 }).seed).toBe(4294967295);
    expect(normalizeEffects({ seed: Number.NaN }, normalizeEffects({ seed: 5 })).seed).toBe(5);
  });
  it('returns frozen snapshots and detects activity', () => {
    const e = normalizeEffects({ scan: 0.1 });
    expect(Object.isFrozen(e)).toBe(true);
    expect(effectsActive(e)).toBe(true);
  });
});

describe('tear', () => {
  const COLS = 168;
  const ROWS = 74;
  const shifts = (step: number, seed: number, level: number): number[] =>
    Array.from({ length: ROWS }, (_, r) => tearShift(r, step, seed, level, COLS));

  it('level 0 never shifts a row', () => {
    for (let step = 0; step < 50; step++) {
      expect(shifts(step, 3, 0).every((s) => s === 0)).toBe(true);
    }
  });
  it('shifts are whole cells within the level limit', () => {
    const limit = tearMaxShift(1, COLS);
    let seen = 0;
    for (let step = 0; step < 50; step++) {
      for (const s of shifts(step, 1, 1)) {
        expect(Number.isInteger(s)).toBe(true);
        expect(Math.abs(s)).toBeLessThanOrEqual(limit);
        if (s !== 0) seen++;
      }
    }
    expect(seen).toBeGreaterThan(0);
  });
  it('is deterministic per (step, seed) and varies with both', () => {
    expect(shifts(5, 9, 0.8)).toEqual(shifts(5, 9, 0.8));
    expect(shifts(5, 9, 0.8)).not.toEqual(shifts(6, 9, 0.8));
    expect(shifts(5, 9, 0.8)).not.toEqual(shifts(5, 10, 0.8));
  });
  it('bands are 1..4 rows, at most one per block, and more rows tear at higher levels', () => {
    const count = (level: number): number => {
      let n = 0;
      for (let step = 0; step < 40; step++)
        for (const s of shifts(step, 2, level)) n += s !== 0 ? 1 : 0;
      return n;
    };
    expect(count(1)).toBeGreaterThan(count(0.2));
    for (let step = 0; step < 40; step++) {
      const s = shifts(step, 2, 1);
      for (let b = 0; b * TEAR_BLOCK_ROWS < ROWS; b++) {
        const block = s.slice(b * TEAR_BLOCK_ROWS, (b + 1) * TEAR_BLOCK_ROWS);
        const shifted = block.filter((v) => v !== 0);
        expect(shifted.length).toBeLessThanOrEqual(TEAR_BLOCK_ROWS);
        expect(new Set(shifted).size).toBeLessThanOrEqual(1); // one band, one shift
        const first = block.findIndex((v) => v !== 0);
        if (first >= 0) {
          const last = block.length - 1 - [...block].reverse().findIndex((v) => v !== 0);
          expect(last - first + 1).toBe(shifted.length); // contiguous
        }
      }
    }
  });
  it('threshold and max shift scale with the level and grid', () => {
    expect(tearThreshold(0)).toBe(0);
    expect(tearThreshold(1)).toBeGreaterThan(tearThreshold(0.5));
    expect(tearMaxShift(1, 168)).toBeGreaterThan(tearMaxShift(1, 84));
    expect(tearMaxShift(0, 168)).toBe(1);
  });
  it('steps are discrete and clamp bad times', () => {
    expect(tearStep(0)).toBe(0);
    expect(tearStep(0.05)).toBe(0);
    expect(tearStep(1)).toBe(16);
    expect(tearStep(-3)).toBe(0);
    expect(tearStep(Number.NaN)).toBe(0);
  });
  it('steps and shifts stay valid for very large times and odd seeds', () => {
    for (const time of [1e6, 1e9, 1e12, 1e15, 1e300]) {
      const step = tearStep(time);
      expect(Number.isInteger(step)).toBe(true);
      expect(step).toBeGreaterThanOrEqual(0);
      expect(step).toBeLessThan(2 ** 32);
      expect(tearStep(time)).toBe(step);
    }
    for (const seed of [-1, 2 ** 40, 2 ** 32 + 5, 0.5, 4294967295]) {
      for (let r = 0; r < 40; r++) {
        const v = tearShift(r, tearStep(1e12), seed, 1, 168);
        expect(Number.isInteger(v)).toBe(true);
        expect(Math.abs(v)).toBeLessThanOrEqual(tearMaxShift(1, 168));
        expect(tearShift(r, tearStep(1e12), seed, 1, 168)).toBe(v);
      }
    }
    // seed -1 and 2^32 - 1 are the same 32-bit seed
    expect(tearShift(3, 7, -1, 1, 168)).toBe(tearShift(3, 7, 4294967295, 1, 168));
  });
});

describe('tear distribution at level 1', () => {
  const COLS = 168;
  const ROWS = 72; // a multiple of the block height, so every block is complete
  const blocks = ROWS / TEAR_BLOCK_ROWS;
  let affected = 0;
  let total = 0;
  const heights = [0, 0, 0, 0, 0];
  const mags: number[] = [];
  for (let seed = 0; seed < 10; seed++) {
    for (let step = 0; step < 400; step++) {
      for (let b = 0; b < blocks; b++) {
        let n = 0;
        for (let k = 0; k < TEAR_BLOCK_ROWS; k++) {
          const v = tearShift(b * TEAR_BLOCK_ROWS + k, step, seed, 1, COLS);
          total++;
          if (v !== 0) {
            n++;
            if (k === 0 || tearShift(b * TEAR_BLOCK_ROWS + k - 1, step, seed, 1, COLS) === 0) {
              mags.push(Math.abs(v)); // one magnitude per band
            }
          }
        }
        affected += n;
        if (n > 0) heights[n] = (heights[n] ?? 0) + 1;
      }
    }
  }
  it('tears about 28 % of the rows', () => {
    const share = affected / total;
    expect(share).toBeGreaterThan(0.22);
    expect(share).toBeLessThan(0.33);
  });
  it('band heights follow roughly 50/35/10/5 %', () => {
    const bands = heights.reduce((a, b) => a + b, 0);
    const p = (h: number): number => (heights[h] ?? 0) / bands;
    expect(p(1)).toBeGreaterThan(0.45);
    expect(p(1)).toBeLessThan(0.55);
    expect(p(2)).toBeGreaterThan(0.3);
    expect(p(2)).toBeLessThan(0.4);
    expect(p(3)).toBeGreaterThan(0.06);
    expect(p(3)).toBeLessThan(0.14);
    expect(p(4)).toBeGreaterThan(0.02);
    expect(p(4)).toBeLessThan(0.08);
  });
  it('most shifts are short and the longest respects the limit', () => {
    const short = mags.filter((m) => m <= 4).length / mags.length;
    expect(short).toBeGreaterThanOrEqual(0.6);
    expect(Math.max(...mags)).toBeLessThanOrEqual(Math.round(0.1 * COLS));
    expect(Math.max(...mags)).toBeGreaterThan(8); // long shifts do occur
  });
  it('supports very wide grids beyond an 8-bit field', () => {
    const cols = 4000;
    let max = 0;
    for (let step = 0; step < 300; step++) {
      for (let r = 0; r < 40; r++) max = Math.max(max, Math.abs(tearShift(r, step, 1, 1, cols)));
    }
    expect(max).toBeLessThanOrEqual(400);
    expect(max).toBeGreaterThan(255);
  });
});

describe('split and scan', () => {
  it('the split maximum stays clear of a whole cell, where the fringe would cancel', () => {
    const frac = SPLIT_MAX_CELLS - Math.floor(SPLIT_MAX_CELLS);
    expect(frac).toBeGreaterThanOrEqual(0.25);
    expect(frac).toBeLessThanOrEqual(0.75);
  });
  it('split is whole pixels, 0 only at level 0, and splits unevenly without losing a pixel', () => {
    expect(splitPixels(0, 10)).toBe(0);
    expect(splitPixels(0.01, 10)).toBe(0); // ramps from 0, no 1 px floor
    expect(splitPixels(1, 12)).toBe(Math.round(SPLIT_MAX_CELLS * 12));
    expect(splitPixels(1, 13)).toBe(Math.round(SPLIT_MAX_CELLS * 13));
    for (const t of [0, 1, 2, 3, 9]) {
      expect(splitRedPixels(t) + splitBluePixels(t)).toBe(t);
    }
  });
  it('split pixels grow monotonically with the level and reach the maximum', () => {
    for (const cellW of [7, 10, 12, 19]) {
      let prev = 0;
      for (let i = 0; i <= 100; i++) {
        const v = splitPixels(i / 100, cellW);
        expect(v).toBeGreaterThanOrEqual(prev);
        prev = v;
      }
      expect(splitPixels(0, cellW)).toBe(0);
      expect(splitPixels(1, cellW)).toBe(Math.round(SPLIT_MAX_CELLS * cellW));
    }
  });
  it('scan gain stays within its bounds over time, rows and seeds', () => {
    const upper = 1 + SCAN_AMPLITUDE * 4;
    for (let seed = 0; seed < 5; seed++) {
      for (let t = 0; t < 20; t += 0.37) {
        for (let r = 0; r < 74; r++) {
          const g = scanGain(r, 74, t, 1, seed);
          expect(g).toBeGreaterThanOrEqual(0);
          expect(g).toBeLessThanOrEqual(upper);
        }
      }
    }
  });
  it('scan bands have hard edges (a plateau, not a vignette)', () => {
    const values = Array.from({ length: 200 }, (_, r) => scanGain(r, 200, 0.3, 1, 4));
    const full = values.filter((v) => v >= 1 + SCAN_AMPLITUDE - 1e-9).length;
    expect(full).toBeGreaterThanOrEqual(8);
  });
  it('scan gain is 1 at level 0, non-negative, deterministic and moves with time', () => {
    const rows = 74;
    const at = (time: number): number[] =>
      Array.from({ length: rows }, (_, r) => scanGain(r, rows, time, 1, 4));
    expect(at(0).length).toBe(rows);
    expect(scanGain(10, rows, 3, 0, 4)).toBe(1);
    expect(at(0.3)).toEqual(at(0.3));
    expect(at(0.3)).not.toEqual(at(0.6));
    const values = at(0.3);
    expect(Math.min(...values)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...values)).toBeGreaterThan(1);
    expect(Math.min(...values)).toBeLessThan(1);
  });
});

describe('burstLevel', () => {
  const shape = { start: 2, duration: 0.6, attack: 0.05, release: 0.3 };
  it('is exactly 0 before start and from the end on', () => {
    expect(burstLevel(1.999, shape)).toBe(0);
    expect(burstLevel(2, shape)).toBe(0);
    expect(burstLevel(2.6, shape)).toBe(0);
    expect(burstLevel(9, shape)).toBe(0);
    expect(burstLevel(-1, shape)).toBe(0);
  });
  it('holds at 1 between attack and release', () => {
    expect(burstLevel(2.1, shape)).toBe(1);
    expect(burstLevel(2.29, shape)).toBe(1);
  });
  it('rises and falls monotonically', () => {
    let prev = 0;
    for (let t = 2; t <= 2.05; t += 0.005) {
      const v = burstLevel(t, shape);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
    prev = 1;
    for (let t = 2.3; t <= 2.6; t += 0.01) {
      const v = burstLevel(t, shape);
      expect(v).toBeLessThanOrEqual(prev);
      prev = v;
    }
  });
  it('scales attack and release down to fit a short duration', () => {
    const short = { start: 0, duration: 0.2 };
    for (let t = 0.01; t < 0.2; t += 0.01) {
      const v = burstLevel(t, short);
      expect(v).toBeGreaterThan(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });
  it('handles bad input', () => {
    expect(burstLevel(Number.NaN, shape)).toBe(0);
    expect(burstLevel(1, { start: 0, duration: 0 })).toBe(0);
    expect(burstLevel(1, { start: 0, duration: -1 })).toBe(0);
    expect(burstLevel(0.5, { start: 0, duration: 1, attack: 0, release: 0 })).toBe(1);
  });
});

describe('burst tail and normalisation', () => {
  const burst = { start: 3, duration: 0.6 };
  it('is gone by 92 % of the duration but keeps the middle intact', () => {
    expect(burstLevel(3 + 0.6 * 0.92, burst)).toBeLessThanOrEqual(0.02);
    expect(burstLevel(3 + 0.58, burst)).toBeLessThanOrEqual(0.001);
    expect(burstLevel(3 + 0.1, burst)).toBe(1);
    expect(burstLevel(3 + 0.2, burst)).toBe(1);
    expect(burstLevel(3 + 0.3, burst)).toBeGreaterThan(0.6);
  });
  it('non-finite attack and release use the defaults instead of holding', () => {
    const base = burstLevel(3.5, burst);
    expect(base).toBeGreaterThan(0);
    expect(base).toBeLessThan(1);
    expect(burstLevel(3.5, { ...burst, release: Number.NaN })).toBe(base);
    expect(burstLevel(3.5, { ...burst, release: Infinity })).toBe(base);
    expect(burstLevel(3.5, { ...burst, attack: Number.NaN })).toBe(base);
    expect(burstLevel(3.5, { start: Number.NaN, duration: 0.6 })).toBe(0);
    expect(burstLevel(3.5, { start: 3, duration: Number.NaN })).toBe(0);
    expect(burstLevel(3.5, { start: 3, duration: Infinity })).toBe(0);
  });
  it('glitchBurstInto writes in place and agrees with glitchBurst', () => {
    const out = { tear: 9, split: 9, scan: 9, seed: 9, splitCells: 9 };
    const b = { start: 1, duration: 0.6, strength: 0.7, seed: 5 };
    const r = glitchBurstInto(out, 1.2, b);
    expect(r).toBe(out);
    expect(out).toEqual(glitchBurst(1.2, b));
    glitchBurstInto(out, 5, b);
    expect(out).toEqual({ tear: 0, split: 0, scan: 0, seed: 5, splitCells: SPLIT_MAX_CELLS });
  });
  it('mergeEffectsInto clamps and keeps current values for bad input', () => {
    const out = { tear: 0.5, split: 0.5, scan: 0.5, seed: 4, splitCells: 2 };
    mergeEffectsInto(out, { tear: 7, split: Number.NaN, seed: -1 });
    expect(out).toEqual({ tear: 1, split: 0.5, scan: 0.5, seed: 4294967295, splitCells: 2 });
  });
});

describe('row table', () => {
  it('holds one (shift, gain) pair per row equal to the pure functions', () => {
    const rows = 74;
    const cols = 168;
    const fx = normalizeEffects({ tear: 0.9, scan: 0.7, split: 0.2, seed: 11 });
    const table = new Float32Array(rows * ROW_TABLE_STRIDE);
    for (const time of [0, 0.37, 2.5, 1234.567]) {
      fillRowTable(table, rows, cols, time, fx);
      for (let r = 0; r < rows; r++) {
        expect(table[r * 2]).toBe(tearShift(r, tearStep(time), 11, 0.9, cols));
        expect(table[r * 2 + 1]).toBe(Math.fround(scanGain(r, rows, time, 0.7, 11)));
      }
    }
  });
  it('is neutral (shift 0, gain 1) with every level at 0 and rejects a short buffer', () => {
    const rows = 30;
    const table = new Float32Array(rows * 2).fill(7);
    fillRowTable(table, rows, 100, 3, DEFAULT_EFFECTS);
    for (let r = 0; r < rows; r++) {
      expect(table[r * 2]).toBe(0);
      expect(table[r * 2 + 1]).toBe(1);
    }
    expect(() => fillRowTable(new Float32Array(10), rows, 100, 0, DEFAULT_EFFECTS)).toThrow();
  });
});

describe('glitchBurst', () => {
  const burst = { start: 1, duration: 0.6, strength: 1, seed: 3 };
  it('is all zero levels at strength 0, outside the burst and for bad strength', () => {
    const zero = { tear: 0, split: 0, scan: 0, seed: 3, splitCells: SPLIT_MAX_CELLS };
    expect(glitchBurst(1.2, { ...burst, strength: 0 })).toEqual(zero);
    expect(glitchBurst(0.5, burst)).toEqual(zero);
    expect(glitchBurst(1.6, burst)).toEqual(zero);
    expect(glitchBurst(1.2, { ...burst, strength: Number.NaN })).toEqual(zero);
  });
  it('applies the weights at the hold and scales with strength', () => {
    const e = glitchBurst(1.2, burst);
    expect(e.tear).toBeCloseTo(BURST_WEIGHTS.tear);
    expect(e.split).toBeCloseTo(BURST_WEIGHTS.split);
    expect(e.scan).toBeCloseTo(BURST_WEIGHTS.scan);
    expect(e.seed).toBe(3);
    const half = glitchBurst(1.2, { ...burst, strength: 0.5 });
    expect(half.tear).toBeCloseTo(0.5 * BURST_WEIGHTS.tear);
    expect(glitchBurst(1.2, { ...burst, strength: 9 }).tear).toBeCloseTo(BURST_WEIGHTS.tear);
  });
});

describe('splitCells', () => {
  it('defaults to SPLIT_MAX_CELLS and clamps to 0..SPLIT_LIMIT_CELLS', () => {
    expect(DEFAULT_EFFECTS.splitCells).toBe(SPLIT_MAX_CELLS);
    expect(normalizeEffects({}).splitCells).toBe(SPLIT_MAX_CELLS);
    expect(normalizeEffects({ splitCells: 3.5 }).splitCells).toBe(3.5);
    expect(normalizeEffects({ splitCells: -2 }).splitCells).toBe(0);
    expect(normalizeEffects({ splitCells: 99 }).splitCells).toBe(8);
    const base = normalizeEffects({ splitCells: 2.5 });
    expect(normalizeEffects({ splitCells: Number.NaN }, base).splitCells).toBe(2.5);
  });

  it('splitPixels follows a custom width', () => {
    expect(splitPixels(0, 10, 3.5)).toBe(0);
    expect(splitPixels(1, 12, 3.5)).toBe(42);
    expect(splitPixels(0.5, 11, 2.75)).toBe(Math.round(0.5 * 2.75 * 11));
    let prev = -1;
    for (let l = 0; l <= 1; l += 0.05) {
      const v = splitPixels(l, 12, 4.25);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
  });

  it('glitchBurst passes splitCells through and resets to the default', () => {
    const b = { start: 0, duration: 1, strength: 1 };
    expect(glitchBurst(0.5, { ...b, splitCells: 3.25 }).splitCells).toBe(3.25);
    expect(glitchBurst(0.5, b).splitCells).toBe(SPLIT_MAX_CELLS);
  });
});
