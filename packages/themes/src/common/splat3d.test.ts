import { describe, expect, it } from 'vitest';
import {
  clearSplat,
  createSplatScene,
  facePoints,
  resolveNormals,
  setView,
  splatPoints,
  type NormalPoints,
  type SplatLook,
  type SplatScene,
} from './splat3d';
import { commitShade, createShadeParams, shadeCells } from './splat3d-shade';

const LOOK: SplatLook = {
  light: [0, 0, 1],
  diffuse: 0.8,
  ambient: 0.1,
  rim: 0,
  spec: 0,
  fillGain: 0,
  gamma: 1,
  contrast: 0,
  aoStrength: 0,
};
const COLS = 21;
const ROWS = 21;
const CENTRE = 10 * COLS + 10;

/** Points facing the viewer at the given positions. */
function cloud(positions: readonly (readonly [number, number, number])[]): NormalPoints {
  const n = positions.length;
  const axis = (k: 0 | 1 | 2): Float32Array => Float32Array.from(positions, (p) => p[k]);
  return {
    x: axis(0),
    y: axis(1),
    z: axis(2),
    nx: new Float32Array(n),
    ny: new Float32Array(n),
    nz: new Float32Array(n).fill(1),
    face: new Float32Array(n),
    lit: new Float32Array(n),
    ao: new Float32Array(n).fill(1),
  };
}

function frame(
  pts: NormalPoints,
  batches: readonly (readonly [number, number])[],
  look: SplatLook = LOOK,
): SplatScene {
  const scene = createSplatScene(COLS, ROWS, 1, look, 0, 'test');
  setView(scene, 1, COLS / 2, ROWS / 2, 10);
  clearSplat(scene);
  for (const [from, to] of batches) {
    facePoints(scene, pts, from, to);
    splatPoints(scene, pts, from, to);
  }
  resolveNormals(scene, pts);
  shadeCells(scene, pts, createShadeParams(look));
  commitShade(scene);
  return scene;
}

describe('splat3d', () => {
  it('gives a cell to the nearer point, whatever the order', () => {
    expect(
      frame(
        cloud([
          [0, 0, 1],
          [0, 0, 4],
        ]),
        [[0, 2]],
      ).win[CENTRE],
    ).toBe(2);
    expect(
      frame(
        cloud([
          [0, 0, 4],
          [0, 0, 1],
        ]),
        [[0, 2]],
      ).win[CENTRE],
    ).toBe(1);
  });

  it('shadows a point that lies behind another toward the light', () => {
    const side: SplatLook = { ...LOOK, light: [1, 0, 0] };
    const slanted = (positions: readonly (readonly [number, number, number])[]): NormalPoints => {
      const pts = cloud(positions);
      pts.nx.fill(Math.SQRT1_2);
      pts.nz.fill(Math.SQRT1_2);
      return pts;
    };
    const target = CENTRE - 4;
    const open = frame(slanted([[-4, 0, 0]]), [[0, 1]], side);
    const shadowed = frame(
      slanted([
        [-4, 0, 0],
        [4, 0, 0],
      ]),
      [[0, 2]],
      side,
    );
    expect(shadowed.win[target]).toBe(1);
    expect(open.vf[target] as number).toBeGreaterThan(0.5);
    expect(shadowed.vf[target] as number).toBeLessThan(0.2);
  });

  it('draws two batches as one', () => {
    const pts = cloud([
      [-3, 1, 0],
      [0, 0, 2],
      [0.5, 0, 3],
      [4, -2, -1],
    ]);
    const one = frame(pts, [[0, 4]]);
    const two = frame(pts, [
      [0, 2],
      [2, 4],
    ]);
    expect(two.win).toEqual(one.win);
    expect(two.smap).toEqual(one.smap);
    expect(two.vf).toEqual(one.vf);
  });
});
