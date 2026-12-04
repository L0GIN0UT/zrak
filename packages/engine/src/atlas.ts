import { buildRamp, uniqueGlyphs, type Ramp } from './ramp';

export interface FontSpec {
  /** CSS font-family value; quote names that contain spaces, e.g. '"JetBrains Mono"'. */
  family: string;
  weight?: number | string;
}

type Ctx2D = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
type Canvas2D = OffscreenCanvas | HTMLCanvasElement;

function create2D(width: number, height: number): { canvas: Canvas2D; ctx: Ctx2D } {
  const canvas: Canvas2D =
    typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(width, height)
      : Object.assign(document.createElement('canvas'), { width, height });
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2D canvas context is not available');
  return { canvas, ctx: ctx };
}

const fontString = (font: FontSpec, sizePx: number): string =>
  `${font.weight ?? 400} ${sizePx}px ${font.family}`;

const REFERENCE_SIZE = 64;

/**
 * Ink coverage (0..1 of the reference box) of each glyph, rasterised at a fixed
 * reference size so the ramp order does not change with window size.
 */
export function measureCoverage(glyphs: readonly string[], font: FontSpec): Float32Array {
  const boxW = Math.ceil(REFERENCE_SIZE * 1.2);
  const boxH = Math.ceil(REFERENCE_SIZE * 1.6);
  const { ctx } = create2D(boxW, boxH);
  ctx.font = fontString(font, REFERENCE_SIZE);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const out = new Float32Array(glyphs.length);
  glyphs.forEach((g, i) => {
    ctx.clearRect(0, 0, boxW, boxH);
    ctx.fillStyle = '#fff';
    ctx.fillText(g, boxW / 2, boxH / 2);
    const data = ctx.getImageData(0, 0, boxW, boxH).data;
    let sum = 0;
    for (let p = 3; p < data.length; p += 4) sum += data[p] ?? 0;
    out[i] = sum / 255 / (boxW * boxH);
  });
  return out;
}

/** Charset -> ramp ordered by measured coverage for the given font. */
export function createRamp(charset: string, font: FontSpec): Ramp {
  const glyphs = uniqueGlyphs(charset);
  return buildRamp(glyphs, measureCoverage(glyphs, font));
}

export interface Atlas {
  readonly canvas: Canvas2D;
  /** Tiles per row; tile i sits at column i % cols, row floor(i / cols). */
  readonly cols: number;
  readonly rows: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Rasterises every ramp glyph into a tile of exactly cellW x cellH device pixels
 * (coverage in the alpha channel). Sampled 1:1 by the shader, so glyphs stay crisp.
 */
export function createAtlas(
  ramp: Ramp,
  font: FontSpec,
  cellW: number,
  cellH: number,
  maxTextureSize: number,
): Atlas {
  const count = ramp.chars.length;
  const maxCols = Math.max(1, Math.floor(maxTextureSize / cellW));
  const cols = Math.min(count, Math.min(maxCols, Math.ceil(Math.sqrt(count * (cellH / cellW)))));
  const rows = Math.ceil(count / cols);
  const width = cols * cellW;
  const height = rows * cellH;
  if (height > maxTextureSize) throw new Error('Glyph atlas does not fit the GPU texture limit');

  const { canvas, ctx } = create2D(width, height);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#fff';

  // Fit the font to the cell: the advance of a monospace glyph must fit the cell width.
  ctx.font = fontString(font, 100);
  const advanceRatio = ctx.measureText('M').width / 100;
  const sizePx = Math.max(1, Math.floor(Math.min(cellW / (advanceRatio || 0.6), cellH * 0.9)));
  ctx.font = fontString(font, sizePx);
  const advance = ctx.measureText('M').width;
  const dx = Math.max(0, Math.floor((cellW - advance) / 2));

  ramp.chars.forEach((ch, i) => {
    if (i === 0) return; // slot 0 is the empty cell: stays transparent
    const tx = (i % cols) * cellW;
    const ty = Math.floor(i / cols) * cellH;
    ctx.save();
    ctx.beginPath();
    ctx.rect(tx, ty, cellW, cellH);
    ctx.clip();
    ctx.fillText(ch, tx + dx, ty + Math.round(cellH / 2));
    ctx.restore();
  });
  return { canvas, cols, rows, width, height };
}
