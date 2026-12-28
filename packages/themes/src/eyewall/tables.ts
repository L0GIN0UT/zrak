import { buildColorLut, type ColorStop } from '../common/color';
import { buildLattice, lattice } from '../common/noise';
import type { EyeTables } from '../eye/tables';
import { photoAssets } from '../eye-photo/assets';
import { TEXELS } from '../eye-photo/constants';
import { clamp, clamp01, rand4, smoothstep, TAU } from '../math';
import * as K from './constants';
import type { Site } from './layout';

export const LUT_N = 512;
const NOISE = 64;

/** Colour families (offsets into `WallTables.palette`, 256 colours each). */
export const P_FLESH = 0;
export const P_LID = 768;
export const P_WHITE = 1536;
export const P_IRIS = 2304;

const STOPS: readonly (readonly ColorStop[])[] = [
  // flesh: maroon up to a dull rose
  [
    [0, 0, 0, 0],
    [0.25, 52, 3, 13],
    [0.5, 112, 12, 31],
    [0.75, 170, 34, 55],
    [1, 222, 102, 116],
  ],
  // lids: rose to the pale of the xerox
  [
    [0, 0, 0, 0],
    [0.25, 76, 9, 23],
    [0.5, 148, 46, 64],
    [0.75, 208, 134, 140],
    [1, 248, 232, 230],
  ],
  // white of the eye: neutral
  [
    [0, 0, 0, 0],
    [0.3, 92, 92, 92],
    [0.65, 184, 184, 184],
    [1, 252, 252, 252],
  ],
  // iris
  [
    [0, 0, 0, 0],
    [0.3, 80, 0, 15],
    [0.62, 186, 6, 40],
    [0.85, 246, 48, 74],
    [1, 255, 196, 204],
  ],
];

/** Per-eye values of the frame, `EF` doubles per site. */
export const EF = 8;
export const F_OPEN = 0;
export const F_IX = 1;
export const F_IY = 2;
export const F_PUPIL = 3;
export const F_VEINS = 4;
export const F_PRESENCE = 5;

/** A box-filtered copy of the skin layer, `step` texels per pixel. */
export interface Mip {
  readonly data: Uint8Array;
  readonly w: number;
  readonly h: number;
  readonly step: number;
}

/** Everything that depends on the surface and the seed, never on the time. */
export interface WallTables {
  readonly cols: number;
  readonly rows: number;
  readonly asp: number;
  readonly lut: Uint16Array;
  readonly lutCoverage: Float32Array;
  readonly palette: Uint8Array;
  /** The bare wall, already drawn, and its brightness per cell. */
  readonly baseGlyphs: Uint16Array;
  readonly baseColors: Uint8Array;
  readonly flesh: Float32Array;
  /** Skin mip of each site. */
  readonly mips: readonly Mip[];
  /** Cells of each site: `start[i]..start[i + 1]` in the arrays below. */
  readonly start: Int32Array;
  readonly cell: Int32Array;
  /** Position in the photograph, design rows from the eye centre (tilted and mirrored). */
  readonly ex: Float32Array;
  readonly ey: Float32Array;
  /** Lid margins at this column of the photograph, design rows from the eye centre. */
  readonly up: Float32Array;
  readonly lo: Float32Array;
  /** How far the cell lies beyond the corners of the opening, design rows. */
  readonly beyond: Float32Array;
  /** Skin texel column and the row of the lower margin that lid texture hangs from. */
  readonly tu: Float32Array;
  readonly tv: Float32Array;
  readonly grain: Float32Array;
  readonly vein: Float32Array;
  readonly frame: Float64Array;
  /** Registers: the brightness handed to `paint`, the lid edges handed to `drawBall`. */
  readonly w: Float64Array;
  /** What the photo eye's glitch drawing needs of its tables. */
  readonly glitch: EyeTables;
}

/** Reflects `v` into `lo..hi`, so a texture continues without a seam. */
export function reflect(v: number, lo: number, hi: number): number {
  const span = hi - lo;
  let t = (v - lo) % (2 * span);
  if (t < 0) t += 2 * span;
  return lo + (t > span ? 2 * span - t : t);
}

/** The textured part of the skin layer (texels): the lower lid and cheek of the photograph. */
export const BAND_U0 = 6;
export const BAND_U1 = 330;
export const BAND_V0 = 134;
export const BAND_V1 = 183;

