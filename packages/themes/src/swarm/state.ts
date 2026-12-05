import { TAU, clamp, clamp01, finiteOr, rand4, smoothstep } from '../math';
import type { ThemeInput } from '../types';
import { createAudio, stepAudio, type AudioState } from './audio';
import * as C from './constants';
import { buildLattice, lattice } from '../common/noise';
import { createMood, stepMood, type Mood } from '../common/mood';
import type { SwarmTables } from './tables';

/** Hash channels (the fourth argument of `rand4`): every use has its own stream. */
export const CH = {
  LATTICE: 11,
  RI: 21,
  KAPPA: 22,
  LOBE: 23,
  ANGLE: 24,
  RING: 25,
  WOBBLE_PHASE: 27,
  WOBBLE_FREQ: 28,
  GROUP: 29,
  SCOUT: 30,
  ARM: 36,
  ARM_OFF: 37,
  ZH: 38,
  RATE: 39,
  TILT: 43,
  SAT: 44,
  SCOUT_R: 45,
  KICK: 26,
  WANDER: 31,
  SPLIT_GAP: 32,
  SPLIT_LEN: 33,
  SPLIT_ANGLE: 34,
  DIR: 35,
  NOISE: 41,
  SPARKLE: 42,
} as const;

/** Design field resolution: the reference grid (the surface samples it by nearest cell). */
export const FIELD_COLS = C.GRID.cols;
export const FIELD_ROWS = C.GRID.rows;
const COARSE_N = C.GX * C.GY;
const FIELD_N = FIELD_COLS * FIELD_ROWS;
const INV_COARSE = 1 / C.COARSE;

/** Shock kinds. */
export const SHOCK_NONE = 0;
export const SHOCK_CLICK = 1;
export const SHOCK_RIPPLE = 2;

export interface SwarmState {
  readonly seed: number;
  time: number;
  stepNo: number;
  readonly audio: AudioState;
  /** Eased time of day and PC load (neutral when the host gives neither). */
  readonly mood: Mood;
  readonly lat: Float32Array;
  /** +1 / -1: which way the vortex turns (seeded). */
  readonly dir: number;

  // particles (world units)
  readonly px: Float32Array;
  readonly py: Float32Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  /** Orbit radius share, ring radius share, lag factor, lobe (0 / 1). */
  readonly ri: Float32Array;
  readonly rr: Float32Array;
  readonly kap: Float32Array;
  /** Phase and angular speed of the orbit wobble. */
  readonly wph: Float32Array;
  /** Orbit phasor (cos, sin of the angle on the pattern), its per-step rotation and rate (rad/s). */
  readonly pcx: Float32Array;
  readonly psx: Float32Array;
  readonly pcd: Float32Array;
  readonly psd: Float32Array;
  readonly prate: Float32Array;
  /** Height above the orbit plane (share of the radius), spring factor, group (0 main, 1.. satellites). */
  readonly zh: Float32Array;
  readonly spk: Float32Array;
  readonly grp: Uint8Array;
  readonly wfr: Float32Array;
  readonly lobe: Uint8Array;

  // eased pointer target
  tx: number;
  ty: number;
  tvx: number;
  tvy: number;
  /** 0..1: how much the pointer (not the wander path) drives the target. */
  act: number;
  primed: boolean;
  /** Smoothed target speed (units/s) and its 0..1 `fast` share. */
  speed: number;
  fast: number;

  // envelopes
  down: number;
  typing: number;
  scatter: number;
  clicksSeen: number;

  // idle split into two lobes
  split: number;
  splitGoal: number;
  splitTimer: number;
  splitNo: number;
  splitAngle: number;

  // click shocks and audio ripples
  readonly shKind: Uint8Array;
  readonly shX: Float32Array;
  readonly shY: Float32Array;
  readonly shAge: Float32Array;
  readonly shAmp: Float32Array;

  // click glitch (engine effects): seconds since the click (-1 = none) and a serial for the pattern
  gAge: number;
  gSerial: number;

  // per-step scalars shared with the particle loop
  rScale: number;

  // coarse flow field: interleaved [vx, vy, ax, ay] per cell, and its work arrays
  readonly flow: Float32Array;
  readonly cCnt: Float32Array;
  readonly cVx: Float32Array;
  readonly cVy: Float32Array;
  readonly cSm: Float32Array;
  readonly cSx: Float32Array;
  readonly cSy: Float32Array;
  readonly cTmp: Float32Array;

  // fine fields at the design grid, splatted bilinearly (no blur): depth-weighted density, the
  // weighted sums of velocity and depth, and the trail (decaying memory of the density)
  readonly dens: Float32Array;
  readonly fvx: Float32Array;
  readonly fvy: Float32Array;
  readonly fz: Float32Array;
  readonly trail: Float32Array;

  // pattern: tilt phases and the centres of the satellite groups
  /** Smoothed unit direction of the target's motion (the ribbon axis). */
  mdx: number;
  mdy: number;
  tiltPhase: number;
  tiltPhase2: number;
  readonly satX: Float64Array;
  readonly satY: Float64Array;

  /** Render scratch for the current surface. */
  tables: SwarmTables | null;
}

const between = (r: number, range: readonly [number, number]): number =>
  range[0] + (range[1] - range[0]) * r;

