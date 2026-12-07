import { t } from '../copy';
import { saverNote } from '../model/power';
import { drawerOpen, hasWallpaper, statusOf, type AppState, type Tab } from '../model/state';
import { append, clear, el, setAttr, setText } from './dom';
import { icon, type IconName } from './icons';
import { placeIndicator } from './motion';

export interface ChromeActions {
  tab(tab: Tab): void;
  stopWallpapers(): void;
  minimize(): void;
  toggleMaximize(): void;
  close(): void;
  drag(): void;
  closeAnswer(action: 'tray' | 'quit' | 'cancel', remember: boolean): void;
  /** The "export is running" dialog: wait for it, cancel it and close, or stay. */
  exportCloseAnswer(action: 'wait' | 'cancel-export' | 'stay'): void;
  dismissNotice(): void;
  /** The update mark on the Settings tab was pressed: show the Updates section itself. */
  showUpdates(): void;
}

const TABS: readonly {
  id: Tab;
  icon: IconName;
  label: 'tab.library' | 'tab.converter' | 'tab.settings';
}[] = [
  { id: 'library', icon: 'library', label: 'tab.library' },
  { id: 'converter', icon: 'convert', label: 'tab.converter' },
  { id: 'settings', icon: 'settings', label: 'tab.settings' },
];

function winButton(cls: string, label: string, name: IconName): HTMLButtonElement {
  const b = el('button', {
    type: 'button',
    class: cls,
    tabindex: -1,
    'aria-label': label,
    title: label,
  });
  b.append(icon(name));
  return b;
}

/** Title bar (drag region, tabs, the always-visible stop button, window controls). */
export class TitleBar {
  readonly root = el('header', { class: 'titlebar' });
  private readonly tabs = new Map<Tab, HTMLButtonElement>();
  private readonly nav = el('nav', { class: 'tabs', 'aria-label': t('appName') });
  private readonly tabInd = el('span', { class: 'slide-ind tab-ind', 'aria-hidden': 'true' });
  private readonly stopCell = el('div', { class: 'stopcell', hidden: true });
  private readonly maxButton = winButton('', t('win.maximize'), 'max');

  constructor(actions: ChromeActions) {
    const brand = el('div', { class: 'brand' }, el('i', {}, '▌'), t('appName'));
    const nav = this.nav;
    nav.append(this.tabInd);
    for (const def of TABS) {
      const b = el('button', { type: 'button', class: 'tab' });
      b.append(icon(def.icon), t(def.label));
      b.addEventListener('click', (e) => {
        actions.tab(def.id);
        // The warning mark itself leads to what it warns about, not just to the tab.
        if (def.id === 'settings' && this.updateMark.contains(e.target as Node)) {
          actions.showUpdates();
        }
      });
      this.tabs.set(def.id, b);
      nav.append(b);
    }
    const stop = el('button', {
      type: 'button',
      class: 'btn stop',
      title: t('win.stopWallpaper.title'),
    });
    stop.append(icon('stop'), t('win.stopWallpaper'));
    stop.addEventListener('click', () => actions.stopWallpapers());
    this.stopCell.append(stop);

    const min = winButton('', t('win.minimize'), 'min');
    min.addEventListener('click', () => actions.minimize());
    this.maxButton.addEventListener('click', () => actions.toggleMaximize());
    const close = winButton('close', t('win.close'), 'close');
    close.addEventListener('click', () => actions.close());
    const controls = el('div', { class: 'wincontrols' }, min, this.maxButton, close);

    const grow = el('span', { class: 'sp' });
    this.root.append(brand, nav, grow, this.stopCell, controls);
    // Dragging: the bare parts of the bar (not tabs, buttons). A double click maximises.
    this.root.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement;
      if (target.closest('button, a, input, select')) return;
      // Only the bar itself drags: a press that lands lower must never start a window move.
      if (e.clientY > this.root.getBoundingClientRect().bottom) return;
      if (e.detail >= 2) actions.toggleMaximize();
      else actions.drag();
    });
  }

  private readonly updateMark = icon('alert');

  /** A newer version waits (or not): the Settings tab carries a warning mark while it does. */
  setUpdate(version: string | null): void {
    const tab = this.tabs.get('settings');
    if (!tab) return;
    if (version === null) {
      this.updateMark.remove();
      tab.removeAttribute('title');
      tab.removeAttribute('aria-description');
      return;
    }
    const text = t('up.available', { version });
    this.updateMark.classList.add('tab-alert');
    tab.append(this.updateMark);
    tab.title = text;
    tab.setAttribute('aria-description', text);
  }

  render(s: AppState, prev: AppState | null): void {
    if (!prev || s.tab !== prev.tab) {
      for (const [id, b] of this.tabs) {
        if (id === s.tab) b.setAttribute('aria-current', 'page');
        else b.removeAttribute('aria-current');
      }
    }
    this.stopCell.hidden = !hasWallpaper(s);
    placeIndicator(this.nav, this.tabInd, this.tabs.get(s.tab) ?? null, 'x');
    if (!prev || s.maximized !== prev.maximized) {
      const label = s.maximized ? t('win.restore') : t('win.maximize');
      this.maxButton.setAttribute('aria-label', label);
      this.maxButton.title = label;
      clear(this.maxButton);
      this.maxButton.append(icon(s.maximized ? 'restore' : 'max'));
    }
  }
}

