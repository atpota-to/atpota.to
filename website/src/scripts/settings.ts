/**
 * The settings page (settings/index.html): who the reader is signed in as, a way to their
 * stream overlay's setup (/overlay/setup), every note Poe keeps about them with a way to
 * delete each one, and "forget me", which has Poe empty all of them.
 *
 * Forgetting works like Poe's sign-in (src/poe/identity.ts), for a different method: this
 * asks the reader's own PDS for an atproto service-auth token addressed to atpota.to for
 * to.atpota.poe.forget, good for a minute, and sends it with DELETE /api/poe. The proxy
 * verifies it (server/identity.ts) and has the bot wipe the notes for that DID
 * (server/forget.ts). A sign-in from before that permission existed can't get the token,
 * so the page asks the reader to sign in again, which comes back here.
 *
 * The notes come from GET /api/poe-notes, and one goes with DELETE /api/poe-notes?note=<n>
 * (server/notes.ts), each with a fresh token for the same forget method. Reading needs no
 * method of its own: a forget token can already empty every note, and the chat token, which
 * the widget sends with every message, still can't touch them (server/notes.ts says more).
 * Notes the droplet keeps out of Poe's public repo are listed too, marked private.
 *
 * Signing in is the header's (src/scripts/account.ts answers "account:signin"). The OAuth
 * library only loads for a reader with a remembered account.
 *
 * DOM is built with createElement and textContent only.
 */

import { SESSION_EVENT, sharedAuth, type Auth, type Session, type SessionEventDetail } from '../blog/auth';
import { el, isBusy, loadMe, setBusy, type Me } from '../blog/signin';

/** What a forget token is addressed to and scoped to; server/identity.ts accepts nothing else. */
export const POE_SERVICE_DID = 'did:web:atpota.to';
export const POE_FORGET_LXM = 'to.atpota.poe.forget';
/** Long enough to reach atpota.to, short enough to be useless to anyone who saw it. */
export const FORGET_TOKEN_LIFETIME_S = 60;
/** Poe's notes about the reader: GET lists them, DELETE ?note=<n> deletes one (server/notes.ts). */
export const NOTES_PATH = '/api/poe-notes';
/** How much of a note names its delete button to a screen reader. */
const LABEL_CHARS = 60;
/** Asks the header to open the sign-in dialog, coming back to this page. */
export const SIGNIN_EVENT = 'account:signin';

export const SETTINGS_COPY = {
  lede: (who: string) => `signed in as ${who}.`,
  checkingLede: 'checking who you are…',
  signedOutLede: "you're not signed in.",
  unavailableTitle: 'settings',
  unavailableLede: 'settings need a bluesky sign-in, which only works on atpota.to itself.',
  working: 'asking poe to forget you…',
  forgotten: 'done. poe has forgotten you: its notes about you are empty, here, on bluesky and in its repo.',
  forgottenLocal: "done. poe's notes about you are empty. the public copy in its repo hasn't caught up yet, so press the button again in a little while to finish.",
  nothing: "poe didn't have any notes about you, so there was nothing to forget.",
  needsSignIn: 'poe needs your permission to forget you, and your sign-in is from before it asked for that. sign in again, then press the button once more.',
  failed: "poe couldn't finish forgetting just now. try again in a moment.",
  notesLoading: "looking for poe's notes about you…",
  notesNone: "poe doesn't have any notes about you right now.",
  notesCount: (n: number) => (n === 1 ? "here's the one note poe keeps about you." : `here are all ${n} notes poe keeps about you.`),
  notesFailed: "poe couldn't find its notes just now. try again in a moment.",
  notesNeedsSignIn: 'poe needs your permission to show you its notes, and your sign-in is from before it asked for that. sign in again to see them.',
  private: 'private',
  deleteNote: 'delete',
  deleteNoteLabel: (text: string) => `delete the note: ${text.length > LABEL_CHARS ? `${text.slice(0, LABEL_CHARS).trimEnd()}…` : text}`,
  deleteAsk: "delete this note? this can't be undone.",
  deleteYes: 'yes, delete it',
  deleteNo: 'keep it',
  deleting: 'deleting that note…',
  deleted: 'deleted. poe has forgotten that one, here, on bluesky and in its repo.',
  deletedLocal: "deleted. poe has forgotten that one. the public copy in its repo will catch up the next time you talk to poe.",
  deleteGone: 'that note was already gone.',
  deleteNeedsSignIn: 'poe needs your permission to delete notes, and your sign-in is from before it asked for that. sign in again, then try once more.',
  deleteFailed: "poe couldn't delete that note just now. try again in a moment.",
} as const;

