/**
 * Runs the code of a code theme in a sandbox and talks to it. The code never runs in this page: a
 * frame with `sandbox="allow-scripts"` (an opaque origin, its own policy that allows no network)
 * holds a worker that evaluates it. This class owns the frame, asks for one step at a time, checks
 * every answer (`protocol.ts`), and terminates the frame when the code does not answer in time.
 */
import type { ThemeInput, ThemeReaction } from '@asci/themes';
import {
  MAX_SOURCE_BYTES,
  buildSceneInput,
  parseFrame,
  parseFromFrame,
  parseMeta,
  sanitizeMessage,
  type SceneFrame,
  type SceneMeta,
} from './protocol';
import { Watchdog, type Deadline } from './watchdog';

/** The page of the frame, next to the app's own files (copied from `public/`). */
export const SANDBOX_URL = './zrak-sandbox/sandbox.html';
const CHECK_EVERY_MS = 50;

export interface SceneFailure {
  kind: 'timeout' | 'error' | 'invalid';
  message: string;
}

export interface SandboxOptions {
  /** The frame is added here (it is invisible and takes no room). */
  parent: HTMLElement;
  /** What the manifest declares: the only inputs the scene is given. */
  reacts: readonly ThemeReaction[];
  url?: string;
  now?: () => number;
  /** Called once when the scene was ended (it did not answer in time, threw, or sent nonsense). */
  onFail?: (failure: SceneFailure) => void;
}

export class SandboxScene {
  private iframe: HTMLIFrameElement | null = null;
  private readonly watchdog = new Watchdog();
  private readonly now: () => number;
  private meta: SceneMeta | null = null;
  private glyphCount = 0;
  private seq = 0;
  private inFlight: number | null = null;
  private pending: SceneFrame | null = null;
  private failure: SceneFailure | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private waiter: { resolve: (m: SceneMeta) => void; reject: (e: Error) => void } | null = null;
  private disposed = false;

  constructor(private readonly opts: SandboxOptions) {
    this.now = opts.now ?? ((): number => performance.now());
  }

  get failed(): SceneFailure | null {
    return this.failure;
  }

  get description(): SceneMeta | null {
    return this.meta;
  }

  /** Loads the frame, evaluates the code and builds the theme's state; resolves with its description. */
  start(source: string, seed: number): Promise<SceneMeta> {
    if (new TextEncoder().encode(source).length > MAX_SOURCE_BYTES) {
      return Promise.reject(new Error('the code is over the size limit'));
    }
    return new Promise<SceneMeta>((resolve, reject) => {
      this.waiter = { resolve, reject };
      const frame = document.createElement('iframe');
      // `allow-scripts` only: no same-origin, no forms, no popups, no top navigation.
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.setAttribute('referrerpolicy', 'no-referrer');
      frame.setAttribute('aria-hidden', 'true');
      frame.tabIndex = -1;
      frame.title = '';
      frame.allow = '';
      frame.style.cssText =
        'position:absolute;width:0;height:0;border:0;visibility:hidden;pointer-events:none';
      frame.addEventListener('load', () => this.post({ t: 'start', source, seed }), { once: true });
      this.iframe = frame;
      window.addEventListener('message', this.onMessage);
      this.watchdog.arm('create', this.now());
      this.timer = setInterval(this.check, CHECK_EVERY_MS);
      frame.src = this.opts.url ?? SANDBOX_URL;
      this.opts.parent.append(frame);
    });
  }

  /** The characters of the renderer's ramp and their ink coverage; send before the first step. */
  setSurface(chars: readonly string[], coverage: readonly number[]): void {
    this.glyphCount = chars.length;
    this.post({ t: 'surface', chars: [...chars], coverage: [...coverage] });
  }

  /** Asks for the next frame unless one is already being made. */
  request(time: number, input: ThemeInput): void {
    if (
      this.failure ||
      this.disposed ||
      this.inFlight !== null ||
      !this.meta ||
      this.glyphCount === 0
    ) {
      return;
    }
    this.inFlight = ++this.seq;
    this.watchdog.arm('frame', this.now());
    this.post({
      t: 'step',
      seq: this.inFlight,
      time,
      input: buildSceneInput(input, this.opts.reacts),
    });
  }

  /** The newest checked frame, once. */
  takeFrame(): SceneFrame | null {
    const f = this.pending;
    this.pending = null;
    return f;
  }

  dispose(): void {
    this.disposed = true;
    this.waiter?.reject(new Error('the theme was closed'));
    this.waiter = null;
    this.teardown();
  }

  private post(message: Record<string, unknown>): void {
    try {
      this.iframe?.contentWindow?.postMessage(message, '*');
    } catch {
      // the frame is gone; the deadline reports it
    }
  }

  private readonly check = (): void => {
    const late: Deadline | null = this.watchdog.expired(this.now());
    if (late === 'create') this.fail('timeout', 'the theme did not start in time');
    else if (late === 'frame') this.fail('timeout', 'the theme stopped answering');
  };

  private readonly onMessage = (e: MessageEvent): void => {
    if (this.failure || this.disposed || e.source !== this.iframe?.contentWindow) return;
    const m = parseFromFrame(e.data);
    if (!m) return;
    if (m.t === 'error') {
      this.fail('error', m.message);
    } else if (m.t === 'ready') {
      if (this.meta || !this.waiter) return;
      const meta = parseMeta(m.meta);
      if (!meta.ok) return this.fail('invalid', sanitizeMessage(meta.reason));
      this.meta = meta.value;
      this.watchdog.disarm();
      this.waiter.resolve(meta.value);
      this.waiter = null;
    } else {
      const meta = this.meta;
      // A frame nobody asked for is ignored; a frame that does not hold up ends the scene.
      if (!meta || this.inFlight === null) return;
      const checked = parseFrame(m.raw, {
        seq: this.inFlight,
        cols: meta.cols,
        rows: meta.rows,
        glyphCount: this.glyphCount,
      });
      if (!checked.ok) return this.fail('invalid', checked.reason);
      this.inFlight = null;
      this.watchdog.disarm();
      this.pending = checked.value;
    }
  };

  private fail(kind: SceneFailure['kind'], message: string): void {
    if (this.failure) return;
    this.failure = { kind, message };
    this.pending = null;
    this.waiter?.reject(new Error(message));
    this.waiter = null;
    this.teardown();
    this.opts.onFail?.(this.failure);
  }

  /** Ends the frame and with it the worker: terminating does not depend on the code's help. */
  private teardown(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.watchdog.disarm();
    window.removeEventListener('message', this.onMessage);
    this.post({ t: 'stop' });
    this.iframe?.remove();
    this.iframe = null;
  }
}
