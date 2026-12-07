import { describe, expect, it } from 'vitest';
import { LockScreenModel, type LockShell, type LockShellState } from './lockscreen';

function shell(over: Partial<LockShell> = {}): LockShell & { sets: [string, number][] } {
  let state: LockShellState = { themeId: null, canRestore: false };
  const sets: [string, number][] = [];
  return {
    sets,
    lockscreenState: () => Promise.resolve(state),
    lockscreenSet: (themeId, data) => {
      sets.push([themeId, data.length]);
      state = { themeId, canRestore: true };
      return Promise.resolve(state);
    },
    lockscreenRestore: () => {
      state = { themeId: null, canRestore: false };
      return Promise.resolve(state);
    },
    ...over,
  };
}

describe('LockScreenModel', () => {
  it('puts a rendered frame on the lock screen and can put the previous picture back', async () => {
    const sh = shell();
    const model = new LockScreenModel(sh);
    const seen: boolean[] = [];
    model.subscribe((s) => seen.push(s.busy));
    expect(await model.put('skull', () => Promise.resolve(new Uint8Array([1, 2, 3])))).toBe('done');
    expect(sh.sets).toEqual([['skull', 3]]);
    expect(model.state).toEqual({ themeId: 'skull', canRestore: true, busy: false });
    expect(seen[0]).toBe(true); // busy was shown while it ran
    expect(await model.restore()).toBe('done');
    expect(model.state.themeId).toBeNull();
  });

  it('a theme that gives no frame changes nothing', async () => {
    const sh = shell();
    const model = new LockScreenModel(sh);
    expect(await model.put('eye', () => Promise.resolve(null))).toBe('no-frame');
    expect(sh.sets).toEqual([]);
    expect(model.state.busy).toBe(false);
  });

  it('a refusal by the system is reported and leaves the state as it was', async () => {
    const model = new LockScreenModel(
      shell({ lockscreenSet: () => Promise.reject(new Error('lock screen: denied')) }),
    );
    expect(await model.put('eye', () => Promise.resolve(new Uint8Array([1])))).toBe('failed');
    expect(model.state).toEqual({ themeId: null, canRestore: false, busy: false });
  });

  it('a second request while one runs is not started', async () => {
    let release: (v: Uint8Array | null) => void = () => undefined;
    const model = new LockScreenModel(shell());
    const first = model.put('eye', () => new Promise((r) => (release = r)));
    expect(await model.put('skull', () => Promise.resolve(new Uint8Array([1])))).toBe('busy');
    release(new Uint8Array([9]));
    expect(await first).toBe('done');
    expect(model.state.themeId).toBe('eye');
  });
});
