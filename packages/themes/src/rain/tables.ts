import { rand4, smoothstep } from '../math';
import type { ThemeSurface } from '../types';
import { areaSample, baseLevel, profileAt, sceneAssets, type Layer } from './assets';
import * as C from './constants';
import { lattice } from './noise';

/** The glyphs the theme draws with: the printable ASCII set (the ramps pick by brightness). */
export const RAIN_CHARSET = ` ${Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i)).join('')}`;

type Stops = readonly (readonly [number, number, number, number])[];

/** Colour ramp as a 256-entry RGB table. */
function buildColorLut(stops: Stops): Uint8Array {
  const lut = new Uint8Array(256 * 3);
  let j = 0;
  for (let i = 0; i < 256; i++) {
    const v = i / 255;
    while (j < stops.length - 2 && v > (stops[j + 1] as readonly number[])[0]!) j++;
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

/** Per-surface scratch and lookups, built once so that `render` only reads them. */
export interface RainTables {
  readonly cols: number;
  readonly rows: number;
  /** Energy layers: rain, lit scene, warm afterglow, flash, haze (ripples, mist, halo), and the warm blend. */
  readonly bA: Float32Array;
  readonly bB: Float32Array;
  readonly bC: Float32Array;
  readonly bD: Float32Array;
  readonly bF: Float32Array;
  readonly bW: Float32Array;
  /** Dry-cone weight (1 = wet). */
  readonly wet: Float32Array;
  /** The photograph sampled per cell (static): scene ink, crimson share, lights, air glow. */
  readonly sBase: Float32Array;
  readonly sWarm: Float32Array;
  readonly sLights: Float32Array;
  readonly sGlow: Float32Array;
  /** Sky (1 above the skyline), water (1 below the water line) and the skyline rim, per cell. */
  readonly skyM: Float32Array;
  readonly waterM: Float32Array;
  readonly rim: Float32Array;
  /** The shoreline: one cell per column (index), drawn as a continuous dim line. */
  readonly shore: Int32Array;
  /** Per-row hash 0..1 (drifting shimmer dashes on the water). */
  readonly rowHash: Float32Array;
  /** Halo of the lit skyline over the sky (static): glow squared times the sky weight. */
  readonly sHalo: Float32Array;
  /** Cells whose light is strong enough to twinkle or pulse with the lows (indices). */
  readonly lit: Int32Array;
  litCount: number;
  /** Rain brightness lift: `x^RAIN_GAMMA` as a 1024-entry table, and two hash rows for the drizzle. */
  readonly gamma: Float32Array;
  /** Two tiles of drizzle streaks (`DZ_W x DZ_H`, 0..1) scrolled and sheared by the renderer. */
  readonly dzA: Float32Array;
  readonly dzB: Float32Array;
  /** Per-cell dither of the glyph lookup in brightness units (built for `ditherFor`). */
  readonly dither: Float32Array;
  ditherFor: number;
  /** Row scratch of the water noise (coarse column nodes). */
  readonly nzA: Float32Array;
  readonly nzB: Float32Array;
  /** Clouds that a flash reveals (static, 0..1) and the row range they cover. */
  readonly skyShape: Float32Array;
  skyRows: number;
  /** Water line and skyline per column, in rows (float). */
  readonly waterRow: Float32Array;
  readonly skyRow: Float32Array;
  /** First row that can hold water. */
  waterFrom: number;
  /** Lightning: the bolt core, a blur scratch and the blurred glow. */
  readonly bolt: Float32Array;
  readonly blur: Float32Array;
  readonly glow: Float32Array;
  /** World position of every column centre / row centre. */
  readonly colX: Float32Array;
  readonly rowY: Float32Array;
  /** Static per-cell noise 0..255 (dither of the glyph lookup) and a second stream (light phases). */
  readonly noise: Uint8Array;
  readonly phase: Float32Array;
  readonly lutG: Uint16Array;
  readonly lutR: Uint16Array;
  /** The rain ramp with `/` and with `\` in place of `|`. */
  readonly lutRL: Uint16Array;
  readonly lutRR: Uint16Array;
  lutStep: number;
  readonly rain: Uint8Array;
  readonly scene: Uint8Array;
  readonly warm: Uint8Array;
  readonly flash: Uint8Array;
  /** Identity of the surface arrays the lookups were built for. */
  chars: readonly string[] | null;
  coverage: readonly number[] | null;
  /** Scratch rows for glitch slips. */
  readonly rowGlyphs: Uint16Array;
  readonly rowColors: Uint8Array;
}

function buildGamma(): Float32Array {
  const g = new Float32Array(1024);
  for (let i = 0; i < 1024; i++) g[i] = (i / 1023) ** C.RAIN_GAMMA;
  return g;
}

/**
 * One tile of drizzle: columns that carry one or two streaks per tile height, each with its own
 * length and brightness. Lengths are in cells of a 74-row grid and scale with the rows.
 */
function buildDrizzle(
  seed: number,
  channel: number,
  rows: number,
  p: C.DrizzleLayer,
): Float32Array {
  const tile = new Float32Array(C.DZ_W * C.DZ_H);
  const ky = rows / C.GRID.rows;
  for (let x = 0; x < C.DZ_W; x++) {
    if (rand4(x, 0, seed, channel) >= p.share) continue;
    const count = rand4(x, 1, seed, channel) < 0.5 ? 1 : 2;
    const phase = rand4(x, 2, seed, channel) * C.DZ_H;
    for (let j = 0; j < count; j++) {
      const len = Math.max(
        2,
        (p.len[0] + (p.len[1] - p.len[0]) * rand4(x, 3 + j, seed, channel)) * ky,
      );
      const peak = 0.55 + 0.45 * rand4(x, 5 + j, seed, channel);
      const top = Math.floor(phase + (j * C.DZ_H) / count);
      for (let k = 0; k < len; k++) {
        const row = (top + k) % C.DZ_H;
        const u = 1 - k / len;
        tile[row * C.DZ_W + x] = peak * u * u;
      }
    }
  }
  return tile;
}

/** Fills the static per-cell tables from the photograph layers. */
function fillScene(t: RainTables, lat: Float32Array, seed: number): void {
  const { cols, rows } = t;
  const a = sceneAssets();
  const level = baseLevel(cols);
  const base = a.base[level] as Layer;
  const taps = Math.min(6, Math.max(1, Math.ceil(a.base[0]!.w / cols / (1 << level))));
  const tapsL = Math.min(6, Math.max(1, Math.ceil(a.lights.w / cols)));
  const tapsG = Math.min(6, Math.max(1, Math.ceil(a.glow.w / cols)));
  for (let c = 0; c < cols; c++) {
    const u = (c + 0.5) / cols;
    t.waterRow[c] = profileAt(a.water, u) * rows;
    t.skyRow[c] = profileAt(a.sky, u) * rows;
  }
  let lo = rows;
  let hiSky = 0;
  for (let r = 0; r < rows; r++) {
    const v0 = r / rows;
    const v1 = (r + 1) / rows;
    for (let c = 0; c < cols; c++) {
      const u0 = c / cols;
      const u1 = (c + 1) / cols;
      const i = r * cols + c;
      t.sBase[i] = areaSample(base, u0, v0, u1, v1, taps);
      t.sWarm[i] = areaSample(a.warm, u0, v0, u1, v1, tapsL);
      t.sLights[i] = areaSample(a.lights, u0, v0, u1, v1, tapsL);
      t.sGlow[i] = areaSample(a.glow, u0, v0, u1, v1, tapsG);
      const sky = Math.min(1, Math.max(0, (t.skyRow[c] as number) - r));
      const water = Math.min(1, Math.max(0, r + 1 - (t.waterRow[c] as number)));
      t.skyM[i] = sky;
      t.waterM[i] = water;
      if (water > 0 && r < lo) lo = r;
      if (sky > 0 && r > hiSky) hiSky = r;
    }
  }
  t.waterFrom = Math.max(0, lo - 1);
  t.skyRows = Math.min(rows, hiSky + 2);
  let lit = 0;
  for (let i = 0; i < t.sBase.length; i++) {
    const gl = t.sGlow[i] as number;
    t.sHalo[i] = gl * gl * (t.skyM[i] as number);
    if ((t.sLights[i] as number) > 0.12) t.lit[lit++] = i;
  }
  t.litCount = lit;
  // the rim: the first building cell under the sky
  for (let r = 1; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      t.rim[i] = (t.skyM[i - cols] as number) * (1 - (t.skyM[i] as number));
    }
  }
  // clouds a flash reveals: a static value-noise texture, ragged and layered
  for (let r = 0; r < t.skyRows; r++) {
    const y = (t.rowY[r] as number) * 1;
    for (let c = 0; c < cols; c++) {
      const x = t.colX[c] as number;
      const n1 = lattice(lat, x * 2.3 + 3, y * 5.2 + 9);
      const n2 = lattice(lat, x * 5.1 + 21, y * 11 + 5);
      const n = 0.65 * n1 + 0.35 * n2;
      t.skyShape[r * cols + c] = smoothstep(0.34, 0.7, n);
    }
  }
  buildCity(t, seed);
}

/**
 * Gives the buildings structure: a hard roofline (one bright row along every top edge, dim vertical
 * edges where a tower meets lower sky), a regular grid of windows inside the lit blocks (some floors
 * dark, seeded per building) and black bodies; unlit buildings stay silhouettes. Also a few stars, a
 * dim cloud band near the horizon and the shoreline.
 */
function buildCity(t: RainTables, seed: number): void {
  const { cols, rows, sBase, skyM, skyRow, waterRow } = t;
  const orig = sBase.slice();
  const roof = new Int32Array(cols);
  const floorW = new Int32Array(cols);
  for (let c = 0; c < cols; c++) {
    roof[c] = Math.min(rows - 1, Math.floor(skyRow[c] as number));
    floorW[c] = Math.max(roof[c] as number, Math.floor(waterRow[c] as number));
  }
  const avg = (c: number, r: number): number => {
    let sum = 0;
    let k = 0;
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        const rr = r + dr;
        const cc = c + dc;
        if (rr < 0 || rr >= rows || cc < 0 || cc >= cols) continue;
        sum += orig[rr * cols + cc] as number;
        k++;
      }
    }
    return sum / k;
  };
  for (let c = 0; c < cols; c++) {
    const r0 = roof[c] as number;
    const left = c > 0 ? (roof[c - 1] as number) : r0;
    const right = c < cols - 1 ? (roof[c + 1] as number) : r0;
    for (let r = r0; r < (floorW[c] as number); r++) {
      const i = r * cols + c;
      const a = avg(c, r);
      let v = 0;
      if (a > 0.09 && (c & 1) === 0 && (r & 1) === 0) {
        const dark = rand4(r >> 1, c >> 3, seed, 46) < 0.22;
        if (!dark && rand4(c, r, seed, 45) < 0.45 + 0.55 * Math.min(1, a * 3)) {
          v = Math.min(1, 0.45 + 0.9 * a * (0.6 + 0.4 * rand4(c, r, seed, 48)));
        }
      }
      if (r === r0) v = Math.max(v, avg(c, r + 1) > 0.08 ? 0.85 : 0.3);
      // a tower beside lower sky: its side is a dim vertical edge
      if (left > r || right > r) v = Math.max(v, 0.4);
      sBase[i] = v;
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if ((skyM[i] as number) >= 1) {
        // sky: stars and a dim cloud band near the horizon
        let v = 0;
        const above = (skyRow[c] as number) - r;
        if (above > 4 && rand4(c, r, seed, 47) > 0.9975) v = 0.2 + 0.2 * rand4(r, c, seed, 49);
        v += 0.14 * (t.skyShape[i] as number) * Math.exp(-above / 9) * (above < 24 ? 1 : 0);
        sBase[i] = v < 0.07 ? 0 : v;
      } else if (r >= (floorW[c] as number) && (sBase[i] as number) < 0.05) {
        sBase[i] = 0;
      }
    }
  }
  for (let c = 0; c < cols; c++) {
    t.shore[c] = Math.min(rows - 1, Math.max(0, Math.floor(waterRow[c] as number))) * cols + c;
  }
}

