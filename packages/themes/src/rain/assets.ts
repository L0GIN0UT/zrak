import {
  BASE_B64,
  BASE_H,
  BASE_W,
  GLOW_B64,
  GLOW_H,
  GLOW_W,
  LIGHTS_B64,
  LIGHTS_H,
  LIGHTS_W,
  SKY_B64,
  WARM_B64,
  WATER_B64,
} from './assets.generated';

/** A greyscale layer: bytes 0..255, row-major, sampled by normalised coordinates. */
export interface Layer {
  readonly data: Uint8Array;
  readonly w: number;
  readonly h: number;
}

/** Decoded layers of the rain scene (see ASSETS.md). All are framed like the whole 168 x 74 grid. */
export interface SceneAssets {
  /** The scene as ink: mip 0 is `BASE_W x BASE_H`, every further level halves both sides. */
  readonly base: readonly Layer[];
  /** Bright sources and their reflections (soft threshold of the max-pooled luminance). */
  readonly lights: Layer;
  /** How orange/red a light is: the crimson accents. */
  readonly warm: Layer;
  /** The blurred light: where the city lights the air. */
  readonly glow: Layer;
  /** Per base column: the skyline (first row below the sky) and the water surface, 0..1 of the height. */
  readonly sky: Float32Array;
  readonly water: Float32Array;
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Standard base64 to bytes (pure: no `atob`, which hosts may not provide). */
export function decodeBase64(text: string): Uint8Array {
  const lookup = new Int8Array(128).fill(-1);
  for (let i = 0; i < ALPHABET.length; i++) lookup[ALPHABET.charCodeAt(i)] = i;
  let pad = 0;
  if (text.endsWith('==')) pad = 2;
  else if (text.endsWith('=')) pad = 1;
  const out = new Uint8Array((text.length / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < text.length; i += 4) {
    const a = lookup[text.charCodeAt(i)] as number;
    const b = lookup[text.charCodeAt(i + 1)] as number;
    const c = lookup[text.charCodeAt(i + 2)] as number;
    const d = lookup[text.charCodeAt(i + 3)] as number;
    const n = (a << 18) | (b << 12) | ((c < 0 ? 0 : c) << 6) | (d < 0 ? 0 : d);
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

/** Halves a layer by averaging 2 x 2 blocks (odd sizes keep the last row / column). */
function halve(l: Layer): Layer {
  const w = Math.max(1, l.w >> 1);
  const h = Math.max(1, l.h >> 1);
  const data = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.min(l.h - 1, y * 2);
    const y1 = Math.min(l.h - 1, y * 2 + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.min(l.w - 1, x * 2);
      const x1 = Math.min(l.w - 1, x * 2 + 1);
      data[y * w + x] =
        ((l.data[y0 * l.w + x0] as number) +
          (l.data[y0 * l.w + x1] as number) +
          (l.data[y1 * l.w + x0] as number) +
          (l.data[y1 * l.w + x1] as number) +
          2) >>
        2;
    }
  }
  return { data, w, h };
}

function profile(text: string, count: number, rows: number): Float32Array {
  const raw = decodeBase64(text);
  const out = new Float32Array(count);
  for (let u = 0; u < count; u++) {
    out[u] = ((raw[2 * u] as number) | ((raw[2 * u + 1] as number) << 8)) / 16 / rows;
  }
  return out;
}

let cached: SceneAssets | null = null;

/** The decoded layers, built on first use and shared (they are never written to). */
export function sceneAssets(): SceneAssets {
  if (cached) return cached;
  const base: Layer[] = [{ data: decodeBase64(BASE_B64), w: BASE_W, h: BASE_H }];
  for (let k = 0; k < 3; k++) base.push(halve(base[k] as Layer));
  cached = {
    base,
    lights: { data: decodeBase64(LIGHTS_B64), w: LIGHTS_W, h: LIGHTS_H },
    warm: { data: decodeBase64(WARM_B64), w: LIGHTS_W, h: LIGHTS_H },
    glow: { data: decodeBase64(GLOW_B64), w: GLOW_W, h: GLOW_H },
    sky: profile(SKY_B64, BASE_W, LIGHTS_H),
    water: profile(WATER_B64, BASE_W, LIGHTS_H),
  };
  return cached;
}

/** Bilinear sample of a layer at normalised (u, v), clamped at the edges; returns 0..1. */
export function sampleLayer(l: Layer, u: number, v: number): number {
  let x = u * l.w - 0.5;
  let y = v * l.h - 0.5;
  if (x < 0) x = 0;
  else if (x > l.w - 1) x = l.w - 1;
  if (y < 0) y = 0;
  else if (y > l.h - 1) y = l.h - 1;
  const x0 = x | 0;
  const y0 = y | 0;
  const x1 = x0 + 1 < l.w ? x0 + 1 : x0;
  const y1 = y0 + 1 < l.h ? y0 + 1 : y0;
  const fx = x - x0;
  const fy = y - y0;
  const d = l.data;
  const a = d[y0 * l.w + x0] as number;
  const b = d[y0 * l.w + x1] as number;
  const c = d[y1 * l.w + x0] as number;
  const e = d[y1 * l.w + x1] as number;
  return (a + (b - a) * fx + (c - a) * fy + (a - b - c + e) * fx * fy) / 255;
}

/** Average of a layer over the cell footprint (taps x taps bilinear samples); returns 0..1. */
export function areaSample(
  l: Layer,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  taps: number,
): number {
  let sum = 0;
  for (let j = 0; j < taps; j++) {
    const v = v0 + ((v1 - v0) * (j + 0.5)) / taps;
    for (let i = 0; i < taps; i++) {
      sum += sampleLayer(l, u0 + ((u1 - u0) * (i + 0.5)) / taps, v);
    }
  }
  return sum / (taps * taps);
}

/** Linear sample of a per-column profile (0..1 of the width), clamped. */
export function profileAt(p: Float32Array, u: number): number {
  let x = u * p.length - 0.5;
  if (x < 0) x = 0;
  else if (x > p.length - 1) x = p.length - 1;
  const x0 = x | 0;
  const x1 = x0 + 1 < p.length ? x0 + 1 : x0;
  const f = x - x0;
  return (p[x0] as number) * (1 - f) + (p[x1] as number) * f;
}

/** The mip of the base layer whose texels are no coarser than one cell of a `cols`-wide grid. */
export function baseLevel(cols: number): number {
  const perCell = BASE_W / Math.max(1, cols);
  if (perCell >= 4) return 2;
  if (perCell >= 2) return 1;
  return 0;
}
