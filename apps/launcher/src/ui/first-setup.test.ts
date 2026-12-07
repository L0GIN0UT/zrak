import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../model/settings-model';
import { initialState, reduce, type AppState } from '../model/state';
import { STEP_COUNT, readStep, setupDue } from './first-setup';

function booted(setupDone: boolean): AppState {
  return reduce(initialState, {
    type: 'boot',
    themes: [{ id: 'a', name: 'A', reacts: [], grid: { cols: 1, rows: 1 } }],
    selectedId: 'a',
    settings: { ...DEFAULT_SETTINGS, setupDone },
    monitors: [],
    runs: [],
    maximized: false,
  });
}

describe('readStep', () => {
  it('keeps a stored step and falls back to the first for anything else', () => {
    expect(readStep('2')).toBe(2);
    expect(readStep(String(STEP_COUNT - 1))).toBe(STEP_COUNT - 1);
    for (const bad of [null, '', 'x', '-1', String(STEP_COUNT), '1.5'])
      expect(readStep(bad)).toBe(0);
  });
});

describe('setupDue', () => {
  it('is due on the first start only', () => {
    expect(setupDue(booted(false))).toBe(true);
    expect(setupDue(booted(true))).toBe(false);
  });

  it('waits for the library and for any other dialog', () => {
    expect(setupDue(initialState)).toBe(false);
    const s = booted(false);
    expect(setupDue({ ...s, dialog: { kind: 'export', quit: false } })).toBe(false);
  });
});
