import { rand4 } from '../math';
import type { ThemeSurface } from '../types';
import * as C from './constants';
import { CH, FIELD_COLS, FIELD_ROWS } from './state';

/** The glyphs the theme draws with: the printable ASCII set (the ramp picks by brightness). */
export const SWARM_CHARSET = ` ${Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i)).join('')}`;

/** Colour ramp as a 256-entry RGB table. */
function buildColorLut(stops: readonly (readonly [number, number, number, number])[]): Uint8Array {
  const lut = new Uint8Array(256 * 3);
  let j = 0;
  for (let i = 0; i < 256; i++) {
    const v = i / 255;
    while (j < stops.length - 2 && v > ((stops[j + 1] as readonly number[])[0] as number)) j++;
    const a = stops[j] as readonly [number, number, number, number];
    const b = stops[j + 1] as readonly [number, number, number, number];
    const m = Math.min(1, Math.max(0, (v - a[0]) / (b[0] - a[0])));
    for (let k = 0; k < 3; k++) {
      lut[i * 3 + k] = Math.round(
        (a[k + 1] as number) + ((b[k + 1] as number) - (a[k + 1] as number)) * m,
      );
    }
  }
  return lut;
}

/** Per-surface data, built once so that `render` only does lookups. */
export interface SwarmTables {
  readonly cols: number;
  readonly rows: number;
  readonly cellAspect: number;
  /** Brightness -> glyph index, linear in ink coverage; entry 0 is the empty cell. */
  readonly lut: Uint16Array;
  readonly lutCoverage: Float32Array;
  lutBuilt: boolean;
  /** One ramp step as a share of full brightness (the unit of the dither). */
  lutStep: number;
  chars: readonly string[] | null;
  /** Static per-cell noise 0..255 (dither of the glyph lookup). */
  readonly noise: Uint8Array;
  readonly body: Uint8Array;
  readonly trail: Uint8Array;
  /** Tone curve `1 - exp(-k x)` sampled over 0..TONE_RANGE. */
  readonly tone: Float32Array;
  /** Field cell of every surface cell (-1 = outside the world). */
  readonly map: Int32Array;
  /** World position of the cell centres. */
  readonly colX: Float32Array;
  /** Per-row scratch of the shock bands: gain, add, ice and band weight per column. */
  readonly shMul: Float32Array;
  readonly shAdd: Float32Array;
  readonly shIce: Float32Array;
  readonly shBand: Float32Array;
  readonly rowY: Float32Array;
}

export function buildTables(
  seed: number,
  cols: number,
  rows: number,
  cellAspect: number,
  rampLength: number,
): SwarmTables {
  const noise = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      noise[r * cols + c] = Math.floor(rand4(c, r, seed, CH.NOISE) * 256);
    }
  }
  const tone = new Float32Array(C.TONE_N);
  for (let i = 0; i < C.TONE_N; i++) {
    const x = (i * C.TONE_RANGE) / C.TONE_N;
    tone[i] = x / (x + C.TONE_K);
  }
  // one world unit is a row; a cell is `cellH` units tall and `cellW` wide (circles stay circles)
  const cellH = C.WORLD_H / rows;
  const cellW = cellAspect * cellH;
  const colX = new Float32Array(cols);
  const rowY = new Float32Array(rows);
  for (let c = 0; c < cols; c++) colX[c] = C.WORLD_W / 2 + (c + 0.5 - cols / 2) * cellW;
  for (let r = 0; r < rows; r++) rowY[r] = (r + 0.5) * cellH;
  const map = new Int32Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    const fr = Math.round((rowY[r] as number) - 0.5);
    for (let c = 0; c < cols; c++) {
      const fc = Math.round((colX[c] as number) / C.CELL_ASPECT - 0.5);
      map[r * cols + c] =
        fc < 0 || fc >= FIELD_COLS || fr < 0 || fr >= FIELD_ROWS ? -1 : fr * FIELD_COLS + fc;
    }
  }
  return {
    cols,
    rows,
    cellAspect,
    lut: new Uint16Array(C.LUT_N),
    lutCoverage: new Float32Array(rampLength),
    lutBuilt: false,
    lutStep: 1,
    chars: null,
    noise,
    body: buildColorLut(C.BODY_STOPS),
    trail: buildColorLut(C.TRAIL_STOPS),
    tone,
    map,
    colX,
    shMul: new Float32Array(cols).fill(1),
    shAdd: new Float32Array(cols),
    shIce: new Float32Array(cols),
    shBand: new Float32Array(cols),
    rowY,
  };
}

function sameCoverage(t: SwarmTables, coverage: readonly number[]): boolean {
  if (t.lutCoverage.length !== coverage.length) return false;
  for (let i = 0; i < coverage.length; i++) {
    if (t.lutCoverage[i] !== Math.fround(coverage[i] as number)) return false;
  }
  return true;
}

/**
 * Makes the brightness lookup match the surface ramp: entry `k` is the `RAMP_CHARS` glyph whose
 * coverage is nearest to `k / (LUT_N - 1)` of the densest one, never the empty cell for `k > 0`.
 */
export function ensureLut(t: SwarmTables, surface: ThemeSurface): void {
  const { chars, coverage } = surface;
  const n = coverage.length;
  if (n < 2) throw new Error('swarm theme: the surface has no glyph coverage');
  if (chars.length !== n) {
    throw new Error(`swarm theme: ${chars.length} characters but ${n} coverage values`);
  }
  t.chars = chars;
  if (t.lutBuilt && sameCoverage(t, coverage)) return;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(coverage[i])) {
      throw new Error(`swarm theme: the coverage of glyph ${i} is not a finite number`);
    }
  }
  for (let i = 0; i < n; i++) t.lutCoverage[i] = coverage[i] as number;
  const cand: number[] = [];
  for (const ch of C.RAMP_CHARS) {
    const index = chars.indexOf(ch);
    if (index > 0) cand.push(index);
  }
  if (cand.length < 2) throw new Error('swarm theme: the surface charset lacks the ramp glyphs');
  cand.sort((a, b) => (coverage[a] as number) - (coverage[b] as number) || a - b);
  const max = coverage[cand[cand.length - 1] as number] as number;
  t.lut[0] = 0;
  let j = 0;
  for (let k = 1; k < C.LUT_N; k++) {
    const goal = (k / (C.LUT_N - 1)) * max;
    while (
      j < cand.length - 1 &&
      Math.abs((coverage[cand[j + 1] as number] as number) - goal) <=
        Math.abs((coverage[cand[j] as number] as number) - goal)
    ) {
      j++;
    }
    t.lut[k] = cand[j] as number;
  }
  t.lutStep = 1 / (cand.length - 1);
  t.lutBuilt = true;
}

/** The tables of a surface (rebuilt only when the grid, its aspect or the ramp length changes). */
export function ensureTables(
  current: SwarmTables | null,
  seed: number,
  surface: ThemeSurface,
): SwarmTables {
  const { cols, rows, cellAspect } = surface;
  if (
    current &&
    current.cols === cols &&
    current.rows === rows &&
    current.cellAspect === cellAspect &&
    current.lutCoverage.length === surface.coverage.length
  ) {
    return current;
  }
  return buildTables(seed, cols, rows, cellAspect, surface.coverage.length);
}
