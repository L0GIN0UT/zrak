import {
  EDGE_B64,
  IRIS_A,
  IRIS_B64,
  IRIS_R,
  OPEN_B64,
  SKIN_B64,
  SKIN_H,
  SKIN_W,
} from './assets.generated';

/** Decoded layers of the eye photo (see ASSETS.md). */
export interface PhotoAssets {
  /** "Xerox ink" picture of the skin around the eye, 0..255, `skinW` x `skinH`, row-major. */
  readonly skin: Uint8Array;
  readonly skinW: number;
  readonly skinH: number;
  /** One row (`skinW` texels) of bars that sampling above the picture repeats. */
  readonly edge: Uint8Array;
  /** Upper and lower lid margin per skin column, in design rows (0 gap = no opening). */
  readonly upper: Float32Array;
  readonly lower: Float32Array;
  /** The iris in polar form, 0..255: `irisR` rows (pupil rim .. limbus) x `irisA` angles (-pi..pi). */
  readonly iris: Uint8Array;
  readonly irisA: number;
  readonly irisR: number;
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

let cached: PhotoAssets | null = null;

/** The decoded layers, built on first use and shared (they are never written to). */
export function photoAssets(): PhotoAssets {
  if (cached) return cached;
  const open = decodeBase64(OPEN_B64);
  const upper = new Float32Array(SKIN_W);
  const lower = new Float32Array(SKIN_W);
  for (let u = 0; u < SKIN_W; u++) {
    upper[u] = ((open[2 * u] as number) | ((open[2 * u + 1] as number) << 8)) / 16;
    const k = 2 * (SKIN_W + u);
    lower[u] = ((open[k] as number) | ((open[k + 1] as number) << 8)) / 16;
  }
  cached = {
    skin: decodeBase64(SKIN_B64),
    skinW: SKIN_W,
    skinH: SKIN_H,
    edge: decodeBase64(EDGE_B64),
    upper,
    lower,
    iris: decodeBase64(IRIS_B64),
    irisA: IRIS_A,
    irisR: IRIS_R,
  };
  return cached;
}
