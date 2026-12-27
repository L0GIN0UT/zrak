/**
 * The reactions of the selected theme. A theme: one row per reaction it declares, its switch and
 * what it does. An own photo or video: the six ready reactions as switches over its links. Both:
 * the privacy line behind "i" and the sound sensitivity while sound is on.
 */
import { MAIN_REACTION, reactionText, t, type CopyKey, type ThemeReactionId } from '../../copy';
import { REACTION_ORDER, declaredReactions, type ThemeItem } from '../../model/library';
import {
  reactionActive,
  reactionsFor,
  rowState,
  type ReactionRow,
} from '../../model/settings-model';
import { selectedItem, type AppState } from '../../model/state';
import {
  SWITCH_IDS,
  canSwitchOn,
  readSwitches,
  setSwitch,
  switchCount,
  switchRow,
  type SwitchId,
} from '../../model/switches';
import { el, setAttr, setText } from '../dom';
import { icon, type IconName } from '../icons';
import { privacyNote } from '../privacy-note';
import type { OwnActions } from './own-settings';

export interface ReactionsActions {
  toggleReaction(row: ReactionRow): void;
  setSensitivity(value: number): void;
  openSettings(): void;
}

interface Spec {
  row: ReactionRow;
  icon: IconName;
  label: CopyKey;
  note: readonly [CopyKey, CopyKey] | null;
}

const AUDIO_NOTE = ['privacy.audio', 'privacy.audioFull'] as const;
const TYPING_NOTE = ['privacy.typing', 'privacy.typingFull'] as const;
const TIME_NOTE = ['privacy.time', 'privacy.timeFull'] as const;

const SWITCH_SPECS: Readonly<Record<SwitchId, Omit<Spec, 'row'>>> = {
  cursor: { icon: 'cursor', label: 'rs.cursor', note: null },
  click: { icon: 'click', label: 'rs.click', note: null },
  bass: { icon: 'sound', label: 'rs.bass', note: AUDIO_NOTE },
  treble: { icon: 'sound', label: 'rs.treble', note: AUDIO_NOTE },
  typing: { icon: 'keys', label: 'rs.typing', note: TYPING_NOTE },
  night: { icon: 'clock', label: 'rs.night', note: TIME_NOTE },
};

const SPECS: Readonly<Record<ThemeReactionId, Spec>> = {
  pointer: { row: 'cursor', icon: 'cursor', label: 'drawer.cursor', note: null },
  click: { row: 'clicks', icon: 'click', label: 'drawer.clicks', note: null },
  audio: {
    row: 'audio',
    icon: 'sound',
    label: 'drawer.audio',
    note: AUDIO_NOTE,
  },
  typing: {
    row: 'typing',
    icon: 'keys',
    label: 'drawer.typing',
    note: TYPING_NOTE,
  },
  time: {
    row: 'time',
    icon: 'clock',
    label: 'drawer.time',
    note: TIME_NOTE,
  },
  load: {
    row: 'load',
    icon: 'gauge',
    label: 'drawer.load',
    note: ['privacy.load', 'privacy.loadFull'],
  },
};

interface Row {
  group: HTMLElement;
  line: HTMLElement;
  sw: HTMLButtonElement;
  hint: HTMLElement;
  link: HTMLButtonElement;
  why: HTMLButtonElement | null;
  note: HTMLElement | null;
}

interface SwitchRow extends Row {
  /** "Off in Settings — turn on", while the input of the switch is off. */
  off: HTMLElement;
}

type RowKey = ThemeReactionId | `switch-${SwitchId}`;

export class ReactionsSection {
  readonly root = el('section', { class: 'sec reactions' });
  private readonly count = el('span', { class: 'num' });
  private readonly title = el('h2', {}, t('drawer.label'));
  private readonly mainOff = el('div', { class: 'collapse' });
  private readonly mainOffText = el('span');
  private mainOffRow: ReactionRow | null = null;
  private readonly rows = new Map<ThemeReactionId, Row>();
  private readonly switches = new Map<SwitchId, SwitchRow>();
  private readonly sensRange = el('input', { id: 'sens', type: 'range', min: '0', max: '100' });
  private readonly sensNumber = el('input', {
    type: 'number',
    min: '0',
    max: '100',
    'aria-label': t('drawer.sensitivity.number'),
  });
  private readonly sensWrap = el('div', { class: 'collapse' });
  private openNote: RowKey | null = null;
  private state: AppState | null = null;
  private themeId: string | null = null;

