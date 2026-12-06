/**
 * The live ASCII preview of the opened file: one engine renderer on a canvas inside the preview box,
 * fed by a `Player`. It draws only when something changed (a new frame, a style change, a resize) or
 * while the video plays, and not at all while the converter is hidden.
 */
import { createRenderer, loadFont, type Renderer } from '@asci/engine';
import { volumeGain } from '../../model/own';
import type { Player } from './media';
import type { RenderConfig } from './style-model';

export interface PreviewOptions {
  host: HTMLElement;
  /** The playhead moved (seconds). */
  onTime(t: number): void;
  /** Playback stopped by itself (the end of the range, loop off). */
  onEnded(): void;
  onError(err: unknown): void;
  /** The grid actually drawn changed. */
  onGrid(cols: number, rows: number): void;
}

export interface PreviewSetup {
  config: RenderConfig;
  /** Output frame size: only its shape matters for the preview, the export uses the pixels. */
  alpha: boolean;
}

function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
}

export class Preview {
  private readonly glCanvas = document.createElement('canvas');
  private readonly flat = document.createElement('canvas');
  private flatCtx: CanvasRenderingContext2D | null = null;
  private flatBytes: Uint8Array<ArrayBuffer> | null = null;
  private renderer: Renderer | null = null;
  private readonly observer: ResizeObserver;
  private player: Player | null = null;
  private applied: {
    weight: number;
    family: string;
    charset: string;
    cols: number;
    rows: number;
  } | null = null;
  private alphaMode = false;
  private sourceDirty = false;
  private dirty = false;
  private active = true;
  private wantPlay = false;
  private loop = true;
  private range: { start: number; end: number } | null = null;
  private raf = 0;
  private token = 0;
  private disposed = false;
  private lastW = 0;
  private lastH = 0;

  constructor(private readonly opts: PreviewOptions) {
    for (const c of [this.glCanvas, this.flat]) {
      c.className = 'out-canvas';
      c.setAttribute('aria-hidden', 'true');
    }
    this.flat.hidden = true;
    opts.host.append(this.glCanvas, this.flat);
    this.observer = new ResizeObserver((entries) => {
      const box = entries[0];
      if (!box) return;
      const px = box.devicePixelContentBoxSize?.[0];
      const w = px ? px.inlineSize : box.contentRect.width * devicePixelRatio;
      const h = px ? px.blockSize : box.contentRect.height * devicePixelRatio;
      this.resizeTo(w, h);
    });
    this.observer.observe(opts.host, { box: 'device-pixel-content-box' });
  }

  get playing(): boolean {
    return this.player?.playing ?? false;
  }

  get time(): number {
    return this.player?.time ?? 0;
  }

  private fail(err: unknown): void {
    this.opts.onError(err);
  }

  // ---- source ------------------------------------------------------------------------------------

  setPlayer(player: Player | null): void {
    this.player?.dispose();
    this.player = player;
    this.wantPlay = false;
    if (player) {
      player.onFrame(() => {
        this.sourceDirty = true;
        this.invalidate();
      });
      try {
        this.renderer?.setSource(player.source, { opaque: player.opaque });
      } catch (err) {
        this.fail(err);
      }
    } else {
      try {
        this.renderer?.setSource(null);
      } catch (err) {
        this.fail(err);
      }
    }
    this.sourceDirty = false;
    this.invalidate();
  }

  // ---- look --------------------------------------------------------------------------------------

  /** Applies a look. Later calls win; a font or charset change waits for the font to load. */
  async configure(setup: PreviewSetup): Promise<void> {
    const token = ++this.token;
    const cfg = setup.config;
    try {
      if (!this.renderer) {
        await loadFont(cfg.font, cfg.charsetText);
        if (token !== this.token || this.disposed) return;
        this.createEngine(cfg, setup.alpha);
      } else {
        const a = this.applied;
        if (a && (a.weight !== cfg.font.weight || a.charset !== cfg.charsetText)) {
          await loadFont(cfg.font, cfg.charsetText);
          if (token !== this.token || this.disposed) return;
        }
        this.patchEngine(cfg, setup.alpha);
      }
    } catch (err) {
      this.fail(err);
      return;
    }
    this.invalidate();
  }

