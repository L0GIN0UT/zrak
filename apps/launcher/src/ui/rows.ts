import { el } from './dom';
import { icon, type IconName } from './icons';

export interface RowOptions {
  icon: IconName;
  label: string;
  hint?: string | undefined;
  /** The control at the row's right edge (a switch, a segmented group, a button). */
  control?: HTMLElement | undefined;
  /** A wide control sits under the text instead of squeezing it. */
  stack?: boolean;
  /** Belongs to the row above (indented). */
  child?: boolean;
}

export interface BuiltRow {
  root: HTMLElement;
  /** The text block: label, hint and anything a row adds under them. */
  lbl: HTMLElement;
}

/**
 * One settings row: icon, text, control. The same markup is used on the Settings screen and in the
 * first-start dialog, so one set of rules (`.row` under `.settings` / `.wizard`) aligns both.
 */
export function settingRow(o: RowOptions): BuiltRow {
  const lbl = el('div', { class: 'lbl' }, el('span', {}, o.label));
  if (o.hint) lbl.append(el('small', {}, o.hint));
  const cls = ['row', o.stack ? 'stack' : '', o.child ? 'child' : ''].filter(Boolean).join(' ');
  const root = el('div', { class: cls }, icon(o.icon), lbl, o.control);
  return { root, lbl };
}

/** A switch button (role=switch) that names itself for assistive technology. */
export function switchButton(label: string): HTMLButtonElement {
  return el('button', {
    type: 'button',
    role: 'switch',
    'aria-checked': 'false',
    'aria-label': label,
  });
}
