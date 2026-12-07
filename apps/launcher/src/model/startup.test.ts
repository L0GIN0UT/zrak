import { describe, expect, it } from 'vitest';
import { StartupModel, wasRefused, type StartupShell } from './startup';

/** A shell that keeps the two states like the real one: early start implies start with Windows. */
function fakeShell(opts: { refuse?: boolean; fail?: boolean } = {}): StartupShell & {
  calls: string[];
} {
  let autostart = false;
  let fast = false;
  const calls: string[] = [];
  return {
    calls,
    autostartGet: () => Promise.resolve(autostart),
    autostartFastGet: () => Promise.resolve(fast),
    autostartSet: (on) => {
      calls.push(`autostart:${on}`);
      autostart = on;
      if (!on) fast = false;
      return Promise.resolve(autostart);
    },
    autostartFastSet: (on) => {
      calls.push(`fast:${on}`);
      if (on && opts.refuse) return Promise.reject(new Error('cancelled'));
      if (on && opts.fail) return Promise.reject(new Error('boom'));
      fast = on;
      if (on) autostart = true;
      return Promise.resolve(fast);
    },
  };
}

describe('wasRefused', () => {
  it('recognises the consent refusal in an Error and in a plain string', () => {
    expect(wasRefused(new Error('cancelled'))).toBe(true);
    expect(wasRefused('Cancelled by user')).toBe(true);
    expect(wasRefused(new Error('boom'))).toBe(false);
  });
});

describe('StartupModel', () => {
  it('turning early start on also shows start with Windows on, and is busy meanwhile', async () => {
    const m = new StartupModel(fakeShell());
    const seen: boolean[] = [];
    m.subscribe((s) => seen.push(s.busy));
    await m.setFast(true);
    expect(m.state).toMatchObject({ autostart: true, fast: true, busy: false, problem: null });
    expect(seen[0]).toBe(true);
    expect(seen[seen.length - 1]).toBe(false);
  });

  it('a refused consent leaves the switch off and says so', async () => {
    const m = new StartupModel(fakeShell({ refuse: true }));
    await m.setFast(true);
    expect(m.state).toMatchObject({
      fast: false,
      autostart: false,
      busy: false,
      problem: 'refused',
    });
  });

  it('any other failure is reported as a failure', async () => {
    const m = new StartupModel(fakeShell({ fail: true }));
    await m.setFast(true);
    expect(m.state.problem).toBe('failed');
  });

  it('turning start with Windows off also turns early start off', async () => {
    const m = new StartupModel(fakeShell());
    await m.setFast(true);
    await m.setAutostart(false);
    expect(m.state).toMatchObject({ autostart: false, fast: false });
  });

  it('the next request clears the old message and ignores a second one while busy', async () => {
    const shell = fakeShell({ refuse: true });
    const m = new StartupModel(shell);
    await m.setFast(true);
    const pending = m.setFast(true);
    expect(m.state.problem).toBeNull();
    await m.setFast(true); // busy: ignored
    await pending;
    expect(shell.calls.filter((c) => c === 'fast:true')).toHaveLength(2);
  });

  it('reports a failed plain change to the caller and still re-reads the state', async () => {
    const errors: unknown[] = [];
    const shell = fakeShell();
    shell.autostartSet = () => Promise.reject(new Error('registry'));
    const m = new StartupModel(shell, (e) => errors.push(e));
    await m.setAutostart(true);
    expect(errors).toHaveLength(1);
    expect(m.state.autostart).toBe(false);
  });
});
