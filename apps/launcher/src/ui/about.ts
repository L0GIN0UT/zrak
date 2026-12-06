/**
 * Settings: the update status row and the "About" section (version, licence, where the source is,
 * third-party notices). Text only: the page has no way to open a link, so the repository is shown
 * as text that can be selected.
 */
import { t } from '../copy';
import type { AboutInfo, UpdaterInfo } from '../ipc';
import { el, setAttr, setText } from './dom';
import { icon } from './icons';

/** What these two blocks need from the shell. */
export interface AboutHost {
  about(): Promise<AboutInfo>;
  updaterStatus(): Promise<UpdaterInfo>;
  updaterCheck(): Promise<UpdaterInfo>;
  updaterInstall(): Promise<void>;
}

type UpdateView =
  { kind: 'text'; text: string } | { kind: 'busy'; text: string } | { kind: 'offer'; text: string };

/** The line under the update switch, and what its buttons can do right now. Pure. */
export function updateView(
  info: UpdaterInfo | null,
  state: { checking: boolean; installing: boolean; failure: 'check' | 'install' | null },
): UpdateView {
  if (state.installing) return { kind: 'busy', text: t('up.installing') };
  if (state.checking) return { kind: 'busy', text: t('up.checking') };
  if (state.failure === 'install') return { kind: 'text', text: t('up.installFailed') };
  if (state.failure === 'check' || info?.state === 'failed') {
    return { kind: 'text', text: t('up.failed') };
  }
  switch (info?.state) {
    case 'available':
      return { kind: 'offer', text: t('up.available', { version: info.available ?? '' }) };
    case 'latest':
      return { kind: 'text', text: t('up.latest') };
    case 'inert':
      return { kind: 'text', text: t('up.inert') };
    default:
      return { kind: 'text', text: '' };
  }
}

/** "Проверить сейчас" and the answer; "Установить" appears only when a newer version is offered. */
export class UpdatesRow {
  readonly root = el('div', { class: 'row' });
  private readonly status = el('small', { role: 'status' });
  private readonly checkBtn = el('button', { type: 'button', class: 'btn small' });
  private readonly installBtn = el('button', { type: 'button', class: 'btn small primary' });
  private info: UpdaterInfo | null = null;
  private checking = false;
  private installing = false;
  private failure: 'check' | 'install' | null = null;

  constructor(private readonly host: AboutHost) {
    this.checkBtn.append(icon('refresh'), t('up.now'));
    this.installBtn.textContent = t('up.install');
    this.installBtn.hidden = true;
    this.checkBtn.addEventListener('click', () => void this.check());
    this.installBtn.addEventListener('click', () => void this.install());
    this.root.append(
      icon('refresh'),
      el('div', { class: 'lbl' }, el('span', {}, t('set.updates')), this.status),
      el('div', { class: 'btns' }, this.checkBtn, this.installBtn),
    );
    this.render();
  }

  /** Reads the state the shell already knows (no network access). */
  async load(): Promise<void> {
    try {
      this.info = await this.host.updaterStatus();
    } catch {
      this.info = null;
    }
    this.render();
  }

  private async check(): Promise<void> {
    if (this.checking || this.installing) return;
    this.checking = true;
    this.failure = null;
    this.render();
    try {
      this.info = await this.host.updaterCheck();
    } catch {
      this.failure = 'check';
    } finally {
      this.checking = false;
      this.render();
    }
  }

  private async install(): Promise<void> {
    if (this.checking || this.installing) return;
    this.installing = true;
    this.failure = null;
    this.render();
    try {
      await this.host.updaterInstall();
    } catch {
      this.failure = 'install';
    } finally {
      this.installing = false;
      this.render();
    }
  }

  private render(): void {
    const view = updateView(this.info, {
      checking: this.checking,
      installing: this.installing,
      failure: this.failure,
    });
    setText(this.status, view.text);
    const busy = view.kind === 'busy';
    // Nothing to check while the release has no update source: the button would only repeat the line.
    this.checkBtn.hidden = this.info?.state === 'inert';
    this.checkBtn.disabled = busy;
    this.installBtn.hidden = view.kind !== 'offer' && !(busy && this.installing);
    this.installBtn.disabled = busy;
    setAttr(this.root, 'aria-busy', busy);
  }
}

/** The About section: version, licence, source address, and the third-party notices on demand. */
export class AboutSection {
  readonly root = el('section', { 'aria-labelledby': 's-about' });
  private readonly version = el('span', { class: 'num' });
  private readonly repo = el('span', { class: 'num selectable' });
  private readonly notices = el('pre', { class: 'notices', tabindex: 0, hidden: true });
  private readonly toggle = el('button', {
    type: 'button',
    class: 'btn small',
    'aria-expanded': 'false',
  });
  private text = '';

  constructor(private readonly host: AboutHost) {
    this.root.append(
      el('h2', { id: 's-about' }, t('set.about')),
      this.row('panel', t('about.version'), this.version),
      this.row('shield', t('about.license'), el('span', {}, t('about.licenseValue'))),
      this.row('folder', t('about.repo'), this.repo),
      el(
        'div',
        { class: 'row' },
        icon('file'),
        el('div', { class: 'lbl' }, el('span', {}, t('about.notices'))),
        this.toggle,
      ),
      this.notices,
    );
    this.toggle.textContent = t('about.notices.show');
    this.toggle.addEventListener('click', () => this.flip());
  }

  private row(ic: 'panel' | 'shield' | 'folder', label: string, value: HTMLElement): HTMLElement {
    return el(
      'div',
      { class: 'row' },
      icon(ic),
      el('div', { class: 'lbl' }, el('span', {}, label)),
      value,
    );
  }

  async load(): Promise<void> {
    try {
      const info = await this.host.about();
      setText(this.version, info.version);
      setText(this.repo, info.repository);
      this.text = info.notices;
    } catch {
      this.text = '';
    }
    this.fillNotices();
  }

  private fillNotices(): void {
    setText(this.notices, this.text === '' ? t('about.notices.missing') : this.text);
  }

  private flip(): void {
    const open = this.toggle.getAttribute('aria-expanded') !== 'true';
    this.toggle.setAttribute('aria-expanded', String(open));
    this.toggle.textContent = t(open ? 'about.notices.hide' : 'about.notices.show');
    this.notices.hidden = !open;
  }
}
