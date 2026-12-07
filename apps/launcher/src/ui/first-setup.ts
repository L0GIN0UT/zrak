/**
 * First-start setup: a short dialog over the launcher, four steps. Every choice applies at once
 * (the same settings path as the Settings screen); closing it by the cross or Esc counts as
 * finishing, so nothing here can trap the user. The language switch reloads the page (hidden: the
 * window fades out and comes back with the dialog already on its step), which is why the step
 * lives in `sessionStorage`.
 */
import { currentLanguage, t, type Lang } from '../copy';
import type { Settings } from '../ipc';
import { rowState, type ReactionRow } from '../model/settings-model';
import type { AppState } from '../model/state';
import type { StartupModel } from '../model/startup';
import { Segmented } from './converter/controls';
import { clear, el, setAttr } from './dom';
import { icon, type IconName } from './icons';
import { privacyNote } from './privacy-note';
import { settingRow, switchButton } from './rows';
import { LaunchControls } from './startup-controls';

export const STEP_KEY = 'zrak.setupStep';
export const STEP_COUNT = 4;

export interface FirstSetupActions {
  change(patch: (s: Settings) => Settings): void;
  toggleReaction(row: ReactionRow): void;
  /** Stores the language and reloads the page (the dialog comes back on the same step). */
  setLanguage(lang: Lang): void;
  startup: StartupModel;
}

/** The step to show: a stored one when it is valid, else the first. Pure. */
export function readStep(raw: string | null): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n < STEP_COUNT ? n : 0;
}

/** Whether the dialog is due: the first start, once the library has loaded, nothing else open. Pure. */
export function setupDue(s: AppState): boolean {
  return !s.settings.setupDone && s.themes.length > 0 && s.dialog === null;
}

const REACTIONS: readonly {
  row: ReactionRow;
  icon: IconName;
  label: () => string;
  hint?: () => string;
  note?: readonly ['privacy.audio' | 'privacy.typing', 'privacy.audioFull' | 'privacy.typingFull'];
}[] = [
  {
    row: 'cursor',
    icon: 'cursor',
    label: () => t('rx.pointer'),
    hint: () => t('setup.cursor.hint'),
  },
  { row: 'clicks', icon: 'click', label: () => t('rx.click'), hint: () => t('setup.click.hint') },
  {
    row: 'audio',
    icon: 'sound',
    label: () => t('rx.audio'),
    note: ['privacy.audio', 'privacy.audioFull'],
  },
  {
    row: 'typing',
    icon: 'keys',
    label: () => t('rx.typing'),
    note: ['privacy.typing', 'privacy.typingFull'],
  },
];

export class FirstSetup {
  readonly root = el('div', { class: 'modal', inert: true });
  private readonly counter = el('p', { class: 'wiz-step', 'aria-live': 'polite' });
  private readonly dots: HTMLButtonElement[] = [];
  private readonly panels: HTMLElement[] = [];
  private readonly titles: HTMLElement[] = [];
  private readonly back = el('button', { type: 'button', class: 'btn' }, t('setup.back'));
  private readonly next = el('button', { type: 'button', class: 'btn primary' });
  private readonly dialog: HTMLElement;
  private readonly switches = new Map<ReactionRow, HTMLButtonElement>();
  private readonly language = new Segmented<Lang>(
    [
      { value: 'ru', label: t('set.language.ru') },
      { value: 'en', label: t('set.language.en') },
    ],
    t('set.language'),
    (v) => this.actions.setLanguage(v),
  );
  private readonly launch: LaunchControls;
  private step = readStep(sessionStorage.getItem(STEP_KEY));
  private open = false;
  private current: Settings | null = null;