export function buildTables(
  seed: number,
  cols: number,
  rows: number,
  lat: Float32Array,
): RainTables {
  const n = cols * rows;
  const noise = new Uint8Array(n);
  const phase = new Float32Array(n);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      noise[r * cols + c] = Math.floor(rand4(c, r, seed, 41) * 256);
      phase[r * cols + c] = rand4(c, r, seed, 42);
    }
  }
  const colX = new Float32Array(cols);
  const rowY = new Float32Array(rows);
  for (let c = 0; c < cols; c++) colX[c] = ((c + 0.5) / cols) * C.WORLD_W;
  for (let r = 0; r < rows; r++) rowY[r] = (r + 0.5) / rows;
  const t: RainTables = {
    cols,
    rows,
    bA: new Float32Array(n),
    bB: new Float32Array(n),
    bC: new Float32Array(n),
    bD: new Float32Array(n),
    bF: new Float32Array(n),
    bW: new Float32Array(n),
    wet: new Float32Array(n).fill(1),
    sBase: new Float32Array(n),
    sWarm: new Float32Array(n),
    sLights: new Float32Array(n),
    sGlow: new Float32Array(n),
    skyM: new Float32Array(n),
    waterM: new Float32Array(n),
    rim: new Float32Array(n),
    shore: new Int32Array(cols),
    rowHash: Float32Array.from({ length: rows }, (_, r) => rand4(r, 0, seed, 50)),
    sHalo: new Float32Array(n),
    lit: new Int32Array(n),
    litCount: 0,
    gamma: buildGamma(),
    dzA: buildDrizzle(seed, 43, rows, C.DZ_A),
    dzB: buildDrizzle(seed, 44, rows, C.DZ_B),
    dither: new Float32Array(n),
    ditherFor: -1,
    nzA: new Float32Array(cols + 4),
    nzB: new Float32Array(cols + 4),
    skyShape: new Float32Array(n),
    skyRows: 0,
    waterRow: new Float32Array(cols),
    skyRow: new Float32Array(cols),
    waterFrom: 0,
    bolt: new Float32Array(n),
    blur: new Float32Array(n),
    glow: new Float32Array(n),
    colX,
    rowY,
    noise,
    phase,
    lutG: new Uint16Array(C.LUT_N),
    lutR: new Uint16Array(C.LUT_N),
    lutRL: new Uint16Array(C.LUT_N),
    lutRR: new Uint16Array(C.LUT_N),
    lutStep: 0.1,
    rain: buildColorLut(C.RAIN_STOPS),
    scene: buildColorLut(C.SCENE_STOPS),
    warm: buildColorLut(C.WARM_STOPS),
    flash: buildColorLut(C.FLASH_STOPS),
    chars: null,
    coverage: null,
    rowGlyphs: new Uint16Array(cols),
    rowColors: new Uint8Array(cols * 3),
  };
  fillScene(t, lat, seed);
  return t;
}

