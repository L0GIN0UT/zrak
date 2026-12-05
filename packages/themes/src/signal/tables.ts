import { buildColorLut } from '../common/color';
import { buildRampLut, checkCoverageFinite, checkRampShape, coverageMatches } from '../common/ramp';
import { rand4 } from '../math';
import type { ThemeSurface } from '../types';
import * as C from './constants';
import { CH } from './state';

/** The glyphs the theme draws with: the printable ASCII set (the ramp picks by brightness). */
export const SIGNAL_CHARSET = ` ${Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i)).join('')}`;

/** Geometry of the analyser panel for a grid size (see `layoutFor` in render). */
export interface Layout {
  on: boolean;
  heatTop: number;
  eqTop: number;
  base: number;
  refl: number;
  scale: number;
  /** Rows of the analyser panel (top row to baseline, inclusive). */
  eqH: number;
}

/**
 * Two-entry cache of `heatE` (one frame): the bands of the two entries and the next slot to replace;
 * `f` holds the doubles: [distance in, value out, distance 0, value 0, distance 1, value 1].
 */
export interface HeatCache {
  b0: number;
  b1: number;
  flip: number;
  readonly f: Float64Array;
}

/** Per-surface data, built once so that `render` only does lookups. */
export interface SignalTables {
  readonly cols: number;
  readonly rows: number;
  /** Glyph index of every ASCII code (0 when the surface lacks it). */
  readonly ascii: Uint16Array;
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
  /** Colour ramps (256 RGB entries each): heat, analyser. */
  readonly hot: Uint8Array;
  readonly eq: Uint8Array;
  /** Per column: the band whose bar covers it (-1 = margin; `colGap` marks the gap column of a slot) and the shock level. */
  readonly colBand: Int16Array;
  readonly colGap: Uint8Array;
  /** Per column: 0..1, 1 at the slot edge (the heat map dims there so the bar columns stay readable). */
  readonly colAlign: Float32Array;
  /** Per column: 0 plain, 1 first column of a bar (lit), 2 last column (shaded). */
  readonly colEdge: Uint8Array;
  /** Per column: height (rows above the baseline) where the heat starts, and the hot core there (peak brightness, length in rows). */
  readonly colTip: Float32Array;
  readonly colCore0: Float32Array;
  readonly colCoreLen: Float32Array;
  readonly colShock: Float32Array;
  /** Per band: bar height, cap height (rows), core peak and length, and the first / last column of the bar. */
  readonly bandH: Float32Array;
  readonly bandCore0: Float32Array;
  readonly bandCoreLen: Float32Array;
  /** Per band: row of the peak cap (-1 = no cap). */
  readonly bandCapR: Int16Array;
  readonly bandC0: Int16Array;
  readonly bandC1: Int16Array;
  /** Heat age (s) and cooling gain by distance above the tip (rows, index 0 = the tip). */
  readonly ageT: Float32Array;
  readonly coolT: Float32Array;
  /** Per panel row: fade near the top and height share. */
  readonly rowFade: Float32Array;
  readonly rowUp: Float32Array;
  /** Mutable scratch of one render: the panel layout and the heat cache. */
  readonly layout: Layout;
  readonly heat: HeatCache;
  /** Scratch row for glitch slips. */
  readonly rowGlyphs: Uint16Array;
  readonly rowColors: Uint8Array;
}

export function buildTables(
  seed: number,
  cols: number,
  rows: number,
  rampLength: number,
): SignalTables {
  const noise = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      noise[r * cols + c] = Math.floor(rand4(c, r, seed, CH.NOISE) * 256);
    }
  }
  return {
    cols,
    rows,
    ascii: new Uint16Array(128),
    lut: new Uint16Array(C.LUT_N),
    lutCoverage: new Float32Array(rampLength),
    lutBuilt: false,
    lutStep: 1,
    chars: null,
    coverage: null,
    noise,
    hot: buildColorLut(C.HEAT_STOPS),
    eq: buildColorLut(C.EQ_STOPS),
    colBand: new Int16Array(cols),
    colGap: new Uint8Array(cols),
    colAlign: new Float32Array(cols),
    colEdge: new Uint8Array(cols),
    colTip: new Float32Array(cols),
    colCore0: new Float32Array(cols),
    colCoreLen: new Float32Array(cols),
    colShock: new Float32Array(cols),
    bandH: new Float32Array(C.BANDS),
    bandCore0: new Float32Array(C.BANDS),
    bandCoreLen: new Float32Array(C.BANDS),
    bandCapR: new Int16Array(C.BANDS),
    bandC0: new Int16Array(C.BANDS),
    bandC1: new Int16Array(C.BANDS),
    ageT: new Float32Array(rows + 2),
    coolT: new Float32Array(rows + 2),
    rowFade: new Float32Array(rows),
    rowUp: new Float32Array(rows),
    layout: { on: false, heatTop: 0, eqTop: 0, base: 0, refl: 0, scale: 0, eqH: 1 },
    heat: { b0: -1, b1: -1, flip: 0, f: new Float64Array(6) },
    rowGlyphs: new Uint16Array(cols),
    rowColors: new Uint8Array(cols * 3),
  };
}

/**
 * Makes the brightness lookup match the surface ramp: entry `k` is the `RAMP_CHARS` glyph whose
 * coverage is nearest to `k / (LUT_N - 1)` of the densest one (ties go to the denser glyph), never
 * the empty cell for `k > 0`. Does nothing when the surface is unchanged.
 */
export function ensureLut(t: SignalTables, surface: ThemeSurface): void {
  const { chars, coverage } = surface;
  const n = coverage.length;
  checkRampShape('signal', chars, coverage);
  if (t.chars !== chars) {
    t.ascii.fill(0);
    for (let i = 1; i < chars.length; i++) {
      const code = (chars[i] as string).charCodeAt(0);
      if ((chars[i] as string).length === 1 && code < 128 && t.ascii[code] === 0) t.ascii[code] = i;
    }
    for (const ch of '-|+=.:') {
      if (t.ascii[ch.charCodeAt(0)] === 0) {
        throw new Error('signal theme: the surface charset has no "' + ch + '" glyph');
      }
    }
    t.chars = chars;
  }
  if (t.lutBuilt && (t.coverage === coverage || coverageMatches(t.lutCoverage, coverage))) {
    t.coverage = coverage;
    return;
  }
  checkCoverageFinite('signal', coverage);
  for (let i = 0; i < n; i++) t.lutCoverage[i] = coverage[i] as number;
  t.lutStep = buildRampLut('signal', t.lut, C.RAMP_CHARS, chars, coverage);
  t.coverage = coverage;
  t.lutBuilt = true;
}

/** The tables of a surface (rebuilt only when the grid size or the ramp length changes). */
export function ensureTables(
  current: SignalTables | null,
  seed: number,
  surface: ThemeSurface,
): SignalTables {
  const { cols, rows } = surface;
  if (
    current &&
    current.cols === cols &&
    current.rows === rows &&
    current.lutCoverage.length === surface.coverage.length
  ) {
    return current;
  }
  return buildTables(seed, cols, rows, surface.coverage.length);
}
