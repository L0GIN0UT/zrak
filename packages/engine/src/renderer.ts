import { createAtlas, createRamp, type FontSpec } from './atlas';
import { computeLayout, type GridLayout } from './layout';
import type { Ramp } from './ramp';
import { FRAGMENT_SHADER, VERTEX_SHADER } from './shaders';

export interface RendererOptions {
  cols: number;
  rows: number;
  /** Characters to build the ramp from; ordering by ink coverage is automatic. */
  charset: string;
  font: FontSpec;
  /** Cell width / height, default 0.5. */
  cellAspect?: number;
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
  readonly cells: CellGrid;
  readonly ramp: Ramp;
  readonly layout: GridLayout;
  /** Uploads `cells` and draws one frame. Allocation-free. */
  draw(): void;
  /** Sets the drawing buffer size in device pixels (defaults to the canvas' current size). */
  resize(width?: number, height?: number): void;
  /** Releases every GL resource owned by the renderer. */
  dispose(): void;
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

function createTexture(gl: WebGL2RenderingContext): WebGLTexture {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  // Integer texelFetch only: filtering is irrelevant, NEAREST is required for R16UI.
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

export function createRenderer(canvas: HTMLCanvasElement, options: RendererOptions): Renderer {
  const { cols, rows, font } = options;
  const cellAspect = options.cellAspect ?? 0.5;
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1) {
    throw new Error('cols and rows must be positive integers');
  }

  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: false,
    preserveDrawingBuffer: false,
    powerPreference: 'high-performance',
  });
  if (!gl) throw new Error('WebGL2 is not available');

  const ramp = createRamp(options.charset, font);
  if (ramp.chars.length > 0xffff) throw new Error('Charset is too large (max 65535 glyphs)');

  const cells: CellGrid = {
    cols,
    rows,
    glyphs: new Uint16Array(cols * rows),
    colors: new Uint8Array(cols * rows * 3),
  };

  // --- program ---------------------------------------------------------------
  const vs = compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
  const fs = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
  const program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!(gl.getProgramParameter(program, gl.LINK_STATUS) as boolean)) {
    throw new Error(`Program link failed: ${gl.getProgramInfoLog(program) ?? ''}`);
  }
  const loc = (name: string): WebGLUniformLocation => {
    const l = gl.getUniformLocation(program, name);
    if (!l) throw new Error(`Missing uniform ${name}`);
    return l;
  };
  const uViewport = loc('uViewport');
  const uOrigin = loc('uOrigin');
  const uCell = loc('uCell');
  const uGrid = loc('uGrid');
  const uAtlasCols = loc('uAtlasCols');

  // --- textures: created once; only the atlas is rebuilt, and only on resize --
  const vao = gl.createVertexArray(); // attribute-less draw still needs a bound VAO
  const glyphTex = createTexture(gl);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R16UI, cols, rows);
  const colorTex = createTexture(gl);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGB8, cols, rows);
  let atlasTex = createTexture(gl);
  let layout = computeLayout(canvas.width, canvas.height, cols, rows, cellAspect);
  let builtCellW = 0;
  let builtCellH = 0;
  let disposed = false;

  gl.useProgram(program);
  gl.uniform1i(loc('uGlyphs'), 0);
  gl.uniform1i(loc('uColors'), 1);
  gl.uniform1i(loc('uAtlas'), 2);
  gl.uniform2i(uGrid, cols, rows);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.disable(gl.BLEND);
  gl.disable(gl.DEPTH_TEST);

  function applyLayout(): void {
    const w = gl!.drawingBufferWidth;
    const h = gl!.drawingBufferHeight;
    layout = computeLayout(w, h, cols, rows, cellAspect);
    gl!.viewport(0, 0, w, h);
    gl!.useProgram(program);
    gl!.uniform2i(uViewport, w, h);
    gl!.uniform2i(uOrigin, layout.originX, layout.originY);
    gl!.uniform2i(uCell, layout.cellW, layout.cellH);

    if (layout.cellW !== builtCellW || layout.cellH !== builtCellH) {
      const atlas = createAtlas(
        ramp,
        font,
        layout.cellW,
        layout.cellH,
        gl!.getParameter(gl!.MAX_TEXTURE_SIZE) as number,
      );
      gl!.deleteTexture(atlasTex);
      atlasTex = createTexture(gl!);
      gl!.texImage2D(
        gl!.TEXTURE_2D,
        0,
        gl!.RGBA8,
        atlas.width,
        atlas.height,
        0,
        gl!.RGBA,
        gl!.UNSIGNED_BYTE,
        atlas.canvas,
      );
      gl!.uniform1i(uAtlasCols, atlas.cols);
      builtCellW = layout.cellW;
      builtCellH = layout.cellH;
    }
  }
  applyLayout();

  const renderer: Renderer = {
    cells,
    ramp,
    get layout() {
      return layout;
    },
    draw() {
      if (disposed) return;
      gl.useProgram(program);
      gl.bindVertexArray(vao);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, glyphTex);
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
      gl.bindTexture(gl.TEXTURE_2D, colorTex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, cols, rows, gl.RGB, gl.UNSIGNED_BYTE, cells.colors);

      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, atlasTex);

      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    resize(width = canvas.width, height = canvas.height) {
      if (disposed) return;
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      applyLayout();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      gl.deleteTexture(glyphTex);
      gl.deleteTexture(colorTex);
      gl.deleteTexture(atlasTex);
      gl.deleteVertexArray(vao);
      gl.deleteProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    },
  };
  return renderer;
}