/**
 * Fills `lut` so that entry `k` is the glyph of `list` whose coverage is nearest to `k / (LUT_N - 1)`
 * of the densest one (ties go to the denser glyph), never the empty cell for `k > 0`. Returns the
 * ramp step (one glyph as a share of full brightness).
 */
function buildLut(
  lut: Uint16Array,
  list: readonly string[],
  chars: readonly string[],
  coverage: readonly number[],
): number {
  const cand: number[] = [];
  for (const ch of list) {
    const index = chars.indexOf(ch);
    if (index > 0) cand.push(index);
  }
  if (cand.length < 2) throw new Error('rain theme: the surface charset lacks the ramp glyphs');
  cand.sort((a, b) => (coverage[a] as number) - (coverage[b] as number) || a - b);
  const max = coverage[cand[cand.length - 1] as number] as number;
  lut[0] = 0;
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
    lut[k] = cand[j] as number;
  }
  return 1 / (cand.length - 1);
}

/** Makes the brightness lookups match the surface ramp (identity check: a no-op while it is unchanged). */
export function ensureLut(t: RainTables, surface: ThemeSurface): void {
  const { chars, coverage } = surface;
  if (t.chars === chars && t.coverage === coverage) return;
  if (coverage.length < 2) throw new Error('rain theme: the surface has no glyph coverage');
  if (chars.length !== coverage.length) {
    throw new Error(
      `rain theme: ${chars.length} characters but ${coverage.length} coverage values`,
    );
  }
  for (let i = 0; i < coverage.length; i++) {
    if (!Number.isFinite(coverage[i]))
      throw new Error('rain theme: a coverage value is not finite');
  }
  t.lutStep = buildLut(t.lutG, C.RAMP_CHARS, chars, coverage);
  buildLut(t.lutR, C.RAIN_RAMP_CHARS, chars, coverage);
  const slanted = (ch: string): readonly string[] =>
    C.RAIN_RAMP_CHARS.map((c) => (c === '|' ? ch : c));
  buildLut(t.lutRL, slanted('/'), chars, coverage);
  buildLut(t.lutRR, slanted('\\'), chars, coverage);
  t.chars = chars;
  t.coverage = coverage;
}

/** The tables of a surface (rebuilt only when the grid size changes). */
export function ensureTables(
  current: RainTables | null,
  seed: number,
  surface: ThemeSurface,
  lat: Float32Array,
): RainTables {
  const { cols, rows } = surface;
  if (current && current.cols === cols && current.rows === rows) return current;
  return buildTables(seed, cols, rows, lat);
}
