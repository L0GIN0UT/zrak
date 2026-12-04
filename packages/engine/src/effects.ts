/**
 * Raster-pass effects: row tearing, red/cyan channel split, scan bands, plus the burst envelope
 * helpers a host uses to drive them. Everything here is pure and deterministic: the renderer owns
 * no clock, the host passes `time` to `draw()`. Tear and scan are evaluated per cell row on the CPU
 * (`fillRowTable`) and handed to the raster shader as a table, so no hash runs on the GPU and the
 * result is bit-identical on every device.
 */

/** Serialisable effect state; every level is 0..1 and 0 disables the effect. */
export interface Effects {
  /** Horizontal row tearing: thin bands of rows shifted sideways by whole cells. */
  readonly tear: number;
  /** Red/cyan channel split: red and green+blue sampled with opposite horizontal offsets. */
  readonly split: number;
  /** Scan bands: bright/dim rows of cells travelling vertically with time. */
  readonly scan: number;
  /** Selects the pseudo-random band pattern (any integer, reduced to 32 bits). */
  readonly seed: number;
  /**
   * Total red-to-cyan separation at `split` level 1, in cell widths (0..SPLIT_LIMIT_CELLS,
   * default SPLIT_MAX_CELLS). Caveat: at whole-cell separations each copy lands on the
   * neighbouring glyph and the fringe cancels on uniform glyph fields, so prefer x.5 or x.75.
   */
  readonly splitCells: number;
}

/** Effects with writable fields, for hosts that reuse one object per frame. */
export type MutableEffects = { -readonly [K in keyof Effects]: Effects[K] };

// --- constants -----------------------------------------------------------------------------------

/** PCG hash multipliers (the 32-bit "pcg_hash" of Jarzynski & Olano, 2020). */
export const PCG_MUL = 747796405;
export const PCG_ADD = 2891336453;
export const PCG_WORD = 277803737;

/** Rows per tear block. Each block holds at most one shifted band of 1..TEAR_BLOCK_ROWS rows. */
export const TEAR_BLOCK_ROWS = 4;
/** The tear pattern changes in discrete steps this many times per second of `time`. */
export const TEAR_STEPS_PER_SECOND = 16;
/**
 * Share of tear blocks that are shifted at level 1. With the band heights below (mean 1.7 rows of
 * 4) about 0.65 * 1.7 / 4 = 28 % of all rows are torn.
 */
export const TEAR_SHARE_MAX = 0.65;
/** Band height cumulative thresholds out of 256: heights 1/2/3/4 with weights 50/35/10/5 %. */
export const TEAR_HEIGHT_CUTS = Object.freeze([128, 217, 243] as const);
/** Largest shift at level 1, as a fraction of the column count. */
export const TEAR_SHIFT_FRACTION = 0.1;
/** Short shifts are 1..TEAR_SHORT_MAX cells. */
export const TEAR_SHORT_MAX = 4;
/** A shift is long (TEAR_SHORT_MAX+1 .. max) when a 7-bit field is below this (38/128, about 30 %). */
export const TEAR_LONG_CUT = 38;
/** Resolution of the "is this block shifted" comparison (low 16 bits of the hash). */
export const TEAR_THRESHOLD_SCALE = 65536;

/**
 * Total red-to-green/blue separation at level 1, in cell widths. Keep it away from whole
 * numbers: the grid is periodic, so a one-cell separation lands each copy on the neighbouring
 * glyph and the fringe cancels in uniform glyph fields.
 */
export const SPLIT_MAX_CELLS = 0.75;
/** Upper bound of `Effects.splitCells`. */
export const SPLIT_LIMIT_CELLS = 8;

export const DEFAULT_EFFECTS: Effects = Object.freeze({
  tear: 0,
  split: 0,
  scan: 0,
  seed: 0,
  splitCells: SPLIT_MAX_CELLS,
});

/** Scan bands: count, travel speed (grid heights per second), half height (grid fraction), strength. */
export const SCAN_BANDS = 4;
export const SCAN_SPEED = 0.5;
export const SCAN_HALF_HEIGHT = 0.06;
export const SCAN_AMPLITUDE = 0.9;
/** Edge steepness: the band profile is a plateau with a ramp of 1 / SCAN_EDGE of the half height. */
export const SCAN_EDGE = 3;

// --- level handling ----------------------------------------------------------------------------

const level01 = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fallback;

const splitCellsOr = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v)
    ? Math.min(SPLIT_LIMIT_CELLS, Math.max(0, v))
    : fallback;

/**
 * Merges a patch into `out` in place (no allocation): levels are clamped to 0..1, non-finite
 * values keep the current value of `out`, the seed is reduced to an unsigned 32-bit integer.
 */
export function mergeEffectsInto(out: MutableEffects, patch: Partial<Effects>): MutableEffects {
  out.tear = level01(patch.tear, out.tear);
  out.split = level01(patch.split, out.split);
  out.scan = level01(patch.scan, out.scan);
  out.splitCells = splitCellsOr(patch.splitCells, out.splitCells);
  if (typeof patch.seed === 'number' && Number.isFinite(patch.seed)) {
    out.seed = Math.trunc(patch.seed) >>> 0;
  }
  return out;
}

