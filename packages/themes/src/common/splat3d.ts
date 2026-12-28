/**
 * 3D point clouds in the cell grid, the part shared by the point-based themes. One frame is:
 *
 *   setView → clearSplat → splatPoints (once per batch) → resolveNormals → shadeCells
 *   (`splat3d-shade.ts`) → commitShade → sharpenCells → writeCells (`splat3d-output.ts`)
 *
 * View space: x right, y up, z toward the viewer, in model rows. All points of a frame live in one
 * caller-owned `SplatPoints` pool; a batch is an index range of it, and the winner of a cell is its
 * index in the pool. A scene owns every per-grid buffer, so a frame allocates nothing.
 */

import { CELL_ASPECT } from '../eye/constants';
import { LUT_N } from '../eye/tables';
import { hash4 } from '../math';
import { buildPalette } from './splat3d-output';

/** Light and tone of a material under the three-point rig (the matching fields of `HeadConfig`). */
export interface SplatLook {
  /** Direction toward the key light in view space; normalised here. */
  readonly light: readonly [number, number, number];
  /** Lambert gain, ambient (times baked occlusion), rim gain and highlight gain. */
  readonly diffuse: number;
  readonly ambient: number;
  readonly rim: number;
  readonly spec: number;
  /** Crimson fill light gain. */
  readonly fillGain: number;
  /** Tone curve exponent and the gain of the unsharp pass. */
  readonly gamma: number;
  readonly contrast: number;
  /** How much baked occlusion darkens, 0..1. */
  readonly aoStrength: number;
}

/** View-space points of a frame, owned and filled by the caller. */
export interface SplatPoints {
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly z: Float32Array;
  /** z of the unit normal (culling) and dot of the normal with the light (shadow casting). */
  readonly face: Float32Array;
  readonly lit: Float32Array;
  /** Baked ambient occlusion, 0 (a deep cavity) .. 1 (open). */
  readonly ao: Float32Array;
}

/** A pool that also keeps its view-space unit normals (for `facePoints` / `resolveNormals`). */
export interface NormalPoints extends SplatPoints {
  readonly nx: Float32Array;
  readonly ny: Float32Array;
  readonly nz: Float32Array;
}

export interface SplatScene {
  readonly cols: number;
  readonly rows: number;
  readonly cellAspect: number;
  readonly look: SplatLook;
  /** Prefix of the error messages. */
  readonly label: string;
  /** Nearest depth and winning point (index + 1, 0 = none) per cell. */
  readonly zb: Float32Array;
  readonly win: Int32Array;
  /** Nearest-to-light depth per shadow texel. */
  readonly smap: Float32Array;
  /** View-space normal of the winner, 3 per cell (read by `shadeCells`). */
  readonly normals: Float64Array;
  /** Tone and palette coordinate of the winners before `commitShade`; a caller may edit them. */
  readonly toneRaw: Float64Array;
  readonly coordRaw: Float64Array;
  /** Composed tone and palette coordinate per cell (what `writeCells` draws). */
  readonly vf: Float32Array;
  readonly qf: Float32Array;
  /** Colour brightness per cell (1 unless the caller lowers it). */
  readonly dim: Float32Array;
  /** Tone gain per row, applied by `commitShade` (all 1 at first). */
  readonly rowGain: Float64Array;
  /** Horizontal displacement per row, in cells, applied by `writeCells` (all 0 at first). */
  readonly rowShift: Int16Array;
  /** Scratch of `sharpenCells`. */
  readonly smooth: Float32Array;
  readonly sharp: Float32Array;
  /** Tone curve (v^gamma) table. */
  readonly gammaLut: Float32Array;
  /** Static per-cell dither noise. */
  readonly noise: Uint8Array;
  /** Brightness → glyph table (`ensureLut`). */
  readonly lut: Uint16Array;
  lutCoverage: Float32Array;
  lutBuilt: boolean;
  lutStep: number;
  /** Palette sampled by coordinate, RGB triples (0..255 floats). */
  readonly pal: Float32Array;
  /**
   * Light vectors (view space): key L (0..2), shadow map axes (3..5, 6..8), fill (9..11), back
   * light (12..14), half vector (15..17) and its inverse length (18).
   */
  readonly lx: Float64Array;
  /** Projection set by `setView`: cells per model row in x and y, centre, splat half size, shadow scale. */
  readonly view: Float64Array;
}

