/**
 * Raster-pass effects: row tearing, red/cyan channel split, scan bands, plus the burst envelope
 * helpers a host uses to drive them. Everything here is pure and deterministic: the renderer owns
 * no clock, the host passes `time` to `draw()`. The GLSL in shaders.ts mirrors the integer hash
 * and the tear/scan selection below; the constants are exported from here so there is one source.
 */

/** Serialisable effect state; every level is 0..1 and 0 disables the effect. */
export interface Effects {
  /** Horizontal row tearing: bands of rows shifted sideways by whole cells. */
  readonly tear: number;
  /** Red/cyan channel split: red and green+blue sampled with opposite horizontal offsets. */
  readonly split: number;
  /** Scan bands: bright/dim rows of cells travelling vertically with time. */
  readonly scan: number;
  /** Selects the pseudo-random band pattern (any integer, reduced to 32 bits). */
  readonly seed: number;
}

export const DEFAULT_EFFECTS: Effects = Object.freeze({ tear: 0, split: 0, scan: 0, seed: 0 });

// --- constants shared with GLSL (drift-guarded in shaders.test.ts) -----------------------------

/** PCG hash multipliers (the 32-bit "pcg_hash" of Jarzynski & Olano, 2020). */
export const PCG_MUL = 747796405;
export const PCG_ADD = 2891336453;
export const PCG_WORD = 277803737;

/**
 * Rows per tear block. Each block holds at most one shifted band of 1..TEAR_BLOCK_ROWS rows. The
 * bit layout of `tearShift` encodes the band height in two bits, so this must stay 4.
 */
export const TEAR_BLOCK_ROWS = 4;
/** The tear pattern changes in discrete steps this many times per second of `time`. */
export const TEAR_STEPS_PER_SECOND = 16;
/** Share of tear blocks that are shifted at level 1. */
export const TEAR_SHARE_MAX = 0.45;
/** Largest shift at level 1, as a fraction of the column count. */
export const TEAR_SHIFT_FRACTION = 0.1;
/** Resolution of the "is this block shifted" comparison (low 16 bits of the hash). */
export const TEAR_THRESHOLD_SCALE = 65536;

/** Total red-to-green/blue separation at level 1, in cell widths. */
export const SPLIT_MAX_CELLS = 0.75;

/** Scan bands: count, travel speed (grid heights per second), half height (grid fraction), strength. */
export const SCAN_BANDS = 4;
export const SCAN_SPEED = 0.25;
export const SCAN_HALF_HEIGHT = 0.045;
export const SCAN_AMPLITUDE = 0.9;

// --- level handling ----------------------------------------------------------------------------

const level01 = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fallback;

/** Merges a patch into `base`: levels are clamped to 0..1, non-finite values keep the base value. */
export function normalizeEffects(
  patch: Partial<Effects>,
  base: Effects = DEFAULT_EFFECTS,
): Readonly<Effects> {
  const seed =
    typeof patch.seed === 'number' && Number.isFinite(patch.seed)
      ? Math.trunc(patch.seed) >>> 0
      : base.seed;
  return Object.freeze({
    tear: level01(patch.tear, base.tear),
    split: level01(patch.split, base.split),
    scan: level01(patch.scan, base.scan),
    seed,
  });
}

/** True when at least one level is above 0 (otherwise the renderer takes its plain path). */
export function effectsActive(e: Effects): boolean {
  return e.tear > 0 || e.split > 0 || e.scan > 0;
}

// --- integer hash (mirrored in GLSL) -----------------------------------------------------------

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
 * Hash bits: 0-15 selection, 16-23 magnitude, 24 sign, 25-26 band height - 1, 27-28 band offset.
 */
export function tearShift(row: number, step: number, seed: number, level: number, cols: number) {
  const threshold = tearThreshold(level);
  if (threshold === 0) return 0;
  const block = Math.floor(row / TEAR_BLOCK_ROWS);
  const h = hash3(block, step >>> 0, seed >>> 0);
  if ((h & 0xffff) >= threshold) return 0;
  const height = 1 + ((h >>> 25) & 3);
  const offset = ((h >>> 27) & 3) % (TEAR_BLOCK_ROWS + 1 - height);
  const inBlock = row - block * TEAR_BLOCK_ROWS;
  if (inBlock < offset || inBlock >= offset + height) return 0;
  const magnitude = 1 + (((h >>> 16) & 0xff) % tearMaxShift(level, cols));
  return (h >>> 24) & 1 ? -magnitude : magnitude;
}

/** Total red/blue separation in whole device pixels (0 only at level 0). */
export function splitPixels(level: number, cellW: number): number {
  return level > 0 ? Math.max(1, Math.round(level * SPLIT_MAX_CELLS * cellW)) : 0;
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
    const profile = Math.max(0, 1 - d / SCAN_HALF_HEIGHT);
    sum += i % 2 === 0 ? profile : -profile;
  }
  return Math.max(0, 1 + level * SCAN_AMPLITUDE * sum);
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

/** Envelope 0..1: eased attack, hold at 1, eased release, exactly 0 outside the burst. */
export function burstLevel(time: number, shape: BurstShape): number {
  const { start, duration } = shape;
  if (!Number.isFinite(time) || !Number.isFinite(start) || !Number.isFinite(duration)) return 0;
  const t = time - start;
  if (duration <= 0 || t <= 0 || t >= duration) return 0;
  let attack = Math.max(0, shape.attack ?? 0.05);
  let release = Math.max(0, shape.release ?? 0.4);
  const total = attack + release;
  if (total > duration) {
    attack = (attack * duration) / total;
    release = (release * duration) / total;
  }
  const rise = attack > 0 ? smooth(t / attack) : 1;
  const fall = release > 0 ? smooth((duration - t) / release) : 1;
  return Math.min(rise, fall);
}

/** Relative weights of the three effects in one burst (tear carries it, scan is the accent). */
export const BURST_WEIGHTS = Object.freeze({ tear: 1, split: 0.85, scan: 0.6 });

export interface GlitchBurst extends BurstShape {
  /** 0..1, scales every effect. */
  strength: number;
  /** Band pattern seed, default 0. */
  seed?: number;
}

/** Effects for one glitch burst at `time`: all-zero levels outside the burst or at strength 0. */
export function glitchBurst(time: number, burst: GlitchBurst): Effects {
  const strength =
    typeof burst.strength === 'number' && Number.isFinite(burst.strength)
      ? Math.min(1, Math.max(0, burst.strength))
      : 0;
  const k = burstLevel(time, burst) * strength;
  return normalizeEffects({
    tear: k * BURST_WEIGHTS.tear,
    split: k * BURST_WEIGHTS.split,
    scan: k * BURST_WEIGHTS.scan,
    seed: burst.seed ?? 0,
  });
}
