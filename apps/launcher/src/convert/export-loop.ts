/**
 * The export loop: pull a decoded source frame, let the renderer draw the output frame straight into
 * shared memory, push it to the encoder. It knows nothing about Tauri: `LoopIo` is the two commands
 * that move slot numbers, which keeps the loop testable.
 *
 * Guarantees
 * - exactly `frames` frames are rendered and pushed, in order: none dropped, none repeated here
 *   (repeating the last source frame when the source ends a hair early is the decoder's job);
 * - back-pressure: at most one push is in flight, and a sink slot is rewritten only after its push
 *   finished; a source slot goes back to the decoder only after the renderer has uploaded it;
 * - the event loop is yielded to at least every `YIELD_EVERY_MS`, so a long export never freezes the
 *   window (the awaits on the IPC calls yield too, but only when the calls are slow).
 */
import type { FrameRenderer } from './backend';

export interface LoopIo {
  /** Slot of the next decoded frame, -1 at the end of the stream. `release`: a slot to hand back. */
  pull(seq: number, release: number | null): Promise<number>;
  /** The output frame in sink slot `slot` is ready; resolves when the encoder has taken it. */
  push(seq: number, slot: number): Promise<void>;
}

export interface LoopParams {
  frames: number;
  /** Exact frame rate as a fraction. */
  fpsNum: number;
  fpsDen: number;
  startSec: number;
  srcWidth: number;
  srcHeight: number;
  srcBytes: number;
  outBytes: number;
  src: Uint8Array[];
  sink: Uint8Array[];
}

export interface LoopHooks {
  isCancelled(): boolean;
  /** Called after each frame was handed to the push (frames done so far). */
  onFrame?(done: number): void;
  /** Overridable for tests. */
  yieldNow?: () => Promise<void>;
  now?: () => number;
}

export type LoopResult =
  | { kind: 'complete'; frames: number; renderMs: number }
  | { kind: 'cancelled'; frames: number }
  /** The decoder ended before `frames`: the caller asks Rust why. */
  | { kind: 'source-ended'; frames: number }
  | { kind: 'renderer-failed'; frames: number; error: unknown }
  | { kind: 'io-failed'; frames: number; error: unknown };

const YIELD_EVERY_MS = 8;

/** A macrotask yield that is not throttled in a background window (unlike `setTimeout`). */
export function yieldToEventLoop(): Promise<void> {
  return new Promise<void>((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      ch.port1.close();
      resolve();
    };
    ch.port2.postMessage(0);
  });
}

export async function runExportLoop(
  io: LoopIo,
  p: LoopParams,
  renderer: FrameRenderer,
  hooks: LoopHooks,
): Promise<LoopResult> {
  const yieldNow = hooks.yieldNow ?? ((): Promise<void> => yieldToEventLoop());
  const now = hooks.now ?? ((): number => performance.now());
  // One view per slot, made once: the renderer may key a cache on the identity of the array.
  const srcViews = p.src.map((s) => s.subarray(0, p.srcBytes));
  const sinkViews = p.sink.map((s) => s.subarray(0, p.outBytes));
  const toRelease: number[] = [];
  let pullSeq = 0;
  let pushSeq = 0;
  let done = 0;
  let renderMs = 0;
  const pull = (): Promise<number> => {
    const release = toRelease.shift() ?? null;
    const call = io.pull(pullSeq++, release);
    call.catch(() => undefined); // surfaced where it is awaited
    return call;
  };
  let next = p.frames > 0 ? pull() : Promise.resolve(-1);
  let pushing: Promise<void> = Promise.resolve();
  let lastYield = now();
  try {
    for (let i = 0; i < p.frames; i++) {
      if (hooks.isCancelled()) return { kind: 'cancelled', frames: done };
      const slot = await next;
      if (slot < 0) {
        await pushing;
        return hooks.isCancelled()
          ? { kind: 'cancelled', frames: done }
          : { kind: 'source-ended', frames: done };
      }
      if (i + 1 < p.frames) next = pull();
      const src = srcViews[slot];
      const out = sinkViews[i % sinkViews.length];
      if (!src || !out) throw new Error('internal: bad slot');
      const t0 = now();
      try {
        renderer.render(src, p.srcWidth, p.srcHeight, p.startSec + (i * p.fpsDen) / p.fpsNum, out);
      } catch (error) {
        return { kind: 'renderer-failed', frames: done, error };
      }
      renderMs += now() - t0;
      toRelease.push(slot);
      await pushing; // the previous frame's push: also frees the sink slot used two frames ago
      pushing = io.push(pushSeq++, i % sinkViews.length);
      pushing.catch(() => undefined);
      done++;
      hooks.onFrame?.(done);
      if (now() - lastYield >= YIELD_EVERY_MS) {
        await yieldNow();
        lastYield = now();
      }
    }
    await pushing;
    return { kind: 'complete', frames: done, renderMs };
  } catch (error) {
    return hooks.isCancelled()
      ? { kind: 'cancelled', frames: done }
      : { kind: 'io-failed', frames: done, error };
  }
}
