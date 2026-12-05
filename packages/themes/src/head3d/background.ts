import { clamp01, rand4, smoothstep as smooth01, TAU } from '../math';
import { nightOf } from '../common/mood';
import { CELL_ASPECT } from '../eye/constants';
import type { HeadCache } from './render';
import type { HeadState } from './state';

/**
 * The quiet background behind the two heads, drawn into the cells the head does not cover.
 *
 * Skull: a low warm haze bank with body, a faint glow around the cranium and slow rising embers
 * with short fading trails. Statue: a soft halo (and a thin ring) of light behind the head and very
 * slow dust motes drifting in a light shaft; calmer and paler.
 *
 * The body is a static field (built once per grid, `buildField`) modulated by a drifting noise
 * texture (`fillField`, one pass over the empty cells); the moving points are splatted on top
 * (`drawParticles`). Nothing here allocates per frame, and every value is capped by `BG_CAP`.
 */

/** The background never exceeds this brightness (a quarter of the head's peak). */
export const BG_CAP = 0.24;
/** Design rows: the model (and the background) is drawn at `rows / DESIGN_ROWS` cells per design row. */
const DESIGN_ROWS = 74;
/** Peak of the static field before the slow modulations (the cap clips the rest). */
const FIELD_SKULL = 0.34;
const FIELD_STATUE = 0.18;
/** Soft knee of the field: `cap * v / (v + KNEE)` lifts faint values and never reaches the cap. */
const KNEE = 0.09;
/** Particle brightness (added to the field), per theme. */
const EMBER_B = 0.34;
const MOTE_B = 0.2;
/** Mood: load raises the field a little (per kind), night enriches the field and the points. */
const LOAD_FIELD_SKULL = 0.3;
const LOAD_FIELD_STATUE = 0.1;
const NIGHT_FIELD = 0.3;
const NIGHT_POINTS = 0.5;
/** The field and the points fade to nothing at the frame edge between these two distances (cells). */
const EDGE_NEAR = 1.5;
const EDGE_FAR = 9;
/** Palette coordinates of the background: field and points, per theme (0 = white .. 1 = crimson). */
const Q_FIELD_SKULL = 0.84;
const Q_FIELD_STATUE = 0.72;
const Q_EMBER = 0.62;
const Q_MOTE = 0.5;
const Q_EMBER_TRAIL = 0.74;
/** Colour brightness of the field (the head keeps 1) and of the points (ember head, trail, mote). */
const DIM_FIELD_SKULL = 0.82;
const DIM_FIELD_STATUE = 0.72;
const DIM_EMBER = 0.95;
const DIM_TRAIL = 0.7;
const DIM_MOTE = 0.85;

/** Noise texture (tileable, smooth) and the lattice it is interpolated from. */
export const TEX_W = 128;
export const TEX_H = 64;
const LAT_X = 16;
const LAT_Y = 8;

export const BG_PARTICLES = 64;
export const BG_STRIDE = 6;
/** Embers: trail cells behind the head and the brightness kept by each step of the trail. */
const TRAIL = 8;
const TRAIL_STEP = 1.1;
const TRAIL_KEEP = 0.66;
/** Share of the embers alive at rest (the rest join in under load). */
const EMBER_REST = 0.62;

/** Tileable smooth value noise in 0..1. */
function buildTexture(tex: Float32Array, seed: number): void {
  for (let y = 0; y < TEX_H; y++) {
    const gy = (y * LAT_Y) / TEX_H;
    const iy = Math.floor(gy);
    const fy = gy - iy;
    const wy = fy * fy * (3 - 2 * fy);
    for (let x = 0; x < TEX_W; x++) {
      const gx = (x * LAT_X) / TEX_W;
      const ix = Math.floor(gx);
      const fx = gx - ix;
      const wx = fx * fx * (3 - 2 * fx);
      const a = rand4(ix % LAT_X, iy % LAT_Y, seed, 61);
      const b = rand4((ix + 1) % LAT_X, iy % LAT_Y, seed, 61);
      const c = rand4(ix % LAT_X, (iy + 1) % LAT_Y, seed, 61);
      const d = rand4((ix + 1) % LAT_X, (iy + 1) % LAT_Y, seed, 61);
      const top = a + (b - a) * wx;
      const bot = c + (d - c) * wx;
      tex[y * TEX_W + x] = top + (bot - top) * wy;
    }
  }
}

