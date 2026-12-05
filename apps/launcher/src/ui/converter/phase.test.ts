import { describe, expect, it } from 'vitest';
import type { ExportProgress } from '../../convert/backend';
import {
  INITIAL_PHASE,
  canOpen,
  canStart,
  hasFile,
  isLocked,
  progressPercent,
  reducePhase,
  type Phase,
  type PhaseEvent,
} from './phase';

const run = (events: PhaseEvent[], from: Phase = INITIAL_PHASE): Phase =>
  events.reduce(reducePhase, from);
const progress = (frame: number, frames = 100): ExportProgress => ({
  frame,
  frames,
  fps: 30,
  etaSec: 5,
  bytes: 1000,
});
const ready = (): Phase => run([{ type: 'open-begin' }, { type: 'open-ok' }]);
const exporting = (pct = 0): Phase => {
  const p = run([{ type: 'export-begin' }, { type: 'export-running' }], ready());
  return pct > 0 ? reducePhase(p, { type: 'progress', progress: progress(pct) }) : p;
};

describe('opening a file', () => {
  it('goes empty -> loading -> ready', () => {
    expect(reducePhase(INITIAL_PHASE, { type: 'open-begin' })).toEqual({ kind: 'loading' });
    expect(ready()).toEqual({ kind: 'ready', note: null });
  });
  it('shows a bad file with its reason and lets the user pick again', () => {
    const bad = run([{ type: 'open-begin' }, { type: 'open-failed', message: 'ffprobe failed' }]);
    expect(bad).toEqual({ kind: 'badfile', message: 'ffprobe failed' });
    expect(hasFile(bad)).toBe(false);
    expect(canOpen(bad)).toBe(true);
    expect(reducePhase(bad, { type: 'open-begin' })).toEqual({ kind: 'loading' });
  });
  it('replaces a finished file by another one', () => {
    const done = run(
      [
        {
          type: 'outcome',
          outcome: { kind: 'done', name: 'a.mp4', bytes: 1, frames: 1, tookSec: 1 },
        },
      ],
      exporting(),
    );
    expect(done.kind).toBe('done');
    expect(canOpen(done)).toBe(true);
  });
  it('refuses to open while loading or exporting', () => {
    expect(canOpen({ kind: 'loading' })).toBe(false);
    const p = exporting(20);
    expect(canOpen(p)).toBe(false);
    expect(reducePhase(p, { type: 'open-begin' })).toBe(p);
    expect(reducePhase(p, { type: 'clear' })).toBe(p);
  });
  it('ignores results that arrive in the wrong state', () => {
    expect(reducePhase(INITIAL_PHASE, { type: 'open-ok' })).toBe(INITIAL_PHASE);
    expect(reducePhase(ready(), { type: 'open-failed', message: 'x' }).kind).toBe('ready');
  });
});

describe('starting an export', () => {
  it('starts from a ready file and locks everything', () => {
    const p = reducePhase(ready(), { type: 'export-begin' });
    expect(p).toMatchObject({ kind: 'exporting', saving: true, progress: null });
    expect(isLocked(p)).toBe(true);
  });
  it('rejects a second start while one runs (the same object comes back)', () => {
    const p = exporting(10);
    expect(canStart(p)).toBe(false);
    expect(reducePhase(p, { type: 'export-begin' })).toBe(p);
  });
  it('rejects a start without a file', () => {
    expect(reducePhase(INITIAL_PHASE, { type: 'export-begin' })).toBe(INITIAL_PHASE);
    expect(reducePhase({ kind: 'loading' }, { type: 'export-begin' }).kind).toBe('loading');
    expect(reducePhase({ kind: 'badfile', message: '' }, { type: 'export-begin' }).kind).toBe(
      'badfile',
    );
  });
  it('goes back to ready when the save dialog is dismissed', () => {
    const p = run([{ type: 'export-begin' }, { type: 'export-saving-cancelled' }], ready());
    expect(p).toEqual({ kind: 'ready', note: null });
  });
  it('can be restarted after a failure and after a finished export', () => {
    const failed = reducePhase(exporting(), {
      type: 'outcome',
      outcome: { kind: 'failed', message: 'x' },
    });
    expect(canStart(failed)).toBe(true);
    expect(reducePhase(failed, { type: 'export-begin' }).kind).toBe('exporting');
  });
});

