import { rand4, smoothstep } from '../math';
import type { ThemeSurface } from '../types';
import { areaSample, baseLevel, sceneAssets, type Layer } from './assets';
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
  /** Energy layers: rain, lit scene, warm afterglow, flash, haze (ripples, mist), and the warm blend. */
  readonly bA: Float32Array;
  readonly bB: Float32Array;
  readonly bC: Float32Array;
  readonly bD: Float32Array;
  readonly bF: Float32Array;
  readonly bW: Float32Array;
  /** Dry-zone weight (1 = wet). */
  readonly wet: Float32Array;
  /** The photograph sampled per cell (static): scene ink, occluders, the light the rain picks up. */
  readonly sBase: Float32Array;
  readonly sTrunk: Float32Array;
  /** Soft occlusion (0..1): thick near trunks are solid, thin far ones and branches are partial. */
  readonly sOcc: Float32Array;
  readonly sGlow: Float32Array;
  /** Distance falloff from the lamp (smooth, 0..1) and its tight core. */
  readonly sLamp: Float32Array;
  readonly sCore: Float32Array;
  /** Rim light on the lamp side of the trunks, in brightness units. */
  readonly sRim: Float32Array;
  /** Backdrop of a flash (1 above the ground), ground weight, and the lamp's reflection pool. */
  readonly sBack: Float32Array;
  readonly groundM: Float32Array;
  readonly sPool: Float32Array;
  /** Crimson share of the light (high near the lamp, violet-blue at the edge of the fog). */
  readonly sWarmW: Float32Array;
  /** Angular bin (0..SHAFT_N-1) of every cell as seen from the source, and its static shaft reach. */
  readonly sAng: Uint8Array;
  readonly sRay: Float32Array;
  /** Per-frame shaft brightness by angular bin (0..1). */
  readonly shaft: Float32Array;
  /** Drips from the branches: world x / y of the origin, light there, phase seed. */
  readonly dripX: Float32Array;
  readonly dripY: Float32Array;
  readonly dripL: Float32Array;
  readonly dripP: Float32Array;
  dripN: number;
  /** Per-column ray strength (0..1) that streaks the flash backdrop between the trunks. */
  readonly ray: Float32Array;
  /** Per-row hash 0..1 (drifting dashes in the reflection). */
  readonly rowHash: Float32Array;
  /** Rain brightness lift: `x^RAIN_GAMMA` as a 1024-entry table. */
  readonly gamma: Float32Array;
  /** Two tiles of drizzle streaks (`DZ_W x DZ_H`, 0..1) scrolled and sheared by the renderer. */
  readonly dzA: Float32Array;
  readonly dzB: Float32Array;
  /** Per-cell dither of the glyph lookup in brightness units (built for `ditherFor`). */
  readonly dither: Float32Array;
  ditherFor: number;
  /** Row scratch of the fog / reflection noise (coarse column nodes). */
  readonly nzA: Float32Array;
  readonly nzB: Float32Array;
  /** First row that can hold ground. */
  groundFrom: number;
  /** The lamp in world units. */
  lampX: number;
  lampY: number;
  /** Lightning: the bolt core, a blur scratch and the blurred glow. */
  readonly bolt: Float32Array;
  readonly blur: Float32Array;
  readonly glow: Float32Array;
  /** World position of every column centre / row centre. */
  readonly colX: Float32Array;
  readonly rowY: Float32Array;
  /** Static per-cell noise 0..255 (dither of the glyph lookup). */
  readonly noise: Uint8Array;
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
/**
 * Brightness of the light shafts by angle around the source (0..1): alternating lit and dim wedges.
 * `shift` slides them sideways with the fog, `flicker` makes them breathe as billows pass (both 0 in calm).
 */
export function shaftTable(
  out: Float32Array,
  lat: Float32Array,
  shift: number,
  flicker: number,
  time: number,
): void {
  const n = out.length;
  for (let b = 0; b < n; b++) {
    const v = lattice(lat, b * 0.2 + shift * 4, 7.7 + flicker * time * 0.5);
    out[b] = smoothstep(0.3, 0.7, v);
  }
}

