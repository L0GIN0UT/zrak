/// <reference types="node" />
/* eslint-disable no-restricted-imports, no-restricted-globals --
   Test helper for the heap-per-frame check: it needs node's gc, heap numbers and a clock. */
import { runInNewContext } from 'node:vm';
import { setFlagsFromString } from 'node:v8';

/** `gc()` when the runtime can force a collection (`--expose-gc`, or enabled here at run time); else null. */
export function getGc(): (() => void) | null {
  const given = (globalThis as { gc?: () => void }).gc;
  if (typeof given === 'function') return given;
  try {
    setFlagsFromString('--expose-gc');
    const gc: unknown = runInNewContext('gc');
    return typeof gc === 'function' ? (gc as () => void) : null;
  } catch {
    return null;
  }
}

const heapUsed = (): number => process.memoryUsage().heapUsed;

export interface HeapProbe {
  /** Median heap bytes allocated per call of `frame`, over the windows no collection touched. */
  readonly bytesPerFrame: number;
  /** Windows that ran without a collection (the sample size of the median). */
  readonly windows: number;
}

/**
 * Measures the heap bytes one call of `frame` leaves behind. The frame runs in windows of `frames`
 * calls; a window is dropped when the heap shrank at any point (a collection ran), and the cost of
 * reading the heap itself is calibrated away. Returns null when no collection can be forced.
 */
export function measureHeapPerFrame(
  frame: () => void,
  {
    frames = 40,
    tries = 120,
    warmup = 60,
  }: { frames?: number; tries?: number; warmup?: number } = {},
): HeapProbe | null {
  const gc = getGc();
  if (!gc) return null;
  for (let i = 0; i < warmup; i++) frame();
  const window = (run: () => void): number | null => {
    gc();
    let prev = heapUsed();
    const first = prev;
    for (let i = 0; i < frames; i++) {
      run();
      const now = heapUsed();
      if (now < prev) return null;
      prev = now;
    }
    return (prev - first) / frames;
  };
  const median = (xs: number[]): number => {
    const s = [...xs].sort((a, b) => a - b);
    return s[s.length >> 1] as number;
  };
  const collect = (run: () => void): number[] => {
    const out: number[] = [];
    for (let k = 0; k < tries && out.length < 15; k++) {
      const v = window(run);
      if (v !== null) out.push(v);
    }
    return out;
  };
  const overhead = median(collect(() => {}));
  const samples = collect(frame);
  if (samples.length === 0) return null;
  return { bytesPerFrame: Math.max(0, median(samples) - overhead), windows: samples.length };
}