/** Status bar: what runs now. The stop button and the key hints live elsewhere (tooltips). */
export class StatusBar {
  readonly root = el('footer', { class: 'statusbar' });
  private readonly live = el('span', { class: 'live-wrap' });
  private lastKey = '';

  constructor(private readonly names: (id: string) => string) {
    this.root.append(this.live);
  }

  private line(dot: '' | 'off' | 'warn', text: string, name = false): HTMLElement {
    const span = el('span', { class: 'live' }, el('span', { class: `dot ${dot}`.trim() }));
    span.append(name ? el('span', { class: 'nm' }, text) : text);
    return span;
  }

  render(s: AppState): void {
    const st = statusOf(s);
    const themes = (ids: string[]): string => ids.map(this.names).join(', ');
    let key = st.kind;
    const lines: HTMLElement[] = [];
    switch (st.kind) {
      case 'attaching':
        lines.push(this.line('off', t('status.attaching')));
        break;
      case 'failed':
        lines.push(this.line('warn', t('status.failed')));
        break;
      case 'lost':
        lines.push(this.line('warn', t('status.monitorLost', { n: st.monitor })));
        key += st.monitor;
        break;
      case 'wallpaper': {
        const text =
          st.monitor === null
            ? t('status.wallpaper', { theme: themes(st.themeIds) })
            : t('status.wallpaperMon', { theme: themes(st.themeIds), n: st.monitor });
        lines.push(this.line('', text, true));
        key += text;
        break;
      }
      case 'window': {
        const text = t('status.window', { theme: themes(st.themeIds) });
        lines.push(this.line('', text, true));
        key += text;
        break;
      }
      case 'idle':
        lines.push(this.line('off', t('status.idle')));
        break;
    }
    const note = saverNote(s.power, s.settings, hasWallpaper(s));
    if (note) {
      const text = t(note.key, { n: note.charge ?? 0 });
      lines.push(this.line(note.key === 'status.batteryStopped' ? 'warn' : '', text));
      key += `|${text}`;
    }
    if (s.notice !== null && st.kind !== 'failed') key += `|${s.notice}`;
    if (key !== this.lastKey) {
      this.lastKey = key;
      clear(this.live);
      append(this.live, lines);
    }
  }
}

/** The "close the launcher while wallpapers run" dialog. */
export class CloseDialog {
  readonly root = el('div', { class: 'modal', inert: true });
  private readonly body = el('p');
  private readonly remember = el('button', {
    type: 'button',
    role: 'switch',
    'aria-checked': 'false',
    'aria-label': t('close.remember'),
  });
  private readonly buttons: HTMLButtonElement[] = [];
  private opener: Element | null = null;

  constructor(private readonly actions: ChromeActions) {
    const title = el('h2', { id: 'close-title' }, t('close.title'));
    const tray = el('button', { type: 'button', class: 'btn primary wide' }, t('close.tray'));
    const quit = el('button', { type: 'button', class: 'btn stop wide' }, t('close.quit'));
    const cancel = el('button', { type: 'button', class: 'btn wide' }, t('close.cancel'));
    this.buttons.push(tray, quit, cancel);
    tray.addEventListener('click', () => this.answer('tray'));
    quit.addEventListener('click', () => this.answer('quit'));
    cancel.addEventListener('click', () => this.answer('cancel'));
    this.remember.addEventListener('click', () => {
      const on = this.remember.getAttribute('aria-checked') !== 'true';
      this.remember.setAttribute('aria-checked', String(on));
    });
    const check = el('label', { class: 'check' }, this.remember, t('close.remember'));
    const x = el('button', {
      type: 'button',
      class: 'x',
      'aria-label': t('close.cancel'),
      title: t('close.cancel'),
    });
    x.append(icon('close'));
    x.addEventListener('click', () => this.answer('cancel'));
    this.buttons.push(x);
    const dialog = el(
      'div',
      { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'close-title' },
      x,
      title,
      this.body,
      el('div', { class: 'choices' }, tray, quit, cancel),
      check,
    );
    dialog.addEventListener('keydown', (e) => {
      if (e.code !== 'Tab') return;
      const focusables = [...this.buttons, this.remember];
      const at = focusables.indexOf(document.activeElement as HTMLButtonElement);
      const next = e.shiftKey ? at - 1 : at + 1;
      const target = focusables[(next + focusables.length) % focusables.length];
      if (target) {
        e.preventDefault();
        target.focus();
      }
    });
    this.root.append(dialog);
    // A click on the dimmed backdrop (not on the sheet) cancels, like Esc.
    this.root.addEventListener('mousedown', (e) => {
      if (e.target === this.root) this.answer('cancel');
    });
  }

