/**
 * The list of reaction links of an own photo or video, as compact cards: event, parameter, strength,
 * smoothness, a switch and a remove button, with a live meter of the event. Rows are built once and
 * updated in place (a slider drag survives the state round trip); rows enter and leave with the
 * collapse pattern. Reactions apply to the preview at once, there is no Apply.
 */
import { decimalSeparator, t, type CopyKey } from '../copy';
import {
  MAX_LINKS,
  PRESET_IDS,
  SMOOTH_STEPS,
  SOURCES,
  SOURCE_IDS,
  TARGET_IDS,
  newLink,
  presetLinks,
  presetOf,
  smoothStepOf,
  type PresetId,
  type ReactionLink,
  type SmoothStep,
  type SourceId,
  type SourceValues,
  type TargetId,
} from '../model/reactions';
import type { ReactionRow } from '../model/settings-model';
import { Segmented } from './converter/controls';
import { el, setAttr, setText } from './dom';
import { icon } from './icons';
import { duration } from './motion';

export interface LinksEditorActions {
  /** The whole new list (the page keeps no other copy). */
  change(links: ReactionLink[]): void;
  /** Switches on the input of a link whose input is off. */
  enable(row: ReactionRow): void;
}

interface Row {
  wrap: HTMLElement;
  src: HTMLSelectElement;
  tgt: HTMLSelectElement;
  range: HTMLInputElement;
  num: HTMLInputElement;
  smooth: Segmented<SmoothStep>;
  sw: HTMLButtonElement;
  remove: HTMLButtonElement;
  fill: HTMLElement;
  meter: HTMLElement;
  off: HTMLElement;
  offText: HTMLElement;
  source: SourceId;
  isOff: boolean;
  shown: number;
}

const SMOOTH_STEP_IDS = Object.keys(SMOOTH_STEPS) as SmoothStep[];
const METER_RESOLUTION = 200;

const srcLabel = (id: SourceId): string => t(`lk.src.${id}` as CopyKey);
/** A parameter the style panels also have is called the same here. */
const STYLE_NAMES: Partial<Record<TargetId, CopyKey>> = {
  brightness: 'st.gamma',
  detail: 'st.detail',
  tear: 'st.tear',
  split: 'st.split',
  scan: 'st.scan',
  density: 'st.density',
};
const tgtLabel = (id: TargetId): string => t(STYLE_NAMES[id] ?? (`lk.tgt.${id}` as CopyKey));
const presetLabel = (id: PresetId): string => t(`lk.preset.${id}` as CopyKey);
const pct = (amount: number): number => Math.round(amount * 100);

function options<T extends string>(
  ids: readonly T[],
  label: (id: T) => string,
): HTMLOptionElement[] {
  return ids.map((id) => el('option', { value: id }, label(id)));
}

export class LinksEditor {
  readonly root = el('div', { class: 'own-links' });
  private readonly list = el('div', { class: 'lk-list' });
  private readonly empty = el('div', { class: 'lk-empty collapse' });
  private readonly presetBox = el('div', {
    class: 'lk-presets',
    role: 'group',
    'aria-label': t('lk.presets'),
  });
  private readonly presetButtons = new Map<PresetId, HTMLButtonElement>();
  private readonly presetDesc = el('p', { class: 'lk-desc' });
  private readonly undoBar = el('div', { class: 'collapse lk-undo' });
  private readonly undoText = el('span');
  private readonly add = el('button', { type: 'button', class: 'btn small lk-add' });
  private readonly rows = new Map<string, Row>();
  private links: ReactionLink[] = [];
  private owner: string | null = null;
  private undo: ReactionLink[] | null = null;
  private isOn: (row: ReactionRow) => boolean = () => true;

  constructor(private readonly actions: LinksEditorActions) {
    for (const id of PRESET_IDS) {
      const b = el('button', {
        type: 'button',
        class: 'btn small',
        'aria-pressed': 'false',
        title: t(`lk.preset.${id}.desc` as CopyKey),
      });
      b.append(presetLabel(id));
      b.addEventListener('click', () => this.applyPreset(id));
      this.presetButtons.set(id, b);
      this.presetBox.append(b);
    }
    const undoBtn = el('button', { type: 'button', class: 'link' }, t('lk.undo'));
    undoBtn.addEventListener('click', () => {
      const back = this.undo;
      this.hideUndo();
      if (back) this.emit(back);
    });
    this.undoBar.append(el('div', { class: 'collapse-in note-line' }, this.undoText, ' ', undoBtn));
    this.undoBar.inert = true;
    this.empty.append(el('div', { class: 'collapse-in note-line' }, t('lk.empty')));
    this.empty.inert = true;
    this.add.append(icon('plus'), t('lk.add'));
    this.add.addEventListener('click', () => {
      if (this.links.length >= MAX_LINKS) return;
      this.hideUndo();
      this.emit([...this.links, newLink()]);
    });
    this.root.append(
      this.presetBox,
      this.presetDesc,
      this.undoBar,
      this.list,
      this.empty,
      this.add,
    );
  }