/** Shadow map: texels per side. */
export const SHADOW_SIZE = 128;
/** Resolution of the tone curve table (steps per unit of brightness). */
export const GAMMA_SCALE = 512;
/** Splat footprint of a point (half size in cells at the design scale). */
const SPLAT_X = 0.95;
const SPLAT_Y = 0.8;
/** Back faces further turned away than this are culled (their points never show). */
const CULL = -0.12;
/** Points turned further from the light than this do not enter the shadow map. */
const SHADOW_CULL = -0.3;

function writeLight(lx: Float64Array, light: readonly [number, number, number]): void {
  const [x, y, z] = light;
  const il = 1 / Math.hypot(x, y, z);
  const l0 = x * il;
  const l1 = y * il;
  const l2 = z * il;
  // shadow axes: Lx = normalize(up x L) = (lz, 0, -lx) / |.|, Ly = L x Lx
  const ia = 1 / Math.hypot(l2, l0);
  const ax = l2 * ia;
  const ay = 0;
  const az = -l0 * ia;
  lx.set([l0, l1, l2, ax, ay, az, l1 * az - l2 * ay, l2 * ax - l0 * az, l0 * ay - l1 * ax]);
  // fill from the opposite side (toward the viewer), back light behind the shadow side
  const fi = 1 / Math.hypot(l0, 0.1, 0.75);
  lx.set([-l0 * fi, 0.1 * fi, 0.75 * fi], 9);
  const side = l0 > 0 ? -1 : 1;
  const ri = 1 / Math.hypot(0.8, 0.25, 0.55);
  lx.set([side * 0.8 * ri, 0.25 * ri, -0.55 * ri], 12);
  lx.set([l0, l1, l2 + 1, 1 / Math.hypot(l0, l1, l2 + 1)], 15);
}

/** Everything that depends only on the grid and the look. Create once, keep in the theme state. */
export function createSplatScene(
  cols: number,
  rows: number,
  cellAspect: number,
  look: SplatLook,
  coverageLength: number,
  label: string,
): SplatScene {
  const n = cols * rows;
  const scene: SplatScene = {
    cols,
    rows,
    cellAspect,
    look,
    label,
    zb: new Float32Array(n),
    win: new Int32Array(n),
    smap: new Float32Array(SHADOW_SIZE * SHADOW_SIZE),
    normals: new Float64Array(n * 3),
    toneRaw: new Float64Array(n),
    coordRaw: new Float64Array(n),
    vf: new Float32Array(n),
    qf: new Float32Array(n),
    dim: new Float32Array(n).fill(1),
    rowGain: new Float64Array(rows).fill(1),
    rowShift: new Int16Array(rows),
    smooth: new Float32Array(n),
    sharp: new Float32Array(n),
    gammaLut: new Float32Array(Math.ceil(GAMMA_SCALE * 1.6) + 1),
    noise: new Uint8Array(n),
    lut: new Uint16Array(LUT_N),
    lutCoverage: new Float32Array(coverageLength),
    lutBuilt: false,
    lutStep: 0.1,
    pal: buildPalette(),
    lx: new Float64Array(19),
    view: new Float64Array(7),
  };
  writeLight(scene.lx, look.light);
  for (let i = 0; i < scene.gammaLut.length; i++)
    scene.gammaLut[i] = (i / GAMMA_SCALE) ** look.gamma;
  for (let i = 0; i < n; i++) scene.noise[i] = hash4(i % cols, Math.floor(i / cols), 7, 99) & 255;
  return scene;
}

/**
 * Orthographic projection of the frame. `vs` = cells (rows) per model row, (`cx`, `cy`) = the cell
 * position of the view origin, `radius` = the sphere around the origin that the shadow map covers,
 * `footprint` scales the splat of a point (above 1 for sparse clouds).
 */
export function setView(
  scene: SplatScene,
  vs: number,
  cx: number,
  cy: number,
  radius: number,
  footprint = 1,
): void {
  const asp =
    Number.isFinite(scene.cellAspect) && scene.cellAspect > 0 ? scene.cellAspect : CELL_ASPECT;
  const v = scene.view;
  v[0] = vs / asp;
  v[1] = vs;
  v[2] = cx;
  v[3] = cy;
  v[4] = Math.max(0.5, SPLAT_X * vs * footprint);
  v[5] = Math.max(0.5, SPLAT_Y * vs * footprint);
  v[6] = (SHADOW_SIZE * 0.5) / (radius * 1.05);
}

