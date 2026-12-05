import { describe, expect, it } from 'vitest';
import type { MonitorInfo, RunView } from '../ipc';
import type { ThemeItem } from './library';
import { DEFAULT_SETTINGS } from './settings-model';
import {
  drawerOpen,
  firstRunVisible,
  initialState,
  reduce,
  statusOf,
  targetMonitors,
  visibleItems,
  type Action,
  type AppState,
} from './state';

const item = (id: string, name: string): ThemeItem => ({
  id,
  name,
  reacts: ['pointer'],
  grid: { cols: 4, rows: 2 },
});
const themes = [item('a', 'Alpha'), item('b', 'Beta'), item('c', 'Gamma')];
const mon = (index: number): MonitorInfo => ({ index, primary: index === 1, rect: [0, 0, 1, 1] });
const wall = (themeId: string, monitor: number): RunView => ({
  themeId,
  kind: 'wallpaper',
  monitor,
});

function boot(monitors = 2, runs: RunView[] = [], selectedId: string | null = 'a'): AppState {
  return reduce(initialState, {
    type: 'boot',
    themes,
    selectedId,
    settings: DEFAULT_SETTINGS,
    monitors: Array.from({ length: monitors }, (_, i) => mon(i + 1)),
    runs,
    maximized: false,
  });
}
const run = (s: AppState, ...actions: Action[]): AppState => actions.reduce(reduce, s);

describe('boot', () => {
  it('selects the remembered theme, or the first when it is gone', () => {
    expect(boot().selectedId).toBe('a');
    expect(boot(1, [], 'c').selectedId).toBe('c');
    expect(boot(1, [], 'gone').selectedId).toBe('a');
    expect(boot(1, [], null).selectedId).toBe('a');
  });
});

describe('wallpaper flow', () => {
  it('attaching shows in the status, then the wallpaper replaces the theme on that monitor', () => {
    let s = boot(2, [wall('a', 1)], 'b');
    s = run(s, { type: 'attach-begin', themeId: 'b', monitors: [1] });
    expect(statusOf(s)).toEqual({ kind: 'attaching' });
    s = run(s, { type: 'attach-done', themeId: 'b', monitors: [1], runs: [] });
    expect(s.attaching).toBeNull();
    expect(s.runs).toEqual([wall('b', 1)]);
    expect(statusOf(s)).toEqual({ kind: 'wallpaper', themeIds: ['b'], monitor: 1 });
  });

  it('a failed attach goes back to what it was and shows the banner for that theme only', () => {
    let s = boot(1, [], 'a');
    s = run(
      s,
      { type: 'attach-begin', themeId: 'a', monitors: [1] },
      { type: 'attach-failed', themeId: 'a' },
    );
    expect(s.attaching).toBeNull();
    expect(s.runs).toEqual([]);
    expect(statusOf(s)).toEqual({ kind: 'failed' });
    // another theme selected: the banner is gone
    s = run(s, { type: 'select', id: 'b' });
    expect(s.failures).toEqual({});
    expect(statusOf(s)).toEqual({ kind: 'idle' });
  });

  it('a retry clears the failure; a window start clears it too', () => {
    let s = run(boot(), { type: 'attach-failed', themeId: 'a' });
    expect(s.failures['a']).toBe(true);
    s = run(s, { type: 'attach-begin', themeId: 'a', monitors: [1] });
    expect(s.failures['a']).toBeUndefined();
    s = run(s, { type: 'attach-failed', themeId: 'a' }, { type: 'start-window', themeId: 'a' });
    expect(s.failures['a']).toBeUndefined();
    expect(s.runs).toEqual([{ themeId: 'a', kind: 'window', monitor: null }]);
  });

  it('the shell snapshot replaces the mirror', () => {
    const s = run(
      boot(),
      { type: 'start-window', themeId: 'a' },
      { type: 'runs', runs: [wall('c', 2)] },
    );
    expect(s.runs).toEqual([wall('c', 2)]);
  });

  it('stopping all wallpapers keeps windows; stopping a theme removes it everywhere', () => {
    let s = boot(2, [wall('a', 1), { themeId: 'b', kind: 'window', monitor: null }]);
    s = run(s, { type: 'stop-wallpapers' });
    expect(s.runs).toEqual([{ themeId: 'b', kind: 'window', monitor: null }]);
    s = run(s, { type: 'stop', themeId: 'b' });
    expect(s.runs).toEqual([]);
  });

  it('a lost monitor stops its wallpaper and is reported until the next attach', () => {
    let s = boot(2, [wall('a', 2)]);
    s = run(s, { type: 'monitor-lost', monitor: 2 });
    expect(s.runs).toEqual([]);
    expect(statusOf(s)).toEqual({ kind: 'lost', monitor: 2 });
    s = run(s, { type: 'attach-begin', themeId: 'a', monitors: [1] });
    expect(s.lostMonitor).toBeNull();
  });
});

