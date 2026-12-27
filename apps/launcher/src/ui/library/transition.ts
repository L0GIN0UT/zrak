/**
 * The motion between the grid view, the expanded view and clean mode (SPEC section 3). The DOM
 * switches at once; what moves is animated from where it was on screen, so a new command in the
 * middle of a move continues from there. Keyboard commands and reduced motion switch with none.
 */
import { cssVar, duration, flipFrom } from '../motion';

export interface Stage {
  /** The one picture element. */
  picture: HTMLElement;
  /** The panel block that takes the picture's place when it leaves. */
  rest: HTMLElement;
  /** The cards column: the grid, or the strip. */
  cards: HTMLElement;
  stageColumn: HTMLElement;
  stageBar: HTMLElement;
  /** What clean mode hides. */
  panels(): HTMLElement[];
}

export type Layout = 'grid' | 'expanded' | 'clean';

const EXPAND_MS = 240;
const COLLAPSE_MS = 200;
const FADE_OUT_MS = 140;
const FADE_IN_MS = 180;
const BAR_DELAY_MS = 60;
const STRIP_SHIFT_PX = 8;

export class ViewTransition {
  private before: { picture: DOMRect; restTop: number } | null = null;
  private ghosts: HTMLElement[] = [];
  private running: Animation[] = [];
  private flight: Animation | null = null;
  /** Where the focus was before the DOM changed. */
  focused: Element | null = null;

  constructor(private readonly stage: Stage) {}

  /** Call before the DOM changes: remembers what is on screen now. */
  capture(from: Layout, to: Layout, instant: boolean): void {
    this.focused = document.activeElement;
    const { picture, rest } = this.stage;
    this.before = null;
    this.clearGhosts();
    if (instant || duration('--t-enter', FADE_IN_MS) === 0) return;
    this.before = {
      picture: picture.getBoundingClientRect(),
      restTop: rest.getBoundingClientRect().top,
    };
    if (to === 'clean') for (const panel of this.stage.panels()) this.ghost(panel);
    else if (from === 'grid' && to === 'expanded') this.ghost(this.stage.cards);
    else if (from === 'expanded' && to === 'grid') {
      this.ghost(this.stage.cards);
      this.ghost(this.stage.stageBar);
    }
  }

  /** Call after the DOM has changed. */
  play(from: Layout, to: Layout): void {
    for (const a of this.running) a.cancel();
    this.running = [];
    const before = this.before;
    this.before = null;
    if (!before) return;
    const { picture, rest, cards, stageColumn, stageBar } = this.stage;
    const easing = cssVar('--ease-out', 'ease-out');
    const travel = to === 'grid' ? COLLAPSE_MS : EXPAND_MS;

    const flight = flipFrom(picture, before.picture, travel);
    if (flight) {
      // The picture crosses the panel on its way: it goes over it, not under.
      stageColumn.classList.add('flying');
      this.flight = flight;
      // A cancelled flight ends after its successor started: only the latest one lands.
      this.track(flight, () => {
        if (this.flight === flight) stageColumn.classList.remove('flying');
      });
    }
    const dy = before.restTop - rest.getBoundingClientRect().top;
    if (to !== 'clean' && from !== 'clean' && Math.abs(dy) >= 1) {
      this.track(
        rest.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], {
          duration: travel,
          easing: cssVar('--ease-drawer', 'ease-out'),
        }),
      );
    }
    for (const g of this.ghosts) {
      const fade = g.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: FADE_OUT_MS,
        easing: 'linear', // a strong ease-out would be gone within a couple of frames
        fill: 'forwards',
      });
      this.track(fade, () => g.remove());
    }
    const enter = (node: HTMLElement, shift: number, delay = 0, ms = FADE_IN_MS): void => {
      this.track(
        node.animate(
          [
            { opacity: 0, transform: `translateX(${shift}px)` },
            { opacity: 1, transform: 'none' },
          ],
          { duration: ms, delay, easing, fill: 'backwards' },
        ),
      );
    };
    if (to === 'expanded') {
      if (from === 'grid') enter(cards, -STRIP_SHIFT_PX);
      enter(stageBar, 0, BAR_DELAY_MS);
    } else if (to === 'grid' && from === 'expanded') enter(cards, 0, 0, COLLAPSE_MS);
    if (from === 'clean') for (const panel of this.stage.panels()) enter(panel, 0);
  }

  private track(animation: Animation, done: () => void = () => undefined): void {
    this.running.push(animation);
    animation.finished.then(done).catch(done);
  }

  /** A still copy of a panel that is about to disappear, to fade out in its place. */
  private ghost(node: HTMLElement): void {
    const r = node.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return;
    const g = node.cloneNode(true) as HTMLElement;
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
    // The clone keeps the class names, which the new layout hides: keep the old display.
    g.style.setProperty('display', getComputedStyle(node).display, 'important');
    document.body.append(g);
    // A scrolled column keeps its place in the copy.
    const from = node.querySelectorAll('.gridscroll, .pbody');
    g.querySelectorAll('.gridscroll, .pbody').forEach((copy, i) => {
      copy.scrollTop = from[i]?.scrollTop ?? 0;
    });
    this.ghosts.push(g);
  }

  private clearGhosts(): void {
    for (const g of this.ghosts) g.remove();
    this.ghosts = [];
  }
}
