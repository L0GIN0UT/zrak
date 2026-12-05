import { describe, expect, it } from 'vitest';
import type { ExportFormat, ExportSpec } from './backend';
import { estimateExport, STARTUP_SEC } from './estimate';

type Spec = Omit<ExportSpec, 'output'>;

const base = (format: ExportFormat, over: Partial<Spec> = {}): Spec => ({
  source: 's',
  format,
  width: 1920,
  height: 1080,
  fps: 30,
  startSec: 0,
  endSec: 10,
  keepAudio: false,
  ...over,
});

const FORMATS: ExportFormat[] = ['mp4', 'prores4444', 'png-sequence', 'gif'];

describe('estimateExport for a picture', () => {
  for (const f of ['png', 'jpg'] as const) {
    it(`${f}: one frame, a size range around the estimate`, () => {
      const e = estimateExport(base(f, { fps: 1, endSec: 1 }));
      expect(e.bytes).toBeGreaterThan(0);
      expect(e.bytesLow).toBeLessThanOrEqual(e.bytes);
      expect(e.bytesHigh).toBeGreaterThanOrEqual(e.bytes);
      expect(e.seconds).toBeLessThan(10);
    });
  }
  it('a jpg is smaller than a png of the same size', () => {
    const png = estimateExport(base('png', { fps: 1, endSec: 1 })).bytes;
    const jpg = estimateExport(base('jpg', { fps: 1, endSec: 1 })).bytes;
    expect(jpg).toBeLessThan(png);
  });
});

describe('estimateExport', () => {
  it('grows with length, pixels and frame rate, for every format', () => {
    for (const f of FORMATS) {
      const a = estimateExport(base(f));
      expect(estimateExport(base(f, { endSec: 20 })).bytes).toBeGreaterThan(a.bytes);
      expect(estimateExport(base(f, { endSec: 20 })).seconds).toBeGreaterThan(a.seconds);
      expect(estimateExport(base(f, { width: 3840, height: 2160 })).bytes).toBeGreaterThan(a.bytes);
      expect(estimateExport(base(f, { fps: 60 })).bytes).toBeGreaterThan(a.bytes);
      expect(a.bytes).toBeGreaterThan(0);
      expect(a.seconds).toBeGreaterThan(STARTUP_SEC);
      expect(a.bytesLow).toBeLessThan(a.bytes);
      expect(a.bytesHigh).toBeGreaterThan(a.bytes);
    }
  });

  it('is exactly proportional to the frame count apart from the fixed costs', () => {
    const one = estimateExport(base('png-sequence', { endSec: 10 })).bytes;
    const two = estimateExport(base('png-sequence', { endSec: 20 })).bytes;
    expect(two / one).toBeCloseTo(2, 5);
  });

  it('adds audio only where the format carries it and the user keeps it', () => {
    const silent = estimateExport(base('mp4')).bytes;
    expect(estimateExport(base('mp4', { keepAudio: true })).bytes).toBeGreaterThan(silent);
    expect(estimateExport(base('gif', { keepAudio: true })).bytes).toBe(
      estimateExport(base('gif')).bytes,
    );
    expect(estimateExport(base('png-sequence', { keepAudio: true })).bytes).toBe(
      estimateExport(base('png-sequence')).bytes,
    );
  });

  it('never returns NaN or a negative number for odd input', () => {
    for (const f of FORMATS) {
      for (const spec of [
        base(f, { startSec: 5, endSec: 5 }),
        base(f, { width: 0, height: 0 }),
        base(f, { endSec: 3 * 3600 }),
      ]) {
        const e = estimateExport(spec);
        expect(Number.isFinite(e.bytes) && e.bytes >= 0).toBe(true);
        expect(Number.isFinite(e.seconds) && e.seconds >= 0).toBe(true);
      }
    }
  });
});