function fillScene(t: RainTables, lat: Float32Array, seed: number): void {
  const { cols, rows, colX, rowY } = t;
  const a = sceneAssets();
  const level = baseLevel(cols);
  const base = a.base[level] as Layer;
  const taps = Math.min(6, Math.max(1, Math.ceil(a.base[0]!.w / cols / (1 << level))));
  const tapsT = Math.min(6, Math.max(1, Math.ceil(a.trunk.w / cols)));
  const tapsG = Math.min(6, Math.max(1, Math.ceil(a.glow.w / cols)));
  const lx = a.lampU * C.WORLD_W;
  const ly = a.lampV;
  t.lampX = lx;
  t.lampY = ly;
  const H = C.HORIZON;
  for (let r = 0; r < rows; r++) {
    const v0 = r / rows;
    const v1 = (r + 1) / rows;
    const y = rowY[r] as number;
    for (let c = 0; c < cols; c++) {
      const u0 = c / cols;
      const u1 = (c + 1) / cols;
      const i = r * cols + c;
      const x = colX[c] as number;
      // scratch (the render buffers are cleared every frame): the photograph and the raw glow
      t.bB[i] = areaSample(base, u0, v0, u1, v1, taps);
      const raw = areaSample(a.trunk, u0, v0, u1, v1, tapsT);
      t.sTrunk[i] = smoothstep(0.2, 0.6, raw);
      t.sOcc[i] = raw;
      t.bC[i] = areaSample(a.glow, u0, v0, u1, v1, tapsG);
      const dEl = Math.hypot((x - lx) / C.SRC_STRETCH, y - ly);
      const lamp = Math.exp(-dEl / 0.35);
      t.sLamp[i] = lamp;
      t.sCore[i] = Math.exp(-((dEl / 0.07) ** 2));
      const back = 1 - smoothstep(H - 0.02, H + 0.05, y);
      t.sBack[i] = back;
      t.groundM[i] = 1 - back;
      const spread = 0.14 + 0.5 * Math.max(0, y - H);
      const dx = (x - lx) / spread;
      t.sPool[i] = (1 - back) * Math.exp(-dx * dx) * (1 - 0.35 * smoothstep(H, 1, y));
    }
  }
  // the body of the picture: a broad backlit glow with static fog noise, long shadow wedges behind
  // the trunks and branches, shafts that fan out from the source, a cool ambient fog that fades to
  // black at the edges, and the trunks cut out of all of it
  const lcF = (lx / C.WORLD_W) * cols - 0.5;
  const lrF = ly * rows - 0.5;
  const sh0 = new Float32Array(C.SHAFT_N);
  shaftTable(sh0, lat, 0, 0, 0);
  const TAU = Math.PI * 2;
  for (let r = 0; r < rows; r++) {
    const y = rowY[r] as number;
    const v = (r + 0.5) / rows;
    const edgeV = smoothstep(0, 0.25, v) * (1 - smoothstep(0.7, 0.88, v));
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const x = colX[c] as number;
      const dEl = Math.hypot((x - lx) / C.SRC_STRETCH, y - ly);
      const u = (c + 0.5) / cols;
      const edge = smoothstep(0, 0.2, Math.min(u, 1 - u)) * edgeV;
      let vis = 1;
      const dc = Math.hypot(c - lcF, r - lrF);
      if (dc > 2) {
        const steps = Math.min(64, Math.max(8, Math.ceil(dc)));
        for (let k = 1; k < steps; k++) {
          const f = k / steps;
          const cc = Math.round(c + (lcF - c) * f);
          const rr = Math.round(r + (lrF - r) * f);
          vis *= 1 - 0.3 * smoothstep(0.15, 0.7, t.sOcc[rr * cols + cc] as number);
        }
        if (vis < 0.1) vis = 0.1;
      }
      const bin =
        Math.floor(((Math.atan2(y - ly, x - lx) + Math.PI) / TAU) * C.SHAFT_N) % C.SHAFT_N;
      t.sAng[i] = bin;
      const noise = 0.85 + 0.3 * (lattice(lat, x * 5 + 3, y * 9 + 7) - 0.5) * 2;
      const haloRaw = 1.15 * Math.exp(-Math.pow(dEl / C.SRC_R, 1.25));
      const halo = haloRaw * vis * noise;
      const amb = 0.5 * edge * (0.5 + 0.9 * Math.pow(t.bB[i] as number, 0.7));
      const occ = smoothstep(0.1, 0.7, t.sOcc[i] as number);
      const open = 1 - Math.min(1, (t.sTrunk[i] as number) * 2);
      t.sBase[i] = Math.min(
        1,
        Math.max(halo, amb) * (1 - 0.94 * occ) + 0.3 * Math.exp(-dEl / 0.08) * open,
      );
      t.sRay[i] = Math.exp(-dEl / 0.9) * vis * (1 - 0.94 * occ) * edge;
      t.sWarmW[i] = smoothstep(0.12, 0.6, haloRaw) * 0.95;
      const lit = Math.pow(Math.min(1, haloRaw), 0.9) * (0.55 + 0.6 * (sh0[bin] as number));
      t.sGlow[i] = Math.min(1, Math.max(0.14 * edge, lit * edge));
    }
  }
  // drips: a few branch cells in the light that shed a drop now and then
  let nd = 0;
  for (let r = 4; r < rows - 14 && nd < C.DRIPS_N; r++) {
    for (let c = 0; c < cols && nd < C.DRIPS_N; c++) {
      const i = r * cols + c;
      if ((t.sOcc[i] as number) < 0.3 || (t.sOcc[i] as number) > 0.75) continue;
      if ((t.sGlow[i] as number) < 0.25) continue;
      if (rand4(c, r, seed, 52) > 0.012) continue;
      t.dripX[nd] = colX[c] as number;
      t.dripY[nd] = rowY[r] as number;
      t.dripL[nd] = t.sGlow[i] as number;
      t.dripP[nd] = rand4(c, r, seed, 53);
      nd++;
    }
  }
  t.dripN = nd;
  t.groundFrom = Math.max(0, Math.floor(H * rows) - 1);
  // the rim light: a trunk cell whose neighbour towards the lamp is open fog
  const lc = Math.floor((lx / C.WORLD_W) * cols);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if ((t.sTrunk[i] as number) < 0.5) continue;
      const n = c < lc ? c + 1 : c > lc ? c - 1 : c;
      if (n === c) continue;
      const j = r * cols + n;
      if ((t.sTrunk[j] as number) < 0.3)
        t.sRim[i] = (t.sGlow[j] as number) * (0.35 + 0.65 * (t.sBase[j] as number));
    }
  }
  for (let c = 0; c < cols; c++) t.ray[c] = smoothstep(0.35, 0.7, lattice(lat, c * 0.42 + 5, 3.3));
}

