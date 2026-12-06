/**
 * The converter screen: the file bar, the live ASCII preview, the transport, the style panel and the
 * export box. This class owns the state (`Phase`, the opened source, the style, the export choice)
 * and pushes it to the parts; the parts hold no state of their own beyond what the DOM needs.
 */
import { t, type CopyKey } from '../../copy';
import { DEFAULT_OWN_VOLUME, clampVolume } from '../../model/own';
import type {
  ConverterBackend,
  ExportErrorCode,
  ExportFormat,
  ExportProgress,
  ExportOutcome,
  FfmpegDownloadInfo,
  FfmpegDownloadStatus,
  SourceInfo,
} from '../../convert/backend';
import {
  formatHasAlpha,
  isStillFormat,
  normalizeSize,
  parseBackendError,
} from '../../convert/spec';
import { el, setAttr, setText } from '../dom';
import { icon } from '../icons';
import { fadeIn, flipFrom } from '../motion';
import { createExportRenderer } from './frame-renderer';
import {
  formatBytes,
  formatBytesRange,
  formatDecimal,
  formatDims,
  formatDuration,
  formatEta,
  formatFps,
  formatFrames,
  percentOf,
  splitName,
  stemOf,
  withApprox,
} from './format';
import { openPlayer, PreviewUnavailable, type Player } from './media';
import { Preview } from './preview';
import {
  INITIAL_PHASE,
  canOpen,
  canStart,
  hasFile,
  isLocked,
  progressPercent,
  reducePhase,
  type Phase,
  type PhaseEvent,
} from './phase';
import { ExportPanel, type ChoiceItem, type IdleModel, type WarnModel } from './export-panel';
import { FfmpegCard, downloadProblem } from './ffmpeg-card';
import {
  DEFAULT_STYLE_SETTINGS,
  renderConfig,
  resetGroup,
  type ResetGroup,
  type StyleSettings,
} from './style-model';
import { StylePanel } from './style-panel';
import {
  audioReason,
  buildSpec,
  clampTrim,
  findSize,
  fpsChoices,
  initialChoice,
  isTrimmed,
  moveTrimEdge,
  outputAspect,
  sizeChoices,
  suggestedFileName,
  targetById,
  targetsFor,
  withTarget,
  type ExportChoice,
  type SizeChoice,
  type SourceFacts,
  type TargetId,
} from './targets';
import { Transport, type TransportModel } from './transport';

export interface ConverterHost {
  /** The user dropped a file or asked for one while another tab is shown: bring the converter up. */
  showConverter(): void;
}

const SLOW_LOAD_MS = 300;
/** Progress is announced to screen readers every this many percent. */
const ANNOUNCE_STEP = 10;
const EXPORT_KIND = {
  mp4: 'MP4',
  prores4444: 'MOV',
  'png-sequence': 'PNG',
  gif: 'GIF',
  png: 'PNG',
  jpg: 'JPG',
} as const;

/** From this size on the screen warns before the export (ProRes 4444 at 1080p is ~1.6 GB per 10 s). */
export const BIG_BYTES = 1_000_000_000;
/** Below this high estimate the free space of the drive is not worth a question. */
const CHECK_FREE_BYTES = 100_000_000;
/** The free space of a drive is asked again after this long (and when the window gets focus). */
const FREE_TTL_MS = 10_000;

const copyKey = (key: string): CopyKey => key as CopyKey;

/** Open errors that have a sentence of their own (`conv.bad.<code>`); the rest get the general one. */
const BAD_REASONS: ReadonlySet<string> = new Set([
  'unreadable',
  'not-a-file',
  'unsupported',
  'too-large',
  'source-gone',
  'no-ffmpeg',
]);

function facts(src: SourceInfo): SourceFacts {
  return {
    token: src.token,
    kind: src.kind,
    width: src.width,
    height: src.height,
    fps: src.fps,
    durationSec: src.durationSec,
    hasAudio: src.hasAudio,
  };
}

/** The user-facing text of a failed export: our words for the code, the backend's detail behind them. */
export function failureText(code: ExportErrorCode | null, message: string): string {
  if (code) {
    const key = copyKey(`ex.err.${code}`);
    return `${t(key)} ${t('ex.fail.nothing')}`;
  }
  return `${message} ${t('ex.fail.nothing')}`.trim();
}

export class ConverterView {
  readonly root = el('div', { class: 'c-split' });
  /** The status bar chip ("Экспорт 37 % · Esc"); the app puts it into the footer. */
  readonly chip = el('button', { type: 'button', class: 'chip export-chip', hidden: true });
  private readonly live = el('p', { class: 'sr', role: 'status', 'aria-live': 'polite' });

  // file bar
  private readonly fileGroup = el('div', { class: 'file-group' });
  private readonly nameHead = el('span');
  private readonly nameTail = el('span');
  private readonly name = el('span', { class: 'name mid-trunc' }, this.nameHead, this.nameTail);
  private readonly meta = el('span', { class: 'meta num' });
  private readonly other = el('button', {
    type: 'button',
    class: 'btn small',
    title: t('conv.otherTitle'),
  });
  private readonly noFile = el('span', { class: 'dim' }, t('conv.noFile'));

  // stage
  private readonly stage = el('section', { class: 'stage', 'aria-label': t('conv.stage') });
  private readonly box = el('div', { class: 'canvas out layer', 'data-fit': 'fill' });
  private readonly tag = el('span', { class: 'tag' }, t('conv.preview'));
  private readonly gridMeta = el('span', { class: 'meta num' });
  private readonly veil = el('div', { class: 'veil layer' });
  private readonly veilText = el('p', {});
  private readonly dropEmpty = el('div', { class: 'drop layer' });
  private readonly dropBad = el('div', { class: 'drop bad layer', role: 'alert' });
  private readonly badTitle = el('h2', {}, t('conv.bad.title'));
  private readonly badBody = el('p', {}, t('conv.bad.body'));
  private readonly badDetails = el('pre', { class: 'bad-details' });
  private readonly detailsBtn = el('button', {
    type: 'button',
    class: 'btn lg quiet',
    'aria-expanded': 'false',
  });
  private readonly failBox = el('div', { class: 'alert float layer', role: 'alert' });
  private readonly failTitle = el('b');
  private readonly failBody = el('span');
  private readonly failRetry = el('button', { type: 'button', class: 'btn small warn' });
  private readonly failCopy = el('button', { type: 'button', class: 'btn small' });
  private readonly failClose = el('button', {
    type: 'button',
    class: 'btn small quiet',
    'aria-label': t('ex.fail.dismiss'),
    title: t('ex.fail.dismiss'),
  });

