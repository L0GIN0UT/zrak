/**
 * The cards: one set of elements that is the grid in the grid view and the narrow strip in the
 * expanded one. One Tab stop; arrows move the focus in two dimensions, the selection changes only
 * on a press.
 */
import { t } from '../../copy';
import { countKinds, gridMove, type GridMove, type ThemeItem } from '../../model/library';
import { themeRunState } from '../../model/run-state';
import { effRuns, visibleItems, type AppState } from '../../model/state';
import { el, setText } from '../dom';
import { icon } from '../icons';
import { ThemeCard } from './card';
import { LiveCard } from './live-card';
import { Stills } from './stills';

export interface GridActions {
  /** A card was pressed (`byPointer`: with the mouse, not Enter or Space). */
  select(id: string, byPointer: boolean): void;
  expand(id: string): void;
  wallpaper(id: string): void;
  liveChanged(id: string | null): void;
  clearSearch(): void;
  addOwn(): void;
  stillReady(): void;
}

const MOVES: Readonly<Record<string, GridMove>> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
  Home: 'home',
  End: 'end',
  PageUp: 'page-up',
  PageDown: 'page-down',
};

export class ThemeGrid {
  readonly scroll = el('div', { class: 'gridscroll' });
  readonly stills: Stills;
  private readonly list = el('div', {
    class: 'grid',
    role: 'listbox',
    'aria-label': t('lib.themes'),
  });
  private readonly noResults = el('div', { class: 'empty', hidden: true });
  private readonly noResultsBody = el('p');
  private readonly mineEmpty = el('div', { class: 'empty', hidden: true });
  private readonly cards = new Map<string, ThemeCard>();
  private readonly live: LiveCard;
  private readonly seen = new Set<string>();
  private readonly observer: IntersectionObserver;
  private builtFor: readonly ThemeItem[] | null = null;
  private order: string[] = [];
  private state: AppState | null = null;
  private schemes: AppState['settings']['themeSchemes'] | null = null;
  private asleep = false;

