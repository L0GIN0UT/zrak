/**
 * What starts Zrak with Windows: the plain start-up entry and the earlier, scheduler-based one.
 * Neither is a stored setting: the shell reads the real state, so this model only asks, shows what
 * came back, and says what went wrong. The same model feeds Settings and the first-start dialog.
 */

export type StartupProblem = 'refused' | 'failed' | null;

export interface StartupState {
  autostart: boolean;
  /** Early start: Windows starts the app through its task scheduler. */
  fast: boolean;
  /** An early-start request is waiting for the system (the consent prompt). */
  busy: boolean;
  /** What went wrong with the last early-start request. */
  problem: StartupProblem;
}

export interface StartupShell {
  autostartGet(): Promise<boolean>;
  autostartSet(enabled: boolean): Promise<boolean>;
  autostartFastGet(): Promise<boolean>;
  autostartFastSet(enabled: boolean): Promise<boolean>;
}

type Listener = (state: StartupState) => void;

/** The user said no to the administrator prompt (the shell rejects with `cancelled`). */
export function wasRefused(err: unknown): boolean {
  const text = err instanceof Error ? err.message : String(err);
  return text.toLowerCase().includes('cancelled');
}

export class StartupModel {
  private current: StartupState = { autostart: false, fast: false, busy: false, problem: null };
  private readonly listeners = new Set<Listener>();

  constructor(
    private readonly shell: StartupShell,
    /** A failed plain-autostart change (shown as a notice by the app). */
    private readonly onFailure: (err: unknown) => void = () => undefined,
  ) {}

  get state(): StartupState {
    return this.current;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(patch: Partial<StartupState>): void {
    const next = { ...this.current, ...patch };
    if (
      next.autostart === this.current.autostart &&
      next.fast === this.current.fast &&
      next.busy === this.current.busy &&
      next.problem === this.current.problem
    ) {
      return;
    }
    this.current = next;
    for (const listener of [...this.listeners]) listener(next);
  }

  /** Reads both real states (the user may have changed them in Task Manager). */
  async refresh(): Promise<void> {
    const [autostart, fast] = await Promise.all([
      this.shell.autostartGet().catch(() => this.current.autostart),
      this.shell.autostartFastGet().catch(() => this.current.fast),
    ]);
    this.set({ autostart, fast });
  }

  /** Start with Windows. Switching it off also switches the early start off. */
  async setAutostart(on: boolean): Promise<void> {
    if (this.current.busy) return;
    this.set({ autostart: on, fast: on ? this.current.fast : false, problem: null });
    try {
      await this.shell.autostartSet(on);
    } catch (err) {
      this.onFailure(err);
    }
    await this.refresh();
  }

  /** Early start. Switching it on also means start with Windows is on; Windows asks once. */
  async setFast(on: boolean): Promise<void> {
    if (this.current.busy) return;
    this.set({ busy: true, problem: null });
    let problem: StartupProblem = null;
    try {
      await this.shell.autostartFastSet(on);
    } catch (err) {
      problem = wasRefused(err) ? 'refused' : 'failed';
    }
    await this.refresh();
    this.set({ busy: false, problem });
  }
}
