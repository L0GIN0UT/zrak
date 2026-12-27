/** The library screen: the grid of themes, the stage of the expanded view and the right panel. */
import { t } from '../../copy';
import type { ThemeItem } from '../../model/library';
import { parseLibraryPlace, type LibraryPlace } from '../../model/library-view';
import { selectedItem, type AppState } from '../../model/state';
import type { ThemeView } from '../../theme-view';
import { el, setText } from '../dom';
import { icon } from '../icons';
import { ThemeGrid } from './grid';
import { LibraryPanel, type PanelActions } from './panel';
import { Preview, type PreviewActions } from './preview';
import { LibraryToolbar } from './toolbar';
import { ViewTransition, type Layout } from './transition';

export interface LibraryActions extends PanelActions, Omit<PreviewActions, 'reading' | 'opened'> {
  /** Own photos and videos. */
  addOwn(): void;
  undoRemoveOwn(id: string): void;
}

const CLEAN_REVEAL_MS = 2000;
/** How long "Removed: …" with its undo stays. */
const UNDO_MS = 8000;
const PLACE_NAME = 'zrak.library';

const layoutOf = (s: AppState): Layout => (s.clean ? 'clean' : s.view);

export class LibraryView {
  readonly root = el('div', { class: 'lib', 'data-view': 'grid' });
  private readonly toolbar: LibraryToolbar;
  private readonly grid: ThemeGrid;
  private readonly panel: LibraryPanel;
  private readonly preview: Preview;
  private readonly transition: ViewTransition;
  private readonly cards = el('section', { class: 'gridcol', 'aria-label': t('lib.themes') });
  private readonly gridButton = el('button', {
    type: 'button',
    class: 'btn small back',
    title: t('lib.grid.title'),
  });
  private readonly stageColumn = el('section', {
    class: 'stagecol',
    'aria-label': t('a11y.stage'),
  });
  private readonly stageBar = el('div', { class: 'stagebar' });
  private readonly stage = el('div', { class: 'stage' });
  private readonly stageName = el('h2');
  private readonly stageSize = el('span', { class: 'size num' });
  private readonly collapseButton = el('button', {
    type: 'button',
    class: 'btn small',
    title: t('preview.collapseTitle'),
  });
  private readonly cleanChip = el('button', {
    type: 'button',
    class: 'cleanchip',
    title: t('preview.cleanExitTitle'),
  });
  private readonly undoBar = el('div', { class: 'alert float undo', role: 'status' });
  private readonly undoText = el('b');
  private undoFor: { id: string; name: string } | null = null;
  private undoTimer = 0;
  private cleanTimer = 0;
  private gridScrollTop = 0;
  private state: AppState | null = null;

  constructor(
    private readonly actions: LibraryActions,
    private readonly names: (item: ThemeItem) => string,
  ) {
    this.toolbar = new LibraryToolbar(actions);
    this.grid = new ThemeGrid({
      select: (id, byPointer) => this.selectCard(id, byPointer),
      expand: (id) => {
        actions.dispatch({ type: 'select', id });
        actions.dispatch({ type: 'view', view: 'expanded' });
      },
      wallpaper: (id) => {
        actions.dispatch({ type: 'select', id });
        actions.runWallpaper();
      },
      liveChanged: (id) => actions.dispatch({ type: 'peek', id }),
      clearSearch: () => {
        actions.dispatch({ type: 'query', value: '' });
        this.toolbar.search.focus();
      },
      addOwn: () => actions.addOwn(),
      stillReady: () => {
        // A zone filled with this theme shows the still as soon as it exists.
        if (this.state) this.panel.zones.render(this.state);
      },
    });
    this.panel = new LibraryPanel(actions, {
      names,
      catalog: () =>
        (this.state?.themes ?? [])
          .filter((i) => i.own?.missing !== true)
          .map((i) => ({ id: i.id, name: names(i), thumb: this.grid.stills.url(i.id) })),
      sources: () => this.preview.themeView?.liveSources() ?? null,
    });
    this.preview = new Preview(
      {
        dispatch: (a) => actions.dispatch(a),
        runWindow: () => actions.runWindow(),
        runWallpaper: () => actions.runWallpaper(),
        relinkOwn: (id) => actions.relinkOwn(id),
        removeOwn: (id) => actions.removeOwn(id),
        themeError: (err) => actions.themeError(err),
        reading: (id, on) => this.grid.setReading(id, on),
        opened: (id, kind) => this.panel.setOwnKind(id, kind),
      },
      names,
    );
    this.buildCards();
    this.buildStage();
    this.buildUndo();
    this.root.append(this.cards, this.stageColumn, this.panel.root, this.undoBar, this.cleanChip);
    this.transition = new ViewTransition({
      picture: this.preview.root,
      rest: this.panel.rest,
      cards: this.cards,
      stageColumn: this.stageColumn,
      stageBar: this.stageBar,
      panels: () => {
        const status = document.querySelector<HTMLElement>('.statusbar');
        return [this.cards, this.panel.root, this.stageBar, ...(status ? [status] : [])];
      },
    });
    this.panel.zones.enableDrag(this.grid.scroll, () => this.grid.hideLive());
    document.addEventListener('pointermove', () => {
      if (this.state?.clean) this.revealClean();
    });
  }

