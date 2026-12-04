/**
 * Glyph ramp: pure functions that order a charset by measured ink coverage and
 * map a brightness value to a glyph index. Index 0 is always the empty cell.
 */

/** Indices of `coverage` sorted by ascending value; ties keep their original order. */
export function orderByCoverage(coverage: ArrayLike<number>): number[] {
  const order = Array.from({ length: coverage.length }, (_, i) => i);
  // Array.prototype.sort is stable (ES2019), the explicit index tiebreak documents the intent.
  order.sort((a, b) => (coverage[a] ?? 0) - (coverage[b] ?? 0) || a - b);
  return order;
}

/** Unique, visible code points of a charset, in first-seen order. Whitespace and controls are dropped. */
export function uniqueGlyphs(charset: string): string[] {
  const seen = new Set<string>();
  for (const ch of charset) {
    if (/[\s\p{Cc}]/u.test(ch)) continue;
    seen.add(ch);
  }
  return [...seen];
}

/** Number of entries in the brightness -> glyph lookup table (8-bit brightness). */
export const LUT_SIZE = 256;

export interface Ramp {
  /** Glyphs ordered sparse to dense; `chars[0]` is the empty cell (a space). */
  readonly chars: readonly string[];
  /** Ink coverage per glyph, parallel to `chars`, non-decreasing. */
  readonly coverage: Float32Array;
  /**
   * Brightness (0..255) -> ramp index, linear in ink coverage: entry k picks the glyph whose
   * coverage is nearest to `k / 255 * maxCoverage`. Entry 0 is the empty cell.
   */
  readonly lut: Uint16Array;
}

/**
 * Builds the brightness -> glyph LUT from per-glyph coverage (`coverage[0]` is the empty
 * cell, the rest ascending). Entry 0 is always the empty cell; every other entry is the
 * nearest glyph (ties go to the denser one) by coverage, never slot 0. Monotonic.
 */
export function buildGlyphLut(coverage: ArrayLike<number>, size = LUT_SIZE): Uint16Array {
  const lut = new Uint16Array(size);
  const n = coverage.length;
  if (n <= 1 || size < 2) return lut;
  const max = coverage[n - 1] ?? 0;
  let j = 1;
  for (let k = 1; k < size; k++) {
    const target = (k / (size - 1)) * max;
    while (
      j < n - 1 &&
      Math.abs((coverage[j + 1] ?? 0) - target) <= Math.abs((coverage[j] ?? 0) - target)
    ) {
      j++;
    }
    lut[k] = j;
  }
  return lut;
}

/**
 * Builds the ramp from candidate glyphs and their measured coverage.
 * Glyphs that leave no ink (coverage <= 0) are dropped; a space is always slot 0.
 */
export function buildRamp(glyphs: readonly string[], coverage: ArrayLike<number>): Ramp {
  if (glyphs.length !== coverage.length) {
    throw new Error('buildRamp: glyphs and coverage must have the same length');
  }
  const visible: number[] = [];
  for (let i = 0; i < glyphs.length; i++) {
    if ((coverage[i] ?? 0) > 0) visible.push(i);
  }
  const order = orderByCoverage(visible.map((i) => coverage[i] ?? 0));
  const chars: string[] = [' '];
  const cov = new Float32Array(visible.length + 1);
  order.forEach((o, slot) => {
    const src = visible[o] ?? 0;
    chars.push(glyphs[src] ?? ' ');
    cov[slot + 1] = coverage[src] ?? 0;
  });
  return { chars, coverage: cov, lut: buildGlyphLut(cov) };
}

/**
 * Brightness in [0, 1] -> ramp index through `lut`. 0 (and NaN, negatives) is the empty
 * cell, 1 (and above) the densest glyph. Allocation-free.
 */
export function lookupGlyph(lut: Uint16Array, brightness: number): number {
  if (!(brightness > 0)) return 0;
  const k = brightness >= 1 ? lut.length - 1 : Math.round(brightness * (lut.length - 1));
  return lut[k] ?? 0;
}