export function buildTables(
  seed: number,
  cols: number,
  rows: number,
  lat: Float32Array,
): RainTables {
  const n = cols * rows;
  const noise = new Uint8Array(n);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) noise[r * cols + c] = Math.floor(rand4(c, r, seed, 41) * 256);
  }
  const colX = new Float32Array(cols);
  const rowY = new Float32Array(rows);
  for (let c = 0; c < cols; c++) colX[c] = ((c + 0.5) / cols) * C.WORLD_W;
  for (let r = 0; r < rows; r++) rowY[r] = (r + 0.5) / rows;
  const f = (): Float32Array => new Float32Array(n);
  const t: RainTables = {
    cols,
    rows,
    bA: f(),
    bB: f(),
    bC: f(),
    bD: f(),
    bF: f(),
    bW: f(),
    wet: new Float32Array(n).fill(1),
    sBase: f(),
    sTrunk: f(),
    sOcc: f(),
    sGlow: f(),
    sLamp: f(),
    sCore: f(),
    sRim: f(),
    sBack: f(),
    groundM: f(),
    sPool: f(),
    sWarmW: f(),
    ray: new Float32Array(cols),
    sAng: new Uint8Array(n),
    sRay: f(),
    shaft: new Float32Array(C.SHAFT_N),
    dripX: new Float32Array(C.DRIPS_N),
    dripY: new Float32Array(C.DRIPS_N),
    dripL: new Float32Array(C.DRIPS_N),
    dripP: new Float32Array(C.DRIPS_N),
    dripN: 0,
    rowHash: Float32Array.from({ length: rows }, (_, r) => rand4(r, 0, seed, 50)),
    gamma: buildGamma(),
    dzA: buildDrizzle(seed, 43, rows, C.DZ_A),
    dzB: buildDrizzle(seed, 44, rows, C.DZ_B),
    dither: f(),
    ditherFor: -1,
    nzA: new Float32Array(cols + 4),
    nzB: new Float32Array(cols + 4),
    groundFrom: 0,
    lampX: 0,
    lampY: 0,
    bolt: f(),
    blur: f(),
    glow: f(),
    colX,
    rowY,
    noise,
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
