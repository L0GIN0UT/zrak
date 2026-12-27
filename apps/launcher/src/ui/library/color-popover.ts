/**
 * The colour picker of the panel: one popover, anchored to the swatch that opened it. Every change
 * is applied at once; Enter, a click outside or a scroll that moves the swatch keeps it, Escape
 * puts back what was there.
 */
import { t } from '../../copy';
import { hexToHsv, hsvToHex, normalizeHex, type Hsv } from '../../model/color';
import { nextStop, pickerKey } from '../../model/picker-keys';
import type { SchemePresetId } from '@asci/themes';
import { el, setAttr, setText } from '../dom';
import { icon } from '../icons';
import { SchemeSets } from './scheme-sets';

export interface PickerRequest {
  /** The item the colour belongs to: another selection closes the popover. */
  owner: string;
  title: string;
  value: string;
  set: (hex: string) => void;
  reset: { label: string; run: () => void };
  /** Puts back exactly what there was when the popover opened. */
  restore: () => void;
  /** The ready sets, for the scheme's main colour only. */
  presets?: { active: SchemePresetId | null; pick(id: SchemePresetId): void };
}

const ANCHOR = '--colour-anchor';
const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

export class ColorPopover {
  /** Focusable, so a click on a title or a gap keeps the keys (Escape above all) in the popover. */
  readonly root = el('div', { class: 'colorpop', popover: 'auto', role: 'dialog', tabindex: -1 });
  private readonly title = el('h3');
  private readonly area = el('div', {
    class: 'sv',
    role: 'slider',
    tabindex: 0,
    autofocus: true,
    'aria-label': t('col.sv'),
    'aria-valuemin': 0,
    'aria-valuemax': 100,
  });
  private readonly marker = el('i', { 'aria-hidden': 'true' });
  private readonly hue = el('input', {
    type: 'range',
    class: 'hue',
    min: 0,
    max: 359,
    step: 1,
    'aria-label': t('col.hue'),
  });
  private readonly chip = el('i', { class: 'chip', 'aria-hidden': 'true' });
  private readonly hex = el('input', {
    type: 'text',
    class: 'hex',
    maxlength: 7,
    autocomplete: 'off',
    spellcheck: 'false',
    'aria-label': t('col.hex'),
  });
  private readonly bad = el('p', { class: 'col-bad', role: 'alert', hidden: true }, t('col.bad'));
  private readonly sets = new SchemeSets((id) => this.pickSet(id));
  private readonly reset = el('button', { type: 'button', class: 'btn small quiet' });
  private readonly resetText = el('span');
  private request: PickerRequest | null = null;
  private anchor: HTMLElement | null = null;
  /** Keeps the anchor name until the next opening, so the popover can leave from where it is. */
  private named: HTMLElement | null = null;
  private hsv: Hsv = { h: 0, s: 0, v: 0 };
  private colour = '#000000';
  /** The swatch whose popover was open when it was pressed: that press closes it. */
  private pressedOpen: HTMLElement | null = null;
  /** Where the swatch stood when the popover opened. */
  private anchorTop = 0;

  /** `reveal` scrolls a swatch to where the popover has room, before it opens. */
  constructor(private readonly reveal?: (anchor: HTMLElement) => void) {
    const close = el('button', {
      type: 'button',
      class: 'x',
      title: t('col.close'),
      'aria-label': t('col.close'),
    });
    close.append(icon('close'));
    close.addEventListener('click', () => this.close());
    this.area.append(this.marker);
    this.reset.append(icon('refresh'), this.resetText);
    this.reset.addEventListener('click', () => {
      this.request?.reset.run();
      this.bad.hidden = true;
    });
    this.root.append(
      el('header', {}, this.title, close),
      this.area,
      this.hue,
      el('div', { class: 'hexrow' }, this.chip, this.hex),
      this.bad,
      this.sets.root,
      this.reset,
      el('p', { class: 'keys' }, t('col.keys')),
    );
    this.wire();
  }

