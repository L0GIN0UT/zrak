import { describe, expect, it } from 'vitest';
import type { FrameRenderer } from './backend';
import { runExportLoop, type LoopIo, type LoopParams } from './export-loop';

const SRC = 4;
const SINK = 2;

function params(frames: number): LoopParams {
  return {
    frames,
    fpsNum: 30,
    fpsDen: 1,
    startSec: 2,
    srcWidth: 4,
    srcHeight: 2,
    srcBytes: 32,
    outBytes: 16,
    src: Array.from({ length: SRC }, () => new Uint8Array(32)),
    sink: Array.from({ length: SINK }, () => new Uint8Array(16)),
  };
}

/** A fake Rust side that checks the slot protocol while it moves slot numbers. */
function fakeIo(opts: {
  frames: number;
  endAt?: number;
  pushDelayMs?: number;
  failPushAt?: number;
}) {
  const free = new Set([0, 1, 2, 3]);
  const readyOrder: number[] = [];
  const log = {
    pushes: [] as number[],
    maxInFlight: 0,
    inFlight: 0,
    maxHeld: 0,
    pulled: 0,
    violations: [] as string[],
  };
  let held = 0;
  const sinkBusy = new Set<number>();
  const io: LoopIo = {
    async pull(seq, release) {
      if (seq !== log.pulled) log.violations.push(`pull out of order ${seq}`);
      if (release !== null) {
        if (free.has(release)) log.violations.push(`slot ${release} released twice`);
        free.add(release);
        held--;
      }
      await Promise.resolve();
      if (opts.endAt !== undefined && log.pulled >= opts.endAt) return -1;
      log.pulled++;
      const slot = [...free][0];
      if (slot === undefined) {
        log.violations.push('no free source slot: the page holds too many');
        return -1;
      }
      free.delete(slot);
      held++;
      log.maxHeld = Math.max(log.maxHeld, held);
      readyOrder.push(slot);
      return slot;
    },
    async push(seq, slot) {
      if (seq !== log.pushes.length) log.violations.push(`push out of order ${seq}`);
      log.inFlight++;
      log.maxInFlight = Math.max(log.maxInFlight, log.inFlight);
      sinkBusy.add(slot);
      await new Promise((r) => setTimeout(r, opts.pushDelayMs ?? 0));
      if (opts.failPushAt === seq) {
        log.inFlight--;
        throw new Error('encoder-failed: broken pipe');
      }
      log.pushes.push(slot);
      sinkBusy.delete(slot);
      log.inFlight--;
    },
  };
  return { io, log, sinkBusy };
}

function renderer(
  sinkBusy: Set<number>,
  sink: Uint8Array[],
  seen: number[],
  failAt = -1,
): FrameRenderer {
  let n = 0;
  return {
    outputLayout: 'rgba',
    render(_rgba, _w, _h, t, out) {
      if (n === failAt) throw new Error('boom');
      const slot = sink.findIndex((s) => s.buffer === out.buffer);
      if (sinkBusy.has(slot))
        throw new Error(`sink slot ${slot} rewritten while its push is in flight`);
      seen.push(t);
      out[0] = n++ & 255;
    },
  };
}

const noYield = { yieldNow: () => Promise.resolve() };