/** Static per-particle constants (`BG_STRIDE` each), the same for the same seed. */
function buildParticles(s: HeadState, bg: Float64Array): void {
  const skull = s.cfg.kind === 'skull';
  for (let k = 0; k < BG_PARTICLES; k++) {
    const o = k * BG_STRIDE;
    const r = (ch: number): number => rand4(k, ch, s.seed, 62);
    if (skull) {
      const side = r(0) < 0.5 ? -1 : 1;
      bg[o] = 0.028 + 0.04 * r(1); // life per second
      bg[o + 1] = r(2); // phase
      bg[o + 2] = side * (12 + 44 * r(3) ** 0.85); // x0 (design rows)
      bg[o + 3] = 0.25 + 0.5 * r(4); // sway frequency (rad/s)
      bg[o + 4] = 1.5 + 3.5 * r(5); // sway amplitude (design rows)
    } else {
      bg[o] = r(1); // position along the shaft 0..1
      bg[o + 1] = (r(2) - 0.5) * 2; // across the shaft -1..1
      bg[o + 2] = 0.006 + 0.012 * r(3); // drift along the shaft per second
      bg[o + 3] = r(4) * TAU; // twinkle phase
      bg[o + 4] = 0.2 + 0.3 * r(5); // twinkle frequency (rad/s)
    }
    bg[o + 5] = 0.55 + 0.45 * r(6); // brightness factor
  }
}

/**
 * The static field (0..1) and the noise texture, once per grid. Design coordinates are in rows of
 * the 74-row reference; `dx` is corrected for the cell aspect.
 */
export function buildField(s: HeadState, c: HeadCache, asp: number): void {
  const { cols, rows } = c;
  const vs = rows / DESIGN_ROWS;
  const statue = s.cfg.kind === 'statue';
  buildTexture(c.tex, s.seed);
  buildParticles(s, c.bg);
  // the light shaft of the statue: from the upper left, widening toward the lower right
  const dvx = 0.5;
  const dvy = 0.866;
  const px = -52;
  const py = -44;
  for (let r = 0; r < rows; r++) {
    for (let col = 0; col < cols; col++) {
      const i = r * cols + col;
      const dx = ((col + 0.5 - cols / 2) * asp) / vs;
      const dy = (r + 0.5 - rows / 2) / vs;
      let h: number;
      if (statue) {
        // halo: full strength behind the head, gone 22 rows beyond its silhouette (compact support)
        const d = Math.hypot(dx / 24, dy / 38);
        const out = d > 0.95 ? 1 - (d - 0.95) / 0.8 : 1;
        const halo = out > 0 ? out * out : 0;
        const along = (dx - px) * dvx + (dy - py) * dvy;
        const across = (dx - px) * dvy - (dy - py) * dvx;
        const width = 7 + 0.13 * Math.max(0, along);
        const shaft =
          0.5 *
          Math.exp(-((across / width) ** 2)) *
          smooth01(8, 28, along) *
          (1 - smooth01(78, 112, along));
        h = Math.min(1, 0.42 * halo + 1.3 * shaft);
      } else {
        // bank: low and wide; glow: a compact bloom around the cranium (no long dim tail)
        const low = smooth01(8, 40, dy);
        const bank = smooth01(60, 20, Math.abs(dx)) * low;
        const ex = dx / 34;
        const ey = (dy + 4) / 40;
        const gd = 1 - (ex * ex + ey * ey);
        const glow = gd > 0 ? 0.55 * gd * gd : 0;
        h = Math.min(1, bank + glow);
      }
      // nothing glows at the frame edge: true black stays dominant there
      const edge = Math.min(col + 0.5, cols - col - 0.5, r + 0.5, rows - r - 0.5);
      const ek = smooth01(EDGE_NEAR, EDGE_FAR, edge);
      c.edge[i] = ek;
      c.haze[i] = h * ek;
    }
  }
}

