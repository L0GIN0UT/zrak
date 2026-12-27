/**
 * The picture of the selected theme: one element with the one renderer in it, moved between the
 * panel and the stage. It carries its own controls, the missing-file veil and the notices.
 */
import { t } from '../../copy';
import type { ThemeItem } from '../../model/library';
import { lookKey } from '../../model/own';
import { saverFps } from '../../model/power';
import type { ReactionLink } from '../../model/reactions';
import { themeRunState } from '../../model/run-state';
import { gateFromSettings } from '../../model/settings-model';
import { effRuns, selectedItem, type Action, type AppState } from '../../model/state';
import { ThemeView, type OwnKind } from '../../theme-view';
import { append, clear, el } from '../dom';
import { icon } from '../icons';
import { duration } from '../motion';

/** A preview nobody is looking at closely (window unfocused, theme running elsewhere). */
const BACKGROUND_FPS = 30;
/** Reading an own file says so only when it takes longer than this. */
const READING_AFTER_MS = 300;
/** The small preview draws more pixels than it shows, so whole-pixel cells still fill it. */
const OVERSAMPLE = 2;

/** The frame cap of the preview: `base` (absent = display rate), at most 30 when `watched` is false. Pure. */
export function previewFps(base: number | undefined, watched: boolean): number | undefined {
  if (watched) return base;
  return Math.min(base ?? BACKGROUND_FPS, BACKGROUND_FPS);
}

export interface PreviewActions {
  dispatch(a: Action): void;
  runWindow(): void;
  runWallpaper(): void;
  relinkOwn(id: string): void;
  removeOwn(id: string): void;
  themeError(err: unknown): void;
  /** Reading the selected own file takes long enough to say so on its card too. */
  reading(id: string, on: boolean): void;
  /** An own file has been opened: it is a video or a photo. */
  opened(id: string, kind: OwnKind): void;
}

export class Preview {
  readonly root = el('div', { class: 'pic' });
  readonly cleanButton = el('button', {
    type: 'button',
    class: 'btn small onpic icon-only',
    title: t('preview.cleanTitle'),
    'aria-label': t('preview.clean'),
  });
  readonly expandButton = el('button', {
    type: 'button',
    class: 'btn small onpic',
    title: t('preview.expandTitle'),
  });
  private readonly host = el('div', { class: 'shot' });
  private readonly tools = el('div', { class: 'tools' });
  private readonly veil = el('div', { class: 'veil', hidden: true });
  private readonly veilTitle = el('b');
  private readonly veilBody = el('span');
  private readonly veilButtons = el('span', { class: 'btns' });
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
  private view: ThemeView | null = null;
  private themeStamp: string | null = null;
  private linksPushed: readonly ReactionLink[] | null = null;
  private strengthPushed: number | null = null;
  private readingId: string | null = null;
  private readingTimer = 0;
  private focused = document.hasFocus();
  private paused = false;
  private asleep = false;
  private state: AppState | null = null;

  constructor(
    private readonly actions: PreviewActions,
    private readonly names: (item: ThemeItem) => string,
  ) {
    this.cleanButton.append(icon('expand'));
    this.expandButton.append(icon('panel'), t('preview.expand'));
    this.cleanButton.addEventListener('click', (e) =>
      this.actions.dispatch({ type: 'clean', on: true, instant: e.detail === 0 }),
    );
    this.expandButton.addEventListener('click', (e) =>
      this.actions.dispatch({ type: 'view', view: 'expanded', instant: e.detail === 0 }),
    );
    this.tools.append(this.cleanButton, this.expandButton);
    this.veil.append(this.veilTitle, this.veilBody, this.veilButtons);
    this.alertClose.append(icon('close'));
    this.alertClose.addEventListener('click', () => this.dismiss());
    this.alert.append(
      icon('alert'),
      el('div', { class: 'msg' }, this.alertTitle, this.alertBody),
      this.alertButtons,
      this.alertClose,
    );
    this.root.append(this.host, this.tools, this.veil, this.alert);
    this.root.addEventListener('dblclick', (e) => {
      if ((e.target as HTMLElement).closest('button, .alert')) return;
      this.actions.dispatch({ type: 'clean', on: !(this.state?.clean ?? false) });
    });
    window.addEventListener('blur', () => this.setFocused(false));
    window.addEventListener('focus', () => this.setFocused(true));
  }

