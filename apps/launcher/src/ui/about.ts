/**
 * Settings: the update status row and the "About" section (version, licence, where the source is,
 * third-party notices). Text only: the page has no way to open a link, so the repository is shown
 * as text that can be selected.
 */
import { t } from '../copy';
import type { AboutInfo, UpdaterInfo } from '../ipc';
import { el, setAttr, setText } from './dom';
import { formatBytes } from './converter/format';
import { icon } from './icons';

/** What these two blocks need from the shell. */
export interface AboutHost {
  about(): Promise<AboutInfo>;
  stateReport(): Promise<string>;
  updaterStatus(): Promise<UpdaterInfo>;
  updaterCheck(): Promise<UpdaterInfo>;
  updaterInstall(): Promise<void>;
}

type UpdateView =
  { kind: 'text'; text: string } | { kind: 'busy'; text: string } | { kind: 'offer'; text: string };

/** The download line while an update comes in; "Installing…" before the first byte. Pure. */
export function installText(info: UpdaterInfo | null): string {
  const done = info?.downloaded ?? 0;
  const total = info?.total ?? 0;
  if (total > 0 && done >= total) return t('up.installing');
  if (total > 0) return t('up.progress', { done: formatBytes(done), total: formatBytes(total) });
  if (done > 0) return t('up.progressUnknown', { done: formatBytes(done) });
  return t('up.installing');
}

/** The line under the update switch, and what its buttons can do right now. Pure. */
export function updateView(
  info: UpdaterInfo | null,
  state: {
    checking: boolean;
    installing: boolean;
    failure: 'check' | 'install' | 'export' | null;
  },
): UpdateView {
  if (state.installing) return { kind: 'busy', text: installText(info) };
  if (state.checking) return { kind: 'busy', text: t('up.checking') };
  if (state.failure === 'export') return { kind: 'text', text: t('up.exportRunning') };
  if (state.failure === 'install') return { kind: 'text', text: t('up.installFailed') };
  if (state.failure === 'check' || info?.state === 'failed') {
    return { kind: 'text', text: t('up.failed') };
  }
  switch (info?.state) {
    case 'available':
      return { kind: 'offer', text: t('up.available', { version: info.available ?? '' }) };
    case 'latest':
      return { kind: 'text', text: t('up.latest') };
    case 'exporting':
      return { kind: 'text', text: t('up.busyExport') };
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
  private readonly notes = el('small', { class: 'up-notes selectable', hidden: true });
  private readonly checkBtn = el('button', { type: 'button', class: 'btn small' });
  private readonly installBtn = el('button', { type: 'button', class: 'btn small primary' });
  private info: UpdaterInfo | null = null;
  private checking = false;
  private installing = false;
  private failure: 'check' | 'install' | 'export' | null = null;
  private poll: number | undefined;

  constructor(private readonly host: AboutHost) {
    this.checkBtn.append(icon('refresh'), t('up.now'));
    this.installBtn.textContent = t('up.install');
    this.installBtn.hidden = true;
    this.checkBtn.addEventListener('click', () => void this.check());
    this.installBtn.addEventListener('click', () => void this.install());
    this.root.append(
      icon('refresh'),
      el('div', { class: 'lbl' }, el('span', {}, t('set.updates')), this.status, this.notes),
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
    this.startPolling();
    try {
      await this.host.updaterInstall();
    } catch (e) {
      this.failure = String(e).includes('export-running') ? 'export' : 'install';
    } finally {
      window.clearInterval(this.poll);
      this.installing = false;
      this.render();
    }
  }

  /** Rust downloads the installer; this side reads how far it got (no events are exposed). */
  private startPolling(): void {
    window.clearInterval(this.poll);
    this.poll = window.setInterval(() => {
      void this.host
        .updaterStatus()
        .then((info) => {
          if (!this.installing) return;
          this.info = info;
          this.render();
        })
        .catch(() => undefined);
    }, 400);
  }

  private render(): void {
    const view = updateView(this.info, {
      checking: this.checking,
      installing: this.installing,
      failure: this.failure,
    });
    setText(this.status, view.text);
    const notes = view.kind === 'offer' ? (this.info?.notes ?? '') : '';
    this.notes.hidden = notes === '';
    setText(this.notes, notes === '' ? '' : `${t('up.notes')}: ${notes}`);
    const busy = view.kind === 'busy';
    // Nothing to check while the release has no update source: the button would only repeat the line.
    this.checkBtn.hidden = this.info?.state === 'inert';
    this.checkBtn.disabled = busy;
    this.installBtn.hidden = view.kind !== 'offer' && !(busy && this.installing);
    this.installBtn.disabled = busy;
    setAttr(this.root, 'aria-busy', busy);
  }
}

/**
 * "Copy state report": the text the shell builds about displays and wallpaper windows goes to the
 * clipboard when the button is pressed. Nothing is stored or sent from here.
 */
export class ReportRow {
  readonly root = el('div', { class: 'row' });
  private readonly button = el('button', { type: 'button', class: 'btn small' });
  private readonly status = el('small', { role: 'status' });
  private timer: number | undefined;
  private busy = false;

  constructor(private readonly host: Pick<AboutHost, 'stateReport'>) {
    this.button.textContent = t('about.report.copy');
    this.button.addEventListener('click', () => void this.copy());
    this.root.append(
      icon('file'),
      el(
        'div',
        { class: 'lbl' },
        el('span', {}, t('about.report')),
        el('small', {}, t('about.report.note')),
        this.status,
      ),
      this.button,
    );
  }

  private async copy(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.button.disabled = true;
    let key: 'about.report.copied' | 'about.report.failed' = 'about.report.copied';
    try {
      await writeClipboard(await this.host.stateReport());
    } catch {
      key = 'about.report.failed';
    }
    setText(this.status, t(key));
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => setText(this.status, ''), 2400);
    this.busy = false;
    this.button.disabled = false;
  }
}

/** Puts text on the clipboard; falls back to a selected hidden field where the API is refused. */
export async function writeClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    /* refused: try the old way below */
  }
  const field = el('textarea', { class: 'clip-field', 'aria-hidden': 'true', tabindex: -1 });
  field.value = text;
  document.body.append(field);
  field.select();
  const ok = document.execCommand('copy');
  field.remove();
  if (!ok) throw new Error('clipboard unavailable');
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
      new ReportRow(host).root,
      el(
        'div',
        { class: 'row' },
        icon('download'),
        el(
          'div',
          { class: 'lbl' },
          el('span', {}, t('about.ffmpeg')),
          el('small', {}, t('about.ffmpegValue')),
        ),
      ),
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