  get isOpen(): boolean {
    return this.root.hasAttribute('data-open');
  }

  /** Escape closes it as "cancel". */
  cancel(): void {
    this.answer('cancel');
  }

  private answer(action: 'tray' | 'quit' | 'cancel'): void {
    const remember = this.remember.getAttribute('aria-checked') === 'true' && action !== 'cancel';
    this.actions.closeAnswer(action, remember);
  }

  render(s: AppState, prev: AppState | null): void {
    const open = s.dialog?.kind === 'close';
    if (s.dialog?.kind === 'close') {
      setText(this.body, t('close.body', { themes: s.dialog.themes.join(', ') }));
    }
    if (open === (prev?.dialog?.kind === 'close')) return;
    this.root.toggleAttribute('data-open', open);
    this.root.inert = !open;
    if (open) {
      this.opener = document.activeElement;
      this.remember.setAttribute('aria-checked', 'false');
      // Focus moves as the sheet starts to appear, not after it has finished.
      this.buttons[0]?.focus({ preventScroll: true }); // the safe choice: wallpapers keep running
    } else if (this.opener instanceof HTMLElement) {
      this.opener.focus();
      this.opener = null;
    }
  }
}

/**
 * "An export is running": «Дождаться» (the window closes by itself when it is done), «Отменить
 * экспорт и закрыть» and «Отмена». Same sheet, backdrop, focus trap and keys as `CloseDialog`.
 */
export class ExportCloseDialog {
  readonly root = el('div', { class: 'modal', inert: true });
  private readonly body = el('p');
  private readonly cancelExport = el('button', { type: 'button', class: 'btn stop wide' });
  private readonly buttons: HTMLButtonElement[] = [];
  private opener: Element | null = null;
  /** Percent shown in the text; set by the app before the dialog opens. */
  percent = (): number => 0;

  constructor(private readonly actions: ChromeActions) {
    const title = el('h2', { id: 'xclose-title' }, t('xclose.title'));
    const wait = el('button', { type: 'button', class: 'btn primary wide two' });
    wait.append(el('span', {}, t('xclose.wait')));
    wait.append(el('small', {}, t('xclose.waitSub')));
    const stay = el('button', { type: 'button', class: 'btn wide two' });
    stay.append(el('span', {}, t('xclose.cancel')), el('small', {}, t('xclose.cancelSub')));
    this.buttons.push(wait, this.cancelExport, stay);
    wait.addEventListener('click', () => actions.exportCloseAnswer('wait'));
    this.cancelExport.addEventListener('click', () => actions.exportCloseAnswer('cancel-export'));
    stay.addEventListener('click', () => actions.exportCloseAnswer('stay'));
    const x = el('button', {
      type: 'button',
      class: 'x',
      'aria-label': t('xclose.cancel'),
      title: t('xclose.cancel'),
    });
    x.append(icon('close'));
    x.addEventListener('click', () => actions.exportCloseAnswer('stay'));
    this.buttons.push(x);
    const dialog = el(
      'div',
      { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'xclose-title' },
      x,
      title,
      this.body,
      el('div', { class: 'choices' }, wait, this.cancelExport, stay),
    );
    dialog.addEventListener('keydown', (e) => {
      if (e.code !== 'Tab') return;
      const at = this.buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = e.shiftKey ? at - 1 : at + 1;
      const target = this.buttons[(next + this.buttons.length) % this.buttons.length];
      if (target) {
        e.preventDefault();
        target.focus();
      }
    });
    this.root.append(dialog);
    this.root.addEventListener('mousedown', (e) => {
      if (e.target === this.root) actions.exportCloseAnswer('stay');
    });
  }

  /** Escape: the same as «Отмена». */
  cancel(): void {
    this.actions.exportCloseAnswer('stay');
  }

  render(s: AppState, prev: AppState | null): void {
    const d = s.dialog;
    const open = d?.kind === 'export';
    if (d?.kind === 'export') {
      setText(this.body, t(d.quit ? 'xclose.bodyQuit' : 'xclose.body', { pct: this.percent() }));
      setText(this.cancelExport, t(d.quit ? 'xclose.cancelExportQuit' : 'xclose.cancelExport'));
    }
    if (open === (prev?.dialog?.kind === 'export')) return;
    this.root.toggleAttribute('data-open', open);
    this.root.inert = !open;
    if (open) {
      this.opener = document.activeElement;
      this.buttons[0]?.focus({ preventScroll: true }); // the safe choice: the export goes on
    } else if (this.opener instanceof HTMLElement) {
      this.opener.focus();
      this.opener = null;
    }
  }
}

/** Shows the drawer state on the body (CSS keys off it). */
export function applyBodyState(s: AppState): void {
  const body = document.body;
  setAttr(body, 'data-drawer', drawerOpen(s) ? 'open' : 'closed');
  setAttr(body, 'data-monitors', String(Math.max(1, s.monitors.length)));
  if (s.clean && s.tab === 'library') body.setAttribute('data-clean', '');
  else body.removeAttribute('data-clean');
}
