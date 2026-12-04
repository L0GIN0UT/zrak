import { describe, expect, it } from 'vitest';
import {
  PCG_ADD,
  PCG_MUL,
  PCG_WORD,
  SCAN_AMPLITUDE,
  SCAN_BANDS,
  SCAN_HALF_HEIGHT,
  SCAN_SPEED,
  TEAR_BLOCK_ROWS,
} from './effects';
import { LUT_SIZE } from './ramp';
import {
  CONVERT_SHADER,
  CONVERT_TAPS,
  FRAGMENT_SHADER,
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

/** Constant declared in the effects raster shader: `const <type> NAME = <value>;`. */
function fxConst(name: string): number {
  const m = new RegExp(String.raw`const \w+ ${name} = ([^;]+);`).exec(FRAGMENT_SHADER_FX);
  if (!m?.[1]) throw new Error(`constant ${name} not found in the effects shader`);
  return Number(m[1].trim().replace(/u$/, ''));
}

describe('effects shader constants match effects.ts', () => {
  it('PCG hash constants', () => {
    expect(fxConst('PCG_MUL')).toBe(PCG_MUL);
    expect(fxConst('PCG_ADD')).toBe(PCG_ADD);
    expect(fxConst('PCG_WORD')).toBe(PCG_WORD);
    expect(FRAGMENT_SHADER_FX).toContain('state >> 28u) + 4u');
    expect(FRAGMENT_SHADER_FX).toContain('word >> 22u');
  });
  it('tear block and scan band constants', () => {
    expect(fxConst('TEAR_BLOCK')).toBe(TEAR_BLOCK_ROWS);
    expect(TEAR_BLOCK_ROWS).toBe(4); // the height/offset bit fields assume four rows
    expect(fxConst('SCAN_BANDS')).toBe(SCAN_BANDS);
    expect(fxConst('SCAN_SPEED')).toBe(SCAN_SPEED);
    expect(fxConst('SCAN_HALF')).toBe(SCAN_HALF_HEIGHT);
    expect(fxConst('SCAN_AMP')).toBe(SCAN_AMPLITUDE);
  });
  it('tear bit layout matches tearShift', () => {
    for (const bits of ['0xffffu', '(h >> 25u) & 3u', '(h >> 27u) & 3u', '(h >> 16u) & 0xffu']) {
      expect(FRAGMENT_SHADER_FX).toContain(bits);
    }
    expect(FRAGMENT_SHADER_FX).toContain('((h >> 24u) & 1u) == 1u ? -magnitude : magnitude');
    expect(FRAGMENT_SHADER_FX.startsWith('#version 300 es')).toBe(true);
  });
  it('hash combination order matches hash3', () => {
    expect(FRAGMENT_SHADER_FX).toContain('pcg(a + pcg(b + pcg(c)))');
  });
});
