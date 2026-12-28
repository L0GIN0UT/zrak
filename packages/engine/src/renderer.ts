import { flipRowsInPlace, resampleCells } from './cellops';
import {
  DEFAULT_EFFECTS,
  ROW_TABLE_STRIDE,
  effectsActive,
  fillRowTable,
  mergeEffectsInto,
  splitBluePixels,
  splitPixels,
  splitRedPixels,
  type Effects,
  type MutableEffects,
} from './effects';
import { assertFontAvailable, createAtlas, createRamp, type Atlas, type FontSpec } from './atlas';
import { fitSourceRect, sourceLod, type FitMode } from './fit';
import { computeLayout, fixedLayout, gridAspect, type GridLayout } from './layout';
import { LUT_SIZE, type Ramp } from './ramp';
import {
  CONVERT_SHADER,
  CONVERT_TAPS,
  FRAGMENT_SHADER,
  FRAGMENT_SHADER_ALPHA,
  FRAGMENT_SHADER_FX,
  PREMULTIPLY_SHADER,
  VERTEX_SHADER,
} from './shaders';
import {
  checkRawFrame,
  defaultOpaque,
  isRawFrame,
  readFrameSize,
  resolveOutput,
  type FrameSource,
  type OutputSpec,
  type ResolvedOutput,
  type SourceOptions,
} from './source';
import { MAX_PALETTE_STOPS, normalizeStyle, type Style } from './style';

export interface RendererOptions {
  cols: number;
  rows: number;
  /**
   * Fallback charset when `style.charset` is not given (ordering by ink coverage is
   * automatic). `style.charset` wins when both are set. Default: the `symbols` charset.
   */
  charset?: string;
  font: FontSpec;
  /** Cell width / height, default 2/3 (a 168x74 grid is about 3:2). Must be finite and > 0. */
  cellAspect?: number;
  /** Initial style (clamped); `charset` above is the base charset. */
  style?: Partial<Style>;
  /** How a source image fills the grid, default 'cover'. */
  fit?: FitMode;
  /** Start in output mode, see `Renderer.setOutput`. */
  output?: OutputSpec;
  /** The WebGL context was lost; drawing is a no-op until it is restored. */
  onContextLost?: () => void;
  /** The context was restored and all GPU state rebuilt; the next draw() shows the image. */
  onContextRestored?: () => void;
  /**
   * A failure that happens outside a call the host made: rebuilding the GPU state after a
   * context restore failed (the renderer stays `lost`), the glyph atlas could not be built for
   * the current layout, or the source could not be uploaded (e.g. a video grew past the texture
   * limit). Each failure is reported once and latched: drawing does not retry (and does not
   * throw) until the next layout, font, charset or source change. Without a handler the first
   * atlas or source failure is thrown from `draw()` instead, and a failed context restore is
   * logged with `console.error` (there is no caller to throw to).
   */
  onError?: (err: unknown) => void;
}

/** CPU-side cell grid, row-major, written by the caller and uploaded on every draw(). */
export interface CellGrid {
  readonly cols: number;
  readonly rows: number;
  /** Ramp index per cell; 0 is an empty cell. */
  readonly glyphs: Uint16Array;
  /** RGB per cell, 3 bytes each. */
  readonly colors: Uint8Array;
}

export interface Renderer {
  /**
   * Procedural-scene producer: used while no source is set. `setGrid` replaces this object (and
   * its arrays), so re-read it after a grid change instead of caching it.
   */
  readonly cells: CellGrid;
  /** Current ramp (changes when the style's charset changes). */
  readonly ramp: Ramp;
  readonly layout: GridLayout;
  /** Current style; a frozen snapshot, replaced (never mutated) by `setStyle`. */
  readonly style: Style;
  /** Current font (family and weight). */
  readonly font: FontSpec;
  /**
   * Current effects: a live read-only view, updated in place by `setEffects` (so the per-frame
   * path allocates nothing). Copy the fields if you need to keep a value.
   */
  readonly effects: Effects;
  /** True while the WebGL context is lost. */
  readonly lost: boolean;
  /** The fixed-size output set by `setOutput` (frozen), or null while drawing to the canvas. */
  readonly output: ResolvedOutput | null;
  /**
   * Produces the cell grid (GPU convert pass when a source is set and changed, otherwise
   * the CPU `cells`) and draws one frame at `time` seconds (default 0; the renderer has no
   * clock). The same inputs and time give identical pixels. Allocation-free; no-op while the
   * context is lost.
   */
  draw(time?: number): void;
  /**
   * Merges a (clamped) effects patch in place; takes effect on the next draw. Effects act on the
   * final raster only: the cell grid (`readCells`) is never affected. With every level at 0 the
   * plain raster shader runs. The effects program is built on the first draw that needs it; if
   * that fails it is reported once through `onError` (thrown from `draw()` without a handler)
   * and drawing continues on the plain path.
   */
  setEffects(patch: Partial<Effects>): void;
  /**
   * Changes the grid size at runtime. Validates against the GPU limits and the glyph atlas for
   * the new cell size before touching anything (throws and keeps the old grid otherwise), keeps
   * source, style and effects, and redraws at once so no black frame is shown. `cells` becomes a
   * new object with new arrays (procedural content is resampled nearest-neighbour into it).
   */
  setGrid(cols: number, rows: number): void;
  /**
   * RGBA8 of the drawing buffer, rows top to bottom (`width * height * 4` bytes, alpha 255).
   * Must be called right after `draw()` in the same task: the drawing buffer is not preserved
   * across tasks, so a later call reads cleared pixels. Reuses `target`, which must be exactly
   * `width * height * 4` bytes (otherwise this throws); without a target it allocates. Throws
   * while the context is lost.
   */
  readPixels(target?: Uint8Array): Uint8Array;
  /**
   * `readPixels` into a caller-owned buffer of exactly `width * height * 4` bytes (the 8 MB of a
   * 1080p frame is reused by the export loop). Returns `target`.
   */
  readPixelsInto(target: Uint8Array): Uint8Array;
  /**
   * Export path: with a spec, `draw()` renders into an internal RGBA8 target of EXACTLY
   * `width x height` pixels instead of the canvas, whatever the canvas CSS size or
   * devicePixelRatio is (nothing is shown on the canvas); the integer-cell grid is laid out and
   * letterboxed inside that size as usual, and `readPixels` reads that target. With `alpha` the
   * target is transparent straight-alpha RGBA (see OutputSpec). `null` returns to the canvas.
   * The same renderer state at the same size gives the same bytes as the canvas path (opaque mode).
   * Validated and allocated before anything changes: on failure this throws and keeps the old
   * output. Switching sizes rebuilds the glyph atlas when the cell size changes, so use one
   * renderer per output size for a long export instead of alternating.
   */
  setOutput(spec: OutputSpec | null): void;
  /**
   * The cell grid the last `draw()` rasterised, row-major top to bottom: `glyphs` per cell and
   * `colors` as RGB triplets. Copies for the CPU producer, a framebuffer readback for a source.
   * Effects do not change it. Allocates the result.
   */
  readCells(): { glyphs: Uint16Array; colors: Uint8Array };
  /**
   * Sets the drawing buffer size in device pixels (defaults to the canvas' current size)
   * and redraws immediately, so the cleared buffer is never presented.
   *
   * `cells` fixes the cell size in pixels (see `fillSurface`): the grid is centred and may reach
   * past the canvas. It stays fixed until `null` is passed, which returns to the largest cells
   * that fit with a letterbox. Left out, the current way stays.
   */
  resize(
    width?: number,
    height?: number,
    cells?: { readonly cellW: number; readonly cellH: number } | null,
  ): void;
  /**
   * Merges a (clamped) style patch; takes effect on the next draw without rebuilding GL objects.
   * A new charset rebuilds ramp and atlas first and commits only on success: on failure the
   * previous state is kept and this throws.
   */
  setStyle(patch: Partial<Style>): void;
  /**
   * Switches family/weight (the font must be loaded, see `loadFont`). Atomic like a charset
   * change: ramp and atlas are rebuilt for the new font, or the old font is kept and this throws.
   */
  setFont(font: FontSpec): void;
  /**
   * Uses `source` (image, bitmap, video element, VideoFrame, canvas or a raw RGBA `RawFrame`) as
   * the cell producer; null returns to `cells`. `options.opaque` selects the fast path.
   * Throws synchronously for a closed ImageBitmap or a source larger than the GPU texture limit.
   *
   * Alpha: the source is read as STRAIGHT (non-premultiplied) alpha in sRGB and premultiplied
   * in linear light on the GPU. The `UNPACK_*` pixel-store flags are ignored for ImageBitmap,
   * so a bitmap must be created with `createImageBitmap(src, { premultiplyAlpha: 'none' })`;
   * a premultiplied bitmap would be darkened twice at soft edges. Leave its
   * `colorSpaceConversion` at the default so wide-gamut photos are converted to sRGB.
   * Fully transparent areas become empty cells.
   */
  setSource(source: FrameSource | null, options?: SourceOptions): void;
  /**
   * Marks the source as changed (a new video frame, a redrawn canvas, a refilled raw buffer);
   * re-uploaded on the next draw. With `next` the source object is replaced by another frame of the
   * same kind (a new VideoFrame or ImageBitmap, a new raw buffer) and `setSource`'s opaque hint is
   * kept. The GPU textures are reused as long as the size is unchanged (no reallocation).
   */
  updateSource(next?: FrameSource): void;
  setFit(mode: FitMode): void;
  /** Releases every GL resource owned by the renderer. */
  dispose(): void;
}