  private createEngine(cfg: RenderConfig, alpha: boolean): void {
    const renderer = createRenderer(this.glCanvas, {
      cols: cfg.cols,
      rows: cfg.rows,
      font: cfg.font,
      cellAspect: cfg.cellAspect,
      style: cfg.style,
      fit: cfg.fit,
      onError: (e) => this.fail(e),
      onContextRestored: () => this.invalidate(),
    });
    renderer.setEffects(cfg.effects);
    this.renderer = renderer;
    this.applied = {
      weight: cfg.font.weight,
      family: cfg.font.family,
      charset: cfg.charsetText,
      cols: cfg.cols,
      rows: cfg.rows,
    };
    if (this.player) renderer.setSource(this.player.source, { opaque: this.player.opaque });
    this.applyAlphaMode(alpha);
    this.resizeTo(
      this.opts.host.clientWidth * devicePixelRatio,
      this.opts.host.clientHeight * devicePixelRatio,
    );
    this.opts.onGrid(cfg.cols, cfg.rows);
  }

  private patchEngine(cfg: RenderConfig, alpha: boolean): void {
    const r = this.renderer;
    if (!r) return;
    const a = this.applied;
    if (a && (a.weight !== cfg.font.weight || a.family !== cfg.font.family)) r.setFont(cfg.font);
    r.setStyle(cfg.style);
    if (a && (a.cols !== cfg.cols || a.rows !== cfg.rows)) {
      r.setGrid(cfg.cols, cfg.rows);
      this.opts.onGrid(cfg.cols, cfg.rows);
    }
    r.setFit(cfg.fit);
    r.setEffects(cfg.effects);
    this.applied = {
      weight: cfg.font.weight,
      family: cfg.font.family,
      charset: cfg.charsetText,
      cols: cfg.cols,
      rows: cfg.rows,
    };
    this.applyAlphaMode(alpha);
  }

  /** A transparent target is previewed through an output buffer shown on a checkerboard. */
  private applyAlphaMode(alpha: boolean): void {
    const r = this.renderer;
    if (!r || alpha === this.alphaMode) return;
    this.alphaMode = alpha;
    this.glCanvas.hidden = alpha;
    this.flat.hidden = !alpha;
    if (alpha) {
      this.flatCtx ??= this.flat.getContext('2d');
      const w = Math.max(1, this.lastW);
      const h = Math.max(1, this.lastH);
      this.flat.width = w;
      this.flat.height = h;
      this.flatBytes = null;
      r.setOutput({ width: w, height: h, alpha: true });
    } else {
      r.setOutput(null);
      r.resize(Math.max(1, this.lastW), Math.max(1, this.lastH));
    }
  }

  private resizeTo(w: number, h: number): void {
    const pw = Math.max(1, Math.round(w));
    const ph = Math.max(1, Math.round(h));
    this.lastW = pw;
    this.lastH = ph;
    const r = this.renderer;
    if (!r) return;
    try {
      if (this.alphaMode) {
        this.flat.width = pw;
        this.flat.height = ph;
        this.flatBytes = null;
        r.setOutput({ width: pw, height: ph, alpha: true });
      } else {
        r.resize(pw, ph);
      }
    } catch (err) {
      this.fail(err);
    }
    this.invalidate();
  }

  // ---- playback ----------------------------------------------------------------------------------

  setRange(range: { start: number; end: number } | null, loop: boolean): void {
    this.range = range;
    this.loop = loop;
  }

  async play(): Promise<void> {
    const p = this.player;
    if (!p || p.kind === 'image') return;
    this.wantPlay = true;
    const r = this.range;
    if (r && (p.time < r.start || p.time >= r.end - 0.03)) await p.seek(r.start);
    try {
      await p.play();
    } catch (err) {
      this.wantPlay = false;
      this.fail(err);
      return;
    }
    this.invalidate();
  }

  pause(): void {
    this.wantPlay = false;
    this.player?.pause();
  }