  get themeView(): ThemeView | null {
    return this.view;
  }

  private setFocused(focused: boolean): void {
    this.focused = focused;
    if (this.state) this.applyFps(this.state);
  }

  private dismiss(): void {
    const s = this.state;
    if (!s) return;
    if (s.selectedId !== null && s.failures[s.selectedId] === true) {
      this.actions.dispatch({ type: 'dismiss-failure', themeId: s.selectedId });
    } else this.actions.dispatch({ type: 'notice', text: null });
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.view?.setPaused(paused);
  }

  /** The window starts hidden: the theme is not loaded until it is shown. */
  sleep(): void {
    this.asleep = true;
  }

  wake(): void {
    if (!this.asleep) return;
    this.asleep = false;
    if (this.state) this.sync(this.state, null);
  }

  render(s: AppState, prev: AppState | null): void {
    this.state = s;
    this.renderVeil(s);
    this.renderAlert(s);
    const item = selectedItem(s);
    if (item) this.root.title = t('preview.size', item.grid);
    this.tools.hidden =
      s.clean || s.view === 'expanded' || item === null || item.own?.missing === true;
    this.sync(s, prev);
  }

  private renderVeil(s: AppState): void {
    const item = selectedItem(s);
    const missing = item?.own?.missing === true;
    const reading = !missing && item !== null && this.readingId === item.id;
    this.veil.hidden = !(missing || reading);
    this.host.hidden = missing;
    this.veil.classList.toggle('reading', reading);
    if (this.veil.hidden) return;
    this.veilTitle.textContent = missing ? t('own.missing.title') : t('lib.reading');
    this.veilBody.textContent = missing ? t('own.missing.body') : '';
    const mode = missing && item ? item.id : '';
    if (this.veilButtons.dataset['mode'] === mode) return;
    this.veilButtons.dataset['mode'] = mode;
    clear(this.veilButtons);
    if (!missing || !item) return;
    const relink = el('button', { type: 'button', class: 'btn small warn' }, t('own.relink'));
    relink.prepend(icon('folder'));
    relink.addEventListener('click', () => this.actions.relinkOwn(item.id));
    const drop = el('button', { type: 'button', class: 'btn small' }, t('own.remove.short'));
    drop.addEventListener('click', () => this.actions.removeOwn(item.id));
    append(this.veilButtons, [relink, drop]);
  }

  /** Banner: a failed wallpaper (for the selected theme) or a plain notice. */
  private renderAlert(s: AppState): void {
    const failed = s.selectedId !== null && s.failures[s.selectedId] === true;
    const notice = !failed && s.notice !== null;
    const shown = failed || notice;
    this.alert.toggleAttribute('data-open', shown);
    this.alert.inert = !shown;
    // Every notice looks the same (the owner's rule: a notice is amber); good news is only
    // announced politely instead of interrupting.
    this.alert.setAttribute('role', notice && s.noticeDone ? 'status' : 'alert');
    if (!shown) return; // the old text stays while the banner fades out
    this.alertTitle.textContent = failed ? t('fail.title') : s.notice;
    this.alertBody.textContent = failed ? t('fail.body') : '';
    this.alertBody.hidden = !failed;
    const mode = failed ? 'failed' : 'notice';
    if (this.alertButtons.dataset['mode'] === mode) return;
    this.alertButtons.dataset['mode'] = mode;
    clear(this.alertButtons);
    if (!failed) return;
    const retry = el('button', { type: 'button', class: 'btn small warn' }, t('fail.retry'));
    retry.prepend(icon('refresh'));
    retry.addEventListener('click', () => this.actions.runWallpaper());
    const win = el('button', { type: 'button', class: 'btn small' }, t('fail.window'));
    win.addEventListener('click', () => this.actions.runWindow());
    append(this.alertButtons, [retry, win]);
  }

