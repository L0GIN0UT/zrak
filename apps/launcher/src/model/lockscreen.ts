/**
 * A still frame of a theme as the picture of the Windows lock screen. The shell keeps what is
 * shown and the picture that was there before; this model only asks, shows what came back and
 * says what went wrong. The same model feeds the library button and the Settings row.
 */

export interface LockShellState {
  /** The theme whose frame is on the lock screen; null when the picture is not ours. */
  themeId: string | null;
  /** The previous picture is kept and can be put back. */
  canRestore: boolean;
}

export interface LockState extends LockShellState {
  /** A request is on its way (rendering the frame, Windows taking it). */
  busy: boolean;
}

export interface LockShell {
  lockscreenState(): Promise<LockShellState>;
  lockscreenSet(themeId: string, data: number[]): Promise<LockShellState>;
  lockscreenRestore(): Promise<LockShellState>;
}

export type LockOutcome = 'done' | 'no-frame' | 'failed' | 'busy';
type Listener = (state: LockState) => void;

export class LockScreenModel {
  private current: LockState = { themeId: null, canRestore: false, busy: false };
  private readonly listeners = new Set<Listener>();

  constructor(private readonly shell: LockShell) {}

  get state(): LockState {
    return this.current;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(patch: Partial<LockState>): void {
    const next = { ...this.current, ...patch };
    if (
      next.themeId === this.current.themeId &&
      next.canRestore === this.current.canRestore &&
      next.busy === this.current.busy
    ) {
      return;
    }
    this.current = next;
    for (const listener of [...this.listeners]) listener(next);
  }

  async refresh(): Promise<void> {
    try {
      this.set(await this.shell.lockscreenState());
    } catch {
      // unknown: the last known state stays
    }
  }

  /** Renders the frame (`render` gives JPEG bytes or null) and hands it to Windows. */
  async put(themeId: string, render: () => Promise<Uint8Array | null>): Promise<LockOutcome> {
    if (this.current.busy) return 'busy';
    this.set({ busy: true });
    try {
      const frame = await render();
      if (!frame) return 'no-frame';
      this.set(await this.shell.lockscreenSet(themeId, Array.from(frame)));
      return 'done';
    } catch {
      return 'failed';
    } finally {
      this.set({ busy: false });
    }
  }

  /** Puts back the picture the lock screen had before the first frame. */
  async restore(): Promise<LockOutcome> {
    if (this.current.busy) return 'busy';
    this.set({ busy: true });
    try {
      this.set(await this.shell.lockscreenRestore());
      return 'done';
    } catch {
      await this.refresh();
      return 'failed';
    } finally {
      this.set({ busy: false });
    }
  }
}
