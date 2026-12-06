/**
 * The converter's "ffmpeg is missing" state. The main action downloads one pinned build after the
 * person has read, right above the button, where it comes from, how big it is, where it is kept and
 * that nothing else is sent. "Choose path…" and "Check again" stay as the quieter ways. Shown only
 * while ffmpeg cannot be used; photos still open in the preview, only video and export need it.
 */
import type { FfmpegDownloadInfo, FfmpegDownloadStatus } from '../../convert/backend';
import { t } from '../../copy';
import { el, setAttr, setText } from '../dom';
import { icon } from '../icons';
import { formatBytes } from './format';

export interface FfmpegCardModel {
  /** ffmpeg cannot be used right now. */
  missing: boolean;
  /** A check or the file dialog is running. */
  busy: boolean;
  /** Why the last attempt did not help; empty when there is nothing to say. */
  problem: string;
  /** What the build to download is; null when this app cannot download it. */
  offer: FfmpegDownloadInfo | null;
  /** The running download, or null when none runs. */
  download: FfmpegDownloadStatus | null;
}

export interface FfmpegCardActions {
  recheck(): void;
  pick(): void;
  download(): void;
  cancelDownload(): void;
}

/** What the progress area shows for a download status. Pure. */
export interface DownloadView {
  text: string;
  /** 0..1, or null when the size is unknown or the step has no measure. */
  fraction: number | null;
  /** The file is still coming in: "Cancel" is offered (it cannot stop the last check). */
  cancellable: boolean;
}

export function downloadView(s: FfmpegDownloadStatus): DownloadView {
  switch (s.phase) {
    case 'downloading': {
      const known = s.total > 0;
      return {
        text: known
          ? t('ff.dl.progress', { done: formatBytes(s.downloaded), total: formatBytes(s.total) })
          : t('ff.dl.progressUnknown', { done: formatBytes(s.downloaded) }),
        fraction: known ? Math.min(1, s.downloaded / s.total) : null,
        cancellable: true,
      };
    }
    case 'verifying':
      return { text: t('ff.dl.verifying'), fraction: 1, cancellable: true };
    case 'unpacking':
      return { text: t('ff.dl.unpacking'), fraction: 1, cancellable: true };
    case 'checking':
      return { text: t('ff.dl.checking'), fraction: 1, cancellable: false };
    default:
      return { text: '', fraction: null, cancellable: false };
  }
}

/** The text for a failed download; a cancel is not a failure and says only that nothing was kept. */
export function downloadProblem(code: string | null): string {
  switch (code) {
    case 'cancelled':
      return t('ff.dl.err.cancelled');
    case 'network':
      return t('ff.dl.err.network');
    case 'too-big':
      return t('ff.dl.err.tooBig');
    case 'hash':
      return t('ff.dl.err.hash');
    case 'archive':
      return t('ff.dl.err.archive');
    case 'disk':
      return t('ff.dl.err.disk');
    case 'not-ffmpeg':
      return t('ff.dl.err.notFfmpeg');
    case 'busy':
      return '';
    default:
      return t('ff.dl.err.other');
  }
}

/** The line read before the click. Every claim in it is true of the pinned build. Pure. */
export function consentLine(info: FfmpegDownloadInfo): string {
  return t('ff.dl.consent', {
    host: info.host,
    version: info.version,
    size: formatBytes(info.bytes),
    disk: formatBytes(info.unpackedBytes),
  });
}

export class FfmpegCard {
  readonly root = el('div', { class: 'alert in-panel ffcard', role: 'group', hidden: true });
  private readonly title = el('b', { id: 'ffcard-title' }, t('ff.title'));
  private readonly how = el('span', {}, t('ff.how'));
  private readonly consent = el('span', { class: 'ffcard-consent' });
  private readonly problem = el('span', { class: 'ffcard-problem', role: 'status' });
  private readonly barFill = el('i');
  private readonly bar = el('div', {
    class: 'bar ffcard-bar',
    role: 'progressbar',
    'aria-valuemin': '0',
    'aria-valuemax': '100',
    'aria-label': t('ff.dl.label'),
    hidden: true,
  });
  private readonly progressText = el('span', { class: 'ffcard-progress num' });
  private readonly downloadBtn = el('button', { type: 'button', class: 'btn small primary' });
  private readonly cancelBtn = el('button', { type: 'button', class: 'btn small' });
  private readonly pickBtn = el('button', { type: 'button', class: 'btn small' });
  private readonly recheckBtn = el('button', { type: 'button', class: 'btn small' });

  constructor(actions: FfmpegCardActions) {
    setAttr(this.root, 'aria-labelledby', 'ffcard-title');
    const warn = icon('alert');
    warn.classList.add('ic');
    this.bar.append(this.barFill);
    this.downloadBtn.append(icon('download'), t('ff.dl.start'));
    this.downloadBtn.addEventListener('click', () => actions.download());
    this.cancelBtn.textContent = t('ff.dl.cancel');
    this.cancelBtn.addEventListener('click', () => actions.cancelDownload());
    this.pickBtn.append(icon('folder'), t('ff.pick'));
    this.pickBtn.addEventListener('click', () => actions.pick());
    this.recheckBtn.append(icon('refresh'), t('ff.recheck'));
    this.recheckBtn.addEventListener('click', () => actions.recheck());
    this.root.append(
      warn,
      el(
        'div',
        { class: 'msg' },
        this.title,
        el('span', {}, t('ff.body')),
        this.consent,
        this.how,
        this.bar,
        this.progressText,
        this.problem,
      ),
      el('div', { class: 'btns' }, this.downloadBtn, this.cancelBtn, this.pickBtn, this.recheckBtn),
    );
  }

  render(m: FfmpegCardModel): void {
    this.root.hidden = !m.missing;
    const view = m.download ? downloadView(m.download) : null;
    const running = view !== null;
    const offered = m.offer !== null;
    setAttr(this.root, 'aria-busy', m.busy || running);

    // Before the click: the consent line replaces the manual "how to get it" text.
    this.consent.hidden = !offered || running;
    if (m.offer) setText(this.consent, consentLine(m.offer));
    this.how.hidden = offered || running;

    this.downloadBtn.hidden = !offered || running;
    this.downloadBtn.disabled = m.busy;
    this.cancelBtn.hidden = !running;
    this.cancelBtn.disabled = !view?.cancellable;
    this.pickBtn.disabled = m.busy || running;
    this.recheckBtn.disabled = m.busy || running;
    // Without a download the file dialog is the main action, as before.
    this.pickBtn.classList.toggle('primary', !offered);

    this.bar.hidden = !running;
    this.progressText.hidden = !running;
    if (view) {
      const pct = view.fraction === null ? 0 : Math.round(view.fraction * 100);
      this.barFill.style.setProperty('--p', String(pct / 100));
      setAttr(this.bar, 'aria-valuenow', String(pct));
      setText(this.progressText, view.text);
    }
    setText(this.problem, m.busy && !running ? t('ff.checking') : m.problem);
    this.problem.hidden = this.problem.textContent === '';
  }
}