/** Radius (cells) of the box blur of the head's coverage, and the blurred coverage that clears the field. */
const OCC_R = 6;
const OCC_FROM = 0.05;
const OCC_TO = 0.38;

/**
 * Blurred head coverage (0..1) into `c.occ`: where it is high (inside the sockets and the nose, right
 * against the silhouette) the background stays black, so the head keeps its deliberate darks.
 */
function blurCoverage(c: HeadCache): void {
  const { cols, rows, win, occ, occTmp } = c;
  const norm = 1 / (2 * OCC_R + 1);
  for (let r = 0; r < rows; r++) {
    const o = r * cols;
    let sum = 0;
    for (let x = 0; x < OCC_R && x < cols; x++) if ((win[o + x] as number) !== 0) sum++;
    for (let x = 0; x < cols; x++) {
      const add = x + OCC_R;
      if (add < cols && (win[o + add] as number) !== 0) sum++;
      const del = x - OCC_R - 1;
      if (del >= 0 && (win[o + del] as number) !== 0) sum--;
      occTmp[o + x] = sum * norm;
    }
  }
  for (let x = 0; x < cols; x++) {
    let sum = 0;
    for (let y = 0; y < OCC_R && y < rows; y++) sum += occTmp[y * cols + x] as number;
    for (let y = 0; y < rows; y++) {
      const add = y + OCC_R;
      if (add < rows) sum += occTmp[add * cols + x] as number;
      const del = y - OCC_R - 1;
      if (del >= 0) sum -= occTmp[del * cols + x] as number;
      occ[y * cols + x] = sum * norm;
    }
  }
}

/** Writes the field into every cell the head does not cover (drifting noise gives it body). */
export function fillField(s: HeadState, c: HeadCache): void {
  const { cols, rows, win, vf, qf, haze, tex, dim } = c;
  dim.fill(1);
  blurCoverage(c);
  const occ = c.occ;
  const skull = s.cfg.kind === 'skull';
  const t = s.bgTime;
  const ld = s.mood.load;
  const night = nightOf(s.mood);
  const breath = 0.5 + 0.5 * Math.sin((t / 8.5) * TAU + rand4(0, 0, s.seed, 70) * TAU);
  const pulse = 1 + 0.4 * s.env + 0.4 * s.flash;
  const hg =
    (skull ? FIELD_SKULL : FIELD_STATUE) *
    (0.76 + 0.24 * breath) *
    pulse *
    (1 + (skull ? LOAD_FIELD_SKULL : LOAD_FIELD_STATUE) * ld + NIGHT_FIELD * night);
  const q = skull ? Q_FIELD_SKULL : Q_FIELD_STATUE;
  const dm = skull ? DIM_FIELD_SKULL : DIM_FIELD_STATUE;
  // two octaves: scale (texels per cell), and the scroll (texels per second) of each
  const sx1 = skull ? 0.5 : 0.36;
  const sy1 = skull ? 0.8 : 0.6;
  const sx2 = skull ? 0.31 : 0.22;
  const sy2 = skull ? 0.5 : 0.4;
  const ox1 = skull ? t * 0.55 : t * 0.12 + 7;
  const oy1 = skull ? t * 1.0 : t * 0.1 + 3;
  const ox2 = skull ? 17 - t * 0.3 : 17 - t * 0.07;
  const oy2 = skull ? 9 + t * 0.55 : 9 + t * 0.06;
  for (let r = 0; r < rows; r++) {
    const fy1 = r * sy1 + oy1;
    const fl1 = Math.floor(fy1);
    const wy1 = fy1 - fl1;
    const ra1 = (fl1 & (TEX_H - 1)) * TEX_W;
    const rb1 = ((fl1 + 1) & (TEX_H - 1)) * TEX_W;
    const fy2 = r * sy2 + oy2;
    const fl2 = Math.floor(fy2);
    const wy2 = fy2 - fl2;
    const ra2 = (fl2 & (TEX_H - 1)) * TEX_W;
    const rb2 = ((fl2 + 1) & (TEX_H - 1)) * TEX_W;
    for (let col = 0; col < cols; col++) {
      const cell = r * cols + col;
      if ((win[cell] as number) !== 0) continue;
      const base = haze[cell] as number;
      if (base < 0.004) {
        vf[cell] = 0;
        continue;
      }
      const fx1 = col * sx1 + ox1;
      const fi1 = Math.floor(fx1);
      const wx1 = fx1 - fi1;
      const xa1 = fi1 & (TEX_W - 1);
      const xb1 = (fi1 + 1) & (TEX_W - 1);
      const top1 =
        (tex[ra1 + xa1] as number) +
        ((tex[ra1 + xb1] as number) - (tex[ra1 + xa1] as number)) * wx1;
      const bot1 =
        (tex[rb1 + xa1] as number) +
        ((tex[rb1 + xb1] as number) - (tex[rb1 + xa1] as number)) * wx1;
      const n1 = top1 + (bot1 - top1) * wy1;
      const fx2 = col * sx2 + ox2;
      const fi2 = Math.floor(fx2);
      const wx2 = fx2 - fi2;
      const xa2 = fi2 & (TEX_W - 1);
      const xb2 = (fi2 + 1) & (TEX_W - 1);
      const top2 =
        (tex[ra2 + xa2] as number) +
        ((tex[ra2 + xb2] as number) - (tex[ra2 + xa2] as number)) * wx2;
      const bot2 =
        (tex[rb2 + xa2] as number) +
        ((tex[rb2 + xb2] as number) - (tex[rb2 + xa2] as number)) * wx2;
      const n2 = top2 + (bot2 - top2) * wy2;
      const n = 0.6 * n1 + 0.4 * n2;
      let clear = ((occ[cell] as number) - OCC_FROM) * (1 / (OCC_TO - OCC_FROM));
      clear = clear <= 0 ? 1 : clear >= 1 ? 0 : 1 - clear * clear * (3 - 2 * clear);
      const v = base * hg * (0.7 + 0.6 * n) * clear;
      vf[cell] = (BG_CAP * v) / (v + KNEE);
      qf[cell] = q;
      dim[cell] = dm;
    }
  }
}

