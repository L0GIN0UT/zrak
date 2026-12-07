/**
 * One colour that stands for a picture: the most present vivid hue, made bright and saturated
 * enough to work as an accent. Used for the Windows accent colour of a running wallpaper.
 */

export type Rgb = readonly [number, number, number];

/** A picture without colour (a monochrome theme) gets this calm grey. */
export const NEUTRAL_ACCENT: Rgb = [118, 118, 118];

const HUE_BINS = 12;
/** Pixels darker than this say nothing about the colour of the picture. */
const MIN_VALUE = 0.12;
/** Below this share of colourful weight the picture counts as colourless. */
const MIN_COLOUR = 0.004;
/** The accent's brightest channel is kept inside this range, its saturation above the floor. */
const MIN_PEAK = 160;
const MAX_PEAK = 225;
const MIN_SATURATION = 0.5;

function hueBin(r: number, g: number, b: number, max: number, min: number): number {
  const d = max - min;
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return Math.min(HUE_BINS - 1, Math.floor((h / 6) * HUE_BINS));
}

/** Brightens and saturates a colour into the accent range. Pure. */
export function tuneAccent(rgb: Rgb): Rgb {
  const max = Math.max(rgb[0], rgb[1], rgb[2]);
  const min = Math.min(rgb[0], rgb[1], rgb[2]);
  if (max <= 0) return NEUTRAL_ACCENT;
  const sat = (max - min) / max;
  // Pull the lower channels away from the top one until the colour is saturated enough.
  const spread = sat > 0 && sat < MIN_SATURATION ? Math.min(2.5, MIN_SATURATION / sat) : 1;
  const peak = Math.min(MAX_PEAK, Math.max(MIN_PEAK, max));
  const k = peak / max;
  const tune = (c: number): number =>
    Math.round(Math.min(255, Math.max(0, (max - (max - c) * spread) * k)));
  return [tune(rgb[0]), tune(rgb[1]), tune(rgb[2])];
}

/**
 * The accent of a picture given as RGBA bytes (alpha ignored). Pixels vote for their hue with a
 * weight that grows with brightness and saturation; the winning hue's mean colour is tuned. Pure.
 */
export function accentFromPixels(data: ArrayLike<number>): Rgb {
  const weight = new Float64Array(HUE_BINS);
  const sum = new Float64Array(HUE_BINS * 3);
  let total = 0;
  const pixels = Math.floor(data.length / 4);
  for (let i = 0; i < pixels; i++) {
    const r = data[i * 4] as number;
    const g = data[i * 4 + 1] as number;
    const b = data[i * 4 + 2] as number;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    if (max / 255 < MIN_VALUE || max === min) continue;
    const sat = (max - min) / max;
    const w = (max / 255) * sat * sat;
    const bin = hueBin(r, g, b, max, min);
    weight[bin] = (weight[bin] as number) + w;
    sum[bin * 3] = (sum[bin * 3] as number) + r * w;
    sum[bin * 3 + 1] = (sum[bin * 3 + 1] as number) + g * w;
    sum[bin * 3 + 2] = (sum[bin * 3 + 2] as number) + b * w;
    total += w;
  }
  if (pixels === 0 || total / pixels < MIN_COLOUR) return NEUTRAL_ACCENT;
  // A hue that straddles two bins must not lose to a narrower one: neighbours count half.
  let best = 0;
  let bestScore = -1;
  for (let i = 0; i < HUE_BINS; i++) {
    const left = weight[(i + HUE_BINS - 1) % HUE_BINS] as number;
    const right = weight[(i + 1) % HUE_BINS] as number;
    const score = (weight[i] as number) + (left + right) / 2;
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  }
  const w = weight[best] as number;
  if (!(w > 0)) return NEUTRAL_ACCENT;
  return tuneAccent([
    (sum[best * 3] as number) / w,
    (sum[best * 3 + 1] as number) / w,
    (sum[best * 3 + 2] as number) / w,
  ]);
}
