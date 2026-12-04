/** Cell/pixel coordinate maths. Everything is in integer device pixels so cells stay crisp. */

export interface GridLayout {
  /** Cell size in device pixels. */
  readonly cellW: number;
  readonly cellH: number;
  /** Top-left corner of the grid inside the canvas (letterbox offset). */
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
