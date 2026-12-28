// Only the latin subsets of the two weights the themes use (SIL OFL 1.1, licence shipped next to
// the font files, see vite.config.ts). The CSP allows fonts from 'self' only.
import '@fontsource/jetbrains-mono/latin-600.css';
import '@fontsource/jetbrains-mono/latin-700.css';
import {
  DEFAULT_EFFECTS,
  PRESETS,
  createRenderer,
  fillSurface,
  loadFont,
  type FitMode,
  type Renderer,
  type Style,
} from '@asci/engine';
import {
  THEMES,
  type MutableThemeSurface,
  type ThemeEntry,
  type ThemeReaction,
} from '@asci/themes';
import {
  OPEN_GATE,
  PointerInput,
  PollLoop,
  ThemeClock,
  type CanvasOrigin,
  type InputGate,
} from './input';
import { accentFromPixels, type Rgb } from './model/accent';
import { pointerSample, ownOpen, soundClaim, soundRelease, type InputSample } from './ipc';
import { audibleGain, isOwnId, lookKey, ownRenderConfig, type OwnStyle } from './model/own';
import { themeBackground, themeScheme, type SchemeChoices } from './model/scheme';
import { onOwnSound, soundOwnerOf } from './own-sound';
import { densityCols, type ReactionLink, type SourceValues } from './model/reactions';
import {
  OwnReactions,
  ZOOM_MAX,
  gradeColor,
  quantise,
  NIGHT_EXPOSURE,
  PARALLAX_MAX,
} from './own-reactions';
import { fillMarker } from './scene';
import { SandboxScene, type SceneFailure } from './sandbox/host';
import type { SceneMeta } from './sandbox/protocol';
import { failureText, showSceneFailure } from './ui/scene-failure';
import { FrameWindow } from './stats';
import { openPlayer, type Player } from './ui/converter/media';
import { COLS_MAX, COLS_MIN, gridFor } from './ui/converter/style-model';

export const FONT_FAMILY = '"JetBrains Mono"';

/** An own photo or video on the renderer: its player, reactions and the look they start from. */
interface OwnRun {
  id: string;
  /** The source token; the same token means the same file, so the player can stay. */
  token: string;
  player: Player;
  look: OwnReactions;
  /** The saved look the picture is drawn with. */
  style: OwnStyle;
  base: Partial<Style>;
  /** A new video frame is waiting to be uploaded. */
  dirty: boolean;
  applied: { gammaAdd: number; detailAdd: number; night: number };
  /** The grid the look asked for and the density step applied on top of it. */
  baseCols: number;
  frame: { width: number; height: number };
  gridStep: number;
  /** The file has an audio track and this page may play it (never in a shared player). */
  canSound: boolean;
  /** The entry's switch and volume (percent); they change live. */
  sound: boolean;
  volume: number;
}
/** A code theme on the renderer: its sandbox, what it declared, and the ramp it was told about. */
interface CodeRun {
  id: string;
  scene: SandboxScene;
  meta: SceneMeta;
  ramp: Renderer['ramp'] | null;
}

/** Pointer requests are at least this far apart (about 120 Hz); the theme smooths the gaze itself. */
const POINTER_INTERVAL_MS = 8;
const STATS_WINDOW_MS = 2000;
/** The canvas backing store never needs more: glyph cells are large, the browser scales it up. */
export const MAX_RENDER_DPR = 1.5;
export const MAX_RENDER_PIXELS = 2_400_000;

/**
 * How far the cells may be widened or narrowed for a picture to fill its box with nothing cut off.
 * A 168 x 74 grid of 0.7 cells is close to 16:10; a 16:9 screen needs 12 %. A box whose shape is
 * farther off (21:9, a portrait monitor, a narrow zone) loses rows or columns beyond this.
 */
export const FILL_STRETCH = 0.13;