  private setReading(id: string | null): void {
    window.clearTimeout(this.readingTimer);
    const before = this.readingId;
    this.readingId = null;
    if (before !== null) this.actions.reading(before, false);
    if (id === null) return;
    this.readingTimer = window.setTimeout(() => {
      this.readingId = id;
      this.actions.reading(id, true);
      if (this.state) this.renderVeil(this.state);
    }, READING_AFTER_MS);
  }

  private sync(s: AppState, prev: AppState | null): void {
    if (this.asleep) return;
    const item = selectedItem(s);
    const missing = item?.own?.missing === true;
    const created = !this.view && item !== null && !missing;
    if (created) {
      this.view = new ThemeView({
        host: this.host,
        live: true,
        sound: true,
        oversample: OVERSAMPLE,
        onError: (err) => this.actions.themeError(err),
        onSceneRemove: (id) => this.actions.removeOwn(id),
      });
      this.view.setPaused(this.paused);
    }
    const view = this.view;
    if (!view) return;
    view.setSchemes(s.settings.themeSchemes);
    // The preview shows the selected theme with that theme's own reaction choices.
    if (created || !prev || prev.settings !== s.settings || prev.selectedId !== s.selectedId) {
      view.setGate(gateFromSettings(s.settings, s.selectedId));
    }
    // An own card restarts when its look changes; the player stays (see `ThemeView.setOwn`).
    const stamp = item && !missing ? `${item.id}|${item.own ? lookKey(item.own.style) : ''}` : null;
    if (item && stamp !== null && this.themeStamp !== stamp) {
      const id = item.id;
      const changed = this.themeStamp?.split('|')[0] !== id;
      const swapped = changed && this.themeStamp !== null;
      this.themeStamp = stamp;
      const inPlace = item.own ? view.setOwnStyle(id, item.own.style) : false;
      if (changed) this.setReading(item.own ? id : null);
      // Only the colours of the picture on screen changed: it is already redrawn with them.
      if (!inPlace || changed)
        void view
          .setTheme(id)
          .then(() => {
            if (this.themeStamp !== stamp) return;
            if (swapped) this.fadeIn();
            const kind = view.ownKind;
            if (kind) this.actions.opened(id, kind);
          })
          .catch((err: unknown) => {
            if (this.themeStamp === stamp) this.actions.themeError(err);
          })
          .finally(() => {
            if (this.themeStamp !== stamp) return;
            this.setReading(null);
            if (this.state) this.renderVeil(this.state);
          });
    } else if (stamp === null) {
      this.themeStamp = null;
      this.setReading(null);
    }
    // The strength and the links apply on the next frame; no restart.
    if (item?.own && this.strengthPushed !== item.own.style.strength) {
      this.strengthPushed = item.own.style.strength;
      view.setOwnStyle(item.id, item.own.style);
    }
    if (item?.own && this.linksPushed !== item.own.links) {
      this.linksPushed = item.own.links;
      view.setOwnLinks(item.id, item.own.links);
    }
    view.setActive(s.tab === 'library' && item !== null && !missing && s.dialog === null);
    this.root.setAttribute('aria-label', item ? this.names(item) : t('a11y.stage'));
    this.applyFps(s);
  }

  /** Another theme's picture comes in instead of snapping. */
  private fadeIn(): void {
    const ms = duration('--t-page', 140);
    if (ms > 0) this.host.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms });
  }

  /** The preview's frame cap: the setting, and at most 30 while it is not the thing being watched. */
  private applyFps(s: AppState): void {
    const item = selectedItem(s);
    const base = saverFps(s.settings.frameRate || undefined, s.power);
    const elsewhere = item !== null && themeRunState(effRuns(s), item.id).kind !== 'stopped';
    this.view?.setMaxFps(previewFps(base, this.focused && !elsewhere));
  }
}
