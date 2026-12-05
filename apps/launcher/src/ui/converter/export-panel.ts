/**
 * The "Экспорт" box: what the file is for, its size and rate, the sentence that states the outcome,
 * and the one button that starts it. While an export runs the same box shows progress and a cancel;
 * when it is done it shows the result. The three views slide into each other (no jumps).
 */
import { t } from '../../copy';
import { el, setAttr, setText } from '../dom';
import { icon } from '../icons';
import { Segmented } from './controls';
import type { Fit } from './targets';

export interface ChoiceItem {
  id: string;
  label: string;
  sub?: string;
  /** Short label for the segmented row (the full label and `sub` go to the line under it). */
  short?: string;
}

/** An amber note above the button; `stop` (red) says the export will not fit. */
export interface WarnModel {
  text: string;
  level: 'warn' | 'stop';
  /** A link that fixes it ("Выбрать отрезок"). */
  action?: string | undefined;
}

export interface IdleModel {
  hasFile: boolean;
  opening: boolean;
  targets: readonly ChoiceItem[];
  targetId: string;
  /** What the chosen target means: its full name and format ("Для монтажа · MOV · прозрачный"). */
  targetDesc: string;
  /** The label of the disclosure that holds size, frame rate and sound. */
  moreLabel: string;
  sizes: readonly ChoiceItem[];
  sizeId: string;
  fit: Fit;
  /** Still pictures have no frame rate and no sound. */
  still: boolean;
  fps: readonly ChoiceItem[];
  fpsId: string;
  audio: { on: boolean; disabled: boolean; label: string; aria: string };
  summary: string;
  /** A long or huge file, or one that will not fit on the disk. */
  warn: WarnModel | null;
  /** The button's second line as pieces that never break inside (a value and its unit). */
  button: { label: string; parts: string[]; enabled: boolean };
}

export interface RunModel {
  percent: number;
  /** "37 % · осталось ≈ 12 с" */
  line: string;
  /** "кадр 167 из 450 · 42 кадр/с" */
  frames: string;
  path: string;
  saving: boolean;
  cancelling: boolean;
  confirming: boolean;
  /** The cancel button shows the key (Esc). */
  cancelLabel: string;
}

export interface DoneModel {
  title: string;
  meta: string;
}

export type PanelMode = 'idle' | 'exporting' | 'done';

export interface ExportPanelActions {
  target(id: string): void;
  size(id: string): void;
  fit(fit: Fit): void;
  fps(id: string): void;
  audio(on: boolean): void;
  start(): void;
  pickRange(): void;
  cancel(): void;
  keep(): void;
  confirmCancel(): void;
  reveal(): void;
  again(): void;
}

function section(mode: PanelMode): HTMLElement {
  const body = el('div', { class: 'collapse-in xbody' });
  const root = el('div', { class: 'collapse xsec', 'data-open': 'false', 'data-mode': mode }, body);
  root.inert = true;
  return root;
}

function inner(root: HTMLElement): HTMLElement {
  return root.firstElementChild as HTMLElement;
}

export class ExportPanel {
  readonly root = el('div', { class: 'exportbox', 'aria-label': t('ex.title') });
  private readonly idle = section('idle');
  private readonly running = section('exporting');
  private readonly done = section('done');
  private mode: PanelMode = 'idle';

