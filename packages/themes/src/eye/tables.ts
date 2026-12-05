import { clamp01, rand4, smoothstep } from '../math';
import { CH } from './channels';
import * as K from './constants';

/**
 * The characters the eye draws with: the full printable ASCII set (the density ramp picks a glyph
 * by brightness; the surface charset must contain all of them).
 */
export const EYE_CHARSET = ` ${Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i)).join('')}`;

/** Glyph slots (indices into `EyeTables.glyph`) used by the glitch overlays. */
export const G_DASH = 0;
export const G_EQ = 1;
export const SLOT_CHARS: readonly string[] = ['-', '='];

/**
 * The glyphs a lit area is drawn from, sparse to dense (the order that counts is the measured ink
 * coverage of the surface, see `ensureLut`). Dots and dashes for shadow and skin, a narrow band of
 * visually similar dense glyphs for everything lit, so that a bright area reads as an even
 * lattice and not as text.
 */
export const RAMP_CHARS: readonly string[] = [...'.,-:=+*#$@'];

/** Entries of the brightness -> ramp index lookup. */
export const LUT_N = 1024;

/** Static, seed- and surface-dependent data, built once so that `render` only does lookups. */
export interface EyeTables {
  readonly cols: number;
  readonly rows: number;
  readonly seed: number;
  /** Surface glyph index per slot (values refreshed in place when the charset changes). */
  readonly glyph: Uint16Array;
  /**
   * Brightness -> glyph index, linear in ink coverage (like the engine's lookup); entry 0 is the
   * empty cell. Rebuilt when the surface coverage values change.
   */
  readonly lut: Uint16Array;
  /** Copy of the coverage the lookup was built from, to detect a change by value. */
  readonly lutCoverage: Float32Array;
  /** True once `lut` was built from `lutCoverage` (a fresh table holds zeros, not a ramp). */
  lutBuilt: boolean;
  /** One ramp step as a share of full brightness (the unit of the dither). */
  lutStep: number;
  /** Three independent noise fields per cell, 0..255. */
  readonly nzA: Uint8Array;
  readonly nzB: Uint8Array;
  readonly nzC: Uint8Array;
  /** Skin texture brightness per cell, 0..255 (0 = empty). */
  readonly skinL: Uint8Array;
  /** Lid skin texture per cell (inside the almond), 0..255. */
  readonly lidL: Uint8Array;
  /** Per row: banding of the sclera brightness, 0..1. */
  readonly rowBand: Float32Array;
  /** Value noise of the iris fibres around the circle, 0..1. */
  readonly fibre: Float32Array;
  /** Per spoke, refilled every frame from the threat: reach and half width (share of a sector). */
  readonly spokeReach: Float32Array;
  readonly spokeHalf: Float32Array;
  /** Per-column scratch (lens coordinate and lid curves), refilled every frame. */
  readonly colS: Float32Array;
  readonly upRest: Float32Array;
  readonly loRest: Float32Array;
  readonly upNow: Float32Array;
  readonly loNow: Float32Array;
  readonly shadowUp: Float32Array;
  readonly shadowLo: Float32Array;
  /** Scratch row for cell-level tears. */
  readonly rowGlyphs: Uint16Array;
  readonly rowColors: Uint8Array;
}

/**
 * Resolves the glyph slots against the surface characters into `out`; throws when one is missing.
 * Compares by value, so a host that passes a fresh array with the same characters changes nothing.
 */
export function resolveGlyphsInto(out: Uint16Array, chars: readonly string[]): void {
  for (let i = 0; i < SLOT_CHARS.length; i++) {
    const ch = SLOT_CHARS[i] as string;
    const index = chars.indexOf(ch);
    if (index <= 0) {
      throw new Error(
        'eye theme: the surface charset has no "' + ch + '" glyph (needs the ASCII set)',
      );
    }
    out[i] = index;
  }
}

/** True when `coverage` equals the values the lookup was built from. */
function sameCoverage(t: EyeTables, coverage: readonly number[]): boolean {
  if (t.lutCoverage.length !== coverage.length) return false;
  for (let i = 0; i < coverage.length; i++) {
    if (t.lutCoverage[i] !== Math.fround(coverage[i] as number)) return false;
  }
  return true;
}

/**
 * Makes the brightness lookup match the surface ramp: the candidates are the `RAMP_CHARS` found on
 * the surface, sorted by coverage; entry `k` is the candidate whose coverage is nearest to
 * `k / (LUT_N - 1)` of the densest one (ties go to the denser glyph), never the empty cell for
 * `k > 0`. Does nothing when the coverage is unchanged. The tables must have been built for this
 * ramp length (`ensureTables` guarantees it). Throws, before anything is stored or allocated, when
 * `chars` and `coverage` disagree in length or a coverage value is not a finite number (a NaN would
 * never compare equal to its stored copy and force a rebuild on every frame).
 */
