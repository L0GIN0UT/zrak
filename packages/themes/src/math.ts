/** Small pure helpers shared by themes: seeded integer hash and easing. No clock, no randomness. */

export const TAU = Math.PI * 2;
export const INV255 = 1 / 255;

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Finite number or the fallback (inputs may be NaN or infinite). */
export const finiteOr = (v: number, fallback: number): number =>
  Number.isFinite(v) ? v : fallback;

export function smoothstep(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** 32-bit integer finaliser (Chris Wellons' "lowbias32"). */
export function mix32(x: number): number {
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}

/**
 * Hash of four integers (unsigned 32-bit result). By convention the arguments are
 * (x, y, seed, channel): the channel is a separate argument, never added to the seed, so two
 * seeds can never alias each other's channels.
 */
export function hash4(a: number, b: number, c: number, d: number): number {
  let h = mix32(a ^ 0x9e3779b9);
  h = mix32((h ^ Math.imul(b, 0x85ebca6b)) >>> 0);
  h = mix32((h ^ Math.imul(c, 0xc2b2ae35)) >>> 0);
  h = mix32((h ^ Math.imul(d, 0x27d4eb2f)) >>> 0);
  return h;
}

/** Hash mapped to [0, 1). */
export const unit = (h: number): number => h * 2.3283064365386963e-10;

/** Seeded uniform value in [0, 1) of four integers (see `hash4`). */
export const rand4 = (a: number, b: number, c: number, d: number): number =>
  unit(hash4(a, b, c, d));
