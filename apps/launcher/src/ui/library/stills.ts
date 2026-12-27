/**
 * One real still per theme, drawn one at a time in idle slots so start-up is not blocked (the
 * cards on screen first), kept in memory as object URLs. A theme whose still fails has none. An own
 * card is drawn again when its look or its file changes.
 */
import { THEMES } from '@asci/themes';
import { IDLE_GATE } from '../../model/settings-model';
import type { ThemeItem } from '../../model/library';
import { lookKey } from '../../model/own';
import type { SchemeChoices } from '../../model/scheme';
import { ThemeView } from '../../theme-view';
import { el } from '../dom';

export interface StillsHost {
  /** A still is ready (`url`) or could not be drawn (`null`). */
  done(id: string, url: string | null): void;
  /** Drawing an own file takes long enough to say so. */
  busy(id: string, on: boolean): void;
  /** The card is on screen now. */
  onScreen(id: string): boolean;
}

interface KeptStill {
  /** What the still was drawn from; another stamp means "draw again". */
  stamp: string;
  url: string;
}

const WIDTH_PX = 400;
const COLS = 84;
const SECONDS = 3;
const PAUSE_MS = 150;
/** A look being dragged (density) is drawn again once it has settled. */
const REDRAW_MS = 400;
const BUSY_AFTER_MS = 300;
const STORAGE_NAME = 'zrak.thumbs';
const PNG_DATA = 'data:image/png;base64,';

/** A PNG data URL as an object URL (the page's policy shows pictures from object URLs only). */
function pngObjectUrl(dataUrl: string): string | null {
  if (!dataUrl.startsWith(PNG_DATA)) return null;
  try {
    const text = atob(dataUrl.slice(PNG_DATA.length));
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    return URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
  } catch {
    return null;
  }
}

/** Reads and removes the stills a previous page left for this one; anything odd is dropped. */
function takeKept(): Map<string, KeptStill> {
  const out = new Map<string, KeptStill>();
  try {
    const raw = sessionStorage.getItem(STORAGE_NAME);
    sessionStorage.removeItem(STORAGE_NAME);
    if (raw === null) return out;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return out;
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      const v = value as Partial<KeptStill> | null;
      if (!v || typeof v.stamp !== 'string' || typeof v.url !== 'string') continue;
      const url = pngObjectUrl(v.url);
      if (url) out.set(id, { stamp: v.stamp, url });
    }
  } catch {
    // not ours or no storage: nothing kept
  }
  return out;
}

export class Stills {
  private queue: ThemeItem[] = [];
  private running = false;
  private paused = false;
  private readonly redraws = new Map<string, number>();
  private readonly stamps = new Map<string, string>();
  /** Stills kept across a reload by `stash`, taken out of the storage right away. */
  private readonly kept = takeKept();
  private readonly images = new Map<string, HTMLImageElement>();
  private schemes: SchemeChoices = {};

  constructor(private readonly host: StillsHost) {}

  /** The still of a theme, when it exists. */
  url(id: string): string | null {
    return this.images.get(id)?.src ?? null;
  }

  forget(id: string): void {
    window.clearTimeout(this.redraws.get(id));
    this.redraws.delete(id);
    this.queue = this.queue.filter((q) => q.id !== id);
    this.stamps.delete(id);
    const old = this.url(id);
    this.images.delete(id);
    if (old !== null) URL.revokeObjectURL(old);
  }

  /** The colour schemes the next stills are drawn with (`request` then redraws what changed). */
  setSchemes(schemes: SchemeChoices): void {
    this.schemes = schemes;
  }

  /** What a still is drawn from. */
  private stampOf(item: ThemeItem): string {
    return item.own
      ? `${item.own.missing}|${lookKey(item.own.style)}`
      : JSON.stringify(this.schemes[item.id] ?? null);
  }

  /** No new still is started while the page is paused. */
  setPaused(paused: boolean): void {
    this.paused = paused;
    this.start();
  }

