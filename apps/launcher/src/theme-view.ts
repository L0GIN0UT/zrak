// Only the latin subsets of the two weights the themes use (SIL OFL 1.1, licence shipped next to
// the font files, see vite.config.ts). The CSP allows fonts from 'self' only.
import '@fontsource/jetbrains-mono/latin-600.css';
import '@fontsource/jetbrains-mono/latin-700.css';
import { DEFAULT_EFFECTS, PRESETS, createRenderer, loadFont, type Renderer } from '@asci/engine';
import { THEMES, type MutableThemeSurface, type ThemeEntry } from '@asci/themes';
import {
  OPEN_GATE,
  PointerInput,
  PollLoop,
  ThemeClock,
  type CanvasOrigin,
  type InputGate,
} from './input';
import { pointerSample } from './ipc';
import { fillMarker } from './scene';
import { FrameWindow } from './stats';

export const FONT_FAMILY = '"JetBrains Mono"';
/** Pointer requests are at least this far apart (about 120 Hz); the theme smooths the gaze itself. */
const POINTER_INTERVAL_MS = 8;
const STATS_WINDOW_MS = 2000;

export interface ThemeViewOptions {
  /** Where the canvas lives; it fills the host. */
  host: HTMLElement;
  /** A broken theme or renderer is reported here (once per theme). */
  onError: (err: unknown) => void;
  /** Real input (pointer, clicks, sound, typing) from the shell; false = the theme sits at rest. */
  live: boolean;
  /** The canvas covers the whole window (a theme window): the pointer needs no offset. */
  fullWindow?: boolean | undefined;
  /** Grid columns; the rows follow the theme's own proportions (the hover mini-preview). */
  cols?: number | undefined;
  /** Frame cap in frames per second; absent = the display rate. */
  maxFps?: number | undefined;
  /** Draw a solid marker instead of the theme (placement checks by eye). */
  debugMarker?: boolean | undefined;
}

/** Which GPU the webview got (hybrid graphics): read once from a throwaway context. */
export function gpuName(): string {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) return 'no webgl2';
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const name = info
    ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL))
    : String(gl.getParameter(gl.RENDERER));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return name;
}

/** Releases a canvas's GPU context at once instead of waiting for the garbage collector. */
function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
}

/**
 * One theme running in a canvas: the engine renderer, the theme's runner, the input and the frame
 * loop. The same class serves the launcher's big preview, the hover mini-preview and the theme
 * windows. The theme can be swapped (`setTheme`); the renderer is reused when the next theme draws
 * with the same cell proportions, else rebuilt.
 */
export class ThemeView {
  private canvas: HTMLCanvasElement | null = null;
  private renderer: Renderer | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private entry: ThemeEntry | null = null;
  private runner: ReturnType<ThemeEntry['createRunner']> | null = null;
  private surface: MutableThemeSurface | null = null;
  private surfaceRamp: Renderer['ramp'] | null = null;
  private pointer = new PointerInput({ pointerX: -1.4, pointerY: -1 });
  private readonly clock = new ThemeClock();
  private readonly fx = { ...DEFAULT_EFFECTS };
  private readonly poll: PollLoop;
  private gate: InputGate = OPEN_GATE;
  private cellAspect = 0;
  private themeBroken = false;
  private reported = false;
  private loadToken = 0;
  private rafId = 0;
  private lastDraw = 0;
  private wanted = false;
  private paused = false;
  private running = false;
  private disposed = false;

  /** Frames drawn since the first one (stats). */
  frames = 0;
  firstFrameEpochMs: number | null = null;
  readonly window = new FrameWindow(STATS_WINDOW_MS);

  constructor(private readonly opts: ThemeViewOptions) {
    this.poll = new PollLoop(async () => {
      const renderer = this.renderer;
      const canvas = this.canvas;
      if (!renderer || !canvas) return;
      const ticket = this.pointer.ticket();
      try {
        const sample = await pointerSample();
        this.pointer.apply(
          sample,
          { width: canvas.width, height: canvas.height },
          renderer.layout,
          performance.now(),
          ticket,
          this.canvasOrigin(),
        );
      } catch (err) {
        this.pointer.applyFailure(performance.now(), ticket); // silence; the pointer keeps its place
        throw err;
      }
    }, POINTER_INTERVAL_MS);
  }

  get grid(): { cols: number; rows: number } | null {
    const r = this.renderer;
    return r ? { cols: r.cells.cols, rows: r.cells.rows } : null;
  }

