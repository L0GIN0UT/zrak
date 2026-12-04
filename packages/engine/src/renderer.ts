import { assertFontAvailable, createAtlas, createRamp, type Atlas, type FontSpec } from './atlas';
import { fitSourceRect, sourceLod, type FitMode } from './fit';
import { computeLayout, type GridLayout } from './layout';
import { LUT_SIZE, type Ramp } from './ramp';
import { CONVERT_SHADER, CONVERT_TAPS, FRAGMENT_SHADER, VERTEX_SHADER } from './shaders';
import { MAX_PALETTE_STOPS, normalizeStyle, type Style } from './style';

export interface RendererOptions {
  cols: number;
  rows: number;
  /** Characters to build the ramp from; ordering by ink coverage is automatic. */
  charset: string;
  font: FontSpec;
  /** Cell width / height, default 2/3 (a 168x74 grid is about 3:2). Must be finite and > 0. */
  cellAspect?: number;
  /** Initial style (clamped); `charset` above is the base charset. */
  style?: Partial<Style>;
  /** How a source image fills the grid, default 'cover'. */
  fit?: FitMode;
  /** The WebGL context was lost; drawing is a no-op until it is restored. */
  onContextLost?: () => void;
  /** The context was restored and all GPU state rebuilt; the next draw() shows the image. */
  onContextRestored?: () => void;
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
  /** Procedural-scene producer: used while no source is set. */
  readonly cells: CellGrid;
  /** Current ramp (changes when the style's charset changes). */
  readonly ramp: Ramp;
  readonly layout: GridLayout;
  readonly style: Style;
  /** True while the WebGL context is lost. */
  readonly lost: boolean;
  /**
   * Produces the cell grid (GPU convert pass when a source is set and changed, otherwise
   * the CPU `cells`) and draws one frame. Allocation-free; no-op while the context is lost.
   */
  draw(): void;
  /**
   * Sets the drawing buffer size in device pixels (defaults to the canvas' current size)
   * and redraws immediately, so the cleared buffer is never presented.
   */
  resize(width?: number, height?: number): void;
  /** Merges a (clamped) style patch; takes effect on the next draw without rebuilding GL objects. */
  setStyle(patch: Partial<Style>): void;
  /** Uses `source` (image, bitmap, video, canvas) as the cell producer; null returns to `cells`. */
  setSource(source: TexImageSource | null): void;
  /** Marks the source as changed (a new video frame, a redrawn canvas); re-uploaded on the next draw. */
  updateSource(): void;
  setFit(mode: FitMode): void;
  /** Releases every GL resource owned by the renderer. */
  dispose(): void;
}

interface Program {
  readonly program: WebGLProgram;
  readonly u: Readonly<Record<string, WebGLUniformLocation>>;
}

interface Gpu {
  readonly vao: WebGLVertexArrayObject;
  readonly raster: Program;
  readonly convert: Program;
  readonly fbo: WebGLFramebuffer;
  readonly glyphTex: WebGLTexture;
  readonly colorTex: WebGLTexture;
  readonly lutTex: WebGLTexture;
  readonly atlasTex: WebGLTexture;
  readonly maxTexture: number;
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
] as const;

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
  'uInvert',
  'uColorMode',
  'uMinLevel',
  'uPalColor',
  'uPalAt',
  'uPalCount',
  'uPalBlend',
] as const;

// Texture units: 0 glyphs, 1 colours, 2 atlas (raster); 3 source, 4 LUT (convert).
const UNIT_SRC = 3;
const UNIT_LUT = 4;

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

const positive = (v: unknown): number => (typeof v === 'number' && v > 0 ? v : 0);

/** Intrinsic size of a TexImageSource, written in place (no allocation). */
function readSourceSize(src: TexImageSource, out: { w: number; h: number }): void {
  const s = src as unknown as Record<string, unknown>;
  out.w =
    positive(s.videoWidth) ||
    positive(s.naturalWidth) ||
    positive(s.displayWidth) ||
    positive(s.width);
  out.h =
    positive(s.videoHeight) ||
    positive(s.naturalHeight) ||
    positive(s.displayHeight) ||
    positive(s.height);
}