  /** `tail` sits at the end of the section (strength and links of an own file). */
  constructor(
    private readonly actions: ReactionsActions & Pick<OwnActions, 'setOwnLinks'>,
    tail: HTMLElement,
  ) {
    const link = el('button', { type: 'button', class: 'link' }, t('main.enable'));
    link.addEventListener('click', () => {
      if (this.mainOffRow) this.actions.toggleReaction(this.mainOffRow);
    });
    this.mainOff.append(el('div', { class: 'collapse-in note-line' }, this.mainOffText, ' ', link));
    this.sensWrap.append(
      el(
        'div',
        { class: 'collapse-in' },
        el(
          'div',
          { class: 'param indent' },
          el('label', { for: 'sens' }, t('drawer.sensitivity')),
          this.sensRange,
          this.sensNumber,
        ),
      ),
    );
    this.sensRange.addEventListener('input', () =>
      this.actions.setSensitivity(Number(this.sensRange.value)),
    );
    this.sensNumber.addEventListener('input', () => {
      if (this.sensNumber.value !== '') this.actions.setSensitivity(Number(this.sensNumber.value));
    });
    this.root.append(
      el('header', {}, this.title, this.count),
      this.mainOff,
      ...REACTION_ORDER.map((id) => this.build(id)),
      ...SWITCH_IDS.map((id) => this.buildSwitch(id)),
      tail,
    );
  }

  /** The shape both kinds of row share: icon, label and hint, "i" with its line, the switch. */
  private buildRow(
    key: RowKey,
    spec: Omit<Spec, 'row'>,
    linkText: CopyKey,
    onSwitch: () => void,
    onLink: () => void,
  ): Row {
    const label = t(spec.label);
    const sw = el('button', {
      type: 'button',
      role: 'switch',
      'aria-checked': 'false',
      'aria-label': label,
    });
    sw.addEventListener('click', () => {
      if (sw.getAttribute('aria-disabled') !== 'true') onSwitch();
    });
    const hint = el('small', {});
    const link = el('button', { type: 'button', class: 'link', hidden: true }, t(linkText));
    link.addEventListener('click', onLink);
    const line = el(
      'div',
      { class: 'row' },
      icon(spec.icon),
      el('div', { class: 'lbl' }, el('span', {}, label), hint, link),
    );
    const group = el('div', { class: 'rgroup' }, line);
    let why: HTMLButtonElement | null = null;
    let note: HTMLElement | null = null;
    if (spec.note) {
      const button = el('button', {
        type: 'button',
        class: 'x why',
        'aria-expanded': 'false',
        'aria-label': t('rx.why', { name: label }),
        title: t(spec.note[0]),
      });
      button.append(icon('info'));
      button.addEventListener('click', () => this.toggleNote(key));
      line.append(button);
      why = button;
      note = el(
        'div',
        { class: 'collapse' },
        el('div', { class: 'collapse-in' }, privacyNote(spec.note[0], spec.note[1])),
      );
      note.inert = true;
      group.append(note);
    }
    line.append(sw);
    return { group, line, sw, hint, link, why, note };
  }

  private build(id: ThemeReactionId): HTMLElement {
    const spec = SPECS[id];
    const row = this.buildRow(
      id,
      spec,
      'drawer.settingsLink',
      () => this.actions.toggleReaction(spec.row),
      () => this.actions.openSettings(),
    );
    if (id === 'audio') row.group.append(this.sensWrap);
    this.rows.set(id, row);
    return row.group;
  }

  private buildSwitch(id: SwitchId): HTMLElement {
    const enable = (): void => this.actions.toggleReaction(switchRow(id));
    const row = this.buildRow(
      `switch-${id}`,
      SWITCH_SPECS[id],
      'main.enable',
      () => this.flip(id),
      enable,
    );
    row.hint.hidden = true;
    const button = el('button', { type: 'button', class: 'link' }, t('main.enable'));
    button.addEventListener('click', enable);
    const off = el(
      'div',
      { class: 'collapse' },
      el(
        'div',
        { class: 'collapse-in' },
        el('p', { class: 'hint row-off' }, t('drawer.offInSettings'), ' · ', button),
      ),
    );
    off.inert = true;
    row.line.after(off);
    this.switches.set(id, { ...row, off });
    return row.group;
  }

  /** A switch of an own file: its links come or go; switching on also switches its input on. */
  private flip(id: SwitchId): void {
    const s = this.state;
    const item = s ? selectedItem(s) : null;
    if (!s || !item?.own) return;
    const links = item.own.links;
    const on = !readSwitches(links).on[id];
    if (on && !canSwitchOn(links, id)) return;
    const row = switchRow(id);
    const inputOff = !rowState(s.settings, row, item.id).checked;
    this.actions.setOwnLinks(item.id, setSwitch(links, id, on));
    if (on && inputOff) this.actions.toggleReaction(row);
  }