/**
 * Soft 2 x 2 splats along a vertical streak starting at the continuous cell position (fx, fy):
 * `count` steps of `step` rows, the brightness `b` falling by `keep` at each step. The head of the
 * streak has palette coordinate `q0` and colour `d0`, the rest `q1` / `d1`. The ten values come in
 * through `c.sp` (fx, fy, step, count, b, keep, q0, d0, q1, d1): scalar arguments would be boxed. Added to empty cells only,
 * never above the cap, faded by the static edge table. (One function, no per-cell calls: no boxing.)
 */
function streak(c: HeadCache): void {
  const { cols, rows, win, vf, qf, dim, edge } = c;
  const p = c.sp;
  const fx = p[0] as number;
  const fy = p[1] as number;
  const step = p[2] as number;
  const count = p[3] as number;
  const b = p[4] as number;
  const keep = p[5] as number;
  const q0 = p[6] as number;
  const d0 = p[7] as number;
  const q1 = p[8] as number;
  const d1 = p[9] as number;
  const gx = fx - 0.5;
  const x0 = Math.floor(gx);
  const wx = gx - x0;
  let tb = b;
  for (let j = 0; j < count; j++) {
    const gy = fy + j * step - 0.5;
    const y0 = Math.floor(gy);
    const wy = gy - y0;
    for (let k = 0; k < 4; k++) {
      const col = x0 + (k & 1);
      const row = y0 + (k >> 1);
      if (col < 0 || row < 0 || col >= cols || row >= rows) continue;
      const i = row * cols + col;
      if ((win[i] as number) !== 0) continue;
      const cur = vf[i] as number;
      if (cur >= BG_CAP) continue;
      const w = (k & 1 ? wx : 1 - wx) * (k & 2 ? wy : 1 - wy);
      const add = tb * w * (edge[i] as number);
      if (add <= 0) continue;
      const nv = cur + add;
      vf[i] = nv < BG_CAP ? nv : BG_CAP;
      if (add > 0.5 * cur) {
        qf[i] = j === 0 ? q0 : q1;
        const d = j === 0 ? d0 : d1;
        if (d > (dim[i] as number)) dim[i] = d;
      }
    }
    tb *= keep;
    if (tb < 0.006) break;
  }
}