function mipsOfSkin(): Mip[] {
  const a = photoAssets();
  let prev: Mip = { data: a.skin, w: a.skinW, h: a.skinH, step: 1 };
  const out = [prev];
  for (let level = 1; level <= 3; level++) {
    const w = prev.w >> 1;
    const h = prev.h >> 1;
    const data = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = 2 * y * prev.w + 2 * x;
        data[y * w + x] =
          ((prev.data[i] as number) +
            (prev.data[i + 1] as number) +
            (prev.data[i + prev.w] as number) +
            (prev.data[i + prev.w + 1] as number) +
            2) >>
          2;
      }
    }
    prev = { data, w, h, step: 1 << level };
    out.push(prev);
  }
  return out;
}

export const texel = (m: Mip, u: number, v: number): number => {
  const x = (u / m.step) | 0;
  const y = (v / m.step) | 0;
  return (m.data[(y < m.h ? y : m.h - 1) * m.w + (x < m.w ? x : m.w - 1)] as number) / 255;
};

/** The living wall between the eyes: the photograph's skin, warped, folded and lit. */
function fleshField(seed: number, t: WallTables, mip: Mip): void {
  const { cols, rows, asp, flesh } = t;
  const a = buildLattice(seed, K.CH.NOISE_A, NOISE);
  const b = buildLattice(seed, K.CH.NOISE_B, NOISE);
  const c = buildLattice(seed, K.CH.NOISE_C, NOISE);
  const ik = K.GRID.rows / rows;
  const height = (x: number, y: number): number =>
    0.7 * lattice(a, NOISE, x / 14, y / 11) + 0.3 * lattice(b, NOISE, x / 6, y / 5);
  for (let r = 0; r < rows; r++) {
    for (let col = 0; col < cols; col++) {
      const x = (col + 0.5 - cols / 2) * asp * ik;
      const y = (r + 0.5) * ik - K.HALF_H;
      const wx = x + 14 * (lattice(c, NOISE, x / 19, y / 19) - 0.5);
      const wy = y + 14 * (lattice(c, NOISE, x / 19 + 31, y / 19 + 7) - 0.5);
      const u = reflect(wx * 4.2 + 40, BAND_U0, BAND_U1);
      const v = reflect(wy * 4.2 + wx * 0.9, BAND_V0, BAND_V1);
      const tex = 0.5 * (texel(mip, u, v) + texel(mip, u + 2.5, v + 2.5));
      const h = height(wx, wy);
      const lit = clamp01(0.5 + (h - height(wx - 2, wy - 2)) * 3.4);
      const ridge = Math.abs(lattice(b, NOISE, wx / 17 + 9, wy / 10 + 3) - 0.5);
      const fold = 0.08 + 0.92 * smoothstep(0, 0.1, ridge);
      const ex = Math.abs(x) / K.HALF_W;
      const ey = Math.abs(y) / K.HALF_H;
      const edge = 1 - 0.75 * smoothstep(0.82, 1.1, Math.hypot(ex * ex * ex, ey * ey * ey));
      const tone = clamp01((tex - 0.5) * 1.7 + 0.5);
      const val = (0.19 + 0.26 * lit + 0.36 * tone + 0.25 * (h - 0.5)) * fold * edge;
      flesh[r * cols + col] = clamp01(val + (rand4(col, r, seed, K.CH.GRAIN) - 0.5) * 0.14);
    }
  }
}

interface SiteCells {
  readonly cell: number[];
  readonly ex: number[];
  readonly ey: number[];
  readonly up: number[];
  readonly lo: number[];
  readonly beyond: number[];
  readonly tu: number[];
  readonly tv: number[];
  readonly grain: number[];
  readonly vein: number[];
}

/** Columns of the skin layer that hold the opening, and its centre in design units. */
const OPEN_FIRST = 31;
const OPEN_LAST = 385;
const CENTRE_COL = 84;
export const CENTRE_DROW = 37;