  private readonly transport: Transport;
  private readonly style: StylePanel;
  private readonly exportPanel: ExportPanel;
  private readonly ffmpegCard: FfmpegCard;
  private readonly note = el('p', { class: 'style-note' });
  private readonly preview: Preview;

  // state
  private phase: Phase = INITIAL_PHASE;
  private source: SourceInfo | null = null;
  private facts: SourceFacts | null = null;
  private noPreview = false;
  private settings: StyleSettings = DEFAULT_STYLE_SETTINGS;
  private choice: ExportChoice | null = null;
  private loop = true;
  private sound = false;
  /** Preview volume in percent; kept for the session, never part of an export. */
  private volume = DEFAULT_OWN_VOLUME;
  private clock = 0;
  private output: { token: string; name: string; folder: string } | null = null;
  private slowTimer = 0;
  private slowLoad = false;
  private pendingProgress: ExportProgress | null = null;
  private progressRaf = 0;
  private announced = -1;
  private opening = false;
  private lastAspect = 0;
  private badReason = '';
  /** Free bytes of the drive a save would land on, per format family, and when it was asked. */
  private free: { still: boolean; bytes: number | null; at: number } | null = null;
  private freeAsking = false;
  /** Called when the running export has finished (the user chose to wait, then close). */
  private afterDone: (() => void) | null = null;
  /** Whether ffmpeg + ffprobe can be used; assumed yes until a check says otherwise. */
  private ffmpegOk = true;
  private ffmpegBusy = false;
  private ffmpegProblem = '';
  /** The build the card offers to download (null: this app cannot download it). */
  private ffmpegOffer: FfmpegDownloadInfo | null = null;
  /** The running download, polled while it lasts. */
  private ffmpegDownload: FfmpegDownloadStatus | null = null;
  private ffmpegPoll: number | undefined;

  constructor(
    private readonly backend: ConverterBackend,
    private readonly host: ConverterHost,
  ) {
    this.preview = new Preview({
      host: this.box,
      onTime: (time) => {
        this.clock = time;
        this.transport.setTime(time);
      },
      onEnded: () => this.transport.setPlaying(false),
      onError: (err) => this.previewError(err),
      onGrid: (cols, rows) => {
        setText(this.gridMeta, t('st.grid', { cols, rows }));
        setAttr(this.gridMeta, 'title', t('conv.grid', { cols, rows }));
      },
    });
    this.transport = new Transport({
      toggle: () => void this.togglePlay(),
      seek: (time) => void this.preview.seek(time),
      setLoop: (on) => {
        this.loop = on;
        this.applyRange();
        this.renderTransport();
      },
      setSound: (on) => {
        this.sound = on;
        this.preview.setVolume(this.volume); // the level first, then the sound
        this.preview.setMuted(!on);
        this.renderTransport();
      },
      setVolume: (percent) => {
        this.volume = clampVolume(percent);
        this.preview.setVolume(this.volume);
      },
      trim: (edge, time) => this.moveTrim(edge, time),
      resetTrim: () => this.resetTrim(),
    });
    this.style = new StylePanel({
      change: (patch) => this.changeStyle(patch),
      reset: (group) => this.resetStyle(group),
    });
    this.exportPanel = new ExportPanel({
      target: (id) => this.setTarget(id as TargetId),
      size: (id) => this.patchChoice({ sizeId: id }),
      fit: (fit) => this.patchChoice({ fit }),
      fps: (id) => this.patchChoice({ fps: Number(id) }),
      audio: (on) => this.patchChoice({ keepAudio: on }),
      start: () => void this.startExport(),
      pickRange: () => this.transport.focusTrim(),
      cancel: () => this.askCancel(),
      keep: () => this.apply({ type: 'cancel-keep' }),
      confirmCancel: () => this.confirmCancel(),
      reveal: () => void this.revealResult(),
      again: () => this.apply({ type: 'again' }),
    });
    this.ffmpegCard = new FfmpegCard({
      recheck: () => void this.checkFfmpeg(true),
      pick: () => void this.pickFfmpeg(),
      download: () => void this.downloadFfmpeg(),
      cancelDownload: () => void this.cancelFfmpegDownload(),
    });
    this.build();
    this.backend.onDrop((info) => this.accept(info));
    this.render();
    void this.checkFfmpeg(false);
    void this.loadFfmpegOffer();
    // Coming back from installing ffmpeg: look again without being asked.
    window.addEventListener('focus', () => {
      if (!this.ffmpegOk && !this.ffmpegBusy) void this.checkFfmpeg(false);
    });
  }

  // ---- DOM ---------------------------------------------------------------------------------------

