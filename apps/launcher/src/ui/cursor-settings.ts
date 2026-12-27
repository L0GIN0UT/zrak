/** The "Cursors" section of Settings: the switch, the set chooser and the import of a set. */
import { t } from '../copy';
import type { CursorLibrary } from '../model/cursor-library';
import { CARD_ROLES, globalSet, type CursorChoice, type CursorSet } from '../model/cursors';
import { cursorCanvas, paintCursors } from './cursor-picture';
import { el, setAttr, setText } from './dom';
import { icon } from './icons';
import { duration, flipFrom, reducedMotion } from './motion';
import { settingRow, switchButton } from './rows';

export interface CursorSettingsActions {
  cursors: CursorLibrary;
  setCursors(choice: CursorChoice): void;
  /** Answers the id of the added set; null when nothing was added. */
  importCursors(): Promise<string | null>;
  removeCursors(id: string): void;
}

interface Card {
  root: HTMLElement;
  pick: HTMLButtonElement;
}

export function cursorSetName(set: CursorSet): string {
  return set.builtin ? t(`cur.set.${set.key}`) : set.name;
}

export class CursorSettings {
  private readonly enable = switchButton(t('cur.enable'));
  private readonly grid = el('div', {
    class: 'curgrid',
    role: 'radiogroup',
    'aria-label': t('cur.sets'),
  });
  private readonly importLabel = el('span', {}, t('cur.import'));
  private readonly importButton = el('button', { type: 'button', class: 'btn' });
  readonly root: HTMLElement;
  private readonly cards = new Map<string, Card>();
  private choice: CursorChoice | null = null;
  private shown = false;

  constructor(private readonly actions: CursorSettingsActions) {
    this.importButton.append(icon('upload'), this.importLabel);
    this.enable.addEventListener('click', () => {
      const choice = this.choice;
      if (!choice) return;
      this.actions.setCursors({ enabled: !choice.enabled, set: this.selected(choice) });
    });
    this.importButton.addEventListener('click', () => void this.import());
    this.root = el(
      'section',
      { class: 'cursors', 'aria-labelledby': 's-cursors' },
      el('h2', { id: 's-cursors' }, t('cur.title')),
      settingRow({
        icon: 'cursor',
        label: t('cur.enable'),
        hint: t('cur.enable.hint'),
        control: this.enable,
      }).root,
      this.grid,
      el('div', { class: 'curimport' }, this.importButton, el('small', {}, t('cur.import.hint'))),
    );
    actions.cursors.subscribe(() => this.paint());
  }

  /** The section is on screen: from now on the sets and their pictures are wanted. */
  show(): void {
    if (this.shown) return;
    this.shown = true;
    this.actions.cursors.show();
    this.paint();
  }

  render(choice: CursorChoice): void {
    this.choice = choice;
    this.paint();
  }

  private selected(choice: CursorChoice): string {
    const sets = this.actions.cursors.sets;
    return sets.length > 0 ? globalSet(choice, sets) : choice.set;
  }

