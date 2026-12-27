/** Small motion helpers. The CSS owns durations and curves (tokens); these only move things. */

export const reducedMotion = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches;

function cssTime(name: string, fallback: number): number {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const n = Number.parseFloat(v);
  if (!Number.isFinite(n)) return fallback;
  return v.endsWith('ms') ? n : n * 1000;
}

/** A duration token in ms (0 under reduced motion). */
export const duration = (token: string, fallback: number): number =>
  reducedMotion() ? 0 : cssTime(token, fallback);

export const cssVar = (name: string, fallback: string): string =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

/**
 * Moves one shared indicator under `target` (transform + width, the CSS transition does the glide).
 * The first placement and placements while the host is hidden jump without animation.
 */
export function placeIndicator(
  host: HTMLElement,
  indicator: HTMLElement,
  target: HTMLElement | null,
  axis: 'x' | 'y' = 'x',
): void {
  if (!target || target.offsetParent === null) {
    indicator.dataset['ready'] = '';
    indicator.style.opacity = '0';
    return;
  }
  const first = indicator.dataset['ready'] !== '1';
  if (first) indicator.classList.add('jump');
  if (axis === 'x') {
    indicator.style.width = `${target.offsetWidth}px`;
    indicator.style.transform = `translateX(${target.offsetLeft}px)`;
  } else {
    indicator.style.height = `${target.offsetHeight}px`;
    indicator.style.transform = `translateY(${target.offsetTop}px)`;
  }
  indicator.style.opacity = '1';
  if (first) {
    void indicator.offsetWidth; // commit the position without a transition
    indicator.classList.remove('jump');
    indicator.dataset['ready'] = '1';
  }
  void host;
}

/**
 * FLIP for one element whose layout box changes between `before` and now: it appears to travel from
 * the old box to the new one by transform alone, so its real size changes once, not per frame.
 * Returns the running animation (or null).
 */
export function flipFrom(el: HTMLElement, before: DOMRect, time?: number): Animation | null {
  const ms = reducedMotion() ? 0 : (time ?? duration('--t-layout', 260));
  if (ms === 0) return null;
  const after = el.getBoundingClientRect();
  if (after.width === 0 || after.height === 0 || before.width === 0) return null;
  const dx = before.left - after.left;
  const dy = before.top - after.top;
  const sx = before.width / after.width;
  const sy = before.height / after.height;
  if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(sx - 1) < 0.01 && Math.abs(sy - 1) < 0.01) {
    return null;
  }
  return el.animate(
    [
      { transformOrigin: '0 0', transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` },
      { transformOrigin: '0 0', transform: 'none' },
    ],
    { duration: ms, easing: cssVar('--ease-drawer', 'ease-out') },
  );
}

/** Fades an element in (page change). */
export function fadeIn(el: HTMLElement): void {
  const ms = duration('--t-page', 140);
  if (ms === 0) return;
  el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms, easing: 'ease-out' });
}