  private build(): void {
    this.other.append(icon('folder'), t('conv.other'), el('kbd', {}, 'Ctrl O'));
    this.other.addEventListener('click', () => void this.openFile());
    this.fileGroup.append(icon('file'), this.name, this.meta, this.other);
    const bar = el('div', { class: 'cv-top' }, this.fileGroup, this.noFile);

    this.box.append(this.tag, this.gridMeta, this.veil);
    this.veil.append(this.veilText);
    this.veil.setAttribute('role', 'status');

    const pick = el('button', { type: 'button', class: 'btn lg' });
    pick.append(icon('folder'), t('conv.drop.pick'), el('kbd', {}, 'Ctrl O'));
    pick.addEventListener('click', (e) => {
      e.stopPropagation();
      void this.openFile();
    });
    this.dropEmpty.append(
      el('pre', { 'aria-hidden': 'true' }, '. : * + * : .\n: + # % # + :\n. : * + * : .'),
      el('h2', {}, t('conv.drop.title')),
      el('p', {}, t('conv.drop.body')),
      pick,
    );
    this.dropEmpty.addEventListener('click', () => void this.openFile());

    const badPick = el('button', { type: 'button', class: 'btn lg' });
    badPick.append(icon('folder'), t('conv.bad.pick'));
    badPick.addEventListener('click', () => void this.openFile());
    this.detailsBtn.textContent = t('conv.bad.details');
    this.detailsBtn.addEventListener('click', () => {
      const open = this.badDetails.hidden;
      this.badDetails.hidden = !open;
      setAttr(this.detailsBtn, 'aria-expanded', open);
      this.detailsBtn.textContent = open ? t('conv.bad.detailsHide') : t('conv.bad.details');
    });
    this.badDetails.hidden = true;
    const warnIcon = icon('alert');
    warnIcon.classList.add('big');
    this.dropBad.append(
      warnIcon,
      this.badTitle,
      this.badBody,
      el('div', { class: 'row-btns' }, badPick, this.detailsBtn),
      this.badDetails,
    );

    this.failRetry.append(icon('refresh'), t('ex.fail.retry'));
    this.failRetry.addEventListener('click', () => void this.startExport());
    this.failCopy.textContent = t('ex.fail.copy');
    this.failCopy.addEventListener('click', () => void this.copyFailure());
    this.failClose.append(icon('close'));
    this.failClose.addEventListener('click', () => this.apply({ type: 'dismiss-failure' }));
    const warn = icon('alert');
    warn.classList.add('ic');
    this.failBox.append(
      warn,
      el('div', { class: 'msg' }, this.failTitle, this.failBody),
      el('div', { class: 'btns' }, this.failRetry, this.failCopy, this.failClose),
    );

    this.stage.append(this.box, this.dropEmpty, this.dropBad, this.failBox);

    const left = el('div', { class: 'd-left' }, bar, this.stage, this.transport.root);
    // The ffmpeg card scrolls with the style: as a fixed block it left the style almost no room.
    const scroll = el('div', { class: 'scroll' }, this.ffmpegCard.root, this.note, this.style.root);
    const side = el(
      'aside',
      { class: 'c-side', 'aria-label': t('st.title') },
      scroll,
      this.exportPanel.root,
    );
    this.root.append(left, side, this.live);

    this.chip.addEventListener('click', () => this.host.showConverter());
    setAttr(this.chip, 'title', t('ex.chip.title'));

    // A drop with the pointer over the page: the zone lights up (the file itself arrives through
    // the backend's drop hook, which knows the path).
    let depth = 0;
    const over = (on: boolean): void => {
      this.dropEmpty.classList.toggle('over', on && canOpen(this.phase));
      this.box.classList.toggle('over', on && canOpen(this.phase));
    };
    window.addEventListener('dragenter', () => over(++depth > 0));
    window.addEventListener('dragleave', () => over((depth = Math.max(0, depth - 1)) > 0));
    window.addEventListener('drop', () => over((depth = 0) > 0));
  }

  // ---- events from outside ----------------------------------------------------------------------

  /** True while a long job (an export) is in progress. */
  get busy(): boolean {
    return this.phase.kind === 'exporting';
  }

  get exportPercent(): number {
    return progressPercent(this.phase);
  }

  setActive(active: boolean): void {
    this.preview.setActive(active);
  }

  /** Native open dialog, then the file. */
  async openFile(): Promise<void> {
    if (!canOpen(this.phase) || this.opening) return;
    this.opening = true;
    this.render();
    try {
      const info = await this.backend.pickSource();
      if (info) await this.load(info);
    } catch (err) {
      const e = parseBackendError(err);
      this.fileFailed(e.message, e.code);
    } finally {
      this.opening = false;
      this.render();
    }
  }

  /** A file arrived from a drop. */
  accept(info: SourceInfo | { error: string }): void {
    if (!canOpen(this.phase)) return;
    this.host.showConverter();
    if ('error' in info) {
      const e = parseBackendError(info.error);
      this.fileFailed(e.message, e.code);
    } else void this.load(info);
  }

  // ---- ffmpeg -----------------------------------------------------------------------------------

  /** Looks for ffmpeg. `asked`: the user pressed the button, so a negative answer is said aloud. */
  private async checkFfmpeg(asked: boolean): Promise<void> {
    if (!this.backend.ffmpegStatus || this.ffmpegBusy) return;
    this.ffmpegBusy = true;
    this.render();
    try {
      const status = await this.backend.ffmpegStatus();
      this.setFfmpeg(status.available, asked && !status.available ? t('ff.stillMissing') : '');
    } catch (err) {
      console.warn('ffmpeg check failed', err);
    } finally {
      this.ffmpegBusy = false;
      this.render();
    }
  }

  /** The file dialog for ffmpeg.exe; a file that does not work says why in the card. */
  private async pickFfmpeg(): Promise<void> {
    if (!this.backend.ffmpegPick || this.ffmpegBusy) return;
    this.ffmpegBusy = true;
    this.render();
    try {
      const status = await this.backend.ffmpegPick();
      if (status) this.setFfmpeg(status.available, status.available ? '' : t('ff.stillMissing'));
    } catch (err) {
      const code = parseBackendError(err).code;
      this.ffmpegProblem = ['not-ffmpeg', 'no-ffprobe', 'unreadable'].includes(code)
        ? t(copyKey(`ff.err.${code}`))
        : t('ff.err.other');
    } finally {
      this.ffmpegBusy = false;
      this.render();
    }
  }

  /** What the card may offer to download; without an answer the card shows only the manual way. */
  private async loadFfmpegOffer(): Promise<void> {
    try {
      this.ffmpegOffer = (await this.backend.ffmpegDownloadInfo?.()) ?? null;
    } catch {
      this.ffmpegOffer = null;
    }
    this.render();
    // A download that survived a page reload (it runs in Rust) is picked up again.
    void this.pollFfmpegDownload(true);
  }