interface Program {
  readonly program: WebGLProgram;
  readonly u: Readonly<Record<string, WebGLUniformLocation>>;
}

/** Effects program and its per-row table texture; built lazily on the first effect draw. */
interface FxGpu {
  readonly program: Program;
  /** Transparent-output program, built on the first alpha draw. */
  alpha: Program | null;
  rowsTex: WebGLTexture;
}

/** Internal render target of the output mode. */
interface OutGpu {
  readonly fbo: WebGLFramebuffer;
  readonly rb: WebGLRenderbuffer;
  readonly width: number;
  readonly height: number;
}

interface Gpu {
  readonly vao: WebGLVertexArrayObject;
  readonly raster: Program;
  fx: FxGpu | null;
  readonly convert: Program;
  readonly fbo: WebGLFramebuffer;
  glyphTex: WebGLTexture;
  colorTex: WebGLTexture;
  readonly lutTex: WebGLTexture;
  readonly atlasTex: WebGLTexture;
  readonly premul: Program;
  readonly srcFbo: WebGLFramebuffer;
  readonly maxTexture: number;
  out: OutGpu | null;
  /** Straight-alpha upload target, single level. */
  rawTex: WebGLTexture | null;
  /** Premultiplied linear data with mips: what the convert pass samples. */
  srcTex: WebGLTexture | null;
  srcW: number;
  srcH: number;
  free(): void;
}

const RASTER_UNIFORMS = [
  'uGlyphs',
  'uColors',
  'uAtlas',
  'uViewport',
  'uOrigin',
  'uCell',
  'uGrid',
  'uAtlasCols',
  'uGlyphCount',
  'uBackground',
] as const;

const RASTER_FX_UNIFORMS = [...RASTER_UNIFORMS, 'uRows', 'uSplitRed', 'uSplitBlue'] as const;

const ALPHA_UNIFORMS = RASTER_FX_UNIFORMS.filter((n) => n !== 'uBackground');

const CONVERT_UNIFORMS = [
  'uSrc',
  'uLut',
  'uGrid',
  'uSrcOrigin',
  'uSrcSpan',
  'uLod',
  'uGain',
  'uContrast',
  'uInvGamma',
  'uThreshold',
  'uDetail',
  'uShoulder',
  'uDither',
  'uRampStep',
  'uColorBy',
  'uInvert',
  'uColorMode',
  'uPalColor',
  'uPalAt',
  'uPalCount',
  'uPalBlend',
  'uHue',
  'uSaturation',
] as const;

// Texture units: 0 glyphs, 1 colours, 2 atlas (raster); 3 source, 4 LUT (convert); 5 raw upload;
// 6 per-row effect table (effects raster).
const UNIT_SRC = 3;
const UNIT_LUT = 4;
const UNIT_RAW = 5;
const UNIT_ROWS = 6;

/** Reads and clears every pending GL error; returns the first one (NO_ERROR when none). */
function drainErrors(gl: WebGL2RenderingContext): number {
  let first: number = gl.NO_ERROR;
  for (let i = 0; i < 32; i++) {
    const e = gl.getError();
    if (e === gl.NO_ERROR) break;
    if (first === gl.NO_ERROR) first = e;
  }
  return first;
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Could not create shader');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!(gl.getShaderParameter(shader, gl.COMPILE_STATUS) as boolean)) {
    const log = gl.getShaderInfoLog(shader) ?? '';
    gl.deleteShader(shader);
    throw new Error(`Shader compile failed: ${log}`);
  }
  return shader;
}

function sizeMessage(w: number, h: number, max: number): string {
  return `Source ${w}x${h} exceeds the GPU texture limit of ${max}px; downscale it first`;
}

