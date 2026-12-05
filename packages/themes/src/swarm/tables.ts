import { buildColorLut } from '../common/color';
import { buildRampLut, checkCoverageFinite, checkRampShape, coverageMatches } from '../common/ramp';
import { rand4 } from '../math';
import type { ThemeSurface } from '../types';
import * as C from './constants';
import { CH, FIELD_COLS, FIELD_ROWS } from './state';

/** The glyphs the theme draws with: the printable ASCII set (the ramp picks by brightness). */
export const SWARM_CHARSET = ` ${Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i)).join('')}`;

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
  /** The surface coverage array the lookup was built for (the host reuses it while the ramp is unchanged). */
  coverage: readonly number[] | null;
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
  /** Live shocks of the frame being drawn (scratch): origin, radius, amplitude, band width, ice flag. */
  readonly liveX: Float64Array;
  readonly liveY: Float64Array;
  readonly liveR: Float64Array;
  readonly liveA: Float64Array;
  readonly liveW: Float64Array;
  readonly liveIce: Uint8Array;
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
    coverage: null,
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
    liveX: new Float64Array(C.MAX_SHOCKS),
    liveY: new Float64Array(C.MAX_SHOCKS),
    liveR: new Float64Array(C.MAX_SHOCKS),
    liveA: new Float64Array(C.MAX_SHOCKS),
    liveW: new Float64Array(C.MAX_SHOCKS),
    liveIce: new Uint8Array(C.MAX_SHOCKS),
  };
}

/**
 * Makes the brightness lookup match the surface ramp: entry `k` is the `RAMP_CHARS` glyph whose
 * coverage is nearest to `k / (LUT_N - 1)` of the densest one, never the empty cell for `k > 0`.
 */
export function ensureLut(t: SwarmTables, surface: ThemeSurface): void {
  const { chars, coverage } = surface;
  const n = coverage.length;
  checkRampShape('swarm', chars, coverage);
  t.chars = chars;
  if (t.lutBuilt && (t.coverage === coverage || coverageMatches(t.lutCoverage, coverage))) {
    t.coverage = coverage;
    return;
  }
  checkCoverageFinite('swarm', coverage);
  for (let i = 0; i < n; i++) t.lutCoverage[i] = coverage[i] as number;
  t.lutStep = buildRampLut('swarm', t.lut, C.RAMP_CHARS, chars, coverage);
  t.coverage = coverage;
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