/** One note, as /api/poe-notes lists it. */
export interface PoeNote {
  index: number;
  text: string;
  /** Kept out of Poe's public repo (too long, or a link in it); Poe still remembers it. */
  heldBack: boolean;
}

export type NotesOutcome = { kind: 'notes'; notes: PoeNote[] } | { kind: 'needs-sign-in' } | { kind: 'failed'; message: string | null };

export type DeleteOutcome =
  | { kind: 'deleted'; notes: PoeNote[]; published: boolean }
  | { kind: 'gone' }
  | { kind: 'needs-sign-in' }
  | { kind: 'failed'; message: string | null };

export type ForgetOutcome =
  | { kind: 'forgotten'; hadNotes: boolean; published: boolean }
  | { kind: 'needs-sign-in' }
  | { kind: 'failed'; message: string | null };

const TOKEN_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

async function errorCode(res: Response): Promise<string | null> {
  const body = (await res
    .clone()
    .json()
    .catch(() => null)) as { error?: unknown } | null;
  return typeof body?.error === 'string' ? body.error : null;
}

/** A token for one "forget me", or the reason there isn't one. Never throws. */
async function forgetToken(session: Session, now: () => number): Promise<string | 'needs-sign-in' | null> {
  const ask = (exp: number | null) => {
    const params = new URLSearchParams({ aud: POE_SERVICE_DID, lxm: POE_FORGET_LXM });
    if (exp !== null) params.set('exp', String(exp));
    return session.fetch(`/xrpc/com.atproto.server.getServiceAuth?${params}`, { method: 'GET' });
  };
  try {
    let res = await ask(Math.floor(now() / 1000) + FORGET_TOKEN_LIFETIME_S);
    // This device's clock is off; let the PDS pick its own short lifetime.
    if (res.status === 400 && (await errorCode(res)) === 'BadExpiration') res = await ask(null);
    // Most likely a sign-in from before the forget permission was part of it.
    if (res.status === 400 || res.status === 401 || res.status === 403) return 'needs-sign-in';
    if (!res.ok) return null;
    const token = ((await res.json().catch(() => null)) as { token?: unknown } | null)?.token;
    return typeof token === 'string' && token.length <= 4096 && TOKEN_RE.test(token) ? token : null;
  } catch {
    return null;
  }
}

/** The notes in an answer from /api/poe-notes, or null for anything else. */
export function readNotes(value: unknown): PoeNote[] | null {
  if (!Array.isArray(value) || value.length > 500) return null;
  const notes: PoeNote[] = [];
  for (const item of value) {
    const n = item as Partial<PoeNote> | null;
    if (typeof n !== 'object' || n === null) return null;
    if (typeof n.index !== 'number' || !Number.isSafeInteger(n.index) || n.index < 0) return null;
    if (typeof n.text !== 'string' || !n.text || n.text.length > 4000 || typeof n.heldBack !== 'boolean') return null;
    notes.push({ index: n.index, text: n.text, heldBack: n.heldBack });
  }
  return notes;
}

/** The friendly message in an error answer, if it has one. */
function messageOf(body: unknown): string | null {
  const message = (body as { error?: { message?: unknown } } | null)?.error?.message;
  return typeof message === 'string' && message.length <= 300 ? message : null;
}