  /** Makes a swatch button open the popover for what `request` returns at that moment. */
  attach(button: HTMLElement, request: () => PickerRequest | null): void {
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-expanded', 'false');
    button.addEventListener('pointerdown', () => {
      this.pressedOpen = this.anchor === button ? button : null;
    });
    button.addEventListener('click', (e) => {
      const toggledOff = this.anchor === button || (e.detail > 0 && this.pressedOpen === button);
      this.pressedOpen = null;
      if (toggledOff) {
        this.close();
        return;
      }
      const wanted = request();
      if (wanted) this.open(button, wanted);
    });
  }

  private open(anchor: HTMLElement, request: PickerRequest): void {
    this.close();
    this.named?.style.removeProperty('anchor-name');
    this.anchor = anchor;
    this.named = anchor;
    anchor.style.setProperty('anchor-name', ANCHOR);
    anchor.setAttribute('aria-expanded', 'true');
    this.request = request;
    this.bad.hidden = true;
    this.colour = '';
    this.update(request);
    this.reveal?.(anchor);
    this.root.showPopover();
    this.area.focus({ preventScroll: true });
    this.anchorTop = anchor.getBoundingClientRect().top;
    document.addEventListener('scroll', this.onScroll, { capture: true, passive: true });
  }

  /** The popover does not follow its swatch: once a scroll moves it away, the colour is kept. */
  private readonly onScroll = (e: Event): void => {
    const anchor = this.anchor;
    if (!anchor || !(e.target instanceof Node) || !e.target.contains(anchor)) return;
    if (Math.abs(anchor.getBoundingClientRect().top - this.anchorTop) > 1) this.close();
  };

  close(): void {
    if (!this.request) return;
    const anchor = this.anchor;
    const focused = this.root.contains(document.activeElement);
    this.root.hidePopover();
    this.closed();
    if (focused) anchor?.focus({ preventScroll: true });
  }

  private closed(): void {
    document.removeEventListener('scroll', this.onScroll, { capture: true });
    this.anchor?.setAttribute('aria-expanded', 'false');
    this.anchor = null;
    this.request = null;
  }

  /** The open popover follows the state; a request for another swatch is ignored. */
  refresh(anchor: HTMLElement, request: PickerRequest): void {
    if (this.anchor === anchor && this.request) this.update(request);
  }

  /** Closes the popover unless it belongs to the item on show. */
  keepFor(owner: string | null): void {
    if (this.request && this.request.owner !== owner) this.close();
  }

  private update(request: PickerRequest): void {
    // `restore` is the one taken at opening.
    this.request = { ...request, restore: this.request?.restore ?? request.restore };
    setText(this.title, request.title);
    this.root.setAttribute('aria-label', request.title);
    setText(this.resetText, request.reset.label);
    this.sets.root.hidden = !request.presets;
    this.sets.set(request.presets?.active ?? null);
    // A colour that came from here keeps its hue even where the hex cannot carry it (black, grey).
    if (request.value !== this.colour) {
      this.colour = request.value;
      this.hsv = hexToHsv(request.value);
      this.paint(true);
    }
  }

  private pickSet(id: SchemePresetId): void {
    this.request?.presets?.pick(id);
    this.bad.hidden = true;
  }

  private paint(withHex: boolean): void {
    const { h, s, v } = this.hsv;
    this.root.style.setProperty('--hue', hsvToHex({ h, s: 1, v: 1 }));
    this.marker.style.left = `${s * 100}%`;
    this.marker.style.top = `${(1 - v) * 100}%`;
    this.chip.style.background = this.colour;
    const hueValue = String(Math.round(h) % 360);
    if (this.hue.value !== hueValue) this.hue.value = hueValue;
    setAttr(this.area, 'aria-valuenow', String(Math.round(s * 100)));
    setAttr(
      this.area,
      'aria-valuetext',
      t('col.sv.value', { s: Math.round(s * 100), v: Math.round(v * 100) }),
    );
    if (withHex) {
      this.hex.value = this.colour.toUpperCase();
      this.hex.removeAttribute('aria-invalid');
    }
  }