export function ensureLut(
  t: EyeTables,
  coverage: readonly number[],
  chars: readonly string[],
): void {
  const n = coverage.length;
  if (n < 2) throw new Error('eye theme: the surface has no glyph coverage');
  if (chars.length !== n) {
    throw new Error(
      `eye theme: the surface has ${chars.length} characters but ${n} coverage values`,
    );
  }
  if (t.lutBuilt && sameCoverage(t, coverage)) return;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(coverage[i])) {
      throw new Error(`eye theme: the surface coverage of glyph ${i} is not a finite number`);
    }
  }
  for (let i = 0; i < n; i++) t.lutCoverage[i] = coverage[i] as number;
  const cand: number[] = [];
  for (const ch of RAMP_CHARS) {
    const index = chars.indexOf(ch);
    if (index > 0) cand.push(index);
  }
  if (cand.length < 2) throw new Error('eye theme: the surface charset lacks the ramp glyphs');
  cand.sort((a, b) => (coverage[a] as number) - (coverage[b] as number) || a - b);
  const max = coverage[cand[cand.length - 1] as number] as number;
  t.lut[0] = 0;
  let j = 0;
  for (let k = 1; k < LUT_N; k++) {
    const goal = (k / (LUT_N - 1)) * max;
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

/** The tables depend on the seed, the grid size and the ramp length. */
export function buildTables(
  seed: number,
  cols: number,
  rows: number,
  rampLength: number,
): EyeTables {
  const glyph = new Uint16Array(SLOT_CHARS.length);
  const n = cols * rows;
  const nzA = new Uint8Array(n);
  const nzB = new Uint8Array(n);
  const nzC = new Uint8Array(n);
  const skinL = new Uint8Array(n);
  const lidL = new Uint8Array(n);
  const rowBand = new Float32Array(rows);
  for (let r = 0; r < rows; r++) rowBand[r] = rand4(r, 1, seed, CH.ROW_BAND);
  const fibre = new Float32Array(K.FIBRE_N);
  for (let a = 0; a < K.FIBRE_N; a++) fibre[a] = rand4(a, 0, seed, CH.FIBRE);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      nzA[i] = Math.floor(rand4(c, r, seed, CH.NOISE_A) * 256);
      nzB[i] = Math.floor(rand4(c, r, seed, CH.NOISE_B) * 256);
      nzC[i] = Math.floor(rand4(c, r, seed, CH.NOISE_C) * 256);
      skinL[i] = Math.round(clamp01(skinBrightness(c, r, cols, rows, seed)) * 255);
      lidL[i] = Math.round(clamp01(lidBrightness(c, r, rows, seed)) * 255);
    }
  }
  return {
    cols,
    rows,
    seed,
    glyph,
    lut: new Uint16Array(LUT_N),
    lutCoverage: new Float32Array(rampLength),
    lutBuilt: false,
    lutStep: 1,
    nzA,
    nzB,
    nzC,
    skinL,
    lidL,
    rowBand,
    fibre,
    spokeReach: new Float32Array(K.SPOKES),
    spokeHalf: new Float32Array(K.SPOKES),
    colS: new Float32Array(cols),
    upRest: new Float32Array(cols),
    loRest: new Float32Array(cols),
    upNow: new Float32Array(cols),
    loNow: new Float32Array(cols),
    shadowUp: new Float32Array(cols),
    shadowLo: new Float32Array(cols),
    rowGlyphs: new Uint16Array(cols),
    rowColors: new Uint8Array(cols * 3),
  };
}

/** Smooth value noise 0..1 on a lattice of `sx` x `sy` cells (bilinear, smoothstepped). */
function vnoise(c: number, r: number, sx: number, sy: number, seed: number, ch: number): number {
  const x = c / sx;
  const y = r / sy;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smoothstep(0, 1, x - ix);
  const fy = smoothstep(0, 1, y - iy);
  const a = rand4(ix, iy, seed, ch);
  const b = rand4(ix + 1, iy, seed, ch);
  const c2 = rand4(ix, iy + 1, seed, ch);
  const d = rand4(ix + 1, iy + 1, seed, ch);
  return a + (b - a) * fx + (c2 - a) * fy + (a - b - c2 + d) * fx * fy;
}

