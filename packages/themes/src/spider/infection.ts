import { lattice } from '../common/noise';
import { rand4 } from '../math';
import * as C from './constants';

/**
 * Contamination of a fixed world grid (the reference grid). A cell stores its level and the time it
 * got it; the present level is derived, so healing costs nothing per step.
 */
export interface Infection {
  readonly level: Float32Array;
  readonly since: Float64Array;
  /** 0 = a blotch, 1 = a stroke. */
  readonly kind: Uint8Array;
  /** Value noise that makes the edges of a splat ragged. */
  readonly noise: Float32Array;
  strokes: number;
}

export const NOISE_SIZE = 32;
const COLS = C.GRID.cols;
const ROWS = C.GRID.rows;
const DECAY = Math.LN2 / C.HALF_LIFE;

export function createInfection(noise: Float32Array): Infection {
  return {
    level: new Float32Array(COLS * ROWS),
    since: new Float64Array(COLS * ROWS),
    kind: new Uint8Array(COLS * ROWS),
    noise,
    strokes: 0,
  };
}

/** Present level of world cell `i`. */
export function levelAt(f: Infection, i: number, time: number): number {
  const l = f.level[i] as number;
  return l > 0 ? l * Math.exp(-(time - (f.since[i] as number)) * DECAY) : 0;
}

function hit(f: Infection, i: number, value: number, kind: number, time: number): void {
  if (value <= levelAt(f, i, time) + C.REINFECT_MARGIN) return;
  f.level[i] = value;
  f.since[i] = time;
  f.kind[i] = kind;
}

/** A ragged blot around a world point, strongest in the middle. */
export function splat(
  f: Infection,
  x: number,
  y: number,
  radius: number,
  value: number,
  time: number,
): void {
  const reach = radius * 1.5;
  const c0 = Math.max(0, Math.floor((x - reach) / C.CELL_ASPECT));
  const c1 = Math.min(COLS - 1, Math.ceil((x + reach) / C.CELL_ASPECT));
  const r0 = Math.max(0, Math.floor(y - reach));
  const r1 = Math.min(ROWS - 1, Math.ceil(y + reach));
  for (let r = r0; r <= r1; r++) {
    const dy = r + 0.5 - y;
    for (let c = c0; c <= c1; c++) {
      const wx = (c + 0.5) * C.CELL_ASPECT;
      const dx = wx - x;
      const n = lattice(f.noise, NOISE_SIZE, wx * 0.42, (r + 0.5) * 0.55);
      const edge = radius * (0.25 + 1.45 * n);
      const d2 = dx * dx + dy * dy;
      if (d2 >= edge * edge) continue;
      hit(f, r * COLS + c, value * (1 - (0.55 * d2) / (edge * edge)), 0, time);
    }
  }
}

/** A broken horizontal run of line glyphs through the row of the world point. */
export function stroke(
  f: Infection,
  x: number,
  y: number,
  value: number,
  seed: number,
  time: number,
): void {
  const n = f.strokes++;
  const r = Math.floor(y);
  if (r < 0 || r >= ROWS) return;
  const [lo, hi] = C.STROKE_CELLS;
  const length = lo + Math.floor(rand4(n, 0, seed, C.CH.STROKE) * (hi - lo));
  const start = Math.floor(x / C.CELL_ASPECT - rand4(n, 1, seed, C.CH.STROKE) * length);
  const from = Math.max(0, start);
  const to = Math.min(COLS, start + length);
  for (let c = from; c < to; c++) {
    if (rand4(n, 2 + ((c - start) >> 2), seed, C.CH.STROKE) < 0.14) continue;
    hit(f, r * COLS + c, value, 1, time);
  }
}
