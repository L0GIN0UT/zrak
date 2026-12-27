/**
 * The permanent right panel of the selected theme. The picture slot, the name, the run control and
 * the monitor row stay; everything below them scrolls.
 */
import { t, themeDescription } from '../../copy';
import { splitName, type ThemeItem } from '../../model/library';
import type { LockScreenModel } from '../../model/lockscreen';
import type { SourceValues } from '../../model/reactions';
import { themeRunState } from '../../model/run-state';
import { effRuns, selectedItem, type Action, type AppState } from '../../model/state';
import type { ZonePreset } from '../../model/zones';
import type { OwnKind } from '../../theme-view';
import { clear, el, setText } from '../dom';
import { icon, type IconName } from '../icons';
import { placeIndicator } from '../motion';
import { ZonesPanel, type PickItem } from '../zones';
import { ColorPopover } from './color-popover';
import { CursorSection, type CursorRowActions } from './cursor-section';
import { OwnSettings, type OwnActions } from './own-settings';
import { SchemeSection, type SchemeActions } from './scheme-section';
import { ReactionsSection, type ReactionsActions } from './reactions';

export interface PanelActions
  extends ReactionsActions, OwnActions, SchemeActions, CursorRowActions {
  dispatch(a: Action): void;
  runStop(): void;
  runWindow(): void;
  runWallpaper(): void;
  zonePreset(preset: ZonePreset): void;
  zoneMove(index: number, value: number): void;
  zoneClear(zone: number): void;
  zoneAssign(zone: number, themeId: string): void;
  removeOwn(id: string): void;
  renameOwn(id: string, name: string): void;
  /** Opens the share sheet for a theme (a built-in one or the user's own). */
  shareSetup(id: string): void;
  /** Puts a still frame of a theme on the Windows lock screen. */
  setLockScreen(id: string): void;
  /** Takes the frame off the lock screen: the picture that was there before comes back. */
  clearLockScreen(): void;
  /** What the lock screen shows (the button reflects it). */
  lock: LockScreenModel;
}

export interface PanelHost {
  names(item: ThemeItem): string;
  catalog(): PickItem[];
  sources(): Readonly<SourceValues> | null;
}

const NAME_MAX = 120;

type RunKey = 'idle' | 'window' | 'wallpaper';

export class LibraryPanel {
  readonly root = el('aside', { class: 'panel', 'aria-label': t('a11y.selectedTheme') });
  /** Where the picture sits while the view is the grid. */
  readonly slot = el('div', { class: 'picslot' });
  /** Everything under the picture: it moves up as one when the picture leaves. */
  readonly rest = el('div', { class: 'prest' });
  readonly zones: ZonesPanel;
  private readonly name = el('h1', { class: 'mid-trunc' });
  private readonly desc = el('p', { class: 'desc' });
  private readonly nameInput = el('input', {
    type: 'text',
    class: 'rename',
    maxlength: NAME_MAX,
    'aria-label': t('own.rename.input'),
    autocomplete: 'off',
    spellcheck: 'false',
    hidden: true,
  });
  private readonly renameButton = el('button', {
    type: 'button',
    class: 'x',
    title: t('own.rename.title'),
    'aria-label': t('own.rename'),
  });
  private readonly removeButton = el('button', {
    type: 'button',
    class: 'x',
    title: t('own.remove.tip'),
    'aria-label': t('own.remove'),
  });
  private readonly seg = el('div', {
    class: 'seg',
    role: 'radiogroup',
    'aria-label': t('run.group'),
  });
  private readonly segInd = el('span', { class: 'slide-ind seg-ind', 'aria-hidden': 'true' });
  private readonly segButtons = new Map<RunKey, HTMLButtonElement>();
  private readonly wpLabel = el('span');
  private readonly winLabel = el('span');
  private readonly monSelect = el('select', { 'aria-label': t('run.monitor') });
  private readonly monLabel = el('label', { class: 'monsel' });
  private readonly runSr = el('span', { class: 'sr', 'aria-live': 'polite' });
  private readonly shareButton = el('button', {
    type: 'button',
    class: 'btn small',
    title: t('share.btn.title'),
  });
  private readonly lockButton = el('button', {
    type: 'button',
    class: 'btn small',
    'aria-pressed': 'false',
  });
  private readonly body = el('div', { class: 'pbody' });
  private readonly settings = el('div', { class: 'psettings' });
  private readonly reactions: ReactionsSection;
  private readonly own: OwnSettings;
  private readonly picker = new ColorPopover();
  private readonly scheme: SchemeSection;
  private readonly cursor: CursorSection;
  private state: AppState | null = null;
  private renaming: string | null = null;
  private shownId: string | null = null;
  private readonly kinds = new Map<string, OwnKind>();
  private readonly nameHead = el('span');
  private readonly nameTail = el('span');

