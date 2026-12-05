/** Pure helpers for frame sources and output sizes, split out so they run without a GL context. */

/**
 * A decoded frame as a raw RGBA8 buffer, rows top to bottom, `width * height * 4` bytes at least.
 * Straight (non-premultiplied) alpha, sRGB, exactly like a DOM image source.
 */
export interface RawFrame {
  data: Uint8Array | Uint8ClampedArray;
  width: number;
  height: number;
}

/** Everything `setSource` accepts: any WebGL texture source (image, video, VideoFrame, bitmap, canvas) or a raw buffer. */
export type FrameSource = TexImageSource | RawFrame;

export interface SourceOptions {
  /**
   * The source has no transparency (alpha is 255 everywhere). The frame then goes straight into
   * the mipmapped source texture: no premultiply pass, no second texture, about half the GPU work
   * per frame. The output is byte-identical to the general path for an opaque frame; a source
   * that is NOT opaque but claims to be gets its alpha ignored. Default: true for a video element
   * and for a VideoFrame without an alpha plane, false for everything else.
   */
  opaque?: boolean;
}

/** Fixed-size render target that replaces the canvas as the destination of `draw()`. */
export interface OutputSpec {
  /** Exact output size in pixels, positive integers (odd sizes work). */
  width: number;
  height: number;
  /**
   * Transparent output with straight (un-premultiplied) alpha: pixels without ink are fully
   * transparent, `Style.background` is ignored and glyph edges keep the full glyph colour with a
   * partial alpha (no dark halo). Default false: `Style.background` is baked in, alpha is 255.
   */
  alpha?: boolean;
}

export interface ResolvedOutput {
  readonly width: number;
  readonly height: number;
  readonly alpha: boolean;
}

const positive = (v: unknown): number => (typeof v === 'number' && v > 0 ? v : 0);

export function isRawFrame(src: unknown): src is RawFrame {
  return (
    typeof src === 'object' &&
    src !== null &&
    ArrayBuffer.isView((src as { data?: unknown }).data) &&
    typeof (src as { width?: unknown }).width === 'number'
  );
}

/** Intrinsic size of a frame source, written in place (no allocation). 0 x 0 when it has none yet. */
export function readFrameSize(src: FrameSource, out: { w: number; h: number }): void {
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

/** Throws for a raw frame whose size or buffer is unusable. */
export function checkRawFrame(frame: RawFrame): void {
  const { width, height, data } = frame;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error(`Raw frame size must be positive integers, got ${width}x${height}`);
  }
  const need = width * height * 4;
  if (data.byteLength < need) {
    throw new Error(`Raw frame ${width}x${height} needs ${need} bytes, got ${data.byteLength}`);
  }
}

/** The opaque hint used when the caller gives none (see SourceOptions.opaque). */
export function defaultOpaque(src: FrameSource): boolean {
  if (typeof HTMLVideoElement !== 'undefined' && src instanceof HTMLVideoElement) return true;
  const format = (src as { format?: unknown }).format;
  // VideoFrame pixel formats with an alpha plane end in 'A' (I420A, RGBA, BGRA); RGBX/NV12 do not.
  if (typeof VideoFrame !== 'undefined' && src instanceof VideoFrame) {
    return typeof format === 'string' && !format.endsWith('A');
  }
  return false;
}

/** Validates an output size against the GPU limit and returns the frozen, defaulted spec. */
export function resolveOutput(spec: OutputSpec, limit: number): ResolvedOutput {
  const { width, height } = spec;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error(`Output size must be positive integers, got ${width}x${height}`);
  }
  if (width > limit || height > limit) {
    throw new Error(`Output ${width}x${height} exceeds the GPU limit of ${limit}px per side`);
  }
  return Object.freeze({ width, height, alpha: spec.alpha === true });
}