describe('progress and outcome', () => {
  it('tracks percent from frames', () => {
    expect(progressPercent(exporting(37))).toBe(37);
    expect(progressPercent(ready())).toBe(0);
  });
  it('ends as done with the result of the backend', () => {
    const p = reducePhase(exporting(50), {
      type: 'outcome',
      outcome: { kind: 'done', name: 'a.mp4', bytes: 5, frames: 100, tookSec: 9 },
    });
    expect(p).toEqual({ kind: 'done', name: 'a.mp4', bytes: 5, frames: 100, tookSec: 9 });
  });
  it('returns to ready with a note after a cancel', () => {
    const p = reducePhase(exporting(50), { type: 'outcome', outcome: { kind: 'cancelled' } });
    expect(p).toEqual({ kind: 'ready', note: 'cancelled' });
  });
  it('fails with the percent reached, or none if it never started', () => {
    const late = reducePhase(exporting(37), {
      type: 'outcome',
      outcome: { kind: 'failed', message: 'boom', code: 'encoder-failed' },
    });
    expect(late).toEqual({
      kind: 'failed',
      message: 'boom',
      code: 'encoder-failed',
      atPercent: 37,
    });
    const early = reducePhase(reducePhase(ready(), { type: 'export-begin' }), {
      type: 'outcome',
      outcome: { kind: 'failed', message: 'no dialog' },
    });
    expect(early).toMatchObject({ kind: 'failed', code: null, atPercent: null });
  });
  it('ignores progress and outcomes when nothing runs', () => {
    expect(reducePhase(ready(), { type: 'progress', progress: progress(5) }).kind).toBe('ready');
    const r = ready();
    expect(reducePhase(r, { type: 'outcome', outcome: { kind: 'cancelled' } })).toBe(r);
  });
  it('dismisses a failure and "export another" go back to ready', () => {
    const failed = reducePhase(exporting(), {
      type: 'outcome',
      outcome: { kind: 'failed', message: 'x' },
    });
    expect(reducePhase(failed, { type: 'dismiss-failure' })).toEqual({ kind: 'ready', note: null });
    const done = reducePhase(exporting(), {
      type: 'outcome',
      outcome: { kind: 'done', name: 'a', bytes: 1, frames: 1, tookSec: 1 },
    });
    expect(reducePhase(done, { type: 'again' })).toEqual({ kind: 'ready', note: null });
  });
});

describe('cancelling', () => {
  it('cancels at once below 10 percent and while the save dialog is open', () => {
    const early = reducePhase(exporting(5), { type: 'cancel-ask' });
    expect(early).toMatchObject({ cancelling: true, confirming: false });
    const saving = reducePhase(reducePhase(ready(), { type: 'export-begin' }), {
      type: 'cancel-ask',
    });
    expect(saving).toMatchObject({ cancelling: true });
  });
  it('asks for a second click past 10 percent, and the user can keep going', () => {
    const asked = reducePhase(exporting(40), { type: 'cancel-ask' });
    expect(asked).toMatchObject({ confirming: true, cancelling: false });
    expect(reducePhase(asked, { type: 'cancel-keep' })).toMatchObject({ confirming: false });
    expect(reducePhase(asked, { type: 'cancel-confirm' })).toMatchObject({
      confirming: false,
      cancelling: true,
    });
  });
  it('does not stack cancel requests', () => {
    const c = reducePhase(exporting(5), { type: 'cancel-ask' });
    expect(reducePhase(c, { type: 'cancel-ask' })).toBe(c);
    expect(reducePhase(c, { type: 'cancel-confirm' })).toBe(c);
  });
  it('ignores cancel keys outside an export', () => {
    const r = ready();
    expect(reducePhase(r, { type: 'cancel-ask' })).toBe(r);
    expect(reducePhase(r, { type: 'cancel-keep' })).toBe(r);
  });
});
