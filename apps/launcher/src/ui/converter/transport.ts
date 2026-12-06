/** The strip under the preview: play, position, loop, sound, and the trim of the export. */
import { t } from '../../copy';
import { el, setAttr } from '../dom';
import { icon } from '../icons';
import { formatDuration } from './format';
import { snapToFrame } from './targets';

export interface TransportActions {
  toggle(): void;
  seek(t: number): void;
  setLoop(on: boolean): void;
  setSound(on: boolean): void;
  /** The preview volume in percent (0..100); the export is not affected. */
  setVolume(percent: number): void;
  /** Moves a trim edge (already snapped to a frame). */
  trim(edge: 'start' | 'end', t: number): void;
  resetTrim(): void;
}

export interface TransportModel {
  /** `text` = one line of text instead of the controls (nothing to play). */
  mode: 'video' | 'text' | 'hidden';
  text: string;
  playing: boolean;
  time: number;
  duration: number;
  fps: number;
  loop: boolean;
  sound: boolean;
  /** Preview volume in percent, 0..100. */
  volume: number;
  hasAudio: boolean;
  trimStart: number;
  trimEnd: number;
  trimmed: boolean;
  /** Controls that change the export are off (an export is running). */
  locked: boolean;
}

const THUMB = 8; // px, the width of the range thumb (tokens.css)
const MIN_TRIM_FRAMES = 1;

export class Transport {
  readonly root = el('div', { class: 'transport' });
  private readonly line = el('p', { class: 'state' });
  private readonly controls = el('div', { class: 'tcontrols' });
  private readonly play = el('button', { type: 'button', class: 'btn icon' });
  private readonly now = el('span', { class: 'num dim t' }, '0:00');
  private readonly total = el('span', { class: 'num dim t' }, '0:00');
  private readonly range = el('input', {
    type: 'range',
    min: 0,
    max: 1,
    step: 'any',
    'aria-label': t('tr.position'),
  });
  private readonly strip = el('div', { class: 'trim', title: t('tr.trimHint') });
  private readonly sel = el('i', { class: 'trim-sel', 'aria-hidden': 'true' });
  private readonly hStart = el('div', {
    class: 'trim-h start',
    role: 'slider',
    tabindex: 0,
    'aria-label': t('tr.trimStart'),
  });
  private readonly hEnd = el('div', {
    class: 'trim-h end',
    role: 'slider',
    tabindex: 0,
    'aria-label': t('tr.trimEnd'),
  });
  private readonly trimReset = el('button', {
    type: 'button',
    class: 'btn small quiet',
    title: t('tr.trimResetTitle'),
  });
  private readonly loopBtn = el('button', {
    type: 'button',
    class: 'btn icon',
    'aria-pressed': 'true',
    'aria-label': t('tr.loopTitle'),
    title: t('tr.loopTitle'),
  });
  private readonly soundBtn = el('button', {
    type: 'button',
    class: 'btn icon',
    'aria-pressed': 'false',
  });
  /** The preview volume: shown only for a file with sound. */
  private readonly vol = el('input', {
    type: 'range',
    class: 'vol',
    min: 0,
    max: 100,
    step: 1,
    'aria-label': t('tr.volume'),
    title: t('tr.volume'),
  });
  private m: TransportModel | null = null;
  private scrubbing = false;

  constructor(private readonly a: TransportActions) {
    this.range.addEventListener('input', () => {
      this.scrubbing = true;
      this.a.seek(Number(this.range.value));
    });
    this.range.addEventListener('change', () => {
      this.scrubbing = false;
    });
    this.play.addEventListener('click', () => a.toggle());
    this.loopBtn.append(icon('loop'));
    this.loopBtn.addEventListener('click', () =>
      a.setLoop(this.loopBtn.getAttribute('aria-pressed') !== 'true'),
    );
    this.soundBtn.addEventListener('click', () => {
      if (this.soundBtn.getAttribute('aria-disabled') === 'true') return;
      a.setSound(this.soundBtn.getAttribute('aria-pressed') !== 'true');
    });
    this.vol.addEventListener('input', () => {
      this.vol.style.setProperty('--fill', `${this.vol.value}%`);
      a.setVolume(Number(this.vol.value));
    });
    this.trimReset.append(icon('refresh'), t('tr.trimReset'));
    this.trimReset.addEventListener('click', () => a.resetTrim());
    this.strip.append(this.sel, this.hStart, this.hEnd);
    this.wireHandle(this.hStart, 'start');
    this.wireHandle(this.hEnd, 'end');

    const track = el(
      'div',
      { class: 'track' },
      this.range,
      el('div', { class: 'trimrow' }, this.strip, this.trimReset),
    );
    this.controls.append(
      el(
        'div',
        { class: 'scrub' },
        this.play,
        this.now,
        track,
        this.total,
        this.loopBtn,
        this.soundBtn,
        this.vol,
      ),
    );
    this.root.append(this.controls, this.line);
  }

  /** Time under a pointer on the trim strip, clamped to the file. */
  private timeAt(clientX: number): number {
    const m = this.m;
    if (!m) return 0;
    const r = this.strip.getBoundingClientRect();
    const usable = Math.max(1, r.width - THUMB);
    const x = Math.min(usable, Math.max(0, clientX - r.left - THUMB / 2));
    return snapToFrame((x / usable) * m.duration, m.fps);
  }

