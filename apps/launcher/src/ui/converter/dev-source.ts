/**
 * DEVELOPMENT ONLY (reached through `import.meta.env.DEV` in `media.ts`). A generated clip for the
 * converter in a plain browser tab: no file, no decoder. `previewUrl` has the form
 * `dev:video?w=1920&h=1080&dur=15&fps=30` (or `dev:image?...`); the picture is drawn from the time.
 */
import type { SourceInfo } from '../../convert/backend';
import type { Player } from './media';

const PREVIEW_LONG_SIDE = 960;

function params(url: string): URLSearchParams {
  const q = url.indexOf('?');
  return new URLSearchParams(q >= 0 ? url.slice(q + 1) : '');
}

/** Draws frame `t` (seconds) of the generated clip: a red eye-like disc, sweeping light, soft bars. */
export function drawDevFrame(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  alpha = false,
): void {
  ctx.clearRect(0, 0, w, h);
  if (!alpha) {
    ctx.fillStyle = '#05070a';
    ctx.fillRect(0, 0, w, h);
  }
  const m = Math.min(w, h);
  const cx = w / 2 + Math.sin(t * 0.9) * m * 0.06;
  const cy = h / 2 + Math.cos(t * 0.7) * m * 0.04;
  // sclera
  const sclera = ctx.createRadialGradient(cx, cy, m * 0.05, cx, cy, m * 0.62);
  sclera.addColorStop(0, '#f4eeee');
  sclera.addColorStop(0.55, '#c9a9a9');
  sclera.addColorStop(1, 'rgba(60,10,16,0)');
  ctx.fillStyle = sclera;
  ctx.beginPath();
  ctx.ellipse(cx, cy, m * 0.62, m * 0.34, 0, 0, Math.PI * 2);
  ctx.fill();
  // iris
  const iris = ctx.createRadialGradient(cx, cy, m * 0.03, cx, cy, m * 0.3);
  iris.addColorStop(0, '#120305');
  iris.addColorStop(0.25, '#7a0f22');
  iris.addColorStop(0.7, '#d4243e');
  iris.addColorStop(1, '#3a0610');
  ctx.fillStyle = iris;
  ctx.beginPath();
  ctx.arc(cx, cy, m * 0.3, 0, Math.PI * 2);
  ctx.fill();
  // fibres
  ctx.strokeStyle = 'rgba(255,170,160,0.35)';
  ctx.lineWidth = Math.max(1, m * 0.004);
  for (let i = 0; i < 48; i++) {
    const a = (i / 48) * Math.PI * 2 + t * 0.15;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * m * 0.09, cy + Math.sin(a) * m * 0.09);
    ctx.lineTo(cx + Math.cos(a) * m * 0.29, cy + Math.sin(a) * m * 0.29);
    ctx.stroke();
  }
  // pupil and highlight
  ctx.fillStyle = '#020203';
  ctx.beginPath();
  ctx.arc(cx, cy, m * (0.1 + Math.sin(t * 1.3) * 0.015), 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  ctx.beginPath();
  ctx.arc(cx - m * 0.07, cy - m * 0.08, m * 0.03, 0, Math.PI * 2);
  ctx.fill();
  // a bar that sweeps across, so motion is visible in a still frame sequence
  const x = (((t * 0.18) % 1.2) - 0.1) * w;
  const bar = ctx.createLinearGradient(x - m * 0.1, 0, x + m * 0.1, 0);
  bar.addColorStop(0, 'rgba(255,255,255,0)');
  bar.addColorStop(0.5, 'rgba(255,230,230,0.5)');
  bar.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = bar;
  ctx.fillRect(x - m * 0.1, 0, m * 0.2, h);
}

/** A source frame as RGBA (what the backend hands to the export renderer). */
export function devFrameRgba(w: number, h: number, t: number): Uint8Array {
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas is not available');
  drawDevFrame(ctx, w, h, t);
  return new Uint8Array(ctx.getImageData(0, 0, w, h).data.buffer);
}

class DevPlayer implements Player {
  readonly opaque: boolean;
  readonly width: number;
  readonly height: number;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private t = 0;
  private running = false;
  private last = 0;
  private raf = 0;
  private cb: (() => void) | null = null;
  muted = true;
  volume = 0;

  constructor(
    readonly kind: 'video' | 'image',
    info: SourceInfo,
    readonly duration: number,
  ) {
    const k = Math.min(1, PREVIEW_LONG_SIDE / Math.max(info.width, info.height));
    this.width = Math.max(2, Math.round(info.width * k));
    this.height = Math.max(2, Math.round(info.height * k));
    this.opaque = kind === 'video';
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.width;
    this.canvas.height = this.height;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas is not available');
    this.ctx = ctx;
    this.draw();
  }

  get source(): TexImageSource {
    return this.canvas;
  }
  get time(): number {
    return this.t;
  }
  get playing(): boolean {
    return this.running;
  }

  private draw(): void {
    drawDevFrame(this.ctx, this.width, this.height, this.t, this.kind === 'image');
  }

  seek(t: number): Promise<void> {
    this.t = Math.max(0, Math.min(t, this.duration));
    this.draw();
    this.cb?.();
    return Promise.resolve();
  }

  play(): Promise<void> {
    if (this.kind === 'image' || this.running) return Promise.resolve();
    this.running = true;
    this.last = performance.now();
    const step = (now: number): void => {
      if (!this.running) return;
      this.t += (now - this.last) / 1000;
      this.last = now;
      if (this.t >= this.duration) {
        this.t = this.duration;
        this.running = false;
      }
      this.draw();
      this.cb?.();
      if (this.running) this.raf = requestAnimationFrame(step);
    };
    this.raf = requestAnimationFrame(step);
    return Promise.resolve();
  }

  pause(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  onFrame(cb: () => void): void {
    this.cb = cb;
  }

  dispose(): void {
    this.pause();
    this.cb = null;
  }
}

export function openDevPlayer(info: SourceInfo): Promise<Player> {
  const q = params(info.previewUrl);
  if (q.get('fail') === '1') return Promise.reject(new Error('dev: the file cannot be decoded'));
  const kind = info.kind;
  return Promise.resolve(new DevPlayer(kind, info, kind === 'image' ? 0 : info.durationSec));
}
