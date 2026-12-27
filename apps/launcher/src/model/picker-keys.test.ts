import { describe, expect, it } from 'vitest';
import { nextStop, pickerKey } from './picker-keys';

describe('keys of the colour popover', () => {
  it('restores on Escape wherever the focus is', () => {
    for (const target of ['button', 'hex', 'other'] as const) {
      expect(pickerKey('Escape', target)).toBe('restore');
    }
  });

  it('keeps the colour on Enter, but leaves a button its own press', () => {
    expect(pickerKey('Enter', 'other')).toBe('keep');
    expect(pickerKey('Enter', 'hex')).toBe('keep');
    expect(pickerKey('Enter', 'button')).toBeNull();
    expect(pickerKey('ArrowLeft', 'other')).toBeNull();
  });

  it('keeps Tab inside, also from the popover itself', () => {
    expect(pickerKey('Tab', 'other')).toBe('cycle');
    expect(nextStop(-1, 5, false)).toBe(0);
    expect(nextStop(-1, 5, true)).toBe(4);
    expect(nextStop(4, 5, false)).toBe(0);
    expect(nextStop(0, 5, true)).toBe(4);
  });
});
