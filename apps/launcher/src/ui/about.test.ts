import { afterEach, describe, expect, it } from 'vitest';
import { setLanguage } from '../copy';
import type { UpdaterInfo } from '../ipc';
import { updateView } from './about';

const idle = { checking: false, installing: false, failure: null } as const;
const info = (state: UpdaterInfo['state'], available: string | null = null): UpdaterInfo => ({
  state,
  current: '0.1.0',
  available,
});

afterEach(() => setLanguage('ru'));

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
