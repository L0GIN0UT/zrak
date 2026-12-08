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
import { clampVolume, lookKey, OWN_PALETTES, type OwnStyle } from '../model/own';
import type { ReactionLink } from '../model/reactions';
import { saverFps } from '../model/power';
import { themeRunState } from '../model/run-state';
import {
  IDLE_GATE,
  gateFromSettings,
  reactionsFor,
  reactionActive,
  rowState,
  type ReactionRow,
} from '../model/settings-model';
import {
  drawerOpen,
  effRuns,
  selectedItem,
  visibleItems,
  type Action,
  type AppState,
} from '../model/state';
import { ThemeView } from '../theme-view';
import type { ZonePreset } from '../model/zones';
import { ZonesPanel } from './zones';
import { append, clear, el, setAttr, setText } from './dom';
import { icon, type IconName } from './icons';
import { LinksEditor } from './links-editor';
import { flipFrom, placeIndicator, duration, cssVar, reducedMotion } from './motion';
import type { LockScreenModel } from '../model/lockscreen';
import { privacyNote } from './privacy-note';
import { Segmented, Swatches } from './converter/controls';
import {
  COLS_MAX,
  COLS_MIN,
  CHARSET_IDS,
  WEIGHTS,
  gridFor,
  swatchGradient,
} from './converter/style-model';

export interface LibraryActions {
  dispatch(a: Action): void;
  runStop(): void;
  runWindow(): void;
  runWallpaper(): void;
  zonePreset(preset: ZonePreset): void;
  zoneMove(index: number, value: number): void;
  zoneClear(zone: number): void;
  zoneAssign(zone: number, themeId: string): void;
  toggleReaction(row: ReactionRow): void;
  setSensitivity(value: number): void;
  setPause(on: boolean): void;
  openSettings(): void;
  dismissFailure(themeId: string): void;
  themeError(err: unknown): void;
  /** Own photos and videos. */
  addOwn(): void;
  removeOwn(id: string): void;
  undoRemoveOwn(id: string): void;
  relinkOwn(id: string): void;
  /** Opens the share sheet for a theme (a built-in one or the user's own). */
  shareSetup(id: string): void;
  /** Puts a still frame of a theme on the Windows lock screen. */
  setLockScreen(id: string): void;
  /** Takes the frame off the lock screen: the picture that was there before comes back. */
  clearLockScreen(): void;
  /** What the lock screen shows (the button reflects it). */
  lock: LockScreenModel;
  setOwnStyle(id: string, patch: Partial<OwnStyle>): void;
  setOwnLinks(id: string, links: ReactionLink[]): void;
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
const PEEK_RELEASE_MS = 3000;
/** A preview nobody is looking at closely (window unfocused, theme running elsewhere). */
const BACKGROUND_FPS = 30;
const PEEK_STILL_SECONDS = 2;

const CLEAN_REVEAL_MS = 2000;
const THUMB_SECONDS = 3;
const THUMBS_KEY = 'zrak.thumbs';

interface KeptThumb {
  /** What the still was drawn from (a look of an own picture); another key means "draw again". */
  key: string;
  url: string;
}

const PNG_DATA = 'data:image/png;base64,';

/** A PNG data URL as an object URL (the page's policy shows pictures from object URLs only). */
function pngObjectUrl(dataUrl: string): string | null {
  if (!dataUrl.startsWith(PNG_DATA)) return null;
  try {
    const text = atob(dataUrl.slice(PNG_DATA.length));
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    return URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
  } catch {
    return null;
  }
}

function readKeptThumbs(): string | null {
  try {
    const raw = sessionStorage.getItem(THUMBS_KEY);
    sessionStorage.removeItem(THUMBS_KEY);
    return raw;
  } catch {
    return null;
  }
}

/** Reads and removes the stills a previous page left for this one; anything odd is dropped. */
function takeKeptThumbs(): Map<string, KeptThumb> {
  const out = new Map<string, KeptThumb>();
  const raw = readKeptThumbs();
  if (raw === null) return out;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return out;
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      const v = value as Partial<KeptThumb> | null;
      if (!v || typeof v.key !== 'string' || typeof v.url !== 'string') continue;
      const url = pngObjectUrl(v.url);
      if (url) out.set(id, { key: v.key, url });
    }
  } catch {
    // not ours: nothing kept
  }
  return out;
}
/** How long "Убрано: …" with its undo stays. */
const UNDO_MS = 8000;
const THUMB_WIDTH_PX = 256;
const ROW_FOR: Readonly<Record<ThemeReactionId, ReactionRow>> = {
  pointer: 'cursor',
  click: 'clicks',
  audio: 'audio',
  typing: 'typing',
  time: 'time',
  load: 'load',
};

