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

export interface Ramp {
  /** Glyphs ordered sparse to dense; `chars[0]` is the empty cell (a space). */
  readonly chars: readonly string[];
  /** Ink coverage per glyph, parallel to `chars`, non-decreasing. */
  readonly coverage: Float32Array;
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
  return { chars, coverage: cov };
}

/**
 * Maps brightness in [0, 1] to a ramp index: 0 (and NaN, negatives) is the empty
 * cell, 1 (and above) is the densest glyph, values in between are rounded linearly.
 */
export function brightnessToGlyphIndex(brightness: number, glyphCount: number): number {
  if (glyphCount <= 1 || !(brightness > 0)) return 0;
  if (brightness >= 1) return glyphCount - 1;
  return Math.round(brightness * (glyphCount - 1));
}
