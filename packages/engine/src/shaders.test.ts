import { describe, expect, it } from 'vitest';
import { LUT_SIZE } from './ramp';
import {
  CONVERT_SHADER,
  CONVERT_TAPS,
  FRAGMENT_SHADER,
  FRAGMENT_SHADER_ALPHA,
  FRAGMENT_SHADER_FX,
  PREMULTIPLY_SHADER,
  glslFloat,
} from './shaders';
import {
  BAYER_4X4,
  COLOR_EPS,
  DETAIL_COARSE_LOD,
  DETAIL_LOCAL,
  DETAIL_THIN,
  HUE_SECTOR_DEGREES,
  LUMA_WEIGHTS,
  MAX_PALETTE_STOPS,
  PALETTE_EPS_AT,
  PALETTE_EPS_BLEND,
  SHOULDER_GAIN,
  SHOULDER_POWER,
  SRGB,
} from './style';

/** Values parsed back out of the generated GLSL, so drift cannot hide behind a shared formatter. */
function glslFloats(name: string): number[] {
  const decl = String.raw`const \w+ ${name}(?:\[\d+\])? = (?:\w+(?:\[\d+\])?\()?([^;)]*)\)?;`;
  const m = new RegExp(decl).exec(CONVERT_SHADER);
  if (!m?.[1]) throw new Error(`constant ${name} not found in the shader`);
  return m[1].split(',').map((t) => Number(t.trim()));
}

describe('shader constants match their TypeScript counterparts', () => {
  it('tap count', () => {
    expect(glslFloats('TAPS')).toEqual([CONVERT_TAPS]);
    expect(CONVERT_TAPS).toBeGreaterThanOrEqual(1);
  });
  it('palette stop capacity', () => {
    expect(CONVERT_SHADER).toContain(`uniform vec3 uPalColor[${MAX_PALETTE_STOPS}];`);
    expect(CONVERT_SHADER).toContain(`uniform float uPalAt[${MAX_PALETTE_STOPS}];`);
    expect(CONVERT_SHADER).toContain(`i < ${MAX_PALETTE_STOPS}; i++`);
  });
  it('detail weights, parsed back from the GLSL at full precision', () => {
    expect(glslFloats('DETAIL_THIN')).toEqual([DETAIL_THIN]);
    expect(glslFloats('DETAIL_LOCAL')).toEqual([DETAIL_LOCAL]);
    expect(glslFloats('COARSE_LOD')).toEqual([DETAIL_COARSE_LOD]);
  });
  it('luma weights and sRGB constants', () => {
    expect(glslFloats('LUMA')).toEqual([...LUMA_WEIGHTS]);
    expect(glslFloats('SRGB_SLOPE')).toEqual([SRGB.linearSlope]);
    expect(glslFloats('SRGB_SCALE')).toEqual([SRGB.scale]);
    expect(glslFloats('SRGB_OFFSET')).toEqual([SRGB.offset]);
    expect(glslFloats('SRGB_GAMMA')).toEqual([SRGB.gamma]);
    expect(glslFloats('SRGB_CUTOFF')).toEqual([SRGB.cutoff]);
  });
  it('shoulder, epsilons and LUT size', () => {
    expect(glslFloats('SHOULDER_GAIN')).toEqual([SHOULDER_GAIN]);
    expect(glslFloats('SHOULDER_POWER')).toEqual([SHOULDER_POWER]);
    expect(glslFloats('EPS_AT')).toEqual([PALETTE_EPS_AT]);
    expect(glslFloats('EPS_BLEND')).toEqual([PALETTE_EPS_BLEND]);
    expect(glslFloats('EPS_COLOR')).toEqual([COLOR_EPS]);
    expect(glslFloats('LUT_MAX')).toEqual([LUT_SIZE - 1]);
  });
  it('hue sector width', () => {
    expect(glslFloats('HUE_SECTOR_DEGREES')).toEqual([HUE_SECTOR_DEGREES]);
  });
  it('Bayer matrix', () => {
    expect(glslFloats('BAYER')).toEqual([...BAYER_4X4]);
    expect([...BAYER_4X4].sort((a, b) => a - b)).toEqual(Array.from({ length: 16 }, (_, i) => i));
  });
  it('no numeric constant is duplicated as a bare literal outside its declaration', () => {
    for (const lit of [
      '0.2126',
      '0.7152',
      '0.0722',
      '12.92',
      '1.055',
      '0.0031308',
      '255.0',
      '0.00001',
      '0.0001',
    ]) {
      const body = CONVERT_SHADER.split('\n')
        .filter((line) => !line.startsWith('const '))
        .join('\n');
      expect(body, lit).not.toContain(lit);
    }
    const body = CONVERT_SHADER.split('\n')
      .filter((l) => !l.startsWith('const '))
      .join('\n');
    expect(body).not.toMatch(/\b255\b/);
  });
  it('glslFloat keeps full precision and is always a float literal', () => {
    expect(glslFloat(1)).toBe('1.0');
    expect(Number(glslFloat(0.2126))).toBe(0.2126);
    expect(Number(glslFloat(1e-5))).toBe(1e-5);
    expect(Number(glslFloat(1e-7))).toBe(1e-7);
    expect(glslFloat(1e-7)).toMatch(/e/);
  });
  it('all passes are GLSL ES 3.00', () => {
    expect(CONVERT_SHADER.startsWith('#version 300 es')).toBe(true);
    expect(FRAGMENT_SHADER.startsWith('#version 300 es')).toBe(true);
    expect(PREMULTIPLY_SHADER.startsWith('#version 300 es')).toBe(true);
    expect(FRAGMENT_SHADER_FX.startsWith('#version 300 es')).toBe(true);
  });
});