  /** Shows the list of the entry `owner`; `isOn` says whether the global switch of a source is on. */
  render(owner: string, links: readonly ReactionLink[], isOn: (row: ReactionRow) => boolean): void {
    const fresh = owner !== this.owner;
    if (fresh) {
      this.owner = owner;
      this.rows.clear();
      this.list.replaceChildren();
      this.hideUndo(true);
    }
    this.links = [...links];
    this.isOn = isOn;
    const live = new Set(links.map((l) => l.id));
    for (const [id, row] of this.rows) if (!live.has(id)) this.leave(id, row);
    let after: Element | null = null;
    for (const l of links) {
      let row = this.rows.get(l.id);
      if (!row) {
        row = this.makeRow(l);
        this.rows.set(l.id, row);
        this.enter(row, fresh);
      }
      this.paint(row, l);
      // Keep the DOM in list order without touching rows that are already in place.
      const here: Element | null = after ? after.nextElementSibling : this.list.firstElementChild;
      if (here !== row.wrap) this.list.insertBefore(row.wrap, here);
      after = row.wrap;
    }
    const none = links.length === 0;
    this.empty.toggleAttribute('data-open', none);
    this.empty.inert = !none;
    const full = links.length >= MAX_LINKS;
    setAttr(this.add, 'aria-disabled', full);
    this.add.title = full ? t('lk.add.disabled') : '';
    const matched = presetOf(links);
    for (const [id, b] of this.presetButtons) setAttr(b, 'aria-pressed', id === matched);
    setText(this.presetDesc, matched ? t(`lk.preset.${matched}.desc` as CopyKey) : '');
    this.presetDesc.hidden = matched === null;
  }

  /** One cheap update per frame: the bar of each row follows its event (transform only). */
  meter(values: Readonly<SourceValues> | null): void {
    for (const row of this.rows.values()) {
      if (row.isOff) continue;
      const v = values?.[row.source] ?? 0;
      const x = SOURCES[row.source].bipolar ? (v + 1) / 2 : v;
      const q = Math.round(Math.min(1, Math.max(0, x)) * METER_RESOLUTION);
      if (q === row.shown) continue;
      row.shown = q;
      row.fill.style.transform = `scaleX(${(q / METER_RESOLUTION).toFixed(3)})`;
    }
  }

  // ---- edits -------------------------------------------------------------------------------------

  private emit(next: ReactionLink[]): void {
    this.links = next;
    this.actions.change(next);
  }

