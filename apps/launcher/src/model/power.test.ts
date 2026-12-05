import { describe, expect, it } from 'vitest';
import { NO_SAVER, saverFps, saverNote } from './power';

const capped = { capped: true, stopped: false, charge: 70 };
const stopped = { capped: true, stopped: true, charge: 12 };

describe('battery saver frame cap', () => {
  it('leaves the rate alone off battery', () => {
    expect(saverFps(undefined, NO_SAVER)).toBeUndefined();
    expect(saverFps(60, NO_SAVER)).toBe(60);
  });
  it('lowers the display rate and 60 to 30, never raises', () => {
    expect(saverFps(undefined, capped)).toBe(30);
    expect(saverFps(60, capped)).toBe(30);
    expect(saverFps(30, capped)).toBe(30);
  });
  it('is not capping when the shell says it is not', () => {
    expect(saverFps(60, { capped: false, stopped: true, charge: 5 })).toBe(60);
  });
});

describe('battery saver status note', () => {
  it('says nothing off battery', () => {
    expect(saverNote(NO_SAVER, { frameRate: 60 }, true)).toBeNull();
  });
  it('names the 30 frames limit only when it changes something', () => {
    expect(saverNote(capped, { frameRate: 60 }, false)?.key).toBe('status.batteryFps');
    expect(saverNote(capped, { frameRate: 0 }, false)?.key).toBe('status.batteryFps');
    expect(saverNote(capped, { frameRate: 30 }, false)).toBeNull();
  });
  it('says wallpapers are stopped, with the charge, only while some run', () => {
    expect(saverNote(stopped, { frameRate: 60 }, true)).toEqual({
      key: 'status.batteryStopped',
      charge: 12,
    });
    expect(saverNote(stopped, { frameRate: 60 }, false)?.key).toBe('status.batteryFps');
    expect(saverNote({ ...stopped, capped: false }, { frameRate: 60 }, false)).toBeNull();
  });
});
