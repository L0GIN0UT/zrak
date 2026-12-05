/**
 * The converter's states and the only legal moves between them. Pure: the view feeds events in and
 * renders whatever comes out. A rejected event returns the same object, so callers can tell.
 */
import type { ExportErrorCode, ExportOutcome, ExportProgress } from '../../convert/backend';
import { percentOf } from './format';

export type Phase =
  | { kind: 'empty' }
  | { kind: 'loading' }
  | { kind: 'ready'; note: 'cancelled' | null }
  | { kind: 'badfile'; message: string }
  | {
      kind: 'exporting';
      /** The save dialog is open; no frames yet. */
      saving: boolean;
      progress: ExportProgress | null;
      /** Stop was asked, the backend has not answered yet. */
      cancelling: boolean;
      /** The cancel needs a second click (the export is past the point of a free abort). */
      confirming: boolean;
    }
  | { kind: 'done'; name: string; bytes: number; frames: number; tookSec: number }
  | {
      kind: 'failed';
      message: string;
      code: ExportErrorCode | null;
      /** Percent reached when it failed; null when it never started. */
      atPercent: number | null;
    };

export type PhaseKind = Phase['kind'];

export type PhaseEvent =
  | { type: 'open-begin' }
  | { type: 'open-ok' }
  | { type: 'open-failed'; message: string }
  | { type: 'clear' }
  | { type: 'export-begin' }
  | { type: 'export-saving-cancelled' }
  | { type: 'export-running' }
  | { type: 'progress'; progress: ExportProgress }
  | { type: 'cancel-ask' }
  | { type: 'cancel-keep' }
  | { type: 'cancel-confirm' }
  | { type: 'outcome'; outcome: ExportOutcome }
  | { type: 'again' }
  | { type: 'dismiss-failure' };

export const INITIAL_PHASE: Phase = { kind: 'empty' };

/** Below this share of progress a cancel needs no second click. */
export const FREE_CANCEL_PERCENT = 10;

/** Opening a file is allowed anywhere except while an export runs. */
export function canOpen(p: Phase): boolean {
  return p.kind !== 'exporting' && p.kind !== 'loading';
}

/** An export can start from a ready file (also after a failure or a finished export). */
export function canStart(p: Phase): boolean {
  return p.kind === 'ready' || p.kind === 'failed' || p.kind === 'done';
}

export function isExporting(p: Phase): boolean {
  return p.kind === 'exporting';
}

export function progressPercent(p: Phase): number {
  return p.kind === 'exporting' && p.progress ? percentOf(p.progress.frame, p.progress.frames) : 0;
}

export function reducePhase(p: Phase, e: PhaseEvent): Phase {
  switch (e.type) {
    case 'open-begin':
      return canOpen(p) ? { kind: 'loading' } : p;
    case 'open-ok':
      return p.kind === 'loading' ? { kind: 'ready', note: null } : p;
    case 'open-failed':
      return p.kind === 'loading' ? { kind: 'badfile', message: e.message } : p;
    case 'clear':
      return p.kind === 'exporting' ? p : { kind: 'empty' };
    case 'export-begin':
      if (!canStart(p)) return p; // a second start while one runs (or without a file) is rejected
      return {
        kind: 'exporting',
        saving: true,
        progress: null,
        cancelling: false,
        confirming: false,
      };
    case 'export-saving-cancelled':
      return p.kind === 'exporting' && p.saving ? { kind: 'ready', note: null } : p;
    case 'export-running':
      return p.kind === 'exporting' && p.saving ? { ...p, saving: false } : p;
    case 'progress':
      return p.kind === 'exporting' ? { ...p, saving: false, progress: e.progress } : p;
    case 'cancel-ask': {
      if (p.kind !== 'exporting' || p.cancelling) return p;
      if (p.saving || progressPercent(p) < FREE_CANCEL_PERCENT) return { ...p, cancelling: true };
      return p.confirming ? p : { ...p, confirming: true };
    }
    case 'cancel-keep':
      return p.kind === 'exporting' && p.confirming ? { ...p, confirming: false } : p;
    case 'cancel-confirm':
      return p.kind === 'exporting' && !p.cancelling
        ? { ...p, confirming: false, cancelling: true }
        : p;
    case 'outcome': {
      if (p.kind !== 'exporting') return p;
      const o = e.outcome;
      if (o.kind === 'done') {
        return { kind: 'done', name: o.name, bytes: o.bytes, frames: o.frames, tookSec: o.tookSec };
      }
      if (o.kind === 'cancelled') return { kind: 'ready', note: 'cancelled' };
      return {
        kind: 'failed',
        message: o.message,
        code: o.code ?? null,
        atPercent: p.progress ? progressPercent(p) : null,
      };
    }
    case 'again':
      return p.kind === 'done' ? { kind: 'ready', note: null } : p;
    case 'dismiss-failure':
      return p.kind === 'failed' ? { kind: 'ready', note: null } : p;
  }
}

/** True while the style, the file and the export settings may not change. */
export function isLocked(p: Phase): boolean {
  return p.kind === 'exporting';
}

/** True when a file is loaded and shown (the preview exists). */
export function hasFile(p: Phase): boolean {
  return p.kind === 'ready' || p.kind === 'exporting' || p.kind === 'done' || p.kind === 'failed';
}