/** A rectangular region weight 0..1 with soft edges (fractions of the grid). */
function box(
  X: number,
  Y: number,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  soft = 0.03,
): number {
  return (
    smoothstep(x0 - soft, x0 + soft, X) *
    (1 - smoothstep(x1 - soft, x1 + soft, X)) *
    smoothstep(y0 - soft, y0 + soft, Y) *
    (1 - smoothstep(y1 - soft, y1 + soft, Y))
  );
}

// --- skin texture ---------------------------------------------------------------------------

/**
 * Static skin texture as a brightness 0..1 (0 = empty), a pure function of the cell and the seed,
 * laid out on reference frames f76 / f227: a solid triangle of dash rows lower left (apex near
 * column 24, row 46), speck clusters right of the eye, under it and upper left, a few specks
 * elsewhere, and a dash row at the bottom. Glyphs come from the dots-and-dashes end of the ramp
 * (brightness stays below the dense band).
 */
function skinBrightness(c: number, r: number, cols: number, rows: number, seed: number): number {
  const X = (c + 0.5) / cols;
  const Y = (r + 0.5) / rows;
  const h = rand4(c, r, seed, CH.SKIN_PICK);
  const h2 = rand4(c, r, seed, CH.SKIN_GLYPH);

  // Triangle: apex (0.143, 0.62), left edge to (0.02, 0.76), right edge to (0.315, 0.935).
  if (Y > 0.62 && Y < 1) {
    const ty = Y - 0.62;
    const left = ty < 0.14 ? 0.143 - (0.123 * ty) / 0.14 : 0.02 - Math.min(0.02, (ty - 0.14) * 0.3);
    const right = 0.143 + (0.172 * ty) / 0.315;
    const edge =
      smoothstep(left - 0.012, left + 0.012, X) * (1 - smoothstep(right - 0.012, right + 0.012, X));
    const tail = 1 - 0.3 * smoothstep(0.3, 0.38, ty);
    const chunk = Math.floor((c + Math.floor(rand4(r, 3, seed, CH.TRI_OFFSET) * 9)) / 6);
    const run = rand4(chunk, r, seed, CH.TRI_RUN);
    if (edge > 0.5 && run < 0.9 * tail && h > 0.05) return 0.58 + 0.2 * h2;
  }

  // Speck clusters: blobs of a smooth noise field, thinned per cell, in runs of dashes.
  const blob = vnoise(c, r, 10, 3.5, seed, CH.SKIN_LEFT);
  const blob2 = vnoise(c, r, 5, 2, seed, CH.SKIN_RIGHT);
  const field = 0.65 * blob + 0.35 * blob2;
  const w =
    0.85 * box(X, Y, 0.78, 1.05, 0.26, 0.64) +
    0.7 * box(X, Y, 0.3, 1.05, 0.78, 1.05) +
    0.2 * box(X, Y, -0.05, 1.05, 0.12, 0.9) +
    0.5 * box(X, Y, -0.05, 0.27, 0.03, 0.4) +
    0.3 * box(X, Y, 0.6, 0.98, 0.03, 0.3) +
    0.3 * box(X, Y, 0.1, 0.6, 0.62, 0.8) +
    0.6 * box(X, Y, -0.05, 1.05, 0.86, 1.05);
  const chunk = Math.floor((c + Math.floor(rand4(r, 4, seed, CH.TRI_OFFSET) * 7)) / 4);
  const run = rand4(chunk, r, seed, CH.SKIN_STREAK);
  if (w > 0 && field < Math.min(0.95, w) * 0.58 && run < 0.85 && h > 0.1) return 0.52 + 0.28 * h2;

  // A dash row near the bottom edge and a few lone dots elsewhere.
  if (
    r === rows - 3 &&
    X > 0.04 &&
    X < 0.9 &&
    rand4(Math.floor(c / 5), r, seed, CH.SKIN_BOTTOM_ROW) < 0.7
  ) {
    return 0.46 + 0.2 * h2;
  }
  if (h < 0.012) return 0.3 + 0.2 * h2;
  return 0;
}

/**
 * Lid skin inside the almond (what a closed or closing lid shows): fine speckle, a little darker
 * than the skin around, denser toward the lower edge.
 */
function lidBrightness(c: number, r: number, rows: number, seed: number): number {
  const Y = (r + 0.5) / rows;
  const f = vnoise(c, r, 7, 2.5, seed, CH.SKIN_MID);
  const h = rand4(c, r, seed, CH.LID_PICK);
  const h2 = rand4(c, r, seed, CH.LID_GLYPH);
  const dens = 0.16 + 0.1 * smoothstep(0.4, 0.65, Y);
  if (h < dens * (0.3 + 1.5 * f)) return 0.14 + 0.22 * h2;
  return 0;
}