/** Empties the z-buffer and the shadow map. Tone fields are left alone (see `clearTone`). */
export function clearSplat(scene: SplatScene): void {
  scene.zb.fill(-1e9);
  scene.win.fill(0);
  scene.smap.fill(-1e9);
}

/** Black background: for callers that draw nothing of their own behind the cloud. */
export function clearTone(scene: SplatScene): void {
  scene.vf.fill(0);
  scene.qf.fill(0);
  scene.dim.fill(1);
}

/** Fills `face` and `lit` of points `from`..`to` (exclusive) from their view-space normals. */
export function facePoints(scene: SplatScene, pts: NormalPoints, from: number, to: number): void {
  const l0 = scene.lx[0] as number;
  const l1 = scene.lx[1] as number;
  const l2 = scene.lx[2] as number;
  const { nx, ny, nz, face, lit } = pts;
  for (let i = from; i < to; i++) {
    face[i] = nz[i] as number;
    lit[i] = (nx[i] as number) * l0 + (ny[i] as number) * l1 + (nz[i] as number) * l2;
  }
}

/**
 * Splats points `from`..`to` (exclusive): z-buffer of the front faces, shadow map of the lit side.
 * A culled back face enters neither.
 */
export function splatPoints(scene: SplatScene, pts: SplatPoints, from: number, to: number): void {
  // imported and module constants as locals: under the test transform an import is a property read
  const size = SHADOW_SIZE;
  const cull = CULL;
  const shadowCull = SHADOW_CULL;
  const { cols, rows, zb, win, smap, view, lx } = scene;
  const hs = view[0] as number;
  const vs = view[1] as number;
  const cx = view[2] as number;
  const cy = view[3] as number;
  const hx = view[4] as number;
  const hy = view[5] as number;
  const smScale = view[6] as number;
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
  const pvx = pts.x;
  const pvy = pts.y;
  const pvz = pts.z;
  const face = pts.face;
  const lit = pts.lit;
  for (let i = from; i < to; i++) {
    if ((face[i] as number) < cull) continue;
    const x = pvx[i] as number;
    const y = pvy[i] as number;
    const z = pvz[i] as number;
    {
      const fx0 = cx + x * hs - 0.5;
      const fy0 = cy - y * vs - 0.5;
      let c0 = Math.ceil(fx0 - hx);
      let c1 = Math.floor(fx0 + hx);
      let r0 = Math.ceil(fy0 - hy);
      let r1 = Math.floor(fy0 + hy);
      if (c0 < 0) c0 = 0;
      if (r0 < 0) r0 = 0;
      if (c1 >= cols) c1 = cols - 1;
      if (r1 >= rows) r1 = rows - 1;
      for (let r = r0; r <= r1; r++) {
        const o = r * cols;
        for (let col = c0; col <= c1; col++) {
          if (z > (zb[o + col] as number)) {
            zb[o + col] = z;
            win[o + col] = i + 1;
          }
        }
      }
    }
    if ((lit[i] as number) >= shadowCull) {
      const iu = Math.floor((x * u0 + y * u1 + z * u2) * smScale + smHalf);
      const iw = Math.floor((x * w0 + y * w1 + z * w2) * smScale + smHalf);
      if (iu >= 0 && iw >= 0 && iu < size - 1 && iw < size - 1) {
        const d = x * l0 + y * l1 + z * l2;
        const o = iw * size + iu;
        if (d > (smap[o] as number)) smap[o] = d;
        if (d > (smap[o + 1] as number)) smap[o + 1] = d;
        if (d > (smap[o + size] as number)) smap[o + size] = d;
        if (d > (smap[o + size + 1] as number)) smap[o + size + 1] = d;
      }
    }
  }
}

/** Copies the view-space normal of every cell winner into `scene.normals`. */
export function resolveNormals(scene: SplatScene, pts: NormalPoints): void {
  const { win, normals } = scene;
  const { nx, ny, nz } = pts;
  for (let cell = 0; cell < win.length; cell++) {
    const wi = win[cell] as number;
    if (wi === 0) continue;
    const o = cell * 3;
    normals[o] = nx[wi - 1] as number;
    normals[o + 1] = ny[wi - 1] as number;
    normals[o + 2] = nz[wi - 1] as number;
  }
}