  private async import(): Promise<void> {
    const id = await this.actions.importCursors();
    const card = id === null ? undefined : this.cards.get(id);
    if (id === null || !card) return;
    this.choose(id);
    card.pick.focus({ preventScroll: true });
    card.root.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'nearest' });
  }

  private paint(): void {
    const busy = this.actions.cursors.importing;
    setAttr(this.importButton, 'aria-busy', busy);
    setAttr(this.importButton, 'aria-disabled', busy);
    setText(this.importLabel, t(busy ? 'cur.importing' : 'cur.import'));
    const choice = this.choice;
    if (!choice) return;
    setAttr(this.enable, 'aria-checked', choice.enabled);
    this.grid.classList.toggle('quiet', !choice.enabled);
    if (!this.shown) return;
    const sets = this.actions.cursors.sets;
    for (const [id, card] of this.cards) {
      if (sets.some((s) => s.id === id)) continue;
      const held = card.root.contains(document.activeElement);
      this.cards.delete(id);
      this.leave(card.root);
      // The removed card had the focus: it goes to the next thing to do, not to the page.
      if (held) this.importButton.focus();
    }
    for (const set of sets) {
      if (!this.cards.has(set.id)) {
        const card = this.build(set);
        this.cards.set(set.id, card);
        this.grid.append(card.root);
      }
    }
    const selected = this.selected(choice);
    for (const [id, card] of this.cards) {
      const on = id === selected;
      setAttr(card.pick, 'aria-checked', on);
      card.pick.tabIndex = on ? 0 : -1;
    }
  }

  /** A removed card fades out, then the others slide into its place. */
  private leave(card: HTMLElement): void {
    const ms = duration('--t-exit', 120);
    const drop = (): void => {
      const boxes = [...this.cards.values()].map((c) => [c.root, c.root.getBoundingClientRect()]);
      card.remove();
      for (const [other, before] of boxes as [HTMLElement, DOMRect][]) flipFrom(other, before);
    };
    card.inert = true;
    if (ms === 0) drop();
    else
      card.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms, fill: 'forwards' }).onfinish =
        drop;
  }

  private choose(id: string): void {
    if (this.choice) this.actions.setCursors({ enabled: this.choice.enabled, set: id });
  }

  private onArrows(e: KeyboardEvent, id: string): void {
    const step =
      e.code === 'ArrowRight' || e.code === 'ArrowDown'
        ? 1
        : e.code === 'ArrowLeft' || e.code === 'ArrowUp'
          ? -1
          : 0;
    if (step === 0 || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    const ids = this.actions.cursors.sets.map((s) => s.id);
    const next = ids[(ids.indexOf(id) + step + ids.length) % ids.length];
    if (next === undefined) return;
    this.choose(next);
    this.cards.get(next)?.pick.focus();
  }

  private build(set: CursorSet): Card {
    const name = cursorSetName(set);
    const tile = el('span', { class: 'curtile' });
    const targets = CARD_ROLES.map((role) => [cursorCanvas(), role] as const);
    tile.append(...targets.map(([canvas]) => canvas));
    const pick = el(
      'button',
      { type: 'button', class: 'curpick', role: 'radio', 'aria-checked': 'false', tabindex: -1 },
      tile,
      el('span', { class: 'curname' }, el('b', { title: name }, name), icon('check')),
      el('small', {}, t(set.builtin ? 'cur.builtin' : 'cur.own')),
    );
    pick.addEventListener('click', () => this.choose(set.id));
    pick.addEventListener('keydown', (e) => this.onArrows(e, set.id));
    const top = el('div', { class: 'curtop' }, pick);
    const root = el('div', { class: 'curcard' }, top);
    if (!set.builtin) this.addRemoval(root, top, set.id, name);
    void paintCursors(this.actions.cursors, set.id, targets).then((ok) => {
      if (ok) tile.dataset['ready'] = '';
      else tile.hidden = true;
    });
    return { root, pick };
  }

  /** The bin of an imported set asks once, inside the card. */
  private addRemoval(card: HTMLElement, top: HTMLElement, id: string, name: string): void {
    const label = t('cur.remove', { name });
    const bin = el('button', {
      type: 'button',
      class: 'x currm',
      'aria-label': label,
      title: label,
      'aria-expanded': 'false',
    });
    bin.append(icon('trash'));
    const yes = el('button', { type: 'button', class: 'btn small warn' }, t('cur.remove.yes'));
    const no = el('button', { type: 'button', class: 'btn small' }, t('cur.remove.no'));
    const ask = el(
      'div',
      { class: 'collapse' },
      el(
        'div',
        { class: 'collapse-in' },
        el('div', { class: 'curask' }, el('span', {}, t('cur.remove.ask')), yes, no),
      ),
    );
    ask.inert = true;
    const open = (on: boolean): void => {
      ask.toggleAttribute('data-open', on);
      ask.inert = !on;
      bin.setAttribute('aria-expanded', String(on));
      if (on) no.focus({ preventScroll: true });
      else bin.focus({ preventScroll: true });
    };
    bin.addEventListener('click', () => open(!ask.hasAttribute('data-open')));
    no.addEventListener('click', () => open(false));
    yes.addEventListener('click', () => this.actions.removeCursors(id));
    ask.addEventListener('keydown', (e) => {
      if (e.code !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      open(false);
    });
    top.append(bin);
    card.append(ask);
  }
}
