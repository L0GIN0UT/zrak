import { describe, expect, it } from 'vitest';
import { DEFAULT_THEME_ID, resolveThemeId } from './theme-select';

const registered = new Set(['eye', 'eye-photo']);

describe('resolveThemeId', () => {
  it('defaults to eye-photo when no theme is requested', () => {
    expect(DEFAULT_THEME_ID).toBe('eye-photo');
    expect(resolveThemeId(null, registered)).toEqual({ id: 'eye-photo', notice: null });
    expect(resolveThemeId(undefined, registered).id).toBe('eye-photo');
  });

  it('uses a registered id as is', () => {
    expect(resolveThemeId('eye', registered)).toEqual({ id: 'eye', notice: null });
  });

  it('falls back with a notice for an unknown id', () => {
    expect(resolveThemeId('nope', registered)).toEqual({
      id: 'eye-photo',
      notice: 'Unknown theme "nope", showing eye-photo',
    });
  });

  it('does not match inherited object keys', () => {
    expect(resolveThemeId('constructor', registered).id).toBe('eye-photo');
  });
});