export function createSwarm(seed: number): SwarmState {
  const sd = Math.trunc(finiteOr(seed, 1)) | 0;
  const n = C.PARTICLES;
  const dir = rand4(0, 0, sd, CH.DIR) < 0.5 ? -1 : 1;
  const s: SwarmState = {
    seed: sd,
    time: 0,
    stepNo: 0,
    audio: createAudio(),
    mood: createMood(),
    lat: buildLattice(sd, CH.LATTICE, C.LAT),
    dir,
    px: new Float32Array(n),
    py: new Float32Array(n),
    vx: new Float32Array(n),
    vy: new Float32Array(n),
    ri: new Float32Array(n),
    rr: new Float32Array(n),
    kap: new Float32Array(n),
    wph: new Float32Array(n),
    pcx: new Float32Array(n),
    psx: new Float32Array(n),
    pcd: new Float32Array(n),
    psd: new Float32Array(n),
    prate: new Float32Array(n),
    zh: new Float32Array(n),
    spk: new Float32Array(n),
    grp: new Uint8Array(n),
    wfr: new Float32Array(n),
    lobe: new Uint8Array(n),
    tx: C.WORLD_W / 2,
    ty: C.WORLD_H / 2,
    tvx: 0,
    tvy: 0,
    act: 0,
    primed: false,
    speed: 0,
    fast: 0,
    down: 0,
    typing: 0,
    scatter: 0,
    clicksSeen: 0,
    split: 0,
    splitGoal: 0,
    splitTimer: 0,
    splitNo: 0,
    splitAngle: 0,
    shKind: new Uint8Array(C.MAX_SHOCKS),
    shX: new Float32Array(C.MAX_SHOCKS),
    shY: new Float32Array(C.MAX_SHOCKS),
    shAge: new Float32Array(C.MAX_SHOCKS),
    shAmp: new Float32Array(C.MAX_SHOCKS),
    gAge: -1,
    gSerial: 0,
    rScale: C.R_REST,
    flow: new Float32Array(COARSE_N * 4),
    cCnt: new Float32Array(COARSE_N),
    cVx: new Float32Array(COARSE_N),
    cVy: new Float32Array(COARSE_N),
    cSm: new Float32Array(COARSE_N),
    cSx: new Float32Array(COARSE_N),
    cSy: new Float32Array(COARSE_N),
    cTmp: new Float32Array(COARSE_N),
    dens: new Float32Array(FIELD_N),
    fvx: new Float32Array(FIELD_N),
    fvy: new Float32Array(FIELD_N),
    fz: new Float32Array(FIELD_N),
    trail: new Float32Array(FIELD_N),
    mdx: 1,
    mdy: 0,
    tiltPhase: TAU * rand4(0, 0, sd, CH.TILT),
    tiltPhase2: TAU * rand4(1, 0, sd, CH.TILT),
    satX: new Float64Array(C.SAT_N + 1),
    satY: new Float64Array(C.SAT_N + 1),
    tables: null,
  };
  s.splitTimer = between(rand4(0, 0, sd, CH.SPLIT_GAP), C.SPLIT_GAP);
  const cx = C.WORLD_W / 2;
  const cy = C.WORLD_H / 2;
  for (let i = 0; i < n; i++) {
    const h = rand4(i, 0, sd, CH.RI);
    let ri = C.RI_MIN + (1 - C.RI_MIN) * Math.pow(h, C.RI_POW);
    s.rr[i] = rand4(i, 0, sd, CH.RING);
    s.kap[i] = C.KAPPA_MIN + (1 - C.KAPPA_MIN) * rand4(i, 0, sd, CH.KAPPA);
    s.lobe[i] = rand4(i, 0, sd, CH.LOBE) < 0.5 ? 0 : 1;
    s.wph[i] = TAU * rand4(i, 0, sd, CH.WOBBLE_PHASE);
    s.wfr[i] = between(rand4(i, 0, sd, CH.WOBBLE_FREQ), C.WOBBLE_OMEGA);
    s.zh[i] = (rand4(i, 0, sd, CH.ZH) + rand4(i, 1, sd, CH.ZH) - 1) * C.ZH;
    // group: satellites first, then scouts (loose particles far out), the rest is the main body
    const hg = rand4(i, 0, sd, CH.GROUP);
    s.grp[i] = hg < C.SAT_N * C.SAT_SHARE ? 1 + Math.floor(hg / C.SAT_SHARE) : 0;
    s.spk[i] = 1;
    if (s.grp[i] === 0 && rand4(i, 0, sd, CH.SCOUT) < C.SCOUT_SHARE) {
      ri *= between(rand4(i, 0, sd, CH.SCOUT_R), C.SCOUT_R);
      s.spk[i] = C.SCOUT_SPRING;
      s.kap[i] = C.KAPPA_MIN * 0.6;
    }
    s.ri[i] = ri;
    // the angle on the orbit: most particles sit on one of the unequal spiral arms
    let theta = TAU * rand4(i, 0, sd, CH.ANGLE);
    const ha = rand4(i, 0, sd, CH.ARM);
    if (ha >= C.ARM_VEIL) {
      const u = (ha - C.ARM_VEIL) / (1 - C.ARM_VEIL);
      let arm = 0;
      let acc = C.ARM_SHARES[0] as number;
      while (u > acc && arm < C.ARM_SHARES.length - 1) acc += C.ARM_SHARES[++arm] as number;
      const off = rand4(i, 0, sd, CH.ARM_OFF) + rand4(i, 1, sd, CH.ARM_OFF) - 1;
      theta = (TAU * arm) / C.ARM_SHARES.length + C.ARM_TWIST * Math.min(ri, 1) + off * C.ARM_WIDTH;
    }
    s.pcx[i] = Math.cos(theta);
    s.psx[i] = Math.sin(theta);
    const rate = dir * C.PAT_OMEGA * (1 + C.PAT_SPREAD * (2 * rand4(i, 0, sd, CH.RATE) - 1));
    s.prate[i] = rate;
    s.pcd[i] = Math.cos(rate * C.STEP);
    s.psd[i] = Math.sin(rate * C.STEP);
    const r = ri * C.R_REST * (s.grp[i] === 0 ? 1 : C.SAT_SCALE);
    s.px[i] = cx + s.pcx[i]! * r;
    s.py[i] = cy + s.psx[i]! * r;
  }
  return s;
}

