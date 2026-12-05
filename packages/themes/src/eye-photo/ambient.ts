import type { MutableEffects } from '@asci/engine';
import { clamp, lerp, rand4 } from '../math';
import * as K from '../eye/constants';
import { LINE_INK, putInk, shiftSegment } from '../eye/render';
import { G_EQ, type EyeTables } from '../eye/tables';
import type { EyeState } from '../eye/state';

/**
 * Ambient glitch of the photo eye: sparse, seeded events while nothing is happening. Three kinds
 * (row slip, dropout block, chroma twitch), each a few 30 fps video frames long; the pattern is held
 * for a whole video frame and changes on the next. Between events the picture is the calm one.
 */

export const AMBIENT_SLIP = 0;
export const AMBIENT_DROPOUT = 1;
export const AMBIENT_CHROMA = 2;
export type AmbientKind = 0 | 1 | 2;

/** Seconds between events when calm (a rising threat shortens them, see `THREAT_RATE`). */
export const GAP: readonly [number, number] = [0.9, 2.6];
/** Threat 1 counts time 1 / 0.55 times as fast (gaps x 0.55). */
/** Countdown speed-up at full PC load (1.6 times the events; the quiet gaps stay). */
const LOAD_RATE = 0.6;
const THREAT_RATE = 1 / 0.55 - 1;
/** Kind shares: slip below the first, dropout below the second, chroma above. */
const SHARE_SLIP = 0.55;
const SHARE_DROPOUT = 0.85;
/** Quiet time after a blink or a click event, and the lead before a blink in which none starts. */
export const QUIET = 0.4;
const BLINK_LEAD = 0.25;
const FRAME = 1 / 30;
const EPS = 1e-9;

/** Slip: engine split level; chroma twitch: split level and separation in cell widths. */
const SLIP_SPLIT = 0.6;
const DROP_SPLIT = 0.5;
const CHROMA_SPLIT = 1;
const CHROMA_CELLS = 2.5;
const DROP_GAP_SHARE = 0.25;
const DROP_SCRAMBLE_SHARE = 0.3;
const LINE_GAP_SHARE = 0.1;

// Geometry is written in design units of the 168 x 74 reference grid and scaled to the surface
// (`rows / K.GRID.rows`, `cols / K.GRID.cols`) so that an event covers the same share of the picture
// on every grid. Counts and sizes never drop below one cell.
/** Slip: lines per frame (3..7), line height in rows (1..3), shift in cells (4..18). */
const SLIP_LINES: readonly [number, number] = [3, 5];
const SLIP_HEIGHT: readonly [number, number] = [1, 3];
const SLIP_SHIFT: readonly [number, number] = [4, 15];
/** A slip needs this share of the row to carry ink to be worth drawing there. */
const SLIP_MIN_INK = 0.25;
const SLIP_ROW_TRIES = 5;
/** Dropout rectangle: width in cells (40..110), height in rows (5..13), inset from a side edge. */
const DROP_WIDTH: readonly [number, number] = [40, 71];
const DROP_HEIGHT: readonly [number, number] = [5, 9];
const DROP_INSET = 10;
const DROP_OVERHANG = 3;
/**
 * Where the rectangle may sit: the lower skin (most), the flanks beside the eye corners, the top
 * corners. The lower zone is measured from the bottom edge, the others are [first, last] top rows
 * (design rows).
 */
const ZONE_LOWER = 0.45;
const ZONE_FLANK = 0.85;
const LOWER_BIAS_SCALE = 0.6;
const LOWER_FIRST_FROM_END = 22;
const LOWER_LAST_FROM_END = 3;
const FLANK: readonly [number, number] = [28, 50];
const CORNER: readonly [number, number] = [8, 24];
/** Scramble mode: per-row shift in cells (3..22). */
const SCRAMBLE_SHIFT: readonly [number, number] = [3, 20];
/** Smear: how far above the rectangle a bar's source row may lie, and how far a source is searched. */
const SMEAR_SRC_SPAN = 6;
const SMEAR_SEARCH = 8;
const SMEAR_BELOW_SHARE = 0.3;
const SMEAR_GROUP_W = 4;
/** One-row tears through the rectangle per video frame (1..3), their length (15..50) and shift (4..14). */
const TEAR_COUNT = 3;
const TEAR_LEN: readonly [number, number] = [15, 36];
const TEAR_SHIFT: readonly [number, number] = [4, 11];