/** Merges a patch into `base`: levels are clamped to 0..1, non-finite values keep the base value. */
export function normalizeEffects(
  patch: Partial<Effects>,
  base: Effects = DEFAULT_EFFECTS,
): Readonly<Effects> {
  return Object.freeze(mergeEffectsInto({ ...base }, patch));
}

/** True when at least one level is above 0 (otherwise the renderer takes its plain path). */
export function effectsActive(e: Effects): boolean {
  return e.tear > 0 || e.split > 0 || e.scan > 0;
}

// --- integer hash ------------------------------------------------------------------------------

/** 32-bit PCG hash of one unsigned integer. */
export function pcg(v: number): number {
  const state = (Math.imul(v, PCG_MUL) + PCG_ADD) >>> 0;
  const word = Math.imul(((state >>> ((state >>> 28) + 4)) ^ state) >>> 0, PCG_WORD) >>> 0;
  return ((word >>> 22) ^ word) >>> 0;
}

/** Hash of three unsigned integers: `pcg(a + pcg(b + pcg(c)))` with 32-bit wrap-around. */
export function hash3(a: number, b: number, c: number): number {
  return pcg((a + pcg((b + pcg(c)) >>> 0)) >>> 0);
}

/** Tear step index of a time in seconds (negative and non-finite times clamp to step 0). */
export function tearStep(time: number): number {
  if (!Number.isFinite(time) || time <= 0) return 0;
  return Math.floor(time * TEAR_STEPS_PER_SECOND) >>> 0;
}

/** Integer threshold on the low 16 hash bits: a block is shifted when `(h & 0xffff) < threshold`. */
export function tearThreshold(level: number): number {
  return level > 0 ? Math.round(level * TEAR_SHARE_MAX * TEAR_THRESHOLD_SCALE) : 0;
}

/** Largest shift in whole cells for a level and column count (at least 1). */
export function tearMaxShift(level: number, cols: number): number {
  return Math.max(1, Math.round(level * TEAR_SHIFT_FRACTION * cols));
}

/**
 * Sideways shift in whole cells of one row (positive = content moves right), 0 when the row is
 * not part of a torn band. Deterministic in (row block, step, seed); with level 0 always 0.
 *
 * Hash `h` of (block, step, seed): bits 0-15 selection, 16-23 band height, 24-31 band offset.
 * Second hash `h2 = pcg(h ^ k)`: bits 0-7 short magnitude, 8 sign, 9-15 short/long choice, 16-31
 * long magnitude (16 bits, so very wide grids are not limited by a byte).
 */
export function tearShift(row: number, step: number, seed: number, level: number, cols: number) {
  const threshold = tearThreshold(level);
  if (threshold === 0) return 0;
  const block = Math.floor(row / TEAR_BLOCK_ROWS);
  const h = hash3(block, step >>> 0, seed >>> 0);
  if ((h & 0xffff) >= threshold) return 0;
  const hv = (h >>> 16) & 0xff;
  const height =
    hv < TEAR_HEIGHT_CUTS[0] ? 1 : hv < TEAR_HEIGHT_CUTS[1] ? 2 : hv < TEAR_HEIGHT_CUTS[2] ? 3 : 4;
  const offset = Math.floor((((h >>> 24) & 0xff) * (TEAR_BLOCK_ROWS + 1 - height)) / 256);
  const inBlock = row - block * TEAR_BLOCK_ROWS;
  if (inBlock < offset || inBlock >= offset + height) return 0;
  const h2 = pcg((h ^ 0x9e3779b9) >>> 0);
  const max = tearMaxShift(level, cols);
  let magnitude = 1 + Math.floor(((h2 & 0xff) * Math.min(TEAR_SHORT_MAX, max)) / 256);
  if (max > TEAR_SHORT_MAX && ((h2 >>> 9) & 0x7f) < TEAR_LONG_CUT) {
    magnitude = TEAR_SHORT_MAX + 1 + Math.floor(((h2 >>> 16) * (max - TEAR_SHORT_MAX)) / 65536);
  }
  return (h2 >>> 8) & 1 ? -magnitude : magnitude;
}

/** Total red/blue separation in whole device pixels; ramps from 0 with the level. */
export function splitPixels(
  level: number,
  cellW: number,
  splitCells: number = SPLIT_MAX_CELLS,
): number {
  return level > 0 ? Math.round(level * splitCells * cellW) : 0;
}

/** Pixels the red channel image is moved right; green and blue move left by `splitBluePixels`. */
export function splitRedPixels(total: number): number {
  return (total + 1) >> 1;
}
export function splitBluePixels(total: number): number {
  return total >> 1;
}

