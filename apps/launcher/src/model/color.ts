/** `#rrggbb` text and the hue / saturation / value the colour picker works in. Pure. */
import type { RGB } from '@asci/engine';
import { parseHex, toHex } from '../ui/converter/style-model';

export interface Hsv {
  /** Degrees, 0..360. */
  h: number;
  /** 0..1. */
  s: number;
  /** 0..1. */
  v: number;
}

/** `#rgb` or `#rrggbb` (the `#` optional) as lower-case `#rrggbb`; null for anything else. */
export function normalizeHex(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  if (!/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.test(text.trim())) return null;
  return toHex(parseHex(text));
}

export function hexToHsv(hex: string): Hsv {
  const [r, g, b] = parseHex(hex).map((c) => c / 255) as [number, number, number];
  const v = Math.max(r, g, b);
  const c = v - Math.min(r, g, b);
  let h = 0;
  if (c > 0) {
    if (v === r) h = ((g - b) / c + 6) % 6;
    else if (v === g) h = (b - r) / c + 2;
    else h = (r - g) / c + 4;
  }
  return { h: h * 60, s: v > 0 ? c / v : 0, v };
}

export function hsvToHex({ h, s, v }: Hsv): string {
  const channel = (n: number): number => {
    const k = (n + h / 60) % 6;
    return 255 * (v - v * s * Math.max(0, Math.min(1, k, 4 - k)));
  };
  return toHex([channel(5), channel(3), channel(1)] as RGB);
}

/** WCAG contrast ratio of two colours, 1..21. */
export function contrast(a: string, b: string): number {
  const luminance = (hex: string): number => {
    const [r, g, bl] = parseHex(hex).map((c) => {
      const x = c / 255;
      return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [lo, hi] = [luminance(a), luminance(b)].sort((x, y) => x - y) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
