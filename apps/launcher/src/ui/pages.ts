import { t, type CopyKey } from '../copy';
import { privacyNote } from './privacy-note';
import type { Settings } from '../ipc';
import { rowState, toggleReaction } from '../model/settings-model';
import type { AppState } from '../model/state';
import { el } from './dom';
import { icon, type IconName } from './icons';

/** The converter, in its designed empty state only: nothing here pretends to convert. */
export class ConverterView {
  readonly root = el('div', { class: 'c-split only-stage' });

  constructor(back: () => void) {
    const toLibrary = el('button', { type: 'button', class: 'btn' }, t('conv.back'));
    toLibrary.prepend(icon('library'));
    toLibrary.addEventListener('click', back);
    const drop = el(
      'div',
      { class: 'drop disabled' },
      el('pre', { 'aria-hidden': 'true' }, '. : * + * : .\n: + # % # + :\n. : * + * : .'),
      el('h2', {}, t('conv.title')),
      el('p', {}, t('conv.body')),
      toLibrary,
    );
    const stage = el('section', { class: 'stage', 'aria-label': t('a11y.stage') }, drop);
    this.root.append(stage);
  }
}

export interface SettingsActions {
  change(patch: (s: Settings) => Settings): void;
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

const ROWS: Record<'window' | 'wallpapers' | 'privacy' | 'reactions', readonly Row[]> = {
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
  ],
};

/** The settings screen: only switches that do something. */
export class SettingsView {
  readonly root = el('main', { class: 'settings' });
  private readonly switches = new Map<string, { row: Row; sw: HTMLButtonElement }>();
  private current: Settings | null = null;

  constructor(private readonly actions: SettingsActions) {
    const col = el('div', { class: 'col' }, el('h1', {}, t('set.title')));
    col.append(this.section('s-win', t('set.window'), ROWS.window));
    col.append(this.section('s-wall', t('set.wallpapers'), ROWS.wallpapers));
    const priv = this.section('s-priv', t('set.privacy'), ROWS.privacy);
    priv.append(el('p', { class: 'mut' }, t('set.privacy.note')));
    col.append(priv);
    col.append(this.section('s-react', t('set.reactions'), ROWS.reactions));
    this.root.append(col);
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
        this.actions.change((s) => row.set(s, on));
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
    if (this.current === s.settings) return;
    this.current = s.settings;
    for (const { row, sw } of this.switches.values()) {
      sw.setAttribute('aria-checked', String(row.get(s.settings)));
    }
  }
}
