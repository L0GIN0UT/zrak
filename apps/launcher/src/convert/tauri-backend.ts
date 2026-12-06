/**
 * The real converter backend: talks to the Rust commands (`src-tauri/src/media.rs`, `export.rs`).
 * Paths never appear here: sources and outputs are tokens, frames move through shared memory.
 */
import { Channel } from '@tauri-apps/api/core';
import { t } from '../copy';
import { invokeApp, type FfmpegInfo } from '../ipc';
import type {
  ConverterBackend,
  ExportOutcome,
  ExportProgress,
  ExportSpec,
  FfmpegDownloadInfo,
  FfmpegDownloadStatus,
  FfmpegStatus,
  FrameRenderer,
  SourceInfo,
} from './backend';
import { estimateExport } from './estimate';
import { runExportLoop, type LoopIo } from './export-loop';
import { ProgressMeter } from './progress';
import { chromeWebview, SharedRing } from './shm-ring';
import {
  exportErrorCode,
  formatHasAlpha,
  isStillFormat,
  normalizeSize,
  parseBackendError,
} from './spec';

/** Texts of the native dialogs; the screen passes its own words, the defaults are English. */
export interface DialogLabels {
  media?: string;
  allFiles?: string;
  output?: string;
}

interface StartInfo {
  session: number;
  frames: number;
  fpsNum: number;
  fpsDen: number;
  decWidth: number;
  decHeight: number;
  srcSlots: number;
  sinkSlots: number;
  srcBytes: number;
  outBytes: number;
  audio: boolean;
  name: string;
}

type DropMsg =
  | { type: 'hover'; over: boolean }
  | ({ type: 'source' } & SourceInfo)
  | { type: 'error'; message: string };

type DropHandler = (info: SourceInfo | { error: string }) => void;

function statusOf(info: FfmpegInfo): FfmpegStatus {
  return { available: info.available === true, version: info.version ?? null };
}

export function createTauriBackend(options: { labels?: DialogLabels } = {}): TauriBackend {
  return new TauriBackend(options.labels);
}

export class TauriBackend implements ConverterBackend {
  private ring: SharedRing | null = null;
  private running = false;
  private cancelRequested = false;
  private readonly dropHandlers = new Set<DropHandler>();
  private readonly hoverHandlers = new Set<(over: boolean) => void>();
  private subscribed = false;

  constructor(private readonly labels?: DialogLabels) {}

  async ffmpegStatus(): Promise<FfmpegStatus> {
    return statusOf(await invokeApp<FfmpegInfo>('ffmpeg_detect'));
  }

  async ffmpegPick(): Promise<FfmpegStatus | null> {
    try {
      const info = await invokeApp<FfmpegInfo | null>('ffmpeg_pick_path', {
        labels: { title: t('ff.pickTitle'), programs: t('ff.pickFilter') },
      });
      return info ? statusOf(info) : null;
    } catch (e) {
      throw parseBackendError(e);
    }
  }

  ffmpegDownloadInfo(): Promise<FfmpegDownloadInfo> {
    return invokeApp<FfmpegDownloadInfo>('ffmpeg_download_info');
  }

  async ffmpegDownloadStart(): Promise<void> {
    try {
      await invokeApp<void>('ffmpeg_download_start');
    } catch (e) {
      throw parseBackendError(e);
    }
  }

  ffmpegDownloadStatus(): Promise<FfmpegDownloadStatus> {
    return invokeApp<FfmpegDownloadStatus>('ffmpeg_download_status');
  }

  async ffmpegDownloadCancel(): Promise<void> {
    await invokeApp<void>('ffmpeg_download_cancel');
  }

  async pickSource(): Promise<SourceInfo | null> {
    try {
      return await invokeApp<SourceInfo | null>('convert_pick_source', { labels: this.labels });
    } catch (e) {
      throw parseBackendError(e);
    }
  }

  onDrop(handler: DropHandler): () => void {
    this.dropHandlers.add(handler);
    this.ensureSubscribed();
    return () => {
      this.dropHandlers.delete(handler);
      this.maybeUnsubscribe();
    };
  }

  /** Optional: a file is being dragged over the window (true) or left it (false). */
  onDragOver(handler: (over: boolean) => void): () => void {
    this.hoverHandlers.add(handler);
    this.ensureSubscribed();
    return () => {
      this.hoverHandlers.delete(handler);
      this.maybeUnsubscribe();
    };
  }

  private ensureSubscribed(): void {
    if (this.subscribed) return;
    this.subscribed = true;
    const channel = new Channel<DropMsg>();
    channel.onmessage = (msg) => {
      if (msg.type === 'hover') {
        for (const h of this.hoverHandlers) h(msg.over);
      } else if (msg.type === 'error') {
        for (const h of this.dropHandlers) h({ error: msg.message });
      } else {
        const info: SourceInfo = { ...msg };
        for (const h of this.dropHandlers) h(info);
      }
    };
    void invokeApp('convert_subscribe_drops', { onDrop: channel }).catch(() => {
      this.subscribed = false;
    });
  }

  private maybeUnsubscribe(): void {
    if (this.dropHandlers.size > 0 || this.hoverHandlers.size > 0 || !this.subscribed) return;
    this.subscribed = false;
    void invokeApp('convert_unsubscribe_drops').catch(() => undefined);
  }

  async pickOutput(
    suggestedName: string,
    format: ExportSpec['format'],
  ): Promise<{ token: string; name: string; folder: string } | null> {
    try {
      return await invokeApp('convert_pick_output', {
        suggestedName,
        format,
        labels: this.labels,
      });
    } catch (e) {
      throw parseBackendError(e);
    }
  }