  private edit(id: string, patch: Partial<ReactionLink>): void {
    this.hideUndo();
    this.emit(this.links.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  }

  private applyPreset(id: PresetId): void {
    const before = this.links;
    const next = presetLinks(id);
    if (presetOf(before) === id) return;
    this.emit(next);
    this.undo = before;
    setText(this.undoText, t('lk.replaced', { name: presetLabel(id) }));
    this.undoBar.toggleAttribute('data-open', true);
    this.undoBar.inert = false;
  }

  private hideUndo(now = false): void {
    this.undo = null;
    this.undoBar.toggleAttribute('data-open', false);
    this.undoBar.inert = true;
    if (now) setText(this.undoText, '');
  }

  // ---- rows --------------------------------------------------------------------------------------

  private makeRow(l: ReactionLink): Row {
    const id = l.id;
    const src = el('select', { 'aria-label': t('lk.source') }, ...options(SOURCE_IDS, srcLabel));
    const tgt = el('select', { 'aria-label': t('lk.target') }, ...options(TARGET_IDS, tgtLabel));
    src.addEventListener('change', () => this.edit(id, { source: src.value as SourceId }));
    tgt.addEventListener('change', () => this.edit(id, { target: tgt.value as TargetId }));
    const range = el('input', {
      type: 'range',
      min: -100,
      max: 100,
      step: 1,
      'aria-label': t('lk.amount'),
      title: t('lk.amount.hint'),
    });
    const num = el('input', {
      type: 'number',
      min: -100,
      max: 100,
      step: 1,
      inputmode: 'numeric',
      'aria-label': t('lk.amount.number'),
      title: t('lk.amount.hint'),
    });
    const amount = (raw: string): void => {
      if (raw.trim() === '' || !Number.isFinite(Number(raw))) return;
      this.edit(id, { amount: Math.min(100, Math.max(-100, Math.round(Number(raw)))) / 100 });
    };
    range.addEventListener('input', () => amount(range.value));
    num.addEventListener('input', () => amount(num.value));
    num.addEventListener('change', () => {
      const l2 = this.links.find((x) => x.id === id);
      if (l2) num.value = String(pct(l2.amount)); // normalise what was typed
    });
    const smooth = new Segmented<SmoothStep>(
      SMOOTH_STEP_IDS.map((s) => ({
        value: s,
        label: t(`lk.smooth.${s}` as CopyKey),
        title: t('lk.smooth.value', {
          s: String(SMOOTH_STEPS[s]).replace('.', decimalSeparator()),
        }),
      })),
      t('lk.smooth'),
      (s) => this.edit(id, { smooth: SMOOTH_STEPS[s] }),
    );
    const sw = el('button', {
      type: 'button',
      role: 'switch',
      'aria-checked': 'true',
      'aria-label': t('lk.enable'),
      title: t('lk.enable'),
    });
    sw.addEventListener('click', () => {
      const cur = this.links.find((x) => x.id === id);
      if (cur) this.edit(id, { enabled: !cur.enabled });
    });
    const remove = el('button', {
      type: 'button',
      class: 'x',
      'aria-label': t('lk.remove'),
      title: t('lk.remove'),
    });
    remove.append(icon('close'));
    remove.addEventListener('click', () => {
      this.hideUndo();
      this.emit(this.links.filter((x) => x.id !== id));
    });

    const fill = el('i');
    const meter = el('span', { class: 'lk-meter', 'aria-hidden': 'true' }, fill);
    const offText = el('span');
    const enable = el('button', { type: 'button', class: 'link' }, t('main.enable'));
    enable.addEventListener('click', () => {
      const cur = this.links.find((x) => x.id === id);
      if (cur) this.actions.enable(SOURCES[cur.source].row);
    });
    const off = el('span', { class: 'lk-off', hidden: true }, offText, ' ', enable);
    const card = el(
      'div',
      { class: 'lk-row', 'data-id': id },
      // The event above, an arrow, the parameter below: two full-width selects never truncate.
      el(
        'div',
        { class: 'lk-pair' },
        el('span', { 'aria-hidden': 'true' }),
        src,
        el('span', { 'aria-hidden': 'true' }, '↳'),
        tgt,
      ),
      el('div', { class: 'lk-live' }, meter, off),
      el('div', { class: 'lk-amount' }, range, num),
      el('div', { class: 'lk-foot' }, smooth.root, sw, remove),
    );
    const wrap = el('div', { class: 'collapse' }, el('div', { class: 'collapse-in' }, card));
    return {
      wrap,
      src,
      tgt,
      range,
      num,
      smooth,
      sw,
      remove,
      fill,
      meter,
      off,
      offText,
      source: l.source,
      isOff: false,
      shown: -1,
    };
  }

  /** Brings a row's controls up to date without disturbing the one being edited. */
  private paint(row: Row, l: ReactionLink): void {
    const idle = (e: Element): boolean => document.activeElement !== e;
    if (row.src.value !== l.source) row.src.value = l.source;
    if (row.tgt.value !== l.target) row.tgt.value = l.target;
    row.src.title = srcLabel(l.source);
    row.tgt.title = tgtLabel(l.target);
    const a = String(pct(l.amount));
    if (row.range.value !== a) row.range.value = a;
    if (idle(row.num) && row.num.value !== a) row.num.value = a;
    row.range.style.setProperty('--fill', `${(pct(l.amount) + 100) / 2}%`);
    row.smooth.set(smoothStepOf(l.smooth));
    setAttr(row.sw, 'aria-checked', l.enabled);
    row.wrap.classList.toggle('lk-disabled', !l.enabled);
    row.source = l.source;
    // A source whose global switch is off says so (and why) instead of showing a bar.
    const off = !this.isOn(SOURCES[l.source].row);
    row.isOff = off;
    row.meter.hidden = off;
    row.off.hidden = !off;
    if (off) {
      setText(row.offText, t('lk.off'));
      row.off.title = t('lk.off.title', { name: srcLabel(l.source) });
    }
    row.shown = -1; // the next meter frame repaints the bar
  }

  private enter(row: Row, instant: boolean): void {
    if (instant) {
      row.wrap.toggleAttribute('data-open', true);
      return;
    }
    row.wrap.inert = false;
    // The closed state must be painted once so the transition has somewhere to start from.
    requestAnimationFrame(() => row.wrap.toggleAttribute('data-open', true));
  }

  private leave(id: string, row: Row): void {
    this.rows.delete(id);
    row.wrap.inert = true;
    row.wrap.toggleAttribute('data-open', false);
    window.setTimeout(() => row.wrap.remove(), duration('--t-exit', 130) + 40);
  }
}
