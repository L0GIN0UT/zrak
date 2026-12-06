import { afterEach, describe, expect, it } from 'vitest';
import {
  onOwnSound,
  parseOwnSoundEvent,
  resetOwnSound,
  routeOwnSound,
  soundOwnerOf,
} from './own-sound';

afterEach(() => resetOwnSound());

describe('own sound events', () => {
  it('parses only the two known shapes and clamps the volume', () => {
    expect(parseOwnSoundEvent({ type: 'sound-owner', entry: 'own-a', owner: 'win-1#2' })).toEqual({
      type: 'sound-owner',
      entry: 'own-a',
      owner: 'win-1#2',
    });
    expect(parseOwnSoundEvent({ type: 'sound-owner', entry: 'own-a', owner: null })?.type).toBe(
      'sound-owner',
    );
    expect(
      parseOwnSoundEvent({ type: 'own-sound', entry: 'own-a', sound: true, volume: 400 }),
    ).toEqual({ type: 'own-sound', entry: 'own-a', sound: true, volume: 100 });
    expect(parseOwnSoundEvent({ type: 'settings', entry: 'own-a' })).toBeNull();
    expect(parseOwnSoundEvent({ type: 'own-sound' })).toBeNull();
    expect(parseOwnSoundEvent('x')).toBeNull();
    expect(parseOwnSoundEvent(null)).toBeNull();
  });

  it('remembers the owner per entry and tells the listeners', () => {
    const seen: string[] = [];
    const off = onOwnSound((e) => seen.push(e.type));
    routeOwnSound({ type: 'sound-owner', entry: 'own-a', owner: 'main#1' });
    expect(soundOwnerOf('own-a')).toBe('main#1');
    expect(soundOwnerOf('own-b')).toBeNull();
    routeOwnSound({ type: 'sound-owner', entry: 'own-a', owner: null });
    expect(soundOwnerOf('own-a')).toBeNull();
    routeOwnSound({ type: 'something-else' });
    off();
    routeOwnSound({ type: 'own-sound', entry: 'own-a', sound: false, volume: 10 });
    expect(seen).toEqual(['sound-owner', 'sound-owner']);
  });
});
