/**
 * What the preview plays: a video element or a decoded picture behind one small interface, so the
 * preview loop does not care which it has. The sound is never started here: a video is muted until
 * the user asks for it.
 */
import type { SourceInfo } from '../../convert/backend';

export interface Player {
  readonly kind: 'video' | 'image';
  readonly width: number;
  readonly height: number;
  readonly duration: number;
  /** What the engine uploads (`setSource`). */
  readonly source: TexImageSource;
  /** No transparency: the engine may take its fast path. */
  readonly opaque: boolean;
  readonly time: number;
  readonly playing: boolean;
  muted: boolean;
  /** Playback volume, 0..1 (a picture has none). */
  volume: number;
  /** Start again at the end (a video; a picture has nothing to loop). */
  loop?: boolean;
  seek(t: number): Promise<void>;
  play(): Promise<void>;
  pause(): void;
  /** A new frame can be uploaded (playing, or a seek finished). One listener. */
  onFrame(cb: () => void): void;
  dispose(): void;
}

/** The file is fine for export but the WebView cannot show it. */
export class PreviewUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PreviewUnavailable';
  }
}

/** Longest side of a decoded picture; larger photos are scaled down on decode. */
const MAX_IMAGE_SIDE = 4096;
const LOAD_TIMEOUT_MS = 20_000;

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = window.setTimeout(() => reject(new Error(`${what}: timed out`)), ms);
    p.then(
      (v) => {
        window.clearTimeout(id);
        resolve(v);
      },
      (e: unknown) => {
        window.clearTimeout(id);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

class VideoPlayer implements Player {
  readonly kind = 'video';
  readonly opaque = true;
  private cb: (() => void) | null = null;
  private frameHandle = 0;
  private disposed = false;

  constructor(private readonly video: HTMLVideoElement) {
    video.addEventListener('seeked', () => this.cb?.());
    video.addEventListener('playing', () => this.pump());
  }

  get width(): number {
    return this.video.videoWidth;
  }
  get height(): number {
    return this.video.videoHeight;
  }
  get duration(): number {
    return Number.isFinite(this.video.duration) ? this.video.duration : 0;
  }
  get source(): TexImageSource {
    return this.video;
  }
  get time(): number {
    return this.video.currentTime;
  }
  get playing(): boolean {
    return !this.video.paused && !this.video.ended;
  }
  get muted(): boolean {
    return this.video.muted;
  }
  set muted(v: boolean) {
    this.video.muted = v;
  }
  get volume(): number {
    return this.video.volume;
  }
  set volume(v: number) {
    this.video.volume = Math.min(1, Math.max(0, v));
  }
  get loop(): boolean {
    return this.video.loop;
  }
  set loop(v: boolean) {
    this.video.loop = v;
  }

  private pump(): void {
    if (this.disposed || this.frameHandle !== 0) return;
    const step = (): void => {
      this.frameHandle = 0;
      if (this.disposed || !this.playing) return;
      this.cb?.();
      schedule();
    };
    const schedule = (): void => {
      if (this.video.requestVideoFrameCallback) {
        this.frameHandle = this.video.requestVideoFrameCallback(step);
      } else {
        this.frameHandle = requestAnimationFrame(step);
      }
    };
    schedule();
  }

  seek(t: number): Promise<void> {
    const v = this.video;
    const target = Math.max(0, Math.min(t, this.duration || t));
    if (Math.abs(v.currentTime - target) < 0.0005 && v.readyState >= 2) {
      this.cb?.();
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const done = (): void => {
        v.removeEventListener('seeked', done);
        resolve();
      };
      v.addEventListener('seeked', done);
      v.currentTime = target;
    });
  }

  play(): Promise<void> {
    return this.video.play();
  }

  pause(): void {
    this.video.pause();
  }

  onFrame(cb: () => void): void {
    this.cb = cb;
  }

  dispose(): void {
    this.disposed = true;
    this.cb = null;
    this.video.pause();
    if (this.frameHandle !== 0) {
      if (this.video.cancelVideoFrameCallback)
        this.video.cancelVideoFrameCallback(this.frameHandle);
      cancelAnimationFrame(this.frameHandle);
    }
    this.video.removeAttribute('src');
    this.video.load();
  }
}

class ImagePlayer implements Player {
  readonly kind = 'image';
  readonly duration = 0;
  readonly time = 0;
  readonly playing = false;
  muted = true;
  volume = 0;

  constructor(
    private readonly bitmap: ImageBitmap,
    readonly opaque: boolean,
  ) {}

  get width(): number {
    return this.bitmap.width;
  }
  get height(): number {
    return this.bitmap.height;
  }
  get source(): TexImageSource {
    return this.bitmap;
  }
  seek(): Promise<void> {
    return Promise.resolve();
  }
  play(): Promise<void> {
    return Promise.resolve();
  }
  pause(): void {}
  onFrame(): void {}
  dispose(): void {
    this.bitmap.close();
  }
}

async function openVideo(info: SourceInfo): Promise<Player> {
  const video = document.createElement('video');
  video.muted = true; // never autoplay sound
  video.playsInline = true;
  video.preload = 'auto';
  video.crossOrigin = 'anonymous';
  const ready = new Promise<void>((resolve, reject) => {
    video.addEventListener('loadeddata', () => resolve(), { once: true });
    video.addEventListener(
      'error',
      () => reject(new Error(video.error?.message || 'the video cannot be played')),
      { once: true },
    );
  });
  video.src = info.previewUrl;
  await withTimeout(ready, LOAD_TIMEOUT_MS, 'video');
  if (!(video.videoWidth > 0 && video.videoHeight > 0)) throw new Error('the video has no picture');
  return new VideoPlayer(video);
}

async function openImage(info: SourceInfo): Promise<Player> {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.decoding = 'async';
  img.src = info.previewUrl;
  await withTimeout(img.decode(), LOAD_TIMEOUT_MS, 'image');
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  if (!(w > 0 && h > 0)) throw new Error('the picture is empty');
  const k = Math.min(1, MAX_IMAGE_SIDE / Math.max(w, h));
  const bitmap = await createImageBitmap(
    img,
    k < 1
      ? {
          premultiplyAlpha: 'none',
          resizeWidth: Math.max(1, Math.round(w * k)),
          resizeHeight: Math.max(1, Math.round(h * k)),
          resizeQuality: 'high',
        }
      : { premultiplyAlpha: 'none' },
  );
  return new ImagePlayer(bitmap, false);
}

/** Opens the preview media of a source. Throws `PreviewUnavailable` for a format the WebView lacks. */
export async function openPlayer(info: SourceInfo): Promise<Player> {
  if (import.meta.env.DEV && info.previewUrl.startsWith('dev:')) {
    const { openDevPlayer } = await import('./dev-source');
    return openDevPlayer(info);
  }
  if (info.previewPlayable === false) {
    throw new PreviewUnavailable(info.codec ?? 'unsupported codec');
  }
  return info.kind === 'image' ? openImage(info) : openVideo(info);
}
