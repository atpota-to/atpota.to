// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindModal, CLOSE_WAIT_MS, closeModal, openModal } from '../src/scripts/modal.js';
import { moreOf, watchScrollFades } from '../src/scripts/scroll-fades.js';

// Detail panels: a header that stays put, a body that scrolls under it with fades and a
// hint while there's more, and easing in and out.

const sizes = (over: Partial<Record<'scrollTop' | 'scrollLeft' | 'scrollHeight' | 'scrollWidth' | 'clientHeight' | 'clientWidth', number>>) => ({
  scrollTop: 0, scrollLeft: 0, scrollHeight: 400, scrollWidth: 300, clientHeight: 400, clientWidth: 300, ...over,
});

/** Gives an element the sizes a browser would, for jsdom, which has none. */
function sized(el: HTMLElement, s: ReturnType<typeof sizes>): void {
  for (const [k, v] of Object.entries(s)) Object.defineProperty(el, k, { configurable: true, writable: k.startsWith('scroll') && !k.endsWith('Height') && !k.endsWith('Width'), value: v });
}

describe('scroll fades', () => {
  it('names the ways there is more to scroll', () => {
    expect(moreOf(sizes({}))).toBe('');
    expect(moreOf(sizes({ scrollHeight: 900 }))).toBe('bottom');
    expect(moreOf(sizes({ scrollHeight: 900, scrollTop: 200 }))).toBe('top bottom');
    expect(moreOf(sizes({ scrollHeight: 900, scrollTop: 500 }))).toBe('top');
    // a pixel left over from rounding is none
    expect(moreOf(sizes({ scrollHeight: 901, scrollTop: 500 }))).toBe('top');
    expect(moreOf(sizes({ scrollWidth: 800 }))).toBe('end');
    expect(moreOf(sizes({ scrollWidth: 800, scrollLeft: 100, scrollHeight: 900 }))).toBe('bottom start end');
  });

  it('keeps data-more up to date as it scrolls', () => {
    const el = document.createElement('div');
    sized(el, sizes({ scrollHeight: 900 }));
    const fades = watchScrollFades(el);
    expect(el.dataset.more).toBe('bottom');
    el.scrollTop = 500;
    fades.update();
    expect(el.dataset.more).toBe('top');
    sized(el, sizes({}));
    fades.update();
    expect(el.hasAttribute('data-more')).toBe(false);
    fades.disconnect();
  });
});

const PANEL = `
  <dialog class="modal" data-test-dialog>
    <div class="modal__head"><h2 class="modal__title">pds.example</h2><button type="button" data-modal-close>close</button></div>
    <div class="modal__body scroll-fade" data-modal-body><p>a long story</p></div>
    <button type="button" class="modal__more" data-modal-more tabindex="-1" aria-hidden="true"></button>
  </dialog>`;

describe('a modal detail panel', () => {
  let dialog: HTMLDialogElement;
  beforeEach(() => {
    document.body.innerHTML = PANEL;
    dialog = document.querySelector<HTMLDialogElement>('[data-test-dialog]')!;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('opens and closes, at once where nothing animates', () => {
    const modal = bindModal(dialog);
    modal.open();
    expect(dialog.hasAttribute('open')).toBe(true);
    dialog.querySelector<HTMLElement>('[data-modal-close]')!.click();
    expect(dialog.hasAttribute('open')).toBe(false);
    // a tap on the backdrop lands on the dialog itself
    modal.open();
    dialog.querySelector<HTMLElement>('[data-modal-body]')!.click();
    expect(dialog.hasAttribute('open')).toBe(true);
    dialog.click();
    expect(dialog.hasAttribute('open')).toBe(false);
  });

  it('eases away: closing until its animation is done, then closed', async () => {
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => (finish = resolve));
    dialog.getAnimations = () => (dialog.hasAttribute('data-closing') ? [{ finished } as unknown as Animation] : []);
    openModal(dialog);
    closeModal(dialog);
    expect(dialog.hasAttribute('data-closing')).toBe(true);
    expect(dialog.hasAttribute('open')).toBe(true);
    // asked again while it goes: still the one close
    closeModal(dialog);
    finish();
    await vi.waitFor(() => expect(dialog.hasAttribute('open')).toBe(false));
    expect(dialog.hasAttribute('data-closing')).toBe(false);
  });

  it('stays when opened again while it eases away, and never waits on an animation for ever', async () => {
    vi.useFakeTimers();
    dialog.getAnimations = () => (dialog.hasAttribute('data-closing') ? [{ finished: new Promise(() => {}) } as unknown as Animation] : []);
    openModal(dialog);
    closeModal(dialog);
    openModal(dialog);
    expect(dialog.hasAttribute('data-closing')).toBe(false);
    vi.advanceTimersByTime(CLOSE_WAIT_MS);
    expect(dialog.hasAttribute('open')).toBe(true);
    // an animation that never says it's done: closed after the wait all the same
    closeModal(dialog);
    vi.advanceTimersByTime(CLOSE_WAIT_MS);
    expect(dialog.hasAttribute('open')).toBe(false);
  });

  it('closes at once for someone who asked for less motion', () => {
    const matchMedia = vi.fn(() => ({ matches: true }) as MediaQueryList);
    vi.stubGlobal('matchMedia', matchMedia);
    dialog.getAnimations = () => [{ finished: new Promise(() => {}) } as unknown as Animation];
    openModal(dialog);
    closeModal(dialog);
    expect(dialog.hasAttribute('open')).toBe(false);
    expect(matchMedia).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)');
    vi.unstubAllGlobals();
  });

  it('eases away on Esc too, instead of snapping shut', () => {
    bindModal(dialog).open();
    const cancel = new Event('cancel', { cancelable: true });
    dialog.dispatchEvent(cancel);
    expect(cancel.defaultPrevented).toBe(true);
    expect(dialog.hasAttribute('open')).toBe(false);
  });

  it('opens at the top of its body, says there is more below, and the chevron scrolls down', () => {
    const body = dialog.querySelector<HTMLElement>('[data-modal-body]')!;
    sized(body, sizes({ scrollHeight: 1000 }));
    const modal = bindModal(dialog);
    body.scrollTop = 300;
    modal.open();
    expect(body.scrollTop).toBe(0);
    expect(body.dataset.more).toBe('bottom');
    const scrollBy = vi.fn();
    body.scrollBy = scrollBy;
    dialog.querySelector<HTMLElement>('[data-modal-more]')!.click();
    expect(scrollBy).toHaveBeenCalledWith({ top: 300, behavior: 'smooth' });
  });
});