/** Gives every cell near an eye to the closest one. */
function assignCells(
  seed: number,
  sites: readonly Site[],
  cols: number,
  rows: number,
  asp: number,
): SiteCells[] {
  const a = photoAssets();
  const ik = K.GRID.rows / rows;
  const noise = buildLattice(seed + 1, K.CH.NOISE_A, NOISE);
  const out: SiteCells[] = sites.map(() => ({
    cell: [],
    ex: [],
    ey: [],
    up: [],
    lo: [],
    beyond: [],
    tu: [],
    tv: [],
    grain: [],
    vein: [],
  }));
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = (c + 0.5 - cols / 2) * asp * ik;
      const y = (r + 0.5) * ik - K.HALF_H;
      let best = -1;
      let bestD = 1.35;
      let bx = 0;
      let by = 0;
      for (let i = 0; i < sites.length; i++) {
        const s = sites[i] as Site;
        const dx = x - s.x;
        const dy = y - s.y;
        const reach = s.scale * (K.EYE_HALF + 2 * K.LID_WIDTH);
        if (Math.abs(dx) > reach || Math.abs(dy) > reach) continue;
        const ex = ((dx * s.cos + dy * s.sin) * s.mirror) / s.scale;
        const ey = (dy * s.cos - dx * s.sin) / s.scale;
        const u = clamp(
          Math.round((CENTRE_COL + ex / K.CELL_ASPECT) * TEXELS),
          OPEN_FIRST,
          OPEN_LAST,
        );
        const up = (a.upper[u] as number) - CENTRE_DROW;
        const lo = (a.lower[u] as number) - CENTRE_DROW;
        const over = Math.max(0, up - ey, ey - lo);
        const side = Math.max(0, Math.abs(ex - (u / TEXELS - CENTRE_COL) * K.CELL_ASPECT) - 1);
        const d = Math.hypot(over, side) / K.LID_WIDTH;
        if (d < bestD) {
          best = i;
          bestD = d;
          bx = ex;
          by = ey;
        }
      }
      if (best < 0) continue;
      const list = out[best] as SiteCells;
      const colU = (CENTRE_COL + bx / K.CELL_ASPECT) * TEXELS;
      const u = clamp(Math.round(colU), OPEN_FIRST, OPEN_LAST);
      list.cell.push(r * cols + c);
      list.ex.push(bx);
      list.ey.push(by);
      list.up.push((a.upper[u] as number) - CENTRE_DROW);
      list.lo.push((a.lower[u] as number) - CENTRE_DROW);
      list.beyond.push(Math.max(0, Math.abs(colU - u) / TEXELS) * K.CELL_ASPECT);
      list.tu.push(reflect(colU, BAND_U0, BAND_U1));
      list.tv.push(Math.max(50, a.lower[u] as number));
      list.grain.push(rand4(c, r, seed + 2, K.CH.GRAIN) - 0.5);
      // Veins creep in from the corners: thin level lines of a noise stretched along the eye.
      const n = lattice(noise, NOISE, bx / 9 + best * 11, by / 3.5 + 5);
      const line = 1 - smoothstep(0.02, 0.11, Math.abs(n - 0.5));
      list.vein.push(line * smoothstep(4, 34, Math.abs(bx)));
    }
  }
  return out;
}

export function buildTables(
  seed: number,
  sites: readonly Site[],
  cols: number,
  rows: number,
  asp: number,
  coverageLength: number,
): WallTables {
  const per = assignCells(seed, sites, cols, rows, asp);
  const start = new Int32Array(sites.length + 1);
  for (let i = 0; i < sites.length; i++) {
    start[i + 1] = (start[i] as number) + (per[i] as SiteCells).cell.length;
  }
  const join = (key: keyof SiteCells): number[] => per.flatMap((p) => p[key]);
  const floats = (key: keyof SiteCells): Float32Array => Float32Array.from(join(key));
  const mips = mipsOfSkin();
  const ik = K.GRID.rows / rows;
  const palette = new Uint8Array(STOPS.length * 768);
  for (let k = 0; k < STOPS.length; k++) {
    palette.set(buildColorLut(STOPS[k] as readonly ColorStop[]), k * 768);
  }
  const t: WallTables = {
    cols,
    rows,
    asp,
    lut: new Uint16Array(2 * LUT_N),
    lutCoverage: new Float32Array(coverageLength),
    palette,
    baseGlyphs: new Uint16Array(cols * rows),
    baseColors: new Uint8Array(cols * rows * 3),
    flesh: new Float32Array(cols * rows),
    mips: sites.map((s) => {
      // Texels under one cell (lid textures are sampled at 0.6 of the eye's scale).
      const footprint = (TEXELS * 0.6 * ik) / s.scale;
      return mips[clamp(Math.floor(Math.log2(footprint)), 0, mips.length - 1)] as Mip;
    }),
    start,
    cell: Int32Array.from(join('cell')),
    ex: floats('ex'),
    ey: floats('ey'),
    up: floats('up'),
    lo: floats('lo'),
    beyond: floats('beyond'),
    tu: floats('tu'),
    tv: floats('tv'),
    grain: floats('grain'),
    vein: floats('vein'),
    frame: new Float64Array(sites.length * EF),
    w: new Float64Array(3),
    glitch: {
      cols,
      rows,
      glyph: new Uint16Array(2),
      rowGlyphs: new Uint16Array(cols),
      rowColors: new Uint8Array(cols * 3),
    } as unknown as EyeTables,
  };
  fleshField(seed, t, mips[1] as Mip);
  return t;
}

export const IRIS_ANGLE = 1 / TAU;
