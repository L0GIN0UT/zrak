/** Small form controls of the converter panels: built once, then updated with `set`. */
import { el, setAttr } from '../dom';
import { icon } from '../icons';

let uid = 0;
export const nextId = (prefix: string): string => `${prefix}-${++uid}`;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export interface SliderOptions {
  label: string;
  min: number;
  max: number;
  step?: number;
  /** The grey text beside the label ("0 — чисто", "168 × 63"). */
  hint?: (v: number) => string;
  numberLabel: string;
  /** One quiet line under the label saying what the value does. */
  note?: string;
  onInput(v: number): void;
}

/** A slider with an exact number beside it (one row: label, track, number). */
export class Slider {
  readonly root: HTMLElement;
  private readonly range: HTMLInputElement;
  private readonly number: HTMLInputElement;
  private readonly hintEl: HTMLElement;
  private value = Number.NaN;

  constructor(private readonly o: SliderOptions) {
    const id = nextId('rng');
    this.hintEl = el('span', { class: 'num' });
    const label = el('label', { for: id }, o.label, this.hintEl);
    this.range = el('input', {
      id,
      type: 'range',
      min: o.min,
      max: o.max,
      step: o.step ?? 1,
    });
    this.number = el('input', {
      type: 'number',
      min: o.min,
      max: o.max,
      step: o.step ?? 1,
      inputmode: 'numeric',
      'aria-label': o.numberLabel,
    });
    this.root = el('div', { class: 'param' }, label);
    if (o.note !== undefined) {
      const note = el('p', { class: 'hint', id: `${id}-note` }, o.note);
      this.range.setAttribute('aria-describedby', note.id);
      this.number.setAttribute('aria-describedby', note.id);
      this.root.append(note);
    }
    this.root.append(this.range, this.number);
    // A range around zero is filled from its middle mark, not from the left edge.
    this.range.classList.toggle('bipolar', o.min < 0 && o.max > 0);
    this.range.addEventListener('input', () => this.commit(Number(this.range.value)));
    this.number.addEventListener('input', () => {
      const raw = this.number.value.trim();
      if (raw === '' || !Number.isFinite(Number(raw))) return;
      this.commit(Number(raw), false);
    });
    // Enter or leaving the field shows the value in effect, not what was typed (999 -> the maximum).
    this.number.addEventListener('change', () => this.paint(this.value));
  }

  private commit(v: number, syncNumber = true): void {
    const next = clamp(Math.round(v), this.o.min, this.o.max);
    this.value = next;
    this.paint(next, syncNumber);
    this.o.onInput(next);
  }

  private paint(v: number, syncNumber = true): void {
    if (this.range.value !== String(v)) this.range.value = String(v);
    if (syncNumber && this.number.value !== String(v)) this.number.value = String(v);
    const at = (x: number): number => ((x - this.o.min) / (this.o.max - this.o.min)) * 100;
    const zero = this.o.min < 0 && this.o.max > 0 ? at(0) : 0;
    this.range.style.setProperty('--from', `${Math.min(zero, at(v))}%`);
    this.range.style.setProperty('--fill', `${Math.max(zero, at(v))}%`);
    const hint = this.o.hint?.(v) ?? '';
    if (this.hintEl.textContent !== hint) this.hintEl.textContent = hint;
  }

  set(v: number, disabled = false): void {
    const next = clamp(Math.round(v), this.o.min, this.o.max);
    this.value = next;
    if (document.activeElement !== this.number) this.paint(next);
    else this.paint(next, false);
    this.range.disabled = disabled;
    this.number.disabled = disabled;
  }
}

export interface SegItem<T extends string | number> {
  value: T;
  label: string;
  title?: string;
}

/** A few exclusive options as a segmented radio group (arrow keys move and select). */
export class Segmented<T extends string | number> {
  readonly root: HTMLElement;
  private readonly buttons: HTMLButtonElement[] = [];
  private current: T | null = null;
  private disabled = false;

  constructor(
    private readonly items: readonly SegItem<T>[],
    label: string,
    private readonly onChange: (v: T) => void,
    cls = 'seg sm',
  ) {
    this.root = el('div', { class: cls, role: 'radiogroup', 'aria-label': label });
    for (const item of items) {
      const b = el('button', {
        type: 'button',
        role: 'radio',
        'aria-checked': 'false',
        tabindex: -1,
        title: item.title,
      });
      b.append(item.label);
      b.addEventListener('click', () => this.choose(item.value));
      b.addEventListener('keydown', (e) => this.key(e, item.value));
      this.buttons.push(b);
      this.root.append(b);
    }
  }

  private choose(v: T): void {
    if (this.disabled) return;
    this.onChange(v);
  }