  async seek(t: number): Promise<void> {
    await this.player?.seek(t);
    this.opts.onTime(this.player?.time ?? 0);
  }

  setMuted(muted: boolean): void {
    if (this.player) this.player.muted = muted;
  }

  /** Preview volume in percent; set before the sound is switched on so it never starts louder. */
  setVolume(percent: number): void {
    if (this.player) this.player.volume = volumeGain(percent);
  }

  /** Stops drawing and pauses playback while the converter is not on screen. */
  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    if (!active) {
      if (this.player?.playing) this.player.pause();
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    } else {
      if (this.wantPlay) void this.player?.play().catch(() => undefined);
      this.invalidate();
    }
  }

  // ---- drawing -----------------------------------------------------------------------------------

  invalidate(): void {
    this.dirty = true;
    if (this.raf === 0 && this.active && !this.disposed) {
      this.raf = requestAnimationFrame(this.frame);
    }
  }

  private readonly frame = (): void => {
    this.raf = 0;
    const r = this.renderer;
    const p = this.player;
    if (!r || this.disposed || !this.active) return;
    if (p && p.kind === 'video') this.keepInRange(p);
    const playing = p?.playing ?? false;
    if (this.dirty || playing) {
      this.dirty = false;
      try {
        if (this.sourceDirty) {
          r.updateSource();
          this.sourceDirty = false;
        }
        r.draw(p?.time ?? 0);
        if (this.alphaMode) this.blitAlpha(r);
      } catch (err) {
        this.fail(err);
      }
      if (p) this.opts.onTime(p.time);
    }
    if (playing) this.invalidate();
  };

  /**
   * The picture as the export would draw it: the same renderer, style and source, at exactly
   * `width` x `height` (top-down RGBA). The end-to-end check compares these bytes with an exported
   * file; the on-screen state is restored afterwards.
   */
  captureAt(width: number, height: number, alpha: boolean, time: number): Uint8Array | null {
    const r = this.renderer;
    if (!r || this.disposed) return null;
    try {
      r.setOutput({ width, height, alpha });
      if (this.sourceDirty) {
        r.updateSource();
        this.sourceDirty = false;
      }
      r.draw(time);
      const bytes = new Uint8Array(width * height * 4);
      r.readPixelsInto(bytes);
      return bytes;
    } catch (err) {
      this.fail(err);
      return null;
    } finally {
      try {
        if (this.alphaMode) {
          r.setOutput({
            width: Math.max(1, this.lastW),
            height: Math.max(1, this.lastH),
            alpha: true,
          });
        } else {
          r.setOutput(null);
          r.resize(Math.max(1, this.lastW), Math.max(1, this.lastH));
        }
      } catch (err) {
        this.fail(err);
      }
      this.invalidate();
    }
  }

  private blitAlpha(r: Renderer): void {
    const ctx = this.flatCtx;
    if (!ctx) return;
    const w = this.flat.width;
    const h = this.flat.height;
    this.flatBytes ??= new Uint8Array(new ArrayBuffer(w * h * 4));
    r.readPixelsInto(this.flatBytes);
    ctx.putImageData(
      new ImageData(new Uint8ClampedArray(this.flatBytes.buffer, 0, w * h * 4), w, h),
      0,
      0,
    );
  }

  /** Loops inside the trim, or stops at its end. */
  private keepInRange(p: Player): void {
    const range = this.range;
    const end = range ? range.end : p.duration;
    const start = range ? range.start : 0;
    const atEnd =
      p.time >= end - 0.02 || (!p.playing && this.wantPlay && p.time >= p.duration - 0.05);
    if (!atEnd || !this.wantPlay) return;
    if (this.loop) {
      void p.seek(start).then(() => (p.playing ? undefined : p.play().catch(() => undefined)));
    } else {
      this.wantPlay = false;
      p.pause();
      this.opts.onEnded();
    }
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.observer.disconnect();
    this.player?.dispose();
    this.player = null;
    this.renderer?.dispose();
    this.renderer = null;
    releaseCanvas(this.glCanvas);
    this.glCanvas.remove();
    this.flat.remove();
  }
}