describe('effects shader reads a row table and has no effect maths', () => {
  it('contains no hash, band or time code', () => {
    for (const word of [
      'pcg',
      'hash',
      'uTime',
      'uSeed',
      'uStep',
      'SCAN_',
      'TEAR_',
      'floor(',
      'for (',
    ]) {
      expect(FRAGMENT_SHADER_FX, word).not.toContain(word);
    }
  });
  it('fetches the row table once per sample position', () => {
    expect(FRAGMENT_SHADER_FX.match(/texelFetch\(uRows/g)?.length).toBe(1);
    expect(FRAGMENT_SHADER_FX).toContain('uniform sampler2D uRows;');
    expect(FRAGMENT_SHADER_FX).toContain('texelFetch(uRows, ivec2(0, c.y), 0).rg');
  });
});

describe('background colour', () => {
  const OVER_BACKGROUND = '* coverage + uBackground * (1.0 - coverage)';

  it('both raster shaders composite glyph ink over the background', () => {
    for (const shader of [FRAGMENT_SHADER, FRAGMENT_SHADER_FX]) {
      expect(shader).toContain('uniform vec3 uBackground;');
      expect(shader.split(OVER_BACKGROUND).length - 1).toBe(1);
    }
  });
  it('pixels without ink are the bare background', () => {
    // Plain path: the default written before the grid test, kept for the letterbox and empty cells.
    expect(FRAGMENT_SHADER).toContain('outColor = vec4(uBackground, 1.0);');
    // Effects path: left/top of the grid, right/bottom of it, vacated by a tear, empty cell.
    expect(FRAGMENT_SHADER_FX.match(/return uBackground;/g)?.length).toBe(4);
  });
  it('scan gain scales the ink only', () => {
    expect(FRAGMENT_SHADER_FX).toContain(`.rgb * row.y ${OVER_BACKGROUND}`);
  });
});

describe('transparent output shader', () => {
  it('has no background, writes straight alpha and keeps the row table lookup', () => {
    expect(FRAGMENT_SHADER_ALPHA.startsWith('#version 300 es')).toBe(true);
    expect(FRAGMENT_SHADER_ALPHA).not.toContain('uBackground');
    expect(FRAGMENT_SHADER_ALPHA).toContain('texelFetch(uRows, ivec2(0, c.y), 0).rg');
    expect(FRAGMENT_SHADER_ALPHA).toContain('pre / alpha');
    expect(FRAGMENT_SHADER_ALPHA).toContain('vec4(0.0)');
  });
});
