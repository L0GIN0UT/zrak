/**
 * The deadlines of a code theme. A theme that does not answer in time is not waited for: the host
 * terminates it. Pure: the caller supplies the clock.
 */
export type Deadline = 'create' | 'frame';

/** Milliseconds a scene gets: to load and build its state, and to answer one step. */
export const DEADLINES_MS: Readonly<Record<Deadline, number>> = { create: 3000, frame: 250 };

export class Watchdog {
  private armed: { kind: Deadline; at: number } | null = null;

  arm(kind: Deadline, now: number): void {
    this.armed = { kind, at: now };
  }

  disarm(): void {
    this.armed = null;
  }

  get waiting(): Deadline | null {
    return this.armed?.kind ?? null;
  }

  /** The deadline that has run out at `now`, or null. */
  expired(now: number): Deadline | null {
    const a = this.armed;
    return a && now - a.at > DEADLINES_MS[a.kind] ? a.kind : null;
  }
}
