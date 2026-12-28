/** Cell/pixel coordinate maths. Everything is in integer device pixels so cells stay crisp. */

export interface GridLayout {
  /** Cell size in device pixels. */
  readonly cellW: number;
  readonly cellH: number;
  /**
   * Top-left corner of the grid in canvas pixels: the letterbox offset, or below zero where the
   * grid is larger than the canvas and its edge falls outside it.
   */
  readonly originX: number;
  readonly originY: number;
  /** Total grid size in device pixels. */
  readonly width: number;
  readonly height: number;
}

/**
 * Largest integer cell size whose grid fits the canvas, with width:height close to
 * `cellAspect`; the grid is centred, the rest is letterbox. Never returns cells below 1x1.
 */
export function computeLayout(
  canvasW: number,
  canvasH: number,
  cols: number,
  rows: number,
  cellAspect = 2 / 3,
): GridLayout {
  let cellH = Math.max(1, Math.floor(Math.min(canvasH / rows, canvasW / (cols * cellAspect))));
  let cellW = Math.max(1, Math.round(cellH * cellAspect));
  while (cellH > 1 && (cols * cellW > canvasW || rows * cellH > canvasH)) {
    cellH--;
    cellW = Math.max(1, Math.round(cellH * cellAspect));
  }
  const width = cols * cellW;
  const height = rows * cellH;
  return {
    cellW,
    cellH,
    originX: Math.max(0, Math.floor((canvasW - width) / 2)),
    originY: Math.max(0, Math.floor((canvasH - height) / 2)),
    width,
    height,
  };
}

/**
 * Cells of a size the host chose (see [`fillSurface`]): the grid is centred on the canvas, and where
 * it is larger than the canvas its edges fall outside, the same amount on both sides.
 */
export function fixedLayout(
  canvasW: number,
  canvasH: number,
  cols: number,
  rows: number,
  cellW: number,
  cellH: number,
): GridLayout {
  const w = Math.max(1, Math.floor(cellW) || 1);
  const h = Math.max(1, Math.floor(cellH) || 1);
  const width = cols * w;
  const height = rows * h;
  return {
    cellW: w,
    cellH: h,
    originX: Math.floor((canvasW - width) / 2),
    originY: Math.floor((canvasH - height) / 2),
    width,
    height,
  };
}

/** A canvas and the cell size to draw a grid on it with, see [`fillSurface`]. */
export interface FillSurface {
  readonly width: number;
  readonly height: number;
  readonly cellW: number;
  readonly cellH: number;
}

/**
 * How a grid fills a box of `boxW` x `boxH` pixels edge to edge, whatever the box's shape: the
 * canvas to draw on (never larger than the box; the page stretches it over the box) and the size of
 * a cell on it.
 *
 * The cells as seen in the box may be up to `stretch` wider or narrower than `cellAspect` (0.13 =
 * 13 %). Within that the whole grid is shown: no bars and nothing cut off. A box whose shape is
 * farther off is filled all the same, with cells at that limit; the rows or columns that do not fit
 * are left outside, the same number on both sides.
 */
export function fillSurface(
  boxW: number,
  boxH: number,
  cols: number,
  rows: number,
  cellAspect = 2 / 3,
  stretch = 0,
): FillSurface {
  const w = Math.max(1, Math.floor(boxW));
  const h = Math.max(1, Math.floor(boxH));
  // The cell shape that shows exactly the whole grid, and the nearest one that is allowed.
  const whole = w / cols / (h / rows);
  const shown = Math.min(cellAspect * (1 + stretch), Math.max(cellAspect / (1 + stretch), whole));
  // What is seen with cells of that shape: everything, or fewer rows (a wide box) or columns.
  const seenCols = Math.min(cols, (cols * whole) / shown);
  const seenRows = Math.min(rows, (rows * shown) / whole);
  const cellW = Math.max(1, Math.floor(w / seenCols));
  const cellH = Math.max(1, Math.floor(h / seenRows));
  return {
    width: Math.min(w, Math.max(1, Math.round(seenCols * cellW))),
    height: Math.min(h, Math.max(1, Math.round(seenRows * cellH))),
    cellW,
    cellH,
  };
}

/**
 * Physical width / height of the grid as drawn: integer cells, so this differs from the
 * nominal `cols * cellAspect / rows` (by up to ~12 % at small sizes). Image fitting must use it.
 */
export function gridAspect(layout: GridLayout): number {
  return layout.width / layout.height;
}

/** Cell index (row-major) under a canvas pixel (origin top-left), or -1 outside the grid. */
export function pixelToCellIndex(
  layout: GridLayout,
  cols: number,
  rows: number,
  px: number,
  py: number,
): number {
  const lx = px - layout.originX;
  const ly = py - layout.originY;
  if (lx < 0 || ly < 0) return -1;
  const cx = Math.floor(lx / layout.cellW);
  const cy = Math.floor(ly / layout.cellH);
  if (cx >= cols || cy >= rows) return -1;
  return cy * cols + cx;
}

/** Top-left canvas pixel of a cell. */
export function cellOrigin(layout: GridLayout, col: number, row: number): { x: number; y: number } {
  return { x: layout.originX + col * layout.cellW, y: layout.originY + row * layout.cellH };
}
