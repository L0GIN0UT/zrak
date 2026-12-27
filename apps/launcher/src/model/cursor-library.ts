import type { CursorImport, CursorPicture, CursorRole, CursorSet } from './cursors';

export interface CursorShell {
  cursorSets(): Promise<CursorSet[]>;
  cursorPreview(set: string, role: CursorRole, size: number): Promise<CursorPicture>;
  cursorImport(): Promise<CursorImport>;
  cursorRemove(id: string): Promise<void>;
}

/** The sets the shell knows and their pictures, fetched once when something first shows them. */
export class CursorLibrary {
  sets: readonly CursorSet[] = [];
  importing = false;
  private requested = false;
  private readonly pictures = new Map<string, Promise<CursorPicture>>();
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly shell: CursorShell,
    private readonly onError: (err: unknown) => void,
  ) {}

  subscribe(listener: () => void): void {
    this.listeners.add(listener);
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  /** Reads the list the first time it is asked for. */
  show(): void {
    if (this.requested) return;
    this.requested = true;
    this.reload().catch((err: unknown) => {
      this.requested = false;
      this.onError(err);
    });
  }

  private async reload(): Promise<void> {
    this.sets = await this.shell.cursorSets();
    this.changed();
  }

  picture(set: string, role: CursorRole, size: number): Promise<CursorPicture> {
    const key = `${set} ${role} ${size}`;
    let found = this.pictures.get(key);
    if (!found) {
      found = this.shell.cursorPreview(set, role, size);
      this.pictures.set(key, found);
      found.catch(() => this.pictures.delete(key));
    }
    return found;
  }

  /** Null while another import runs; rejects with the shell's `code: text`. */
  async import(): Promise<CursorImport | null> {
    if (this.importing) return null;
    this.importing = true;
    this.changed();
    try {
      const done = await this.shell.cursorImport();
      await this.reload();
      return done;
    } finally {
      this.importing = false;
      this.changed();
    }
  }

  async remove(id: string): Promise<void> {
    await this.shell.cursorRemove(id);
    await this.reload();
  }
}