/**
 * Hash channels of the ambient glitch: their own range (200 and up), apart from `eye/channels`
 * (1..104), so no stream of the picture tables is ever shared with the schedule.
 */
const AC = {
  KIND: 201,
  GAP: 202,
  FRAMES: 203,
  SEED: 204,
  MODE: 205,
  ZONE: 206,
  W: 207,
  H: 208,
  X: 209,
  Y: 210,
  N: 211,
  ROW: 212,
  ROWH: 213,
  DIR: 214,
  MAG: 215,
  GROUP_W: 216,
  GROUP_GAP: 217,
  LINE_ROW: 218,
  LINE_GAP: 219,
  SCR_MAG: 220,
  SCR_DIR: 221,
  GROUP_SRC: 222,
  GROUP_DIR: 223,
  TEAR_N: 224,
  TEAR_ROW: 225,
  TEAR_LEN: 226,
  TEAR_MID: 227,
  TEAR_MAG: 228,
  TEAR_DIR: 229,
} as const;

export interface AmbientState {
  /**
   * Host / test switch, not part of the eye's behaviour: when false no event is drawn (the schedule
   * keeps running). Tests compare a frame against the same state with the glitch off.
   */
  on: boolean;
  /** Seconds of simulated time. */
  time: number;
  /** Countdown to the next event (scaled by threat while it runs). */
  timer: number;
  /** No event starts before this time (after a blink or click event). */
  quietUntil: number;
  /** Events started so far. */
  count: number;
  active: boolean;
  kind: AmbientKind;
  /** Seconds since the event started, and its length in video frames. */
  elapsed: number;
  frames: number;
  seed: number;
  /** Sustained loudness 0..1 (set by the reactions): the countdown runs up to 1 / 0.6 times faster. */
  loud: number;
  /** Set by the reactions while typing is fast: dropouts started now prefer the lower skin band. */
  lowerBias: boolean;
  /** `lowerBias` as it was when the running event started. */
  eventLower: boolean;
}

/** Loud sound counts time 1 / 0.6 times as fast at `loud` 1 (gaps x 0.6). */
const LOUD_RATE = 1 / 0.6 - 1;

export function createAmbient(seed: number): AmbientState {
  return {
    loud: 0,
    lowerBias: false,
    eventLower: false,
    on: true,
    time: 0,
    timer: gapFor(seed, 0),
    quietUntil: 0,
    count: 0,
    active: false,
    kind: AMBIENT_SLIP,
    elapsed: 0,
    frames: 0,
    seed: 0,
  };
}

const gapFor = (seed: number, n: number): number => lerp(GAP[0], GAP[1], rand4(seed, n, 0, AC.GAP));

/** Video frame of the running event (0-based). */
export const ambientFrame = (a: AmbientState): number => Math.floor(a.elapsed / FRAME + 1e-6);

/** True while an ambient event is drawn (it never runs together with a blink or a click event). */
export const ambientActive = (s: EyeState, a: AmbientState): boolean =>
  a.on && a.active && s.phase === 'calm';

function endEvent(s: EyeState, a: AmbientState): void {
  a.active = false;
  a.timer = gapFor(s.seed, a.count);
}

