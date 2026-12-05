import { describe, expect, it } from 'vitest';
import {
  formatBytes,
  formatBytesRange,
  formatDims,
  formatDuration,
  formatEta,
  formatFps,
  formatFrames,
  percentOf,
  safeFileName,
  splitName,
  stemOf,
} from './format';

describe('formatDuration', () => {
  it('uses m:ss under an hour and h:mm:ss above', () => {
    expect(formatDuration(0)).toBe('0:00');
    expect(formatDuration(4.9)).toBe('0:04');
    expect(formatDuration(15)).toBe('0:15');
    expect(formatDuration(3734)).toBe('1:02:14');
    expect(formatDuration(3 * 3600)).toBe('3:00:00');
  });
  it('survives garbage', () => {
    expect(formatDuration(Number.NaN)).toBe('0:00');
    expect(formatDuration(-5)).toBe('0:00');
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe('0:00');
  });
});

describe('formatBytes', () => {
  it('writes decimal megabytes and gigabytes with a comma', () => {
    expect(formatBytes(600_000)).toBe('0,6 МБ');
    expect(formatBytes(24_400_000)).toBe('24 МБ');
    expect(formatBytes(6_000_000_000)).toBe('6,0 ГБ');
    expect(formatBytes(26_900_000_000)).toBe('26,9 ГБ');
  });
  it('never says 0,0 and gives nothing for an unknown size', () => {
    expect(formatBytes(100)).toBe('0,1 МБ');
    expect(formatBytes(Number.NaN)).toBe('');
    expect(formatBytes(-1)).toBe('');
  });
});

describe('formatBytesRange', () => {
  it('shows one figure while the estimate is tight', () => {
    expect(formatBytesRange(24_000_000, 20_000_000, 28_000_000)).toBe('24 МБ');
  });
  it('shows a range with one unit when low and high are far apart', () => {
    expect(formatBytesRange(50_000_000, 30_000_000, 80_000_000)).toBe('30–80 МБ');
    expect(formatBytesRange(1_300_000_000, 900_000_000, 1_600_000_000)).toBe('0,9–1,6 ГБ');
    expect(formatBytesRange(3_000_000, 1_000_000, 8_000_000)).toBe('1,0–8,0 МБ');
  });
  it('falls back to the single figure when the ends print the same or are garbage', () => {
    expect(formatBytesRange(5e6, 4.96e6, 5.04e6)).toBe(formatBytes(5e6));
    expect(formatBytesRange(5e6, Number.NaN, 8e6)).toBe(formatBytes(5e6));
    expect(formatBytesRange(5e6, 9e6, 3e6)).toBe(formatBytes(5e6));
  });
});

describe('formatEta', () => {
  it('rounds to a readable unit', () => {
    expect(formatEta(0.2)).toBe('≈ 1 с');
    expect(formatEta(8)).toBe('≈ 8 с');
    expect(formatEta(190)).toBe('≈ 3 мин');
    expect(formatEta(4320)).toBe('≈ 1 ч 12 мин');
    expect(formatEta(7199)).toBe('≈ 2 ч');
  });
  it('can drop the approximation sign and tolerates garbage', () => {
    expect(formatEta(14, false)).toBe('14 с');
    expect(formatEta(Number.NaN)).toBe('');
  });
});

describe('dims, fps, frames, percent', () => {
  it('formats frame sizes for buttons and labels', () => {
    expect(formatDims(1920, 1080)).toBe('1920×1080');
    expect(formatDims(7680, 4320, true)).toBe('7680 × 4320');
  });
  it('formats rates', () => {
    expect(formatFps(30)).toBe('30 к/с');
    expect(formatFps(29.97)).toBe('29,97 к/с');
    expect(formatFps(23.976)).toBe('23,98 к/с');
    expect(formatFps(1)).toBe('1 к/с');
    expect(formatFps(0)).toBe('');
  });
  it('declines frames', () => {
    expect(formatFrames(1)).toBe('1 кадр');
    expect(formatFrames(3)).toBe('3 кадра');
    expect(formatFrames(450)).toBe('450 кадров');
  });
  it('computes whole percent without overshoot', () => {
    expect(percentOf(167, 450)).toBe(37);
    expect(percentOf(450, 450)).toBe(100);
    expect(percentOf(900, 450)).toBe(100);
    expect(percentOf(5, 0)).toBe(0);
    expect(percentOf(0, 100)).toBe(0);
  });
});

describe('file names', () => {
  it('keeps a short name whole', () => {
    expect(splitName('закат_порт.mp4')).toEqual({ head: 'закат_порт', tail: '.mp4' });
  });
  it('keeps the end and the extension of a very long name', () => {
    const name = `${'очень_длинное_имя_'.repeat(20)}финал.mov`;
    expect(name.length).toBeGreaterThan(300);
    const { head, tail } = splitName(name);
    expect(tail.endsWith('финал.mov')).toBe(true);
    expect(tail.length).toBe(14 + '.mov'.length);
    expect(head + tail).toBe(name);
  });
  it('handles names without an extension and dotfiles', () => {
    expect(splitName('README')).toEqual({ head: 'README', tail: '' });
    expect(stemOf('a.b.mp4')).toBe('a.b');
    expect(stemOf('.hidden')).toBe('.hidden');
    expect(stemOf('x'.repeat(50))).toBe('x'.repeat(50));
  });
  it('makes a name Windows can store', () => {
    expect(safeFileName('a<b>:c?.mp4')).toBe('a_b__c_.mp4');
    expect(safeFileName('name. ')).toBe('name');
    expect(safeFileName('???')).toBe('___');
    expect(safeFileName('', 10)).toBe('ascii');
    expect(safeFileName('x'.repeat(300), 100)).toHaveLength(100);
  });
});