/** The backing-store size for a box of `w` x `h` device pixels at `dpr`: capped scale and area. Pure. */
export function capRenderSize(
  w: number,
  h: number,
  dpr: number,
  maxPixels = MAX_RENDER_PIXELS,
): { width: number; height: number } {
  const byDpr = Math.min(1, MAX_RENDER_DPR / Math.max(1, dpr));
  const area = w * h * byDpr * byDpr;
  const byArea = area > maxPixels ? Math.sqrt(maxPixels / area) : 1;
  const k = byDpr * byArea;
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}

export type OwnKind = 'video' | 'image';

export interface ThemeViewOptions {
  /** Where the canvas lives; it fills the host. */
  host: HTMLElement;
  /** A broken theme or renderer is reported here (once per theme). */
  onError: (err: unknown) => void;
  /** Real input (pointer, clicks, sound, typing) from the shell; false = the theme sits at rest. */
  live: boolean;
  /** The canvas covers the whole window (a theme window): the pointer needs no offset. */
  fullWindow?: boolean | undefined;
  /**
   * The picture belongs to its window's monitor (a wallpaper): the cursor on another monitor is
   * absent, and a press made there is not a press on this picture.
   */
  ownScreen?: boolean | undefined;
  /** Grid columns; the rows follow the theme's own proportions (the hover mini-preview). */
  cols?: number | undefined;
  /** The backing store is this many times the box (still within the pixel caps); the page scales it down. */
  oversample?: number | undefined;
  /** Frame cap in frames per second; absent = the display rate. */
  maxFps?: number | undefined;
  /** Draw a solid marker instead of the theme (placement checks by eye). */
  debugMarker?: boolean | undefined;
  /** The owner runs the frame loop and calls `frameAt`; the view schedules no frames itself. */
  driven?: boolean | undefined;
  /** Where input samples come from instead of the shell (an exported page feeds its own events). */
  pointerSource?: (() => Promise<InputSample>) | undefined;
  /** Where an own picture comes from instead of the shell (an exported page holds it itself). */
  openOwn?: typeof ownOpen | undefined;
  /** A code theme was ended (no answer in time, an error, nonsense); the view shows the message. */
  onSceneFailure?: ((id: string, failure: SceneFailure) => void) | undefined;
  /** Offers «Удалить» in the failure message (the library); absent = restart only. */
  onSceneRemove?: ((id: string) => void) | undefined;
  /**
   * This view may play the sound of an own video (when its switch is on and the shell names this
   * view the owner). Peeks and stills leave it off: they are always silent.
   */
  sound?: boolean | undefined;
}

let nextSoundView = 0;

/** A small copy of the picture is enough to tell its colour. */
const ACCENT_SAMPLE = { width: 48, height: 27 };
let accentScratch: CanvasRenderingContext2D | null = null;

