import { buildColorLut } from '../common/color';
import { buildRampLut, checkCoverageFinite, checkRampShape, coverageMatches } from '../common/ramp';
import { rand4 } from '../math';
import type { ThemeSurface } from '../types';
import * as C from './constants';
import { CH } from './state';

export const BLACKHOLE_CHARSET = ` ${C.RAMP_CHARS.join('')}`;

/** Palettes of a cell. */
export const P_HEAT = 0;
export const P_GREY = 1;
export const P_DUST = 2;

/** Values of the current frame shared by the row passes. */
export interface Frame {
  /** Cells per row unit, and row units per column / row. */
  sx: number;
  du: number;
  dv: number;
  /** Cell coordinates of the hole centre. */
  cx: number;
  cy: number;
  cos: number;
  sin: number;
  squash: number;
  /** Horizon radius including the click swell. */
  horizon: number;
  flash: number;
  /** The shock ring being drawn, and all rings of the frame (radius, strength). */
  shockR: number;
  shockA: number;
  rings: number;
  readonly ringR: Float32Array;
  readonly ringA: Float32Array;
  jetLen: number;
  jetA: number;
  pulse: number;
  heave: number;
  flicker: number;
  brightCos: number;
  brightSin: number;
  wA: number;
  wB: number;
  tA: number;
  tB: number;
  oA: number;
  oB: number;
  norm: number;
  contrast: number;
}

export interface BlackholeTables {
  readonly cols: number;
  readonly rows: number;
  /** Glyph level, colour heat and palette of every cell. */
  readonly lum: Float32Array;
  readonly heat: Float32Array;
  readonly pal: Uint8Array;
  readonly lut: Uint16Array;
  readonly lutCoverage: Float32Array;
  lutBuilt: boolean;
  lutStep: number;
  coverage: readonly number[] | null;
  /** Static per-cell noise (dither of the glyph lookup, grain). */
  readonly noise: Float32Array;
  readonly hot: Uint8Array;
  /** Extra brightness by disc azimuth where clumps landed. */
  readonly boost: Float32Array;
  readonly f: Frame;
  /** Disc-frame X, Y and distance from the hole of every cell of the row in hand. */
  readonly rowX: Float32Array;
  readonly rowY: Float32Array;
  readonly rowRho: Float32Array;
  /** Arguments and results of the hot helpers (see the slot names in `render.ts`). */
  readonly at: Float64Array;
}

function buildTables(
  seed: number,
  cols: number,
  rows: number,
  rampLength: number,
): BlackholeTables {
  const noise = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) noise[r * cols + c] = rand4(c, r, seed, CH.DITHER);
  }
  return {
    cols,
    rows,
    lum: new Float32Array(cols * rows),
    heat: new Float32Array(cols * rows),
    pal: new Uint8Array(cols * rows),
    lut: new Uint16Array(C.LUT_N),
    lutCoverage: new Float32Array(rampLength),
    lutBuilt: false,
    lutStep: 0,
    coverage: null,
    noise,
    hot: buildColorLut(C.HEAT_STOPS),
    boost: new Float32Array(C.BOOST_BINS),
    rowX: new Float32Array(cols),
    rowY: new Float32Array(cols),
    rowRho: new Float32Array(cols),
    at: new Float64Array(14),
    f: {
      sx: 1,
      du: 1,
      dv: 1,
      cx: 0,
      cy: 0,
      cos: 1,
      sin: 0,
      squash: C.DISC_SQUASH,
      horizon: C.HORIZON_R,
      flash: 0,
      shockR: 0,
      shockA: 0,
      rings: 0,
      ringR: new Float32Array(C.MAX_ECHOES + 1),
      ringA: new Float32Array(C.MAX_ECHOES + 1),
      jetLen: 0,
      jetA: 0,
      pulse: 0,
      heave: 0,
      flicker: 1,
      brightCos: -1,
      brightSin: 0,
      wA: 1,
      wB: 0,
      tA: 0,
      tB: 0,
      oA: 0,
      oB: 0,
      norm: 1,
      contrast: 1,
    },
  };
}

/** The tables of a surface, with the glyph lookup matching its ramp. */
export function ensureTables(
  current: BlackholeTables | null,
  seed: number,
  surface: ThemeSurface,
): BlackholeTables {
  const { cols, rows, chars, coverage } = surface;
  const t =
    current &&
    current.cols === cols &&
    current.rows === rows &&
    current.lutCoverage.length === coverage.length
      ? current
      : buildTables(seed, cols, rows, coverage.length);
  if (t.lutBuilt && (t.coverage === coverage || coverageMatches(t.lutCoverage, coverage))) {
    t.coverage = coverage;
    return t;
  }
  checkRampShape('blackhole', chars, coverage);
  checkCoverageFinite('blackhole', coverage);
  for (let i = 0; i < coverage.length; i++) t.lutCoverage[i] = coverage[i] as number;
  t.lutStep = buildRampLut('blackhole', t.lut, C.RAMP_CHARS, chars, coverage);
  t.coverage = coverage;
  t.lutBuilt = true;
  return t;
}
