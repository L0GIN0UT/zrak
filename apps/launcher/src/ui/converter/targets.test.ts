import { describe, expect, it } from 'vitest';
import {
  MAX_SIDE,
  audioReason,
  buildSpec,
  capDims,
  clampTrim,
  defaultFps,
  defaultTarget,
  evenDims,
  findSize,
  fpsChoices,
  frameCount,
  initialChoice,
  isTrimmed,
  moveTrimEdge,
  outputAspect,
  sizeChoices,
  snapToFrame,
  suggestedFileName,
  targetById,
  targetsFor,
  withTarget,
  type SourceFacts,
} from './targets';

const video = (over: Partial<SourceFacts> = {}): SourceFacts => ({
  token: 'tok',
  kind: 'video',
  width: 1920,
  height: 1080,
  fps: 30,
  durationSec: 15,
  hasAudio: true,
  ...over,
});
const photo = (): SourceFacts => ({
  token: 'p',
  kind: 'image',
  width: 4032,
  height: 3024,
  fps: 0,
  durationSec: 0,
  hasAudio: false,
});

describe('sizes', () => {
  it('rounds to even numbers and never below 2', () => {
    expect(evenDims(1081, 607)).toEqual({ width: 1082, height: 608 });
    expect(evenDims(0.4, 0.4)).toEqual({ width: 2, height: 2 });
  });
  it('caps an 8K file at 4K and keeps the shape', () => {
    expect(capDims({ width: 7680, height: 4320 })).toEqual({ width: 3840, height: 2160 });
    expect(capDims({ width: 2160, height: 3840 })).toEqual({ width: 2160, height: 3840 });
    expect(capDims({ width: 5120, height: 1440 })).toEqual({ width: MAX_SIDE, height: 1080 });
    expect(capDims({ width: 800, height: 600 })).toEqual({ width: 800, height: 600 });
  });
  it('offers the file size and a capped marker for the overlay target', () => {
    const t = targetById('video', 'overlay');
    const [first] = sizeChoices(t, { width: 7680, height: 4320 });
    expect(first).toMatchObject({ id: 'src', fromSource: true, capped: true, width: 3840 });
    const [plain] = sizeChoices(t, { width: 1280, height: 720 });
    expect(plain).toMatchObject({ fromSource: true, capped: false, width: 1280, height: 720 });
  });
  it('gives GIF widths with the height of the source shape, even', () => {
    const t = targetById('video', 'gif');
    const [first] = sizeChoices(t, { width: 1920, height: 1080 });
    expect(first).toMatchObject({ width: 480, height: 270, byWidth: true });
    const [tall] = sizeChoices(t, { width: 1080, height: 1920 });
    expect(tall?.height).toBe(854);
  });
  it('falls back to the first choice for an unknown id', () => {
    const choices = sizeChoices(targetById('video', 'youtube'), { width: 10, height: 10 });
    expect(findSize(choices, 'nope')).toBe(choices[0]);
  });
  it('reports the aspect of a frame', () => {
    expect(outputAspect({ width: 1080, height: 1920 })).toBeCloseTo(0.5625);
    expect(outputAspect({ width: 0, height: 0 })).toBeCloseTo(16 / 9);
  });
});

describe('targets', () => {
  it('lists video targets and still targets', () => {
    expect(targetsFor('video').map((t) => t.id)).toEqual(['reels', 'youtube', 'overlay', 'gif']);
    expect(targetsFor('image').map((t) => t.id)).toEqual(['still', 'stillAlpha', 'stillJpg']);
  });
  it('maps each target to a format with the right fit and alpha', () => {
    expect(targetById('video', 'reels')).toMatchObject({
      format: 'mp4',
      fit: 'cover',
      alpha: false,
    });
    expect(targetById('video', 'overlay')).toMatchObject({
      format: 'prores4444',
      fit: 'contain',
      alpha: true,
    });
    expect(targetById('video', 'gif')).toMatchObject({ format: 'gif', audio: false });
  });
  it('starts a wide video as YouTube and a vertical or square one as Reels', () => {
    expect(defaultTarget('video', { width: 1920, height: 1080 }).id).toBe('youtube');
    expect(defaultTarget('video', { width: 1080, height: 1920 }).id).toBe('reels');
    expect(defaultTarget('video', { width: 1000, height: 1000 }).id).toBe('reels');
    expect(defaultTarget('image', { width: 4000, height: 3000 }).id).toBe('still');
  });
});

