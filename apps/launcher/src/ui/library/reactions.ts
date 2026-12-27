/**
 * "Reactions of this theme": one row per reaction the theme declares, its switch, what it does,
 * the privacy line behind "i", and the sound sensitivity while sound is on.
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
import { el, setAttr, setText } from '../dom';
import { icon, type IconName } from '../icons';
import { privacyNote } from '../privacy-note';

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

const SPECS: Readonly<Record<ThemeReactionId, Spec>> = {
  pointer: { row: 'cursor', icon: 'cursor', label: 'drawer.cursor', note: null },
  click: { row: 'clicks', icon: 'click', label: 'drawer.clicks', note: null },
  audio: {
    row: 'audio',
    icon: 'sound',
    label: 'drawer.audio',
    note: ['privacy.audio', 'privacy.audioFull'],
  },
  typing: {
    row: 'typing',
    icon: 'keys',
    label: 'drawer.typing',
    note: ['privacy.typing', 'privacy.typingFull'],
  },
  time: {
    row: 'time',
    icon: 'clock',
    label: 'drawer.time',
    note: ['privacy.time', 'privacy.timeFull'],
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

export class ReactionsSection {
  readonly root = el('section', { class: 'sec reactions' });
  private readonly count = el('span', { class: 'num' });
  private readonly mainOff = el('div', { class: 'collapse' });
  private readonly mainOffText = el('span');
  private mainOffRow: ReactionRow | null = null;
  private readonly rows = new Map<ThemeReactionId, Row>();
  private readonly sensRange = el('input', { id: 'sens', type: 'range', min: '0', max: '100' });
  private readonly sensNumber = el('input', {
    type: 'number',
    min: '0',
    max: '100',
    'aria-label': t('drawer.sensitivity.number'),
  });
  private readonly sensWrap = el('div', { class: 'collapse' });
  private openNote: ThemeReactionId | null = null;
  private themeId: string | null = null;

  /** `tail` sits at the end of the section (the links of an own file). */
  constructor(
    private readonly actions: ReactionsActions,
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
      el('header', {}, el('h2', {}, t('drawer.label')), this.count),
      this.mainOff,
      ...REACTION_ORDER.map((id) => this.build(id)),
      tail,
    );
  }

  private build(id: ThemeReactionId): HTMLElement {
    const spec = SPECS[id];
    const label = t(spec.label);
    const sw = el('button', {
      type: 'button',
      role: 'switch',
      'aria-checked': 'false',
      'aria-label': label,
    });
    sw.addEventListener('click', () => {
      if (sw.getAttribute('aria-disabled') !== 'true') this.actions.toggleReaction(spec.row);
    });
    const hint = el('small', {});
    const link = el(
      'button',
      { type: 'button', class: 'link', hidden: true },
      t('drawer.settingsLink'),
    );
    link.addEventListener('click', () => this.actions.openSettings());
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
      button.addEventListener('click', () => this.toggleNote(id));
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
    if (id === 'audio') group.append(this.sensWrap);
    this.rows.set(id, { group, line, sw, hint, link, why, note });
    return group;
  }

  private toggleNote(id: ThemeReactionId): void {
    this.openNote = this.openNote === id ? null : id;
    this.paintNotes();
  }

  private paintNotes(): void {
    for (const [id, row] of this.rows) {
      const open = this.openNote === id;
      row.why?.setAttribute('aria-expanded', String(open));
      if (!row.note) continue;
      row.note.toggleAttribute('data-open', open);
      row.note.inert = !open;
    }
  }

  render(s: AppState): void {
    const item = selectedItem(s);
    const declared = declaredReactions(item);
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
      const own = item ? reactionText(item.id, id) : null;
      const text = st.disabled ? t('drawer.offInSettings') : (own ?? '');
      setText(row.hint, text);
      row.hint.hidden = text === '';
      row.link.hidden = !st.disabled;
    }
    setText(this.count, declared.length > 0 ? t('rx.count', { on, all: declared.length }) : '');
    this.renderMainOff(s, item);
    const v = reactionsFor(s.settings, s.selectedId).audioSensitivity;
    if (document.activeElement !== this.sensRange) this.sensRange.value = String(v);
    if (document.activeElement !== this.sensNumber) this.sensNumber.value = String(v);
    this.sensRange.style.setProperty('--fill', `${v}%`);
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
