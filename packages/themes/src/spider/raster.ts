import { TAU } from '../math';
import * as C from './constants';
import { flareOf } from './legs';
import { POSE_SLOTS } from './pose';
import type { SpiderState } from './state';
import { PRIM_GLOW, PRIM_HALO, PRIM_SLIP, type SpiderTables } from './tables';

/**
 * Rasterises the creature into the brightness / kind / glow buffers of the tables: nothing but
 * straight hard-edged bars. Each limb is a thick upper bone and a thin spike below a sharp knee;
 * there is no body, only the junction where they meet.
 */

/** How far outside the outline a cell centre may be and still belong to the shape (units). */
const EDGE = 0.1;
/** Width of the dark seam that sets a heavy bar apart from what lies behind it (units). */
const SEAM = 0.75;
/** Values of the `mark` buffer: what the cell belongs to. */
export const MARK_BAR = 0;
export const MARK_SPIKE = 1;
export const MARK_NODE = 2;
export const MARK_GHOST = 3;
export const MARK_EYE = 4;
export const MARK_IRIS = 5;
export const MARK_PUPIL = 6;

const columnOf = (t: SpiderTables, x: number): number => {
  const x0 = t.colX[0] as number;
  const w = t.cols > 1 ? (t.colX[1] as number) - x0 : 1;
  return (x - x0) / w;
};
const rowOf = (t: SpiderTables, y: number): number => {
  const y0 = t.rowY[0] as number;
  const h = t.rows > 1 ? (t.rowY[1] as number) - y0 : 1;
  return (y - y0) / h;
};

/**
 * The bar being drawn travels in `t.prim`: passing a dozen fractions through calls that are not
 * inlined would put them on the heap every frame. Slots: ax, ay, bx, by, half width at a, half
 * width at b, brightness, mark, seam.
 */
function bar(t: SpiderTables): void {
  const p = t.prim;
  const ax = p[0] as number;
  const ay = p[1] as number;
  const bx = p[2] as number;
  const by = p[3] as number;
  const slip =
    (p[PRIM_SLIP] as number) *
    (t.colX.length > 1 ? (t.colX[1] as number) - (t.colX[0] as number) : 1);
  const reach =
    Math.max(p[4] as number, p[5] as number) * 1.5 + (p[PRIM_GLOW] as number) + Math.abs(slip);
  const c0 = Math.max(0, Math.ceil(columnOf(t, Math.min(ax, bx) - reach)));
  const c1 = Math.min(t.cols - 1, Math.floor(columnOf(t, Math.max(ax, bx) + reach)));
  const r0 = Math.max(0, Math.ceil(rowOf(t, Math.min(ay, by) - reach)));
  const r1 = Math.min(t.rows - 1, Math.floor(rowOf(t, Math.max(ay, by) + reach)));
  for (let r = r0; r <= r1; r++) barRow(t, r, c0, c1);
}

/** One row of a tapered box: square ends and straight sides, so the joints come out angular. */
function barRow(t: SpiderTables, r: number, c0: number, c1: number): void {
  const { colX, lum, mark, glow, cols, prim } = t;
  const ax = prim[0] as number;
  const ay = prim[1] as number;
  let ex = (prim[2] as number) - ax;
  let ey = (prim[3] as number) - ay;
  const length = Math.sqrt(ex * ex + ey * ey);
  if (length > 1e-6) {
    ex /= length;
    ey /= length;
  } else {
    ex = 1;
    ey = 0;
  }
  const ra = prim[4] as number;
  const rb = prim[5] as number;
  const tone = prim[6] as number;
  const kind = prim[7] as number;
  const seam = prim[8] === 1 ? SEAM : 0;
  const glowR = prim[PRIM_GLOW] as number;
  const py = (t.rowY[r] as number) - ay;
  // a desynced limb: pairs of rows slide left and right
  const cellWidth = cols > 1 ? (colX[1] as number) - (colX[0] as number) : 1;
  const slide = (prim[PRIM_SLIP] as number) * cellWidth * ((r & 2) === 0 ? 1 : -0.6);
  // a box runs a little past its ends, so two bars meeting at an angle close up into a corner
  const overA = ra * 0.45;
  const overB = rb * 0.45;
  for (let c = c0; c <= c1; c++) {
    const px = (colX[c] as number) - ax - slide;
    const s = px * ex + py * ey;
    const v = py * ex - px * ey;
    const u = s <= 0 ? 0 : s >= length ? 1 : s / (length + 1e-9);
    const half = ra + (rb - ra) * u;
    const side = Math.abs(v) - half;
    const end = s < length / 2 ? -overA - s : s - length - overB;
    const out = side > end ? side : end;
    if (out >= glowR) continue;
    const o = r * cols + c;
    const g = out <= 0 ? 1 : 1 - out / glowR;
    if (g > (glow[o] as number)) glow[o] = g;
    if (out > EDGE) {
      if (out < seam) lum[o] = 0;
      continue;
    }
    // flat white, pinker along the two edges
    lum[o] = side > -0.55 && half > 1 ? tone * 0.66 : tone;
    mark[o] = kind;
  }
}