function startEvent(s: EyeState, a: AmbientState, force?: AmbientKind): void {
  const n = ++a.count;
  const sd = s.seed;
  const u = rand4(sd, n, 0, AC.KIND);
  a.kind =
    force ?? (u < SHARE_SLIP ? AMBIENT_SLIP : u < SHARE_DROPOUT ? AMBIENT_DROPOUT : AMBIENT_CHROMA);
  a.eventLower = a.lowerBias;
  const f = rand4(sd, n, 0, AC.FRAMES);
  a.frames =
    force !== undefined
      ? 2 + Math.floor(f * 2) // an accent is shorter than a scheduled event
      : a.kind === AMBIENT_SLIP
        ? 3 + Math.floor(f * 3)
        : a.kind === AMBIENT_DROPOUT
          ? 4 + Math.floor(f * 4)
          : 3 + Math.floor(f * 2);
  a.seed = (rand4(sd, n, 0, AC.SEED) * 0x7fffffff) | 0;
  a.elapsed = 0;
  a.active = true;
}

/** Advances the schedule by one fixed step; call after the eye state machine. */
export function updateAmbient(s: EyeState, a: AmbientState, dt: number): void {
  a.time += dt;
  if (s.phase !== 'calm' || s.pendingClick) {
    // A blink or a click event is running: nothing ambient, and a quiet gap after it.
    if (a.active) endEvent(s, a);
    a.quietUntil = a.time + QUIET;
    return;
  }
  if (a.active) {
    a.elapsed += dt;
    if (a.elapsed >= a.frames * FRAME - EPS) endEvent(s, a);
    return;
  }
  // The eye gets nervous when the pointer is on the pupil: the countdown runs faster.
  a.timer -= dt * (1 + THREAT_RATE * s.threat + LOUD_RATE * a.loud + LOAD_RATE * s.mood.load);
  if (a.timer > 0 || a.time < a.quietUntil - EPS) return;
  if (blinkSoon(s)) return;
  startEvent(s, a);
}

/** A blink is about to start (it never starts while the pointer is on the eye). */
const blinkSoon = (s: EyeState): boolean =>
  s.threat < K.BLINK_MAX_THREAT && s.sinceBlink + BLINK_LEAD >= s.nextBlink;

/**
 * Starts a short slip right now (the accent of a sound onset) when an ambient event is allowed:
 * none running, calm phase, no click pending, past the quiet gap and not just before a blink.
 * Call after `updateAmbient` of the same step. The next scheduled event is counted from its end.
 */
export function fireAmbient(s: EyeState, a: AmbientState): boolean {
  if (a.active || s.phase !== 'calm' || s.pendingClick) return false;
  if (a.time < a.quietUntil - EPS || blinkSoon(s)) return false;
  startEvent(s, a, AMBIENT_SLIP);
  return true;
}

// --- drawing -----------------------------------------------------------------------------------

/** `base + floor(u * span)` design units scaled by `k`, at least one cell. */
const scaled = (base: number, span: number, u: number, k: number): number =>
  Math.max(1, Math.round((base + Math.floor(u * span)) * k));

/**
 * Vertical hold inside the rectangle rows `r0..r1`, columns `c0..c1`: columns come in groups 1-4
 * wide, each group copies one inked cell over the rectangle (as the shut-lid bars do) and a dropped
 * group leaves a dark gap. Everything is re-seeded with the video frame: the group widths, which
 * groups drop, the source row (up to `SMEAR_SRC_SPAN` rows above the rectangle, or the first inked
 * cell below it) change from frame to frame. The caller guarantees `0 < r0 < r1 <= rows` and
 * `0 <= c0 < c1 <= cols`; sources are searched only inside the grid.
 */
