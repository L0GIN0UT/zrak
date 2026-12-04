import { buildRamp, uniqueGlyphs, type Ramp } from './ramp';

export interface FontSpec {
  /** CSS font-family value; quote names that contain spaces, e.g. '"JetBrains Mono"'. */
  family: string;
  weight?: number | string;
}

type Ctx2D = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
export type Canvas2D = OffscreenCanvas | HTMLCanvasElement;

function create2D(width: number, height: number): { canvas: Canvas2D; ctx: Ctx2D } {
  const canvas: Canvas2D =
    typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(width, height)
      : Object.assign(document.createElement('canvas'), { width, height });
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2D canvas context is not available');
  return { canvas, ctx: ctx };
}

export const fontString = (font: FontSpec, sizePx: number): string =>
  `${font.weight ?? 400} ${sizePx}px ${font.family}`;

function fontSet(): FontFaceSet | undefined {
  const g = globalThis as { document?: { fonts?: FontFaceSet }; fonts?: FontFaceSet };
  return g.document?.fonts ?? g.fonts;
}

/**
 * Loads the font for exactly this charset (`document.fonts.load(font, charset)`) and
 * throws if it is still not available. Call and await it before `createRenderer` or before
 * switching to a new charset.
 */
export async function loadFont(font: FontSpec, charset: string): Promise<void> {
  const fonts = fontSet();
  if (!fonts) return; // no font loading API (e.g. a headless test): nothing to wait for
  const spec = fontString(font, 16);
  await fonts.load(spec, charset);
  assertFontAvailable(font, charset);
}

const unquote = (family: string): string => family.trim().replace(/^["']|["']$/g, '');

/** First family of a CSS font-family list, unquoted and lower-cased. */
function primaryFamily(family: string): string {
  const first = family.split(',')[0] ?? family;
  return unquote(first).toLowerCase();
}

/** Numeric weights covered by a FontFace `weight` descriptor ('400', 'bold', '100 900'). */
function weightRange(descriptor: string): [number, number] {
  const parts = descriptor
    .trim()
    .split(/\s+/)
    .map((p) => (p === 'normal' ? 400 : p === 'bold' ? 700 : Number(p)))
    .filter((n) => Number.isFinite(n));
  const lo = parts[0] ?? 400;
  return [lo, parts[1] ?? lo];
}

/** True when a registered FontFace-like object serves `font`: same family, covering weight, loaded. */
export function faceMatches(
  face: { family: string; weight: string; status: string },
  font: FontSpec,
): boolean {
  if (face.status !== 'loaded') return false;
  if (unquote(face.family).toLowerCase() !== primaryFamily(font.family)) return false;
  const wanted = weightRange(String(font.weight ?? 400));
  const [lo, hi] = weightRange(face.weight);
  return wanted[0] >= lo && wanted[0] <= hi;
}

/**
 * Throws if the font is not loaded for the charset, instead of measuring a fallback font.
 * `document.fonts.check()` alone is true for a family that was never registered, so a loaded
 * FontFace with the same family and weight is required as well.
 */
export function assertFontAvailable(font: FontSpec, charset: string): void {
  const fonts = fontSet();
  if (!fonts) return;
  let registered = false;
  fonts.forEach((face) => {
    if (faceMatches(face, font)) registered = true;
  });
  if (!registered || !fonts.check(fontString(font, 16), charset)) {
    throw new Error(
      `Font ${font.family} ${font.weight ?? 400} is not loaded for the charset; await loadFont(font, charset) first`,
    );
  }
}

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
  /** Cell size the tiles were built for. */
  readonly cellW: number;
  readonly cellH: number;
}

/**
 * Rasterises every ramp glyph into a tile of exactly cellW x cellH device pixels
 * (coverage in the alpha channel). Sampled 1:1 by the shader, so glyphs stay crisp.
 * The font is sized so the union of all glyph ink boxes fits the cell, and that box is
 * centred in the cell, so tall glyphs such as | ( Q are never clipped.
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
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#fff';

  // Union of the ink boxes at a reference size (origin = left edge of the advance box).
  const MEASURE = 100;
  ctx.font = fontString(font, MEASURE);
  let left = 0;
  let right = 0;
  let ascent = 0;
  let descent = 0;
  for (let i = 1; i < count; i++) {
    const m = ctx.measureText(ramp.chars[i] ?? '');
    left = Math.max(left, m.actualBoundingBoxLeft);
    right = Math.max(right, m.actualBoundingBoxRight);
    ascent = Math.max(ascent, m.actualBoundingBoxAscent);
    descent = Math.max(descent, m.actualBoundingBoxDescent);
  }
  const inkW = Math.max(1e-3, left + right) / MEASURE;
  const inkH = Math.max(1e-3, ascent + descent) / MEASURE;
  const sizePx = Math.max(1, Math.min(cellW / inkW, cellH / inkH));
  ctx.font = fontString(font, sizePx);
  const k = sizePx / MEASURE;
  // Origin of the glyph so the union ink box is centred in the cell (integer pixels).
  const ox = Math.round((cellW - (left + right) * k) / 2 + left * k);
  const oy = Math.round((cellH - (ascent + descent) * k) / 2 + ascent * k);

  ramp.chars.forEach((ch, i) => {
    if (i === 0) return; // slot 0 is the empty cell: stays transparent
    const tx = (i % cols) * cellW;
    const ty = Math.floor(i / cols) * cellH;
    ctx.save();
    ctx.beginPath();
    ctx.rect(tx, ty, cellW, cellH);
    ctx.clip();
    ctx.fillText(ch, tx + ox, ty + oy);
    ctx.restore();
  });
  return { canvas, cols, rows, width, height, cellW, cellH };
}