describe('displays and banners', () => {
  it('a new list of displays keeps a valid choice and falls back otherwise', () => {
    let s = run(boot(2), { type: 'monitor-choice', value: 2 });
    s = run(s, { type: 'monitors', monitors: [mon(1)] });
    expect(s.monitorChoice).toBe(1);
  });

  it('a dismissed failure banner goes away', () => {
    let s = run(boot(), { type: 'attach-failed', themeId: 'a' });
    expect(statusOf(s)).toEqual({ kind: 'failed' });
    s = run(s, { type: 'dismiss-failure', themeId: 'a' });
    expect(statusOf(s)).toEqual({ kind: 'idle' });
  });

  it('shows the first-run card until it is done', () => {
    const s = boot();
    expect(firstRunVisible(s)).toBe(true);
    expect(
      firstRunVisible(
        run(s, { type: 'settings', settings: { ...s.settings, firstRunDone: true } }),
      ),
    ).toBe(false);
  });
});

describe('monitor choice', () => {
  it('shows where the selected theme runs', () => {
    const s = boot(2, [wall('a', 2), wall('b', 1)], 'b');
    expect(s.monitorChoice).toBe(1);
    expect(run(s, { type: 'select', id: 'a' }).monitorChoice).toBe(2);
  });

  it('shows "all" when a theme covers every monitor', () => {
    expect(boot(2, [wall('a', 1), wall('a', 2)]).monitorChoice).toBe('all');
    expect(boot(1, [wall('a', 1)]).monitorChoice).toBe(1);
  });

  it('targets one monitor or all of them', () => {
    const s = boot(2);
    expect(targetMonitors(s)).toEqual([1]);
    expect(targetMonitors(run(s, { type: 'monitor-choice', value: 'all' }))).toEqual([1, 2]);
  });
});

describe('search and selection', () => {
  it('filters, keeps the selection visible and counts visible items', () => {
    let s = boot(1, [], 'c');
    s = run(s, { type: 'query', value: 'alp' });
    expect(visibleItems(s).map((i) => i.id)).toEqual(['a']);
    expect(s.selectedId).toBe('a');
    s = run(s, { type: 'query', value: 'zzz' });
    expect(visibleItems(s)).toEqual([]);
    expect(s.selectedId).toBeNull();
    s = run(s, { type: 'search-close' });
    expect(visibleItems(s)).toHaveLength(3);
    expect(s.selectedId).toBe('a');
  });

  it('moves with the arrow actions', () => {
    const s = run(boot(), { type: 'move', move: 'down' }, { type: 'move', move: 'down' });
    expect(s.selectedId).toBe('c');
    expect(run(s, { type: 'move', move: 'home' }).selectedId).toBe('a');
  });

  it('ignores a selection of an unknown theme', () => {
    const s = boot();
    expect(reduce(s, { type: 'select', id: 'zzz' })).toBe(s);
  });
});

describe('layout state', () => {
  it('the drawer follows the width until the user decides, then keeps the choice', () => {
    let s = boot();
    expect(drawerOpen(s)).toBe(true);
    s = run(s, { type: 'narrow', value: true });
    expect(drawerOpen(s)).toBe(false);
    s = run(s, { type: 'drawer-toggle' });
    expect(drawerOpen(s)).toBe(true);
    s = run(s, { type: 'narrow', value: false });
    expect(drawerOpen(s)).toBe(true);
    s = run(s, { type: 'drawer-toggle' });
    expect(drawerOpen(s)).toBe(false);
  });

  it('leaving the library ends clean mode and the mini-preview', () => {
    const s = run(
      boot(),
      { type: 'clean', on: true },
      { type: 'peek', id: 'b' },
      { type: 'tab', tab: 'settings' },
    );
    expect(s.clean).toBe(false);
    expect(s.peekId).toBeNull();
  });
});

describe('status line', () => {
  it('names windows and wallpapers, multi-monitor numbers only for a single wallpaper', () => {
    expect(statusOf(boot())).toEqual({ kind: 'idle' });
    expect(statusOf(boot(2, [{ themeId: 'a', kind: 'window', monitor: null }]))).toEqual({
      kind: 'window',
      themeIds: ['a'],
    });
    expect(statusOf(boot(1, [wall('a', 1)]))).toEqual({
      kind: 'wallpaper',
      themeIds: ['a'],
      monitor: null,
    });
    expect(statusOf(boot(2, [wall('a', 1), wall('a', 2)]))).toEqual({
      kind: 'wallpaper',
      themeIds: ['a'],
      monitor: null,
    });
  });
});