/** Calls /api/poe-notes with a fresh forget token. The answer's status and JSON body, or why there isn't one. */
async function askNotes(
  session: Session,
  fetchImpl: typeof fetch,
  now: () => number,
  method: 'GET' | 'DELETE',
  path: string,
): Promise<{ status: number; body: unknown } | { kind: 'needs-sign-in' } | { kind: 'failed'; message: null }> {
  const token = await forgetToken(session, now);
  if (token === 'needs-sign-in') return { kind: 'needs-sign-in' };
  if (token === null) return { kind: 'failed', message: null };
  try {
    const res = await fetchImpl(path, { method, headers: { authorization: `Bearer ${token}` }, credentials: 'same-origin' });
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch {
    return { kind: 'failed', message: null };
  }
}

/** Every note Poe keeps about the signed-in reader. Never throws. */
export async function loadNotes(session: Session, fetchImpl: typeof fetch, now: () => number = () => Date.now()): Promise<NotesOutcome> {
  const answer = await askNotes(session, fetchImpl, now, 'GET', NOTES_PATH);
  if ('kind' in answer) return answer;
  if (answer.status === 401) return { kind: 'needs-sign-in' };
  const notes = answer.status === 200 ? readNotes((answer.body as { notes?: unknown } | null)?.notes) : null;
  return notes ? { kind: 'notes', notes } : { kind: 'failed', message: messageOf(answer.body) };
}

/** Has Poe delete one of its notes about the signed-in reader. Never throws. */
export async function deleteNote(session: Session, fetchImpl: typeof fetch, index: number, now: () => number = () => Date.now()): Promise<DeleteOutcome> {
  const answer = await askNotes(session, fetchImpl, now, 'DELETE', `${NOTES_PATH}?note=${index}`);
  if ('kind' in answer) return answer;
  if (answer.status === 401) return { kind: 'needs-sign-in' };
  if (answer.status === 404) return { kind: 'gone' };
  const body = answer.body as { notes?: unknown; published?: unknown } | null;
  const notes = answer.status === 200 ? readNotes(body?.notes) : null;
  if (notes && typeof body?.published === 'boolean') return { kind: 'deleted', notes, published: body.published };
  return { kind: 'failed', message: messageOf(answer.body) };
}

/** The line shown once a delete is done. */
export function deleteText(outcome: DeleteOutcome): string {
  switch (outcome.kind) {
    case 'deleted':
      return outcome.published ? SETTINGS_COPY.deleted : SETTINGS_COPY.deletedLocal;
    case 'gone':
      return SETTINGS_COPY.deleteGone;
    case 'needs-sign-in':
      return SETTINGS_COPY.deleteNeedsSignIn;
    case 'failed':
      return outcome.message ?? SETTINGS_COPY.deleteFailed;
  }
}

/** Has Poe forget the signed-in reader. Never throws. */
export async function forgetMe(session: Session, fetchImpl: typeof fetch, now: () => number = () => Date.now()): Promise<ForgetOutcome> {
  const token = await forgetToken(session, now);
  if (token === 'needs-sign-in') return { kind: 'needs-sign-in' };
  if (token === null) return { kind: 'failed', message: null };
  let res: Response;
  try {
    res = await fetchImpl('/api/poe', { method: 'DELETE', headers: { authorization: `Bearer ${token}` }, credentials: 'same-origin' });
  } catch {
    return { kind: 'failed', message: null };
  }
  const body = (await res.json().catch(() => null)) as { hadNotes?: unknown; published?: unknown; error?: { message?: unknown } } | null;
  if (res.status === 401) return { kind: 'needs-sign-in' };
  if (res.ok && typeof body?.hadNotes === 'boolean' && typeof body.published === 'boolean') {
    return { kind: 'forgotten', hadNotes: body.hadNotes, published: body.published };
  }
  const message = body?.error?.message;
  return { kind: 'failed', message: typeof message === 'string' && message.length <= 300 ? message : null };
}

/** The line shown once Poe has answered. */
export function outcomeText(outcome: ForgetOutcome): string {
  switch (outcome.kind) {
    case 'forgotten':
      if (!outcome.hadNotes) return SETTINGS_COPY.nothing;
      return outcome.published ? SETTINGS_COPY.forgotten : SETTINGS_COPY.forgottenLocal;
    case 'needs-sign-in':
      return SETTINGS_COPY.needsSignIn;
    case 'failed':
      return outcome.message ?? SETTINGS_COPY.failed;
  }
}

export interface SettingsOptions {
  doc?: Document;
  win?: Window;
  /** Defaults to sharedAuth(win); null means signing in isn't offered on this host. */
  auth?: Auth | null;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

type State = 'checking' | 'unavailable' | 'signed-out' | 'signed-in';

export async function init(opts: SettingsOptions = {}): Promise<void> {
  const doc = opts.doc ?? document;
  const win = opts.win ?? window;
  const root = doc.querySelector<HTMLElement>('[data-settings-page]');
  if (!root || root.dataset.settingsReady === 'true') return;
  root.dataset.settingsReady = 'true';
  const auth = opts.auth === undefined ? sharedAuth(win) : opts.auth;
  const fetchImpl = opts.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => win.fetch(input, init));
  const now = opts.now ?? (() => Date.now());

  const q = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const title = q<HTMLElement>('[data-settings-title]');
  const lede = q<HTMLElement>('[data-settings-lede]');
  const avatarSlot = q<HTMLElement>('[data-settings-avatar]');
  const signinCard = q<HTMLElement>('[data-settings-signin]');
  const memoryCard = q<HTMLElement>('[data-settings-memory]');
  // The stream overlay's setup (overlay/setup.html), for a signed-in reader; older copies of the page may not have it.
  const overlayCard = root.querySelector<HTMLElement>('[data-settings-overlay]');
  const start = q<HTMLButtonElement>('[data-forget-start]');
  const confirm = q<HTMLElement>('[data-forget-confirm]');
  const yes = q<HTMLButtonElement>('[data-forget-yes]');
  const no = q<HTMLButtonElement>('[data-forget-no]');
  const status = q<HTMLElement>('[data-forget-status]');
  const again = q<HTMLButtonElement>('[data-forget-signin]');
  // Poe's notes, one by one; older copies of the page may not have the list.
  const notesBox = root.querySelector<HTMLElement>('[data-notes]');

  let session: Session | null = null;

  const askSignIn = () => win.dispatchEvent(new Event(SIGNIN_EVENT));
  q<HTMLButtonElement>('[data-settings-signin-button]').addEventListener('click', askSignIn);
  again.addEventListener('click', askSignIn);

  const notes = notesBox ? notesList(notesBox, doc, () => session, fetchImpl, now, askSignIn) : null;

  function setState(state: State, me?: Me): void {
    root!.dataset.state = state;
    signinCard.hidden = state !== 'signed-out';
    memoryCard.hidden = state !== 'signed-in';
    if (overlayCard) overlayCard.hidden = state !== 'signed-in';
    if (state !== 'signed-in') notes?.clear();
    avatarSlot.replaceChildren();
    if (state === 'unavailable') {
      title.textContent = SETTINGS_COPY.unavailableTitle;
      lede.textContent = SETTINGS_COPY.unavailableLede;
    } else if (state === 'signed-out') lede.textContent = SETTINGS_COPY.signedOutLede;
    else if (state === 'checking') lede.textContent = SETTINGS_COPY.checkingLede;
    else if (me) {
      const who = me.handle.startsWith('did:') ? me.handle : `@${me.handle}`;
      lede.textContent = SETTINGS_COPY.lede(who);
      avatarSlot.append(
        me.avatar
          ? el(doc, 'img', { class: 'settings-head__img', src: me.avatar, alt: '', width: '72', height: '72', decoding: 'async' })
          : el(doc, 'span', { class: 'settings-head__blank' }, (me.handle.replace(/^did:[a-z]+:/, '')[0] ?? '?').toUpperCase()),
      );
    }
  }

  function showConfirm(open: boolean): void {
    start.hidden = open;
    confirm.hidden = !open;
    (open ? yes : start).focus();
  }

  start.addEventListener('click', () => {
    status.textContent = '';
    again.hidden = true;
    showConfirm(true);
  });
  no.addEventListener('click', () => showConfirm(false));
  yes.addEventListener('click', async () => {
    const s = session;
    if (!s || isBusy(yes)) return;
    setBusy(yes, true);
    no.disabled = true;
    status.textContent = SETTINGS_COPY.working;
    const outcome = await forgetMe(s, fetchImpl, now);
    setBusy(yes, false);
    no.disabled = false;
    if (session !== s) return; // signed out meanwhile
    showConfirm(false);
    status.textContent = outcomeText(outcome);
    status.dataset.outcome = outcome.kind;
    again.hidden = outcome.kind !== 'needs-sign-in';
    // Nothing left to list: say so without asking again.
    if (outcome.kind === 'forgotten') notes?.show([]);
  });

  // Signing out in the header ends it here too.
  win.addEventListener(SESSION_EVENT, (event) => {
    if ((event as CustomEvent<SessionEventDetail>).detail?.did) return;
    session = null;
    setState('signed-out');
  });

  if (!auth) return setState('unavailable');
  if (!auth.eager) return setState('signed-out');
  setState('checking');
  const result = await auth.start().catch(() => null);
  if (!result?.session) return setState('signed-out');
  session = result.session;
  const me = await loadMe(fetchImpl, session.did);
  if (!session) return;
  setState('signed-in', me);
  await notes?.refresh();
}

interface NotesList {
  /** Fetch the notes again and show them, or why they can't be shown. */
  refresh(): Promise<void>;
  /** Show these notes, as the latest answer. */
  show(notes: readonly PoeNote[]): void;
  /** Empty it, for a reader who signed out. */
  clear(): void;
}

/**
 * The list of Poe's notes in the "what poe remembers" card: each note's text (textContent
 * only), "private" on the ones kept out of Poe's repo, and a delete button that asks once
 * before it deletes. One delete at a time. After a delete the list is the bot's own answer,
 * so it never shows a note that's gone.
 */
function notesList(
  box: HTMLElement,
  doc: Document,
  current: () => Session | null,
  fetchImpl: typeof fetch,
  now: () => number,
  askSignIn: () => void,
): NotesList {
  const list = box.querySelector<HTMLUListElement>('[data-notes-list]')!;
  const status = box.querySelector<HTMLElement>('[data-notes-status]')!;
  const privateNote = box.querySelector<HTMLElement>('[data-notes-private]');
  const retry = box.querySelector<HTMLButtonElement>('[data-notes-retry]')!;
  const signIn = box.querySelector<HTMLButtonElement>('[data-notes-signin]')!;
  let busy = false;
  // Bumped by every refresh, show and clear, so a late answer never replaces a newer one.
  let generation = 0;

  retry.addEventListener('click', () => void refresh());
  signIn.addEventListener('click', askSignIn);

  function say(text: string, outcome?: string): void {
    status.textContent = text;
    if (outcome) status.dataset.outcome = outcome;
    else delete status.dataset.outcome;
  }

  function item(note: PoeNote): HTMLLIElement {
    const li = el(doc, 'li', { class: 'settings-note', 'data-note': String(note.index) });
    if (note.heldBack) li.dataset.heldBack = 'true';
    li.append(el(doc, 'p', { class: 'settings-note__text' }, note.text));
    const foot = el(doc, 'div', { class: 'settings-note__foot' });
    if (note.heldBack) foot.append(el(doc, 'span', { class: 'settings-note__tag' }, SETTINGS_COPY.private));
    const del = el(doc, 'button', { type: 'button', class: 'btn btn--outline btn--sm settings-note__delete', 'data-note-delete': '', 'aria-label': SETTINGS_COPY.deleteNoteLabel(note.text) }, SETTINGS_COPY.deleteNote);
    foot.append(del);
    const askId = `settings-note-ask-${note.index}`;
    const ask = el(doc, 'div', { class: 'settings-note__confirm', role: 'group', 'aria-labelledby': askId, 'data-note-confirm': '' });
    ask.hidden = true;
    const yes = el(doc, 'button', { type: 'button', class: 'btn btn--soil btn--sm', 'data-note-yes': '' }, SETTINGS_COPY.deleteYes);
    const no = el(doc, 'button', { type: 'button', class: 'btn btn--outline btn--sm', 'data-note-no': '' }, SETTINGS_COPY.deleteNo);
    const buttons = el(doc, 'div', { class: 'settings-note__buttons' });
    buttons.append(yes, no);
    ask.append(el(doc, 'p', { class: 'settings-note__ask', id: askId }, SETTINGS_COPY.deleteAsk), buttons);
    li.append(foot, ask);

    const confirming = (open: boolean) => {
      del.hidden = open;
      ask.hidden = !open;
      (open ? yes : del).focus();
    };
    del.addEventListener('click', () => {
      if (busy) return;
      // One question open at a time.
      for (const other of list.querySelectorAll<HTMLElement>('[data-note-confirm]:not([hidden])')) {
        other.hidden = true;
        other.parentElement!.querySelector<HTMLButtonElement>('[data-note-delete]')!.hidden = false;
      }
      confirming(true);
    });
    no.addEventListener('click', () => confirming(false));
    yes.addEventListener('click', () => void remove(note, li, yes, no, () => confirming(false)));
    return li;
  }

  async function remove(note: PoeNote, li: HTMLLIElement, yes: HTMLButtonElement, no: HTMLButtonElement, close: () => void): Promise<void> {
    const s = current();
    if (!s || busy) return;
    busy = true;
    const mine = ++generation;
    setBusy(yes, true);
    no.disabled = true;
    say(SETTINGS_COPY.deleting);
    const at = [...list.children].indexOf(li);
    const outcome = await deleteNote(s, fetchImpl, note.index, now);
    busy = false;
    setBusy(yes, false);
    no.disabled = false;
    if (current() !== s || mine !== generation) return; // signed out, or the list changed meanwhile
    signIn.hidden = outcome.kind !== 'needs-sign-in';
    if (outcome.kind === 'deleted') render(outcome.notes);
    else if (outcome.kind === 'gone') render(currentNotes().filter((n) => n.index !== note.index));
    else close();
    say(deleteText(outcome), outcome.kind);
    if (outcome.kind === 'deleted' || outcome.kind === 'gone') {
      // Keep the reader's place: the note that took this one's spot, or the one before it.
      const next = list.children[Math.min(at, list.children.length - 1)];
      const button = next?.querySelector<HTMLButtonElement>('[data-note-delete]');
      if (button) button.focus();
      else {
        status.tabIndex = -1;
        status.focus();
      }
    }
  }

  /** The notes the list shows now. */
  function currentNotes(): PoeNote[] {
    return [...list.querySelectorAll<HTMLElement>('.settings-note')].map((li) => ({
      index: Number(li.dataset.note),
      text: li.querySelector('.settings-note__text')?.textContent ?? '',
      heldBack: li.dataset.heldBack === 'true',
    }));
  }

  function render(notes: readonly PoeNote[]): void {
    list.replaceChildren(...notes.map(item));
    list.hidden = notes.length === 0;
    if (privateNote) privateNote.hidden = !notes.some((n) => n.heldBack);
  }

  function show(notes: readonly PoeNote[]): void {
    generation++;
    retry.hidden = true;
    signIn.hidden = true;
    render(notes);
    say(notes.length ? SETTINGS_COPY.notesCount(notes.length) : SETTINGS_COPY.notesNone);
  }

  async function refresh(): Promise<void> {
    const s = current();
    if (!s) return;
    const mine = ++generation;
    retry.hidden = true;
    signIn.hidden = true;
    say(SETTINGS_COPY.notesLoading);
    const outcome = await loadNotes(s, fetchImpl, now);
    if (current() !== s || mine !== generation) return;
    if (outcome.kind === 'notes') return show(outcome.notes);
    render([]);
    say(outcome.kind === 'needs-sign-in' ? SETTINGS_COPY.notesNeedsSignIn : (outcome.message ?? SETTINGS_COPY.notesFailed), outcome.kind);
    retry.hidden = outcome.kind !== 'failed';
    signIn.hidden = outcome.kind !== 'needs-sign-in';
  }

  function clear(): void {
    generation++;
    render([]);
    say('');
    retry.hidden = true;
    signIn.hidden = true;
  }

  return { refresh, show, clear };
}
