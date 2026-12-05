import { THEMES } from '@asci/themes';
import {
  MAIN_REACTION,
  reactionName,
  reactionText,
  t,
  themeDescription,
  type ThemeReactionId,
} from '../copy';
import { declaredReactions, searchVisible, type Move, type ThemeItem } from '../model/library';
import { themeRunState } from '../model/run-state';
import {
  IDLE_GATE,
  gateFromSettings,
  reactionActive,
  rowState,
  type ReactionRow,
} from '../model/settings-model';
import {
  drawerOpen,
  firstRunVisible,
  selectedItem,
  visibleItems,
  type Action,
  type AppState,
} from '../model/state';
import { ThemeView } from '../theme-view';
import { append, clear, el, setAttr, setText } from './dom';
import { icon, type IconName } from './icons';
import { flipFrom, placeIndicator, duration, cssVar, reducedMotion } from './motion';
import { privacyNote } from './privacy-note';

export interface LibraryActions {
  dispatch(a: Action): void;
  runStop(): void;
  runWindow(): void;
  runWallpaper(): void;
  toggleReaction(row: ReactionRow): void;
  setSensitivity(value: number): void;
  setPause(on: boolean): void;
  openSettings(): void;
  dismissFirstRun(): void;
  dismissFailure(themeId: string): void;
  themeError(err: unknown): void;
}

const REACTIONS: readonly { id: ThemeReactionId; icon: IconName }[] = [
  { id: 'pointer', icon: 'cursor' },
  { id: 'click', icon: 'click' },
  { id: 'audio', icon: 'sound' },
  { id: 'typing', icon: 'keys' },
  { id: 'time', icon: 'clock' },
  { id: 'load', icon: 'gauge' },
];

const PEEK_DELAY_MS = 200;
const PEEK_DELAY_OPEN_MS = 60;
const PEEK_COLS = 84;
const PEEK_FPS = 12;
const PEEK_STILL_SECONDS = 2;

const CLEAN_REVEAL_MS = 2000;
const THUMB_SECONDS = 3;
const THUMB_WIDTH_PX = 256;
const ROW_FOR: Readonly<Record<ThemeReactionId, ReactionRow>> = {
  pointer: 'cursor',
  click: 'clicks',
  audio: 'audio',
  typing: 'typing',
  time: 'time',
  load: 'load',
};

function switchButton(label: string, on: boolean): HTMLButtonElement {
  return el('button', {
    type: 'button',
    role: 'switch',
    'aria-checked': String(on),
    'aria-label': label,
  });
}

interface ItemRefs {
  root: HTMLButtonElement;
  tag: HTMLElement;
  rx: Map<ThemeReactionId, HTMLElement>;
  names: HTMLElement;
  th: HTMLElement;
}

interface RowRefs {
  root: HTMLElement;
  sw: HTMLButtonElement;
  hint: HTMLElement;
  link: HTMLButtonElement | null;
}

type RunKey = 'idle' | 'window' | 'wallpaper';

/** The library screen: list, preview stage, info block, reactions drawer, hover mini-preview. */
export class LibraryView {
  readonly root = el('div', { class: 'split' });

  // list
  private readonly listPane = el('section', { class: 'list', 'aria-label': t('a11y.themeList') });
  private readonly count = el('span', { class: 'num' });
  private readonly firstRun = el('div', { class: 'collapse' });
  private readonly frSwitches = new Map<'audio' | 'typing', HTMLButtonElement>();
  private readonly selInd = el('span', { class: 'slide-ind sel-ind', 'aria-hidden': 'true' });
  private readonly searchRow = el('div', { class: 'list-tools', hidden: true });
  readonly search = el('input', {
    type: 'search',
    placeholder: t('lib.search'),
    'aria-label': t('lib.search'),
    autocomplete: 'off',
    spellcheck: 'false',
  });
  private readonly searchClear = el('button', {
    type: 'button',
    class: 'x clear',
    'aria-label': t('lib.search.clear'),
    title: t('lib.search.clear'),
    hidden: true,
  });
  private readonly listScroll = el('div', {
    class: 'list-scroll',
    role: 'listbox',
    'aria-label': t('a11y.themeList'),
  });
  private readonly itemsHost = el('div');
  private readonly empty = el('div', { class: 'empty', hidden: true });
  private readonly noResults = el('div', { class: 'empty no-results', hidden: true });
  private readonly noResultsBody = el('p');
  private readonly items = new Map<string, ItemRefs>();
  private builtFor: readonly ThemeItem[] | null = null;

  // stage
  private readonly canvas = el('div', { class: 'canvas' });
  private readonly previewHost = el('div', { class: 'shot' });
  private readonly veil = el('div', { class: 'veil', hidden: true });
  private readonly stage = el('section', { class: 'stage', 'aria-label': t('a11y.stage') });
  private readonly alert = el('div', { class: 'alert float', role: 'alert' });
  private readonly alertClose = el('button', {
    type: 'button',
    class: 'x',
    'aria-label': t('fail.dismiss'),
    title: t('fail.dismiss'),
  });
  private readonly alertTitle = el('b');
  private readonly alertBody = el('span');
  private readonly alertButtons = el('div', { class: 'btns' });

