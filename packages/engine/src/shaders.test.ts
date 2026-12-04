import { describe, expect, it } from 'vitest';
import { CONVERT_SHADER, CONVERT_TAPS, FRAGMENT_SHADER } from './shaders';
import { DETAIL_COARSE_LOD, DETAIL_LOCAL, DETAIL_THIN, MAX_PALETTE_STOPS } from './style';

// The GLSL is generated from the TypeScript constants; these tests fail if a literal is
// ever hard-coded on one side only.
describe('shader constants match their TypeScript counterparts', () => {
  it('tap count', () => {
    expect(CONVERT_SHADER).toContain(`const int TAPS = ${CONVERT_TAPS};`);
    expect(CONVERT_TAPS).toBeGreaterThanOrEqual(1);
  });
  it('palette stop capacity', () => {
    expect(CONVERT_SHADER).toContain(`uniform vec3 uPalColor[${MAX_PALETTE_STOPS}];`);
    expect(CONVERT_SHADER).toContain(`uniform float uPalAt[${MAX_PALETTE_STOPS}];`);
    expect(CONVERT_SHADER).toContain(`i < ${MAX_PALETTE_STOPS}; i++`);
  });
  it('detail weights', () => {
    expect(CONVERT_SHADER).toContain(`const float DETAIL_THIN = ${DETAIL_THIN.toFixed(4)};`);
    expect(CONVERT_SHADER).toContain(`const float DETAIL_LOCAL = ${DETAIL_LOCAL.toFixed(4)};`);
    expect(CONVERT_SHADER).toContain(`const float COARSE_LOD = ${DETAIL_COARSE_LOD.toFixed(1)};`);
  });
  it('both passes are GLSL ES 3.00', () => {
    expect(CONVERT_SHADER.startsWith('#version 300 es')).toBe(true);
    expect(FRAGMENT_SHADER.startsWith('#version 300 es')).toBe(true);
  });
});