  constructor(private readonly actions: FirstSetupActions) {
    this.launch = new LaunchControls({
      startup: actions.startup,
      changeAccent: (v) => actions.change((s) => ({ ...s, systemAccent: v })),
      changeSelection: (on) => actions.change((s) => ({ ...s, systemSelection: on })),
      changeFrameRate: (v) => actions.change((s) => ({ ...s, frameRate: v })),
    });
    const x = el('button', {
      type: 'button',
      class: 'x',
      'aria-label': t('setup.close'),
      title: t('setup.close'),
    });
    x.append(icon('close'));
    x.addEventListener('click', () => this.finish());

    const body = el('div', { class: 'wiz-body' });
    const bodies = [this.welcome(), this.reactions(), this.launchStep(), this.trayStep()];
    bodies.forEach((content, i) => {
      const title = el('h2', { id: `wiz-t${i + 1}` }, t(`setup.t${i + 1}` as 'setup.t1'));
      this.titles.push(title);
      const panel = el(
        'section',
        { class: 'wiz-panel', 'aria-labelledby': title.id },
        title,
        content,
      );
      this.panels.push(panel);
      body.append(panel);
    });

    const dots = el('div', { class: 'wiz-dots' });
    for (let i = 0; i < STEP_COUNT; i++) {
      const dot = el('button', { type: 'button', class: 'wiz-dot' }, el('i', {}));
      dot.setAttribute(
        'aria-label',
        `${t('setup.step', { n: i + 1, total: STEP_COUNT })}: ${t(`setup.t${i + 1}` as 'setup.t1')}`,
      );
      dot.addEventListener('click', () => this.go(i));
      this.dots.push(dot);
      dots.append(dot);
    }
    this.back.addEventListener('click', () => this.go(this.step - 1));
    this.next.addEventListener('click', () => this.advance());

    this.dialog = el(
      'div',
      { class: 'dialog wizard', role: 'dialog', 'aria-modal': 'true' },
      x,
      this.counter,
      body,
      el('div', { class: 'wiz-foot' }, dots, el('div', { class: 'btns' }, this.back, this.next)),
    );
    this.root.append(this.dialog);
    this.paint();
  }

  get isOpen(): boolean {
    return this.open;
  }

  // ---- steps -----------------------------------------------------------------------------------

  private welcome(): HTMLElement {
    const lang = settingRow({
      icon: 'monitor',
      label: t('set.language'),
      hint: t('set.language.hint'),
      control: this.language.root,
      stack: true,
    });
    return el(
      'div',
      { class: 'wiz-content' },
      el('p', {}, t('setup.welcome1')),
      el('p', {}, t('setup.welcome2')),
      lang.root,
    );
  }

  private reactions(): HTMLElement {
    const box = el('div', { class: 'wiz-content' }, el('p', {}, t('set.privacy.note')));
    for (const r of REACTIONS) {
      const sw = switchButton(r.label());
      sw.addEventListener('click', () => this.actions.toggleReaction(r.row));
      this.switches.set(r.row, sw);
      box.append(
        settingRow({ icon: r.icon, label: r.label(), hint: r.hint?.(), control: sw }).root,
      );
      if (r.note) box.append(privacyNote(r.note[0], r.note[1]));
    }
    return box;
  }

  private launchStep(): HTMLElement {
    return el(
      'div',
      { class: 'wiz-content' },
      this.launch.autostart.root,
      this.launch.fast.root,
      this.launch.accent.root,
      this.launch.selection.root,
      this.launch.fps.root,
    );
  }

  /** A drawn corner of the taskbar with the tray icon marked, and the menu it opens. */
  private trayStep(): HTMLElement {
    const menu = el(
      'ul',
      { class: 'tray-menu', 'aria-hidden': 'true' },
      el('li', {}, t('tab.library')),
      el('li', {}, t('tab.converter')),
      el('li', {}, t('tab.settings')),
      el('li', { class: 'sep' }, t('setup.tray.stop')),
      el('li', { class: 'sep' }, t('setup.tray.quit')),
    );
    const mark = el('span', {
      class: 'tray-zrak',
      role: 'img',
      'aria-label': t('setup.tray.icon'),
    });
    mark.append(
      glyph('<rect x="2.5" y="2.5" width="11" height="11"/><path d="M5 6h6M5 8h4M5 10h6"/>'),
      menu,
    );
    const bar = el(
      'div',
      { class: 'taskbar', 'aria-hidden': 'true' },
      glyph('<path d="M2 2h5v5H2zM9 2h5v5H9zM2 9h5v5H2zM9 9h5v5H9z"/>'),
      glyph('<rect x="2.5" y="3.5" width="11" height="9"/>'),
      glyph('<rect x="2.5" y="3.5" width="11" height="9"/><path d="M2.5 6.5h11"/>'),
      el('span', { class: 'grow' }),
      el('span', { class: 'chev' }, glyph('<path d="M4 10l4-4 4 4"/>')),
      glyph('<path d="M3 11a7 7 0 0 1 10 0M5 9a4 4 0 0 1 6 0M8 12h.01"/>'),
      mark,
      el('span', { class: 'clock' }),
    );
    return el(
      'div',
      { class: 'wiz-content wiz-tray' },
      el('p', {}, t('setup.tray')),
      el('div', { class: 'tray-demo' }, bar),
    );
  }