// --- helpers ----------------------------------------------------------------------------------------
/** Separable [1 2 1] / 4 blur with clamped edges: `src` -> `dst` through `tmp`. */
function blur121(
  src: Float32Array,
  dst: Float32Array,
  tmp: Float32Array,
  w: number,
  h: number,
): void {
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let prev = src[row] as number;
    for (let x = 0; x < w; x++) {
      const cur = src[row + x] as number;
      const next = x + 1 < w ? (src[row + x + 1] as number) : cur;
      tmp[row + x] = 0.25 * prev + 0.5 * cur + 0.25 * next;
      prev = cur;
    }
  }
  for (let y = 0; y < h; y++) {
    const up = (y > 0 ? y - 1 : 0) * w;
    const mid = y * w;
    const dn = (y + 1 < h ? y + 1 : y) * w;
    for (let x = 0; x < w; x++) {
      dst[mid + x] =
        0.25 * (tmp[up + x] as number) +
        0.5 * (tmp[mid + x] as number) +
        0.25 * (tmp[dn + x] as number);
    }
  }
}

function addShock(s: SwarmState, kind: number, x: number, y: number, amp: number): void {
  // a free slot, else the oldest one
  let slot = 0;
  let oldest = -1;
  for (let k = 0; k < C.MAX_SHOCKS; k++) {
    const age = s.shKind[k] === SHOCK_NONE ? Infinity : (s.shAge[k] as number);
    if (age > oldest) {
      oldest = age;
      slot = k;
    }
  }
  s.shKind[slot] = kind;
  s.shX[slot] = x;
  s.shY[slot] = y;
  s.shAge[slot] = 0;
  s.shAmp[slot] = amp;
}

/** Wander path of the idle flock: a slow seeded sum of two sines per axis. */
function wanderAt(s: SwarmState, axis: 0 | 1, t: number): number {
  const sd = s.seed;
  const k = axis * 2;
  const w1 =
    (axis === 0 ? C.WANDER_W1[0] : C.WANDER_W1[1]) * (0.9 + 0.2 * rand4(k, 0, sd, CH.WANDER));
  const w2 =
    (axis === 0 ? C.WANDER_W2[0] : C.WANDER_W2[1]) * (0.9 + 0.2 * rand4(k + 1, 0, sd, CH.WANDER));
  const p1 = TAU * rand4(k, 1, sd, CH.WANDER);
  const p2 = TAU * rand4(k + 1, 1, sd, CH.WANDER);
  const v = (Math.sin(w1 * t + p1) + C.WANDER_MIX * Math.sin(w2 * t + p2)) / (1 + C.WANDER_MIX);
  return axis === 0
    ? C.WORLD_W / 2 + v * C.WANDER_AX * (C.WORLD_W / 2)
    : C.WORLD_H / 2 + v * C.WANDER_AY * (C.WORLD_H / 2);
}

// --- coarse flow field ---------------------------------------------------------------------------------
function buildCoarse(s: SwarmState): void {
  const { GX, GY } = C;
  blur121(s.cCnt, s.cSm, s.cTmp, GX, GY);
  blur121(s.cVx, s.cSx, s.cTmp, GX, GY);
  blur121(s.cVy, s.cSy, s.cTmp, GX, GY);
  const flow = s.flow;
  const sm = s.cSm;
  const t = s.time;
  const turb = C.TURB * (1 + C.TYPING_TURB * s.typing + C.LOAD_TURB * s.mood.load);
  const u0 = t * C.TURB_DRIFT[0];
  const v0 = t * C.TURB_DRIFT[1];
  const e = 0.3;
  const inv = 1 / (2 * e);
  const lat = s.lat;
  for (let y = 0; y < GY; y++) {
    for (let x = 0; x < GX; x++) {
      const o = y * GX + x;
      const u = x / C.TURB_CELLS + u0;
      const v = y / C.TURB_CELLS + v0;
      const dpdv = (lattice(lat, C.LAT, u, v + e) - lattice(lat, C.LAT, u, v - e)) * inv;
      const dpdu = (lattice(lat, C.LAT, u + e, v) - lattice(lat, C.LAT, u - e, v)) * inv;
      const xl = x > 0 ? o - 1 : o;
      const xr = x + 1 < GX ? o + 1 : o;
      const yu = y > 0 ? o - GX : o;
      const yd = y + 1 < GY ? o + GX : o;
      const gx = ((sm[xr] as number) - (sm[xl] as number)) * 0.5;
      const gy = ((sm[yd] as number) - (sm[yu] as number)) * 0.5;
      const k = 1 / ((sm[o] as number) + C.ALIGN_EPS);
      const q = o * 4;
      flow[q] = (s.cSx[o] as number) * k;
      flow[q + 1] = (s.cSy[o] as number) * k;
      flow[q + 2] = C.COHESION * gx + turb * dpdv;
      flow[q + 3] = C.COHESION * gy - turb * dpdu;
    }
  }
}