  // info
  private readonly info = el('section', { class: 'info', 'aria-label': t('a11y.selectedTheme') });
  private readonly name = el('h1');
  private readonly desc = el('p');
  private readonly cleanButton = el('button', {
    type: 'button',
    class: 'btn small',
    'aria-pressed': 'false',
    title: t('preview.cleanTitle'),
  });
  private readonly segInd = el('span', { class: 'slide-ind seg-ind', 'aria-hidden': 'true' });
  private readonly drawerButton = el('button', {
    type: 'button',
    class: 'btn small',
    'aria-pressed': 'true',
    'aria-expanded': 'true',
    'aria-controls': 'drawer',
    title: t('preview.reactionsTitle'),
  });
  private readonly seg = el('div', {
    class: 'seg',
    role: 'radiogroup',
    'aria-label': t('run.group'),
  });
  private readonly segButtons = new Map<RunKey, HTMLButtonElement>();
  private readonly wpLabel = el('span');
  private readonly winLabel = el('span');
  private readonly mainOff = el('div', { class: 'collapse main-off' });
  private readonly mainOffText = el('span');
  private readonly mainOffLink = el('button', { type: 'button', class: 'link' }, t('main.enable'));
  private mainOffRow: ReactionRow | null = null;
  private readonly sensWrap = el('div', { class: 'collapse' });
  private readonly monSelect = el('select', { 'aria-label': t('run.monitor') });
  private readonly monLabel = el('label', { class: 'monsel' });
  private readonly runSr = el('span', { class: 'sr', 'aria-live': 'polite' });
  private readonly cleanChip = el('button', {
    type: 'button',
    class: 'cleanchip',
    title: t('preview.cleanExitTitle'),
  });
  private cleanTimer = 0;
  private flipBefore: DOMRect | null = null;
  private drawerAnim: Animation | null = null;
  private thumbsStarted = false;

  // drawer
  private readonly drawer = el('aside', {
    class: 'side',
    id: 'drawer',
    'aria-label': t('drawer.label'),
  });
  private readonly rows = new Map<ReactionRow, RowRefs>();
  private readonly sensRange = el('input', { id: 'sens', type: 'range', min: '0', max: '100' });
  private readonly sensNumber = el('input', {
    type: 'number',
    min: '0',
    max: '100',
    'aria-label': t('drawer.sensitivity.number'),
  });
  private readonly sensValue = el('span', { class: 'num' });
  private readonly sensRow = el('div', { class: 'param indent' });
  private readonly pauseSwitch = switchButton(t('drawer.pause'), true);
  private readonly groups = new Map<ThemeReactionId, HTMLElement>();

  // preview + peek
  private preview: ThemeView | null = null;
  private previewTheme: string | null = null;
  private peekView: ThemeView | null = null;
  private peekEl: HTMLElement | null = null;
  private peekName: HTMLElement | null = null;
  private peekTimer = 0;
  private peekFor: string | null = null;
  private peekShown = false;
  private paused = false;
  private state: AppState | null = null;

  constructor(
    private readonly actions: LibraryActions,
    private readonly names: (item: ThemeItem) => string,
  ) {
    this.buildList();
    this.buildStage();
    this.buildInfo();
    this.buildDrawer();
    const stageCol = el('div', { class: 'stage-col' }, this.stage, this.info);
    this.root.append(this.listPane, stageCol, this.drawer, this.cleanChip);
    this.wirePeekEvents();
    this.wireMotion();
  }

  // ---- construction ---------------------------------------------------------------------------

  private buildList(): void {
    const head = el(
      'div',
      { class: 'list-head' },
      el('span', {}, `${t('lib.title')} · `, this.count),
    );
    const box = el('div', { class: 'search' });
    box.append(icon('search'), this.search, el('kbd', {}, 'Ctrl F'), this.searchClear);
    this.searchRow.append(box);
    this.search.addEventListener('input', () => {
      this.searchClear.hidden = this.search.value === '';
      this.actions.dispatch({ type: 'query', value: this.search.value });
    });
    this.searchClear.addEventListener('click', () => {
      this.search.value = '';
      this.searchClear.hidden = true;
      this.actions.dispatch({ type: 'query', value: '' });
      this.search.focus();
    });

    const emptyArt = el('pre', { 'aria-hidden': 'true' }, '. : . : .\n: . + . :\n. : . : .');
    const toConverter = el('button', { type: 'button', class: 'btn' }, t('lib.empty.action'));
    toConverter.prepend(icon('convert'));
    toConverter.addEventListener('click', () =>
      this.actions.dispatch({ type: 'tab', tab: 'converter' }),
    );
    this.empty.append(emptyArt, el('h2', {}, t('lib.empty.title')), toConverter);

    const reset = el('button', { type: 'button', class: 'btn small' }, t('lib.noResults.reset'));
    reset.addEventListener('click', () => {
      this.actions.dispatch({ type: 'search-close' });
      this.search.value = '';
      this.search.focus();
    });
    this.noResults.append(el('h2', {}, t('lib.noResults.title')), this.noResultsBody, reset);

    this.listScroll.append(this.selInd, this.itemsHost, this.empty, this.noResults);
    this.listScroll.addEventListener('keydown', (e) => this.onListKey(e));
    this.buildFirstRun();
    this.listPane.append(head, this.firstRun, this.searchRow, this.listScroll);
  }

  /** The one-time card: what sound and typing analysis do, and the two switches (both off). */
  private buildFirstRun(): void {
    const close = el('button', {
      type: 'button',
      class: 'x',
      'aria-label': t('first.dismiss'),
      title: t('first.dismiss'),
    });
    close.append(icon('close'));
    close.addEventListener('click', () => this.actions.dismissFirstRun());
    const done = el('button', { type: 'button', class: 'btn small primary' }, t('first.done'));
    done.addEventListener('click', () => this.actions.dismissFirstRun());
    const card = el(
      'section',
      { class: 'firstrun', 'aria-label': t('first.title') },
      el('div', { class: 'fr-top' }, el('h2', {}, t('first.title')), close),
      el('p', {}, t('first.body')),
    );
    const switches = el('div', { class: 'fr-switches' });
    const defs: { row: 'audio' | 'typing'; icon: IconName; label: string }[] = [
      { row: 'audio', icon: 'sound', label: t('rx.audio') },
      { row: 'typing', icon: 'keys', label: t('rx.typing') },
    ];
    for (const d of defs) {
      const sw = switchButton(d.label, false);
      sw.addEventListener('click', () => this.actions.toggleReaction(d.row));
      this.frSwitches.set(d.row, sw);
      switches.append(el('label', { class: 'fr-sw' }, icon(d.icon), el('span', {}, d.label), sw));
    }
    card.append(
      switches,
      privacyNote('privacy.first', 'privacy.firstFull'),
      el('div', { class: 'fr-foot' }, done),
    );
    this.firstRun.append(el('div', { class: 'collapse-in' }, card));
  }