  constructor(
    private readonly actions: PanelActions,
    private readonly host: PanelHost,
  ) {
    this.own = new OwnSettings(actions, () => host.sources(), this.picker);
    this.scheme = new SchemeSection(actions, this.picker);
    this.reactions = new ReactionsSection(actions, this.own.links);
    this.cursor = new CursorSection(actions);
    this.zones = new ZonesPanel(
      {
        open: (open) => actions.dispatch({ type: 'zones-open', open }),
        selectZone: (zone) => actions.dispatch({ type: 'zone-select', zone }),
        setPreset: (p) => actions.zonePreset(p),
        moveDivider: (i, v) => actions.zoneMove(i, v),
        clearZone: (z) => actions.zoneClear(z),
        assign: (z, id) => actions.zoneAssign(z, id),
      },
      (id) => {
        const item = this.state?.themes.find((i) => i.id === id);
        return item ? host.names(item) : id;
      },
      () => host.catalog(),
    );
    const head = el('div', { class: 'phead' }, this.buildTitle(), this.buildRun());
    const acts = this.buildActions();
    this.settings.append(
      acts,
      this.scheme.root,
      this.own.look,
      this.own.sound,
      this.reactions.root,
      this.cursor.root,
    );
    this.body.append(this.zones.root, this.settings);
    this.rest.append(head, this.body);
    this.root.append(this.slot, this.rest, this.picker.root);
    new ResizeObserver(() => this.placeIndicator()).observe(this.seg);
    document.fonts?.ready.then(() => this.placeIndicator()).catch(() => undefined);
    actions.lock.subscribe(() => this.renderLock());
  }