  private wireHandle(h: HTMLElement, edge: 'start' | 'end'): void {
    h.addEventListener('pointerdown', (e) => {
      if (this.m?.locked) return;
      h.setPointerCapture(e.pointerId);
      h.dataset['drag'] = '1';
      e.preventDefault();
      h.focus();
    });
    h.addEventListener('pointermove', (e) => {
      if (h.dataset['drag'] !== '1') return;
      this.a.trim(edge, this.timeAt(e.clientX));
    });
    const end = (e: PointerEvent): void => {
      if (h.dataset['drag'] !== '1') return;
      delete h.dataset['drag'];
      if (h.hasPointerCapture(e.pointerId)) h.releasePointerCapture(e.pointerId);
    };
    h.addEventListener('pointerup', end);
    h.addEventListener('pointercancel', end);
    h.addEventListener('keydown', (e) => {
      const m = this.m;
      if (!m || m.locked) return;
      const step = e.shiftKey ? 1 : MIN_TRIM_FRAMES / Math.max(1, m.fps);
      const cur = edge === 'start' ? m.trimStart : m.trimEnd;
      let next: number | null = null;
      if (e.code === 'ArrowLeft' || e.code === 'ArrowDown') next = cur - step;
      else if (e.code === 'ArrowRight' || e.code === 'ArrowUp') next = cur + step;
      else if (e.code === 'Home') next = edge === 'start' ? 0 : m.trimStart;
      else if (e.code === 'End') next = edge === 'end' ? m.duration : m.trimEnd;
      if (next === null) return;
      e.preventDefault();
      this.a.trim(edge, snapToFrame(next, m.fps));
    });
  }

  private pct(time: number, duration: number): string {
    const p = duration > 0 ? Math.min(1, Math.max(0, time / duration)) : 0;
    return `calc(${p * 100}% + ${(0.5 - p) * THUMB}px)`;
  }

  /** Moves the keyboard to the trim (the "pick a range" link of a long file). */
  focusTrim(): void {
    this.hStart.focus({ preventScroll: false });
  }

  /** The playhead moved: only the slider and the clock change. */
  setTime(time: number): void {
    const m = this.m;
    if (!m || m.mode !== 'video') return;
    if (!this.scrubbing || document.activeElement !== this.range) {
      this.range.value = String(time);
      this.range.style.setProperty('--fill', `${m.duration > 0 ? (time / m.duration) * 100 : 0}%`);
    }
    const text = formatDuration(time);
    if (this.now.textContent !== text) this.now.textContent = text;
    this.range.setAttribute('aria-valuetext', `${text} / ${formatDuration(m.duration)}`);
  }

  setPlaying(playing: boolean): void {
    if (this.m) this.m.playing = playing;
    const label = playing ? t('tr.pause') : t('tr.play');
    this.play.replaceChildren(icon(playing ? 'pause' : 'play'));
    setAttr(this.play, 'aria-label', label);
    setAttr(this.play, 'title', label);
  }

  render(m: TransportModel): void {
    this.m = { ...m };
    const video = m.mode === 'video';
    this.controls.hidden = !video;
    this.line.hidden = m.mode !== 'text';
    this.root.hidden = m.mode === 'hidden';
    if (m.mode === 'text') this.line.textContent = m.text;
    if (!video) return;
    this.range.max = String(m.duration);
    this.range.step = String(1 / Math.max(1, m.fps));
    const dur = formatDuration(m.duration);
    this.total.textContent = dur;
    this.total.style.minWidth = `${dur.length}ch`;
    this.now.style.minWidth = `${dur.length}ch`;
    this.setPlaying(m.playing);
    this.setTime(m.time);
    setAttr(this.loopBtn, 'aria-pressed', m.loop);
    const sound = m.hasAudio ? (m.sound ? t('tr.soundOn') : t('tr.soundOff')) : t('tr.noSound');
    setAttr(this.soundBtn, 'aria-label', sound);
    setAttr(this.soundBtn, 'title', sound);
    setAttr(this.soundBtn, 'aria-pressed', m.hasAudio && m.sound);
    setAttr(this.soundBtn, 'aria-disabled', !m.hasAudio);
    this.soundBtn.replaceChildren(icon(m.hasAudio && m.sound ? 'sound' : 'mute'));
    // The volume slides in only for a file with sound; it stays reachable while sound is switched off.
    this.vol.toggleAttribute('data-on', m.hasAudio);
    this.vol.inert = !m.hasAudio;
    if (document.activeElement !== this.vol) this.vol.value = String(m.volume);
    this.vol.style.setProperty('--fill', `${m.volume}%`);
    // trim strip
    this.sel.style.left = this.pct(m.trimStart, m.duration);
    this.sel.style.right = `calc(100% - ${this.pct(m.trimEnd, m.duration)})`;
    this.hStart.style.left = this.pct(m.trimStart, m.duration);
    this.hEnd.style.left = this.pct(m.trimEnd, m.duration);
    for (const [h, v] of [
      [this.hStart, m.trimStart],
      [this.hEnd, m.trimEnd],
    ] as const) {
      setAttr(h, 'aria-valuemin', '0');
      setAttr(h, 'aria-valuemax', String(m.duration));
      setAttr(h, 'aria-valuenow', String(v));
      setAttr(h, 'aria-valuetext', formatDuration(v));
      setAttr(h, 'aria-disabled', m.locked);
    }
    this.strip.dataset['trimmed'] = String(m.trimmed);
    this.trimReset.hidden = !m.trimmed;
    this.trimReset.disabled = m.locked;
    this.range.disabled = false;
  }
}
