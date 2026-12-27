/** What a key pressed anywhere inside the colour popover does. Pure. */

export type PickerTarget = 'button' | 'hex' | 'other';
/** `restore` puts the colour of the opening back, `keep` closes as is, `cycle` moves the focus. */
export type PickerAction = 'restore' | 'keep' | 'cycle';

export function pickerKey(code: string, target: PickerTarget): PickerAction | null {
  if (code === 'Escape') return 'restore';
  if (code === 'Tab') return 'cycle';
  // On a button Enter presses the button.
  if (code === 'Enter' && target !== 'button') return 'keep';
  return null;
}

/** The control Tab goes to from `at` (-1: the popover itself holds the focus). */
export function nextStop(at: number, count: number, back: boolean): number {
  if (at < 0) return back ? count - 1 : 0;
  return (at + (back ? count - 1 : 1)) % count;
}