// --- fine fields --------------------------------------------------------------------------------------
/** The trail remembers the density and fades; nothing is blurred (the grain is the particles). */
function buildFine(s: SwarmState): void {
  const decay = Math.exp((-C.FIELD_EVERY * C.STEP) / C.TRAIL_TC);
  const { trail, dens } = s;
  for (let o = 0; o < FIELD_N; o++) {
    const tr = (trail[o] as number) * decay;
    const d = dens[o] as number;
    trail[o] = tr > d ? tr : d;
  }
}

// --- the particle loop ------------------------------------------------------------------------------
/**
 * Every particle is a damped spring towards a moving point of the flock pattern: an orbit in a disc
 * (spiral arms, a dark eye) that is tilted in 3D, so it shows broad or edge-on; the nearer half is
 * brighter. The coarse field adds cohesion (knots), alignment and curl-noise shear (folds).
 */
function stepParticles(s: SwarmState, dt: number, bin: boolean, splat: boolean): void {
  const {
    px,
    py,
    vx,
    vy,
    ri,
    rr,
    kap,
    wph,
    wfr,
    lobe,
    grp,
    spk,
    zh,
    pcx,
    psx,
    pcd,
    psd,
    prate,
    flow,
  } = s;
  const n = C.PARTICLES;
  const down = s.down;
  const scatter = s.scatter;
  const bass = s.audio.bass;
  const R = s.rScale;
  const m = 1 - (1 - C.SCATTER_FLOOR) * scatter;
  const ld = s.mood.load;
  const omega = C.OMEGA * (1 + C.TYPING_OMEGA * s.typing);
  const omega2m = omega * omega * m;
  const cdamp = 2 * C.ZETA * omega * (0.3 + 0.7 * (1 - scatter));
  const time = s.time;
  // typing makes the whole pattern spin faster
  const spin = (1 + C.TYPING_SPIN * s.typing + C.LOAD_SPIN * ld) * (dt / C.STEP);
  const wobble = C.WOBBLE * (1 + 0.8 * s.typing + C.LOAD_WOBBLE * ld);
  // load: loose scouts hold on to the flock less (zero load leaves the spring untouched)
  const scoutHold = 1 - C.LOAD_SCOUT * ld;
  // tilt of the pattern plane: axis angle and slope, flat while the button holds the ring
  const phi = C.TILT_AXIS_RATE * time + s.tiltPhase;
  const beta =
    (C.TILT_MID + C.TILT_SWING * Math.sin(C.TILT_RATE * time + s.tiltPhase2)) * (1 - down);
  const cu = Math.cos(phi);
  const su = Math.sin(phi);
  const cb = Math.cos(beta);
  const sb = Math.sin(beta);
  const depthScale = 1 / (R * 0.9 + 1);
  const ringBase = C.RING_R * (1 + 0.5 * C.BREATH_R * bass) * (1 - 0.5 * C.RING_THICK);
  const ringSpan = C.RING_R * C.RING_THICK;
  const tvx = s.tvx;
  const tvy = s.tvy;
  const lx = Math.cos(s.splitAngle) * s.split * C.SPLIT_DIST;
  const ly = Math.sin(s.splitAngle) * s.split * C.SPLIT_DIST;
  const tx = s.tx;
  const ty = s.ty;
  const speedMax2 = C.SPEED_MAX * C.SPEED_MAX;
  const lo = -C.WORLD_MARGIN;
  const hiX = C.WORLD_W + C.WORLD_MARGIN;
  const hiY = C.WORLD_H + C.WORLD_MARGIN;
  const align = C.ALIGN * (1 - 0.85 * scatter);
  const ribbon = s.fast;
  const mdx = s.mdx;
  const mdy = s.mdy;
  const stretch = 1 + C.FAST_STRETCH * ribbon;
  const pinch = 1 - C.FAST_PINCH * ribbon;
  const eyeR = C.EYE_R * R * (1 - down);
  const eyeR2 = eyeR * eyeR;
  const GX = C.GX;
  const GY = C.GY;
  if (bin) {
    s.cCnt.fill(0);
    s.cVx.fill(0);
    s.cVy.fill(0);
  }
  if (splat) {
    s.dens.fill(0);
    s.fvx.fill(0);
    s.fvy.fill(0);
    s.fz.fill(0);
  }
  const { cVx, cVy, cCnt, dens, fvx, fvy, fz, satX, satY } = s;
  const invCw = 1 / C.CELL_ASPECT;
  const maxFx = GX - 1.001;
  const maxFy = GY - 1.001;
  for (let i = 0; i < n; i++) {
    let x = px[i] as number;
    let y = py[i] as number;
    let vxi = vx[i] as number;
    let vyi = vy[i] as number;
    // the orbit phasor turns by its own rate; one Newton step keeps it unit length
    const cd = pcd[i] as number;
    const sd = (psd[i] as number) * spin;
    const c0 = pcx[i] as number;
    const s0 = psx[i] as number;
    const nc0 = c0 * cd - s0 * sd;
    const ns0 = s0 * cd + c0 * sd;
    const nn = 1.5 - 0.5 * (nc0 * nc0 + ns0 * ns0);
    const pc = nc0 * nn;
    const ps = ns0 * nn;
    pcx[i] = pc;
    psx[i] = ps;
    // the centre of the pattern: the target (+/- the idle split) or a satellite's
    const g = grp[i] as number;
    let cxC: number;
    let cyC: number;
    let rs: number;
    let dn = down;
    if (g === 0) {
      const sign = (lobe[i] as number) === 0 ? -1 : 1;
      cxC = tx + sign * lx;
      cyC = ty + sign * ly;
      rs = 1;
    } else {
      cxC = satX[g] as number;
      cyC = satY[g] as number;
      rs = C.SAT_SCALE;
      dn = 0;
    }
    const wob = 1 + wobble * Math.sin(time * (wfr[i] as number) + (wph[i] as number));
    const rOrbit = (ri[i] as number) * R * rs * wob;
    const r = rOrbit + (ringBase + ringSpan * (rr[i] as number) - rOrbit) * dn;
    const X = r * pc;
    const Y = r * ps;
    const hz = (zh[i] as number) * r * (1 - dn);
    const yt = Y * cb - hz * sb;
    const depth = Y * sb + hz * cb;
    let offx = X * cu - yt * su;
    let offy = X * su + yt * cu;
    if (ribbon > 0) {
      // fast: stretch along the motion axis, pinch across it
      const al = offx * mdx + offy * mdy;
      const cr = -offx * mdy + offy * mdx;
      const a2 = al * stretch;
      const c2 = cr * pinch;
      offx = a2 * mdx - c2 * mdy;
      offy = a2 * mdy + c2 * mdx;
    }
    const px0 = cxC + offx;
    const py0 = cyC + offy;
    // velocity of that point (the pattern turns)
    const om = (prate[i] as number) * spin;
    const xd = -Y * om;
    const ytd = X * om * cb;
    const vpx = xd * cu - ytd * su;
    const vpy = xd * su + ytd * cu;
    const kp = kap[i] as number;
    const wx = vxi - kp * tvx - vpx;
    const wy = vyi - kp * tvy - vpy;
    const spki = spk[i] as number;
    const k2 = omega2m * (spki < 1 ? spki * scoutHold : spki);
    const cc = cdamp * (0.4 + 0.6 * (spk[i] as number));
    let ax = k2 * (px0 - x) - cc * wx;
    let ay = k2 * (py0 - y) - cc * wy;
    if (g === 0 && eyeR2 > 0) {
      // keep the dark eye open at the centre of the pattern
      const ex = x - tx;
      const ey = y - ty;
      const e2 = ex * ex + ey * ey;
      if (e2 < eyeR2) {
        const e = Math.sqrt(e2) + 0.05;
        const push = (C.EYE_PUSH * (1 - e / eyeR)) / e;
        ax += ex * push;
        ay += ey * push;
      }
    }
    // coarse flow field: neighbours' mean velocity, cohesion and turbulence (bilinear)
    let gx = x * INV_COARSE - 0.5;
    let gy = y * INV_COARSE - 0.5;
    gx = gx < 0 ? 0 : gx > maxFx ? maxFx : gx;
    gy = gy < 0 ? 0 : gy > maxFy ? maxFy : gy;
    const ix = gx | 0;
    const iy = gy | 0;
    const fx = gx - ix;
    const fy = gy - iy;
    const q00 = (iy * GX + ix) * 4;
    const q10 = q00 + 4;
    const q01 = q00 + GX * 4;
    const q11 = q01 + 4;
    const w00 = (1 - fx) * (1 - fy);
    const w10 = fx * (1 - fy);
    const w01 = (1 - fx) * fy;
    const w11 = fx * fy;
    const fvxs =
      (flow[q00] as number) * w00 +
      (flow[q10] as number) * w10 +
      (flow[q01] as number) * w01 +
      (flow[q11] as number) * w11;
    const fvys =
      (flow[q00 + 1] as number) * w00 +
      (flow[q10 + 1] as number) * w10 +
      (flow[q01 + 1] as number) * w01 +
      (flow[q11 + 1] as number) * w11;
    ax +=
      align * (fvxs - vxi) +
      (flow[q00 + 2] as number) * w00 +
      (flow[q10 + 2] as number) * w10 +
      (flow[q01 + 2] as number) * w01 +
      (flow[q11 + 2] as number) * w11;
    ay +=
      align * (fvys - vyi) +
      (flow[q00 + 3] as number) * w00 +
      (flow[q10 + 3] as number) * w10 +
      (flow[q01 + 3] as number) * w01 +
      (flow[q11 + 3] as number) * w11;
    vxi += ax * dt;
    vyi += ay * dt;
    const sp2 = vxi * vxi + vyi * vyi;
    if (sp2 > speedMax2) {
      const k = C.SPEED_MAX / Math.sqrt(sp2);
      vxi *= k;
      vyi *= k;
    }
    x += vxi * dt;
    y += vyi * dt;
    if (x < lo) {
      x = lo;
      vxi = Math.abs(vxi) * 0.5;
    } else if (x > hiX) {
      x = hiX;
      vxi = -Math.abs(vxi) * 0.5;
    }
    if (y < lo) {
      y = lo;
      vyi = Math.abs(vyi) * 0.5;
    } else if (y > hiY) {
      y = hiY;
      vyi = -Math.abs(vyi) * 0.5;
    }
    px[i] = x;
    py[i] = y;
    vx[i] = vxi;
    vy[i] = vyi;
    if (bin) {
      const bx = (x * INV_COARSE) | 0;
      const by = (y * INV_COARSE) | 0;
      if (x >= 0 && y >= 0 && bx < GX && by < GY) {
        const o = by * GX + bx;
        cCnt[o] = (cCnt[o] as number) + 1;
        cVx[o] = (cVx[o] as number) + vxi;
        cVy[o] = (cVy[o] as number) + vyi;
      }
    }
    if (splat) {
      const sx = x * invCw - 0.5;
      const sy = y - 0.5;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      if (x0 >= -1 && y0 >= -1 && x0 < FIELD_COLS && y0 < FIELD_ROWS) {
        const ux = sx - x0;
        const uy = sy - y0;
        // nearer particles weigh more: a layered, 3D feel
        let dz = 0.5 + 0.5 * depth * depthScale;
        dz = dz < 0 ? 0 : dz > 1 ? 1 : dz;
        const wgt = C.DEPTH_MIN + C.DEPTH_GAIN * dz;
        const a00 = (1 - ux) * (1 - uy) * wgt;
        const a10 = ux * (1 - uy) * wgt;
        const a01 = (1 - ux) * uy * wgt;
        const a11 = ux * uy * wgt;
        const in0x = x0 >= 0;
        const in1x = x0 + 1 < FIELD_COLS;
        const o00 = y0 * FIELD_COLS + x0;
        if (y0 >= 0) {
          if (in0x) {
            dens[o00] = (dens[o00] as number) + a00;
            fvx[o00] = (fvx[o00] as number) + a00 * vxi;
            fvy[o00] = (fvy[o00] as number) + a00 * vyi;
            fz[o00] = (fz[o00] as number) + a00 * dz;
          }
          if (in1x) {
            dens[o00 + 1] = (dens[o00 + 1] as number) + a10;
            fvx[o00 + 1] = (fvx[o00 + 1] as number) + a10 * vxi;
            fvy[o00 + 1] = (fvy[o00 + 1] as number) + a10 * vyi;
            fz[o00 + 1] = (fz[o00 + 1] as number) + a10 * dz;
          }
        }
        if (y0 + 1 < FIELD_ROWS) {
          const o01 = o00 + FIELD_COLS;
          if (in0x) {
            dens[o01] = (dens[o01] as number) + a01;
            fvx[o01] = (fvx[o01] as number) + a01 * vxi;
            fvy[o01] = (fvy[o01] as number) + a01 * vyi;
            fz[o01] = (fz[o01] as number) + a01 * dz;
          }
          if (in1x) {
            dens[o01 + 1] = (dens[o01 + 1] as number) + a11;
            fvx[o01 + 1] = (fvx[o01 + 1] as number) + a11 * vxi;
            fvy[o01 + 1] = (fvy[o01 + 1] as number) + a11 * vyi;
            fz[o01 + 1] = (fz[o01 + 1] as number) + a11 * dz;
          }
        }
      }
    }
  }
}