  private selectCard(id: string, byPointer: boolean): void {
    this.actions.dispatch({ type: 'select', id });
    const s = this.state;
    const item = s?.themes.find((i) => i.id === id);
    // A mouse click on a card while zones are being filled puts the theme into the selected zone.
    if (byPointer && this.panel.zones.filling && item?.own?.missing !== true) {
      this.actions.zoneAssign(this.panel.zones.selectedZone, id);
    }
  }

  private buildCards(): void {
    this.gridButton.append(icon('library'), el('span', {}, t('lib.grid')));
    this.gridButton.addEventListener('click', (e) =>
      this.actions.dispatch({ type: 'view', view: 'grid', instant: e.detail === 0 }),
    );
    this.cards.append(this.toolbar.root, this.gridButton, this.grid.scroll);
    this.grid.scroll.addEventListener('scroll', () => {
      if (this.root.dataset['view'] === 'grid' && !this.root.hidden) {
        this.gridScrollTop = this.grid.scroll.scrollTop;
      }
    });
  }

  private buildStage(): void {
    const clean = el(
      'button',
      { type: 'button', class: 'btn small', title: t('preview.cleanTitle') },
      icon('expand'),
      el('span', { class: 'long' }, t('preview.clean')),
    );
    clean.addEventListener('click', (e) =>
      this.actions.dispatch({ type: 'clean', on: true, instant: e.detail === 0 }),
    );
    this.collapseButton.append(icon('library'), t('preview.collapse'));
    this.collapseButton.addEventListener('click', (e) =>
      this.actions.dispatch({ type: 'view', view: 'grid', instant: e.detail === 0 }),
    );
    this.stageBar.append(
      this.stageName,
      this.stageSize,
      el('span', { class: 'sp' }),
      clean,
      this.collapseButton,
    );
    this.stageColumn.append(this.stageBar, this.stage);
    this.cleanChip.append(icon('close'), t('preview.cleanExit'));
    this.cleanChip.addEventListener('click', () =>
      this.actions.dispatch({ type: 'clean', on: false }),
    );
  }

  private buildUndo(): void {
    const undo = el('button', { type: 'button', class: 'btn small warn' }, t('own.undo'));
    undo.addEventListener('click', () => {
      const u = this.undoFor;
      this.hideUndo();
      if (u) this.actions.undoRemoveOwn(u.id);
    });
    this.undoBar.append(icon('trash'), el('div', { class: 'msg' }, this.undoText), undo);
    this.undoBar.inert = true;
  }

  /** "Removed: name — Undo": the way back for a removal. */
  showRemoved(id: string, name: string): void {
    this.undoFor = { id, name };
    setText(this.undoText, t('own.removed', { name }));
    this.undoBar.toggleAttribute('data-open', true);
    this.undoBar.inert = false;
    window.clearTimeout(this.undoTimer);
    this.undoTimer = window.setTimeout(() => this.hideUndo(), UNDO_MS);
    // The card that had the focus is gone: hand it to the one now selected.
    if (document.activeElement === document.body) this.grid.focusCurrent();
  }

  private hideUndo(): void {
    window.clearTimeout(this.undoTimer);
    this.undoFor = null;
    this.undoBar.toggleAttribute('data-open', false);
    this.undoBar.inert = true;
  }

  /** Brings focus to the card after an add or an undo, showing it if a filter hid it. */
  focusItem(id: string): void {
    if (!this.grid.shows(id)) {
      this.actions.dispatch({ type: 'query', value: '' });
      this.actions.dispatch({ type: 'filter', value: 'all' });
    }
    this.grid.focus(id);
  }

  focusSearch(): void {
    this.toolbar.focusSearch();
  }

  get searchInput(): HTMLInputElement {
    return this.toolbar.search;
  }

  focusSelected(): void {
    this.grid.focusCurrent();
  }

