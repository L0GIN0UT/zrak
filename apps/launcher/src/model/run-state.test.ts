import { describe, expect, it } from 'vitest';
import type { RunView } from '../ipc';
import {
  applyMonitorLost,
  applyStartWallpaper,
  applyStartWindow,
  applyStop,
  applyStopWallpapers,
  themeOnMonitor,
  themeRunState,
} from './run-state';

const wall = (themeId: string, monitor: number): RunView => ({
  themeId,
  kind: 'wallpaper',
  monitor,
});
const win = (themeId: string): RunView => ({ themeId, kind: 'window', monitor: null });

describe('run state rules', () => {
  it('reads the state of one theme', () => {
    const runs = [wall('a', 2), wall('a', 1), win('b')];
    expect(themeRunState(runs, 'a')).toEqual({ kind: 'wallpaper', monitors: [1, 2] });
    expect(themeRunState(runs, 'b')).toEqual({ kind: 'window' });
    expect(themeRunState(runs, 'c')).toEqual({ kind: 'stopped' });
  });

  it('a theme started on a monitor replaces the theme that ran there', () => {
    const runs = applyStartWallpaper([wall('a', 1)], 'b', [1]);
    expect(runs).toEqual([wall('b', 1)]);
    expect(themeRunState(runs, 'a')).toEqual({ kind: 'stopped' });
  });

  it('different monitors keep different themes', () => {
    const runs = applyStartWallpaper([wall('a', 1)], 'b', [2]);
    expect(themeOnMonitor(runs, 1)).toBe('a');
    expect(themeOnMonitor(runs, 2)).toBe('b');
  });

  it('"all monitors" replaces what ran and the theme is then on each', () => {
    const runs = applyStartWallpaper([wall('a', 1), wall('c', 2)], 'b', [1, 2]);
    expect(runs).toEqual([wall('b', 1), wall('b', 2)]);
  });

  it('moving a theme to another monitor takes it off the first', () => {
    const runs = applyStartWallpaper([wall('a', 1)], 'a', [2]);
    expect(runs).toEqual([wall('a', 2)]);
  });

  it('a theme is never in a window and on a wallpaper at once', () => {
    expect(applyStartWallpaper([win('a')], 'a', [1])).toEqual([wall('a', 1)]);
    expect(applyStartWindow([wall('a', 1), wall('a', 2)], 'a')).toEqual([win('a')]);
  });

  it('other themes are left alone by a window start', () => {
    expect(applyStartWindow([wall('b', 1)], 'a')).toEqual([wall('b', 1), win('a')]);
  });

  it('stops: one theme, all wallpapers (windows go on), a lost monitor', () => {
    const runs = [wall('a', 1), wall('b', 2), win('c')];
    expect(applyStop(runs, 'a')).toEqual([wall('b', 2), win('c')]);
    expect(applyStopWallpapers(runs)).toEqual([win('c')]);
    expect(applyMonitorLost(runs, 2)).toEqual([wall('a', 1), win('c')]);
  });
});