  get canvasSize(): { width: number; height: number } {
    return { width: this.canvas?.width ?? 0, height: this.canvas?.height ?? 0 };
  }

  get isPaused(): boolean {
    return this.paused;
  }

  /** Where the canvas sits inside the window's client area, physical pixels (null = all of it). */
  private canvasOrigin(): CanvasOrigin | null {
    if (this.opts.fullWindow || !this.canvas) return null;
    const r = this.canvas.getBoundingClientRect();
    const k = devicePixelRatio;
    return { left: r.left * k, top: r.top * k, width: r.width * k, height: r.height * k };
  }

  /** Changes what themes may see (reaction switches, sound sensitivity). */
  setGate(gate: InputGate): void {
    this.gate = gate;
    this.pointer.setGate(gate);
  }

  private fail(err: unknown): void {
    if (this.reported) return;
    this.reported = true;
    this.opts.onError(err);
  }

  private gridFor(entry: ThemeEntry): { cols: number; rows: number } {
    const g = entry.theme.grid;
    const cols = this.opts.cols;
    if (cols === undefined || cols >= g.cols) return { cols: g.cols, rows: g.rows };
    return { cols, rows: Math.max(1, Math.round((g.rows * cols) / g.cols)) };
  }

  /** Loads the theme's font and shows the theme; the previous one runs until this is ready. */
  async setTheme(id: string): Promise<void> {
    const entry = THEMES[id];
    if (!entry) throw new Error(`theme "${id}" is not registered`);
    const def = entry.theme;
    const token = ++this.loadToken;
    const font = { family: FONT_FAMILY, weight: def.fontWeight };
    await loadFont(font, def.charset);
    if (token !== this.loadToken || this.disposed) return; // a newer choice won while loading
    const { cols, rows } = this.gridFor(entry);
    const cellAspect = def.cellAspect ?? 2 / 3;
    const style = {
      ...PRESETS.crimson,
      charset: def.charset,
      // The bars around a letterboxed grid are the theme's background, not black.
      background: def.background
        ? ([def.background[0], def.background[1], def.background[2]] as const)
        : ([0, 0, 0] as const),
    };
    this.themeBroken = false;
    this.reported = false;
    let reused = false;
    const renderer = this.renderer;
    if (renderer && this.cellAspect === cellAspect) {
      try {
        renderer.setFont(font);
        renderer.setStyle(style);
        renderer.setGrid(cols, rows);
        reused = true;
      } catch {
        reused = false; // atomic calls keep the old state; a fresh renderer is the way out
      }
    }
    if (!reused) this.rebuild(cols, rows, font, style, cellAspect);
    this.entry = entry;
    this.cellAspect = cellAspect;
    this.runner = entry.createRunner(1);
    const parked = entry.scripts.rest?.(0); // where the theme parks the gaze until the cursor moves
    this.pointer = new PointerInput({
      pointerX: parked?.pointerX ?? -1.4,
      pointerY: parked?.pointerY ?? -1,
    });
    this.pointer.setGate(this.gate);
    this.surface = null;
    this.surfaceRamp = null;
    this.clock.suspend();
    this.fit();
    this.applyRunning();
  }

  private rebuild(
    cols: number,
    rows: number,
    font: { family: string; weight: number },
    style: Parameters<typeof createRenderer>[1]['style'],
    cellAspect: number,
  ): void {
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'display:block;width:100%;height:100%';
    const renderer = createRenderer(canvas, {
      cols,
      rows,
      font,
      cellAspect,
      ...(style ? { style } : {}),
      onError: (err) => this.fail(err),
    });
    const old = this.canvas;
    const oldRenderer = this.renderer;
    this.resizeObserver?.disconnect();
    if (old) old.replaceWith(canvas);
    else this.opts.host.append(canvas);
    this.canvas = canvas;
    this.renderer = renderer;
    this.resizeObserver = new ResizeObserver((entries) => {
      const box = entries[0];
      if (!box) return;
      const px = box.devicePixelContentBoxSize?.[0];
      if (px) this.resizeTo(px.inlineSize, px.blockSize);
      else
        this.resizeTo(
          box.contentRect.width * devicePixelRatio,
          box.contentRect.height * devicePixelRatio,
        );
    });
    this.resizeObserver.observe(canvas, { box: 'device-pixel-content-box' });
    if (oldRenderer) oldRenderer.dispose();
    if (old) releaseCanvas(old);
  }