  request(items: readonly ThemeItem[]): void {
    for (const item of items) {
      // A code theme is never run just for a still: its card keeps the placeholder.
      if (item.own?.code) continue;
      const stamp = this.stampOf(item);
      if (this.stamps.get(item.id) === stamp) continue;
      this.stamps.set(item.id, stamp);
      // Back from a reload (a language change): the still drawn before it is shown at once.
      const kept = this.kept.get(item.id);
      this.kept.delete(item.id);
      if (kept && kept.stamp === stamp) {
        this.finish(item.id, kept.url);
        continue;
      }
      if (kept) URL.revokeObjectURL(kept.url);
      window.clearTimeout(this.redraws.get(item.id));
      this.queue = this.queue.filter((q) => q.id !== item.id);
      if (this.images.has(item.id)) {
        this.redraws.set(
          item.id,
          window.setTimeout(() => {
            this.queue.push(item);
            this.start();
          }, REDRAW_MS),
        );
      } else this.queue.push(item);
    }
    this.start();
  }

  private start(): void {
    if (!this.running && !this.paused && this.queue.length > 0) this.run();
  }

  /** The old picture's URL is released after the cards have taken the new one. */
  private finish(id: string, url: string | null): void {
    const old = this.url(id);
    if (url === null) this.images.delete(id);
    else this.images.set(id, el('img', { alt: '', src: url, draggable: 'false' }));
    this.host.done(id, url);
    if (old !== null && old !== url) URL.revokeObjectURL(old);
  }

  private run(): void {
    this.running = true;
    const host = el('div', { class: 'thumb-host', 'aria-hidden': 'true' });
    document.body.append(host);
    let failed = false;
    const view = new ThemeView({
      host,
      live: false,
      cols: COLS,
      onError: () => {
        failed = true;
      },
    });
    view.setGate(IDLE_GATE);
    view.setActive(false);
    const next = (): void => {
      const at = this.queue.findIndex((q) => this.host.onScreen(q.id));
      const [item] = this.paused ? [] : this.queue.splice(Math.max(0, at), 1);
      if (!item) {
        view.dispose();
        host.remove();
        this.running = false;
        return;
      }
      // A short pause between themes keeps start-up free for the first frames.
      window.setTimeout(() => {
        failed = false;
        const missing = item.own?.missing === true;
        // Removed or restyled while it was being drawn: the result is not wanted any more.
        const current = (): boolean => this.stamps.get(item.id) === this.stampOf(item);
        const slow = window.setTimeout(() => {
          if (item.own && !missing) this.host.busy(item.id, true);
        }, BUSY_AFTER_MS);
        void (missing ? Promise.resolve(null) : this.draw(view, host, item))
          .then((url) => {
            if (failed || url === null) throw new Error('no still');
            if (current()) this.finish(item.id, url);
            else URL.revokeObjectURL(url);
          })
          .catch(() => {
            if (current()) this.finish(item.id, null);
          })
          .finally(() => {
            window.clearTimeout(slow);
            this.host.busy(item.id, false);
            next();
          });
      }, PAUSE_MS);
    };
    next();
  }

  private async draw(view: ThemeView, host: HTMLElement, item: ThemeItem): Promise<string | null> {
    const cell = THEMES[item.id]?.theme.cellAspect ?? 2 / 3;
    const aspect = (item.grid.cols * cell) / item.grid.rows;
    host.style.width = `${WIDTH_PX}px`;
    host.style.height = `${Math.round(WIDTH_PX / aspect)}px`;
    view.setSchemes(this.schemes);
    if (item.own) view.setOwnStyle(item.id, item.own.style);
    await view.setTheme(item.id);
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    view.renderStill(SECONDS);
    const canvas = host.querySelector('canvas');
    if (!canvas) return null;
    // toBlob snapshots the canvas when it is called, in the task that drew it.
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'));
    return blob ? URL.createObjectURL(blob) : null;
  }

  /**
   * Keeps the stills for the page that loads next (a language change reloads the window), so it
   * does not draw them again in front of the user. They live in the session storage only across
   * that reload.
   */
  stash(): void {
    const kept: Record<string, KeptStill> = {};
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    for (const [id, img] of this.images) {
      const stamp = this.stamps.get(id);
      if (stamp === undefined || !img.complete || img.naturalWidth === 0) continue;
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      ctx.drawImage(img, 0, 0);
      kept[id] = { stamp, url: canvas.toDataURL('image/png') };
    }
    try {
      sessionStorage.setItem(STORAGE_NAME, JSON.stringify(kept));
    } catch {
      sessionStorage.removeItem(STORAGE_NAME); // too large: the stills are simply drawn again
    }
  }
}
