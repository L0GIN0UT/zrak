import { currentLanguage, t, type CopyKey, type Lang } from '../copy';
import { Segmented } from './converter/controls';
import { privacyNote } from './privacy-note';
import type { Settings } from '../ipc';
import { rowState, toggleReaction } from '../model/settings-model';
import type { AppState } from '../model/state';
import { el, setText } from './dom';
import { icon, type IconName } from './icons';
import type { StartupModel } from '../model/startup';
import { settingRow, switchButton } from './rows';
import { LaunchControls } from './startup-controls';
import type { LockScreenModel } from '../model/lockscreen';
import { reducedMotion } from './motion';
import { AboutSection, UpdatesRow, type AboutHost } from './about';
import { CursorSettings, type CursorSettingsActions } from './cursor-settings';

export interface SettingsActions extends CursorSettingsActions {
  dismissNotice(): void;
  change(patch: (s: Settings) => Settings): void;
  /** Start with Windows and early start: the model that talks to the shell. */
  startup: StartupModel;
  /** The lock screen: what it shows, putting the previous picture back, and a theme's name. */
  lock: LockScreenModel;
  restoreLock(): void;
  /** The theme's display name; null when the theme is no longer in the library. */
  themeName(id: string): string | null;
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
    this.cursors = new CursorSettings(actions);
    this.launch = new LaunchControls({
      startup: actions.startup,
      changeAccent: (v) => actions.change((s) => ({ ...s, systemAccent: v })),
      changeSelection: (on) => actions.change((s) => ({ ...s, systemSelection: on })),
      changeFrameRate: (v) => actions.change((s) => ({ ...s, frameRate: v })),
    });
    const col = el('div', { class: 'col' }, el('h1', {}, t('set.title')));
    col.append(this.languageSection());
    col.append(
      el(
        'section',
        { 'aria-labelledby': 's-start' },
        el('h2', { id: 's-start' }, t('set.start')),
        this.launch.autostart.root,
        this.launch.fast.root,
      ),
    );
    col.append(this.section('s-win', t('set.window'), ROWS.window));
    const wall = this.section('s-wall', t('set.wallpapers'), ROWS.wallpapers);
    wall.append(this.launch.accent.root, this.launch.selection.root, this.lockRow());
    col.append(wall, this.cursors.root);
    col.append(this.perfSection());
    col.append(this.powerSection());
    const priv = this.section('s-priv', t('set.privacy'), ROWS.privacy);
    priv.append(el('p', { class: 'mut' }, t('set.privacy.note')));
    col.append(priv);
    col.append(this.section('s-react', t('set.reactions'), ROWS.reactions));
    const updates = this.section('s-upd', t('set.updates'), ROWS.updates);
    updates.append(this.updates.root);
    this.updatesTitle = updates.querySelector('h2');
    col.append(updates);
    col.append(this.about.root);
    this.root.append(col, this.buildAlert());
  }

  private readonly launch: LaunchControls;
  private readonly cursors: CursorSettings;
  private readonly alert = el('div', { class: 'alert float', role: 'alert' });
  private readonly alertText = el('b');

  /** The notice of the app, on this page too (the library shows it over its preview). */
  private buildAlert(): HTMLElement {
    const close = el('button', {
      type: 'button',
      class: 'x',
      'aria-label': t('common.dismiss'),
      title: t('common.dismiss'),
    });
    close.append(icon('close'));
    close.addEventListener('click', () => this.actions.dismissNotice());
    this.alert.append(icon('alert'), el('div', { class: 'msg' }, this.alertText), close);
    this.alert.inert = true;
    return this.alert;
  }

  private renderAlert(s: AppState): void {
    const shown = s.notice !== null;
    this.alert.toggleAttribute('data-open', shown);
    this.alert.inert = !shown;
    this.alert.setAttribute('role', s.noticeDone ? 'status' : 'alert');
    // The old text stays while the banner fades out.
    if (s.notice !== null) setText(this.alertText, s.notice);
  }
  private updatesTitle: HTMLElement | null = null;
  private readonly updateMark = icon('alert');

  /**
   * A check found a newer version (or none): the Updates heading carries the same warning mark as
   * the Settings tab, and the row shows what the shell knows now.
   */
  setUpdate(version: string | null): void {
    if (version === null) this.updateMark.remove();
    else {
      this.updateMark.classList.add('h-alert');
      this.updatesTitle?.append(this.updateMark);
    }
    void this.updates.load();
  }

  /** Brings the Updates section into view (the page is already shown); the scroll flows. */
  scrollToUpdates(): void {
    const section = this.updatesTitle?.closest('section');
    if (!section) return;
    // After this frame: the tab has just become visible and has no layout yet.
    requestAnimationFrame(() =>
      section.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' }),
    );
  }

  private readonly lockHint = el('small', {});
  private readonly lockRestore = el(
    'button',
    { type: 'button', class: 'btn', disabled: true },
    t('set.lock.restore'),
  );

  /** The lock screen: which theme's frame it shows, and the way back to the previous picture. */
  private lockRow(): HTMLElement {
    const row = settingRow({ icon: 'lock', label: t('set.lock'), control: this.lockRestore });
    row.lbl.append(this.lockHint);
    this.lockRestore.addEventListener('click', () => this.actions.restoreLock());
    const paint = (): void => {
      const s = this.actions.lock.state;
      const name = s.themeId === null ? null : this.actions.themeName(s.themeId);
      setText(
        this.lockHint,
        s.themeId === null
          ? t('set.lock.none')
          : name === null
            ? t('set.lock.gone')
            : t('set.lock.ours', { name }),
      );
      this.lockRestore.disabled = !s.canRestore || s.busy;
    };
    this.actions.lock.subscribe(paint);
    paint();
    return row.root;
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
      settingRow({
        icon: 'monitor',
        label: t('set.language.hint'),
        control: this.language.root,
      }).root,
    );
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
      settingRow({
        icon: 'pause',
        label: t('set.batteryStop'),
        hint: t('set.batteryStop.hint'),
        control: this.batteryStop.root,
        stack: true,
      }).root,
    );
    return section;
  }

  private perfSection(): HTMLElement {
    return el(
      'section',
      { 'aria-labelledby': 's-perf' },
      el('h2', { id: 's-perf' }, t('set.perf')),
      this.launch.fps.root,
    );
  }

  private section(id: string, title: string, rows: readonly Row[]): HTMLElement {
    const section = el('section', { 'aria-labelledby': id }, el('h2', { id }, title));
    for (const row of rows) {
      const sw = switchButton(row.label);
      sw.addEventListener('click', () => {
        const on = sw.getAttribute('aria-checked') !== 'true';
        this.actions.change((s) => row.set(s, on));
      });
      this.switches.set(row.key, { row, sw });
      section.append(
        settingRow({ icon: row.icon, label: row.label, hint: row.hint, control: sw }).root,
      );
      if (row.note) section.append(privacyNote(row.note[0], row.note[1]));
    }
    return section;
  }

  render(s: AppState): void {
    this.renderAlert(s);
    if (s.tab === 'settings') this.cursors.show();
    if (s.tab === 'settings' && !this.loaded) {
      // What the shell knows about updates and the build: asked once, when the tab is first shown.
      this.loaded = true;
      void this.updates.load();
      void this.about.load();
    }
    if (this.current === s.settings) return;
    this.current = s.settings;
    this.language.set(currentLanguage());
    this.launch.renderSettings(s.settings);
    this.cursors.render(s.settings.cursors);
    this.batteryStop.set(s.settings.batteryStopBelow);
    for (const { row, sw } of this.switches.values()) {
      sw.setAttribute('aria-checked', String(row.get(s.settings)));
    }
  }
}