  private onListKey(e: KeyboardEvent): void {
    const map: Record<string, Move> = {
      ArrowDown: 'down',
      ArrowUp: 'up',
      Home: 'home',
      End: 'end',
    };
    const move = map[e.code];
    if (!move || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    this.actions.dispatch({ type: 'move', move });
    const id = this.state?.selectedId;
    if (id) this.items.get(id)?.root.focus();
  }

  private makeItem(item: ThemeItem): ItemRefs {
    const root = el('button', {
      type: 'button',
      class: 'item',
      role: 'option',
      'aria-selected': 'false',
      tabindex: -1,
      'data-id': item.id,
    });
    const th = el('span', { class: 'th', 'aria-hidden': 'true' });
    const strip = el('span', { class: 'reacts', 'aria-hidden': 'true' });
    const rxRefs = new Map<ThemeReactionId, HTMLElement>();
    // Only what the theme has: a reaction it does not declare is not drawn at all.
    for (const r of REACTIONS.filter((x) => item.reacts.includes(x.id))) {
      const rx = el('span', { class: 'rx off' });
      rx.append(icon(r.icon));
      strip.append(rx);
      rxRefs.set(r.id, rx);
    }
    const names = item.reacts.map((r) => reactionName(r).toLowerCase()).join(', ');
    const sr = el('span', { class: 'sr' }, t('lib.reactsOn', { names: names || '—' }));
    const rxNames = el('span', { class: 'rxnames', 'aria-hidden': 'true' });
    const tag = el('span', { class: 'tag run', hidden: true });
    const label = el('strong', { title: this.names(item) }, this.names(item));
    const nm = el('span', { class: 'nm-row' }, label, tag);
    const sub = el('span', { class: 'sub' }, el('span', { class: 'swap' }, strip, rxNames), sr);
    root.append(th, el('span', { class: 't' }, nm, sub));
    root.addEventListener('click', () => this.actions.dispatch({ type: 'select', id: item.id }));
    return { root, tag, rx: rxRefs, names: rxNames, th };
  }

  private buildStage(): void {
    this.canvas.append(this.previewHost, this.veil);
    this.canvas.addEventListener('dblclick', () =>
      this.actions.dispatch({ type: 'clean', on: !(this.state?.clean ?? false) }),
    );
    const veilArt = el(
      'pre',
      { class: 'ph veil-art' },
      '. : . : . : .\n: . + * + . :\n. : . : . : .',
    );
    this.veil.append(veilArt, el('p', {}, t('lib.empty.canvas')));
    this.alertClose.append(icon('close'));
    this.alertClose.addEventListener('click', () => {
      const s = this.state;
      if (!s) return;
      if (s.selectedId !== null && s.failures[s.selectedId] === true) {
        this.actions.dispatch({ type: 'dismiss-failure', themeId: s.selectedId });
      } else this.actions.dispatch({ type: 'notice', text: null });
    });
    this.alert.append(
      icon('alert'),
      el('div', { class: 'msg' }, this.alertTitle, this.alertBody),
      this.alertButtons,
      this.alertClose,
    );
    this.stage.append(this.canvas, this.alert);
  }

  private buildInfo(): void {
    this.cleanButton.append(icon('expand'), t('preview.clean'));
    this.cleanButton.addEventListener('click', () =>
      this.actions.dispatch({ type: 'clean', on: !(this.state?.clean ?? false) }),
    );
    this.drawerButton.append(icon('panel'), t('preview.reactions'));
    this.drawerButton.addEventListener('click', () =>
      this.actions.dispatch({ type: 'drawer-toggle' }),
    );
    const top = el(
      'div',
      { class: 'info-top' },
      this.name,
      el('span', { class: 'sp' }),
      this.cleanButton,
      this.drawerButton,
    );

    const defs: { key: RunKey; icon: IconName; label: string; title: string }[] = [
      { key: 'idle', icon: 'stop', label: t('run.stopped'), title: t('run.title.stop') },
      { key: 'window', icon: 'window', label: t('run.window'), title: t('run.title.window') },
      { key: 'wallpaper', icon: 'wallpaper', label: '', title: t('run.title.wallpaper') },
    ];
    for (const d of defs) {
      const b = el('button', {
        type: 'button',
        role: 'radio',
        'aria-checked': 'false',
        tabindex: -1,
        title: d.title,
        'data-go': d.key,
      });
      b.append(icon(d.icon));
      if (d.key === 'wallpaper') b.append(this.wpLabel);
      else if (d.key === 'window') b.append(this.winLabel);
      else b.append(d.label);
      b.addEventListener('click', () => this.onRunClick(d.key));
      this.segButtons.set(d.key, b);
      this.seg.append(b);
    }
    this.seg.addEventListener('keydown', (e) => {
      if (e.code !== 'ArrowLeft' && e.code !== 'ArrowRight') return;
      const list = [...this.segButtons.values()];
      const at = list.indexOf(document.activeElement as HTMLButtonElement);
      if (at < 0) return;
      e.preventDefault();
      // Arrows only move the focus: choosing starts a window or a wallpaper, so it takes Enter or Space.
      list[(at + (e.code === 'ArrowRight' ? 1 : list.length - 1)) % list.length]?.focus();
    });
    this.monLabel.append(icon('monitor'), this.monSelect);
    this.monSelect.addEventListener('change', () => {
      const v = this.monSelect.value;
      this.actions.dispatch({ type: 'monitor-choice', value: v === 'all' ? 'all' : Number(v) });
    });
    this.seg.prepend(this.segInd);
    const runctl = el('div', { class: 'runctl' }, this.seg, this.monLabel, this.runSr);
    this.mainOffLink.addEventListener('click', () => {
      if (this.mainOffRow) this.actions.toggleReaction(this.mainOffRow);
    });
    this.mainOff.append(
      el('div', { class: 'collapse-in note-line' }, this.mainOffText, ' ', this.mainOffLink),
    );
    this.desc.className = 'desc';
    this.info.append(top, this.desc, this.mainOff, runctl);
    this.cleanChip.append(icon('close'), t('preview.cleanExit'));
    this.cleanChip.addEventListener('click', () =>
      this.actions.dispatch({ type: 'clean', on: false }),
    );
  }

  private onRunClick(key: RunKey): void {
    const s = this.state;
    if (!s || s.attaching) return;
    if (key === 'idle') this.actions.runStop();
    else if (key === 'window') this.actions.runWindow();
    else this.actions.runWallpaper();
  }

  private makeRow(id: ReactionRow, name: IconName, label: string, withLink: boolean): HTMLElement {
    const sw = switchButton(label, true);
    sw.addEventListener('click', () => {
      if (sw.getAttribute('aria-disabled') === 'true') return;
      this.actions.toggleReaction(id);
    });
    const hint = el('small', {});
    const lbl = el('div', { class: 'lbl' }, el('span', {}, label), hint);
    let link: HTMLButtonElement | null = null;
    if (withLink) {
      link = el(
        'button',
        { type: 'button', class: 'link', hidden: true },
        t('drawer.settingsLink'),
      );
      link.addEventListener('click', () => this.actions.openSettings());
      lbl.append(link);
    }
    const root = el('div', { class: 'row' }, icon(name), lbl, sw);
    this.rows.set(id, { root, sw, hint, link });
    return root;
  }

  private buildDrawer(): void {
    const close = el('button', {
      type: 'button',
      class: 'x',
      'aria-label': t('drawer.close'),
      title: t('drawer.close'),
    });
    close.append(icon('close'));
    close.addEventListener('click', () => this.actions.dispatch({ type: 'drawer-toggle' }));
    const head = el('div', { class: 'side-head' }, el('span', {}, t('drawer.label')), close);

    const sec = el('section', { class: 'sec' });
    const group = (id: ThemeReactionId, ...children: HTMLElement[]): HTMLElement => {
      const g = el('div', { class: 'rgroup' }, ...children);
      this.groups.set(id, g);
      return g;
    };
    this.sensRow.append(
      el('label', { for: 'sens' }, `${t('drawer.sensitivity')} `, this.sensValue),
      this.sensRange,
      this.sensNumber,
    );
    this.sensWrap.append(el('div', { class: 'collapse-in' }, this.sensRow));
    this.sensRange.addEventListener('input', () =>
      this.actions.setSensitivity(Number(this.sensRange.value)),
    );
    this.sensNumber.addEventListener('input', () => {
      if (this.sensNumber.value !== '') this.actions.setSensitivity(Number(this.sensNumber.value));
    });
    sec.append(
      group('pointer', this.makeRow('cursor', 'cursor', t('drawer.cursor'), false)),
      group('click', this.makeRow('clicks', 'click', t('drawer.clicks'), false)),
      group(
        'audio',
        this.makeRow('audio', 'sound', t('drawer.audio'), false),
        this.sensWrap,
        privacyNote('privacy.audio', 'privacy.audioFull'),
      ),
      group(
        'typing',
        this.makeRow('typing', 'keys', t('drawer.typing'), false),
        privacyNote('privacy.typing', 'privacy.typingFull'),
      ),
      group(
        'time',
        this.makeRow('time', 'clock', t('drawer.time'), false),
        privacyNote('privacy.clock', 'privacy.clockFull'),
      ),
      group(
        'load',
        this.makeRow('load', 'gauge', t('drawer.load'), false),
        privacyNote('privacy.clock', 'privacy.clockFull'),
      ),
    );

    const walls = el('section', { class: 'sec last' });
    this.pauseSwitch.addEventListener('click', () =>
      this.actions.setPause(this.pauseSwitch.getAttribute('aria-checked') !== 'true'),
    );
    walls.append(
      el(
        'div',
        { class: 'row' },
        icon('pause'),
        el(
          'div',
          { class: 'lbl' },
          el('span', {}, t('drawer.pause')),
          el('small', {}, t('drawer.pause.hint')),
        ),
        this.pauseSwitch,
      ),
    );
    this.drawer.append(head, sec, walls);
  }

  // ---- thumbnails -----------------------------------------------------------------------------

  /**
   * One real still per theme, rendered once, one theme per idle slot so start-up is not blocked,
   * kept in memory as an object URL. A theme whose still fails simply has no thumbnail.
   */
  private startThumbnails(items: readonly ThemeItem[]): void {
    if (this.thumbsStarted || items.length === 0) return;
    this.thumbsStarted = true;
    const host = el('div', { class: 'thumb-host', 'aria-hidden': 'true' });
    document.body.append(host);
    let failed = false;
    const view = new ThemeView({
      host,
      live: false,
      cols: PEEK_COLS,
      onError: () => {
        failed = true;
      },
    });
    view.setGate(IDLE_GATE);
    view.setActive(false);
    const queue = [...items];
    // A short pause between themes keeps start-up free for the first frames.
    const idle = (fn: () => void): void => {
      window.setTimeout(fn, 150);
    };
    const next = (): void => {
      const item = queue.shift();
      if (!item) {
        view.dispose();
        host.remove();
        return;
      }
      idle(() => {
        failed = false;
        void this.renderThumb(view, host, item)
          .then((url) => {
            if (failed || url === null) throw new Error('no still');
            this.setThumb(item.id, url);
          })
          .catch(() => this.setThumb(item.id, null))
          .finally(next);
      });
    };
    next();
  }

  private async renderThumb(
    view: ThemeView,
    host: HTMLElement,
    item: ThemeItem,
  ): Promise<string | null> {
    const cell = THEMES[item.id]?.theme.cellAspect ?? 2 / 3;
    const aspect = (item.grid.cols * cell) / item.grid.rows;
    host.style.width = `${THUMB_WIDTH_PX}px`;
    host.style.height = `${Math.round(THUMB_WIDTH_PX / aspect)}px`;
    await view.setTheme(item.id);
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    view.renderStill(THUMB_SECONDS);
    const canvas = host.querySelector('canvas');
    if (!canvas) return null;
    // toBlob snapshots the canvas when it is called, in the task that drew it.
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'));
    return blob ? URL.createObjectURL(blob) : null;
  }

  private setThumb(id: string, url: string | null): void {
    const refs = this.items.get(id);
    if (!refs) return;
    if (url === null) {
      refs.root.classList.add('nothumb');
      return;
    }
    const img = el('img', { alt: '', src: url, draggable: 'false' });
    refs.th.append(img);
    refs.th.classList.add('has');
  }

  // ---- motion ---------------------------------------------------------------------------------

  private wireMotion(): void {
    const replace = (): void => this.placeIndicators();
    new ResizeObserver(replace).observe(this.listScroll);
    new ResizeObserver(replace).observe(this.seg);
    document.fonts?.ready.then(replace).catch(() => undefined);
    document.addEventListener('pointermove', () => {
      if (this.state?.clean) this.revealClean();
    });
  }

  private placeIndicators(): void {
    const s = this.state;
    if (!s) return;
    const sel = s.selectedId === null ? undefined : this.items.get(s.selectedId)?.root;
    placeIndicator(this.listScroll, this.selInd, sel && !sel.hidden ? sel : null, 'y');
    const key = this.currentSegKey(s);
    placeIndicator(this.seg, this.segInd, this.segButtons.get(key) ?? null, 'x');
  }

  private currentSegKey(s: AppState): RunKey {
    const item = selectedItem(s);
    if (!item) return 'idle';
    const run = themeRunState(s.runs, item.id);
    const attaching = s.attaching?.themeId === item.id;
    const failed = s.failures[item.id] === true;
    if (attaching) return 'wallpaper';
    if (failed) return 'idle';
    return run.kind === 'stopped' ? 'idle' : run.kind;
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

  /** The panels that fade when clean mode comes and goes. */
  private panels(): HTMLElement[] {
    const bar = document.querySelector<HTMLElement>('.statusbar');
    return [this.listPane, this.info, this.drawer, ...(bar ? [bar] : [])];
  }

  private ghosts: HTMLElement[] = [];

  /**
   * Call before the page layout changes (drawer, clean mode): remembers where the preview is and,
   * when clean mode is about to begin, leaves still copies of the panels on screen to fade out.
   */
  captureLayout(enteringClean: boolean): void {
    this.flipBefore = this.canvas.getBoundingClientRect();
    for (const g of this.ghosts) g.remove();
    this.ghosts = [];
    if (!enteringClean || duration('--t-enter', 180) === 0) return;
    for (const panel of this.panels()) {
      if (panel.offsetParent === null && getComputedStyle(panel).position !== 'fixed') continue;
      const r = panel.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const g = panel.cloneNode(true) as HTMLElement;
      g.removeAttribute('id');
      g.classList.add('ghost');
      g.setAttribute('aria-hidden', 'true');
      g.inert = true;
      Object.assign(g.style, {
        left: `${r.left}px`,
        top: `${r.top}px`,
        width: `${r.width}px`,
        height: `${r.height}px`,
      });
      // The clone keeps the class names, which clean mode hides: restore the original display.
      g.style.setProperty('display', getComputedStyle(panel).display, 'important');
      document.body.append(g);
      this.ghosts.push(g);
    }
  }

  private playLayout(s: AppState, prev: AppState | null): void {
    const before = this.flipBefore;
    this.flipBefore = null;
    if (!prev || s.tab !== 'library') return;
    const drawerChanged = drawerOpen(s) !== drawerOpen(prev);
    const cleanChanged = s.clean !== prev.clean;
    if (before && (drawerChanged || cleanChanged)) flipFrom(this.canvas, before);
    if (cleanChanged) {
      const ms = duration('--t-enter', 180);
      const easing = cssVar('--ease-out', 'ease-out');
      if (s.clean) {
        this.revealClean();
        for (const g of this.ghosts) {
          const anim = g.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms, easing });
          anim.finished.then(() => g.remove()).catch(() => g.remove());
        }
        this.ghosts = [];
      } else if (ms > 0) {
        // The panels come back over the growing-back preview, never under it.
        for (const panel of this.panels()) {
          panel.classList.add('rise');
          panel
            .animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms, easing })
            .finished.then(() => panel.classList.remove('rise'))
            .catch(() => panel.classList.remove('rise'));
        }
      }
    }
    if (drawerChanged && !s.clean) this.slideDrawer(drawerOpen(s));
  }

  private slideDrawer(open: boolean): void {
    const ms = duration('--t-layout', 260);
    this.drawerAnim?.cancel();
    this.drawer.classList.remove('leaving');
    if (ms === 0) return;
    const hidden = { transform: 'translateX(24px)', opacity: 0 };
    const shown = { transform: 'none', opacity: 1 };
    const easing = cssVar('--ease-drawer', 'ease-out');
    if (open) {
      this.drawerAnim = this.drawer.animate([hidden, shown], { duration: ms, easing });
    } else {
      this.drawer.classList.add('leaving');
      const anim = this.drawer.animate([shown, hidden], { duration: ms, easing, fill: 'forwards' });
      this.drawerAnim = anim;
      anim.finished
        .then(() => {
          if (this.drawerAnim === anim) this.drawer.classList.remove('leaving');
        })
        .catch(() => undefined);
    }
  }

  // ---- peek -----------------------------------------------------------------------------------

  private wirePeekEvents(): void {
    const list = this.listScroll;
    list.addEventListener('pointerover', (e) => {
      if (e.pointerType === 'touch') return;
      const item = (e.target as HTMLElement).closest<HTMLElement>('.item');
      const id = item?.dataset['id'];
      if (!id || id === this.peekFor) return;
      window.clearTimeout(this.peekTimer);
      if (!this.peekAllowed(id)) {
        this.hidePeek();
        return;
      }
      this.peekTimer = window.setTimeout(
        () => this.showPeek(id),
        this.peekShown ? PEEK_DELAY_OPEN_MS : PEEK_DELAY_MS,
      );
    });
    list.addEventListener('pointerleave', () => this.hidePeek());
    list.addEventListener('scroll', () => this.hidePeek());
    list.addEventListener('click', () => this.hidePeek());
    window.addEventListener('blur', () => this.hidePeek());
  }

  private peekAllowed(id: string): boolean {
    const s = this.state;
    return !!s && s.tab === 'library' && !s.clean && s.selectedId !== id && !this.paused;
  }

  private ensurePeek(): void {
    if (this.peekEl) return;
    const host = el('div', { class: 'peek-view' });
    const name = el('b');
    const box = el(
      'div',
      { class: 'peek', 'aria-hidden': 'true' },
      host,
      el('div', { class: 'peek-cap' }, name),
    );
    this.stage.append(box);
    this.peekEl = box;
    this.peekName = name;
    // One renderer for every hover: reduced grid, 12 fps, no live input.
    this.peekView = new ThemeView({
      host,
      live: false,
      cols: PEEK_COLS,
      maxFps: PEEK_FPS,
      onError: (err) => console.error(err),
    });
    this.peekView.setGate(IDLE_GATE);
  }

  private showPeek(id: string): void {
    if (!this.peekAllowed(id)) return;
    const entry = this.state?.themes.find((i) => i.id === id);
    if (!entry) return;
    this.ensurePeek();
    const view = this.peekView;
    const box = this.peekEl;
    if (!view || !box || !this.peekName) return;
    const instant = this.peekShown;
    this.peekFor = id;
    this.peekShown = true;
    this.peekName.textContent = this.names(entry);
    this.positionPeek(id);
    const still = reducedMotion();
    box.classList.toggle('instant', instant);
    this.actions.dispatch({ type: 'peek', id });
    void view
      .setTheme(id)
      .then(() => {
        if (this.peekFor !== id) return;
        this.positionPeek(id);
        if (still) {
          view.setActive(false);
          view.renderStill(PEEK_STILL_SECONDS);
        } else view.setActive(true);
        requestAnimationFrame(() => {
          if (this.peekFor === id) box.classList.add('on');
        });
      })
      .catch((err: unknown) => {
        console.error(err);
        this.hidePeek();
      });
  }

  /** Puts the mini-preview over the list column, under the hovered row (above it near the bottom). */
  private positionPeek(id: string): void {
    const box = this.peekEl;
    const row = this.items.get(id)?.root;
    if (!box || !row) return;
    const r = row.getBoundingClientRect();
    const list = this.listPane.getBoundingClientRect();
    const w = box.offsetWidth;
    const h = box.offsetHeight;
    const left = Math.max(list.left + 8, list.left + (list.width - w) / 2);
    const below = r.bottom + 6;
    const fits = below + h <= innerHeight - 8;
    const top = fits ? below : Math.max(8, r.top - h - 6);
    box.style.left = `${Math.round(left)}px`;
    box.style.top = `${Math.round(top)}px`;
    box.style.transformOrigin = `50% ${fits ? '0' : '100%'}`;
  }

  /** Hides the mini-preview and stops its renderer. Safe to call at any time. */
  hidePeek(): void {
    window.clearTimeout(this.peekTimer);
    this.peekFor = null;
    if (!this.peekShown) return;
    this.peekShown = false;
    this.peekView?.setActive(false);
    this.peekEl?.classList.remove('on');
    this.actions.dispatch({ type: 'peek', id: null });
  }

  // ---- shell hooks ----------------------------------------------------------------------------

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.preview?.setPaused(paused);
    this.peekView?.setPaused(paused);
    if (paused) this.hidePeek();
  }

  get previewView(): ThemeView | null {
    return this.preview;
  }

  focusSearch(): void {
    this.search.focus();
    this.search.select();
  }

  focusSelected(): void {
    const id = this.state?.selectedId;
    if (id) this.items.get(id)?.root.focus();
  }

  // ---- render ---------------------------------------------------------------------------------

  render(s: AppState, prev: AppState | null): void {
    this.state = s;
    this.renderList(s, prev);
    this.renderStage(s, prev);
    this.renderInfo(s);
    this.renderDrawer(s);
    this.syncPreview(s, prev);
    this.placeIndicators();
    this.playLayout(s, prev);
    if ((s.peekId === null && this.peekShown) || s.tab !== 'library' || s.clean) this.hidePeek();
  }

  private renderList(s: AppState, prev: AppState | null): void {
    if (this.builtFor !== s.themes) {
      this.builtFor = s.themes;
      this.items.clear();
      clear(this.itemsHost);
      for (const item of s.themes) {
        const refs = this.makeItem(item);
        this.items.set(item.id, refs);
        this.itemsHost.append(refs.root);
      }
      this.startThumbnails(s.themes);
    }
    const visible = visibleItems(s);
    const shown = new Set(visible.map((i) => i.id));
    for (const [id, refs] of this.items) {
      refs.root.hidden = !shown.has(id);
      const selected = id === s.selectedId;
      setAttr(refs.root, 'aria-selected', selected);
      refs.root.tabIndex = selected || (s.selectedId === null && id === visible[0]?.id) ? 0 : -1;
      const onNames: string[] = [];
      for (const [rid, span] of refs.rx) {
        const live = reactionActive(s.settings, rid);
        const cls = `rx ${live ? 'on' : 'off'}`;
        if (span.className !== cls) span.className = cls;
        span.title = live ? reactionName(rid) : `${reactionName(rid)}: ${t('rx.offTitle')}`;
        if (live) onNames.push(reactionName(rid).toLowerCase());
      }
      setText(
        refs.names,
        onNames.length > 0 ? t('lib.listens', { names: onNames.join(', ') }) : '',
      );
      refs.names.classList.remove('nofit');
      if (refs.names.scrollWidth > refs.names.clientWidth + 1 || onNames.length === 0) {
        refs.names.classList.add('nofit'); // never truncated: it is dropped when it does not fit
      }
      const run = themeRunState(s.runs, id);
      refs.tag.hidden = run.kind === 'stopped';
      if (run.kind !== 'stopped') {
        const text =
          run.kind === 'window'
            ? t('lib.tag.window')
            : s.monitors.length > 1
              ? t('lib.tag.wallpaperOn', { n: run.monitors.join(',') })
              : t('lib.tag.wallpaper');
        if (refs.tag.dataset['text'] !== text) {
          refs.tag.dataset['text'] = text;
          clear(refs.tag);
          refs.tag.append(el('span', { class: 'dot' }), el('span', { class: 'tt' }, text));
        }
      }
    }
    setText(this.count, String(s.themes.length));
    const showSearch = searchVisible(s.themes.length, s.searchOpen) && s.themes.length > 0;
    this.searchRow.hidden = !showSearch;
    if (this.search.value !== s.query && document.activeElement !== this.search) {
      this.search.value = s.query;
    }
    this.empty.hidden = s.themes.length > 0;
    const showFirst = firstRunVisible(s) && s.tab === 'library';
    this.firstRun.toggleAttribute('data-open', showFirst);
    (this.firstRun.firstElementChild as HTMLElement | null)?.toggleAttribute('inert', !showFirst);
    for (const [row, sw] of this.frSwitches) {
      const st = rowState(s.settings, row);
      sw.setAttribute('aria-checked', String(st.checked));
      sw.setAttribute('aria-disabled', String(st.disabled));
    }
    const none = s.themes.length > 0 && visible.length === 0;
    this.noResults.hidden = !none;
    if (none) setText(this.noResultsBody, t('lib.noResults.body', { query: s.query.trim() }));
    if (prev && prev.selectedId !== s.selectedId) {
      this.items.get(s.selectedId ?? '')?.root.scrollIntoView({ block: 'nearest' });
    }
  }

  private renderStage(s: AppState, prev: AppState | null): void {
    const item = selectedItem(s);
    const empty = s.themes.length === 0;
    this.veil.hidden = !empty;
    this.previewHost.hidden = empty;
    if (item && (!prev || prev.selectedId !== s.selectedId)) {
      const cell = THEMES[item.id]?.theme.cellAspect ?? 2 / 3;
      const aspect = (item.grid.cols * cell) / item.grid.rows;
      this.canvas.style.aspectRatio = String(aspect);
      this.canvas.style.width = `min(100%, ${(aspect * 100).toFixed(1)}cqh)`;
      this.canvas.title = t('preview.size', item.grid);
    }
    // Banner: a failed wallpaper (for the selected theme) or a plain notice.
    const failed = s.selectedId !== null && s.failures[s.selectedId] === true;
    const notice = !failed && s.notice !== null;
    this.alert.toggleAttribute('data-open', failed || notice);
    this.alert.inert = !failed && !notice;
    if (!failed && !notice) return; // the old text stays while the banner fades out
    this.alertTitle.textContent = failed ? t('fail.title') : s.notice;
    this.alertBody.textContent = failed ? t('fail.body') : '';
    this.alertBody.hidden = !failed;
    const mode = failed ? 'failed' : 'notice';
    if (this.alertButtons.dataset['mode'] === mode) return;
    this.alertButtons.dataset['mode'] = mode;
    clear(this.alertButtons);
    if (failed) {
      const retry = el('button', { type: 'button', class: 'btn small warn' }, t('fail.retry'));
      retry.prepend(icon('refresh'));
      retry.addEventListener('click', () => this.actions.runWallpaper());
      const win = el('button', { type: 'button', class: 'btn small' }, t('fail.window'));
      win.addEventListener('click', () => this.actions.runWindow());
      append(this.alertButtons, [retry, win]);
    }
  }

  private renderInfo(s: AppState): void {
    const item = selectedItem(s);
    this.info.hidden = item === null;
    this.cleanButton.setAttribute('aria-pressed', String(s.clean));
    const open = drawerOpen(s);
    this.drawerButton.setAttribute('aria-pressed', String(open));
    this.drawerButton.setAttribute('aria-expanded', String(open));
    if (!item) return;
    setText(this.name, this.names(item));
    const desc = themeDescription(item.id);
    setText(this.desc, desc ?? '');
    const mainRow = MAIN_REACTION[item.id];
    const rowFor = mainRow === 'audio' ? 'audio' : 'typing';
    const mainOff =
      mainRow !== undefined &&
      item.reacts.includes(mainRow) &&
      !rowState(s.settings, rowFor).checked;
    this.mainOff.toggleAttribute('data-open', mainOff);
    this.mainOff.inert = !mainOff;
    if (mainOff && mainRow) {
      this.mainOffRow = rowFor;
      setText(this.mainOffText, t(mainRow === 'audio' ? 'main.off.audio' : 'main.off.typing'));
    }
    const run = themeRunState(s.runs, item.id);
    const attaching = s.attaching?.themeId === item.id;
    const failed = s.failures[item.id] === true;
    const current: RunKey = run.kind === 'stopped' ? 'idle' : run.kind;
    document.body.setAttribute('data-state', attaching ? 'attaching' : failed ? 'failed' : current);
    for (const [key, b] of this.segButtons) {
      const on =
        key === current || (failed && key === 'idle') || (attaching && key === 'wallpaper');
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
      b.setAttribute('aria-disabled', String(s.attaching !== null));
    }
    this.seg.classList.toggle('busy', attaching);
    // Accent only while something runs; "stopped" is the quiet state.
    this.seg.dataset['run'] = run.kind === 'stopped' || failed ? 'idle' : 'running';
    setText(
      this.wpLabel,
      attaching
        ? t('run.attaching')
        : run.kind === 'wallpaper'
          ? t('run.wallpaper')
          : t('run.toWallpaper'),
    );
    setText(this.winLabel, run.kind === 'window' ? t('run.window') : t('run.toWindow'));
    this.fillMonitors(s);
    let sr: string;
    if (attaching) sr = t('run.attaching');
    else if (failed) sr = t('fail.title');
    else if (run.kind === 'stopped') sr = t('run.stopped');
    else sr = run.kind === 'window' ? t('run.window') : t('run.wallpaper');
    setText(this.runSr, sr);
  }

  private fillMonitors(s: AppState): void {
    const key = JSON.stringify([s.monitors.map((m) => [m.index, m.primary]), s.monitorChoice]);
    if (this.monSelect.dataset['key'] === key) return;
    this.monSelect.dataset['key'] = key;
    clear(this.monSelect);
    for (const m of s.monitors) {
      const text = m.primary
        ? t('run.monitor.primary', { n: m.index })
        : t('run.monitor.n', { n: m.index });
      this.monSelect.append(el('option', { value: m.index }, text));
    }
    if (s.monitors.length >= 2) {
      this.monSelect.append(el('option', { value: 'all' }, t('run.monitor.all')));
    }
    this.monSelect.value = String(s.monitorChoice);
  }

  private renderDrawer(s: AppState): void {
    const item = selectedItem(s);
    const declared = new Set(declaredReactions(item));
    for (const [rid, g] of this.groups) g.hidden = !declared.has(rid);
    for (const [id, refs] of this.rows) {
      const st = rowState(s.settings, id);
      refs.sw.setAttribute('aria-checked', String(st.checked));
      refs.sw.setAttribute('aria-disabled', String(st.disabled));
      refs.root.classList.toggle('na', st.disabled);
      const rid = (Object.keys(ROW_FOR) as ThemeReactionId[]).find((k) => ROW_FOR[k] === id);
      const own = item && rid ? reactionText(item.id, rid) : null;
      const text = st.disabled ? t('drawer.offInSettings') : (own ?? '');
      setText(refs.hint, text);
      refs.hint.hidden = text === '';
      if (refs.link) refs.link.hidden = !st.disabled;
    }
    const v = s.settings.reactions.audioSensitivity;
    if (document.activeElement !== this.sensRange) this.sensRange.value = String(v);
    if (document.activeElement !== this.sensNumber) this.sensNumber.value = String(v);
    setText(this.sensValue, String(v));
    const sensOn = rowState(s.settings, 'audio').checked;
    this.sensWrap.toggleAttribute('data-open', sensOn);
    this.sensWrap.inert = !sensOn;
    this.pauseSwitch.setAttribute('aria-checked', String(s.settings.pauseFullscreen));
    // Out of the tab order and the reading order while closed.
    this.drawer.inert = !drawerOpen(s) || s.clean;
  }

  private syncPreview(s: AppState, prev: AppState | null): void {
    const item = selectedItem(s);
    if (!this.preview && item) {
      this.preview = new ThemeView({
        host: this.previewHost,
        live: true,
        onError: (err) => this.actions.themeError(err),
      });
      this.preview.setPaused(this.paused);
    }
    const view = this.preview;
    if (!view) return;
    if (!prev || prev.settings !== s.settings) view.setGate(gateFromSettings(s.settings));
    if (item && this.previewTheme !== item.id) {
      const id = item.id;
      this.previewTheme = id;
      void view.setTheme(id).catch((err: unknown) => {
        if (this.previewTheme === id) this.actions.themeError(err);
      });
    }
    view.setActive(s.tab === 'library' && item !== null && s.dialog === null);
  }
}
