import { describe, expect, it } from 'vitest';
import {
  checkRawFrame,
  defaultOpaque,
  isRawFrame,
  readFrameSize,
  resolveOutput,
  type FrameSource,
} from './source';

const size = (src: FrameSource): [number, number] => {
  const out = { w: -1, h: -1 };
  readFrameSize(src, out);
  return [out.w, out.h];
};

describe('raw frames', () => {
  const frame = { data: new Uint8Array(4 * 3 * 2), width: 3, height: 2 };

  it('are recognised by their data buffer', () => {
    expect(isRawFrame(frame)).toBe(true);
    expect(isRawFrame({ data: new Uint8ClampedArray(4), width: 1, height: 1 })).toBe(true);
    expect(isRawFrame({ width: 1, height: 1 })).toBe(false);
    expect(isRawFrame(null)).toBe(false);
  });
  it('report their size', () => {
    expect(size(frame)).toEqual([3, 2]);
  });
  it('size is read in preference order: video, natural, display, plain', () => {
    expect(
      size({ videoWidth: 7, videoHeight: 5, width: 1, height: 1 } as unknown as FrameSource),
    ).toEqual([7, 5]);
    expect(size({ displayWidth: 9, displayHeight: 4 } as unknown as FrameSource)).toEqual([9, 4]);
    expect(size({ videoWidth: 0, videoHeight: 0 } as unknown as FrameSource)).toEqual([0, 0]);
  });
  it('are validated', () => {
    expect(() => checkRawFrame(frame)).not.toThrow();
    expect(() => checkRawFrame({ ...frame, data: new Uint8Array(23) })).toThrow(/needs 24 bytes/);
    expect(() => checkRawFrame({ ...frame, width: 2.5 })).toThrow(/positive integers/);
    expect(() => checkRawFrame({ ...frame, height: 0 })).toThrow(/positive integers/);
  });
  it('are not opaque unless the caller says so', () => {
    expect(defaultOpaque(frame)).toBe(false);
  });
});

describe('output size', () => {
  it('accepts odd, vertical and 4K sizes and defaults alpha off', () => {
    for (const [w, h] of [
      [641, 361],
      [1080, 1920],
      [3840, 2160],
    ] as const) {
      const out = resolveOutput({ width: w, height: h }, 16384);
      expect(out).toEqual({ width: w, height: h, alpha: false });
      expect(Object.isFrozen(out)).toBe(true);
    }
    expect(resolveOutput({ width: 2, height: 2, alpha: true }, 16384).alpha).toBe(true);
  });
  it('rejects sizes that are not positive integers or exceed the limit', () => {
    expect(() => resolveOutput({ width: 0, height: 10 }, 4096)).toThrow(/positive integers/);
    expect(() => resolveOutput({ width: 10.5, height: 10 }, 4096)).toThrow(/positive integers/);
    expect(() => resolveOutput({ width: 5000, height: 10 }, 4096)).toThrow(/exceeds the GPU limit/);
  });
});