  // idle
  private readonly presets = el('div', {
    class: 'presets',
    role: 'radiogroup',
    'aria-label': t('ex.target'),
  });
  private readonly presetBtns = new Map<string, HTMLButtonElement>();
  private readonly presetDesc = el('p', { class: 'sumline preset-desc' });
  private readonly moreBtn = el('button', {
    type: 'button',
    class: 'disclose',
    'aria-expanded': 'false',
  });
  private readonly moreText = el('span', {});
  private readonly more = el('div', { class: 'collapse', 'data-open': 'false' });
  private readonly size = el('select', { 'aria-label': t('ex.size') });
  private readonly fit: Segmented<Fit>;
  private readonly fpsSelect = el('select', { 'aria-label': t('ex.fps') });
  private readonly fpsRow = el('div', { class: 'fields2' });
  private readonly audioText = el('span', {});
  private readonly audioSwitch = el('button', {
    type: 'button',
    role: 'switch',
    'aria-checked': 'false',
  });
  private readonly summary = el('p', { class: 'sumline' });
  private readonly warn = el('p', { class: 'sumline warn-line' });
  private readonly warnText = el('span', {});
  private readonly warnLink = el('button', { type: 'button', class: 'link' });
  private readonly go = el('button', { type: 'button', class: 'btn primary two' });
  private readonly goLabel = el('span', {});
  private readonly goSub = el('small', { class: 'num go-sub' });

  // running
  private readonly bar = el('div', {
    class: 'bar',
    role: 'progressbar',
    'aria-valuemin': '0',
    'aria-valuemax': '100',
    'aria-valuenow': '0',
    'aria-label': t('ex.progress'),
  });
  private readonly barFill = el('i');
  private readonly runLine = el('p', { class: 'sumline num' });
  private readonly runFrames = el('p', { class: 'sumline num dim' });
  private readonly runPath = el('p', { class: 'sumline path' });
  private readonly cancel = el('button', { type: 'button', class: 'btn lg wide' });
  private readonly confirmBox = el('div', { class: 'confirm', role: 'group' });
  private readonly confirmText = el('p', { class: 'sumline' }, t('ex.cancel.confirm'));
  private readonly keep = el('button', { type: 'button', class: 'btn lg' }, t('ex.cancel.keep'));
  private readonly confirm = el('button', { type: 'button', class: 'btn lg stop' }, t('ex.cancel'));

  // done
  private readonly doneName = el('b', {});
  private readonly doneMeta = el('span', { class: 'num' });
  private readonly reveal = el('button', { type: 'button', class: 'btn primary wide' });
  private readonly again = el('button', { type: 'button', class: 'btn wide' }, t('ex.done.again'));

  private readonly lastTargets = { key: '' };

  constructor(private readonly a: ExportPanelActions) {
    this.fit = new Segmented<Fit>(
      [
        { value: 'contain', label: t('ex.fit.contain') },
        { value: 'cover', label: t('ex.fit.cover') },
      ],
      t('ex.frame'),
      (f) => a.fit(f),
      'seg sm tight',
    );
    this.moreBtn.addEventListener('click', () => {
      if (this.moreBtn.getAttribute('aria-disabled') === 'true') return;
      this.setMore(this.more.dataset['open'] !== 'true');
    });
    this.size.addEventListener('change', () => a.size(this.size.value));
    this.fpsSelect.addEventListener('change', () => a.fps(this.fpsSelect.value));
    this.audioSwitch.addEventListener('click', () => {
      if (this.audioSwitch.getAttribute('aria-disabled') === 'true') return;
      a.audio(this.audioSwitch.getAttribute('aria-checked') !== 'true');
    });
    this.warnLink.addEventListener('click', () => a.pickRange());
    this.go.append(this.goLabel, this.goSub);
    this.go.addEventListener('click', () => a.start());
    this.warn.append(
      el('span', { class: 'warn-mark', 'aria-hidden': 'true' }, '▲'),
      ' ',
      this.warnText,
      ' ',
      this.warnLink,
    );
    this.warn.hidden = true;

    const label = (text: string, control: HTMLElement): HTMLElement =>
      el('label', {}, el('span', { class: 'lbl' }, text), control);
    const moreBody = el(
      'div',
      { class: 'collapse-in xbody' },
      el(
        'div',
        { class: 'fields2' },
        label(t('ex.size'), this.size),
        el('div', { class: 'fitwrap' }, el('span', { class: 'lbl' }, t('ex.frame')), this.fit.root),
      ),
      this.fpsRow,
    );
    this.more.append(moreBody);
    this.more.inert = true;
    this.moreBtn.append(this.moreText, icon('chevron'));
    inner(this.idle).append(
      this.presets,
      this.presetDesc,
      el('div', { class: 'more-wrap' }, this.moreBtn, this.more),
      this.summary,
      this.warn,
      this.go,
    );
    this.fpsRow.append(
      label(t('ex.fps'), this.fpsSelect),
      el('div', { class: 'rangebox' }, this.audioText, this.audioSwitch),
    );

    this.bar.append(this.barFill);
    this.cancel.append(icon('close'), t('ex.cancel'), el('kbd', {}, 'Esc'));
    this.cancel.addEventListener('click', () => a.cancel());
    this.keep.addEventListener('click', () => a.keep());
    this.confirm.addEventListener('click', () => a.confirmCancel());
    this.confirmBox.append(
      this.confirmText,
      el('div', { class: 'confirm-btns' }, this.keep, this.confirm),
    );
    this.confirmBox.hidden = true;
    inner(this.running).append(
      this.bar,
      this.runLine,
      this.runFrames,
      this.runPath,
      this.cancel,
      this.confirmBox,
    );

    this.reveal.append(icon('folder'), t('ex.done.reveal'));
    this.reveal.addEventListener('click', () => a.reveal());
    this.again.addEventListener('click', () => a.again());
    inner(this.done).append(
      el(
        'div',
        { class: 'alert done', role: 'status' },
        icon('check'),
        el('div', { class: 'msg' }, this.doneName, this.doneMeta),
      ),
      this.reveal,
      this.again,
    );

    this.root.append(el('h2', {}, t('ex.title')), this.idle, this.running, this.done);
  }

