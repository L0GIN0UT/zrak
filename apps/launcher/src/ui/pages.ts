import { currentLanguage, t, type CopyKey, type Lang } from '../copy';
import { Segmented } from './converter/controls';
import { privacyNote } from './privacy-note';
import type { Settings } from '../ipc';
import { rowState, toggleReaction } from '../model/settings-model';
import type { AppState } from '../model/state';
import { el } from './dom';
import { icon, type IconName } from './icons';
import { AboutSection, UpdatesRow, type AboutHost } from './about';

export interface SettingsActions {
  change(patch: (s: Settings) => Settings): void;
  /** Turns start with Windows on or off (the shell answers with the real state). */
  setAutostart(on: boolean): void;
  /** Stores the interface language; the page reloads to apply it. */
  setLanguage(lang: Lang): void;
  /** Updates and About: what the shell knows. */
  host: AboutHost;
}

interface Row {
  key: string;
  icon: IconName;
  label: string;
  hint?: string;
  note?: readonly [CopyKey, CopyKey];
  get(s: Settings): boolean;
  set(s: Settings, on: boolean): Settings;
  /** A switch that is not a plain setting: called with the new state instead of `set`. */
  action?(on: boolean): void;
}

const ROWS: Record<
  'window' | 'wallpapers' | 'power' | 'privacy' | 'reactions' | 'updates',
  readonly Row[]
> = {
  window: [
    {
      key: 'askClose',
      icon: 'close',
      label: t('set.askClose'),
      hint: t('set.askClose.hint'),
      get: (s) => s.askOnClose,
      set: (s, on) => ({ ...s, askOnClose: on }),
    },
  ],
  wallpapers: [
    {
      key: 'pause',
      icon: 'pause',
      label: t('set.pause'),
      hint: t('set.pause.hint'),
      get: (s) => s.pauseFullscreen,
      set: (s, on) => ({ ...s, pauseFullscreen: on }),
    },
  ],
  updates: [
    {
      key: 'checkUpdates',
      icon: 'refresh',
      label: t('set.updates.check'),
      hint: t('set.updates.check.hint'),
      get: (s) => s.checkUpdates,
      set: (s, on) => ({ ...s, checkUpdates: on }),
    },
  ],
  power: [
    {
      key: 'batteryFps',
      icon: 'battery',
      label: t('set.batteryFps'),
      hint: t('set.batteryFps.hint'),
      get: (s) => s.batteryFps30,
      set: (s, on) => ({ ...s, batteryFps30: on }),
    },
  ],
  privacy: [
    {
      key: 'typing',
      icon: 'keys',
      label: t('set.typing'),
      note: ['privacy.typing', 'privacy.typingFull'],
      get: (s) => rowState(s, 'typing').checked,
      set: (s, on) => (rowState(s, 'typing').checked === on ? s : toggleReaction(s, 'typing')),
    },
    {
      key: 'audio',
      icon: 'sound',
      label: t('set.audio'),
      note: ['privacy.audio', 'privacy.audioFull'],
      get: (s) => rowState(s, 'audio').checked,
      set: (s, on) => (rowState(s, 'audio').checked === on ? s : toggleReaction(s, 'audio')),
    },
  ],
  reactions: [
    {
      key: 'time',
      icon: 'clock',
      label: t('set.time'),
      get: (s) => rowState(s, 'time').checked,
      set: (s, on) => (rowState(s, 'time').checked === on ? s : toggleReaction(s, 'time')),
    },
    {
      key: 'load',
      icon: 'gauge',
      label: t('set.load'),
      note: ['privacy.clock', 'privacy.clockFull'],
      get: (s) => rowState(s, 'load').checked,
      set: (s, on) => (rowState(s, 'load').checked === on ? s : toggleReaction(s, 'load')),
    },
    {
      key: 'battery',
      icon: 'battery',
      label: t('set.battery'),
      note: ['privacy.battery', 'privacy.batteryFull'],
      get: (s) => rowState(s, 'battery').checked,
      set: (s, on) => (rowState(s, 'battery').checked === on ? s : toggleReaction(s, 'battery')),
    },
    {
      key: 'focus',
      icon: 'window',
      label: t('set.focus'),
      note: ['privacy.focus', 'privacy.focusFull'],
      get: (s) => rowState(s, 'focus').checked,
      set: (s, on) => (rowState(s, 'focus').checked === on ? s : toggleReaction(s, 'focus')),
    },
  ],
};

/** The settings screen: only switches that do something. */
export class SettingsView {
  readonly root = el('main', { class: 'settings' });
  private readonly switches = new Map<string, { row: Row; sw: HTMLButtonElement }>();
  private current: Settings | null = null;