  /** The person clicked "Download ffmpeg": Rust fetches the pinned build; this side only polls. */
  private async downloadFfmpeg(): Promise<void> {
    if (!this.backend.ffmpegDownloadStart || this.ffmpegDownload || this.ffmpegBusy) return;
    this.ffmpegProblem = '';
    this.ffmpegDownload = { phase: 'downloading', downloaded: 0, total: 0, error: null };
    this.render();
    try {
      await this.backend.ffmpegDownloadStart();
    } catch (err) {
      if (parseBackendError(err).code !== 'busy') {
        this.ffmpegDownload = null;
        this.ffmpegProblem = downloadProblem(null);
        this.render();
        return;
      }
    }
    void this.pollFfmpegDownload(false);
  }

  private async cancelFfmpegDownload(): Promise<void> {
    try {
      await this.backend.ffmpegDownloadCancel?.();
    } catch (err) {
      console.warn('ffmpeg download cancel failed', err);
    }
  }

  /** Reads the progress every 300 ms until the download is done or has failed. */
  private async pollFfmpegDownload(onlyIfRunning: boolean): Promise<void> {
    window.clearTimeout(this.ffmpegPoll);
    let status: FfmpegDownloadStatus;
    try {
      status = (await this.backend.ffmpegDownloadStatus?.()) ?? {
        phase: 'idle',
        downloaded: 0,
        total: 0,
        error: null,
      };
    } catch {
      this.ffmpegDownload = null;
      this.ffmpegProblem = downloadProblem(null);
      this.render();
      return;
    }
    const running = ['downloading', 'verifying', 'unpacking', 'checking'].includes(status.phase);
    if (running) {
      this.ffmpegDownload = status;
      this.render();
      this.ffmpegPoll = window.setTimeout(() => void this.pollFfmpegDownload(false), 300);
      return;
    }
    if (onlyIfRunning) return;
    this.ffmpegDownload = null;
    if (status.phase === 'done') {
      await this.checkFfmpeg(false);
    } else {
      this.ffmpegProblem = downloadProblem(status.error);
      this.render();
    }
  }

  private setFfmpeg(available: boolean, problem: string): void {
    const was = this.ffmpegOk;
    this.ffmpegOk = available;
    this.ffmpegProblem = available ? '' : problem;
    if (available && !was) this.say(t('ff.ready'));
  }

  private fileFailed(message: string, code = ''): void {
    if (code === 'no-ffmpeg') this.setFfmpeg(false, '');
    this.badReason = BAD_REASONS.has(code) ? t(copyKey(`conv.bad.${code}`)) : '';
    this.apply({ type: 'open-begin' });
    this.releaseSource();
    this.apply({ type: 'open-failed', message });
    this.focusSoon(this.dropBad.querySelector('button'));
  }

  private releaseSource(): void {
    this.preview.setPlayer(null);
    const old = this.source;
    this.source = null;
    this.facts = null;
    this.choice = null;
    this.noPreview = false;
    this.output = null;
    if (old) void this.backend.release(old.token).catch(() => undefined);
  }

  private async load(info: SourceInfo): Promise<void> {
    this.releaseSource();
    this.apply({ type: 'open-begin' });
    this.slowLoad = false;
    window.clearTimeout(this.slowTimer);
    this.slowTimer = window.setTimeout(() => {
      this.slowLoad = true;
      this.render();
    }, SLOW_LOAD_MS);
    let player: Player | null = null;
    let unavailable = false;
    try {
      player = await openPlayer(info);
    } catch (err) {
      unavailable = true;
      if (!(err instanceof PreviewUnavailable)) console.warn('preview unavailable', err);
    }
    window.clearTimeout(this.slowTimer);
    this.slowLoad = false;
    this.source = info;
    this.facts = facts(info);
    this.choice = initialChoice(this.facts);
    this.noPreview = unavailable;
    this.clock = 0;
    this.preview.setPlayer(player);
    this.preview.setVolume(this.volume);
    this.preview.setMuted(!this.sound);
    this.apply({ type: 'open-ok' });
    this.syncPreview();
    this.applyRange();
    this.focusSoon(this.exportPanel.root.querySelector('.preset[tabindex="0"]'));
  }

  // ---- state -------------------------------------------------------------------------------------

  private apply(e: PhaseEvent): void {
    const prev = this.phase;
    this.phase = reducePhase(prev, e);
    if (this.phase !== prev) {
      this.render();
      if (prev.kind !== this.phase.kind) this.onPhaseChange(prev);
    }
  }

  private onPhaseChange(prev: Phase): void {
    const now = this.phase.kind;
    if (now === 'exporting') this.say(t('ex.live.start'));
    if (now === 'done')
      this.say(t('ex.live.done', { name: this.phase.kind === 'done' ? this.phase.name : '' }));
    if (now === 'failed') this.say(t('ex.live.failed'));
    if (now === 'ready' && prev.kind === 'exporting') this.say(t('ex.live.cancelled'));
    fadeIn(this.root.querySelector<HTMLElement>('.c-side') ?? this.root);
  }

  private say(text: string): void {
    setText(this.live, text);
  }

  private focusSoon(target: Element | null): void {
    if (!(target instanceof HTMLElement)) return;
    requestAnimationFrame(() => {
      if (document.activeElement === document.body || this.root.contains(document.activeElement)) {
        target.focus({ preventScroll: true });
      }
    });
  }

  // ---- style / choice ---------------------------------------------------------------------------

  private frame(): { width: number; height: number } {
    const f = this.facts;
    const c = this.choice;
    if (!f || !c) return { width: 1920, height: 1080 };
    const target = targetById(f.kind, c.targetId);
    return findSize(sizeChoices(target, f), c.sizeId);
  }

  private changeStyle(patch: Partial<StyleSettings>): void {
    if (isLocked(this.phase)) return;
    this.settings = { ...this.settings, ...patch };
    this.syncPreview();
    this.render();
  }