function smearRect(
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  c0: number,
  c1: number,
  r0: number,
  r1: number,
  fi: number,
  seed: number,
): void {
  const { cols, rows } = t;
  let c = c0;
  let group = 0;
  while (c < c1) {
    const w = 1 + Math.floor(rand4(group, fi, seed, AC.GROUP_W) * SMEAR_GROUP_W);
    const gap = rand4(group, fi, seed, AC.GROUP_GAP) < DROP_GAP_SHARE;
    const below = r1 < rows && rand4(group, fi, seed, AC.GROUP_DIR) < SMEAR_BELOW_SHARE;
    let s0 = below
      ? r1
      : Math.max(0, r0 - 1 - Math.floor(rand4(group, fi, seed, AC.GROUP_SRC) * SMEAR_SRC_SPAN));
    // The held cell is the nearest inked one from the start row, away from the rectangle.
    const step = below ? 1 : -1;
    for (let n = 0; n < SMEAR_SEARCH; n++) {
      const next = s0 + step;
      if (glyphs[s0 * cols + c] !== 0 || next < 0 || next >= rows) break;
      s0 = next;
    }
    const sg = glyphs[s0 * cols + c] as number;
    const so = (s0 * cols + c) * 3;
    for (let k = 0; k < w && c + k < c1; k++) {
      for (let r = r0; r < r1; r++) {
        const i = r * cols + c + k;
        const o = i * 3;
        if (gap || sg === 0) {
          glyphs[i] = 0;
          colors[o] = colors[o + 1] = colors[o + 2] = 0;
        } else {
          glyphs[i] = sg;
          colors[o] = colors[so] as number;
          colors[o + 1] = colors[so + 1] as number;
          colors[o + 2] = colors[so + 2] as number;
        }
      }
    }
    c += w;
    group++;
  }
}

function drawSlip(
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  fi: number,
  seed: number,
): void {
  const { cols, rows } = t;
  const sx = cols / K.GRID.cols;
  const sy = rows / K.GRID.rows;
  const n = scaled(SLIP_LINES[0], SLIP_LINES[1], rand4(fi, 0, seed, AC.N), sy);
  for (let j = 0; j < n; j++) {
    // A slip on a blank row would not show: take the first of a few seeded rows that carries ink.
    let r0 = 0;
    for (let a = 0; a < SLIP_ROW_TRIES; a++) {
      r0 = Math.floor(rand4(fi, j * 8 + a, seed, AC.ROW) * rows);
      let ink = 0;
      for (let c = 0; c < cols; c++) if (glyphs[r0 * cols + c] !== 0) ink++;
      if (ink >= SLIP_MIN_INK * cols) break;
    }
    const h = scaled(SLIP_HEIGHT[0], SLIP_HEIGHT[1], rand4(fi, j, seed, AC.ROWH), sy);
    const mag = scaled(SLIP_SHIFT[0], SLIP_SHIFT[1], rand4(fi, j, seed, AC.MAG), sx);
    const k = rand4(fi, j, seed, AC.DIR) < 0.5 ? -mag : mag;
    for (let r = r0; r < r0 + h && r < rows; r++) shiftSegment(t, glyphs, colors, r, 0, cols, k);
  }
}

/** Top row of the dropout rectangle, in surface rows, for the zone draw `zone` and position `dy`. */
function dropTopRow(rows: number, h: number, zone: number, dy: number): number {
  const sy = rows / K.GRID.rows;
  const end = K.GRID.rows;
  const [lo, hi] =
    zone < ZONE_LOWER
      ? [(end - LOWER_FIRST_FROM_END) * sy, (end - LOWER_LAST_FROM_END) * sy - h]
      : zone < ZONE_FLANK
        ? [FLANK[0] * sy, FLANK[1] * sy]
        : [CORNER[0] * sy, CORNER[1] * sy];
  return Math.max(1, Math.min(rows - h, Math.round(lerp(lo, hi, dy))));
}

/** One-row tears of 15-50 cells (new rows and places every frame) inside or through the rectangle. */
function dropTears(
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  c0: number,
  c1: number,
  r0: number,
  r1: number,
  fi: number,
  seed: number,
): void {
  const sx = t.cols / K.GRID.cols;
  const n = 1 + Math.floor(rand4(fi, 0, seed, AC.TEAR_N) * TEAR_COUNT);
  for (let j = 0; j < n; j++) {
    const r = r0 + Math.floor(rand4(fi, j, seed, AC.TEAR_ROW) * (r1 - r0));
    const len = scaled(TEAR_LEN[0], TEAR_LEN[1], rand4(fi, j, seed, AC.TEAR_LEN), sx);
    const mid = c0 + rand4(fi, j, seed, AC.TEAR_MID) * (c1 - c0);
    const mag = scaled(TEAR_SHIFT[0], TEAR_SHIFT[1], rand4(fi, j, seed, AC.TEAR_MAG), sx);
    const k = rand4(fi, j, seed, AC.TEAR_DIR) < 0.5 ? -mag : mag;
    const start = Math.round(mid - len / 2);
    shiftSegment(t, glyphs, colors, r, start, start + len, k);
  }
}

