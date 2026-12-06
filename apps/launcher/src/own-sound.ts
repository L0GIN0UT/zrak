/**
 * What the shell tells every page about the sound of the user's own videos: who may play an
 * entry's sound (exactly one view, chosen by the shell) and the switch and volume of an entry
 * changing. Pure bookkeeping plus a small listener list; the views listen, `ipc.ts` feeds it.
 */
import { clampVolume } from './model/own';

export type OwnSoundEvent =
  | { type: 'sound-owner'; entry: string; owner: string | null }
  | { type: 'own-sound'; entry: string; sound: boolean; volume: number };

/** The event from the shell's raw payload, or null for anything else (never trusted blindly). */
export function parseOwnSoundEvent(raw: unknown): OwnSoundEvent | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r['entry'] !== 'string') return null;
  if (r['type'] === 'sound-owner') {
    return {
      type: 'sound-owner',
      entry: r['entry'],
      owner: typeof r['owner'] === 'string' ? r['owner'] : null,
    };
  }
  if (r['type'] === 'own-sound') {
    return {
      type: 'own-sound',
      entry: r['entry'],
      sound: r['sound'] === true,
      volume: clampVolume(r['volume']),
    };
  }
  return null;
}

type Listener = (e: OwnSoundEvent) => void;
const owners = new Map<string, string | null>();
const listeners = new Set<Listener>();

/** The holder that may play the entry's sound now (null = nobody). */
export const soundOwnerOf = (entry: string): string | null => owners.get(entry) ?? null;

/** Feeds a raw shell event; anything that is not a sound event is ignored. */
export function routeOwnSound(raw: unknown): void {
  const e = parseOwnSoundEvent(raw);
  if (!e) return;
  if (e.type === 'sound-owner') owners.set(e.entry, e.owner);
  for (const l of [...listeners]) l(e);
}

/** Listens to sound events; returns the way to stop. */
export function onOwnSound(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Forgets everything (tests). */
export function resetOwnSound(): void {
  owners.clear();
  listeners.clear();
}