/** Brightness factor of a cell row from the scan bands (1 = unchanged). */
export function scanGain(row: number, rows: number, time: number, level: number, seed: number) {
  if (level <= 0) return 1;
  const y = (row + 0.5) / rows;
  const t = Number.isFinite(time) ? time : 0;
  let sum = 0;
  for (let i = 0; i < SCAN_BANDS; i++) {
    const phase = (hash3(i, 0, seed >>> 0) & 0xffff) / 65536;
    const raw = t * SCAN_SPEED + (i + phase) / SCAN_BANDS;
    const centre = raw - Math.floor(raw);
    let d = Math.abs(y - centre);
    d = Math.min(d, 1 - d);
    // Plateau with a short ramp at the edges: reads as a band, not a soft vignette.
    const profile = Math.min(1, Math.max(0, (1 - d / SCAN_HALF_HEIGHT) * SCAN_EDGE));
    sum += i % 2 === 0 ? profile : -profile;
  }
  return Math.max(0, 1 + level * SCAN_AMPLITUDE * sum);
}

/** Floats per cell row in the row table: shift in cells, scan gain. */
export const ROW_TABLE_STRIDE = 2;

/**
 * Fills the per-row effect table: `out[2r]` the tear shift in whole cells (signed), `out[2r + 1]`
 * the scan gain of row r. Allocation-free; evaluated in double precision, the only rounding is the
 * store into the Float32Array. This is exactly what the raster shader reads.
 */
export function fillRowTable(
  out: Float32Array,
  rows: number,
  cols: number,
  time: number,
  effects: Effects,
): void {
  if (out.length < rows * ROW_TABLE_STRIDE) throw new Error('Row table is too small');
  const step = tearStep(time);
  for (let r = 0; r < rows; r++) {
    out[r * 2] = tearShift(r, step, effects.seed, effects.tear, cols);
    out[r * 2 + 1] = scanGain(r, rows, time, effects.scan, effects.seed);
  }
}

// --- burst envelope ----------------------------------------------------------------------------

export interface BurstShape {
  /** Start time in seconds. */
  start: number;
  /** Total length in seconds; the level is exactly 0 outside [start, start + duration]. */
  duration: number;
  /** Rise time, default 0.05 s. */
  attack?: number;
  /** Fall time, default 0.4 s. Attack and release are scaled down together to fit `duration`. */
  release?: number;
}

const smooth = (x: number): number => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
};

const finiteOr = (v: number | undefined, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;

/**
 * Envelope 0..1: eased attack, hold at 1, eased release (squared ease, so the tail is visually
 * gone well before the end), exactly 0 outside the burst. Non-finite attack/release fall back to
 * their defaults; a non-finite start, duration or time gives 0.
 */
export function burstLevel(time: number, shape: BurstShape): number {
  const { start, duration } = shape;
  if (!Number.isFinite(time) || !Number.isFinite(start) || !Number.isFinite(duration)) return 0;
  const t = time - start;
  if (duration <= 0 || t <= 0 || t >= duration) return 0;
  let attack = Math.max(0, finiteOr(shape.attack, 0.05));
  let release = Math.max(0, finiteOr(shape.release, 0.4));
  const total = attack + release;
  if (total > duration) {
    attack = (attack * duration) / total;
    release = (release * duration) / total;
  }
  const rise = attack > 0 ? smooth(t / attack) : 1;
  const fall = release > 0 ? smooth((duration - t) / release) ** 2 : 1;
  return Math.min(rise, fall);
}

/** Relative weights of the three effects in one burst (tear carries it, scan is the accent). */
export const BURST_WEIGHTS = Object.freeze({ tear: 1, split: 0.85, scan: 0.6 });

export interface GlitchBurst extends BurstShape {
  /** 0..1, scales every effect. */
  strength: number;
  /** Band pattern seed, default 0. */
  seed?: number;
  /** Total red/cyan separation at full split, in cell widths; default SPLIT_MAX_CELLS. */
  splitCells?: number;
}

/**
 * Writes the effects of one glitch burst at `time` into `out` (allocation-free): all-zero levels
 * outside the burst or at strength 0.
 */
export function glitchBurstInto(
  out: MutableEffects,
  time: number,
  burst: GlitchBurst,
): MutableEffects {
  const strength =
    typeof burst.strength === 'number' && Number.isFinite(burst.strength)
      ? Math.min(1, Math.max(0, burst.strength))
      : 0;
  const k = burstLevel(time, burst) * strength;
  out.tear = k * BURST_WEIGHTS.tear;
  out.split = k * BURST_WEIGHTS.split;
  out.scan = k * BURST_WEIGHTS.scan;
  out.seed = 0;
  out.splitCells = SPLIT_MAX_CELLS;
  return mergeEffectsInto(out, {
    seed: burst.seed ?? 0,
    splitCells: burst.splitCells ?? SPLIT_MAX_CELLS,
  });
}

/** Effects for one glitch burst at `time`: all-zero levels outside the burst or at strength 0. */
export function glitchBurst(time: number, burst: GlitchBurst): Effects {
  return Object.freeze(glitchBurstInto({ ...DEFAULT_EFFECTS }, time, burst));
}