describe('frame rates', () => {
  const youtube = targetById('video', 'youtube');
  const gif = targetById('video', 'gif');
  it('includes the file rate among the choices when it is sane', () => {
    expect(fpsChoices(youtube, 30)).toEqual([24, 30, 60]);
    expect(fpsChoices(youtube, 29.97)).toEqual([24, 29.97, 30, 60]);
    expect(fpsChoices(youtube, 1)).toEqual([1, 24, 30, 60]);
    expect(fpsChoices(youtube, 120)).toEqual([24, 30, 60]);
  });
  it('defaults to the file rate, capped sensibly', () => {
    expect(defaultFps(youtube, 25)).toBe(25);
    expect(defaultFps(youtube, 1)).toBe(1);
    expect(defaultFps(youtube, 120)).toBe(30);
    expect(defaultFps(youtube, 0)).toBe(30);
    expect(defaultFps(gif, 60)).toBe(15);
    expect(defaultFps(gif, 8)).toBe(8);
  });
});

describe('audio', () => {
  it('says why the switch is off', () => {
    expect(audioReason(targetById('video', 'youtube'), false)).toBe('none');
    expect(audioReason(targetById('video', 'gif'), true)).toBe('format');
    expect(audioReason(targetById('video', 'youtube'), true)).toBeNull();
  });
});

describe('trim and frame maths', () => {
  it('counts frames of a range, at least one', () => {
    expect(frameCount(0, 15, 30)).toBe(450);
    expect(frameCount(2, 2.01, 30)).toBe(1);
    expect(frameCount(0, 0, 30)).toBe(1);
    expect(frameCount(5, 1, 30)).toBe(1);
    expect(frameCount(0, 10, 0)).toBe(1);
    expect(frameCount(0, 3 * 3600, 24)).toBe(259_200);
  });
  it('clamps a trim to the file and keeps a minimum length', () => {
    expect(clampTrim(-3, 99, 15, 0.1)).toEqual({ startSec: 0, endSec: 15 });
    expect(clampTrim(14.99, 15, 15, 0.5)).toEqual({ startSec: 14.5, endSec: 15 });
    expect(clampTrim(5, 5, 15, 0.5)).toEqual({ startSec: 5, endSec: 5.5 });
    expect(clampTrim(1, 2, 0, 0.5)).toEqual({ startSec: 0, endSec: 0 });
  });
  it('moves one edge without crossing the other', () => {
    const trim = { startSec: 2, endSec: 10 };
    expect(moveTrimEdge('start', 12, trim, 15, 1)).toEqual({ startSec: 9, endSec: 10 });
    expect(moveTrimEdge('start', -4, trim, 15, 1)).toEqual({ startSec: 0, endSec: 10 });
    expect(moveTrimEdge('end', 1, trim, 15, 1)).toEqual({ startSec: 2, endSec: 3 });
    expect(moveTrimEdge('end', 99, trim, 15, 1)).toEqual({ startSec: 2, endSec: 15 });
  });
  it('snaps to the frame grid', () => {
    expect(snapToFrame(0.51, 30)).toBeCloseTo(15 / 30);
    expect(snapToFrame(-1, 30)).toBe(0);
    expect(snapToFrame(1.234, 0)).toBe(1.234);
  });
  it('knows when a choice is trimmed', () => {
    const c = initialChoice(video());
    expect(isTrimmed(c, 15)).toBe(false);
    expect(isTrimmed({ ...c, startSec: 1 }, 15)).toBe(true);
    expect(isTrimmed({ ...c, endSec: 14 }, 15)).toBe(true);
  });
});