  constructor(private readonly actions: SettingsActions) {
    this.updates = new UpdatesRow(actions.host);
    this.about = new AboutSection(actions.host);
    const col = el('div', { class: 'col' }, el('h1', {}, t('set.title')));
    const autostart: Row = {
      key: 'autostart',
      icon: 'play',
      label: t('set.autostart'),
      hint: t('set.autostart.hint'),
      get: () => this.autostartOn,
      set: (s) => s,
      action: (on) => this.actions.setAutostart(on),
    };
    col.append(this.languageSection());
    col.append(this.section('s-start', t('set.start'), [autostart]));
    col.append(this.section('s-win', t('set.window'), ROWS.window));
    col.append(this.section('s-wall', t('set.wallpapers'), ROWS.wallpapers));
    col.append(this.perfSection());
    col.append(this.powerSection());
    const priv = this.section('s-priv', t('set.privacy'), ROWS.privacy);
    priv.append(el('p', { class: 'mut' }, t('set.privacy.note')));
    col.append(priv);
    col.append(this.section('s-react', t('set.reactions'), ROWS.reactions));
    const updates = this.section('s-upd', t('set.updates'), ROWS.updates);
    updates.append(this.updates.root);
    col.append(updates);
    col.append(this.about.root);
    this.root.append(col);
  }

  private readonly updates: UpdatesRow;
  private readonly about: AboutSection;
  private loaded = false;

  private readonly language = new Segmented<Lang>(
    [
      { value: 'ru', label: t('set.language.ru') },
      { value: 'en', label: t('set.language.en') },
    ],
    t('set.language'),
    (v) => this.actions.setLanguage(v),
  );

  private languageSection(): HTMLElement {
    return el(
      'section',
      { 'aria-labelledby': 's-lang' },
      el('h2', { id: 's-lang' }, t('set.language')),
      el(
        'div',
        { class: 'row' },
        icon('monitor'),
        el('div', { class: 'lbl' }, el('span', {}, t('set.language.hint'))),
        this.language.root,
      ),
    );
  }

  private autostartOn = false;

  /** The real start-with-Windows state, read by the shell from the registry. */
  setAutostart(on: boolean): void {
    this.autostartOn = on;
    this.switches.get('autostart')?.sw.setAttribute('aria-checked', String(on));
  }

  private readonly batteryStop = new Segmented<number>(
    [
      { value: 0, label: t('set.batteryStop.off') },
      { value: 10, label: '10 %' },
      { value: 20, label: '20 %' },
      { value: 30, label: '30 %' },
    ],
    t('set.batteryStop'),
    (v) => this.actions.change((s) => ({ ...s, batteryStopBelow: v })),
  );

  private powerSection(): HTMLElement {
    const section = this.section('s-power', t('set.power'), ROWS.power);
    section.append(
      el(
        'div',
        { class: 'row' },
        icon('pause'),
        el(
          'div',
          { class: 'lbl' },
          el('span', {}, t('set.batteryStop')),
          el('small', {}, t('set.batteryStop.hint')),
        ),
        this.batteryStop.root,
      ),
    );
    return section;
  }

  private readonly fps = new Segmented<number>(
    [
      { value: 0, label: t('set.fps.display') },
      { value: 60, label: '60' },
      { value: 30, label: '30' },
    ],
    t('set.fps'),
    (v) => this.actions.change((s) => ({ ...s, frameRate: v as 0 | 30 | 60 })),
  );

  private perfSection(): HTMLElement {
    return el(
      'section',
      { 'aria-labelledby': 's-perf' },
      el('h2', { id: 's-perf' }, t('set.perf')),
      el(
        'div',
        { class: 'row' },
        icon('gauge'),
        el(
          'div',
          { class: 'lbl' },
          el('span', {}, t('set.fps')),
          el('small', {}, t('set.fps.hint')),
        ),
        this.fps.root,
      ),
    );
  }

  private section(id: string, title: string, rows: readonly Row[]): HTMLElement {
    const section = el('section', { 'aria-labelledby': id }, el('h2', { id }, title));
    for (const row of rows) {
      const sw = el('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': 'false',
        'aria-label': row.label,
      });
      sw.addEventListener('click', () => {
        const on = sw.getAttribute('aria-checked') !== 'true';
        if (row.action) row.action(on);
        else this.actions.change((s) => row.set(s, on));
      });
      this.switches.set(row.key, { row, sw });
      section.append(
        el(
          'div',
          { class: 'row' },
          icon(row.icon),
          el(
            'div',
            { class: 'lbl' },
            el('span', {}, row.label),
            row.hint ? el('small', {}, row.hint) : null,
          ),
          sw,
        ),
      );
      if (row.note) section.append(privacyNote(row.note[0], row.note[1]));
    }
    return section;
  }

  render(s: AppState): void {
    if (s.tab === 'settings' && !this.loaded) {
      // What the shell knows about updates and the build: asked once, when the tab is first shown.
      this.loaded = true;
      void this.updates.load();
      void this.about.load();
    }
    if (this.current === s.settings) return;
    this.current = s.settings;
    this.language.set(currentLanguage());
    this.fps.set(s.settings.frameRate);
    this.batteryStop.set(s.settings.batteryStopBelow);
    for (const { row, sw } of this.switches.values()) {
      sw.setAttribute('aria-checked', String(row.get(s.settings)));
    }
  }
}
