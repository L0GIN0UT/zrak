/** Three-point shading of the cell winners of a `SplatScene`, and the local contrast pass. */

import { GAMMA_SCALE, SHADOW_SIZE, type SplatPoints, type SplatScene } from './splat3d';

/** Depth bias of the shadow test (model rows). */
const SHADOW_BIAS = 1.5;

/** What may vary per frame or per material. Keep one object per state and edit it in place. */
export interface ShadeParams {
  /** Rim (back light) gain, highlight gain and highlight exponent (whole number, 1..127). */
  rim: number;
  spec: number;
  shine: number;
  /** Scales diffuse, fill and ambient, not the highlight or the rim. */
  albedo: number;
  /** Overall gain before the tone curve. */
  exposure: number;
  /** Palette coordinate (0 = white .. 1 = crimson) under pure key light and under pure fill. */
  qKey: number;
  qFill: number;
  /** How far dim cells are pushed toward the crimson end. */
  qDark: number;
}

/** The plain bone / stone material of a look. */
export function createShadeParams(look: { rim: number; spec: number }): ShadeParams {
  return {
    rim: look.rim,
    spec: look.spec,
    shine: 30,
    albedo: 1,
    exposure: 1,
    qKey: 0,
    qFill: 0.95,
    qDark: 0.7,
  };
}

/**
 * Lights every winner cell into `toneRaw` / `coordRaw`. Needs `scene.normals` to be resolved and
 * the shadow map to hold the whole cloud.
 */
export function shadeCells(scene: SplatScene, pts: SplatPoints, par: ShadeParams): void {
  for (let r = 0; r < scene.rows; r++) shadeRow(scene, pts, par, r);
}

function shadeRow(scene: SplatScene, pts: SplatPoints, par: ShadeParams, r: number): void {
  const { cols, win, smap, gammaLut, normals, toneRaw, coordRaw, lx, look } = scene;
  // imported and module constants as locals: under the test transform an import is a property read
  const size = SHADOW_SIZE;
  const bias = SHADOW_BIAS;
  const steps = GAMMA_SCALE;
  const smScale = scene.view[6] as number;
  const smHalf = size / 2 - 1;
  const l0 = lx[0] as number;
  const l1 = lx[1] as number;
  const l2 = lx[2] as number;
  const u0 = lx[3] as number;
  const u1 = lx[4] as number;
  const u2 = lx[5] as number;
  const w0 = lx[6] as number;
  const w1 = lx[7] as number;
  const w2 = lx[8] as number;
  const f0 = lx[9] as number;
  const f1 = lx[10] as number;
  const f2 = lx[11] as number;
  const r0 = lx[12] as number;
  const r1 = lx[13] as number;
  const r2 = lx[14] as number;
  const hvx = lx[15] as number;
  const hvy = lx[16] as number;
  const hvz = lx[17] as number;
  const ih = lx[18] as number;
  const rimK = par.rim;
  const specK = par.spec;
  const shine = par.shine | 0;
  const albedo = par.albedo;
  const gain = par.exposure;
  const qKey = par.qKey;
  const qSpan = par.qFill - par.qKey;
  const qDark = par.qDark;
  const gamTop = gammaLut.length - 1;
  const diffuse = look.diffuse;
  const ambient = look.ambient;
  const fillGain = look.fillGain;
  const aoStrength = look.aoStrength;
  const aoList = pts.ao;
  const px = pts.x;
  const py = pts.y;
  const pz = pts.z;
  for (let col = 0; col < cols; col++) {
    const cell = r * cols + col;
    const wi = win[cell] as number;
    if (wi === 0) continue;
    const i = wi - 1;
    const nx = normals[cell * 3] as number;
    const ny = normals[cell * 3 + 1] as number;
    const nz = normals[cell * 3 + 2] as number;
    const ao = aoList[i] as number;
    const ndl = nx * l0 + ny * l1 + nz * l2;
    let lit = ndl > 0 ? ndl : 0;
    if (lit > 0) {
      const x = px[i] as number;
      const y = py[i] as number;
      const z = pz[i] as number;
      const tu = (x * u0 + y * u1 + z * u2) * smScale + smHalf;
      const tw = (x * w0 + y * w1 + z * w2) * smScale + smHalf;
      const d = x * l0 + y * l1 + z * l2 + bias;
      const iu = Math.min(size - 2, Math.max(0, Math.floor(tu)));
      const iw = Math.min(size - 2, Math.max(0, Math.floor(tw)));
      const o = iw * size + iu;
      let open = 0;
      if (d >= (smap[o] as number)) open++;
      if (d >= (smap[o + 1] as number)) open++;
      if (d >= (smap[o + size] as number)) open++;
      if (d >= (smap[o + size + 1] as number)) open++;
      lit *= open * 0.25;
    }
    const sky = 0.55 + 0.45 * (ny * 0.5 + 0.5);
    const ao2 = 1 - aoStrength * (1 - ao * ao);
    // key (bone white): shadowed Lambert, specular lobe on top
    let spec = 0;
    if (specK > 0 && lit > 0) {
      const nh = (nx * hvx + ny * hvy + nz * hvz) * ih;
      if (nh > 0) {
        const n2 = nh * nh;
        const n4 = n2 * n2;
        const n8 = n4 * n4;
        const n16 = n8 * n8;
        const n32 = n16 * n16;
        spec = specK;
        if (shine & 64) spec *= n32 * n32;
        if (shine & 32) spec *= n32;
        if (shine & 16) spec *= n16;
        if (shine & 8) spec *= n8;
        if (shine & 4) spec *= n4;
        if (shine & 2) spec *= n2;
        if (shine & 1) spec *= nh;
        spec *= lit / (ndl > 0 ? ndl : 1);
      }
    }
    const key = albedo * (diffuse * lit * (0.2 + 0.8 * ao2)) + spec;
    // fill (crimson) from the opposite side: wrapped so that the whole shadow side is modelled,
    // blocked only by deep occlusion (sockets, nostrils, under the chin)
    const fw = (nx * f0 + ny * f1 + nz * f2 + 0.3) * (1 / 1.3);
    const fillL = fw > 0 ? fw : 0;
    const fill = albedo * (fillGain * fillL * fillL * (0.15 + 0.85 * ao2) + ambient * ao2 * sky);
    // thin back light (pale pink) along the silhouette on the shadow side
    const bw = nx * r0 + ny * r1 + nz * r2;
    const rimT = 1 - (nz > 0 ? nz : 0);
    const rim = bw > 0 ? rimK * bw * rimT * (0.35 + 0.65 * ao) : 0;
    let v = (key + fill + rim) * gain;
    const total = key + fill + rim + 1e-4;
    const gi = Math.round(v * steps);
    v = gi <= 0 ? 0 : (gammaLut[gi > gamTop ? gamTop : gi] as number);
    // colour by light: key -> bone white, fill -> crimson, rim -> pale pink
    // (smoothstep and toneQ are written out here: a call returning a double allocates a heap
    // number per cell once the optimiser stops inlining in a function this large)
    let sh = ((fill + 0.6 * rim) / total - 0.2) * (1 / 0.6);
    sh = sh < 0 ? 0 : sh > 1 ? 1 : sh;
    let q = qKey + qSpan * (sh * sh * (3 - 2 * sh)) * (rim > 0.5 * fill ? 0.55 : 1);
    let tq = (0.5 - v) * (1 / 0.45);
    tq = tq < 0 ? 0 : tq > 1 ? 1 : tq;
    tq = tq * tq * (3 - 2 * tq) * qDark;
    if (q < tq) q = tq;
    toneRaw[cell] = v;
    coordRaw[cell] = q;
  }
}