function drawDropout(
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  fi: number,
  seed: number,
  lower: boolean,
): void {
  const { cols, rows } = t;
  const sx = cols / K.GRID.cols;
  const sy = rows / K.GRID.rows;
  // The rectangle belongs to the event (it does not move between frames); its content changes.
  const w = Math.min(cols, scaled(DROP_WIDTH[0], DROP_WIDTH[1], rand4(0, 0, seed, AC.W), sx));
  const h = Math.min(rows, scaled(DROP_HEIGHT[0], DROP_HEIGHT[1], rand4(0, 0, seed, AC.H), sy));
  // Fast typing: the draw is squeezed into the lower and flank zones, the lower one gets 75 %.
  const zone = rand4(0, 0, seed, AC.ZONE) * (lower ? LOWER_BIAS_SCALE : 1);
  const dx = Math.floor(rand4(0, 0, seed, AC.X) * DROP_INSET * sx);
  const dy = rand4(0, 0, seed, AC.Y);
  const left = rand4(0, 2, seed, AC.ZONE) < 0.5;
  const over = Math.round(DROP_OVERHANG * sx);
  const c0 = clamp(left ? dx - over : cols - w - dx + over, 0, cols - 1);
  const c1 = Math.min(cols, c0 + w);
  const r0 = dropTopRow(rows, h, zone, dy);
  const r1 = Math.min(rows, r0 + h);
  if (r1 <= r0) return;
  if (rand4(0, 1, seed, AC.MODE) < DROP_SCRAMBLE_SHARE) {
    for (let r = r0; r < r1; r++) {
      const mag = scaled(SCRAMBLE_SHIFT[0], SCRAMBLE_SHIFT[1], rand4(r, fi, seed, AC.SCR_MAG), sx);
      const k = rand4(r, fi, seed, AC.SCR_DIR) < 0.5 ? -mag : mag;
      shiftSegment(t, glyphs, colors, r, c0, c1, k);
    }
  } else {
    smearRect(t, glyphs, colors, c0, c1, r0, r1, fi, seed);
  }
  dropTears(t, glyphs, colors, c0, c1, r0, r1, fi, seed);
}

/** A full-width chroma line on one seeded row (rows are always inside the grid). */
function drawChromaLine(
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  fi: number,
  seed: number,
): void {
  const { cols, rows } = t;
  const r = Math.floor(rand4(fi, 0, seed, AC.LINE_ROW) * rows);
  const eq = t.glyph[G_EQ] as number;
  for (let c = 0; c < cols; c++) {
    if (rand4(c, r, seed, AC.LINE_GAP) < LINE_GAP_SHARE) continue;
    putInk(glyphs, colors, r * cols + c, eq, LINE_INK);
  }
}

/** Draws the running ambient event over the finished picture and sets the engine effect levels. */
export function drawAmbient(
  a: AmbientState,
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  fx: MutableEffects,
): void {
  const fi = ambientFrame(a);
  switch (a.kind) {
    case AMBIENT_SLIP:
      fx.split = SLIP_SPLIT;
      drawSlip(t, glyphs, colors, fi, a.seed);
      break;
    case AMBIENT_DROPOUT:
      fx.split = DROP_SPLIT;
      drawDropout(t, glyphs, colors, fi, a.seed, a.eventLower);
      break;
    default:
      fx.split = CHROMA_SPLIT;
      fx.splitCells = CHROMA_CELLS;
      drawSlip(t, glyphs, colors, fi, a.seed);
      drawChromaLine(t, glyphs, colors, fi, a.seed);
      drawChromaLine(t, glyphs, colors, fi + 7, a.seed);
      break;
  }
}