  private key(e: KeyboardEvent, v: T): void {
    const dir =
      e.code === 'ArrowRight' || e.code === 'ArrowDown'
        ? 1
        : e.code === 'ArrowLeft' || e.code === 'ArrowUp'
          ? -1
          : 0;
    if (dir === 0 || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    const at = this.items.findIndex((i) => i.value === v);
    const next = this.items[(at + dir + this.items.length) % this.items.length];
    if (!next) return;
    this.choose(next.value);
    this.buttons[this.items.indexOf(next)]?.focus();
  }

  set(value: T | null, disabled = false): void {
    this.current = value;
    this.disabled = disabled;
    const known = this.items.some((i) => i.value === value);
    this.items.forEach((item, i) => {
      const b = this.buttons[i];
      if (!b) return;
      const on = item.value === value;
      setAttr(b, 'aria-checked', on);
      b.tabIndex = on || (!known && i === 0) ? 0 : -1;
      setAttr(b, 'aria-disabled', disabled);
    });
  }

  get value(): T | null {
    return this.current;
  }
}

export interface SwatchItem<T extends string> {
  value: T;
  label: string;
  gradient: string;
}

/** Palette swatches: a radio group of small colour strips with a name. */
export class Swatches<T extends string> {
  readonly root: HTMLElement;
  private readonly buttons: HTMLButtonElement[] = [];
  private disabled = false;

  constructor(
    private readonly items: readonly SwatchItem<T>[],
    label: string,
    private readonly onChange: (v: T) => void,
  ) {
    this.root = el('div', { class: 'swatches', role: 'radiogroup', 'aria-label': label });
    for (const item of items) {
      const strip = el('i', { 'aria-hidden': 'true' });
      strip.style.setProperty('--pal', item.gradient);
      const b = el('button', {
        type: 'button',
        class: 'sw',
        role: 'radio',
        'aria-checked': 'false',
        'data-palette': item.value,
      });
      b.append(strip, item.label);
      b.addEventListener('click', () => {
        if (!this.disabled) this.onChange(item.value);
      });
      b.addEventListener('keydown', (e) => {
        const dir =
          e.code === 'ArrowRight' || e.code === 'ArrowDown'
            ? 1
            : e.code === 'ArrowLeft' || e.code === 'ArrowUp'
              ? -1
              : 0;
        if (dir === 0 || this.disabled) return;
        e.preventDefault();
        const at = this.items.indexOf(item);
        const next = this.items[(at + dir + this.items.length) % this.items.length];
        if (next) {
          this.onChange(next.value);
          this.buttons[this.items.indexOf(next)]?.focus();
        }
      });
      this.buttons.push(b);
      this.root.append(b);
    }
  }

  setGradient(value: T, gradient: string): void {
    const at = this.items.findIndex((i) => i.value === value);
    this.buttons[at]?.querySelector('i')?.style.setProperty('--pal', gradient);
  }

  set(value: T, disabled = false): void {
    this.disabled = disabled;
    this.items.forEach((item, i) => {
      const b = this.buttons[i];
      if (!b) return;
      const on = item.value === value;
      setAttr(b, 'aria-checked', on);
      b.tabIndex = on ? 0 : -1;
      setAttr(b, 'aria-disabled', disabled);
    });
  }
}

/** A switch (role=switch) with a label to its left. */
export class Switch {
  readonly root: HTMLElement;
  readonly button: HTMLButtonElement;
  private readonly text: HTMLElement;

  constructor(
    label: string,
    private readonly onToggle: (on: boolean) => void,
  ) {
    this.text = el('span', {}, label);
    this.button = el('button', { type: 'button', role: 'switch', 'aria-checked': 'false' });
    this.button.addEventListener('click', () => {
      if (this.button.getAttribute('aria-disabled') === 'true') return;
      this.onToggle(this.button.getAttribute('aria-checked') !== 'true');
    });
    this.root = el('div', { class: 'rangebox' }, this.text, this.button);
  }

  set(on: boolean, disabled: boolean, label: string, ariaLabel: string): void {
    setAttr(this.button, 'aria-checked', on);
    setAttr(this.button, 'aria-disabled', disabled);
    setAttr(this.button, 'aria-label', ariaLabel);
    if (this.text.textContent !== label) this.text.textContent = label;
  }
}

/** A "show more" row: chevron, text, a collapsible region below it. */
export class Disclosure {
  readonly button: HTMLButtonElement;
  readonly region: HTMLElement;
  readonly body: HTMLElement;
  private open = false;

  constructor(
    private readonly closedLabel: string,
    private readonly openLabel: string,
    onToggle?: (open: boolean) => void,
  ) {
    this.button = el('button', { type: 'button', class: 'disc', 'aria-expanded': 'false' });
    this.button.append(icon('chevron'), this.closedLabel);
    this.body = el('div', { class: 'collapse-in' });
    const id = nextId('adv');
    this.region = el('div', { class: 'collapse', id, 'data-open': 'false' }, this.body);
    this.button.setAttribute('aria-controls', id);
    this.region.inert = true;
    this.button.addEventListener('click', () => {
      this.setOpen(!this.open);
      onToggle?.(this.open);
    });
  }

  setOpen(open: boolean): void {
    this.open = open;
    setAttr(this.button, 'aria-expanded', open);
    this.region.dataset['open'] = String(open);
    this.region.inert = !open;
    const text = open ? this.openLabel : this.closedLabel;
    const node = this.button.lastChild;
    if (node && node.textContent !== text) node.textContent = text;
  }
}

/** A quiet "reset" button of one settings group (disabled while nothing changed). */
export function resetButton(title: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', {
    type: 'button',
    class: 'btn small quiet reset',
    title,
    'aria-label': title,
  });
  b.append(icon('refresh'));
  b.addEventListener('click', onClick);
  return b;
}