/** The frame cap of the preview: `base` (absent = display rate), at most 30 when `watched` is false. Pure. */
export function previewFps(base: number | undefined, watched: boolean): number | undefined {
  if (watched) return base;
  return Math.min(base ?? BACKGROUND_FPS, BACKGROUND_FPS);
}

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
  /** What sits in the list: the button itself, or its wrapper for an own card (with the remove cross). */
  wrap: HTMLElement;
  label: HTMLElement;
  miss: HTMLElement | null;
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
  private readonly shareButton = el('button', {
    type: 'button',
    class: 'btn small',
    title: t('share.btn.title'),
  });
  private readonly lockButton = el('button', {
    type: 'button',
    class: 'btn small',
    'aria-pressed': 'false',
    title: t('lock.btn.title'),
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
  private zones!: ZonesPanel;
  private readonly runSr = el('span', { class: 'sr', 'aria-live': 'polite' });
  private readonly cleanChip = el('button', {
    type: 'button',
    class: 'cleanchip',
    title: t('preview.cleanExitTitle'),
  });
  private cleanTimer = 0;
  private flipBefore: DOMRect | null = null;
  private drawerAnim: Animation | null = null;
  private thumbQueue: ThemeItem[] = [];
  private thumbBusy = false;
  private readonly thumbKeys = new Map<string, string>();
  /** Stills kept across a reload by `stashThumbs`, taken out of the storage right away. */
  private readonly keptThumbs = takeKeptThumbs();
  private readonly undoBar = el('div', { class: 'collapse undo-bar' });
  private readonly undoText = el('span', { class: 'undo-text' });
  private undoFor: { id: string; name: string } | null = null;
  private undoTimer = 0;
  private readonly addButton = el('button', {
    type: 'button',
    class: 'btn small own-add',
    title: t('own.add.title'),
  });
  private readonly veilText = el('p');
  private previewKey: string | null = null;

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
  private readonly clockNotes = {
    both: privacyNote('privacy.clock', 'privacy.clockFull'),
    time: privacyNote('privacy.time', 'privacy.timeFull'),
    load: privacyNote('privacy.load', 'privacy.loadFull'),
  };
  private readonly look = el('section', { class: 'sec own-look' });
  private lookPalette!: Swatches<OwnStyle['palette']>;
  private readonly lookDensity = el('input', {
    type: 'range',
    class: 'wide',
    min: String(COLS_MIN),
    max: String(COLS_MAX),
    step: '4',
    'aria-label': t('st.density'),
  });
  private lookDensityHint = el('span', { class: 'num' });
  private lookCharset!: Segmented<OwnStyle['charset']>;
  private lookWeight!: Segmented<OwnStyle['weight']>;
  private lookFit!: Segmented<OwnStyle['fit']>;
  /** The sound of an own video: a switch and, while it is on, a volume (only for a file with sound). */
  private readonly soundSwitch = switchButton(t('own.sound'), false);
  private readonly volRange = el('input', { id: 'own-vol', type: 'range', min: '0', max: '100' });
  private readonly volNumber = el('input', {
    type: 'number',
    min: '0',
    max: '100',
    'aria-label': t('own.volume.number'),
  });
  private readonly volWrap = el('div', { class: 'collapse' });
  private readonly soundBox = el('div', { class: 'own-sound' });
  private readonly linksEd = new LinksEditor({
    change: (links) => {
      const id = this.state?.selectedId;
      if (id) this.actions.setOwnLinks(id, links);
    },
  });
  private linksPushed: readonly ReactionLink[] | null = null;
  private meterRaf = 0;

  // preview + peek
  private preview: ThemeView | null = null;
  private peekView: ThemeView | null = null;
  private peekEl: HTMLElement | null = null;
  private peekName: HTMLElement | null = null;
  private peekTimer = 0;
  private peekDisposeTimer = 0;
  private peekHost: HTMLElement | null = null;
  private focused = document.hasFocus();
  private peekFor: string | null = null;
  private peekShown = false;
  private paused = false;
  /**
   * The launcher was started hidden (by Windows, for the wallpapers): nobody sees this page, so
   * the stills of the list and the preview are not drawn until it is shown. At sign-in that work
   * would only compete with the wallpapers that are starting.
   */
  private asleep = false;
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
    this.buildListFoot();
    this.listPane.append(head, this.searchRow, this.listScroll, this.foot);
  }

  private readonly foot = el('div', { class: 'list-foot' });

  /** "Добавить своё…" and the undo line that follows a removal. */
  private buildListFoot(): void {
    const undo = el('button', { type: 'button', class: 'link' }, t('own.undo'));
    undo.addEventListener('click', () => {
      const u = this.undoFor;
      this.hideUndo();
      if (u) this.actions.undoRemoveOwn(u.id);
    });
    this.undoBar.append(el('div', { class: 'collapse-in note-line' }, this.undoText, ' ', undo));
    this.undoBar.inert = true;
    this.addButton.append(icon('plus'), t('own.add'));
    this.addButton.addEventListener('click', () => this.actions.addOwn());
    this.foot.append(this.undoBar, this.addButton);
  }

  /** "Убрано: name  Вернуть": the way back for a removal. */
  showRemoved(id: string, name: string): void {
    this.undoFor = { id, name };
    setText(this.undoText, t('own.removed', { name }));
    this.undoBar.toggleAttribute('data-open', true);
    this.undoBar.inert = false;
    window.clearTimeout(this.undoTimer);
    this.undoTimer = window.setTimeout(() => this.hideUndo(), UNDO_MS);
  }

  private hideUndo(): void {
    window.clearTimeout(this.undoTimer);
    this.undoFor = null;
    this.undoBar.toggleAttribute('data-open', false);
    this.undoBar.inert = true;
  }

  /** Brings focus to the card after an add or an undo. */
  focusItem(id: string): void {
    this.items.get(id)?.root.focus();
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
    const miss = item.own
      ? el('span', { class: 'tag miss', hidden: true }, t('own.missing.tag'))
      : null;
    const nm = el('span', { class: 'nm-row' }, label, ...(miss ? [miss] : []), tag);
    const sub = el('span', { class: 'sub' }, el('span', { class: 'swap' }, strip, rxNames), sr);
    root.append(th, el('span', { class: 't' }, nm, sub));
    root.addEventListener('click', (e) => {
      this.actions.dispatch({ type: 'select', id: item.id });
      // A mouse click on a card while zones are being filled puts the theme into the selected zone.
      if (e.detail > 0 && this.zones.filling && item.own?.missing !== true) {
        this.actions.zoneAssign(this.zones.selectedZone, item.id);
      }
    });
    let wrap: HTMLElement = root;
    if (item.own) {
      // A button cannot hold a button: the remove cross sits beside the card, in a wrapper.
      const x = el('button', {
        type: 'button',
        class: 'x item-x',
        title: t('own.remove.title', { name: item.name }),
        'aria-label': t('own.remove.title', { name: item.name }),
      });
      x.append(icon('close'));
      x.addEventListener('click', () => this.actions.removeOwn(item.id));
      wrap = el('div', { class: 'item-wrap own', 'data-id': item.id }, root, x);
    }
    return { root, wrap, label, miss, tag, rx: rxRefs, names: rxNames, th };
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
    this.veilText.textContent = t('lib.empty.canvas');
    this.veil.append(veilArt, this.veilText);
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
    this.shareButton.append(icon('share'), t('share.btn'));
    this.shareButton.addEventListener('click', () => {
      const id = this.state?.selectedId;
      if (id) this.actions.shareSetup(id);
    });
    this.lockButton.addEventListener('click', () => {
      const id = this.state?.selectedId;
      if (!id || this.lockButton.getAttribute('aria-busy') === 'true') return;
      // A switch: the first press puts this theme's frame on, the next one takes it off again.
      if (this.actions.lock.state.themeId === id) this.actions.clearLockScreen();
      else this.actions.setLockScreen(id);
    });
    this.actions.lock.subscribe(() => this.renderLock());
    this.drawerButton.append(icon('panel'), t('preview.reactions'));
    this.drawerButton.addEventListener('click', () =>
      this.actions.dispatch({ type: 'drawer-toggle' }),
    );
    const top = el('div', { class: 'info-top' }, this.name);
    // What can be done with the selected theme, on a line of its own under its description.
    const acts = el(
      'div',
      { class: 'info-acts' },
      this.shareButton,
      this.lockButton,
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
    this.zones = new ZonesPanel(
      {
        open: (open) => this.actions.dispatch({ type: 'zones-open', open }),
        selectZone: (zone) => this.actions.dispatch({ type: 'zone-select', zone }),
        setPreset: (p) => this.actions.zonePreset(p),
        moveDivider: (i, v) => this.actions.zoneMove(i, v),
        clearZone: (z) => this.actions.zoneClear(z),
        assign: (z, id) => this.actions.zoneAssign(z, id),
      },
      (id) => {
        const item = this.state?.themes.find((i) => i.id === id);
        return item ? this.names(item) : id;
      },
      () =>
        (this.state?.themes ?? [])
          .filter((i) => i.own?.missing !== true)
          .map((i) => ({
            id: i.id,
            name: this.names(i),
            thumb: this.items.get(i.id)?.th.querySelector('img')?.src ?? null,
          })),
    );
    this.zones.enableDrag(this.listScroll, () => this.hidePeek());
    this.monSelect.addEventListener('change', () => {
      const v = this.monSelect.value;
      this.actions.dispatch({ type: 'monitor-choice', value: v === 'all' ? 'all' : Number(v) });
    });
    this.seg.prepend(this.segInd);
    const runctl = el(
      'div',
      { class: 'runctl' },
      this.seg,
      this.monLabel,
      this.zones.toggle,
      this.runSr,
    );
    this.mainOffLink.addEventListener('click', () => {
      if (this.mainOffRow) this.actions.toggleReaction(this.mainOffRow);
    });
    this.mainOff.append(
      el('div', { class: 'collapse-in note-line' }, this.mainOffText, ' ', this.mainOffLink),
    );
    this.desc.className = 'desc';
    this.info.append(top, this.desc, acts, this.mainOff, runctl, this.zones.root);
    this.cleanChip.append(icon('close'), t('preview.cleanExit'));
    this.cleanChip.addEventListener('click', () =>
      this.actions.dispatch({ type: 'clean', on: false }),
    );
  }

  private onRunClick(key: RunKey): void {
    const s = this.state;
    if (!s || s.attaching) return;
    if (selectedItem(s)?.own?.missing === true && key !== 'idle') return;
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
      el('label', { for: 'sens' }, t('drawer.sensitivity')),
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
      // What the theme plays, next to what it listens to: a block of its own under the reaction.
      this.soundBox,
      group(
        'typing',
        this.makeRow('typing', 'keys', t('drawer.typing'), false),
        privacyNote('privacy.typing', 'privacy.typingFull'),
      ),
      group('time', this.makeRow('time', 'clock', t('drawer.time'), false)),
      group('load', this.makeRow('load', 'gauge', t('drawer.load'), false)),
      // One note for the pair; its text names only what is shown.
      this.clockNotes.both,
      this.clockNotes.time,
      this.clockNotes.load,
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
    this.buildLook();
    this.drawer.append(head, sec, this.linksEd.root, this.look, walls);
    this.linksEd.root.hidden = true;
  }

  /** The look of an own card: the converter's palette, density, symbols, weight and fit. */
  private buildLook(): void {
    const change = (patch: Partial<OwnStyle>): void => {
      const id = this.state?.selectedId;
      if (id) this.actions.setOwnStyle(id, patch);
    };
    const row = (title: string, control: HTMLElement, hint?: HTMLElement): HTMLElement =>
      el('div', { class: 'h3row' }, el('h3', {}, title), hint, control);
    this.lookPalette = new Swatches(
      OWN_PALETTES.map((p) => ({ value: p, label: t(`st.pal.${p}`), gradient: swatchGradient(p) })),
      t('st.palette'),
      (palette) => change({ palette }),
    );
    this.lookDensity.addEventListener('input', () =>
      change({ cols: Number(this.lookDensity.value) }),
    );
    this.lookCharset = new Segmented(
      CHARSET_IDS.map((c) => ({ value: c, label: t(`st.cs.${c}`) })),
      t('st.charset'),
      (charset) => change({ charset }),
    );
    this.lookWeight = new Segmented(
      WEIGHTS.map((w) => ({ value: w, label: t(`st.w.${w}`) })),
      t('st.weight'),
      (weight) => change({ weight }),
    );
    this.lookFit = new Segmented(
      (['cover', 'contain'] as const).map((f) => ({ value: f, label: t(`own.fit.${f}`) })),
      t('own.fit'),
      (fit) => change({ fit }),
    );
    this.look.append(
      el('h2', {}, t('own.look')),
      el('h3', {}, t('st.palette')),
      this.lookPalette.root,
      row(t('st.density'), this.lookDensity, this.lookDensityHint),
      row(t('st.charset'), this.lookCharset.root),
      row(t('st.weight'), this.lookWeight.root),
      row(t('own.fit'), this.lookFit.root),
    );
    this.soundSwitch.addEventListener('click', () =>
      change({ sound: this.soundSwitch.getAttribute('aria-checked') !== 'true' }),
    );
    this.volRange.addEventListener('input', () => change({ volume: Number(this.volRange.value) }));
    this.volNumber.addEventListener('input', () => {
      if (this.volNumber.value !== '')
        change({ volume: clampVolume(Number(this.volNumber.value)) });
    });
    const volRow = el(
      'div',
      { class: 'param indent' },
      el('label', { for: 'own-vol' }, t('own.volume')),
      this.volRange,
      this.volNumber,
    );
    this.volWrap.append(el('div', { class: 'collapse-in' }, volRow));
    this.soundBox.append(
      el(
        'div',
        { class: 'row' },
        icon('play'),
        el(
          'div',
          { class: 'lbl' },
          el('span', {}, t('own.sound')),
          el('small', {}, t('own.sound.hint')),
        ),
        this.soundSwitch,
      ),
      this.volWrap,
    );
  }

  /**
   * The lock-screen button, a switch: pressed while this theme's frame is on the lock screen, and
   * a press then takes it off (the previous picture comes back).
   */
  private renderLock(): void {
    const lock = this.actions.lock.state;
    const item = this.state?.themes.find((i) => i.id === this.state?.selectedId);
    const mine = lock.themeId !== null && lock.themeId === item?.id;
    const key = `${mine}`;
    if (this.lockButton.dataset['shown'] !== key) {
      this.lockButton.dataset['shown'] = key;
      clear(this.lockButton);
      this.lockButton.append(icon(mine ? 'check' : 'lock'), t(mine ? 'lock.on' : 'lock.btn'));
    }
    this.lockButton.title = item?.own?.missing
      ? t('lock.why.missing')
      : item?.own?.code !== undefined
        ? t('lock.why.code')
        : t(mine ? 'lock.on.title' : 'lock.btn.title');
    this.lockButton.setAttribute('aria-pressed', String(mine));
    this.lockButton.setAttribute('aria-busy', String(lock.busy));
  }

  private renderLook(item: ThemeItem | null): void {
    const own = item?.own;
    // A code theme has no picture to restyle.
    this.look.hidden = !own || own.code !== undefined;
    // Only a video that really has sound offers it (never a built-in, a photo or a code theme).
    this.soundBox.hidden = !own || own.code !== undefined || !own.hasAudio;
    if (!own || own.code !== undefined) return;
    const st = own.style;
    this.lookPalette.set(st.palette);
    if (document.activeElement !== this.lookDensity) this.lookDensity.value = String(st.cols);
    const span = COLS_MAX - COLS_MIN;
    this.lookDensity.style.setProperty('--fill', `${((st.cols - COLS_MIN) / span) * 100}%`);
    const g = gridFor(st.cols, { width: 16, height: 9 });
    setText(this.lookDensityHint, `${g.width} × ${g.height}`);
    this.lookCharset.set(st.charset);
    this.lookWeight.set(st.weight);
    this.lookFit.set(st.fit);
    // The volume folds away while the switch is off.
    this.soundSwitch.setAttribute('aria-checked', String(st.sound));
    if (document.activeElement !== this.volRange) this.volRange.value = String(st.volume);
    if (document.activeElement !== this.volNumber) this.volNumber.value = String(st.volume);
    this.volRange.style.setProperty('--fill', `${st.volume}%`);
    this.volWrap.toggleAttribute('data-open', st.sound);
    this.volWrap.inert = !st.sound;
  }

  // ---- thumbnails -----------------------------------------------------------------------------

  /**
   * One real still per theme, rendered once, one theme per idle slot so start-up is not blocked,
   * kept in memory as an object URL. A theme whose still fails simply has no thumbnail. An own
   * card is rendered again when its look or its file changes.
   */
  private queueThumbnails(items: readonly ThemeItem[]): void {
    if (this.asleep) return;
    for (const item of items) {
      // A code theme is never run just for a thumbnail: it gets the neutral placeholder.
      if (item.own?.code) continue;
      const key = item.own ? `${item.own.missing}|${lookKey(item.own.style)}` : 'static';
      if (this.thumbKeys.get(item.id) === key) continue;
      this.thumbKeys.set(item.id, key);
      // Back from a reload (a language change): the still drawn before it is shown at once.
      const kept = this.keptThumbs.get(item.id);
      this.keptThumbs.delete(item.id);
      if (kept && kept.key === key) {
        this.setThumb(item.id, kept.url);
        continue;
      }
      this.thumbQueue = this.thumbQueue.filter((q) => q.id !== item.id);
      this.thumbQueue.push(item);
    }
    if (!this.thumbBusy && this.thumbQueue.length > 0) this.runThumbnails();
  }

  private runThumbnails(): void {
    this.thumbBusy = true;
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
    const next = (): void => {
      const item = this.thumbQueue.shift();
      if (!item) {
        view.dispose();
        host.remove();
        this.thumbBusy = false;
        return;
      }
      // A short pause between themes keeps start-up free for the first frames.
      window.setTimeout(() => {
        failed = false;
        const missing = item.own?.missing === true;
        void (missing ? Promise.resolve(null) : this.renderThumb(view, host, item))
          .then((url) => {
            if (failed || url === null) throw new Error('no still');
            this.setThumb(item.id, url);
          })
          .catch(() => this.setThumb(item.id, null))
          .finally(next);
      }, 150);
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
    if (item.own) view.setOwnStyle(item.id, item.own.style);
    await view.setTheme(item.id);
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    view.renderStill(THUMB_SECONDS);
    const canvas = host.querySelector('canvas');
    if (!canvas) return null;
    // toBlob snapshots the canvas when it is called, in the task that drew it.
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'));
    return blob ? URL.createObjectURL(blob) : null;
  }

  /**
   * Keeps the list's stills for the page that loads next (the language change reloads the
   * window), so the list does not draw them again in front of the user. They live in the session
   * storage only across that reload: the next page takes them out as it starts.
   */
  stashThumbs(): void {
    const kept: Record<string, KeptThumb> = {};
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    for (const [id, refs] of this.items) {
      const img = refs.th.querySelector('img');
      const key = this.thumbKeys.get(id);
      if (!img || key === undefined || !img.complete || img.naturalWidth === 0) continue;
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      ctx.drawImage(img, 0, 0);
      kept[id] = { key, url: canvas.toDataURL('image/png') };
    }
    try {
      sessionStorage.setItem(THUMBS_KEY, JSON.stringify(kept));
    } catch {
      sessionStorage.removeItem(THUMBS_KEY); // too large: the stills are simply drawn again
    }
  }

  private setThumb(id: string, url: string | null): void {
    const refs = this.items.get(id);
    if (!refs) return;
    refs.th.querySelector('img')?.remove();
    refs.th.classList.remove('has');
    refs.root.classList.toggle('nothumb', url === null);
    if (url === null) return;
    const img = el('img', { alt: '', src: url, draggable: 'false' });
    refs.th.append(img);
    refs.th.classList.add('has');
    // A zone filled with this theme shows the still as soon as it exists.
    if (this.state) this.zones.render(this.state);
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
    const sel = s.selectedId === null ? undefined : this.items.get(s.selectedId)?.wrap;
    placeIndicator(this.listScroll, this.selInd, sel && !sel.hidden ? sel : null, 'y');
    const key = this.currentSegKey(s);
    placeIndicator(this.seg, this.segInd, this.segButtons.get(key) ?? null, 'x');
  }

  private currentSegKey(s: AppState): RunKey {
    const item = selectedItem(s);
    if (!item) return 'idle';
    const run = themeRunState(effRuns(s), item.id);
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
    window.addEventListener('blur', () => {
      this.focused = false;
      this.hidePeek();
      if (this.state) this.applyFps(this.state);
    });
    window.addEventListener('focus', () => {
      this.focused = true;
      if (this.state) this.applyFps(this.state);
    });
  }

  private peekAllowed(id: string): boolean {
    const s = this.state;
    const missing = s?.themes.find((i) => i.id === id)?.own?.missing === true;
    return (
      !!s &&
      s.tab === 'library' &&
      !s.clean &&
      s.selectedId !== id &&
      !this.paused &&
      !missing &&
      !document.body.classList.contains('zdragging')
    );
  }

  private ensurePeek(): void {
    window.clearTimeout(this.peekDisposeTimer);
    if (this.peekEl) {
      this.peekView ??= this.makePeekView();
      return;
    }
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
    this.peekHost = host;
    this.peekView = this.makePeekView();
  }

  /** One renderer for every hover: reduced grid, 12 fps, no live input. It is released a while after the last hover. */
  private makePeekView(): ThemeView {
    const view = new ThemeView({
      host: this.peekHost as HTMLElement,
      live: false,
      cols: PEEK_COLS,
      maxFps: PEEK_FPS,
      onError: (err) => console.error(err),
    });
    view.setGate(IDLE_GATE);
    return view;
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
    window.clearTimeout(this.peekDisposeTimer);
    this.peekDisposeTimer = window.setTimeout(() => {
      this.peekView?.dispose(); // the WebGL context is not kept for a hover that may never come
      this.peekView = null;
    }, PEEK_RELEASE_MS);
    this.actions.dispatch({ type: 'peek', id: null });
  }

  // ---- shell hooks ----------------------------------------------------------------------------

  /** Call before the first render when the window starts hidden. */
  sleepUntilShown(): void {
    this.asleep = true;
  }

  setPaused(paused: boolean): void {
    if (!paused && this.asleep) {
      // Shown for the first time: now the list gets its stills and the preview its theme.
      this.asleep = false;
      if (this.state) {
        this.queueThumbnails(this.state.themes);
        this.syncPreview(this.state, null);
      }
    }
    this.paused = paused;
    if (this.state) this.renderLinks(this.state, selectedItem(this.state));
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
      this.syncItems(s.themes);
    }
    const visible = visibleItems(s);
    const shown = new Set(visible.map((i) => i.id));
    for (const [id, refs] of this.items) {
      refs.wrap.hidden = !shown.has(id);
      if (refs.miss) refs.miss.hidden = s.themes.find((i) => i.id === id)?.own?.missing !== true;
      const selected = id === s.selectedId;
      setAttr(refs.root, 'aria-selected', selected);
      refs.root.tabIndex = selected || (s.selectedId === null && id === visible[0]?.id) ? 0 : -1;
      const onNames: string[] = [];
      for (const [rid, span] of refs.rx) {
        const live = reactionActive(s.settings, rid, id);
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
      const run = themeRunState(effRuns(s), id);
      refs.tag.hidden = run.kind === 'stopped';
      if (run.kind !== 'stopped') {
        // The monitor is in the tooltip (and in the status bar): the tag stays short so that the
        // name next to it is not cut, in either language.
        const text = run.kind === 'window' ? t('lib.tag.window') : t('lib.tag.wallpaper');
        refs.tag.title =
          run.kind === 'wallpaper' && s.monitors.length > 1
            ? t('lib.tag.wallpaperOn', { n: run.monitors.join(',') })
            : '';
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
    const none = s.themes.length > 0 && visible.length === 0;
    this.noResults.hidden = !none;
    if (none) setText(this.noResultsBody, t('lib.noResults.body', { query: s.query.trim() }));
    if (prev && prev.selectedId !== s.selectedId) {
      this.items.get(s.selectedId ?? '')?.root.scrollIntoView({ block: 'nearest' });
    }
  }

  /** Keeps the cards that are still listed (their thumbnails stay), adds new ones, drops gone ones. */
  private syncItems(items: readonly ThemeItem[]): void {
    const keep = new Set(items.map((i) => i.id));
    for (const [id, refs] of this.items) {
      if (keep.has(id)) continue;
      refs.wrap.remove();
      this.items.delete(id);
      this.thumbKeys.delete(id);
    }
    items.forEach((item, i) => {
      let refs = this.items.get(item.id);
      if (!refs) {
        refs = this.makeItem(item);
        this.items.set(item.id, refs);
      }
      setText(refs.label, this.names(item));
      const at = this.itemsHost.children[i] ?? null;
      if (at !== refs.wrap) this.itemsHost.insertBefore(refs.wrap, at);
    });
    this.queueThumbnails(items);
  }

  private renderStage(s: AppState, prev: AppState | null): void {
    const item = selectedItem(s);
    const empty = s.themes.length === 0;
    const missing = item?.own?.missing === true;
    this.veil.hidden = !(empty || missing);
    this.veilText.hidden = missing;
    this.previewHost.hidden = empty || missing;
    if (item && (!prev || prev.selectedId !== s.selectedId)) {
      const cell = THEMES[item.id]?.theme.cellAspect ?? 2 / 3;
      const aspect = (item.grid.cols * cell) / item.grid.rows;
      this.canvas.style.aspectRatio = String(aspect);
      this.canvas.style.width = `min(100%, ${(aspect * 100).toFixed(1)}cqh)`;
      this.canvas.title = t('preview.size', item.grid);
    }
    // Banner: a failed wallpaper (for the selected theme) or a plain notice.
    const failed = s.selectedId !== null && s.failures[s.selectedId] === true;
    const notice = !failed && !missing && s.notice !== null;
    const shown = missing || failed || notice;
    this.alert.toggleAttribute('data-open', shown);
    this.alert.inert = !shown;
    // Every notice looks the same (the owner's rule: a notice is amber); good news is only
    // announced politely instead of interrupting.
    this.alert.setAttribute('role', notice && s.noticeDone ? 'status' : 'alert');
    if (!shown) return; // the old text stays while the banner fades out
    this.alertTitle.textContent = missing
      ? t('own.missing.title')
      : failed
        ? t('fail.title')
        : s.notice;
    this.alertBody.textContent = missing ? t('own.missing.body') : failed ? t('fail.body') : '';
    this.alertBody.hidden = !(failed || missing);
    this.alertClose.hidden = missing;
    const mode = missing ? 'missing' : failed ? 'failed' : 'notice';
    if (this.alertButtons.dataset['mode'] === mode) return;
    this.alertButtons.dataset['mode'] = mode;
    clear(this.alertButtons);
    if (missing && item) {
      const relink = el('button', { type: 'button', class: 'btn small warn' }, t('own.relink'));
      relink.prepend(icon('folder'));
      relink.addEventListener('click', () => this.actions.relinkOwn(item.id));
      const drop = el('button', { type: 'button', class: 'btn small' }, t('own.remove'));
      drop.addEventListener('click', () => this.actions.removeOwn(item.id));
      append(this.alertButtons, [relink, drop]);
    } else if (failed) {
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
    // A picture whose file is gone has nothing to share until it is found again.
    this.shareButton.disabled = item.own?.missing === true;
    // A scene with code draws only inside its sandbox and a missing file draws nothing: no frame.
    this.lockButton.disabled = item.own?.missing === true || item.own?.code !== undefined;
    this.renderLock();
    setText(this.name, this.names(item));
    const desc = themeDescription(item.id, item.own?.code !== undefined);
    setText(this.desc, desc ?? '');
    const mainRow = MAIN_REACTION[item.id];
    const rowFor = mainRow === 'audio' ? 'audio' : 'typing';
    const mainOff =
      mainRow !== undefined &&
      item.reacts.includes(mainRow) &&
      !rowState(s.settings, rowFor, item.id).checked;
    this.mainOff.toggleAttribute('data-open', mainOff);
    this.mainOff.inert = !mainOff;
    if (mainOff && mainRow) {
      this.mainOffRow = rowFor;
      setText(this.mainOffText, t(mainRow === 'audio' ? 'main.off.audio' : 'main.off.typing'));
    }
    const run = themeRunState(effRuns(s), item.id);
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
    this.zones.render(s);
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
    const hasTime = declared.has('time');
    const hasLoad = declared.has('load');
    this.clockNotes.both.hidden = !(hasTime && hasLoad);
    this.clockNotes.time.hidden = !(hasTime && !hasLoad);
    this.clockNotes.load.hidden = !(hasLoad && !hasTime);
    for (const [id, refs] of this.rows) {
      const st = rowState(s.settings, id, s.selectedId);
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
    const v = reactionsFor(s.settings, s.selectedId).audioSensitivity;
    if (document.activeElement !== this.sensRange) this.sensRange.value = String(v);
    if (document.activeElement !== this.sensNumber) this.sensNumber.value = String(v);
    setText(this.sensValue, String(v));
    this.sensRange.style.setProperty('--fill', `${v}%`);
    const sensOn = rowState(s.settings, 'audio', s.selectedId).checked;
    this.sensWrap.toggleAttribute('data-open', sensOn);
    this.sensWrap.inert = !sensOn;
    this.pauseSwitch.setAttribute('aria-checked', String(s.settings.pauseFullscreen));
    // Out of the tab order and the reading order while closed.
    this.renderLook(item);
    this.renderLinks(s, item);
    this.drawer.inert = !drawerOpen(s) || s.clean;
  }

  /** The links of an own card, and the live meters while they can be seen. */
  private renderLinks(s: AppState, item: ThemeItem | null): void {
    const own = item?.own?.code === undefined ? item?.own : undefined;
    this.linksEd.root.hidden = !own;
    if (item && own) {
      this.linksEd.render(item.id, own.links, (row) => rowState(s.settings, row, item.id).checked);
    }
    const watch =
      own !== undefined && !own.missing && drawerOpen(s) && !s.clean && s.tab === 'library';
    this.watchMeters(watch && !this.paused);
  }

  /** One requestAnimationFrame loop while the drawer shows an own card; stopped otherwise. */
  private watchMeters(on: boolean): void {
    if (!on) {
      cancelAnimationFrame(this.meterRaf);
      this.meterRaf = 0;
      return;
    }
    if (this.meterRaf) return;
    const tick = (): void => {
      this.linksEd.meter(this.preview?.liveSources() ?? null);
      this.meterRaf = requestAnimationFrame(tick);
    };
    this.meterRaf = requestAnimationFrame(tick);
  }

  private syncPreview(s: AppState, prev: AppState | null): void {
    if (this.asleep) return;
    const item = selectedItem(s);
    const missing = item?.own?.missing === true;
    if (!this.preview && item && !missing) {
      this.preview = new ThemeView({
        host: this.previewHost,
        live: true,
        sound: true,
        onError: (err) => this.actions.themeError(err),
        onSceneRemove: (id) => this.actions.removeOwn(id),
      });
      this.preview.setPaused(this.paused);
    }
    const view = this.preview;
    if (!view) return;
    // The preview shows the selected theme with that theme's own reaction choices.
    if (!prev || prev.settings !== s.settings || prev.selectedId !== s.selectedId) {
      view.setGate(gateFromSettings(s.settings, s.selectedId));
    }
    // An own card restarts when its look changes; the player stays (see `ThemeView.setOwn`).
    const key = item && !missing ? `${item.id}|${item.own ? lookKey(item.own.style) : ''}` : null;
    if (item && key !== null && this.previewKey !== key) {
      const id = item.id;
      this.previewKey = key;
      if (item.own) view.setOwnStyle(id, item.own.style);
      void view.setTheme(id).catch((err: unknown) => {
        if (this.previewKey === key) this.actions.themeError(err);
      });
    } else if (key === null) this.previewKey = null;
    // The links apply on the next frame; no restart.
    if (item?.own && this.linksPushed !== item.own.links) {
      this.linksPushed = item.own.links;
      view.setOwnLinks(item.id, item.own.links);
    }
    view.setActive(s.tab === 'library' && item !== null && !missing && s.dialog === null);
    this.applyFps(s);
  }

  /** The preview's frame cap: the setting, and at most 30 while it is not the thing being watched. */
  private applyFps(s: AppState): void {
    const item = selectedItem(s);
    const base = saverFps(s.settings.frameRate || undefined, s.power);
    const elsewhere = item !== null && themeRunState(effRuns(s), item.id).kind !== 'stopped';
    this.preview?.setMaxFps(previewFps(base, this.focused && !elsewhere));
  }
}