/** The colour of what `canvas` shows right now; call in the same task as the draw. */
function sampleAccent(canvas: HTMLCanvasElement): Rgb | null {
  if (!accentScratch) {
    const c = document.createElement('canvas');
    c.width = ACCENT_SAMPLE.width;
    c.height = ACCENT_SAMPLE.height;
    accentScratch = c.getContext('2d', { willReadFrequently: true });
  }
  const ctx = accentScratch;
  if (!ctx || canvas.width === 0 || canvas.height === 0) return null;
  try {
    ctx.drawImage(canvas, 0, 0, ACCENT_SAMPLE.width, ACCENT_SAMPLE.height);
    const { data } = ctx.getImageData(0, 0, ACCENT_SAMPLE.width, ACCENT_SAMPLE.height);
    return accentFromPixels(data);
  } catch {
    return null; // a lost context: no colour this time
  }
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
  private own: OwnRun | null = null;
  private code: CodeRun | null = null;
  private failureBox: HTMLElement | null = null;
  /** The newest links the page edited for an entry; they win over what the shell sent at open. */
  private linksFor: { id: string; links: readonly ReactionLink[] } | null = null;
  private styleFor: { id: string; style: OwnStyle } | null = null;
  /** The load whose own picture is on screen; behind `loadToken` while another one is opening. */
  private ownToken = 0;
  /** Colour schemes of built-in themes, and the one the running theme was given (as text). */
  private schemes: SchemeChoices = {};
  private schemeKey = '';
  private themeId: string | null = null;
  private themeBroken = false;
  private reported = false;
  private loadToken = 0;
  private rafId = 0;
  private nextDraw = 0;
  private fpsCap: number | undefined;
  private wanted = false;
  private paused = false;
  private running = false;
  private disposed = false;
  /** The view is one zone of a wallpaper: the pointer is made relative to it, every click counts. */
  private zone = false;
  private maxPixels = MAX_RENDER_PIXELS;
  /** Sound: this view's number for the shell, the entry it asked for, its holder id and the listener. */
  private readonly soundView = ++nextSoundView;
  private soundEntry: string | null = null;
  private soundHolder: string | null = null;
  private soundSeq = 0;
  private soundOff: (() => void) | null = null;

  /** Frames drawn since the first one (stats). */
  frames = 0;
  firstFrameEpochMs: number | null = null;
  readonly window = new FrameWindow(STATS_WINDOW_MS);

  /** Frame rate cap now (frames per second); absent or 0 = the display's rate. */
  setMaxFps(fps: number | undefined): void {
    this.fpsCap = fps;
    // No use asking for the pointer more often than frames are drawn.
    this.poll.setMinInterval(
      fps ? Math.max(POINTER_INTERVAL_MS, Math.round(1000 / fps)) : POINTER_INTERVAL_MS,
    );
  }

  constructor(private readonly opts: ThemeViewOptions) {
    this.fpsCap = opts.maxFps;
    if (opts.sound) {
      this.soundOff = onOwnSound((e) => {
        const own = this.own;
        if (!own || e.entry !== own.id) return;
        if (e.type === 'own-sound') {
          own.sound = e.sound;
          own.volume = e.volume;
        }
        this.applySound();
      });
    }
    this.poll = new PollLoop(async () => {
      const renderer = this.renderer;
      const canvas = this.canvas;
      if (!renderer || !canvas) return;
      const ticket = this.pointer.ticket();
      try {
        const sample = await (this.opts.pointerSource ?? pointerSample)();
        this.pointer.apply(
          sample,
          { width: canvas.width, height: canvas.height },
          renderer.layout,
          performance.now(),
          ticket,
          this.canvasOrigin(),
          this.zone,
          this.opts.ownScreen === true,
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

  /** Whether the view wants frames now (active, not paused). */
  get isRunning(): boolean {
    return this.running;
  }

  /** A zone of a wallpaper (true) or the whole window (false). */
  setZone(on: boolean): void {
    this.zone = on;
  }

  /** The most pixels the canvas backing store may have (a zone gets its share of the budget). */
  setMaxPixels(pixels: number): void {
    if (pixels === this.maxPixels) return;
    this.maxPixels = pixels;
    this.fit();
  }

  /** Where the canvas sits inside the window's client area, physical pixels (null = all of it). */
  private canvasOrigin(): CanvasOrigin | null {
    if ((this.opts.fullWindow && !this.zone) || !this.canvas) return null;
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
    if (isOwnId(id)) return this.setOwn(id);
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
      // What the grid does not reach (a fractional pixel at an edge) is the theme's background.
      background: themeBackground(this.schemes, id),
    };
    this.themeBroken = false;
    this.reported = false;
    const renderer = this.useRenderer(cols, rows, font, style, cellAspect, 'cover');
    this.leaveOwn(renderer);
    this.leaveCode();
    this.entry = entry;
    this.cellAspect = cellAspect;
    this.runner = entry.createRunner(1);
    this.themeId = id;
    this.applyScheme(renderer, id);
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

  /** The colour schemes of the built-in themes; the running theme changes on its next frame. */
  setSchemes(schemes: SchemeChoices): void {
    this.schemes = schemes;
    const id = this.themeId;
    if (!this.renderer || !this.runner || id === null) return;
    if (this.schemeKey === JSON.stringify(schemes[id] ?? null)) return;
    this.applyScheme(this.renderer, id);
    this.redrawStill();
  }

  /** A view that is not running shows a change at once, without advancing the theme. */
  private redrawStill(): void {
    const renderer = this.renderer;
    if (!renderer || this.running || this.themeBroken) return;
    this.step(renderer, this.clock.time);
    try {
      renderer.draw(this.clock.time);
    } catch (err) {
      this.fail(err);
    }
  }

  private applyScheme(renderer: Renderer, id: string): void {
    this.schemeKey = JSON.stringify(this.schemes[id] ?? null);
    this.runner?.setScheme(themeScheme(this.schemes, id));
    renderer.setStyle({ background: themeBackground(this.schemes, id) });
  }

  /** Reuses the renderer when the cell proportions match, else builds a new one. */
  private useRenderer(
    cols: number,
    rows: number,
    font: { family: string; weight: number },
    style: Parameters<typeof createRenderer>[1]['style'],
    cellAspect: number,
    fit: FitMode,
  ): Renderer {
    const renderer = this.renderer;
    if (renderer && this.cellAspect === cellAspect) {
      try {
        renderer.setFont(font);
        renderer.setStyle(style ?? {});
        renderer.setGrid(cols, rows);
        renderer.setFit(fit);
        return renderer;
      } catch {
        // atomic calls keep the old state; a fresh renderer is the way out
      }
    }
    return this.rebuild(cols, rows, font, style, cellAspect, fit);
  }

  // ---- own photo or video ---------------------------------------------------------------------

  /** The shape the grid takes: the window's own (a theme window), else 16:9 like the preview box. */
  private frameShape(): { width: number; height: number } {
    const h = this.opts.host;
    if (this.opts.fullWindow && h.clientWidth > 0 && h.clientHeight > 0) {
      return { width: h.clientWidth, height: h.clientHeight };
    }
    return { width: 16, height: 9 };
  }

  /**
   * Shows the user's own file with its saved look. The player stays when only the look changed;
   * the previous picture runs until the new one is ready.
   */
  private async setOwn(id: string): Promise<void> {
    const token = ++this.loadToken;
    const opened = await (this.opts.openOwn ?? ownOpen)(id);
    if (opened.code) return this.setCode(id, opened.code.source, opened.code.reacts, token);
    if (!opened.info) throw new Error('the entry has nothing to show');
    const kept = this.own !== null && this.own.id === id && this.own.token === opened.info.token;
    const player = kept ? null : await openPlayer(opened.info);
    const stale = (): boolean => token !== this.loadToken || this.disposed;
    try {
      if (stale()) return player?.dispose();
      const frame = this.frameShape();
      // The look the page already holds wins: the shell may not have saved the last change yet.
      const look = this.styleFor?.id === id ? this.styleFor.style : opened.style;
      let cfg = ownRenderConfig(look, frame);
      const cap = this.opts.cols;
      if (cap !== undefined && cap < cfg.cols) {
        const g = gridFor(cap, frame);
        cfg = { ...cfg, cols: g.width, rows: g.height };
      }
      await loadFont(cfg.font, cfg.charsetText);
      if (stale()) return player?.dispose();
      if (!this.opts.live && player?.kind === 'video') {
        await player.seek(Math.min(1, player.duration / 4)); // a still or peek: not the black first frame
        if (stale()) return player.dispose();
      }
      this.themeBroken = false;
      this.reported = false;
      const renderer = this.useRenderer(
        cfg.cols,
        cfg.rows,
        cfg.font,
        cfg.style,
        cfg.cellAspect,
        cfg.fit,
      );
      this.leaveCode();
      if (player) {
        this.leaveOwn(renderer);
        player.muted = true; // never any sound
        if (player.kind === 'video') player.loop = true;
        const links = this.linksFor?.id === id ? this.linksFor.links : opened.links;
        const run: OwnRun = {
          id,
          token: opened.info.token,
          player,
          look: new OwnReactions(links),
          style: look,
          base: cfg.style,
          dirty: false,
          applied: { gammaAdd: 0, detailAdd: 0, night: 0 },
          baseCols: cfg.cols,
          frame,
          gridStep: 0,
          canSound: opened.info.kind === 'video' && opened.info.hasAudio,
          sound: look.sound,
          volume: look.volume,
        };
        player.onFrame(() => {
          run.dirty = true;
        });
        renderer.setSource(player.source, { opaque: player.opaque });
        this.own = run;
        this.opts.host.style.overflow = 'hidden'; // the shifted picture must not leave its box
      } else if (this.own) {
        this.own.style = look;
        this.own.base = cfg.style;
        this.own.applied = { gammaAdd: 0, detailAdd: 0, night: 0 };
        this.own.baseCols = cfg.cols;
        this.own.frame = frame;
        this.own.gridStep = 0;
        this.own.sound = look.sound;
        this.own.volume = look.volume;
      }
      this.entry = null;
      this.runner = null;
      this.surface = null;
      this.surfaceRamp = null;
      this.cellAspect = cfg.cellAspect;
      this.pointer = new PointerInput({ pointerX: 0, pointerY: 0 });
      this.pointer.setGate(this.gate);
      this.clock.suspend();
      this.fit();
      this.applyRunning();
      this.syncPlayer();
      this.ownToken = token;
      // A colour changed while the file was being opened is not lost.
      if (this.styleFor?.id === id) this.recolourOwn(id, this.styleFor.style);
    } catch (err) {
      player?.dispose();
      throw err;
    }
  }

  // ---- code theme (runs in the sandbox, see ./sandbox) -----------------------------------------

  /** Shows a code theme: the sandbox evaluates it, the renderer is set up from what it declares. */
  private async setCode(
    id: string,
    source: string,
    reacts: readonly ThemeReaction[],
    token: number,
  ): Promise<void> {
    this.leaveCode();
    const stale = (): boolean => token !== this.loadToken || this.disposed;
    const scene = new SandboxScene({
      reacts,
      onFail: (f) => this.sceneFailed(id, f),
    });
    let meta: SceneMeta;
    try {
      meta = await scene.start(source, 1);
    } catch {
      scene.dispose();
      return; // the failure was reported by `onFail` (or the view was closed)
    }
    try {
      const font = { family: FONT_FAMILY, weight: meta.fontWeight };
      await loadFont(font, meta.charset);
      if (stale()) return scene.dispose();
      const style = {
        ...PRESETS.crimson,
        charset: meta.charset,
        background: meta.background ?? ([0, 0, 0] as const),
      };
      this.themeBroken = false;
      this.reported = false;
      const renderer = this.useRenderer(
        meta.cols,
        meta.rows,
        font,
        style,
        meta.cellAspect,
        'cover',
      );
      this.leaveOwn(renderer);
      this.code = { id, scene, meta, ramp: null };
      this.entry = null;
      this.runner = null;
      this.surface = null;
      this.surfaceRamp = null;
      this.cellAspect = meta.cellAspect;
      this.pointer = new PointerInput({ pointerX: 0, pointerY: 0 });
      this.pointer.setGate(this.gate);
      this.clock.suspend();
      this.fit();
      this.applyRunning();
    } catch (err) {
      scene.dispose();
      throw err;
    }
  }

  /** The sandbox ended the theme: say why, offer a restart (and a removal where there is a list). */
  private sceneFailed(id: string, failure: SceneFailure): void {
    this.themeBroken = true;
    this.hideFailure();
    this.failureBox = showSceneFailure(this.opts.host, failureText(failure.kind, failure.message), {
      restart: () => {
        this.hideFailure();
        this.setTheme(id).catch((err: unknown) => this.fail(err));
      },
      ...(this.opts.onSceneRemove ? { remove: () => this.opts.onSceneRemove?.(id) } : {}),
    });
    this.opts.onSceneFailure?.(id, failure);
  }

  private hideFailure(): void {
    this.failureBox?.remove();
    this.failureBox = null;
  }

  /** Ends the sandbox (if any) when something else takes the renderer. */
  private leaveCode(): void {
    this.hideFailure();
    const code = this.code;
    if (!code) return;
    this.code = null;
    code.scene.dispose();
    this.renderer?.setEffects(DEFAULT_EFFECTS);
  }

  /** One frame of a code theme: show the newest checked frame, ask for the next. */
  private stepCode(renderer: Renderer, code: CodeRun, t: number): void {
    if (code.scene.failed) return; // the last picture stays under the message
    if (renderer.ramp !== code.ramp) {
      code.ramp = renderer.ramp;
      code.scene.setSurface(renderer.ramp.chars, Array.from(renderer.ramp.coverage));
    }
    const frame = code.scene.takeFrame();
    const cells = renderer.cells;
    if (
      frame &&
      frame.glyphs.length === cells.glyphs.length &&
      frame.colors.length === cells.colors.length
    ) {
      cells.glyphs.set(frame.glyphs);
      cells.colors.set(frame.colors);
      renderer.setEffects(frame.effects);
    }
    code.scene.request(t, this.pointer.input);
  }

  /**
   * The look of an own entry as the page holds it; used by the next `setTheme` of that entry in
   * place of the shell's copy, which may still be one change behind while it is being saved. True
   * when the picture on screen already shows it (only its colours differed): no reload is needed.
   */
  setOwnStyle(id: string, style: OwnStyle): boolean {
    this.styleFor = { id, style };
    return this.recolourOwn(id, style);
  }

  /**
   * The saved look of an own entry changed elsewhere: a window that shows it takes it over. True
   * when the picture on screen looks different for it (not for the sound or the strength).
   */
  applyOwnLook(id: string, style: OwnStyle): boolean {
    const shown = this.own?.id === id ? lookKey(this.own.style) : null;
    if (!this.setOwnStyle(id, style) && this.own?.id === id) {
      this.setTheme(id).catch((err: unknown) => this.fail(err));
    }
    return shown !== null && shown !== lookKey(style);
  }

  /** Puts new colours on the own picture on screen; false when the change needs a reload. */
  private recolourOwn(id: string, style: OwnStyle): boolean {
    const own = this.own;
    const renderer = this.renderer;
    if (!own || !renderer || own.id !== id || this.ownToken !== this.loadToken) return false;
    const was = own.style;
    if (
      was.cols !== style.cols ||
      was.charset !== style.charset ||
      was.weight !== style.weight ||
      was.fit !== style.fit
    ) {
      return false;
    }
    const cfg = ownRenderConfig(style, own.frame);
    renderer.setStyle(cfg.style);
    own.style = style;
    own.base = cfg.style;
    own.applied = { gammaAdd: 0, detailAdd: 0, night: 0 };
    this.redrawStill();
    return true;
  }

  /** The links of the own picture on screen changed: takes effect on the next frame. */
  setOwnLinks(id: string, links: readonly ReactionLink[]): void {
    this.linksFor = { id, links };
    if (this.own?.id === id) this.own.look.setLinks(links);
  }

  /** The source values of the last frame (null = off) for the meters; null when no own picture. */
  liveSources(): Readonly<SourceValues> | null {
    return this.own ? this.own.look.sources : null;
  }

  /** Drops the own picture (if any) when something else takes the renderer. */
  private leaveOwn(renderer: Renderer): void {
    const own = this.own;
    if (!own) return;
    this.own = null;
    this.releaseSound();
    own.player.dispose();
    renderer.setSource(null);
    renderer.setEffects(DEFAULT_EFFECTS);
    this.opts.host.style.overflow = '';
    if (this.canvas) this.canvas.style.transform = '';
  }

  /** The video plays while the view runs and waits while it does not. */
  private syncPlayer(): void {
    const p = this.own?.player;
    if (!p || p.kind !== 'video') return;
    if (this.running) {
      p.muted = true; // silent until the shell names this view the owner (see `applySound`)
      p.play().catch((err: unknown) => {
        if (!(err instanceof DOMException && err.name === 'AbortError')) this.fail(err);
      });
    } else p.pause();
    this.applySound();
  }

  /**
   * The video's own sound: only while the view runs, the entry's switch is on, the file has sound
   * and the shell named this view the one owner; at the entry's volume. Everything else is silent.
   */
  private applySound(): void {
    const own = this.own;
    const p = own?.player;
    if (!own || !p || p.kind !== 'video') return;
    const wants = this.opts.sound === true && own.canSound && own.sound && this.running;
    if (wants) this.claimSound(own.id);
    else this.releaseSound();
    const gain = audibleGain(
      wants,
      own.volume,
      this.running,
      this.soundHolder,
      soundOwnerOf(own.id),
    );
    if (gain === null) {
      p.muted = true;
    } else {
      p.volume = gain;
      p.muted = false;
    }
  }

  private claimSound(entry: string): void {
    if (this.soundEntry === entry) return;
    this.releaseSound();
    this.soundEntry = entry;
    const seq = ++this.soundSeq;
    soundClaim(this.soundView, entry).then(
      (holder) => {
        if (seq !== this.soundSeq || this.disposed) return;
        this.soundHolder = holder;
        this.applySound();
      },
      () => {
        if (seq === this.soundSeq) this.soundEntry = null; // no claim: stays silent
      },
    );
  }

  private releaseSound(): void {
    if (this.soundEntry === null) return;
    this.soundEntry = null;
    this.soundHolder = null;
    this.soundSeq++;
    soundRelease(this.soundView).catch(() => undefined);
  }

  /** One frame of an own picture: upload, reactions, look, shift. */
  private stepOwn(renderer: Renderer, own: OwnRun, t: number): void {
    const tick = own.look.tick(t, this.pointer.input, this.gate, own.style.strength / 100);
    if (own.dirty) {
      own.dirty = false;
      renderer.updateSource();
    }
    if (tick.densityStep !== own.gridStep) {
      own.gridStep = tick.densityStep;
      const cap = this.opts.cols ?? COLS_MAX;
      const g = gridFor(densityCols(own.baseCols, own.gridStep, COLS_MIN, cap), own.frame);
      renderer.setGrid(g.width, g.height);
      this.fit(); // the canvas is made of the cells of the grid it shows
    }
    const gammaAdd = quantise(tick.gammaAdd, 0.02);
    const detailAdd = quantise(tick.detailAdd, 0.02);
    const night = quantise(tick.night, 0.02);
    const a = own.applied;
    if (gammaAdd !== a.gammaAdd || detailAdd !== a.detailAdd || night !== a.night) {
      own.applied = { gammaAdd, detailAdd, night };
      const base = own.base;
      renderer.setStyle({
        gamma: Math.min(5, Math.max(0.2, (base.gamma ?? 1) + gammaAdd)),
        detail: Math.min(1, Math.max(0, (base.detail ?? 0) + detailAdd)),
        exposure: (base.exposure ?? 0) - NIGHT_EXPOSURE * night,
        ...(base.color ? { color: gradeColor(base.color, night) } : {}),
      });
    }
    renderer.setEffects(own.look.effects);
    const c = this.canvas;
    if (c) {
      const sx = tick.shiftX;
      const sy = tick.shiftY;
      const grow =
        1 + 2 * PARALLAX_MAX * Math.max(Math.abs(sx), Math.abs(sy)) + ZOOM_MAX * tick.zoom;
      c.style.transform = `translate(${(-sx * PARALLAX_MAX * c.clientWidth).toFixed(2)}px, ${(-sy * PARALLAX_MAX * c.clientHeight).toFixed(2)}px) scale(${grow.toFixed(4)})`;
    }
  }

  private rebuild(
    cols: number,
    rows: number,
    font: { family: string; weight: number },
    style: Parameters<typeof createRenderer>[1]['style'],
    cellAspect: number,
    fit: FitMode,
  ): Renderer {
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'display:block;width:100%;height:100%';
    const renderer = createRenderer(canvas, {
      cols,
      rows,
      font,
      cellAspect,
      fit,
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
    return renderer;
  }

  private resizeTo(w: number, h: number): void {
    const k = this.opts.oversample ?? 1;
    const size = capRenderSize(
      Math.max(1, w * k),
      Math.max(1, h * k),
      devicePixelRatio,
      this.maxPixels,
    );
    const renderer = this.renderer;
    if (!renderer) return;
    // The picture fills its box whatever the box's shape (see `fillSurface`): the canvas is cut to
    // the cells that are seen and the page stretches it over the box.
    const { cols, rows } = renderer.cells;
    const s = fillSurface(size.width, size.height, cols, rows, this.cellAspect, FILL_STRETCH);
    renderer.resize(s.width, s.height, { cellW: s.cellW, cellH: s.cellH });
  }

  /** Sizes the canvas to its box now (the observer reports later). */
  private fit(): void {
    const c = this.canvas;
    if (!c) return;
    // The layout size: an own picture is shifted and scaled by a transform that must not count.
    const r = this.own
      ? { width: c.clientWidth, height: c.clientHeight }
      : c.getBoundingClientRect();
    this.resizeTo(r.width * devicePixelRatio, r.height * devicePixelRatio);
  }

  /** One step of the theme and one draw. */
  private frame = (nowMs: number): void => {
    const renderer = this.renderer;
    if (!renderer) return;
    if (!this.opts.driven) this.rafId = requestAnimationFrame(this.frame);
    const cap = this.fpsCap;
    if (cap !== undefined && cap > 0) {
      if (nowMs + 1 < this.nextDraw) return;
      const interval = 1000 / cap;
      // On schedule the next frame is one interval later; after a stall it catches up once.
      this.nextDraw = Math.max(this.nextDraw + interval, nowMs + 1 - interval);
    }
    const t = this.clock.tick(nowMs);
    this.step(renderer, t);
    try {
      renderer.draw(t);
      this.answerAccent();
    } catch (err) {
      this.fail(err);
    }
    this.frames++;
    this.firstFrameEpochMs ??= performance.timeOrigin + performance.now();
    this.window.push(nowMs);
  };

  private accentWanted: ((rgb: Rgb) => void) | null = null;

  /** Asks once for the colour of the picture: the next drawn frame answers through `done`. */
  requestAccent(done: (rgb: Rgb) => void): void {
    this.accentWanted = done;
  }

  /**
   * The colour of the picture right now, for a view that is not drawing (a wallpaper covered by
   * windows is paused): one frame is drawn for it without advancing the theme. `null` when there
   * is nothing to draw yet.
   */
  accentNow(): Rgb | null {
    const renderer = this.renderer;
    const canvas = this.canvas;
    if (!renderer || !canvas || this.themeBroken) return null;
    const t = this.clock.time;
    this.step(renderer, t);
    try {
      renderer.draw(t);
    } catch {
      return null;
    }
    return sampleAccent(canvas);
  }

  private answerAccent(): void {
    const done = this.accentWanted;
    if (!done || !this.canvas) return;
    this.accentWanted = null;
    const rgb = sampleAccent(this.canvas);
    if (rgb) done(rgb);
  }

  /** One frame for a view whose owner runs the loop; does nothing while the view is not running. */
  frameAt(nowMs: number): void {
    if (this.running) this.frame(nowMs);
  }

  private step(renderer: Renderer, t: number): void {
    try {
      const grid = renderer.cells;
      if (this.opts.debugMarker) {
        fillMarker(grid.glyphs, grid.colors, grid.cols, grid.rows, renderer.ramp.lut);
        return;
      }
      this.pointer.easeStep(t * 1000); // the gaze never jumps when the pointer comes or goes
      if (this.code) {
        this.stepCode(renderer, this.code, t);
        return;
      }
      if (this.own) {
        if (!this.themeBroken) this.stepOwn(renderer, this.own, t);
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
    this.syncPlayer();
    if (should) {
      this.window.reset();
      this.nextDraw = 0;
      if (this.opts.live) this.poll.start();
      if (!this.opts.driven) this.rafId = requestAnimationFrame(this.frame);
    } else {
      cancelAnimationFrame(this.rafId);
      this.poll.stop();
      this.pointer.suspend();
      this.clock.suspend(); // the theme continues from where it stopped
    }
  }

  /** What the own file on show is; null for a theme. */
  get ownKind(): OwnKind | null {
    return this.own?.player.kind ?? null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.setActive(false);
    this.disposed = true;
    this.leaveCode();
    this.soundOff?.();
    this.soundOff = null;
    this.releaseSound();
    this.own?.player.dispose();
    this.own = null;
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
