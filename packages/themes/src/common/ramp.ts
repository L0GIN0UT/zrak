/**
 * Glyph ramps by measured ink coverage. A theme keeps a `Float32Array` copy of the surface coverage
 * it built its lookups for; `coverageMatches` compares through `Math.fround`, so a host that hands
 * over a fresh double array every frame does not make the theme rebuild its tables every frame.
 */

/** True when `stored` already holds `coverage` (compared as 32-bit floats). */
export function coverageMatches(stored: Float32Array, coverage: readonly number[]): boolean {
  if (stored.length !== coverage.length) return false;
  for (let i = 0; i < coverage.length; i++) {
    if (stored[i] !== Math.fround(coverage[i] as number)) return false;
  }
  return true;
}

/** Throws when the surface ramp is unusable (fewer than two glyphs, characters and coverage disagree). */
export function checkRampShape(
  label: string,
  chars: readonly string[],
  coverage: readonly number[],
): void {
  if (coverage.length < 2) throw new Error(`${label} theme: the surface has no glyph coverage`);
  if (chars.length !== coverage.length) {
    throw new Error(
      `${label} theme: ${chars.length} characters but ${coverage.length} coverage values`,
    );
  }
}

/** Throws on a non-finite coverage value. */
export function checkCoverageFinite(label: string, coverage: readonly number[]): void {
  for (let i = 0; i < coverage.length; i++) {
    if (!Number.isFinite(coverage[i])) {
      throw new Error(`${label} theme: the coverage of glyph ${i} is not a finite number`);
    }
  }
}

/**
 * Fills `lut` so that entry `k` is the glyph of `list` whose coverage is nearest to `k / (lut.length - 1)`
 * of the densest one (ties go to the denser glyph), never the empty cell for `k > 0`. Returns the ramp
 * step (one glyph as a share of full brightness).
 */
export function buildRampLut(
  label: string,
  lut: Uint16Array,
  list: readonly string[],
  chars: readonly string[],
  coverage: readonly number[],
): number {
  const cand: number[] = [];
  for (const ch of list) {
    const index = chars.indexOf(ch);
    if (index > 0) cand.push(index);
  }
  if (cand.length < 2) {
    throw new Error(`${label} theme: the surface charset lacks the ramp glyphs`);
  }
  cand.sort((a, b) => (coverage[a] as number) - (coverage[b] as number) || a - b);
  const max = coverage[cand[cand.length - 1] as number] as number;
  const top = lut.length - 1;
  lut[0] = 0;
  let j = 0;
  for (let k = 1; k <= top; k++) {
    const goal = (k / top) * max;
    while (
      j < cand.length - 1 &&
      Math.abs((coverage[cand[j + 1] as number] as number) - goal) <=
        Math.abs((coverage[cand[j] as number] as number) - goal)
    ) {
      j++;
    }
    lut[k] = cand[j] as number;
  }
  return 1 / (cand.length - 1);
}