function draw(
  t: SpiderTables,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  ra: number,
  rb: number,
  tone: number,
  kind: number,
  seam: number,
): void {
  const p = t.prim;
  p[0] = ax;
  p[1] = ay;
  p[2] = bx;
  p[3] = by;
  p[4] = ra;
  p[5] = rb;
  p[6] = tone;
  p[7] = kind;
  p[8] = seam;
  bar(t);
}

function drawLimb(s: SpiderState, t: SpiderTables, i: number): void {
  const limb = C.LIMBS[i] as C.Limb;
  const p = s.pose;
  const at = i * POSE_SLOTS;
  const ax = p[at] as number;
  const ay = p[at + 1] as number;
  const kx = p[at + 2] as number;
  const ky = p[at + 3] as number;
  const tx = p[at + 4] as number;
  const ty = p[at + 5] as number;
  const w = limb.width;
  const heavy = w >= C.HEAVY_WIDTH;
  const tone = heavy ? 1 : w > 1 ? 0.74 : 0.48;
  t.prim[PRIM_SLIP] = s.desyncLeft > 0 && i === s.desyncLimb ? C.DESYNC_CELLS : 0;
  if (t.prim[PRIM_SLIP] !== 0) {
    // the slipped limb leaves its double behind, in place
    const slip = t.prim[PRIM_SLIP];
    t.prim[PRIM_SLIP] = 0;
    draw(t, ax, ay, kx, ky, w * 0.8, w, 0.55, MARK_GHOST, 0);
    t.prim[PRIM_SLIP] = slip;
  }
  // the upper bone widens towards the knee
  draw(t, ax, ay, kx, ky, w * 0.8, w, tone, MARK_BAR, heavy ? 1 : 0);
  draw(t, kx, ky, tx, ty, heavy ? 0.66 : 0.5, 0.42, heavy ? 0.9 : tone + 0.1, MARK_SPIKE, 0);
  const node = heavy ? 0.95 : 0.6;
  draw(t, tx - node * 0.5, ty, tx + node * 0.5, ty, node * 0.8, node * 0.8, 1, MARK_NODE, 0);
  if (limb.claw > 0) {
    // the claw breaks off sharply from the line of the spike; a beat snaps it further out
    const dx = tx - kx;
    const dy = ty - ky;
    const k = (limb.claw * (1 + 1.2 * s.snap)) / (Math.sqrt(dx * dx + dy * dy) + 1e-9);
    const turn = limb.bend * 1.25;
    const cx = tx + (dx * Math.cos(turn) - dy * Math.sin(turn)) * k;
    const cy = ty + (dy * Math.cos(turn) + dx * Math.sin(turn)) * k;
    draw(t, tx, ty, cx, cy, 0.5, 0.36, 0.7, MARK_SPIKE, 0);
  }
  t.prim[PRIM_SLIP] = 0;
}

/** The crimson copy a dash leaves where the heavy slabs were a moment ago. */
function drawGhost(s: SpiderState, t: SpiderTables): void {
  if (s.ghost < 0.12) return;
  const p = s.lag;
  for (let i = 0; i < C.LEGS; i++) {
    const limb = C.LIMBS[i] as C.Limb;
    if (limb.width < C.HEAVY_WIDTH) continue;
    const at = i * POSE_SLOTS;
    draw(
      t,
      p[at] as number,
      p[at + 1] as number,
      p[at + 2] as number,
      p[at + 3] as number,
      limb.width * 0.8,
      limb.width,
      Math.max(0.08, s.ghost),
      MARK_GHOST,
      0,
    );
  }
}

function drawJunction(s: SpiderState, t: SpiderTables): void {
  const flare = flareOf(s.clickAge);
  for (let k = 0; k < C.SPURS.length; k++) {
    const spur = C.SPURS[k] as readonly [number, number, number];
    const sway = spur[2] * Math.sin(s.time * (0.7 + 0.45 * k) + k * 2.1) * (s.idle > 0 ? 0.25 : 1);
    const a = s.heading + ((spur[0] + sway) / 360) * TAU;
    const length = spur[1] * flare * (1 + 0.5 * s.snap) * (1 - 0.7 * s.reach);
    const ex = s.x + Math.cos(a) * length;
    const ey = s.y + Math.sin(a) * length;
    draw(t, s.x, s.y, ex, ey, 0.7, 0.4, 0.66, MARK_SPIKE, 0);
  }
  // the junction itself: a short slanted block, no body
  const fx = Math.cos(s.heading + 0.5);
  const fy = Math.sin(s.heading + 0.5);
  const r = C.HUB_RADIUS * (1 + 0.15 * s.audio.bass);
  draw(t, s.x - fx * r, s.y - fy * r, s.x + fx * r, s.y + fy * r, r * 0.75, r, 1, MARK_BAR, 0);
}

