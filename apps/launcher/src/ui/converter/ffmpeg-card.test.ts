import { afterEach, describe, expect, it } from 'vitest';
import { setLanguage } from '../../copy';
import { consentLine, downloadProblem, downloadView } from './ffmpeg-card';

const info = { host: 'github.com', version: '9.1', bytes: 119_467_219, unpackedBytes: 221_000_000 };
const status = (phase: Parameters<typeof downloadView>[0]['phase'], downloaded = 0, total = 0) => ({
  phase,
  downloaded,
  total,
  error: null,
});

afterEach(() => setLanguage('ru'));

describe('the line read before the download', () => {
  it('names the host, the size, where it is kept and that nothing else is sent', () => {
    const line = consentLine(info);
    expect(line).toContain('github.com');
    expect(line).toContain('119');
    expect(line).toContain('dev.zrak.app');
    expect(line).toMatch(/ничего не отправляется/);
    setLanguage('en');
    const en = consentLine(info);
    expect(en).toContain('github.com');
    expect(en).toMatch(/nothing is sent/);
  });
});

describe('download progress', () => {
  it('shows a fraction while the size is known and can be cancelled', () => {
    const v = downloadView(status('downloading', 59_733_610, 119_467_219));
    expect(v.fraction).toBeCloseTo(0.5, 2);
    expect(v.cancellable).toBe(true);
    expect(v.text).toMatch(/из/);
  });

  it('has no fraction for an unannounced size and never exceeds 1', () => {
    expect(downloadView(status('downloading', 5_000_000, 0)).fraction).toBeNull();
    expect(downloadView(status('downloading', 9, 5)).fraction).toBe(1);
  });

  it('cannot be cancelled once the final check runs, and is silent when idle', () => {
    expect(downloadView(status('verifying')).cancellable).toBe(true);
    expect(downloadView(status('checking')).cancellable).toBe(false);
    expect(downloadView(status('idle'))).toEqual({ text: '', fraction: null, cancellable: false });
  });
});

describe('download problems', () => {
  it('every failure says nothing was kept or installed', () => {
    for (const code of [
      'network',
      'too-big',
      'hash',
      'archive',
      'disk',
      'not-ffmpeg',
      'cancelled',
    ]) {
      expect(downloadProblem(code)).toMatch(/ничего не (сохранено|установлено)|удалён/i);
    }
    expect(downloadProblem(null)).toMatch(/Ничего не сохранено/);
    expect(downloadProblem('busy')).toBe('');
  });
});