  constructor(private readonly actions: GridActions) {
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const id = (e.target as HTMLElement).dataset['id'];
          if (!id) continue;
          if (e.isIntersecting) this.seen.add(id);
          else this.seen.delete(id);
        }
      },
      { root: this.scroll },
    );
    this.stills = new Stills({
      done: (id, url) => {
        this.cards.get(id)?.setStill(url);
        this.actions.stillReady();
      },
      busy: (id, on) => this.cards.get(id)?.setReading(on),
      onScreen: (id) => this.seen.has(id),
    });
    this.live = new LiveCard({
      allowed: (card) => this.liveAllowed(card),
      changed: (id) => this.actions.liveChanged(id),
    });
    this.buildEmpty();
    this.scroll.append(this.list, this.noResults, this.mineEmpty);
    this.wire();
  }

  private buildEmpty(): void {
    const art = (): HTMLElement =>
      el('pre', { 'aria-hidden': 'true' }, '  .:-=+*#\n  :      ?\n  #*+=-:. ');
    const reset = el(
      'button',
      { type: 'button', class: 'btn', title: t('lib.noResults.reset') },
      icon('close'),
      el('span', {}, t('lib.noResults.reset')),
    );
    reset.addEventListener('click', () => this.actions.clearSearch());
    this.noResults.append(art(), el('h2', {}, t('lib.noResults.title')), this.noResultsBody, reset);
    const add = el(
      'button',
      { type: 'button', class: 'btn', title: t('own.add') },
      icon('plus'),
      el('span', {}, t('own.add')),
    );
    add.addEventListener('click', () => this.actions.addOwn());
    this.mineEmpty.append(art(), el('h2', {}, t('lib.mine.empty')), add);
  }

  private wire(): void {
    this.scroll.addEventListener('keydown', (e) => this.onKey(e));
    this.scroll.addEventListener('pointerover', (e) => {
      if (e.pointerType === 'touch') return;
      const card = this.cardOf(e.target);
      if (card) this.live.over(card);
      else this.live.hide();
    });
    this.scroll.addEventListener('pointerleave', () => this.live.hide());
    this.scroll.addEventListener('scroll', () => this.live.hide());
    this.scroll.addEventListener('click', (e) => {
      const card = this.cardOf(e.target);
      if (!card) return;
      this.live.hide();
      this.actions.select(card.id, e.detail > 0);
    });
    this.scroll.addEventListener('dblclick', (e) => {
      const card = this.cardOf(e.target);
      if (card) this.actions.expand(card.id);
    });
    window.addEventListener('blur', () => this.live.hide());
  }

  private cardOf(target: EventTarget | null): ThemeCard | null {
    const node = (target as HTMLElement | null)?.closest<HTMLElement>('.card');
    return this.cards.get(node?.dataset['id'] ?? '') ?? null;
  }

  private liveAllowed(card: ThemeCard): boolean {
    const s = this.state;
    return (
      !!s &&
      s.tab === 'library' &&
      s.view === 'grid' &&
      !s.clean &&
      s.dialog === null &&
      s.selectedId !== card.id &&
      !card.missing &&
      !document.body.classList.contains('zdragging')
    );
  }

  private onKey(e: KeyboardEvent): void {
    const card = this.cardOf(e.target);
    if (!card || e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.code === 'Enter' && e.shiftKey) {
      e.preventDefault();
      if (!e.repeat) this.actions.wallpaper(card.id);
      return;
    }
    const move = MOVES[e.code];
    if (!move) return;
    e.preventDefault();
    this.live.hide();
    const at = this.order.indexOf(card.id);
    const next = gridMove(at, move, this.columns(), this.order.length, this.pageRows(card));
    const id = this.order[next];
    if (id !== undefined && id !== card.id) this.focus(id);
  }

  private columns(): number {
    const top = this.cards.get(this.order[0] ?? '')?.root.offsetTop;
    let n = 0;
    while (n < this.order.length && this.cards.get(this.order[n] ?? '')?.root.offsetTop === top)
      n++;
    return Math.max(1, n);
  }

  private pageRows(card: ThemeCard): number {
    const h = card.root.offsetHeight;
    return h > 0 ? Math.max(1, Math.floor(this.scroll.clientHeight / h)) : 1;
  }

  /** Focuses a card and makes it the grid's one Tab stop. */
  focus(id: string): void {
    const card = this.cards.get(id);
    if (!card) return;
    for (const [other, c] of this.cards) c.root.tabIndex = other === id ? 0 : -1;
    card.root.focus({ preventScroll: true });
    card.root.scrollIntoView({ block: 'nearest' });
  }

  /** The card that takes the focus from outside: the selected one, else the first shown. */
  focusCurrent(): void {
    const id = this.state?.selectedId;
    const to = id && this.order.includes(id) ? id : this.order[0];
    if (to !== undefined) this.focus(to);
  }

  get focusedId(): string | null {
    return this.cardOf(document.activeElement)?.id ?? null;
  }

  shows(id: string): boolean {
    return this.order.includes(id);
  }

  reveal(id: string): void {
    this.cards.get(id)?.root.scrollIntoView({ block: 'nearest' });
  }

  setReading(id: string, on: boolean): void {
    this.cards.get(id)?.setReading(on);
  }

  hideLive(): void {
    this.live.hide();
  }

  setPaused(paused: boolean): void {
    this.live.setPaused(paused);
    this.stills.setPaused(paused);
  }

  /** The window starts hidden: no stills are drawn until it is shown. */
  sleep(): void {
    this.asleep = true;
  }

  wake(): void {
    if (!this.asleep) return;
    this.asleep = false;
    if (this.state) this.stills.request(this.state.themes);
  }

  render(s: AppState): void {
    this.state = s;
    const recoloured = this.schemes !== s.settings.themeSchemes;
    if (recoloured) {
      this.schemes = s.settings.themeSchemes;
      this.stills.setSchemes(this.schemes);
      this.live.setSchemes(this.schemes);
    }
    if (this.builtFor !== s.themes) {
      this.builtFor = s.themes;
      this.sync(s.themes);
    } else if (recoloured && !this.asleep) {
      this.stills.request(s.themes);
    }
    const visible = visibleItems(s);
    this.order = visible.map((i) => i.id);
    const shown = new Set(this.order);
    const focused = this.focusedId; // moving a card in the list blurs it
    visible.forEach((item, i) => {
      const card = this.cards.get(item.id);
      if (card && this.list.children[i] !== card.root) {
        this.list.insertBefore(card.root, this.list.children[i] ?? null);
      }
    });
    const card = focused !== null && shown.has(focused) ? this.cards.get(focused) : undefined;
    if (card && card.root !== document.activeElement) card.root.focus({ preventScroll: true });
    const runs = effRuns(s);
    const stop =
      focused !== null && shown.has(focused)
        ? focused
        : s.selectedId !== null && shown.has(s.selectedId)
          ? s.selectedId
          : this.order[0];
    for (const [id, card] of this.cards) {
      card.root.hidden = !shown.has(id);
      card.root.tabIndex = id === stop ? 0 : -1;
      card.render({
        selected: id === s.selectedId,
        run: themeRunState(runs, id),
        monitors: s.monitors.length,
      });
    }
    const none = visible.length === 0;
    const mine = none && s.filter === 'own' && countKinds(s.themes).own === 0;
    this.list.hidden = none;
    this.mineEmpty.hidden = !mine;
    this.noResults.hidden = !none || mine || s.themes.length === 0;
    if (none && !mine) {
      setText(this.noResultsBody, t('lib.noResults.body', { query: s.query.trim() }));
    }
    if (this.live.id !== null && (s.peekId === null || !shown.has(this.live.id))) this.live.hide();
  }

  /** Keeps the cards that are still listed (their stills stay), adds new ones, drops gone ones. */
  private sync(items: readonly ThemeItem[]): void {
    const keep = new Set(items.map((i) => i.id));
    for (const [id, card] of this.cards) {
      if (keep.has(id)) continue;
      this.observer.unobserve(card.root);
      card.root.remove();
      this.cards.delete(id);
      this.seen.delete(id);
      this.stills.forget(id);
    }
    for (const item of items) {
      const old = this.cards.get(item.id);
      if (old) {
        old.setItem(item);
        continue;
      }
      const card = new ThemeCard(item);
      this.cards.set(item.id, card);
      this.list.append(card.root);
      this.observer.observe(card.root);
    }
    if (!this.asleep) this.stills.request(items);
  }
}