/** The one long spike held out at the pointer: two straight pieces with a kink, trembling. */
function drawReach(s: SpiderState, t: SpiderTables): void {
  if (s.reach < 0.05) return;
  const dx = s.px - s.x;
  const dy = s.py - s.y;
  const dist = Math.sqrt(dx * dx + dy * dy) + 1e-9;
  const ux = dx / dist;
  const uy = dy / dist;
  const length = Math.max(0, dist - 1.5) * s.reach;
  const kink = 4.5 * (1 - 0.6 * s.reach);
  const tremble = Math.sin(s.time * 47) * Math.sin(s.time * 3.1) * 0.7 * s.reach;
  const mx = s.x + ux * length * 0.55 - uy * (kink + 1.2);
  const my = s.y + uy * length * 0.55 + ux * (kink + 1.2);
  const ex = s.x + ux * length - uy * tremble;
  const ey = s.y + uy * length + ux * tremble;
  draw(t, s.x, s.y, mx, my, 1.5, 0.9, 0.95, MARK_SPIKE, 1);
  draw(t, mx, my, ex, ey, 0.85, 0.55, 1, MARK_SPIKE, 0);
  draw(t, ex - 0.8, ey, ex + 0.8, ey, 1, 1, 1, MARK_NODE, 0);
}

/**
 * The eye in the junction, cell by cell: a dark socket, an almond of white, a crimson iris that
 * follows the pointer, a dark pupil with a glint. A blink leaves a slit.
 */
function drawEye(s: SpiderState, t: SpiderTables): void {
  const wide = s.wide > 0 ? 1.25 : 1;
  const rx = C.EYE_RX * wide;
  const ry = C.EYE_RY * wide;
  const reachX = rx + C.SOCKET;
  const reachY = ry + C.SOCKET;
  const c0 = Math.max(0, Math.ceil(columnOf(t, s.x - reachX)));
  const c1 = Math.min(t.cols - 1, Math.floor(columnOf(t, s.x + reachX)));
  const r0 = Math.max(0, Math.ceil(rowOf(t, s.y - reachY)));
  const r1 = Math.min(t.rows - 1, Math.floor(rowOf(t, s.y + reachY)));
  for (let r = r0; r <= r1; r++) eyeRow(s, t, r, c0, c1);
}

function eyeRow(s: SpiderState, t: SpiderTables, r: number, c0: number, c1: number): void {
  const { colX, lum, mark, glow, cols } = t;
  const wide = s.wide > 0 ? 1.25 : 1;
  const rx = C.EYE_RX * wide;
  const ry = C.EYE_RY * wide;
  const open = s.blinkLeft > 0 ? 0.16 : 1;
  const dy = (t.rowY[r] as number) - s.y;
  const irisX = s.lookX * (rx - C.IRIS_RADIUS - 0.3);
  const irisY = s.lookY * (ry - C.IRIS_RADIUS * 0.55);
  const iris = C.IRIS_RADIUS * (1 + 0.22 * s.audio.bass);
  const pupil = C.PUPIL_RADIUS * (s.wide > 0 ? 0.65 : 1 + 0.25 * s.audio.bass);
  for (let c = c0; c <= c1; c++) {
    const dx = (colX[c] as number) - s.x;
    const o = r * cols + c;
    // pointed corners: the lids close in on the ends of the almond
    const across = dx / rx;
    const lid = ry * (1 - across * across) * open + (open < 1 ? 0.5 : 0);
    const ring = (dx * dx) / (rx + C.SOCKET) ** 2 + (dy * dy) / (ry + C.SOCKET) ** 2;
    if (ring > 1) continue;
    if (Math.abs(across) >= 1 || Math.abs(dy) > lid) {
      lum[o] = 0;
      glow[o] = 0;
      continue;
    }
    const ix = dx - irisX;
    const iy = dy - irisY;
    const d = Math.sqrt(ix * ix + iy * iy);
    const gx = ix + 0.8;
    const gy = iy + 0.8;
    if (open < 1) {
      lum[o] = 0.9;
      mark[o] = MARK_EYE;
    } else if (gx * gx + gy * gy < 0.36) {
      lum[o] = 1;
      mark[o] = MARK_EYE;
    } else if (d < pupil) {
      lum[o] = 0.06;
      mark[o] = MARK_PUPIL;
    } else if (d < iris) {
      lum[o] = 0.55 + (0.4 * (d - pupil)) / (iris - pupil + 1e-9);
      mark[o] = MARK_IRIS;
    } else {
      lum[o] = 1;
      mark[o] = MARK_EYE;
    }
  }
}

export function drawSpider(s: SpiderState, t: SpiderTables): void {
  t.lum.fill(0);
  t.mark.fill(0);
  t.glow.fill(0);
  const p = t.prim;
  p[PRIM_SLIP] = 0;
  p[PRIM_HALO] = C.HALO_WIDTH + C.HALO_AUDIO * s.audio.bass;
  p[PRIM_GLOW] = C.GLOW_RADIUS + C.GLOW_AUDIO * s.audio.bass + 1.2 * s.mood.load;
  drawGhost(s, t);
  drawJunction(s, t);
  for (let k = 0; k < C.LEGS; k++) drawLimb(s, t, C.DRAW_ORDER[k] as number);
  drawReach(s, t);
  drawEye(s, t);
}