  // ---- state -----------------------------------------------------------------------------------

  /** Moves to a step (a dot, Back, Next); the panels slide by their position, so it can be interrupted. */
  go(to: number): void {
    const next = Math.min(STEP_COUNT - 1, Math.max(0, to));
    if (next === this.step) return;
    this.step = next;
    sessionStorage.setItem(STEP_KEY, String(next));
    this.paint();
  }

  private advance(): void {
    if (this.step === STEP_COUNT - 1) this.finish();
    else this.go(this.step + 1);
  }

  /** Done, the cross and Esc: the setup is over and what was chosen stays. */
  finish(): void {
    sessionStorage.removeItem(STEP_KEY);
    this.actions.change((s) =>
      s.setupDone && s.firstRunDone ? s : { ...s, setupDone: true, firstRunDone: true },
    );
  }

  private paint(): void {
    this.panels.forEach((p, i) => {
      const pos = i < this.step ? 'before' : i > this.step ? 'after' : 'current';
      p.dataset['pos'] = pos;
      p.inert = pos !== 'current';
    });
    this.dots.forEach((d, i) => {
      setAttr(d, 'aria-current', i === this.step ? 'step' : 'false');
      d.toggleAttribute('data-on', i === this.step);
    });
    this.counter.textContent = t('setup.step', { n: this.step + 1, total: STEP_COUNT });
    this.dialog.setAttribute('aria-labelledby', this.titles[this.step]?.id ?? '');
    this.back.disabled = this.step === 0;
    const last = this.step === STEP_COUNT - 1;
    clear(this.next);
    this.next.append(t(last ? 'setup.done' : 'setup.next'));
  }

  /** Called with every state change. */
  render(s: AppState): void {
    const due = setupDue(s);
    if (due !== this.open) {
      this.open = due;
      this.root.toggleAttribute('data-open', due);
      this.root.inert = !due;
      if (due) this.next.focus({ preventScroll: true });
    }
    if (this.current === s.settings) return;
    this.current = s.settings;
    this.language.set(currentLanguage());
    this.launch.renderSettings(s.settings);
    for (const [row, sw] of this.switches) {
      setAttr(sw, 'aria-checked', rowState(s.settings, row).checked);
    }
  }

  /** The keyboard while the dialog is open: Esc finishes, Tab stays inside, Enter goes on. */
  onKey(e: KeyboardEvent): void {
    if (e.code === 'Escape') {
      e.preventDefault();
      this.finish();
    } else if (e.code === 'Tab') {
      this.trap(e);
    } else if (e.code === 'Enter' && !e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey) {
      const target = e.target as HTMLElement | null;
      const plain =
        !target ||
        target === document.body ||
        target === this.root ||
        target.getAttribute('role') === 'switch' ||
        target.getAttribute('role') === 'radio';
      if (!plain) return;
      e.preventDefault();
      this.advance();
    }
  }

  private trap(e: KeyboardEvent): void {
    const list = [...this.dialog.querySelectorAll<HTMLElement>('button, [tabindex]')].filter(
      (n) => n.tabIndex >= 0 && !(n as HTMLButtonElement).disabled && n.closest('[inert]') === null,
    );
    if (list.length === 0) return;
    const at = list.indexOf(document.activeElement as HTMLElement);
    const target = list[(at + (e.shiftKey ? -1 : 1) + list.length) % list.length];
    if (!target) return;
    e.preventDefault();
    target.focus();
  }
}

/** A 16 px line glyph for the taskbar drawing (constant markup, no user data). */
function glyph(body: string): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'tb-ic');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = body;
  return svg;
}
