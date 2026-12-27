import { buildColorLut } from '../common/color';
import { buildRampLut, checkCoverageFinite, checkRampShape, coverageMatches } from '../common/ramp';
import { hash4 } from '../math';
import type { ThemeSurface } from '../types';
import * as C from './constants';

export const SPIDER_CHARSET = ` ${[...new Set(C.BODY_RAMP + C.SCRAMBLE_SET + C.STROKE_SET + C.FIELD_SET)].join('')}`;

export const BODY_COLORS = buildColorLut(C.BODY_STOPS);
export const INFECTION_COLORS = buildColorLut(C.INFECTION_STOPS);
export const LUT_N = 256;
/** Slots of `prim` after the shape: the frame's glow reach, glow pulse and halo width. */
export const PRIM_GLOW = 9;
export const PRIM_PULSE = 10;
export const PRIM_HALO = 11;
/** Cells the rows of the shape being drawn slip sideways (a desynced limb), else 0. */
export const PRIM_SLIP = 12;
export const AGE_N = C.AGE_HZ * C.AGE_SECONDS;
/** Level left after `i / AGE_HZ` seconds. */
export const DECAY = new Float32Array(AGE_N);
/** Glyph changes a cell has made after `i / AGE_HZ` seconds: fast at first, then it stands still. */
export const CHANGES = new Float32Array(AGE_N);
for (let i = 0; i < AGE_N; i++) {
  const age = i / C.AGE_HZ;
  DECAY[i] = Math.pow(0.5, age / C.HALF_LIFE);
  CHANGES[i] = C.SCRAMBLE_CHANGES * (1 - Math.exp(-age / C.SCRAMBLE_TC));
}

/** Per-surface data and scratch buffers of `render`. */
export interface SpiderTables {
  readonly cols: number;
  readonly rows: number;
  readonly cellAspect: number;
  chars: readonly string[] | null;
  coverage: readonly number[] | null;
  readonly lut: Uint16Array;
  readonly lutCoverage: Float32Array;
  readonly scramble: Uint16Array;
  readonly strokes: Uint16Array;
  readonly field: Uint16Array;
  /** Static per-cell hash. */
  readonly hash: Uint32Array;
  /** Infection grid cell of every surface cell (-1 = outside the world). */
  readonly map: Int32Array;
  /** World position of the cell centres. */
  readonly colX: Float32Array;
  readonly rowY: Float32Array;
  /** Spider coverage buffers of the frame: brightness, crimson share and glow. */
  readonly lum: Float32Array;
  readonly mark: Float32Array;
  readonly glow: Float32Array;
  /** Parameters of the shape being drawn and of the frame (see `raster`). */
  readonly prim: Float64Array;
}

function glyphsOf(set: string, chars: readonly string[]): Uint16Array {
  const out: number[] = [];
  for (const ch of set) {
    const i = chars.indexOf(ch);
    if (i > 0) out.push(i);
  }
  if (out.length === 0) throw new Error('spider theme: the surface charset lacks its glyphs');
  return Uint16Array.from(out);
}

function buildTables(seed: number, surface: ThemeSurface): SpiderTables {
  const { cols, rows, cellAspect, chars, coverage } = surface;
  checkRampShape('spider', chars, coverage);
  checkCoverageFinite('spider', coverage);
  const lut = new Uint16Array(LUT_N);
  buildRampLut('spider', lut, [...C.BODY_RAMP], chars, coverage);
  const n = cols * rows;
  const cellH = C.WORLD_H / Math.max(1, rows);
  const cellW = cellAspect * cellH;
  const colX = new Float32Array(cols);
  const rowY = new Float32Array(rows);
  for (let c = 0; c < cols; c++) colX[c] = C.WORLD_W / 2 + (c + 0.5 - cols / 2) * cellW;
  for (let r = 0; r < rows; r++) rowY[r] = (r + 0.5) * cellH;
  const map = new Int32Array(n);
  const hash = new Uint32Array(n);
  for (let r = 0; r < rows; r++) {
    const fr = Math.floor(rowY[r] as number);
    for (let c = 0; c < cols; c++) {
      const fc = Math.floor((colX[c] as number) / C.CELL_ASPECT);
      const inside = fc >= 0 && fc < C.GRID.cols && fr >= 0 && fr < C.GRID.rows;
      map[r * cols + c] = inside ? fr * C.GRID.cols + fc : -1;
      hash[r * cols + c] = hash4(c, r, seed, C.CH.CELL);
    }
  }
  return {
    cols,
    rows,
    cellAspect,
    chars,
    coverage,
    lut,
    lutCoverage: Float32Array.from(coverage),
    scramble: glyphsOf(C.SCRAMBLE_SET, chars),
    strokes: glyphsOf(C.STROKE_SET, chars),
    field: glyphsOf(C.FIELD_SET, chars),
    hash,
    map,
    colX,
    rowY,
    lum: new Float32Array(n),
    mark: new Float32Array(n),
    glow: new Float32Array(n),
    prim: new Float64Array(13),
  };
}

/** The tables of this surface; rebuilt only when the grid or the ramp changes. */
export function ensureTables(
  old: SpiderTables | null,
  seed: number,
  surface: ThemeSurface,
): SpiderTables {
  if (
    old &&
    old.cols === surface.cols &&
    old.rows === surface.rows &&
    old.cellAspect === surface.cellAspect
  ) {
    if (old.chars === surface.chars && old.coverage === surface.coverage) return old;
    if (coverageMatches(old.lutCoverage, surface.coverage)) {
      old.chars = surface.chars;
      old.coverage = surface.coverage;
      return old;
    }
  }
  return buildTables(seed, surface);
}