/** Stores the shaded winners (times the row gain) into `vf` / `qf`; other cells keep their content. */
export function commitShade(scene: SplatScene): void {
  const { cols, rows, win, vf, qf, toneRaw, coordRaw, rowGain } = scene;
  for (let r = 0; r < rows; r++) {
    const g = rowGain[r] as number;
    for (let col = 0; col < cols; col++) {
      const cell = r * cols + col;
      if (win[cell] === 0) continue;
      vf[cell] = (toneRaw[cell] as number) * g;
      qf[cell] = coordRaw[cell] as number;
    }
  }
}

/** Local contrast on the lit surface: smooth the splat noise, then bring the relief back. */
export function sharpenCells(scene: SplatScene): void {
  const { cols, rows, win, vf, smooth: sm, sharp: tmp } = scene;
  const contrast = scene.look.contrast;
  for (let r = 1; r < rows - 1; r++) {
    for (let col = 1; col < cols - 1; col++) {
      const cell = r * cols + col;
      if (win[cell] === 0) continue;
      let sum = 2 * (vf[cell] as number);
      let w = 2;
      const na = cell - 1;
      const nb = cell + 1;
      const nc = cell - cols;
      const nd = cell + cols;
      if (win[na] !== 0) {
        sum += vf[na] as number;
        w++;
      }
      if (win[nb] !== 0) {
        sum += vf[nb] as number;
        w++;
      }
      if (win[nc] !== 0) {
        sum += vf[nc] as number;
        w++;
      }
      if (win[nd] !== 0) {
        sum += vf[nd] as number;
        w++;
      }
      sm[cell] = sum / w;
    }
  }
  for (let r = 1; r < rows - 1; r++) {
    for (let col = 1; col < cols - 1; col++) {
      const cell = r * cols + col;
      if (win[cell] === 0) continue;
      const v0 = sm[cell] as number;
      let sum = 0;
      let cnt = 0;
      const lo = cell - 2;
      const hi = cell + 2;
      const up = cell - 2 * cols;
      const dn = cell + 2 * cols;
      if (win[lo] !== 0) {
        sum += sm[lo] as number;
        cnt++;
      }
      if (win[hi] !== 0) {
        sum += sm[hi] as number;
        cnt++;
      }
      if (up >= 0 && win[up] !== 0) {
        sum += sm[up] as number;
        cnt++;
      }
      if (dn < cols * rows && win[dn] !== 0) {
        sum += sm[dn] as number;
        cnt++;
      }
      const nv = cnt > 0 ? v0 + contrast * (v0 - sum / cnt) : v0;
      tmp[cell] = nv > 0 ? nv : 0;
    }
  }
  for (let r = 1; r < rows - 1; r++) {
    for (let col = 1; col < cols - 1; col++) {
      const cell = r * cols + col;
      if (win[cell] !== 0) vf[cell] = tmp[cell] as number;
    }
  }
}