  private resetStyle(group: ResetGroup): void {
    if (isLocked(this.phase)) return;
    this.settings = resetGroup(this.settings, group);
    this.syncPreview();
    this.render();
  }

  private patchChoice(patch: Partial<ExportChoice>): void {
    if (!this.choice || isLocked(this.phase)) return;
    this.choice = { ...this.choice, ...patch };
    this.syncPreview();
    this.render();
  }

  private setTarget(id: TargetId): void {
    if (!this.facts || !this.choice || isLocked(this.phase)) return;
    this.choice = withTarget(this.facts, this.choice, id);
    this.syncPreview();
    this.render();
  }

  /** The preview follows the look and the output frame; the box takes the frame's shape (FLIP). */
  private syncPreview(): void {
    const f = this.facts;
    const c = this.choice;
    if (!f || !c) return;
    const target = targetById(f.kind, c.targetId);
    const frame = this.frame();
    const aspect = outputAspect(frame);
    if (Math.abs(aspect - this.lastAspect) > 0.0005) {
      const before = this.box.getBoundingClientRect();
      this.box.style.setProperty('--ar', String(aspect));
      if (this.lastAspect > 0 && this.phase.kind !== 'empty') flipFrom(this.box, before);
      this.lastAspect = aspect;
    }
    setAttr(this.box, 'data-fit', c.fit === 'cover' ? 'fill' : 'fit');
    setAttr(this.box, 'data-alpha', target.alpha ? '1' : '');
    setText(this.tag, target.alpha ? t('conv.previewAlpha') : t('conv.preview'));
    void this.preview.configure({
      config: renderConfig(this.settings, frame, c.fit),
      alpha: target.alpha,
    });
  }

  private applyRange(): void {
    const c = this.choice;
    const f = this.facts;
    if (!c || !f || f.kind === 'image') {
      this.preview.setRange(null, this.loop);
      return;
    }
    this.preview.setRange({ start: c.startSec, end: c.endSec }, this.loop);
  }

  // ---- transport --------------------------------------------------------------------------------

  private async togglePlay(): Promise<void> {
    if (!hasFile(this.phase) || this.facts?.kind !== 'video' || this.noPreview) return;
    if (this.preview.playing) this.preview.pause();
    else await this.preview.play();
    this.transport.setPlaying(this.preview.playing);
  }

  private minLen(): number {
    const fps = this.facts?.fps ?? 0;
    return fps > 0 ? 1 / fps : 0.04;
  }

  private moveTrim(edge: 'start' | 'end', time: number): void {
    const f = this.facts;
    const c = this.choice;
    if (!f || !c || isLocked(this.phase)) return;
    const next = moveTrimEdge(edge, time, c, f.durationSec, this.minLen());
    const clamped = clampTrim(next.startSec, next.endSec, f.durationSec, this.minLen());
    this.choice = { ...c, ...clamped };
    this.applyRange();
    void this.preview.seek(edge === 'start' ? clamped.startSec : clamped.endSec);
    this.render();
  }

  private resetTrim(): void {
    const f = this.facts;
    if (!f || !this.choice) return;
    this.choice = { ...this.choice, startSec: 0, endSec: f.durationSec };
    this.applyRange();
    this.render();
  }

  private setTrimAtPlayhead(edge: 'start' | 'end'): void {
    this.moveTrim(edge, this.clock);
  }

  // ---- export -----------------------------------------------------------------------------------

  /** Ctrl E and the main button. */
  async startExport(): Promise<void> {
    const src = this.source;
    const f = this.facts;
    const c = this.choice;
    if (!src || !f || !c || !canStart(this.phase) || !this.ffmpegOk) return;
    this.apply({ type: 'export-begin' });
    this.preview.pause();
    this.announced = -1;
    const target = targetById(f.kind, c.targetId);
    const spec = buildSpec(f, c);
    let saved: { token: string; name: string; folder: string } | null;
    try {
      saved = await this.backend.pickOutput(
        suggestedFileName(stemOf(src.name), target),
        target.format,
      );
    } catch (err) {
      this.apply({
        type: 'outcome',
        outcome: {
          kind: 'failed',
          message: err instanceof Error ? err.message : String(err),
          code: 'output-failed',
        },
      });
      return;
    }
    if (this.phase.kind !== 'exporting') return;
    if (!saved || this.phase.cancelling) {
      this.apply(
        saved
          ? { type: 'outcome', outcome: { kind: 'cancelled' } }
          : { type: 'export-saving-cancelled' },
      );
      this.focusSoon(this.exportPanel.root.querySelector('.btn.primary'));
      return;
    }
    this.output = saved;
    // The drive the user picked may be a different one from the one the warning talked about.
    const need = this.backend.estimate(spec);
    const room = await this.backend.freeSpace(spec.format, saved.token).catch(() => null);
    if (room !== null && room < (need.bytesLow ?? need.bytes)) {
      this.apply({
        type: 'outcome',
        outcome: {
          kind: 'failed',
          message: `free ${room} B, need ${need.bytes} B`,
          code: 'no-space',
        },
      });
      return;
    }
    this.apply({ type: 'export-running' });
    let outcome: ExportOutcome;
    let renderer: Awaited<ReturnType<typeof createExportRenderer>> | null = null;
    try {
      renderer = await createExportRenderer(renderConfig(this.settings, spec, c.fit), {
        format: spec.format,
        width: spec.width,
        height: spec.height,
        alpha: formatHasAlpha(spec.format, spec.alpha),
        still: f.kind === 'image',
      });
      outcome = await this.backend.start({ ...spec, output: saved.token }, renderer.renderer, (p) =>
        this.queueProgress(p),
      );
    } catch (err) {
      outcome = {
        kind: 'failed',
        message: err instanceof Error ? err.message : String(err),
        code: renderer ? 'internal' : 'renderer-failed',
      };
    } finally {
      renderer?.dispose();
    }
    if (this.progressRaf) {
      cancelAnimationFrame(this.progressRaf);
      this.progressRaf = 0;
    }
    if (this.pendingProgress) {
      this.apply({ type: 'progress', progress: this.pendingProgress });
      this.pendingProgress = null;
    }
    this.apply({ type: 'outcome', outcome });
    const closeNext = this.afterDone;
    this.afterDone = null;
    if (outcome.kind === 'done') closeNext?.();
    this.focusSoon(
      this.exportPanel.root.querySelector(
        outcome.kind === 'done' ? '.btn.primary.wide' : '.btn.primary',
      ),
    );
  }

