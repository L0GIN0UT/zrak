import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../copy';
import type { UpdaterInfo } from '../ipc';
import { installText, updateView, writeClipboard } from './about';

const idle = { checking: false, installing: false, failure: null } as const;
const info = (state: UpdaterInfo['state'], available: string | null = null): UpdaterInfo => ({
  state,
  current: '0.1.0',
  available,
});

afterEach(() => {
  setLanguage('ru');
  vi.unstubAllGlobals();
});

describe('the update line', () => {
  it('says the truth about a release without an update source', () => {
    expect(updateView(info('inert'), idle)).toEqual({
      kind: 'text',
      text: 'Обновления появятся с первым публичным релизом.',
    });
    setLanguage('en');
    expect(updateView(info('inert'), idle).text).toBe(
      'Updates will arrive with the first public release.',
    );
  });

  it('offers the install only when a newer version was found', () => {
    expect(updateView(info('latest'), idle).kind).toBe('text');
    const offer = updateView(info('available', '0.2.0'), idle);
    expect(offer).toEqual({ kind: 'offer', text: 'Доступна версия 0.2.0.' });
  });

  it('shows work in progress and failures, and a failed install keeps the old version working', () => {
    expect(updateView(null, { ...idle, checking: true }).kind).toBe('busy');
    expect(updateView(info('available', '0.2.0'), { ...idle, installing: true }).kind).toBe('busy');
    expect(updateView(info('idle'), { ...idle, failure: 'check' }).text).toMatch(/не затронута/);
    expect(updateView(info('available', '0.2.0'), { ...idle, failure: 'install' }).text).toMatch(
      /работает как прежде/,
    );
    expect(updateView(info('failed'), idle).text).toMatch(/не затронута/);
  });

  it('stays quiet before the shell has answered', () => {
    expect(updateView(null, idle)).toEqual({ kind: 'text', text: '' });
  });
});

describe('notes, progress and exports', () => {
  it('says updates wait while an export runs', () => {
    expect(updateView(info('exporting'), idle).text).toMatch(/экспорт/);
    expect(updateView(info('available', '0.2.0'), { ...idle, failure: 'export' }).text).toMatch(
      /после него/,
    );
  });

  it('turns the download counters into a line, and Installing before the first byte', () => {
    const at = (downloaded: number, total: number): UpdaterInfo => ({
      ...info('available', '0.2.0'),
      downloaded,
      total,
    });
    expect(installText(null)).toBe('Устанавливаем…');
    expect(installText(at(0, 0))).toBe('Устанавливаем…');
    expect(installText(at(12_000_000, 48_000_000))).toMatch(/12.*из.*48/);
    expect(installText(at(7_000_000, 0))).toMatch(/7/);
    expect(installText(at(48_000_000, 48_000_000))).toBe('Устанавливаем…');
    expect(updateView(at(12_000_000, 48_000_000), { ...idle, installing: true }).kind).toBe('busy');
  });
});

describe('the state report button', () => {
  it('puts the text on the clipboard as it is', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await writeClipboard('Zrak state report, version 1');
    expect(writeText).toHaveBeenCalledWith('Zrak state report, version 1');
  });

  it('reports a failure when no way of copying works', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: () => Promise.reject(new Error('no')) } });
    // No document in this environment: the fallback cannot work either, so it must throw.
    await expect(writeClipboard('x')).rejects.toThrow();
  });
});
