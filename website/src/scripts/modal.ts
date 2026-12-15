/**
 * Modal dialogs that come and go with a little motion. Opening, the CSS animates [open] in;
 * closing, the dialog takes data-closing for as long as its closing animation runs, then
 * closes, so a close button, Esc and a tap on the backdrop all ease it away instead of
 * snapping it shut. Without animations (reduced motion, or an engine without
 * getAnimations) it closes at once, as a dialog does.
 *
 * A detail panel (.modal, components.css) also gets its parts bound (bindModal): a header
 * that stays put over a body that scrolls under it ([data-modal-body]), fades on the
 * body's edges while there's more to scroll (scroll-fades.ts), and a chevron
 * ([data-modal-more]) that shows there's more below until the reader starts scrolling,
 * and scrolls down when tapped.
 */

import { watchScrollFades, type ScrollFades } from './scroll-fades';

/** The longest a closing animation is waited for, in case it never says it's done. */
export const CLOSE_WAIT_MS = 400;

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const isOpen = (dialog: HTMLDialogElement) => dialog.open || dialog.hasAttribute('open');

/** Opens a dialog as a modal (or, without showModal, with a plain open attribute); one closing comes back. */
export function openModal(dialog: HTMLDialogElement): void {
  dialog.removeAttribute('data-closing');
  if (isOpen(dialog)) return;
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
}

function shut(dialog: HTMLDialogElement): void {
  dialog.removeAttribute('data-closing');
  if (typeof dialog.close === 'function') dialog.close();
  else dialog.removeAttribute('open');
}

/** Closes a dialog once its closing animation has run; at once without one. */
export function closeModal(dialog: HTMLDialogElement): void {
  if (!isOpen(dialog) || dialog.hasAttribute('data-closing')) return;
  if (reducedMotion() || typeof dialog.getAnimations !== 'function') return shut(dialog);
  dialog.setAttribute('data-closing', '');
  const running = dialog.getAnimations();
  if (!running.length) return shut(dialog);
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    // opened again meanwhile: it stays
    if (dialog.hasAttribute('data-closing')) shut(dialog);
  };
  const timer = setTimeout(finish, CLOSE_WAIT_MS);
  void Promise.all(running.map((a) => a.finished)).then(finish, finish);
}

/** Esc eases a dialog away like the rest, instead of snapping it shut. */
export function closeOnEscape(dialog: HTMLDialogElement, close: () => void = () => closeModal(dialog)): void {
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    close();
  });
  // however it closed in the end (an engine that wouldn't wait, a form), it's not closing any more
  dialog.addEventListener('close', () => dialog.removeAttribute('data-closing'));
}

export interface Modal {
  open(): void;
  close(): void;
  /** After the body's content changes: whether there's more to scroll. */
  refresh(): void;
}

/** Binds a .modal dialog's close button, Esc, backdrop, scrolling body and its hint. */
export function bindModal(dialog: HTMLDialogElement): Modal {
  const body = dialog.querySelector<HTMLElement>('[data-modal-body]');
  const fades: ScrollFades | null = body ? watchScrollFades(body) : null;
  const close = () => closeModal(dialog);
  closeOnEscape(dialog, close);
  for (const button of Array.from(dialog.querySelectorAll<HTMLElement>('[data-modal-close]'))) button.addEventListener('click', close);
  // a tap on the backdrop lands on the dialog itself
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) close();
  });
  dialog.querySelector<HTMLElement>('[data-modal-more]')?.addEventListener('click', () => {
    if (!body) return;
    const top = Math.round(body.clientHeight * 0.75);
    if (typeof body.scrollBy === 'function') body.scrollBy({ top, behavior: reducedMotion() ? 'auto' : 'smooth' });
    else body.scrollTop += top;
  });
  return {
    open() {
      openModal(dialog);
      if (body) body.scrollTop = 0;
      fades?.update();
    },
    close,
    refresh: () => fades?.update(),
  };
}