  private queueProgress(p: ExportProgress): void {
    this.pendingProgress = p;
    if (this.progressRaf !== 0) return;
    this.progressRaf = requestAnimationFrame(() => {
      this.progressRaf = 0;
      const next = this.pendingProgress;
      this.pendingProgress = null;
      if (!next) return;
      this.apply({ type: 'progress', progress: next });
      const pct = this.exportPercent;
      const step = Math.floor(pct / ANNOUNCE_STEP) * ANNOUNCE_STEP;
      if (step > this.announced && step > 0) {
        this.announced = step;
        this.say(t('ex.live.progress', { pct: step }));
      }
    });
  }

  /**
   * Runs `then` once the export that is running has finished successfully (the window was asked to
   * close and the user chose to wait). A failure or a cancel drops it: the user stays and sees why.
   * `null` forgets a pending one.
   */
  closeAfterExport(then: (() => void) | null): void {
    this.afterDone = then;
    this.render();
  }

  /** Stops the running export without asking again (the window is closing); resolves when it ended. */
  async cancelExport(): Promise<void> {
    if (this.phase.kind !== 'exporting') return;
    this.afterDone = null;
    this.apply({ type: 'cancel-ask' });
    this.apply({ type: 'cancel-confirm' });
    await this.backend.cancel().catch(() => undefined);
    for (let i = 0; i < 200 && this.phase.kind === 'exporting'; i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  /** Esc and the "Отменить экспорт" button. */
  private askCancel(): void {
    this.apply({ type: 'cancel-ask' });
    if (this.phase.kind === 'exporting' && this.phase.cancelling && !this.phase.saving) {
      void this.backend.cancel().catch(() => undefined);
    }
  }

  private confirmCancel(): void {
    this.apply({ type: 'cancel-confirm' });
    if (this.phase.kind === 'exporting' && this.phase.cancelling) {
      void this.backend.cancel().catch(() => undefined);
    }
  }

  private async revealResult(): Promise<void> {
    if (!this.output) return;
    try {
      await this.backend.reveal(this.output.token);
    } catch (err) {
      console.warn('reveal failed', err);
    }
  }

  private async copyFailure(): Promise<void> {
    const p = this.phase;
    if (p.kind !== 'failed') return;
    try {
      await navigator.clipboard.writeText(`${p.code ?? 'error'}: ${p.message}`);
      this.failCopy.textContent = t('ex.fail.copied');
      window.setTimeout(() => {
        this.failCopy.textContent = t('ex.fail.copy');
      }, 1600);
    } catch {
      /* the clipboard is not available: nothing to report */
    }
  }

  private previewError(err: unknown): void {
    console.warn('preview error', err);
  }

  // ---- keyboard ---------------------------------------------------------------------------------

  /** Keys of the converter tab. Returns true when the key was used. */
  handleKey(e: KeyboardEvent): boolean {
    const plain = !e.ctrlKey && !e.altKey && !e.metaKey;
    if (e.code === 'Escape' && this.phase.kind === 'exporting') {
      if (this.phase.confirming) this.apply({ type: 'cancel-keep' });
      else this.askCancel();
      return true;
    }
    if (e.ctrlKey && !e.altKey && !e.shiftKey && e.code === 'KeyE') {
      void this.startExport();
      return true;
    }
    const target = e.target as HTMLElement | null;
    const free =
      target === document.body ||
      (target?.closest('.stage, .transport') !== null &&
        target?.tagName !== 'INPUT' &&
        target?.getAttribute('role') !== 'slider');
    if (plain && !e.shiftKey && free && hasFile(this.phase) && !isLocked(this.phase)) {
      if (e.code === 'Space' && target?.tagName !== 'BUTTON') {
        void this.togglePlay();
        return true;
      }
      if (e.code === 'KeyI' && this.facts?.kind === 'video') {
        this.setTrimAtPlayhead('start');
        return true;
      }
      if (e.code === 'KeyO' && this.facts?.kind === 'video') {
        this.setTrimAtPlayhead('end');
        return true;
      }
    }
    return false;
  }

  // ---- render -----------------------------------------------------------------------------------

  private layer(node: HTMLElement, on: boolean): void {
    if (node.dataset['on'] === String(on)) return;
    node.dataset['on'] = String(on);
    node.inert = !on;
    setAttr(node, 'aria-hidden', !on);
  }

  private renderTransport(): void {
    const f = this.facts;
    const c = this.choice;
    const p = this.phase;
    let m: TransportModel;
    if (!f || !c || !hasFile(p)) {
      m = this.textModel(
        p.kind === 'empty' ? t('conv.drop.hint') : '',
        p.kind === 'empty' ? 'text' : 'hidden',
      );
    } else if (f.kind === 'image') {
      m = this.textModel(t('tr.photo'), 'text');
    } else if (this.noPreview) {
      m = this.textModel('', 'hidden');
    } else {
      m = {
        mode: 'video',
        text: '',
        playing: this.preview.playing,
        time: this.clock,
        duration: f.durationSec,
        fps: f.fps,
        loop: this.loop,
        sound: this.sound,
        volume: this.volume,
        hasAudio: f.hasAudio,
        trimStart: c.startSec,
        trimEnd: c.endSec,
        trimmed: isTrimmed(c, f.durationSec),
        locked: isLocked(p),
      };
    }
    this.transport.render(m);
  }

  private textModel(text: string, mode: 'text' | 'hidden'): TransportModel {
    return {
      mode,
      text,
      playing: false,
      time: 0,
      duration: 0,
      fps: 1,
      loop: this.loop,
      sound: false,
      volume: this.volume,
      hasAudio: false,
      trimStart: 0,
      trimEnd: 0,
      trimmed: false,
      locked: false,
    };
  }

  /** Free bytes on the drive a save of `format` would land on (cached, asked again when stale). */
  private freeBytes(format: ExportFormat): number | null {
    const still = isStillFormat(format);
    const f = this.free;
    const stale = !f || f.still !== still || performance.now() - f.at > FREE_TTL_MS;
    if (stale && !this.freeAsking) {
      this.freeAsking = true;
      void this.backend
        .freeSpace(format)
        .catch(() => null)
        .then((bytes) => {
          this.freeAsking = false;
          this.free = { still, bytes, at: performance.now() };
          if (this.phase.kind !== 'exporting') this.render();
        });
    }
    return f && f.still === still ? f.bytes : null;
  }

  /** The note above the button: no room, a huge file, or a long one (in that order of weight). */
  private warning(
    format: ExportFormat,
    est: { bytes: number; bytesLow?: number; bytesHigh?: number },
    longText: string | null,
    canTrim: boolean,
  ): WarnModel | null {
    const low = est.bytesLow ?? est.bytes;
    const high = est.bytesHigh ?? est.bytes;
    const free = high >= CHECK_FREE_BYTES ? this.freeBytes(format) : null;
    const size = withApprox(formatBytesRange(est.bytes, low, high));
    const action = canTrim ? t('ex.sum.pick') : undefined;
    if (free !== null && free < low) {
      return {
        level: 'stop',
        text: t('ex.warn.noSpace', { size, free: formatBytes(free) }),
        action,
      };
    }
    if (high >= BIG_BYTES) {
      return {
        level: 'warn',
        text:
          free === null
            ? t('ex.warn.bigNoFree', { size })
            : t('ex.warn.big', { size, free: formatBytes(free) }),
        action,
      };
    }
    return longText ? { level: 'warn', text: longText, action } : null;
  }

  private idleModel(): IdleModel {
    const f = this.facts;
    const c = this.choice;
    const src = this.source;
    const has = f !== null && c !== null && src !== null;
    const kind = f?.kind ?? 'video';
    const labelOf = (id: string): string => t(copyKey(`ex.target.${id}`));
    const subOf = (id: string): string => t(copyKey(`ex.target.${id}.sub`));
    const targets: ChoiceItem[] = targetsFor(kind).map((x) => ({
      id: x.id,
      label: labelOf(x.id),
      sub: subOf(x.id),
      short: t(copyKey(`ex.target.${x.id}.short`)),
    }));
    if (!has) {
      return {
        hasFile: false,
        opening: this.opening,
        targets,
        targetId: targets[0]?.id ?? '',
        targetDesc: '',
        moreLabel: t('ex.more'),
        sizes: [{ id: 'none', label: '—' }],
        sizeId: 'none',
        fit: 'cover',
        still: false,
        fps: [{ id: '30', label: formatFps(30) }],
        fpsId: '30',
        audio: { on: false, disabled: true, label: t('ex.audio'), aria: t('ex.audio.switch') },
        summary: '',
        warn: null,
        button: {
          label: t('ex.go', { fmt: '' }).trim(),
          parts: [t('ex.go.empty')],
          enabled: false,
        },
      };
    }
    const target = targetById(f.kind, c.targetId);
    const sizes = sizeChoices(target, f);
    const size = findSize(sizes, c.sizeId);
    const still = f.kind === 'image';
    const spec = buildSpec(f, c);
    const est = this.backend.estimate(spec);
    const eta = formatEta(est.seconds);
    const sizeLabel = (s: SizeChoice): string => {
      const dims = formatDims(s.width, s.height);
      if (s.fromSource) return t(s.capped ? 'ex.size.sourceCapped' : 'ex.size.source');
      return dims;
    };
    const base = target.id === 'gif' ? [10, 15, 20] : [24, 30, 60];
    const fpsItems: ChoiceItem[] = fpsChoices(target, f.fps).map((v) => ({
      id: String(v),
      label: base.includes(v) ? formatFps(v) : `${formatFps(v)} · ${t('ex.fps.source')}`,
    }));
    const reason = audioReason(target, f.hasAudio);
    const fmt = EXPORT_KIND[target.format];
    const dims = formatDims(size.width, size.height);
    const bytes = withApprox(formatBytesRange(est.bytes, est.bytesLow ?? 0, est.bytesHigh ?? 0));
    const range = t('ex.sum.range', {
      from: formatDuration(c.startSec),
      to: formatDuration(c.endSec),
      eta,
    });
    const long = est.seconds >= 600 && !isTrimmed(c, f.durationSec) && !still;
    const parts = still
      ? [dims, bytes]
      : [dims, formatFps(spec.fps), formatDuration(spec.endSec - spec.startSec), bytes];
    const note =
      this.phase.kind === 'ready' && this.phase.note === 'cancelled' ? t('ex.sum.cancelled') : '';
    return {
      hasFile: true,
      opening: this.opening,
      targets,
      targetId: c.targetId,
      targetDesc: `${labelOf(target.id)} · ${subOf(target.id)}`,
      moreLabel: still ? t('ex.more.still') : t('ex.more'),
      sizes: sizes.map((s) => ({ id: s.id, label: sizeLabel(s) })),
      sizeId: size.id,
      fit: c.fit,
      still,
      fps: fpsItems,
      fpsId: String(c.fps),
      audio: {
        on: c.keepAudio && reason === null,
        disabled: reason !== null,
        label:
          reason === 'none'
            ? t('ex.audio.none')
            : reason === 'format'
              ? t('ex.audio.format')
              : t('ex.audio'),
        aria: t('ex.audio.switch'),
      },
      summary: note || (still ? t('ex.sum.still', { eta }) : range),
      warn: this.warning(
        target.format,
        est,
        long ? t('ex.sum.warn', { dur: formatDuration(f.durationSec), eta }) : null,
        !still,
      ),
      button: {
        label: t('ex.go', { fmt }),
        parts: parts.filter(Boolean),
        enabled: this.ffmpegOk,
      },
    };
  }

  private render(): void {
    const p = this.phase;
    const has = hasFile(p);
    document.body.dataset['cv'] = p.kind;
    // file bar
    const src = this.source;
    this.fileGroup.hidden = !(has && src);
    this.noFile.hidden = has && src !== null;
    if (src && has) {
      const { head, tail } = splitName(src.name);
      setText(this.nameHead, head);
      setText(this.nameTail, tail);
      setAttr(this.name, 'title', src.name);
      const meta =
        src.kind === 'video'
          ? [
              formatDims(src.width, src.height, true),
              formatFps(src.fps),
              formatDuration(src.durationSec),
            ]
          : [formatDims(src.width, src.height, true)];
      setText(this.meta, meta.join(' · '));
      setAttr(this.meta, 'title', meta.join(' · '));
    }
    const canPick = canOpen(p) && !this.opening;
    setAttr(this.other, 'aria-disabled', !canPick);
    // stage layers
    this.layer(this.box, has || p.kind === 'loading');
    this.layer(this.dropEmpty, p.kind === 'empty');
    this.layer(this.dropBad, p.kind === 'badfile');
    this.layer(this.failBox, p.kind === 'failed');
    const veil =
      p.kind === 'loading'
        ? this.slowLoad
          ? t('conv.loading')
          : ''
        : this.noPreview && has
          ? t('conv.noPreview')
          : '';
    this.veilText.textContent = veil;
    this.layer(this.veil, veil !== '');
    if (p.kind === 'badfile') {
      setText(this.badBody, this.badReason || t('conv.bad.body'));
      setText(this.badDetails, p.message);
      this.badDetails.hidden = this.detailsBtn.getAttribute('aria-expanded') !== 'true';
      this.detailsBtn.hidden = p.message === '';
    }
    if (p.kind === 'failed') {
      setText(
        this.failTitle,
        p.atPercent !== null ? t('ex.fail.title', { pct: p.atPercent }) : t('ex.fail.titleStart'),
      );
      setText(this.failBody, failureText(p.code, p.message));
      setAttr(this.failBody, 'title', p.message);
    }
    this.box.dataset['busy'] = p.kind === 'exporting' ? '1' : '';
    // transport
    this.renderTransport();
    // style
    const locked = !has || isLocked(p);
    this.style.render({ settings: this.settings, frame: this.frame(), locked });
    this.note.hidden = !(p.kind === 'empty' || p.kind === 'badfile' || p.kind === 'exporting');
    setText(this.note, p.kind === 'exporting' ? t('st.locked') : t('st.empty'));
    // export
    this.ffmpegCard.render({
      missing: !this.ffmpegOk,
      busy: this.ffmpegBusy,
      problem: this.ffmpegProblem,
      offer: this.ffmpegOffer,
      download: this.ffmpegDownload,
    });
    this.exportPanel.setMode(
      p.kind === 'exporting' ? 'exporting' : p.kind === 'done' ? 'done' : 'idle',
    );
    this.exportPanel.renderIdle(this.idleModel());
    if (p.kind === 'exporting') this.renderRun(p);
    if (p.kind === 'done') {
      const frames = formatFrames(p.frames);
      this.exportPanel.renderDone({
        title: t('ex.done.title', { name: p.name }),
        meta: [formatBytes(p.bytes), frames, formatEta(p.tookSec, false)]
          .filter(Boolean)
          .join(' · '),
      });
    }
    // chip
    this.chip.hidden = p.kind !== 'exporting';
    if (p.kind === 'exporting') {
      const key = this.afterDone ? 'ex.chip.closing' : 'ex.chip';
      setText(this.chip, t(key, { pct: this.exportPercent }));
    }
  }

  private renderRun(p: Extract<Phase, { kind: 'exporting' }>): void {
    const pr = p.progress;
    const pct = pr ? percentOf(pr.frame, pr.frames) : 0;
    const eta = pr && pr.etaSec > 0 ? formatEta(pr.etaSec) : '';
    const line = pr
      ? eta
        ? t('ex.progress.line', { pct, eta })
        : t('ex.progress.wait', { pct })
      : t('ex.saving');
    const out = this.output?.name ?? '';
    this.exportPanel.renderRun({
      percent: pct,
      line,
      frames: pr
        ? t('ex.progress.frames', {
            frame: pr.frame,
            frames: pr.frames,
            speed: pr.fps >= 10 ? Math.round(pr.fps) : formatDecimal(pr.fps, 1),
          })
        : '',
      path: out,
      saving: p.saving,
      cancelling: p.cancelling,
      confirming: p.confirming,
      cancelLabel: t('ex.cancel'),
    });
  }

  /**
   * End-to-end check only: the preview's pixels at the size and look of the current export choice
   * and at media time `time` (the playhead by default).
   */
  previewPixels(time = this.clock): { width: number; height: number; rgba: Uint8Array } | null {
    const f = this.facts;
    const c = this.choice;
    if (!f || !c) return null;
    const spec = buildSpec(f, c);
    const { width, height } = normalizeSize(spec.format, spec.width, spec.height);
    const rgba = this.preview.captureAt(
      width,
      height,
      formatHasAlpha(spec.format, spec.alpha),
      time,
    );
    return rgba ? { width, height, rgba } : null;
  }

  /** End-to-end check only: moves the preview's playhead (and waits for the frame). */
  seekPreview(time: number): Promise<void> {
    return this.preview.seek(time);
  }

  /** Development only: opens the file and starts the export, to look at a state without clicking. */
  async devRun(state: string): Promise<void> {
    await this.openFile();
    if (state === 'exporting' || state === 'done' || state === 'failed') await this.startExport();
  }

  dispose(): void {
    this.preview.dispose();
  }
}