describe('choice to spec', () => {
  it('starts a wide file as a full-length YouTube export at the file rate', () => {
    const c = initialChoice(video());
    expect(c).toMatchObject({
      targetId: 'youtube',
      fit: 'cover',
      fps: 30,
      keepAudio: true,
      startSec: 0,
      endSec: 15,
    });
    expect(buildSpec(video(), c)).toEqual({
      source: 'tok',
      format: 'mp4',
      width: 1920,
      height: 1080,
      fps: 30,
      startSec: 0,
      endSec: 15,
      keepAudio: true,
    });
  });
  it('keeps the trim and the sound choice when the target changes', () => {
    const src = video();
    const trimmed = { ...initialChoice(src), startSec: 2, endSec: 9, keepAudio: false };
    const next = withTarget(src, trimmed, 'overlay');
    expect(next).toMatchObject({ targetId: 'overlay', fit: 'contain', startSec: 2, endSec: 9 });
    expect(next.keepAudio).toBe(false);
    expect(buildSpec(src, next)).toMatchObject({ format: 'prores4444', width: 1920, height: 1080 });
  });
  it('turns the sound off for a container that cannot carry it', () => {
    const src = video();
    const gif = withTarget(src, initialChoice(src), 'gif');
    expect(gif.keepAudio).toBe(false);
    expect(buildSpec(src, { ...gif, keepAudio: true }).keepAudio).toBe(false);
    expect(buildSpec(video({ hasAudio: false }), initialChoice(video())).keepAudio).toBe(false);
  });
  it('builds a one-frame spec for a photo', () => {
    const src = photo();
    const c = initialChoice(src);
    expect(c).toMatchObject({ targetId: 'still', fps: 1, startSec: 0, endSec: 0 });
    expect(buildSpec(src, c)).toMatchObject({
      format: 'png',
      alpha: false,
      decodeMaxSide: 4096,
      fps: 1,
      startSec: 0,
      endSec: 0,
      keepAudio: false,
      width: 3840,
      height: 2880,
    });
  });
  it('exports a photo as one PNG (alpha as the target says) or one JPG', () => {
    const src = photo();
    const alpha = buildSpec(src, withTarget(src, initialChoice(src), 'stillAlpha'));
    expect(alpha).toMatchObject({ format: 'png', alpha: true });
    const jpg = buildSpec(src, withTarget(src, initialChoice(src), 'stillJpg'));
    expect(jpg.format).toBe('jpg');
    expect('alpha' in jpg).toBe(false);
    expect([alpha, jpg].every((s) => !s.keepAudio && s.endSec === 0 && s.fps === 1)).toBe(true);
  });
  it('handles an 8K, 3-hour, 1 fps worst case', () => {
    const src = video({ width: 7680, height: 4320, fps: 1, durationSec: 10_800 });
    const c = withTarget(src, initialChoice(src), 'overlay');
    const spec = buildSpec(src, c);
    expect(spec).toMatchObject({ width: 3840, height: 2160, fps: 1, endSec: 10_800 });
    expect(frameCount(spec.startSec, spec.endSec, spec.fps)).toBe(10_800);
  });
});

describe('suggested name', () => {
  it('appends _ascii and the extension of the target', () => {
    expect(suggestedFileName('закат_порт', targetById('video', 'youtube'))).toBe(
      'закат_порт_ascii.mp4',
    );
    expect(suggestedFileName('a', targetById('video', 'overlay'))).toBe('a_ascii.mov');
    expect(suggestedFileName('x', targetById('image', 'still'))).toBe('x_ascii.png');
    expect(suggestedFileName('x', targetById('image', 'stillJpg'))).toBe('x_ascii.jpg');
  });
  it('shortens a 300-character name and removes forbidden characters', () => {
    const name = suggestedFileName(`a:b${'я'.repeat(300)}`, targetById('video', 'gif'));
    expect(name.length).toBeLessThanOrEqual(100 + '_ascii.gif'.length);
    expect(name).not.toContain(':');
    expect(name.endsWith('_ascii.gif')).toBe(true);
  });
});