  private toggleNote(key: RowKey): void {
    this.openNote = this.openNote === key ? null : key;
    this.paintNotes();
  }

  private paintNotes(): void {
    const all: [RowKey, Row][] = [
      ...this.rows,
      ...[...this.switches].map(([id, row]): [RowKey, Row] => [`switch-${id}`, row]),
    ];
    for (const [key, row] of all) {
      const open = this.openNote === key;
      row.why?.setAttribute('aria-expanded', String(open));
      if (!row.note) continue;
      row.note.toggleAttribute('data-open', open);
      row.note.inert = !open;
    }
  }

  render(s: AppState): void {
    this.state = s;
    const item = selectedItem(s);
    // A code theme declares its reactions like a built-in one: it has no links.
    const own = item?.own?.code === undefined ? item?.own : undefined;
    const declared = own ? [] : declaredReactions(item);
    this.root.hidden = item === null || (declared.length === 0 && item.own === undefined);
    if (s.selectedId !== this.themeId) {
      this.themeId = s.selectedId;
      this.openNote = null;
      this.paintNotes();
    }
    let on = 0;
    for (const [id, row] of this.rows) {
      const shown = declared.includes(id);
      row.group.hidden = !shown;
      if (!shown) continue;
      const key = SPECS[id].row;
      const st = rowState(s.settings, key, s.selectedId);
      if (reactionActive(s.settings, id, s.selectedId ?? '')) on++;
      setAttr(row.sw, 'aria-checked', st.checked);
      setAttr(row.sw, 'aria-disabled', st.disabled);
      row.line.classList.toggle('na', st.disabled);
      const theme = item ? reactionText(item.id, id) : null;
      const text = st.disabled ? t('drawer.offInSettings') : (theme ?? '');
      setText(row.hint, text);
      row.hint.hidden = text === '';
      row.link.hidden = !st.disabled;
    }
    const view = own ? readSwitches(own.links) : null;
    for (const [id, row] of this.switches) {
      row.group.hidden = !own;
      if (!own || !view || !item) continue;
      setAttr(row.sw, 'aria-checked', view.on[id]);
      const full = !view.on[id] && !canSwitchOn(own.links, id);
      setAttr(row.sw, 'aria-disabled', full);
      row.sw.title = full ? t('lk.add.disabled') : '';
      const off = !rowState(s.settings, switchRow(id), item.id).checked;
      row.off.toggleAttribute('data-open', off);
      row.off.inert = !off;
    }
    setText(this.title, t(own ? 'rs.title' : 'drawer.label'));
    if (own)
      setText(this.count, t('rx.count', { on: switchCount(own.links), all: SWITCH_IDS.length }));
    else {
      setText(this.count, declared.length > 0 ? t('rx.count', { on, all: declared.length }) : '');
    }
    this.renderMainOff(s, item);
    const v = reactionsFor(s.settings, s.selectedId).audioSensitivity;
    if (document.activeElement !== this.sensRange) this.sensRange.value = String(v);
    if (document.activeElement !== this.sensNumber) this.sensNumber.value = String(v);
    this.sensRange.style.setProperty('--fill', `${v}%`);
    // Under the first sound row of whichever kind of theme is on show.
    const home = own ? this.switches.get('bass')?.group : this.rows.get('audio')?.group;
    if (home && this.sensWrap.parentElement !== home) home.append(this.sensWrap);
    const sens = rowState(s.settings, 'audio', s.selectedId).checked;
    this.sensWrap.toggleAttribute('data-open', sens);
    this.sensWrap.inert = !sens;
  }

  /** A theme built around sound or typing says so when that reaction is off. */
  private renderMainOff(s: AppState, item: ThemeItem | null): void {
    const main = item ? MAIN_REACTION[item.id] : undefined;
    const row: ReactionRow = main === 'audio' ? 'audio' : 'typing';
    const off =
      main !== undefined &&
      item !== null &&
      item.reacts.includes(main) &&
      !rowState(s.settings, row, item.id).checked;
    this.mainOff.toggleAttribute('data-open', off);
    this.mainOff.inert = !off;
    if (!off) return;
    this.mainOffRow = row;
    setText(this.mainOffText, t(main === 'audio' ? 'main.off.audio' : 'main.off.typing'));
  }
}