  private resizeTo(w: number, h: number): void {
    this.renderer?.resize(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
  }

  /** Sizes the canvas to its box now (the observer reports later). */
  private fit(): void {
    const c = this.canvas;
    if (!c) return;
    const r = c.getBoundingClientRect();
    this.resizeTo(r.width * devicePixelRatio, r.height * devicePixelRatio);
  }

  /** One step of the theme and one draw. */
  private frame = (nowMs: number): void => {
    const renderer = this.renderer;
    if (!renderer) return;
    this.rafId = requestAnimationFrame(this.frame);
    const cap = this.opts.maxFps;
    if (cap !== undefined && cap > 0 && nowMs - this.lastDraw < 1000 / cap - 1) return;
    this.lastDraw = nowMs;
    const t = this.clock.tick(nowMs);
    this.step(renderer, t);
    try {
      renderer.draw(t);
    } catch (err) {
      this.fail(err);
    }
    this.frames++;
    this.firstFrameEpochMs ??= performance.timeOrigin + performance.now();
    this.window.push(nowMs);
  };

  private step(renderer: Renderer, t: number): void {
    try {
      const grid = renderer.cells;
      if (this.opts.debugMarker) {
        fillMarker(grid.glyphs, grid.colors, grid.cols, grid.rows, renderer.ramp.lut);
        return;
      }
      const runner = this.runner;
      const entry = this.entry;
      if (this.themeBroken || !runner || !entry) return;
      runner.advance(t, this.pointer.input);
      const surface = this.surfaceFor(renderer, entry);
      runner.render(surface, this.fx);
      renderer.setEffects(this.fx);
    } catch (err) {
      this.themeBroken = true; // keep the loop and the last picture
      this.fail(err);
    }
  }

  private surfaceFor(renderer: Renderer, entry: ThemeEntry): MutableThemeSurface {
    const grid = renderer.cells;
    let s = this.surface;
    if (!s) {
      s = {
        cols: grid.cols,
        rows: grid.rows,
        cellAspect: entry.theme.cellAspect ?? 2 / 3,
        glyphs: grid.glyphs,
        colors: grid.colors,
        chars: Object.freeze([...renderer.ramp.chars]),
        coverage: Object.freeze(Array.from(renderer.ramp.coverage)),
      };
      this.surface = s;
      this.surfaceRamp = renderer.ramp;
    }
    s.cols = grid.cols;
    s.rows = grid.rows;
    s.glyphs = grid.glyphs;
    s.colors = grid.colors;
    if (renderer.ramp !== this.surfaceRamp) {
      this.surfaceRamp = renderer.ramp;
      s.chars = Object.freeze([...renderer.ramp.chars]);
      s.coverage = Object.freeze(Array.from(renderer.ramp.coverage));
    }
    return s;
  }

  /**
   * One still frame: the theme at rest, advanced `seconds` of theme time (reduced motion shows
   * this instead of an animation). Draws once.
   */
  renderStill(seconds: number): void {
    const renderer = this.renderer;
    if (!renderer) return;
    const stepS = 1 / 30;
    let t = 0;
    while (t < seconds) {
      t += stepS;
      this.step(renderer, t);
    }
    try {
      renderer.draw(t);
    } catch (err) {
      this.fail(err);
    }
  }

  /** The view should run (visible and wanted by the page); it still stops while paused. */
  setActive(active: boolean): void {
    this.wanted = active;
    this.applyRunning();
  }

  /**
   * The shell says nobody can see the window (minimised, hidden, covered): stop drawing and asking
   * for input; the theme continues from where it stopped.
   */
  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    this.applyRunning();
  }

  private applyRunning(): void {
    const should = this.wanted && !this.paused && this.renderer !== null && !this.disposed;
    if (should === this.running) return;
    this.running = should;
    if (should) {
      this.window.reset();
      this.lastDraw = 0;
      if (this.opts.live) this.poll.start();
      this.rafId = requestAnimationFrame(this.frame);
    } else {
      cancelAnimationFrame(this.rafId);
      this.poll.stop();
      this.pointer.suspend();
      this.clock.suspend(); // the theme continues from where it stopped
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.setActive(false);
    this.disposed = true;
    this.resizeObserver?.disconnect();
    this.renderer?.dispose();
    if (this.canvas) {
      releaseCanvas(this.canvas);
      this.canvas.remove();
    }
    this.renderer = null;
    this.canvas = null;
  }
}
