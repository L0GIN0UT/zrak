/** Source-to-grid fitting maths (pure). */

export type FitMode = 'cover' | 'contain';

export interface SourceRect {
  /** Source UV (0..1, top-left origin) at the grid's top-left corner. */
  readonly u0: number;
  readonly v0: number;
  /** Source UV extent covered by the whole grid. > 1 means letterbox (contain). */
  readonly du: number;
  readonly dv: number;
}

/**
 * Maps the grid's [0,1]^2 onto source UV: `uv = (u0, v0) + gridUV * (du, dv)`.
 * `gridAspect` is the grid's physical width / height (cols * cellAspect / rows).
 * `cover` crops the source to fill the grid; `contain` shows all of it, and cells that map
 * outside [0,1] are letterbox (empty).
 */
export function fitSourceRect(
  srcW: number,
  srcH: number,
  gridAspect: number,
  mode: FitMode,
): SourceRect {
  if (!(srcW > 0) || !(srcH > 0) || !(gridAspect > 0)) {
    throw new Error('fitSourceRect: sizes and aspect must be positive');
  }
  const s = srcW / srcH;
  let du = 1;
  let dv = 1;
  const srcWider = s > gridAspect;
  if (mode === 'cover') {
    if (srcWider) du = gridAspect / s;
    else dv = s / gridAspect;
  } else if (srcWider) {
    dv = s / gridAspect;
  } else {
    du = gridAspect / s;
  }
  return { u0: (1 - du) / 2, v0: (1 - dv) / 2, du, dv };
}

/**
 * Mip level at which a trilinear tap covers 1/`taps` of a cell, so `taps` x `taps` taps give
 * an area average of the cell footprint. Clamped to [0, maxLevel].
 */
export function sourceLod(
  srcW: number,
  srcH: number,
  rect: SourceRect,
  cols: number,
  rows: number,
  taps: number,
): number {
  const cw = (rect.du * srcW) / cols;
  const ch = (rect.dv * srcH) / rows;
  const lod = Math.log2(Math.max(1, Math.max(cw, ch) / taps));
  const maxLevel = Math.floor(Math.log2(Math.max(srcW, srcH)));
  return Math.min(Math.max(lod, 0), maxLevel);
}
