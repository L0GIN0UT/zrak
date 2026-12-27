/**
 * The picture of a hovered card comes alive in place: one renderer for every card, reduced grid,
 * 12 fps, no live input. It is released a while after the last hover.
 */
import { t } from '../../copy';
import { IDLE_GATE } from '../../model/settings-model';
import type { SchemeChoices } from '../../model/scheme';
import { ThemeView } from '../../theme-view';
import { el } from '../dom';
import { reducedMotion } from '../motion';
import type { ThemeCard } from './card';

const DELAY_MS = 200;
const COLS = 84;
const FPS = 12;
const RELEASE_MS = 3000;
const STILL_SECONDS = 2;

export interface LiveCardHost {
  allowed(card: ThemeCard): boolean;
  /** Tells the page which card is live (Escape ends it). */
  changed(id: string | null): void;
}

export class LiveCard {
  private readonly box = el('span', { class: 'live-view' });
  private readonly label = el('span', { class: 'mark live-mark' }, t('lib.live', { n: FPS }));
  private view: ThemeView | null = null;
  private timer = 0;
  private releaseTimer = 0;
  private current: string | null = null;
  /** Counts shows and hides: a load that answers late belongs to none of the newer ones. */
  private turn = 0;
  private paused = false;
  private schemes: SchemeChoices = {};

  constructor(private readonly host: LiveCardHost) {}

  get id(): string | null {
    return this.current;
  }

  over(card: ThemeCard): void {
    if (card.id === this.current) return;
    this.hide();
    if (!this.host.allowed(card)) return;
    this.timer = window.setTimeout(() => this.show(card), DELAY_MS);
  }

  private show(card: ThemeCard): void {
    if (!this.host.allowed(card)) return;
    window.clearTimeout(this.releaseTimer);
    this.current = card.id;
    const turn = ++this.turn;
    if (!this.view) {
      this.view = new ThemeView({
        host: this.box,
        live: false,
        cols: COLS,
        maxFps: FPS,
        onError: (err) => console.error(err),
      });
      this.view.setGate(IDLE_GATE);
      this.view.setPaused(this.paused);
    }
    const view = this.view;
    view.setSchemes(this.schemes);
    const still = reducedMotion();
    this.box.classList.remove('on');
    card.picture.append(this.box, this.label);
    this.label.hidden = still;
    this.host.changed(card.id);
    void view
      .setTheme(card.id)
      .then(() => {
        if (this.turn !== turn) return;
        if (still) {
          view.setActive(false);
          view.renderStill(STILL_SECONDS);
        } else view.setActive(true);
        requestAnimationFrame(() => {
          if (this.turn === turn) this.box.classList.add('on');
        });
      })
      .catch((err: unknown) => {
        console.error(err);
        if (this.turn === turn) this.hide();
      });
  }

  /** Ends the live picture. Safe to call at any time. */
  hide(): void {
    window.clearTimeout(this.timer);
    if (this.current === null) return;
    this.current = null;
    this.turn++;
    this.view?.setActive(false);
    this.box.remove();
    this.label.remove();
    window.clearTimeout(this.releaseTimer);
    this.releaseTimer = window.setTimeout(() => {
      this.view?.dispose(); // the GPU context is not kept for a hover that may never come
      this.view = null;
    }, RELEASE_MS);
    this.host.changed(null);
  }

  setSchemes(schemes: SchemeChoices): void {
    this.schemes = schemes;
    this.view?.setSchemes(schemes);
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.view?.setPaused(paused);
    if (paused) this.hide();
  }
}