export function createRenderer(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  options: RendererOptions,
): Renderer {
  const { cols, rows, font } = options;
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

  let style = normalizeStyle({ ...options.style, charset: options.charset });
  assertFontAvailable(font, style.charset);
  let ramp = createRamp(style.charset, font);
  if (ramp.chars.length > 0xffff) throw new Error('Charset is too large (max 65535 glyphs)');

  const cells: CellGrid = {
    cols,
    rows,
    glyphs: new Uint16Array(cols * rows),
    colors: new Uint8Array(cols * rows * 3),
  };
  // RGBA staging for the CPU colours (RGB8 is not a safe texture format for render targets).
  const rgba = new Uint8Array(cols * rows * 4).fill(255);
  const palColor = new Float32Array(MAX_PALETTE_STOPS * 3);
  const palAt = new Float32Array(MAX_PALETTE_STOPS);
  const srcSize = { w: 0, h: 0 };

  let fit: FitMode = options.fit ?? 'cover';
  let source: TexImageSource | null = null;
  let layout = computeLayout(canvas.width, canvas.height, cols, rows, cellAspect);
  let atlas: Atlas | null = null;
  let gpu: Gpu | null = null;
  let lost = false;
  let disposed = false;
  // Dirty flags: GL work happens lazily inside draw().
  let atlasStale = true; // atlas must be rebuilt (charset or cell size changed)
  let atlasUploaded = false; // current atlas/LUT/glyph count are on the GPU
  let lutDirty = true;
  let layoutDirty = true;
  let uniformsDirty = true; // convert-pass uniforms (style, fit, source size)
  let srcDirty = false; // source pixels must be re-uploaded
  let convertDirty = true; // the convert pass must run

  // --- GL object construction -------------------------------------------------
  function build(): Gpu {
    const made: Array<() => void> = [];
    try {
      const track = <T extends object>(obj: T | null, del: (o: T) => void, what: string): T => {
        if (!obj) throw new Error(`Could not create ${what}`);
        made.push(() => del(obj));
        return obj;
      };

      const link = (fsSource: string, names: readonly string[]): Program => {
        const vs = compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
        let fs: WebGLShader | null = null;
        try {
          fs = compile(gl, gl.FRAGMENT_SHADER, fsSource);
          const program = track(gl.createProgram(), (p) => gl.deleteProgram(p), 'program');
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
        } finally {
          gl.deleteShader(vs); // shaders are no longer needed once linked
          if (fs) gl.deleteShader(fs);
        }
      };

      const texture = (): WebGLTexture => {
        const tex = track(gl.createTexture(), (t) => gl.deleteTexture(t), 'texture');
        gl.bindTexture(gl.TEXTURE_2D, tex);
        // Integer texelFetch only: filtering is irrelevant, NEAREST is required for R16UI.
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        return tex;
      };

      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      // Sources are composited over black; colour conversion is off so results are
      // identical on every machine and the sRGB texture decode is the only transfer curve.
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
      gl.disable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST);

      const raster = link(FRAGMENT_SHADER, RASTER_UNIFORMS);
      const convert = link(CONVERT_SHADER, CONVERT_UNIFORMS);
      const vao = track(gl.createVertexArray(), (v) => gl.deleteVertexArray(v), 'vertex array');

      // The cell texture pair: both producers write it, the raster pass reads it.
      gl.activeTexture(gl.TEXTURE0);
      const glyphTex = texture();
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R16UI, cols, rows);
      gl.activeTexture(gl.TEXTURE1);
      const colorTex = texture();
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, cols, rows);
      gl.activeTexture(gl.TEXTURE2);
      const atlasTex = texture();
      gl.activeTexture(gl.TEXTURE0 + UNIT_LUT);
      const lutTex = texture();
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

      gl.useProgram(raster.program);
      gl.uniform1i(raster.u.uGlyphs as WebGLUniformLocation, 0);
      gl.uniform1i(raster.u.uColors as WebGLUniformLocation, 1);
      gl.uniform1i(raster.u.uAtlas as WebGLUniformLocation, 2);
      gl.uniform2i(raster.u.uGrid as WebGLUniformLocation, cols, rows);
      gl.useProgram(convert.program);
      gl.uniform1i(convert.u.uSrc as WebGLUniformLocation, UNIT_SRC);
      gl.uniform1i(convert.u.uLut as WebGLUniformLocation, UNIT_LUT);
      gl.uniform2i(convert.u.uGrid as WebGLUniformLocation, cols, rows);

      const result: Gpu = {
        vao,
        raster,
        convert,
        fbo,
        glyphTex,
        colorTex,
        lutTex,
        atlasTex,
        maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
        srcTex: null,
        srcW: 0,
        srcH: 0,
        free() {
          if (result.srcTex) gl.deleteTexture(result.srcTex);
          result.srcTex = null;
          for (let i = made.length - 1; i >= 0; i--) made[i]?.();
          made.length = 0;
        },
      };
      return result;
    } catch (err) {
      for (let i = made.length - 1; i >= 0; i--) made[i]?.();
      throw err;
    }
  }

  function markAllDirty(): void {
    atlasUploaded = false;
    lutDirty = true;
    layoutDirty = true;
    uniformsDirty = true;
    convertDirty = true;
    srcDirty = source !== null;
  }

  // --- per-frame helpers (no allocations) --------------------------------------
  function syncAtlas(g: Gpu): void {
    if (atlasStale || !atlas || atlas.cellW !== layout.cellW || atlas.cellH !== layout.cellH) {
      // CPU work first: if it throws, no GL state has been touched.
      atlas = createAtlas(ramp, font, layout.cellW, layout.cellH, g.maxTexture);
      atlasStale = false;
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
      gl.useProgram(g.raster.program);
      gl.uniform1i(g.raster.u.uAtlasCols as WebGLUniformLocation, atlas.cols);
      gl.uniform1i(g.raster.u.uGlyphCount as WebGLUniformLocation, ramp.chars.length);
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
  }

  function uploadSource(g: Gpu, src: TexImageSource): void {
    readSourceSize(src, srcSize);
    if (srcSize.w <= 0 || srcSize.h <= 0) return; // e.g. a video without data yet: retry next draw
    if (srcSize.w > g.maxTexture || srcSize.h > g.maxTexture) {
      throw new Error(`Source ${srcSize.w}x${srcSize.h} exceeds the GPU texture limit`);
    }
    gl.activeTexture(gl.TEXTURE0 + UNIT_SRC);
    if (!g.srcTex || g.srcW !== srcSize.w || g.srcH !== srcSize.h) {
      if (g.srcTex) gl.deleteTexture(g.srcTex);
      const tex = gl.createTexture();
      g.srcTex = tex;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      // Mipmaps + trilinear: with 4x4 taps per cell this is an area average (see shaders).
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const levels = Math.floor(Math.log2(Math.max(srcSize.w, srcSize.h))) + 1;
      gl.texStorage2D(gl.TEXTURE_2D, levels, gl.SRGB8_ALPHA8, srcSize.w, srcSize.h);
      g.srcW = srcSize.w;
      g.srcH = srcSize.h;
      uniformsDirty = true;
    } else {
      gl.bindTexture(gl.TEXTURE_2D, g.srcTex);
    }
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, srcSize.w, srcSize.h, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.generateMipmap(gl.TEXTURE_2D);
    srcDirty = false;
    convertDirty = true;
  }

  function setConvertUniforms(g: Gpu): void {
    const u = g.convert.u as Record<string, WebGLUniformLocation>;
    const rect = fitSourceRect(g.srcW, g.srcH, (cols * cellAspect) / rows, fit);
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
    gl.uniform1i(u.uInvert as WebGLUniformLocation, style.invert ? 1 : 0);
    const c = style.color;
    gl.uniform1i(u.uColorMode as WebGLUniformLocation, c.mode === 'palette' ? 0 : 1);
    gl.uniform1f(u.uMinLevel as WebGLUniformLocation, c.mode === 'source' ? c.minLevel : 0);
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
    uniformsDirty = false;
  }

  function runConvert(g: Gpu): void {
    if (srcDirty && source) uploadSource(g, source);
    if (!g.srcTex || !convertDirty) return;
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
  }

  function uploadCpuCells(g: Gpu): void {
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

  function drawFrame(): void {
    const g = gpu;
    if (disposed || lost || !g) return;
    syncAtlas(g);

    if (source) runConvert(g);
    else uploadCpuCells(g);

    const w = gl.drawingBufferWidth;
    const h = gl.drawingBufferHeight;
    gl.useProgram(g.raster.program);
    gl.bindVertexArray(g.vao);
    gl.viewport(0, 0, w, h);
    if (layoutDirty) {
      const u = g.raster.u as Record<string, WebGLUniformLocation>;
      gl.uniform2i(u.uViewport as WebGLUniformLocation, w, h);
      gl.uniform2i(u.uOrigin as WebGLUniformLocation, layout.originX, layout.originY);
      gl.uniform2i(u.uCell as WebGLUniformLocation, layout.cellW, layout.cellH);
      layoutDirty = false;
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, g.glyphTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, g.colorTex);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, g.atlasTex);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function applyLayout(): void {
    const w = lost ? canvas.width : gl.drawingBufferWidth;
    const h = lost ? canvas.height : gl.drawingBufferHeight;
    layout = computeLayout(w, h, cols, rows, cellAspect);
    layoutDirty = true;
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
    gpu = build();
    lost = false;
    applyLayout();
    markAllDirty();
    options.onContextRestored?.();
  };
  events.addEventListener('webglcontextlost', onLost);
  events.addEventListener('webglcontextrestored', onRestored);

  gpu = build();
  markAllDirty();

  const renderer: Renderer = {
    cells,
    get ramp() {
      return ramp;
    },
    get layout() {
      return layout;
    },
    get style() {
      return style;
    },
    get lost() {
      return lost;
    },
    draw: drawFrame,
    resize(width = canvas.width, height = canvas.height) {
      if (disposed) return;
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      applyLayout();
      drawFrame(); // resizing clears the buffer: redraw before it is presented
    },
    setStyle(patch) {
      const next = normalizeStyle(patch, style);
      if (next.charset !== style.charset) {
        // Everything that can throw runs before any state is replaced.
        assertFontAvailable(font, next.charset);
        const nextRamp = createRamp(next.charset, font);
        if (nextRamp.chars.length > 0xffff)
          throw new Error('Charset is too large (max 65535 glyphs)');
        ramp = nextRamp;
        atlasStale = true;
        lutDirty = true;
      }
      style = next;
      uniformsDirty = true;
      convertDirty = true;
    },
    setSource(src) {
      source = src;
      const g = gpu;
      if (!src) {
        if (g?.srcTex) gl.deleteTexture(g.srcTex);
        if (g) {
          g.srcTex = null;
          g.srcW = 0;
          g.srcH = 0;
        }
        srcDirty = false;
        return;
      }
      srcDirty = true;
      uniformsDirty = true;
      convertDirty = true;
    },
    updateSource() {
      if (source) srcDirty = true;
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