  estimate(spec: Omit<ExportSpec, 'output'>): ReturnType<ConverterBackend['estimate']> {
    return estimateExport(spec);
  }

  async start(
    spec: ExportSpec,
    renderer: FrameRenderer,
    onProgress: (p: ExportProgress) => void,
  ): Promise<ExportOutcome> {
    if (this.running) {
      return { kind: 'failed', code: 'busy', message: 'an export is already running' };
    }
    this.running = true;
    this.cancelRequested = false;
    try {
      return await this.run(spec, renderer, onProgress);
    } finally {
      this.running = false;
    }
  }

  private fail(code: string, message: string): ExportOutcome {
    return { kind: 'failed', code: exportErrorCode(code), message };
  }

  private async run(
    spec: ExportSpec,
    renderer: FrameRenderer,
    onProgress: (p: ExportProgress) => void,
  ): Promise<ExportOutcome> {
    const size = normalizeSize(spec.format, spec.width, spec.height);
    if (renderer.outputLayout === 'nv12' && spec.format !== 'mp4') {
      return this.fail('invalid-spec', 'NV12 frames can only go into an MP4');
    }
    if (
      (formatHasAlpha(spec.format, spec.alpha) || isStillFormat(spec.format)) &&
      renderer.outputLayout !== 'rgba'
    ) {
      return this.fail('invalid-spec', 'this format needs RGBA frames');
    }
    this.ring ??= new SharedRing(chromeWebview());
    const meter: { current: ProgressMeter | null } = { current: null };
    const progress = new Channel<{ frame: number; bytes: number }>();
    let started: StartInfo;
    try {
      started = await invokeApp<StartInfo>('convert_start', {
        spec: {
          source: spec.source,
          output: spec.output,
          format: spec.format,
          layout: renderer.outputLayout,
          width: size.width,
          height: size.height,
          fps: spec.fps,
          startSec: spec.startSec,
          endSec: spec.endSec,
          keepAudio: spec.keepAudio,
          decodeMaxSide: spec.decodeMaxSide,
          alpha: spec.alpha,
        },
        onProgress: progress,
      });
    } catch (e) {
      const err = parseBackendError(e);
      return this.fail(err.code, err.message);
    }
    const session = started.session;
    meter.current = new ProgressMeter(started.frames);
    progress.onmessage = (m) => {
      if (this.cancelRequested || !meter.current) return;
      onProgress(meter.current.update(m.frame, m.bytes, performance.now()));
    };
    onProgress(meter.current.update(0, 0, performance.now()));
    if (this.cancelRequested) {
      // A cancel that arrived while the export was starting had no session to stop yet.
      await invokeApp('convert_cancel').catch(() => undefined);
      return { kind: 'cancelled' };
    }
    let buffers;
    try {
      buffers = await this.ring.take(session, started.srcSlots, started.sinkSlots);
    } catch (e) {
      await invokeApp('convert_cancel').catch(() => undefined);
      return this.fail('shared-memory', e instanceof Error ? e.message : String(e));
    }
    const io: LoopIo = {
      pull: (seq, release) => invokeApp<number>('convert_pull', { session, seq, release }),
      push: (seq, slot) => invokeApp<undefined>('convert_push', { session, seq, slot }),
    };
    try {
      const result = await runExportLoop(
        io,
        {
          frames: started.frames,
          fpsNum: started.fpsNum,
          fpsDen: started.fpsDen,
          startSec: spec.startSec,
          srcWidth: started.decWidth,
          srcHeight: started.decHeight,
          srcBytes: started.srcBytes,
          outBytes: started.outBytes,
          src: buffers.src,
          sink: buffers.sink,
        },
        renderer,
        { isCancelled: () => this.cancelRequested },
      );
      switch (result.kind) {
        case 'cancelled':
          await invokeApp('convert_cancel').catch(() => undefined);
          return { kind: 'cancelled' };
        case 'renderer-failed':
          await invokeApp('convert_cancel').catch(() => undefined);
          return this.fail(
            'renderer-failed',
            result.error instanceof Error ? result.error.message : String(result.error),
          );
        case 'complete':
          return await this.finish(session);
        case 'source-ended':
        case 'io-failed':
          // Rust knows why: the decoder or the encoder said something.
          return await this.finish(session);
      }
    } finally {
      buffers.release();
    }
  }

  private async finish(session: number): Promise<ExportOutcome> {
    try {
      const out = await invokeApp<
        | { kind: 'done'; name: string; bytes: number; frames: number; tookSec: number }
        | { kind: 'cancelled' }
        | { kind: 'failed'; code: string; message: string }
      >('convert_finish', { session });
      if (out.kind === 'failed') return this.fail(out.code, out.message);
      return out;
    } catch (e) {
      if (this.cancelRequested) return { kind: 'cancelled' };
      const err = parseBackendError(e);
      return this.fail(err.code, err.message);
    }
  }

  async freeSpace(format: ExportSpec['format'], outputToken?: string): Promise<number | null> {
    try {
      return await invokeApp<number | null>('convert_free_space', { outputToken, format });
    } catch {
      return null;
    }
  }

  async cancel(): Promise<void> {
    if (!this.running) return;
    this.cancelRequested = true;
    await invokeApp('convert_cancel').catch(() => undefined);
  }

  async reveal(outputToken: string): Promise<void> {
    try {
      await invokeApp('convert_reveal', { outputToken });
    } catch (e) {
      throw parseBackendError(e);
    }
  }

  async release(sourceToken: string): Promise<void> {
    await invokeApp('convert_release', { sourceToken }).catch(() => undefined);
  }
}