  /** Opens or closes the size / rate / sound rows (they slide, nothing jumps). */
  private setMore(open: boolean): void {
    this.more.dataset['open'] = String(open);
    this.more.inert = !open;
    setAttr(this.moreBtn, 'aria-expanded', open);
  }

  /** Where Esc and a failure send the keyboard: the main button of the visible view. */
  focusMain(): void {
    const target =
      this.mode === 'exporting'
        ? this.confirmBox.hidden
          ? this.cancel
          : this.keep
        : this.mode === 'done'
          ? this.reveal
          : this.go;
    target.focus({ preventScroll: true });
  }

  get isFocusInside(): boolean {
    return this.root.contains(document.activeElement);
  }

  setMode(mode: PanelMode): void {
    this.mode = mode;
    for (const s of [this.idle, this.running, this.done]) {
      const open = s.dataset['mode'] === mode;
      s.dataset['open'] = String(open);
      s.inert = !open;
    }
  }

  private fillSelect(sel: HTMLSelectElement, items: readonly ChoiceItem[], value: string): void {
    const key = items.map((i) => `${i.id}\u0000${i.label}`).join('\u0001');
    if (sel.dataset['key'] !== key) {
      sel.dataset['key'] = key;
      sel.replaceChildren(
        ...items.map((i) => {
          const o = el('option', { value: i.id });
          o.textContent = i.sub ? `${i.label} · ${i.sub}` : i.label;
          return o;
        }),
      );
    }
    if (sel.value !== value) sel.value = value;
  }

  private fillPresets(items: readonly ChoiceItem[]): void {
    const key = items.map((i) => `${i.id}\u0000${i.label}\u0000${i.sub ?? ''}`).join('\u0001');
    if (this.lastTargets.key === key) return;
    this.lastTargets.key = key;
    this.presetBtns.clear();
    this.presets.replaceChildren();
    items.forEach((item, index) => {
      const b = el('button', {
        type: 'button',
        class: 'preset',
        role: 'radio',
        'aria-checked': 'false',
        'data-id': item.id,
      });
      b.append(el('b', {}, item.short ?? item.label));
      b.title = item.sub ? `${item.label} · ${item.sub}` : item.label;
      b.addEventListener('click', () => this.a.target(item.id));
      b.addEventListener('keydown', (e) => {
        const dir =
          e.code === 'ArrowRight' || e.code === 'ArrowDown'
            ? 1
            : e.code === 'ArrowLeft' || e.code === 'ArrowUp'
              ? -1
              : 0;
        if (dir === 0) return;
        e.preventDefault();
        const next = items[(index + dir + items.length) % items.length];
        if (!next) return;
        this.a.target(next.id);
        this.presetBtns.get(next.id)?.focus();
      });
      this.presetBtns.set(item.id, b);
      this.presets.append(b);
    });
  }