/** Rising embers with trails (skull) or slow motes in the light shaft (statue), added over the field. */
export function drawParticles(s: HeadState, c: HeadCache): void {
  const asp = Number.isFinite(c.cellAspect) && c.cellAspect > 0 ? c.cellAspect : CELL_ASPECT;
  const sp = c.sp;
  const t = s.bgTime;
  const vs = c.rows / DESIGN_ROWS;
  const hs = vs / asp;
  const cx = c.cols / 2;
  const cy = c.rows / 2;
  const night = nightOf(s.mood);
  const pulse = 1 + 0.4 * s.env + 0.4 * s.flash;
  const boost = pulse * (1 + NIGHT_POINTS * night);
  const ld = s.mood.load;
  if (s.cfg.kind === 'skull') {
    // load: more embers join (continuously: the last one fades in) and they climb faster (bgTime)
    sp[2] = TRAIL_STEP * vs;
    sp[3] = TRAIL;
    sp[5] = TRAIL_KEEP;
    sp[6] = Q_EMBER;
    sp[7] = DIM_EMBER;
    sp[8] = Q_EMBER_TRAIL;
    sp[9] = DIM_TRAIL;
    const alive = BG_PARTICLES * (EMBER_REST + (1 - EMBER_REST) * ld);
    for (let k = 0; k < BG_PARTICLES; k++) {
      const share = clamp01(alive - k);
      if (share <= 0) break;
      const o = k * 6;
      const life = (t * (c.bg[o] as number) + (c.bg[o + 1] as number)) % 1;
      const sway = (c.bg[o + 4] as number) * Math.sin(t * (c.bg[o + 3] as number) + k * 1.7);
      const yy = -42 + life * 86;
      const fade = Math.sin(life * Math.PI) ** 1.3 * (1 - 0.5 * life);
      const b = EMBER_B * (c.bg[o + 5] as number) * fade * share * boost;
      if (b < 0.004) continue;
      const fx = cx + ((c.bg[o + 2] as number) + sway * (1 + life)) * hs;
      const fy = cy - yy * vs;
      sp[0] = fx;
      sp[1] = fy;
      sp[4] = b;
      streak(c);
    }
  } else {
    // the shaft's frame (see `buildField`): origin, direction, width law
    const dvx = 0.5;
    const dvy = 0.866;
    const px = -52;
    const py = -44;
    sp[2] = 0;
    sp[3] = 1;
    sp[5] = 1;
    sp[6] = Q_MOTE;
    sp[7] = DIM_MOTE;
    sp[8] = Q_MOTE;
    sp[9] = DIM_MOTE;
    const live = BG_PARTICLES * 0.7;
    for (let k = 0; k < BG_PARTICLES; k++) {
      const share = clamp01(live - k);
      if (share <= 0) break;
      const o = k * 6;
      const along = 14 + (((c.bg[o] as number) + t * (c.bg[o + 2] as number)) % 1) * 90;
      const width = 9 + 0.16 * along;
      const across = (c.bg[o + 1] as number) * width * 0.9 + 2.2 * Math.sin(t * 0.3 + k);
      // back to design coordinates
      const dx = px + along * dvx + across * dvy;
      const dy = py + along * dvy - across * dvx;
      const tw = 0.55 + 0.45 * Math.sin(t * (c.bg[o + 4] as number) + (c.bg[o + 3] as number));
      const ends = smooth01(14, 26, along) * (1 - smooth01(80, 104, along));
      const b = MOTE_B * (c.bg[o + 5] as number) * tw * ends * share * boost;
      if (b < 0.004) continue;
      const fx = cx + dx * hs;
      const fy = cy + dy * vs;
      // a mote is a short soft dash: cells are narrow, so it spans two columns
      sp[1] = fy;
      sp[4] = 0.55 * b;
      sp[0] = fx - 0.6;
      streak(c);
      sp[0] = fx + 0.6;
      streak(c);
    }
  }
}