/** Audio ripples push the particles in a thin shell that travels outwards from their origin. */
function rippleKick(s: SwarmState, dt: number): void {
  const { px, py, vx, vy } = s;
  const n = C.PARTICLES;
  for (let k = 0; k < C.MAX_SHOCKS; k++) {
    if (s.shKind[k] !== SHOCK_RIPPLE) continue;
    const age = s.shAge[k] as number;
    const radius = C.RIPPLE_SPEED * age + 2;
    const amp = (s.shAmp[k] as number) * (1 - age / C.RIPPLE_LIFE);
    const ox = s.shX[k] as number;
    const oy = s.shY[k] as number;
    const gain = C.RIPPLE_KICK * amp * dt;
    const inv = 1 / C.RIPPLE_WIDTH;
    const hiR = radius + 2 * C.RIPPLE_WIDTH;
    const loR = Math.max(0, radius - 2 * C.RIPPLE_WIDTH);
    const hiR2 = hiR * hiR;
    const loR2 = loR * loR;
    for (let i = 0; i < n; i++) {
      const dx = (px[i] as number) - ox;
      const dy = (py[i] as number) - oy;
      const d2 = dx * dx + dy * dy;
      if (d2 > hiR2 || d2 < loR2) continue;
      const d = Math.sqrt(d2) + 1e-3;
      const q = (d - radius) * inv;
      if (q > -2 && q < 2) {
        const g = (gain * Math.exp(-q * q)) / d;
        vx[i] = (vx[i] as number) + dx * g;
        vy[i] = (vy[i] as number) + dy * g;
      }
    }
  }
}