  private apply(colour: string, withHex: boolean): void {
    this.colour = colour;
    this.bad.hidden = true;
    this.hex.removeAttribute('aria-invalid');
    this.paint(withHex);
    this.request?.set(colour);
  }

  private move(next: Partial<Hsv>): void {
    this.hsv = { ...this.hsv, ...next };
    this.apply(hsvToHex(this.hsv), true);
  }

  private typed(final: boolean): boolean {
    const raw = this.hex.value.trim();
    // While typing only the full form counts: "#c81" is on the way to "#c81e3c".
    const colour = !final && raw.replace('#', '').length < 6 ? null : normalizeHex(raw);
    if (colour === null) {
      if (final) {
        this.bad.hidden = false;
        this.hex.setAttribute('aria-invalid', 'true');
      }
      return false;
    }
    if (colour !== this.colour) {
      this.hsv = hexToHsv(colour);
      this.apply(colour, final);
    }
    return true;
  }

  private wire(): void {
    this.root.addEventListener('toggle', (e) => {
      if (e.newState === 'closed' && !this.root.matches(':popover-open')) {
        this.closed();
      }
    });
    const drag = (e: PointerEvent): void => {
      const box = this.area.getBoundingClientRect();
      this.move({
        s: clamp01((e.clientX - box.left) / box.width),
        v: 1 - clamp01((e.clientY - box.top) / box.height),
      });
    };
    this.area.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      this.area.focus();
      this.area.setPointerCapture(e.pointerId);
      drag(e);
    });
    this.area.addEventListener('pointermove', (e) => {
      if (this.area.hasPointerCapture(e.pointerId)) drag(e);
    });
    this.area.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 0.1 : 0.01;
      const { s, v } = this.hsv;
      if (e.code === 'ArrowLeft') this.move({ s: clamp01(s - step) });
      else if (e.code === 'ArrowRight') this.move({ s: clamp01(s + step) });
      else if (e.code === 'ArrowUp') this.move({ v: clamp01(v + step) });
      else if (e.code === 'ArrowDown') this.move({ v: clamp01(v - step) });
      else return;
      e.preventDefault();
    });
    this.hue.addEventListener('input', () => this.move({ h: Number(this.hue.value) }));
    this.hue.addEventListener('keydown', (e) => {
      if (!e.shiftKey || !e.code.startsWith('Arrow')) return;
      e.preventDefault();
      const dir = e.code === 'ArrowLeft' || e.code === 'ArrowDown' ? -10 : 10;
      this.move({ h: (this.hsv.h + dir + 360) % 360 });
    });
    this.hex.addEventListener('input', () => {
      this.bad.hidden = true;
      this.hex.removeAttribute('aria-invalid');
      this.typed(false);
    });
    this.hex.addEventListener('change', () => this.typed(true));
    this.root.addEventListener('keydown', (e) => this.onKey(e));
  }

  private onKey(e: KeyboardEvent): void {
    // The page's shortcuts do not act on keys meant for the picker.
    if (!e.ctrlKey && !e.metaKey) e.stopPropagation();
    const target = e.target;
    const action = pickerKey(
      e.code,
      target instanceof HTMLButtonElement ? 'button' : target === this.hex ? 'hex' : 'other',
    );
    if (action === null) return;
    e.preventDefault();
    if (action === 'restore') {
      this.request?.restore();
      this.close();
    } else if (action === 'keep') {
      if (target !== this.hex || this.typed(true)) this.close();
    } else {
      // Focus stays inside while the popover is open.
      const stops = [
        ...this.root.querySelectorAll<HTMLElement>('[tabindex], button, input'),
      ].filter((n) => n.tabIndex >= 0 && n.offsetParent !== null);
      const at = stops.indexOf(document.activeElement as HTMLElement);
      stops[nextStop(at, stops.length, e.shiftKey)]?.focus();
    }
  }
}