  private buildTitle(): HTMLElement {
    this.name.append(this.nameHead, this.nameTail);
    this.renameButton.append(icon('pencil'));
    this.removeButton.append(icon('trash'));
    this.renameButton.addEventListener('click', () => this.startRename());
    this.removeButton.addEventListener('click', () => {
      const id = this.state?.selectedId;
      if (id) this.actions.removeOwn(id);
    });
    this.nameInput.addEventListener('keydown', (e) => {
      if (e.code !== 'Enter' && e.code !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      this.endRename(e.code === 'Enter');
      this.renameButton.focus();
    });
    this.nameInput.addEventListener('blur', () => this.endRename(true));
    const top = el(
      'div',
      { class: 'title-top' },
      this.name,
      this.nameInput,
      this.renameButton,
      this.removeButton,
    );
    return el('div', { class: 'title' }, top, this.desc);
  }

  private buildRun(): HTMLElement {
    const defs: { key: RunKey; icon: IconName; label: HTMLElement; title: string }[] = [
      {
        key: 'idle',
        icon: 'stop',
        label: el('span', {}, t('run.stopped')),
        title: t('run.title.stop'),
      },
      { key: 'window', icon: 'window', label: this.winLabel, title: t('run.title.window') },
      { key: 'wallpaper', icon: 'wallpaper', label: this.wpLabel, title: t('run.title.wallpaper') },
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
      b.append(icon(d.icon), d.label);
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
    this.seg.prepend(this.segInd);
    this.monLabel.append(icon('monitor'), this.monSelect);
    this.monSelect.addEventListener('change', () => {
      const v = this.monSelect.value;
      this.actions.dispatch({ type: 'monitor-choice', value: v === 'all' ? 'all' : Number(v) });
    });
    return el(
      'div',
      { class: 'runctl' },
      this.seg,
      el('div', { class: 'monrow' }, this.monLabel, this.zones.toggle),
      this.runSr,
    );
  }

  private buildActions(): HTMLElement {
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
    return el('div', { class: 'acts' }, this.shareButton, this.lockButton);
  }

  private onRunClick(key: RunKey): void {
    const s = this.state;
    if (!s || s.attaching) return;
    if (selectedItem(s)?.own?.missing === true && key !== 'idle') return;
    if (key === 'idle') this.actions.runStop();
    else if (key === 'window') this.actions.runWindow();
    else this.actions.runWallpaper();
  }

  /** Turns the name into a field (own files only); Enter or leaving it saves, Escape does not. */
  startRename(): void {
    const s = this.state;
    const item = s ? selectedItem(s) : null;
    if (!item?.own || this.renaming !== null) return;
    this.renaming = item.id;
    this.nameInput.value = item.name;
    this.name.hidden = true;
    this.nameInput.hidden = false;
    this.nameInput.focus();
    this.nameInput.select();
  }

  private endRename(save: boolean): void {
    const id = this.renaming;
    if (id === null) return;
    this.renaming = null;
    const name = this.nameInput.value.trim();
    const old = this.state?.themes.find((i) => i.id === id)?.name;
    this.nameInput.hidden = true;
    this.name.hidden = false;
    if (save && name !== '' && name !== old) this.actions.renameOwn(id, name);
  }

  /**
   * The lock-screen button, a switch: pressed while this theme's frame is on the lock screen, and
   * a press then takes it off (the previous picture comes back).
   */
  private renderLock(): void {
    const lock = this.actions.lock.state;
    const item = this.state ? selectedItem(this.state) : null;
    const mine = lock.themeId !== null && lock.themeId === item?.id;
    const shown = `${mine}`;
    if (this.lockButton.dataset['shown'] !== shown) {
      this.lockButton.dataset['shown'] = shown;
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

  render(s: AppState): void {
    this.state = s;
    const item = selectedItem(s);
    this.root.hidden = item === null;
    if (this.shownId !== s.selectedId) {
      this.shownId = s.selectedId;
      this.body.scrollTop = 0;
    }
    if (this.renaming !== null && this.renaming !== s.selectedId) this.endRename(false);
    const seen = s.tab === 'library' && !s.clean && s.dialog === null;
    this.picker.keepFor(seen ? s.selectedId : null);
    this.scheme.render(s);
    this.own.render(s, item);
    this.reactions.render(s);
    this.cursor.render(s);
    if (!item) return;
    const missing = item.own?.missing === true;
    // A file that is gone has nothing to run, share or tune until it is found again.
    this.settings.inert = missing;
    this.body.classList.toggle('off', missing);
    this.monSelect.disabled = missing;
    this.zones.toggle.disabled = missing;
    this.shareButton.disabled = missing;
    // A scene with code draws only inside its sandbox and a missing file draws nothing: no frame.
    this.lockButton.disabled = missing || item.own?.code !== undefined;
    this.renderLock();
    const name = this.host.names(item);
    const [head, tail] = splitName(name);
    setText(this.nameHead, head);
    setText(this.nameTail, tail);
    this.name.title = name;
    this.renderDescription(item);
    this.renameButton.hidden = !item.own;
    this.removeButton.hidden = !item.own;
    this.renderRun(s, item);
    this.zones.render(s);
    this.placeIndicator();
  }

  private renderDescription(item: ThemeItem): void {
    const desc = item.own?.missing
      ? ''
      : (themeDescription(item.id, item.own?.code !== undefined, this.kinds.get(item.id)) ?? '');
    setText(this.desc, desc);
    this.desc.title = desc;
  }

  /** The preview has opened an own file: its description can say what it is. */
  setOwnKind(id: string, kind: OwnKind): void {
    this.kinds.set(id, kind);
    const item = this.state ? selectedItem(this.state) : null;
    if (item?.id === id) this.renderDescription(item);
  }

  private renderRun(s: AppState, item: ThemeItem): void {
    const run = themeRunState(effRuns(s), item.id);
    const attaching = s.attaching?.themeId === item.id;
    const failed = s.failures[item.id] === true;
    // While a wallpaper is being attached it is the current choice.
    const current: RunKey = attaching ? 'wallpaper' : run.kind === 'stopped' ? 'idle' : run.kind;
    document.body.setAttribute('data-state', attaching ? 'attaching' : failed ? 'failed' : current);
    const missing = item.own?.missing === true;
    for (const [key, b] of this.segButtons) {
      const on = key === current;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
      b.setAttribute('aria-disabled', String(s.attaching !== null || (missing && key !== 'idle')));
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

  private placeIndicator(): void {
    const s = this.state;
    if (!s) return;
    const checked = this.seg.querySelector<HTMLElement>('[aria-checked="true"]');
    placeIndicator(this.seg, this.segInd, checked, 'x');
  }

  private fillMonitors(s: AppState): void {
    const shape = JSON.stringify([s.monitors.map((m) => [m.index, m.primary]), s.monitorChoice]);
    if (this.monSelect.dataset['shape'] === shape) return;
    this.monSelect.dataset['shape'] = shape;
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

  setPaused(paused: boolean): void {
    this.own.setPaused(paused);
  }
}