/** A click: every particle gets an outward impulse from the origin, the spring lets go for a while. */
function explode(s: SwarmState, ox: number, oy: number): void {
  const { px, py, vx, vy, ri, rr } = s;
  for (let i = 0; i < C.PARTICLES; i++) {
    let dx = (px[i] as number) - ox;
    let dy = (py[i] as number) - oy;
    let d = Math.sqrt(dx * dx + dy * dy);
    if (d < 0.5) {
      const a = TAU * rand4(i, s.gSerial, s.seed, CH.KICK);
      dx = Math.cos(a);
      dy = Math.sin(a);
      d = 1;
    }
    const k =
      (C.IMPULSE *
        (0.4 + 0.9 * (ri[i] as number)) *
        (0.5 + (rr[i] as number)) *
        Math.exp(-d / C.IMPULSE_REACH)) /
      d;
    vx[i] = (vx[i] as number) + dx * k;
    vy[i] = (vy[i] as number) + dy * k;
  }
  s.scatter = 1;
}

// --- update -----------------------------------------------------------------------------------------
export function updateSwarm(s: SwarmState, input: ThemeInput, dt: number): void {
  // a zero, negative or NaN step would turn the divisions below into NaN for good
  if (!(dt > 0)) return;
  s.time += dt;
  s.stepNo++;
  const W = C.WORLD_W;
  const H = C.WORLD_H;

  stepMood(s.mood, input, dt);
  stepAudio(s.audio, input, dt);
  const a = s.audio;

  // --- pointer, presence and the eased target
  const pxn = finiteOr(input.pointerX, 0);
  const pyn = finiteOr(input.pointerY, 0);
  const present =
    Number.isFinite(input.pointerX) &&
    Number.isFinite(input.pointerY) &&
    Math.abs(pxn) <= C.POINTER_RANGE &&
    Math.abs(pyn) <= C.POINTER_RANGE;
  const pwx = clamp(W / 2 + clamp(pxn, -1, 1) * (W / 2), C.TARGET_MARGIN, W - C.TARGET_MARGIN);
  const pwy = clamp(H / 2 + clamp(pyn, -1, 1) * (H / 2), C.TARGET_MARGIN, H - C.TARGET_MARGIN);
  const idleGoal = !present;
  if (!s.primed) {
    s.primed = true;
    s.act = idleGoal ? 0 : 1;
    s.clicksSeen = Math.trunc(finiteOr(input.clicks, 0));
    const gx = idleGoal ? wanderAt(s, 0, 0) : pwx;
    const gy = idleGoal ? wanderAt(s, 1, 0) : pwy;
    const dx = gx - s.tx;
    const dy = gy - s.ty;
    for (let i = 0; i < C.PARTICLES; i++) {
      s.px[i] = (s.px[i] as number) + dx;
      s.py[i] = (s.py[i] as number) + dy;
    }
    s.tx = gx;
    s.ty = gy;
  }
  s.act += ((idleGoal ? 0 : 1) - s.act) * (1 - Math.exp(-dt / C.PRESENCE_TC));
  const wx = wanderAt(s, 0, s.time);
  const wy = wanderAt(s, 1, s.time);
  const goalX = wx + (pwx - wx) * s.act;
  const goalY = wy + (pwy - wy) * s.act;
  const om = C.TARGET_OMEGA;
  const tax = om * om * (goalX - s.tx) - 2 * om * s.tvx;
  const tay = om * om * (goalY - s.ty) - 2 * om * s.tvy;
  s.tvx += tax * dt;
  s.tvy += tay * dt;
  s.tx += s.tvx * dt;
  s.ty += s.tvy * dt;
  const sp = Math.sqrt(s.tvx * s.tvx + s.tvy * s.tvy);
  s.speed += (sp - s.speed) * (1 - Math.exp(-dt / C.SPEED_TC));
  s.fast = smoothstep(C.FAST_FROM, C.FAST_TO, s.speed);
  if (sp > 8) {
    const k = 1 - Math.exp(-dt / C.AXIS_TC);
    let ax = s.mdx + (s.tvx / sp - s.mdx) * k;
    let ay = s.mdy + (s.tvy / sp - s.mdy) * k;
    const n = Math.sqrt(ax * ax + ay * ay) || 1;
    ax /= n;
    ay /= n;
    s.mdx = ax;
    s.mdy = ay;
  }

  // --- envelopes
  const downGoal = input.pointerDown === true ? 1 : 0;
  s.down +=
    (downGoal - s.down) *
    (1 - Math.exp(-dt / (downGoal > s.down ? C.DOWN_RISE_TC : C.DOWN_FALL_TC)));
  const typGoal = clamp01(finiteOr(input.typingRate, 0));
  s.typing +=
    (typGoal - s.typing) *
    (1 - Math.exp(-dt / (typGoal > s.typing ? C.TYPING_RISE_TC : C.TYPING_FALL_TC)));
  s.scatter *= Math.exp(-dt / C.SCATTER_TC);
  if (s.scatter < 1e-3) s.scatter = 0;

  // --- idle split into two lobes: a seeded timeline that only runs while the pointer is away
  if (s.act < 0.5) {
    s.splitTimer -= dt;
    if (s.splitTimer <= 0) {
      if (s.splitGoal === 0) {
        s.splitGoal = 1;
        s.splitAngle = TAU * rand4(s.splitNo, 0, s.seed, CH.SPLIT_ANGLE);
        s.splitTimer = between(rand4(s.splitNo, 0, s.seed, CH.SPLIT_LEN), C.SPLIT_LEN);
      } else {
        s.splitGoal = 0;
        s.splitNo++;
        s.splitTimer = between(rand4(s.splitNo, 0, s.seed, CH.SPLIT_GAP), C.SPLIT_GAP);
      }
    }
  } else {
    s.splitGoal = 0;
  }
  s.split += (s.splitGoal - s.split) * (1 - Math.exp(-dt / C.SPLIT_TC));
  s.splitAngle += 0.1 * dt;

  // --- click
  const clicks = Math.trunc(finiteOr(input.clicks, 0));
  if (clicks > s.clicksSeen) {
    s.clicksSeen = clicks;
    s.gSerial++;
    s.gAge = 0;
    const ox = s.act > 0.5 ? pwx : s.tx;
    const oy = s.act > 0.5 ? pwy : s.ty;
    explode(s, ox, oy);
    addShock(s, SHOCK_CLICK, ox, oy, 1);
  } else if (clicks < s.clicksSeen) {
    s.clicksSeen = clicks;
  }
  if (s.gAge >= 0) {
    s.gAge += dt;
    if (s.gAge > C.CLICK_FRAMES * C.FRAME) s.gAge = -1;
  }

  // --- audio ripple
  if (a.onset) addShock(s, SHOCK_RIPPLE, s.tx, s.ty, 0.8 + 1.0 * a.strength);

  // --- shocks age
  let ripples = 0;
  for (let k = 0; k < C.MAX_SHOCKS; k++) {
    if (s.shKind[k] === SHOCK_NONE) continue;
    s.shAge[k] = (s.shAge[k] as number) + dt;
    const life = s.shKind[k] === SHOCK_CLICK ? C.SHOCK_LIFE : C.RIPPLE_LIFE;
    if ((s.shAge[k] as number) >= life) s.shKind[k] = SHOCK_NONE;
    else if (s.shKind[k] === SHOCK_RIPPLE) ripples++;
  }

  // --- the flock
  const splitShrink = 1 + (C.SPLIT_SHRINK - 1) * s.split;
  s.rScale =
    C.R_REST * (1 - (1 - C.FAST_SHRINK) * s.fast) * (1 + C.BREATH_R * a.bass) * splitShrink;
  for (let g = 1; g <= C.SAT_N; g++) {
    // a satellite circles the body, now far out, now inside it
    const w = 0.17 + 0.05 * g;
    const dist =
      s.rScale *
      (C.SAT_DIST[0] +
        (C.SAT_DIST[1] - C.SAT_DIST[0]) * (0.5 + 0.5 * Math.sin(w * 1.3 * s.time + 2.1 * g)));
    const ang = TAU * rand4(g, 0, s.seed, CH.SAT) + w * (g % 2 === 0 ? -1 : 1) * s.time;
    s.satX[g] = s.tx + Math.cos(ang) * dist;
    s.satY[g] = s.ty + Math.sin(ang) * dist * 0.8;
  }
  // the particles advance every second step with a doubled dt (60 Hz); the rest runs at 120 Hz
  if (s.stepNo % 2 === 0) {
    const bin = s.stepNo % C.COARSE_EVERY === 0;
    if (ripples > 0) rippleKick(s, 2 * dt);
    stepParticles(s, 2 * dt, bin, true);
    if (bin) buildCoarse(s);
    buildFine(s);
  }
}

// --- read-outs -------------------------------------------------------------------------------------
export interface FlockStats {
  cx: number;
  cy: number;
  /** Mean distance of the particles from their centroid (units). */
  radius: number;
}

/** Centroid and mean radius of the flock (for tests and the read-out). */
export function flockStats(s: SwarmState, out: FlockStats): FlockStats {
  const n = C.PARTICLES;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    sx += s.px[i] as number;
    sy += s.py[i] as number;
  }
  const cx = sx / n;
  const cy = sy / n;
  let r = 0;
  for (let i = 0; i < n; i++) {
    const dx = (s.px[i] as number) - cx;
    const dy = (s.py[i] as number) - cy;
    r += Math.sqrt(dx * dx + dy * dy);
  }
  out.cx = cx;
  out.cy = cy;
  out.radius = r / n;
  return out;
}

export function formatSwarmReadout(s: SwarmState): string {
  const st = flockStats(s, { cx: 0, cy: 0, radius: 0 });
  return `swarm n=${C.PARTICLES} c=(${st.cx.toFixed(1)}, ${st.cy.toFixed(1)}) r=${st.radius.toFixed(1)} fast=${s.fast.toFixed(2)} scatter=${s.scatter.toFixed(2)}`;
}