describe('runExportLoop', () => {
  it('renders exactly the requested frames, in order, with media time from the start', async () => {
    const p = params(25);
    const { io, log, sinkBusy } = fakeIo({ frames: 25 });
    const times: number[] = [];
    const r = await runExportLoop(io, p, renderer(sinkBusy, p.sink, times), {
      isCancelled: () => false,
      ...noYield,
    });
    expect(r).toMatchObject({ kind: 'complete', frames: 25 });
    expect(log.pushes).toHaveLength(25);
    expect(times).toHaveLength(25);
    expect(times[0]).toBe(2);
    expect(times[24]).toBeCloseTo(2 + 24 / 30, 9);
    expect(log.violations).toEqual([]);
  });

  it('keeps one push in flight and never rewrites a sink slot being pushed (slow encoder)', async () => {
    const p = params(12);
    const { io, log, sinkBusy } = fakeIo({ frames: 12, pushDelayMs: 4 });
    const r = await runExportLoop(io, p, renderer(sinkBusy, p.sink, []), {
      isCancelled: () => false,
      ...noYield,
    });
    expect(r.kind).toBe('complete');
    expect(log.maxInFlight).toBe(1);
    expect(log.violations).toEqual([]);
  });

  it('holds at most three source slots and returns every one it used', async () => {
    const p = params(40);
    const { io, log, sinkBusy } = fakeIo({ frames: 40 });
    await runExportLoop(io, p, renderer(sinkBusy, p.sink, []), {
      isCancelled: () => false,
      ...noYield,
    });
    expect(log.maxHeld).toBeLessThanOrEqual(3);
    expect(log.violations).toEqual([]);
  });

  it('reports a source that ends early, with the number of frames done', async () => {
    const p = params(30);
    const { io, sinkBusy } = fakeIo({ frames: 30, endAt: 7 });
    const r = await runExportLoop(io, p, renderer(sinkBusy, p.sink, []), {
      isCancelled: () => false,
      ...noYield,
    });
    expect(r).toEqual({ kind: 'source-ended', frames: 7 });
  });

  it('stops at once on cancel and does not report the failed calls as errors', async () => {
    const p = params(1000);
    const { io, sinkBusy } = fakeIo({ frames: 1000, pushDelayMs: 1 });
    let cancelled = false;
    let seen = 0;
    const base = renderer(sinkBusy, p.sink, []);
    const r = await runExportLoop(
      io,
      p,
      {
        outputLayout: 'rgba',
        render(...a) {
          base.render(...a);
          if (++seen === 10) cancelled = true;
        },
      },
      { isCancelled: () => cancelled, ...noYield },
    );
    expect(r.kind).toBe('cancelled');
    expect(seen).toBe(10);
  });

  it('turns a renderer exception into renderer-failed after the frames before it', async () => {
    const p = params(10);
    const { io, sinkBusy } = fakeIo({ frames: 10 });
    const r = await runExportLoop(io, p, renderer(sinkBusy, p.sink, [], 4), {
      isCancelled: () => false,
      ...noYield,
    });
    expect(r).toMatchObject({ kind: 'renderer-failed', frames: 4 });
  });

  it('turns a failed push into io-failed', async () => {
    const p = params(10);
    const { io, sinkBusy } = fakeIo({ frames: 10, failPushAt: 3 });
    const r = await runExportLoop(io, p, renderer(sinkBusy, p.sink, []), {
      isCancelled: () => false,
      ...noYield,
    });
    expect(r.kind).toBe('io-failed');
  });

  it('yields to the event loop at least every few milliseconds of work', async () => {
    const p = params(50);
    const { io, sinkBusy } = fakeIo({ frames: 50 });
    let clock = 0;
    let yields = 0;
    const base = renderer(sinkBusy, p.sink, []);
    await runExportLoop(
      io,
      p,
      {
        outputLayout: 'rgba',
        render(...a) {
          base.render(...a);
          clock += 5; // each frame costs 5 ms
        },
      },
      {
        isCancelled: () => false,
        now: () => clock,
        yieldNow: () => {
          yields++;
          return Promise.resolve();
        },
      },
    );
    expect(yields).toBeGreaterThanOrEqual(25);
  });

  it('handles a one-frame export (a still)', async () => {
    const p = params(1);
    const { io, log, sinkBusy } = fakeIo({ frames: 1 });
    const r = await runExportLoop(io, p, renderer(sinkBusy, p.sink, []), {
      isCancelled: () => false,
      ...noYield,
    });
    expect(r.kind).toBe('complete');
    expect(log.pushes).toEqual([0]);
  });
});