  renderIdle(m: IdleModel): void {
    this.fillPresets(m.targets);
    for (const [id, b] of this.presetBtns) {
      const on = id === m.targetId;
      setAttr(b, 'aria-checked', on);
      b.tabIndex = on ? 0 : -1;
      setAttr(b, 'aria-disabled', !m.hasFile);
    }
    setText(this.presetDesc, m.targetDesc);
    setText(this.moreText, m.moreLabel);
    setAttr(this.moreBtn, 'aria-disabled', !m.hasFile);
    if (!m.hasFile) this.setMore(false);
    this.fillSelect(this.size, m.sizes, m.sizeId);
    this.fit.set(m.fit, !m.hasFile);
    this.size.disabled = !m.hasFile;
    this.fpsRow.hidden = m.still;
    this.fillSelect(this.fpsSelect, m.fps, m.fpsId);
    this.fpsSelect.disabled = !m.hasFile;
    setAttr(this.audioSwitch, 'aria-checked', m.audio.on);
    setAttr(this.audioSwitch, 'aria-disabled', m.audio.disabled);
    setAttr(this.audioSwitch, 'aria-label', m.audio.aria);
    setText(this.audioText, m.audio.label);
    setText(this.summary, m.summary);
    this.summary.hidden = m.warn !== null || m.summary === '';
    this.warn.hidden = m.warn === null;
    if (m.warn) {
      setText(this.warnText, m.warn.text);
      setText(this.warnLink, m.warn.action ?? '');
      this.warnLink.hidden = !m.warn.action;
      this.warn.dataset['level'] = m.warn.level;
    }
    setText(this.goLabel, m.button.label);
    const parts = m.button.parts;
    const key = parts.join('');
    if (this.goSub.dataset['key'] !== key) {
      this.goSub.dataset['key'] = key;
      this.goSub.replaceChildren(
        ...parts.flatMap((p, i) => [
          ...(i > 0 ? [document.createTextNode(' ')] : []),
          el(
            'span',
            { class: 'u', 'data-opt': parts.length === 4 && i === 2 ? '1' : undefined },
            i < parts.length - 1 ? `${p} ·` : p,
          ),
        ]),
      );
    }
    const enabled = m.button.enabled && !m.opening;
    setAttr(this.go, 'aria-disabled', !enabled);
    setAttr(this.go, 'title', t('ex.go.title'));
  }

  renderRun(m: RunModel): void {
    this.barFill.style.setProperty('--p', String(m.percent / 100));
    setAttr(this.bar, 'aria-valuenow', String(m.percent));
    setText(this.runLine, m.line);
    setText(this.runFrames, m.frames);
    setText(this.runPath, m.path);
    setAttr(this.runPath, 'title', m.path);
    const wasConfirm = !this.confirmBox.hidden;
    this.confirmBox.hidden = !m.confirming;
    this.cancel.hidden = m.confirming;
    this.cancel.disabled = m.cancelling;
    this.bar.dataset['busy'] = String(m.saving || m.cancelling);
    if (m.confirming && !wasConfirm) this.keep.focus({ preventScroll: true });
    if (!m.confirming && wasConfirm && this.root.contains(document.activeElement)) {
      this.cancel.focus({ preventScroll: true });
    }
    const label = m.cancelling ? t('ex.cancelling') : m.cancelLabel;
    const text = this.cancel.childNodes[1];
    if (text && text.textContent !== label) text.textContent = label;
  }

  renderDone(m: DoneModel): void {
    setText(this.doneName, m.title);
    setAttr(this.doneName, 'title', m.title);
    setText(this.doneMeta, m.meta);
  }
}
