/** Tone and palette coordinate fields of a `SplatScene` to glyphs and colours. */

import * as K from '../eye/constants';
import { LUT_N, RAMP_CHARS } from '../eye/tables';
import type { ThemeSurface } from '../types';
import { buildRampLut, checkCoverageFinite, checkRampShape } from './ramp';
import type { SplatScene } from './splat3d';

/** Dither: +- half of this many ramp steps, static per cell (as the eye's). */
const DITHER_STEPS = 1;
/** Cells dimmer than this get a static scatter of this width around the empty threshold. */
const SOFT_EDGE = 0.1;
const SOFT_SPREAD = 0.07;
/** Palette coordinates in the colour table (the coordinate is quantised to 1 / (PAL_N - 1)). */
const PAL_N = 512;

/** `stops` sampled evenly: coordinate 0 (white) .. 1 (crimson) through them. */
export function buildPalette(
  stops: readonly (readonly [number, number, number])[] = K.PALETTE,
): Float32Array {
  const last = stops.length - 1;
  const out = new Float32Array(PAL_N * 3);
  for (let n = 0; n < PAL_N; n++) {
    const q = n / (PAL_N - 1);
    const x = q * last;
    const i = x >= last ? last - 1 : Math.floor(x);
    const m = x - i;
    const a = stops[i] as readonly [number, number, number];
    const b = stops[i + 1] as readonly [number, number, number];
    for (let ch = 0; ch < 3; ch++)
      out[n * 3 + ch] = (a[ch] as number) + ((b[ch] as number) - (a[ch] as number)) * m;
  }
  return out;
}

/** Brightness -> glyph lookup, linear in measured coverage (as the engine's, restricted to the ramp). */
export function ensureLut(
  scene: SplatScene,
  coverage: readonly number[],
  chars: readonly string[],
): void {
  checkRampShape(scene.label, chars, coverage);
  const n = coverage.length;
  let same = scene.lutBuilt && scene.lutCoverage.length === n;
  // the table stores Float32: compare against the rounded value, or a host passing doubles would
  // rebuild it every frame (the loop stays here: as `coverageMatches` it boxes every value it reads)
  for (let i = 0; same && i < n; i++)
    if (scene.lutCoverage[i] !== Math.fround(coverage[i] as number)) same = false;
  if (same) return;
  checkCoverageFinite(scene.label, coverage);
  if (scene.lutCoverage.length !== coverage.length)
    scene.lutCoverage = new Float32Array(coverage.length);
  scene.lutCoverage.set(coverage);
  scene.lutStep = buildRampLut(scene.label, scene.lut, RAMP_CHARS, chars, coverage);
  scene.lutBuilt = true;
}

/** Emits `vf` / `qf` / `dim` as glyphs and colours; the surface must have the scene's grid. */
export function writeCells(scene: SplatScene, surface: ThemeSurface): void {
  const { cols, rows, vf, qf, noise, rowShift, lut, pal, dim } = scene;
  const { glyphs, colors } = surface;
  const ditherK = DITHER_STEPS * scene.lutStep;
  for (let row = 0; row < rows; row++) {
    const sh = rowShift[row] as number;
    for (let col = 0; col < cols; col++) {
      const i = row * cols + col;
      const sc = col - sh;
      const j = sc < 0 || sc >= cols ? -1 : row * cols + sc;
      const v = j < 0 ? 0 : (vf[j] as number);
      // faint cells (the haze) thin out with a static scatter instead of ending on a hard edge
      const edge = v < SOFT_EDGE ? ((noise[i] as number) / 255 - 0.5) * SOFT_SPREAD : 0;
      if (!(v + edge >= K.EMPTY_L)) {
        glyphs[i] = 0;
        const o = i * 3;
        colors[o] = 0;
        colors[o + 1] = 0;
        colors[o + 2] = 0;
        continue;
      }
      const d = v + ((noise[i] as number) / 255 - 0.5) * ditherK;
      const idx = d <= 0 ? 0 : d >= 1 ? LUT_N - 1 : Math.round(d * (LUT_N - 1));
      const g = lut[idx] as number;
      glyphs[i] = g === 0 ? 1 : g;
      const q = qf[j] as number;
      const pi = (q <= 0 ? 0 : q >= 1 ? PAL_N - 1 : Math.round(q * (PAL_N - 1))) * 3;
      const k = (K.COLOR_K + K.COLOR_K_SPAN * (v > 1 ? 1 : v)) * (dim[j] as number);
      const o = i * 3;
      const r8 = (pal[pi] as number) * k + 0.5;
      const g8 = (pal[pi + 1] as number) * k + 0.5;
      const b8 = (pal[pi + 2] as number) * k + 0.5;
      colors[o] = r8 >= 255 ? 255 : r8 | 0;
      colors[o + 1] = g8 >= 255 ? 255 : g8 | 0;
      colors[o + 2] = b8 >= 255 ? 255 : b8 | 0;
    }
  }
}
