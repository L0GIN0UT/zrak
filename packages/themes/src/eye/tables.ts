import { rand4, smoothstep } from '../math';
import { CH } from './channels';
import * as K from './constants';

/**
 * The characters the eye draws with; the surface charset must contain all of them. Letters and
 * digits are out on purpose: at 100 % they read as digits, not as ink.
 */
export const EYE_CHARSET = ' .:-=+*|';

/** Glyph slots (indices into `EyeTables.glyph`). */
export const G_DOT = 0;
export const G_COLON = 1;
export const G_DASH = 2;
export const G_EQ = 3;
export const G_PLUS = 4;
export const G_STAR = 5;
export const G_BAR = 6;
export const SLOT_CHARS: readonly string[] = ['.', ':', '-', '=', '+', '*', '|'];

/** Static, seed- and surface-dependent data, built once so that `render` only does lookups. */
export interface EyeTables {
  readonly cols: number;
  readonly rows: number;
  readonly seed: number;
  /** The surface character array the glyph slots were resolved against. */
  readonly chars: readonly string[];
  /** Surface glyph index per slot. */
  readonly glyph: Uint16Array;
  /** Two independent noise fields per cell, 0..255. */
  readonly nzA: Uint8Array;
  readonly nzB: Uint8Array;
  /** Skin texture: glyph slot + 1 (0 = empty) and brightness 0..255 per cell. */
  readonly skinG: Uint8Array;
  readonly skinK: Uint8Array;
  /** Per row: phase of the sclera dash gaps. */
  readonly rowPhase: Uint8Array;
  /** Per row: share of `+` cells in the iris lattice (row banding). */
  readonly rowPlus: Float32Array;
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

/** Resolves the glyph slots against the surface characters; throws when one is missing. */
export function resolveGlyphs(chars: readonly string[]): Uint16Array {
  const glyph = new Uint16Array(SLOT_CHARS.length);
  for (let i = 0; i < SLOT_CHARS.length; i++) {
    const ch = SLOT_CHARS[i] as string;
    const index = chars.indexOf(ch);
    if (index <= 0) {
      throw new Error(
        `eye theme: the surface charset has no "${ch}" glyph (needs "${EYE_CHARSET}")`,
      );
    }
    glyph[i] = index;
  }
  return glyph;
}

export function buildTables(
  seed: number,
  cols: number,
  rows: number,
  chars: readonly string[],
): EyeTables {
  const glyph = resolveGlyphs(chars); // fail before any per-cell work
  const n = cols * rows;
  const nzA = new Uint8Array(n);
  const nzB = new Uint8Array(n);
  const skinG = new Uint8Array(n);
  const skinK = new Uint8Array(n);
  const rowPhase = new Uint8Array(rows);
  const rowPlus = new Float32Array(rows);
  for (let r = 0; r < rows; r++) {
    rowPhase[r] = Math.floor(rand4(r, 1, seed, CH.ROW_PHASE) * K.SCLERA_DASH_PERIOD);
    const u = rand4(r, 2, seed, CH.ROW_PLUS);
    rowPlus[r] = K.PLUS_MIN + K.PLUS_SPAN * u * u;
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      nzA[i] = Math.floor(rand4(c, r, seed, CH.NOISE_A) * 256);
      nzB[i] = Math.floor(rand4(c, r, seed, CH.NOISE_B) * 256);
      const slot = skinSlot(c, r, cols, rows, seed);
      if (slot > 0) {
        skinG[i] = slot;
        skinK[i] = Math.floor(skinBrightness * 255);
      }
    }
  }
  return {
    cols,
    rows,
    seed,
    chars,
    glyph,
    nzA,
    nzB,
    skinG,
    skinK,
    rowPhase,
    rowPlus,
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

// --- skin texture ---------------------------------------------------------------------------

/** Brightness (0..1) of the cell chosen by `skinSlot`; module scratch, only used while building. */
let skinBrightness = 0;

/**
 * Static skin texture, a pure function of the cell and the seed: the white dashed triangle lower
 * left (apex near column 27), speck clusters upper right (diagonal streaks) and upper left, a few
 * clusters low in the frame, sparse specks in the bottom rows and a dash row near the bottom.
 * Everything else stays dark and clean. Returns a glyph slot + 1, or 0 for an empty cell.
 */
function skinSlot(c: number, r: number, cols: number, rows: number, seed: number): number {
  const X = (c + 0.5) / cols;
  const Y = (r + 0.5) / rows;
  const h = rand4(c, r, seed, CH.SKIN_PICK);
  const h2 = rand4(c, r, seed, CH.SKIN_GLYPH);
  skinBrightness = 0.55 + 0.45 * h2;

  // Triangle: apex at X 0.16 / Y 0.61, widening to the frame edge and X 0.33 at Y 0.93. Rows come
  // in bands of three; dashes run 4-9 cells with 1-2 cell gaps. Full white, `=` and `-` only.
  const ty = (Y - 0.61) / 0.32;
  if (ty > 0 && ty < 1.1) {
    const half = 0.17 * ty;
    const edge = smoothstep(half + 0.03, half - 0.03, Math.abs(X - 0.16));
    const cover = edge * smoothstep(0, 0.06, ty) * (1 - 0.35 * smoothstep(0.85, 1.1, ty));
    const chunk = Math.floor((c + Math.floor(rand4(r, 3, seed, CH.TRI_OFFSET) * 9)) / 7);
    const run = rand4(chunk, r, seed, CH.TRI_RUN);
    if (run < cover * 0.95 && h > 0.07) {
      skinBrightness = 0.92 + 0.08 * h2;
      return (h2 < 0.6 ? G_EQ : G_DASH) + 1;
    }
  }

  // Specks live only in clusters and in the sparse bottom rows.
  let density = Y > 0.8 ? 0.12 : 0;

  // Speck clusters: diagonal "\" streaks upper right, smaller ones upper left, a few low down.
  const right =
    smoothstep(0.7, 0.78, X) * smoothstep(0.1, 0.17, Y) * (1 - smoothstep(0.46, 0.56, Y));
  if (
    right > 0 &&
    rand4(Math.floor((c - 1.0 * r + 200) / 5), Math.floor(r / 3), seed, CH.SKIN_RIGHT) < 0.8 * right
  ) {
    density = Math.max(density, 0.7);
  }
  const left =
    (1 - smoothstep(0.2, 0.28, X)) * smoothstep(0.03, 0.09, Y) * (1 - smoothstep(0.3, 0.4, Y));
  if (
    left > 0 &&
    rand4(Math.floor((c + 0.8 * r + 300) / 5), Math.floor(r / 3), seed, CH.SKIN_LEFT) < 0.6 * left
  ) {
    density = Math.max(density, 0.5);
  }
  if (Y > 0.76 && rand4(Math.floor(c / 6), Math.floor(r / 2), seed, CH.SKIN_LOW) < 0.3) {
    density = Math.max(density, 0.5);
  }
  if (Y > 0.1 && Y < 0.8 && rand4(Math.floor(c / 8), Math.floor(r / 4), seed, CH.SKIN_MID) < 0.16) {
    density = Math.max(density, 0.4);
  }

  // A thin dash row near the bottom edge.
  if (
    r === rows - 4 &&
    X > 0.08 &&
    X < 0.92 &&
    rand4(Math.floor(c / 6), r, seed, CH.SKIN_BOTTOM_ROW) < 0.5 &&
    (c + r) % 7 !== 3
  ) {
    return G_DASH + 1;
  }

  if (h < density) {
    if (density > 0.4) return (h2 < 0.4 ? G_DOT : h2 < 0.7 ? G_COLON : G_DASH) + 1;
    return (h2 < 0.58 ? G_DOT : h2 < 0.85 ? G_COLON : G_DASH) + 1;
  }
  return 0;
}
