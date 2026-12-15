/**
 * Fades on the edges of a scroller that has more to show that way, so it's plain there's
 * more without a scrollbar to say so: `data-more` names the ways ("top bottom", "end"), and
 * the .scroll-fade class (components.css) fades those edges out, up and down or sideways.
 * It's worked out again as it scrolls, as it or anything in it changes size, and when asked
 * (update), after its content changes.
 */

/** A scroller's sizes, as an element has them. */
export interface Scrolled {
  scrollTop: number;
  scrollLeft: number;
  scrollHeight: number;
  scrollWidth: number;
  clientHeight: number;
  clientWidth: number;
}

/** Less than this left to scroll is none: rounding leaves a pixel or so at either end. */
const SLACK = 2;

/** The ways a scroller has more to show: 'top', 'bottom', 'start' and 'end', in that order, space-separated. */
export function moreOf(el: Scrolled): string {
  return [
    el.scrollTop > SLACK ? 'top' : '',
    el.scrollTop + el.clientHeight < el.scrollHeight - SLACK ? 'bottom' : '',
    el.scrollLeft > SLACK ? 'start' : '',
    el.scrollLeft + el.clientWidth < el.scrollWidth - SLACK ? 'end' : '',
  ]
    .filter(Boolean)
    .join(' ');
}

export interface ScrollFades {
  /** Works it out again now, after the content changed. */
  update(): void;
  disconnect(): void;
}

/** Keeps `el`'s data-more up to date. */
export function watchScrollFades(el: HTMLElement): ScrollFades {
  let frame = 0;
  const update = () => {
    const more = moreOf(el);
    if (more) el.dataset.more = more;
    else delete el.dataset.more;
  };
  const soon = () => {
    if (typeof requestAnimationFrame !== 'function') return update();
    if (!frame) {
      frame = requestAnimationFrame(() => {
        frame = 0;
        update();
      });
    }
  };
  el.addEventListener('scroll', soon, { passive: true });
  // its own size, and its content's: a chart drawn, a line shown
  const sizes = typeof ResizeObserver === 'function' ? new ResizeObserver(soon) : null;
  sizes?.observe(el);
  for (const child of Array.from(el.children)) sizes?.observe(child);
  update();
  return {
    update,
    disconnect() {
      el.removeEventListener('scroll', soon);
      sizes?.disconnect();
      if (frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
    },
  };
}