  /** F6: from the cards to the panel and back. */
  switchPane(): void {
    if (this.panel.root.contains(document.activeElement)) this.grid.focusCurrent();
    else {
      // With a missing file most of the panel is inert or hidden: take what can be reached.
      const controls = this.panel.root.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex="0"]',
      );
      [...controls]
        .find(
          (c) =>
            c.tabIndex >= 0 &&
            !c.closest('[inert]') &&
            c.checkVisibility({ checkVisibilityCSS: true }),
        )
        ?.focus();
    }
  }

  /** The card under the keyboard focus, else the selected one. */
  get targetId(): string | null {
    return this.grid.focusedId ?? this.state?.selectedId ?? null;
  }

  rename(): void {
    this.panel.startRename();
  }

  hideLive(): void {
    this.grid.hideLive();
  }

  /** The way out of clean mode shows on entry and whenever the pointer moves, then fades. */
  revealClean(): void {
    this.cleanChip.classList.add('show');
    window.clearTimeout(this.cleanTimer);
    this.cleanTimer = window.setTimeout(
      () => this.cleanChip.classList.remove('show'),
      CLEAN_REVEAL_MS,
    );
  }

  /** Call before the page layout changes (view or clean mode): remembers what is on screen. */
  captureLayout(next: AppState): void {
    const prev = this.state;
    if (!prev || prev.tab !== 'library' || next.tab !== 'library') return;
    this.transition.capture(layoutOf(prev), layoutOf(next), next.instant);
  }

  // ---- shell hooks ----------------------------------------------------------------------------

  /** Call before the first render when the window starts hidden. */
  sleepUntilShown(): void {
    this.grid.sleep();
    this.preview.sleep();
  }

  setPaused(paused: boolean): void {
    if (!paused) {
      // Shown for the first time: now the cards get their stills and the preview its theme.
      this.grid.wake();
      this.preview.wake();
    }
    this.preview.setPaused(paused);
    this.grid.setPaused(paused);
    this.panel.setPaused(paused);
  }

  get previewView(): ThemeView | null {
    return this.preview.themeView;
  }

  /** Keeps the stills and the place for the page that loads next (a language change). */
  stash(): void {
    this.grid.stills.stash();
    const s = this.state;
    if (!s) return;
    const place: LibraryPlace = {
      query: s.query,
      filter: s.filter,
      sort: s.sort,
      view: s.view,
      scroll: this.gridScrollTop,
    };
    sessionStorage.setItem(PLACE_NAME, JSON.stringify(place));
  }

  /** Puts the place kept by `stash` back (once, on the page that loaded after it). */
  restore(): void {
    const place = parseLibraryPlace(sessionStorage.getItem(PLACE_NAME));
    sessionStorage.removeItem(PLACE_NAME);
    if (!place) return;
    this.gridScrollTop = place.scroll;
    this.actions.dispatch({ type: 'restore-place', place });
    this.grid.scroll.scrollTop = place.scroll;
  }

  // ---- render ---------------------------------------------------------------------------------

  render(s: AppState, prev: AppState | null): void {
    this.state = s;
    const layout = layoutOf(s);
    const before = prev ? layoutOf(prev) : null;
    this.root.dataset['view'] = s.view;
    this.cards.classList.toggle('strip', s.view === 'expanded');
    // One picture: in the panel for the grid, on the stage when expanded or alone.
    const home = layout === 'grid' ? this.panel.slot : this.stage;
    if (this.preview.root.parentElement !== home) home.append(this.preview.root);
    this.toolbar.render(s);
    this.grid.render(s);
    this.panel.render(s);
    this.preview.render(s, prev);
    const item = selectedItem(s);
    if (item) {
      setText(this.stageName, this.names(item));
      this.stageName.title = this.names(item);
      setText(this.stageSize, `${item.grid.cols} × ${item.grid.rows}`);
    }
    if (prev && before !== layout) {
      this.afterLayout(before as Layout, layout);
    } else if (prev && prev.tab !== s.tab && s.tab === 'library' && s.view === 'grid') {
      this.grid.scroll.scrollTop = this.gridScrollTop;
    } else if (prev && prev.selectedId !== s.selectedId && s.selectedId !== null) {
      this.grid.reveal(s.selectedId);
    }
  }

  private afterLayout(from: Layout, to: Layout): void {
    if (to === 'grid') this.grid.scroll.scrollTop = this.gridScrollTop;
    else if (to === 'expanded' && this.state?.selectedId) this.grid.reveal(this.state.selectedId);
    if (to === 'clean') this.revealClean();
    this.transition.play(from, to);
    this.keepFocus(to);
  }

  /** A control that has just been hidden or moved hands the focus to its counterpart. */
  private keepFocus(to: Layout): void {
    const was = this.transition.focused;
    this.transition.focused = null;
    if (!(was instanceof HTMLElement) || was === document.body) return;
    if (was === document.activeElement && was.offsetParent !== null) return;
    if (to === 'clean') return;
    if (was.classList.contains('card')) this.grid.focusCurrent();
    else if (to === 'expanded') this.collapseButton.focus({ preventScroll: true });
    else this.preview.expandButton.focus({ preventScroll: true });
  }
}