export function createRenderer(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  options: RendererOptions,
): Renderer {
  let { cols, rows } = options;
  let font: FontSpec = Object.freeze({ ...options.font });
  const cellAspect = options.cellAspect ?? 2 / 3;
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1) {
    throw new Error('cols and rows must be positive integers');
  }
  if (!Number.isFinite(cellAspect) || cellAspect <= 0) {
    throw new Error('cellAspect must be a finite number > 0');
  }

  const context = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: false,
    preserveDrawingBuffer: false,
    powerPreference: 'high-performance',
  });
  if (!context) throw new Error('WebGL2 is not available');
  const gl: WebGL2RenderingContext = context;

  const gridLimit = ((): number => {
    const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    const maxView = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array;
    return Math.min(maxTex, maxView[0] ?? maxTex, maxView[1] ?? maxTex);
  })();
  const checkGrid = (c: number, r: number): void => {
    if (!Number.isInteger(c) || !Number.isInteger(r) || c < 1 || r < 1) {
      throw new Error('cols and rows must be positive integers');
    }
    if (c > gridLimit || r > gridLimit) {
      throw new Error(`Grid ${c}x${r} exceeds the GPU limit of ${gridLimit} cells per side`);
    }
  };
  checkGrid(cols, rows);
  const outputLimit = Math.min(gridLimit, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number);
  let output: ResolvedOutput | null = options.output
    ? resolveOutput(options.output, outputLimit)
    : null;
  /** Drawing surface size: the output target, else the canvas drawing buffer. */
  const surfaceW = (): number =>
    output ? output.width : lost ? canvas.width : gl.drawingBufferWidth;
  const surfaceH = (): number =>
    output ? output.height : lost ? canvas.height : gl.drawingBufferHeight;

  // style.charset is explicit and wins; options.charset is only the fallback.
  const initial = normalizeStyle({
    ...options.style,
    ...(options.style?.charset === undefined && options.charset !== undefined
      ? { charset: options.charset }
      : {}),
  });
  let style = initial;
  assertFontAvailable(font, style.charset);
  let ramp = createRamp(style.charset, font);
  if (ramp.chars.length > 0xffff) throw new Error('Charset is too large (max 65535 glyphs)');

  let cells: CellGrid = {
    cols,
    rows,
    glyphs: new Uint16Array(cols * rows),
    colors: new Uint8Array(cols * rows * 3),
  };
  // RGBA staging for the CPU colours (RGB8 is not a safe texture format for render targets).
  let rgba = new Uint8Array(cols * rows * 4).fill(255);
  const effects: MutableEffects = { ...DEFAULT_EFFECTS };
  // Per cell row: tear shift (cells) and scan gain, uploaded to the effects program's table.
  let rowTable = new Float32Array(rows * ROW_TABLE_STRIDE);
  let rowsNeutral = false; // the GPU table already holds the neutral values (shift 0, gain 1)
  let lastTime = 0; // time of the last draw(), reused by redraws the renderer triggers itself
  let cellScratch: { u32: Uint32Array; u8: Uint8Array } | null = null;
  const palColor = new Float32Array(MAX_PALETTE_STOPS * 3);
  const palAt = new Float32Array(MAX_PALETTE_STOPS);
  const srcSize = { w: 0, h: 0 };
  const zeroU32 = new Uint32Array(4);
  const blackF32 = new Float32Array([0, 0, 0, 1]);

  let fit: FitMode = options.fit ?? 'cover';
  let source: FrameSource | null = null;
  let opaque = false; // the source promises alpha 255: straight into the mip chain
  let faultW = 0; // size of the source whose upload failed (updateSource(next) retries on a change)
  let faultH = 0;
  /** The cell size the host fixed with `resize`; null = the largest cells that fit. */
  let fixedCells: { readonly cellW: number; readonly cellH: number } | null = null;
  const place = (w: number, h: number, c: number, r: number): GridLayout =>
    fixedCells
      ? fixedLayout(w, h, c, r, fixedCells.cellW, fixedCells.cellH)
      : computeLayout(w, h, c, r, cellAspect);
  let layout = place(
    output ? output.width : canvas.width,
    output ? output.height : canvas.height,
    cols,
    rows,
  );
  let atlas!: Atlas; // built right after the first build(), never null afterwards
  let gpu: Gpu | null = null;
  let lost = false;
  let disposed = false;
  // Dirty flags: GL work happens lazily inside draw().
  let maxTexture = 0; // GPU texture size limit, known after the first build()
  let atlasUploaded = false; // current atlas/LUT/glyph count are on the GPU
  let lutDirty = true;
  let layoutDirty = true;
  let uniformsDirty = true; // convert-pass uniforms (style, fit, source size)
  let srcDirty = false; // source pixels must be re-uploaded
  let convertDirty = true; // the convert pass must run
  let cellsBlank = false; // the cell textures were cleared because the source is not uploadable
  let lastAspect = Number.NaN; // grid aspect the convert uniforms were computed for
  // Failure latches (see RendererOptions.onError): set when reported, cleared by clearFaults().
  let atlasFault = false;
  let srcFault = false;
  let fxFault = false; // the effects program failed to build: reported once, plain path from then on
  let alphaFault = false; // the transparent-output program failed to build
  let outFault = false; // the output target could not be allocated

  // --- GL object construction -------------------------------------------------
  function build(): Gpu {
    const made: Array<() => void> = [];
    const cellTex: WebGLTexture[] = [];
    try {
      const track = <T extends object>(obj: T | null, del: (o: T) => void, what: string): T => {
        if (!obj) throw new Error(`Could not create ${what}`);
        made.push(() => del(obj));
        return obj;
      };

      const link = (fsSource: string, names: readonly string[]): Program => {
        const p = linkProgram(fsSource, names);
        made.push(() => gl.deleteProgram(p.program));
        return p;
      };

      // Cell textures are replaced by setGrid, so they are NOT in `made`: free() deletes the
      // current ones, and a failed build deletes whatever was created so far.
      const texture = (own: boolean): WebGLTexture => {
        const tex = gl.createTexture();
        if (!tex) throw new Error('Could not create texture');
        if (own) made.push(() => gl.deleteTexture(tex));
        else cellTex.push(tex);
        bindTexParams(tex);
        return tex;
      };

      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.disable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST);

      const raster = link(FRAGMENT_SHADER, RASTER_UNIFORMS);
      const convert = link(CONVERT_SHADER, CONVERT_UNIFORMS);
      const premul = link(PREMULTIPLY_SHADER, ['uRaw']);
      const srcFbo = track(gl.createFramebuffer(), (f) => gl.deleteFramebuffer(f), 'framebuffer');
      const vao = track(gl.createVertexArray(), (v) => gl.deleteVertexArray(v), 'vertex array');

      // The cell texture pair: both producers write it, the raster pass reads it.
      gl.activeTexture(gl.TEXTURE0);
      const glyphTex = texture(false);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R16UI, cols, rows);
      gl.activeTexture(gl.TEXTURE1);
      const colorTex = texture(false);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, cols, rows);
      gl.activeTexture(gl.TEXTURE2);
      const atlasTex = texture(true);
      gl.activeTexture(gl.TEXTURE0 + UNIT_LUT);
      const lutTex = texture(true);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R16UI, LUT_SIZE, 1);

      const fbo = track(gl.createFramebuffer(), (f) => gl.deleteFramebuffer(f), 'framebuffer');
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, glyphTex, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, colorTex, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (status !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error(`Cell render target is incomplete (0x${status.toString(16)})`);
      }

      initRasterUniforms(raster);
      gl.useProgram(premul.program);
      gl.uniform1i(premul.u.uRaw as WebGLUniformLocation, UNIT_RAW);
      gl.useProgram(convert.program);
      gl.uniform1i(convert.u.uSrc as WebGLUniformLocation, UNIT_SRC);
      gl.uniform1i(convert.u.uLut as WebGLUniformLocation, UNIT_LUT);
      gl.uniform2i(convert.u.uGrid as WebGLUniformLocation, cols, rows);

      const result: Gpu = {
        vao,
        raster,
        fx: null,
        convert,
        fbo,
        glyphTex,
        colorTex,
        lutTex,
        atlasTex,
        premul,
        srcFbo,
        maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
        out: null,
        rawTex: null,
        srcTex: null,
        srcW: 0,
        srcH: 0,
        free() {
          dropSource(result);
          freeOut(result);
          if (result.fx) gl.deleteTexture(result.fx.rowsTex);
          if (result.fx) gl.deleteProgram(result.fx.program.program);
          if (result.fx?.alpha) gl.deleteProgram(result.fx.alpha.program);
          result.fx = null;
          gl.deleteTexture(result.glyphTex); // the current pair, not the originals
          gl.deleteTexture(result.colorTex);
          for (let i = made.length - 1; i >= 0; i--) made[i]?.();
          made.length = 0;
        },
      };
      return result;
    } catch (err) {
      for (let i = made.length - 1; i >= 0; i--) made[i]?.();
      for (const t of cellTex) gl.deleteTexture(t);
      throw err;
    }
  }

  function bindTexParams(tex: WebGLTexture): void {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    // Integer texelFetch only: filtering is irrelevant, NEAREST is required for R16UI and RG32F.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  /** Compiles and links a program with the shared vertex shader; the caller owns the program. */
  function linkProgram(fsSource: string, names: readonly string[]): Program {
    const vs = compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    let fs: WebGLShader | null = null;
    let program: WebGLProgram | null = null;
    try {
      fs = compile(gl, gl.FRAGMENT_SHADER, fsSource);
      program = gl.createProgram();
      if (!program) throw new Error('Could not create program');
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.linkProgram(program);
      if (!(gl.getProgramParameter(program, gl.LINK_STATUS) as boolean)) {
        throw new Error(`Program link failed: ${gl.getProgramInfoLog(program) ?? ''}`);
      }
      const u: Record<string, WebGLUniformLocation> = {};
      for (const n of names) {
        const l = gl.getUniformLocation(program, n);
        if (!l) throw new Error(`Missing uniform ${n}`);
        u[n] = l;
      }
      return { program, u };
    } catch (err) {
      if (program) gl.deleteProgram(program);
      throw err;
    } finally {
      gl.deleteShader(vs); // shaders are no longer needed once linked
      if (fs) gl.deleteShader(fs);
    }
  }

  /** Sampler bindings and grid size shared by both raster programs. */
  function initRasterUniforms(rp: Program): void {
    gl.useProgram(rp.program);
    gl.uniform1i(rp.u.uGlyphs as WebGLUniformLocation, 0);
    gl.uniform1i(rp.u.uColors as WebGLUniformLocation, 1);
    gl.uniform1i(rp.u.uAtlas as WebGLUniformLocation, 2);
    gl.uniform2i(rp.u.uGrid as WebGLUniformLocation, cols, rows);
  }

  /** Allocates the 1 x rows RG32F row table (the caller deletes it on failure). */
  function createRowsTexture(n: number): WebGLTexture {
    const tex = gl.createTexture();
    if (!tex) throw new Error('Could not create texture');
    gl.activeTexture(gl.TEXTURE0 + UNIT_ROWS);
    bindTexParams(tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RG32F, 1, n);
    return tex;
  }

  /**
   * Builds the effects program and row table on first use. On failure it latches (fxFault),
   * reports once and returns null so the caller draws the plain path.
   */
  function ensureFx(g: Gpu): FxGpu | null {
    if (g.fx) return g.fx;
    if (fxFault) return null;
    let program: Program | null = null;
    let rowsTex: WebGLTexture | null = null;
    try {
      drainErrors(gl);
      program = linkProgram(FRAGMENT_SHADER_FX, RASTER_FX_UNIFORMS);
      rowsTex = createRowsTexture(rows);
      const err = drainErrors(gl);
      if (err !== gl.NO_ERROR)
        throw new Error(`Could not allocate the effects table (0x${err.toString(16)})`);
      initFxUniforms(program);
    } catch (err) {
      if (program) gl.deleteProgram(program.program);
      if (rowsTex) gl.deleteTexture(rowsTex);
      fxFault = true;
      report(err);
      return null;
    }
    rowsNeutral = false;
    g.fx = { program, alpha: null, rowsTex };
    return g.fx;
  }

  /** Sampler units, atlas and layout uniforms of a program that reads the row table. */
  function initFxUniforms(program: Program): void {
    initRasterUniforms(program);
    gl.uniform1i(program.u.uRows as WebGLUniformLocation, UNIT_ROWS);
    gl.uniform1i(program.u.uAtlasCols as WebGLUniformLocation, atlas.cols);
    gl.uniform1i(program.u.uGlyphCount as WebGLUniformLocation, ramp.chars.length);
    gl.uniform2i(program.u.uViewport as WebGLUniformLocation, surfaceW(), surfaceH());
    gl.uniform2i(program.u.uOrigin as WebGLUniformLocation, layout.originX, layout.originY);
    gl.uniform2i(program.u.uCell as WebGLUniformLocation, layout.cellW, layout.cellH);
  }

  /** The transparent-output program; null (reported once, latched) when it cannot be built. */
  function ensureAlpha(fx: FxGpu): Program | null {
    if (fx.alpha) return fx.alpha;
    if (alphaFault) return null;
    let program: Program | null = null;
    try {
      program = linkProgram(FRAGMENT_SHADER_ALPHA, ALPHA_UNIFORMS);
      initFxUniforms(program);
    } catch (err) {
      if (program) gl.deleteProgram(program.program);
      alphaFault = true;
      report(err);
      return null;
    }
    fx.alpha = program;
    return program;
  }

  function freeOut(g: Gpu): void {
    if (!g.out) return;
    gl.deleteFramebuffer(g.out.fbo);
    gl.deleteRenderbuffer(g.out.rb);
    g.out = null;
  }

  /** Allocates the RGBA8 output target; throws (with nothing leaked) when the GPU refuses it. */
  function allocOut(width: number, height: number): OutGpu {
    drainErrors(gl);
    const rb = gl.createRenderbuffer();
    const fbo = gl.createFramebuffer();
    try {
      if (!rb || !fbo) throw new Error('Could not create the output target');
      gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, width, height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, rb);
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      const err = drainErrors(gl);
      if (err !== gl.NO_ERROR || status !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error(
          `Could not allocate a ${width}x${height} output target (0x${err.toString(16)})`,
        );
      }
      return { fbo, rb, width, height };
    } catch (err) {
      if (fbo) gl.deleteFramebuffer(fbo);
      if (rb) gl.deleteRenderbuffer(rb);
      throw err;
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    }
  }

  /** True when the output target matching `output` exists (it is allocated lazily after a context restore). */
  function ensureOut(g: Gpu): boolean {
    if (!output) return true;
    if (g.out && g.out.width === output.width && g.out.height === output.height) return true;
    if (outFault) return false;
    try {
      const next = allocOut(output.width, output.height);
      freeOut(g);
      g.out = next;
      return true;
    } catch (err) {
      outFault = true;
      report(err);
      return false;
    }
  }

  /** Reports a latched failure once; without a handler it is thrown to the caller of draw(). */
  function report(err: unknown): void {
    if (options.onError) options.onError(err);
    else throw err;
  }

  /** Layout, font, charset and source changes re-arm everything a latch had switched off. */
  function clearFaults(): void {
    atlasFault = false;
    outFault = false;
    if (srcFault) {
      srcFault = false;
      srcDirty = source !== null;
      convertDirty = true;
    }
  }

  /** Deletes the source textures (the stale image must never be shown once an upload failed). */
  function dropSource(g: Gpu): void {
    if (g.srcTex) gl.deleteTexture(g.srcTex);
    if (g.rawTex) gl.deleteTexture(g.rawTex);
    g.srcTex = null;
    g.rawTex = null;
    g.srcW = 0;
    g.srcH = 0;
  }

  function markAllDirty(): void {
    atlasFault = false;
    outFault = false;
    srcFault = false;
    atlasUploaded = false;
    lutDirty = true;
    layoutDirty = true;
    uniformsDirty = true;
    convertDirty = true;
    srcDirty = source !== null;
    cellsBlank = false;
  }

  /** The raster programs that exist right now (the effects one only after its first use). */
  function rasterPrograms(g: Gpu): readonly Program[] {
    if (!g.fx) return [g.raster];
    return g.fx.alpha ? [g.raster, g.fx.program, g.fx.alpha] : [g.raster, g.fx.program];
  }

  // --- per-frame helpers (no allocations) --------------------------------------
  /** False while the atlas cannot be built for the current layout (reported once, latched). */
  function syncAtlas(g: Gpu): boolean {
    if (atlasFault) return false;
    if (atlas.cellW !== layout.cellW || atlas.cellH !== layout.cellH) {
      // CPU work first: if it throws, no GL state has been touched.
      try {
        atlas = createAtlas(ramp, font, layout.cellW, layout.cellH, maxTexture);
      } catch (err) {
        atlasFault = true;
        report(err);
        return false;
      }
      atlasUploaded = false;
    }
    if (!atlasUploaded) {
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, g.atlasTex);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA8,
        atlas.width,
        atlas.height,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        atlas.canvas,
      );
      for (const rp of rasterPrograms(g)) {
        gl.useProgram(rp.program);
        gl.uniform1i(rp.u.uAtlasCols as WebGLUniformLocation, atlas.cols);
        gl.uniform1i(rp.u.uGlyphCount as WebGLUniformLocation, ramp.chars.length);
      }
      atlasUploaded = true;
    }
    if (lutDirty) {
      gl.activeTexture(gl.TEXTURE0 + UNIT_LUT);
      gl.bindTexture(gl.TEXTURE_2D, g.lutTex);
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        0,
        LUT_SIZE,
        1,
        gl.RED_INTEGER,
        gl.UNSIGNED_SHORT,
        ramp.lut,
      );
      lutDirty = false;
      convertDirty = true;
    }
    return true;
  }

  /** An upload failed: drop the stale image, report once, retry only after clearFaults(). */
  function failSource(g: Gpu, err: unknown): void {
    srcFault = true;
    faultW = srcSize.w;
    faultH = srcSize.h;
    srcDirty = false;
    dropSource(g);
    report(err);
  }

  /** (Re)creates the raw and premultiplied textures and the framebuffer that fills the latter. */
  function allocSource(g: Gpu, w: number, h: number, needRaw: boolean): void {
    dropSource(g);
    const params = (filter: number, mag: number): void => {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, mag);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    };
    // The straight-alpha staging texture is only needed by the premultiply pass.
    const raw = needRaw ? gl.createTexture() : null;
    const tex = gl.createTexture();
    g.rawTex = raw;
    g.srcTex = tex;
    if (!tex || (needRaw && !raw)) throw new Error('Could not create source texture');
    if (raw) {
      gl.activeTexture(gl.TEXTURE0 + UNIT_RAW);
      gl.bindTexture(gl.TEXTURE_2D, raw);
      params(gl.NEAREST, gl.NEAREST); // texelFetch only
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.SRGB8_ALPHA8, w, h);
    }
    gl.activeTexture(gl.TEXTURE0 + UNIT_SRC);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    // Mipmaps + trilinear: with 4x4 taps per cell this is an area average (see shaders).
    params(gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR);
    const levels = Math.floor(Math.log2(Math.max(w, h))) + 1;
    gl.texStorage2D(gl.TEXTURE_2D, levels, gl.SRGB8_ALPHA8, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, g.srcFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error(`Source render target is incomplete (0x${status.toString(16)})`);
    }
    g.srcW = w;
    g.srcH = h;
    uniformsDirty = true;
  }

  /** Uploads a frame into the texture bound to the active unit (raw buffers and DOM sources alike). */
  function texUpload(src: FrameSource, w: number, h: number): void {
    if (isRawFrame(src)) {
      checkRawFrame(src);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, src.data);
    } else {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, src);
    }
  }

  function uploadSource(g: Gpu, src: FrameSource): void {
    readFrameSize(src, srcSize);
    if (srcSize.w <= 0 || srcSize.h <= 0) return; // e.g. a video without data yet: retry next draw
    if (srcSize.w > g.maxTexture || srcSize.h > g.maxTexture) {
      failSource(g, new Error(sizeMessage(srcSize.w, srcSize.h, g.maxTexture)));
      return;
    }
    // Source-specific pixel store state, set only around the upload: straight alpha, no
    // colour conversion, no flip (all ignored for ImageBitmap, see setSource).
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    try {
      // Same size: the textures are reused, nothing is reallocated.
      let fresh = false;
      if (!g.srcTex || g.srcW !== srcSize.w || g.srcH !== srcSize.h || (!opaque && !g.rawTex)) {
        allocSource(g, srcSize.w, srcSize.h, !opaque);
        fresh = true;
      }
      if (opaque) {
        // Fast path: alpha is 255, so premultiplied linear data equals the source; upload straight
        // into level 0 (the sRGB texture stores the bytes as they are) and build the mips.
        gl.activeTexture(gl.TEXTURE0 + UNIT_SRC);
        gl.bindTexture(gl.TEXTURE_2D, g.srcTex);
        texUpload(src, srcSize.w, srcSize.h);
        if (fresh) {
          // The first mip chain built over a just-allocated sRGB texture can differ slightly from
          // every later one (seen on ANGLE/D3D11: one glyph in a few thousand). Building it twice
          // once per allocation makes the first frame identical to the general path and to the rest.
          gl.generateMipmap(gl.TEXTURE_2D);
          texUpload(src, srcSize.w, srcSize.h);
        }
      } else {
        gl.activeTexture(gl.TEXTURE0 + UNIT_RAW);
        gl.bindTexture(gl.TEXTURE_2D, g.rawTex);
        texUpload(src, srcSize.w, srcSize.h);
        // Straight sRGB -> linear premultiplied, written (re-encoded) into level 0 of the source.
        gl.bindFramebuffer(gl.FRAMEBUFFER, g.srcFbo);
        gl.viewport(0, 0, srcSize.w, srcSize.h);
        gl.useProgram(g.premul.program);
        gl.bindVertexArray(g.vao);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.activeTexture(gl.TEXTURE0 + UNIT_SRC);
        gl.bindTexture(gl.TEXTURE_2D, g.srcTex);
      }
      gl.generateMipmap(gl.TEXTURE_2D);
    } catch (err) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      failSource(g, err);
      return;
    } finally {
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL);
    }
    srcDirty = false;
    convertDirty = true;
    cellsBlank = false;
  }

  function setConvertUniforms(g: Gpu): void {
    const u = g.convert.u as Record<string, WebGLUniformLocation>;
    lastAspect = gridAspect(layout);
    const rect = fitSourceRect(g.srcW, g.srcH, lastAspect, fit);
    gl.useProgram(g.convert.program);
    gl.uniform2f(u.uSrcOrigin as WebGLUniformLocation, rect.u0, rect.v0);
    gl.uniform2f(u.uSrcSpan as WebGLUniformLocation, rect.du, rect.dv);
    gl.uniform1f(
      u.uLod as WebGLUniformLocation,
      sourceLod(g.srcW, g.srcH, rect, cols, rows, CONVERT_TAPS),
    );
    gl.uniform1f(u.uGain as WebGLUniformLocation, Math.pow(2, style.exposure));
    gl.uniform1f(u.uContrast as WebGLUniformLocation, style.contrast);
    gl.uniform1f(u.uInvGamma as WebGLUniformLocation, 1 / style.gamma);
    gl.uniform1f(u.uThreshold as WebGLUniformLocation, style.blackThreshold);
    gl.uniform1f(u.uDetail as WebGLUniformLocation, style.detail);
    gl.uniform1f(u.uShoulder as WebGLUniformLocation, style.shoulder);
    gl.uniform1f(u.uDither as WebGLUniformLocation, style.dither);
    gl.uniform1f(
      u.uRampStep as WebGLUniformLocation,
      ramp.chars.length > 1 ? 1 / (ramp.chars.length - 1) : 0,
    );
    gl.uniform1i(u.uInvert as WebGLUniformLocation, style.invert ? 1 : 0);
    const c = style.color;
    gl.uniform1i(u.uColorMode as WebGLUniformLocation, c.mode === 'palette' ? 0 : 1);
    const stops = c.mode === 'palette' ? c.stops : [];
    const n = Math.max(1, Math.min(stops.length, MAX_PALETTE_STOPS));
    for (let i = 0; i < MAX_PALETTE_STOPS; i++) {
      const s = stops[Math.min(i, n - 1)];
      palAt[i] = s ? s.at : 0;
      palColor[i * 3] = s ? s.color[0] / 255 : 1;
      palColor[i * 3 + 1] = s ? s.color[1] / 255 : 1;
      palColor[i * 3 + 2] = s ? s.color[2] / 255 : 1;
    }
    gl.uniform3fv(u.uPalColor as WebGLUniformLocation, palColor);
    gl.uniform1fv(u.uPalAt as WebGLUniformLocation, palAt);
    gl.uniform1i(u.uPalCount as WebGLUniformLocation, n);
    gl.uniform1f(u.uPalBlend as WebGLUniformLocation, c.mode === 'palette' ? c.blend : 1);
    gl.uniform1f(u.uColorBy as WebGLUniformLocation, c.mode === 'palette' ? (c.colorBy ?? 0) : 0);
    gl.uniform1f(u.uHue as WebGLUniformLocation, c.mode === 'source' ? (c.hue ?? 0) : 0);
    gl.uniform1f(
      u.uSaturation as WebGLUniformLocation,
      c.mode === 'source' ? (c.saturation ?? 1) : 1,
    );
    uniformsDirty = false;
  }

  function runConvert(g: Gpu): void {
    if (srcDirty && source) uploadSource(g, source);
    if (!g.srcTex) {
      // A source is set but not uploadable yet: show nothing rather than a stale frame.
      if (!cellsBlank) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, g.fbo);
        gl.clearBufferuiv(gl.COLOR, 0, zeroU32);
        gl.clearBufferfv(gl.COLOR, 1, blackF32);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        cellsBlank = true;
        convertDirty = true;
      }
      return;
    }
    if (!convertDirty) return;
    if (uniformsDirty) setConvertUniforms(g);
    gl.bindFramebuffer(gl.FRAMEBUFFER, g.fbo);
    gl.viewport(0, 0, cols, rows);
    gl.useProgram(g.convert.program);
    gl.activeTexture(gl.TEXTURE0 + UNIT_SRC);
    gl.bindTexture(gl.TEXTURE_2D, g.srcTex);
    gl.activeTexture(gl.TEXTURE0 + UNIT_LUT);
    gl.bindTexture(gl.TEXTURE_2D, g.lutTex);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    convertDirty = false;
    cellsBlank = false;
  }

  function uploadCpuCells(g: Gpu): void {
    cellsBlank = false;
    const c = cells.colors;
    for (let i = 0, n = cols * rows; i < n; i++) {
      rgba[i * 4] = c[i * 3] ?? 0;
      rgba[i * 4 + 1] = c[i * 3 + 1] ?? 0;
      rgba[i * 4 + 2] = c[i * 3 + 2] ?? 0;
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, g.glyphTex);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      cols,
      rows,
      gl.RED_INTEGER,
      gl.UNSIGNED_SHORT,
      cells.glyphs,
    );
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, g.colorTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, cols, rows, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
  }

  function drawFrame(time = 0): void {
    const g = gpu;
    if (disposed || lost || !g) return;
    lastTime = Number.isFinite(time) ? time : 0;
    if (!ensureOut(g)) return; // the output target could not be allocated (reported once)
    if (!syncAtlas(g)) return; // atlas unavailable for this layout: nothing sensible to draw

    if (source) runConvert(g);
    else uploadCpuCells(g);

    const w = surfaceW();
    const h = surfaceH();
    // Transparent output always goes through the row-table program (neutral table without effects).
    const alpha = output?.alpha === true;
    let fx: FxGpu | null;
    let rp: Program;
    if (alpha) {
      fx = ensureFx(g);
      const ap = fx ? ensureAlpha(fx) : null;
      if (!fx || !ap) return; // reported once; there is no sensible opaque fallback for alpha
      rp = ap;
    } else {
      fx = effectsActive(effects) ? ensureFx(g) : null; // null: plain path (also after a fault)
      rp = fx ? fx.program : g.raster;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, output && g.out ? g.out.fbo : null);
    gl.useProgram(rp.program);
    gl.bindVertexArray(g.vao);
    gl.viewport(0, 0, w, h);
    const bgLoc = (rp.u as Record<string, WebGLUniformLocation | undefined>).uBackground;
    if (bgLoc) {
      const bg = style.background;
      gl.uniform3f(bgLoc, bg[0] / 255, bg[1] / 255, bg[2] / 255);
    }
    if (layoutDirty) {
      for (const lp of rasterPrograms(g)) {
        const u = lp.u as Record<string, WebGLUniformLocation>;
        gl.useProgram(lp.program);
        gl.uniform2i(u.uViewport as WebGLUniformLocation, w, h);
        gl.uniform2i(u.uOrigin as WebGLUniformLocation, layout.originX, layout.originY);
        gl.uniform2i(u.uCell as WebGLUniformLocation, layout.cellW, layout.cellH);
      }
      gl.useProgram(rp.program);
      layoutDirty = false;
    }
    if (fx) {
      const u = rp.u as Record<string, WebGLUniformLocation>;
      const split = splitPixels(effects.split, layout.cellW, effects.splitCells);
      gl.uniform1i(u.uSplitRed as WebGLUniformLocation, splitRedPixels(split));
      gl.uniform1i(u.uSplitBlue as WebGLUniformLocation, splitBluePixels(split));
      // Bound on every fx draw (like the cell textures): a failed setGrid deletes the table it
      // had just bound, which would otherwise leave this unit empty for split-only frames.
      gl.activeTexture(gl.TEXTURE0 + UNIT_ROWS);
      gl.bindTexture(gl.TEXTURE_2D, fx.rowsTex);
      // Tear and scan are per row: evaluated on the CPU, uploaded only when they can be non-neutral.
      if (effects.tear > 0 || effects.scan > 0 || !rowsNeutral) {
        fillRowTable(rowTable, rows, cols, lastTime, effects);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1, rows, gl.RG, gl.FLOAT, rowTable);
        rowsNeutral = effects.tear <= 0 && effects.scan <= 0;
      }
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, g.glyphTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, g.colorTex);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, g.atlasTex);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (output) gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  function applyLayout(): void {
    layout = place(surfaceW(), surfaceH(), cols, rows);
    layoutDirty = true;
    clearFaults();
    if (gridAspect(layout) !== lastAspect) {
      // The image fit depends on the real (integer-cell) aspect: redo the convert pass.
      uniformsDirty = true;
      convertDirty = true;
    }
  }

  // --- context loss ------------------------------------------------------------
  const events: EventTarget = canvas;
  const onLost = (e: Event): void => {
    e.preventDefault(); // allows the context to be restored
    lost = true;
    gpu = null; // every GL object is invalid now; nothing to delete
    options.onContextLost?.();
  };
  const onRestored = (): void => {
    if (disposed) return;
    try {
      gpu = build();
    } catch (err) {
      gpu = null; // stay lost: drawing remains a no-op, the host decides what to do
      if (options.onError) options.onError(err);
      else console.error(err);
      return;
    }
    lost = false;
    fxFault = false; // the effects program is rebuilt lazily on the new context
    alphaFault = false;
    rowsNeutral = false;
    applyLayout();
    markAllDirty();
    options.onContextRestored?.();
  };
  events.addEventListener('webglcontextlost', onLost);
  events.addEventListener('webglcontextrestored', onRestored);

  try {
    gpu = build();
    maxTexture = gpu.maxTexture;
    try {
      atlas = createAtlas(ramp, font, layout.cellW, layout.cellH, maxTexture);
    } catch (err) {
      gpu.free();
      gpu = null;
      throw err;
    }
  } catch (err) {
    // A renderer that failed to construct must not leave listeners behind on the canvas.
    events.removeEventListener('webglcontextlost', onLost);
    events.removeEventListener('webglcontextrestored', onRestored);
    throw err;
  }
  markAllDirty();

  /** Throws for a closed bitmap, an unusable raw buffer or a source past the texture limit; leaves `srcSize` set. */
  function validateSource(src: FrameSource): void {
    if (isRawFrame(src)) checkRawFrame(src);
    readFrameSize(src, srcSize);
    const closed =
      typeof ImageBitmap !== 'undefined' &&
      src instanceof ImageBitmap &&
      (srcSize.w <= 0 || srcSize.h <= 0);
    if (closed) throw new Error('Source ImageBitmap is closed or empty');
    if (maxTexture > 0 && (srcSize.w > maxTexture || srcSize.h > maxTexture)) {
      throw new Error(sizeMessage(srcSize.w, srcSize.h, maxTexture));
    }
  }

  /** Builds ramp + atlas for a charset/font; throws without touching renderer state. */
  function prepareFace(
    charset: string,
    nextFont: FontSpec,
  ): { ramp: Ramp; atlas: Atlas; font: FontSpec } {
    assertFontAvailable(nextFont, charset);
    const nextRamp = createRamp(charset, nextFont);
    if (nextRamp.chars.length > 0xffff) throw new Error('Charset is too large (max 65535 glyphs)');
    const nextAtlas = createAtlas(nextRamp, nextFont, layout.cellW, layout.cellH, maxTexture);
    return { ramp: nextRamp, atlas: nextAtlas, font: nextFont };
  }
  function commitFace(face: { ramp: Ramp; atlas: Atlas; font: FontSpec }): void {
    ramp = face.ramp;
    atlas = face.atlas;
    font = face.font;
    atlasUploaded = false;
    lutDirty = true;
    uniformsDirty = true; // the dither step depends on the ramp length
    convertDirty = true;
    clearFaults();
  }

  /**
   * Creates the cell texture pair (and the effects row table when it exists) for a new grid size,
   * and swaps them in only when everything succeeded; on failure the old objects stay attached.
   */
  function swapCellTextures(g: Gpu, c: number, r: number): void {
    drainErrors(gl); // stale errors must not be blamed on this allocation
    const make = (unit: number, format: number): WebGLTexture => {
      const tex = gl.createTexture();
      if (!tex) throw new Error('Could not create texture');
      gl.activeTexture(gl.TEXTURE0 + unit);
      bindTexParams(tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, format, c, r);
      return tex;
    };
    let glyphTex: WebGLTexture | null = null;
    let colorTex: WebGLTexture | null = null;
    let rowsTex: WebGLTexture | null = null;
    let attached = false;
    try {
      glyphTex = make(0, gl.R16UI);
      colorTex = make(1, gl.RGBA8);
      if (g.fx) rowsTex = createRowsTexture(r);
      if (drainErrors(gl) !== gl.NO_ERROR) throw new Error(`Could not allocate a ${c}x${r} grid`);
      gl.bindFramebuffer(gl.FRAMEBUFFER, g.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, glyphTex, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, colorTex, 0);
      attached = true;
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      if (status !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error(`Cell render target is incomplete (0x${status.toString(16)})`);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    } catch (err) {
      if (attached) {
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, g.glyphTex, 0);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, g.colorTex, 0);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (glyphTex) gl.deleteTexture(glyphTex);
      if (colorTex) gl.deleteTexture(colorTex);
      if (rowsTex) gl.deleteTexture(rowsTex);
      throw err;
    }
    gl.deleteTexture(g.glyphTex);
    gl.deleteTexture(g.colorTex);
    g.glyphTex = glyphTex;
    g.colorTex = colorTex;
    if (g.fx && rowsTex) {
      gl.deleteTexture(g.fx.rowsTex);
      g.fx.rowsTex = rowsTex;
      rowsNeutral = false;
    }
  }

  function setGrid(nextCols: number, nextRows: number): void {
    if (disposed) return;
    checkGrid(nextCols, nextRows);
    if (nextCols === cols && nextRows === rows) return;
    // Everything that can throw (CPU allocations, atlas, GL textures) runs before any state is
    // replaced, so a failure leaves the old grid fully intact.
    const nextLayout = place(surfaceW(), surfaceH(), nextCols, nextRows);
    const nextAtlas =
      nextLayout.cellW !== atlas.cellW || nextLayout.cellH !== atlas.cellH
        ? createAtlas(ramp, font, nextLayout.cellW, nextLayout.cellH, maxTexture)
        : null;
    // Procedural content is resampled so the image survives the change.
    const next: CellGrid = resampleCells(cells, nextCols, nextRows);
    const nextRgba = new Uint8Array(nextCols * nextRows * 4).fill(255);
    const nextRowTable = new Float32Array(nextRows * ROW_TABLE_STRIDE);
    const g = gpu;
    if (g && !lost) swapCellTextures(g, nextCols, nextRows); // throws with the old textures intact

    // Commit: nothing below throws.
    cells = next;
    rgba = nextRgba;
    rowTable = nextRowTable;
    cellScratch = null;
    cols = nextCols;
    rows = nextRows;
    layout = nextLayout;
    if (nextAtlas) {
      atlas = nextAtlas;
      atlasUploaded = false;
    }
    layoutDirty = true;
    uniformsDirty = true;
    convertDirty = true;
    lastAspect = Number.NaN;
    rowsNeutral = false;
    clearFaults();
    if (g && !lost) {
      for (const rp of [g.convert, ...rasterPrograms(g)]) {
        gl.useProgram(rp.program);
        gl.uniform2i(rp.u.uGrid as WebGLUniformLocation, cols, rows);
      }
    }
    drawFrame(lastTime);
  }

  function setOutput(spec: OutputSpec | null): void {
    if (disposed) return;
    // Everything that can throw runs before any state is replaced.
    const next = spec ? resolveOutput(spec, outputLimit) : null;
    const g = gpu;
    let made: OutGpu | null = null;
    if (
      next &&
      g &&
      !lost &&
      !(g.out && g.out.width === next.width && g.out.height === next.height)
    ) {
      made = allocOut(next.width, next.height);
    }
    output = next;
    if (g && !lost) {
      if (made) {
        freeOut(g);
        g.out = made;
      } else if (!next) {
        freeOut(g);
      }
    }
    applyLayout();
    if (!next) drawFrame(lastTime); // back on the canvas: redraw before it is presented
  }

  function readPixels(target?: Uint8Array): Uint8Array {
    const g = gpu;
    if (disposed || lost || !g) throw new Error('Cannot read pixels: the renderer has no context');
    if (output && !g.out)
      throw new Error('Cannot read pixels: nothing has been drawn to the output');
    const w = surfaceW();
    const h = surfaceH();
    const size = w * h * 4;
    if (target && target.length !== size) {
      throw new Error(
        `readPixels target must be ${size} bytes (${w}x${h} RGBA), got ${target.length}`,
      );
    }
    const out = target ?? new Uint8Array(size);
    gl.bindFramebuffer(gl.FRAMEBUFFER, output && g.out ? g.out.fbo : null);
    gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    flipRowsInPlace(out, w, h); // GL rows run bottom to top
    return out;
  }

  function readCells(): { glyphs: Uint16Array; colors: Uint8Array } {
    if (disposed) throw new Error('The renderer is disposed');
    if (!source) return { glyphs: cells.glyphs.slice(), colors: cells.colors.slice() };
    const g = gpu;
    if (lost || !g) throw new Error('Cannot read cells: the renderer has no context');
    const n = cols * rows;
    if (!cellScratch) cellScratch = { u32: new Uint32Array(n * 4), u8: new Uint8Array(n * 4) };
    gl.bindFramebuffer(gl.FRAMEBUFFER, g.fbo);
    gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.readPixels(0, 0, cols, rows, gl.RGBA_INTEGER, gl.UNSIGNED_INT, cellScratch.u32);
    gl.readBuffer(gl.COLOR_ATTACHMENT1);
    gl.readPixels(0, 0, cols, rows, gl.RGBA, gl.UNSIGNED_BYTE, cellScratch.u8);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const glyphs = new Uint16Array(n);
    const colors = new Uint8Array(n * 3);
    for (let i = 0; i < n; i++) {
      glyphs[i] = cellScratch.u32[i * 4] as number;
      colors[i * 3] = cellScratch.u8[i * 4] as number;
      colors[i * 3 + 1] = cellScratch.u8[i * 4 + 1] as number;
      colors[i * 3 + 2] = cellScratch.u8[i * 4 + 2] as number;
    }
    return { glyphs, colors };
  }

  const renderer: Renderer = {
    get cells() {
      return cells;
    },
    get effects() {
      return effects;
    },
    get ramp() {
      return ramp;
    },
    get layout() {
      return layout;
    },
    get style() {
      return style;
    },
    get font() {
      return font;
    },
    get lost() {
      return lost;
    },
    get output() {
      return output;
    },
    draw: drawFrame,
    setEffects(patch) {
      mergeEffectsInto(effects, patch);
    },
    setGrid,
    readPixels,
    readPixelsInto(target) {
      return readPixels(target);
    },
    setOutput,
    readCells,
    resize(width = canvas.width, height = canvas.height, cells) {
      if (disposed) return;
      if (cells !== undefined)
        fixedCells = cells ? { cellW: cells.cellW, cellH: cells.cellH } : null;
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      if (output) return; // the output target does not depend on the canvas
      applyLayout();
      drawFrame(lastTime); // resizing clears the buffer: redraw before it is presented
    },
    setStyle(patch) {
      const next = normalizeStyle(patch, style);
      // Everything that can throw runs before any state is replaced.
      if (next.charset !== style.charset) commitFace(prepareFace(next.charset, font));
      style = next;
      uniformsDirty = true;
      convertDirty = true;
    },
    setFont(next) {
      if (disposed) return;
      commitFace(prepareFace(style.charset, Object.freeze({ ...next })));
    },
    setSource(src, sourceOptions) {
      if (src) validateSource(src);
      source = src;
      opaque = src ? (sourceOptions?.opaque ?? defaultOpaque(src)) : false;
      const g = gpu;
      // Drop the previous texture: until the new source is uploaded nothing stale is shown.
      if (g) dropSource(g);
      srcFault = false;
      atlasFault = false;
      if (!src) {
        srcDirty = false;
        cellsBlank = false;
        return;
      }
      srcDirty = true;
      uniformsDirty = true;
      convertDirty = true;
    },
    updateSource(next) {
      if (next) {
        if (!source) {
          renderer.setSource(next);
          return;
        }
        validateSource(next);
        if (srcFault) {
          // A failed upload stays latched until the size changes (a new, usable frame size).
          if (srcSize.w === faultW && srcSize.h === faultH) return;
          srcFault = false;
        }
        source = next;
        srcDirty = true;
        return;
      }
      if (source && !srcFault) srcDirty = true;
    },
    setFit(mode) {
      fit = mode;
      uniformsDirty = true;
      convertDirty = true;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      events.removeEventListener('webglcontextlost', onLost);
      events.removeEventListener('webglcontextrestored', onRestored);
      if (gpu && !gl.isContextLost()) gpu.free();
      gpu = null;
    },
  };
  return renderer;
}
