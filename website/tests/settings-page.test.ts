// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SESSION_EVENT, type Auth, type Session, type StartResult } from '../src/blog/auth.js';
import { deleteNote, deleteText, forgetMe, init, loadNotes, outcomeText, readNotes, SETTINGS_COPY, SIGNIN_EVENT, type PoeNote } from '../src/scripts/settings.js';

const DID = 'did:plc:abcdefghijklmnopqrstuvwx';
const NOW = Date.parse('2026-10-20T12:00:00Z');
const TOKEN = 'aaa.bbb.ccc';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const PAGE = read('../settings/index.html');
const main = () => PAGE.slice(PAGE.indexOf('<main'), PAGE.indexOf('</main>') + '</main>'.length);

/** A session whose PDS answers getServiceAuth with `pds`. */
function fakeSession(pds: (url: URL) => Response = () => Response.json({ token: TOKEN })): Session & { asked: URL[] } {
  const asked: URL[] = [];
  return {
    did: DID,
    pds: 'https://pds.example',
    asked,
    fetch: vi.fn(async (path: string) => {
      const url = new URL(path, 'https://pds.example');
      asked.push(url);
      return pds(url);
    }),
    signOut: vi.fn(async () => undefined),
  };
}

function auth(session: Session | null, eager = true): Auth {
  const result: StartResult = { session, callback: false, error: null };
  return { mode: 'site', eager, start: vi.fn(async () => result), warm: () => undefined, prepare: vi.fn(), go: vi.fn() };
}

const PROFILE = { did: DID, handle: 'someone.example', displayName: 'Someone', avatar: 'https://cdn.example/a.jpg' };

const NOTES: PoeNote[] = [
  { index: 0, text: 'builds feeds for knitters', heldBack: false },
  { index: 4, text: 'blogs at https://someone.example about yarn', heldBack: true },
  { index: 7, text: 'likes short answers', heldBack: false },
];

type Api = (init: RequestInit, url: string) => Response | Promise<Response>;

/** /api/poe-notes as the proxy answers it, deleting for real. */
function notesBackend(start: readonly PoeNote[] = NOTES, published = true): Api {
  let notes = [...start];
  return (init, url) => {
    if ((init.method ?? 'GET') === 'GET') return Response.json({ notes });
    const index = Number(new URL(url, 'https://atpota.to').searchParams.get('note'));
    if (!notes.some((n) => n.index === index)) {
      return Response.json({ error: { code: 'bad_request', message: 'that note was already gone.' } }, { status: 404 });
    }
    notes = notes.filter((n) => n.index !== index);
    return Response.json({ notes, published });
  };
}

/** The AppView for the profile, /api/poe answering `api` and /api/poe-notes answering `notesApi`. */
function site(api: Api = () => Response.json({ hadNotes: true, published: true }), notesApi: Api = notesBackend()) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === '/api/poe') return api(init, url);
    if (url.startsWith('/api/poe-notes')) return notesApi(init, url);
    return Response.json(PROFILE);
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const FORGET_ASK = { aud: 'did:web:atpota.to', lxm: 'to.atpota.poe.forget', exp: String(NOW / 1000 + 60) };

async function mount(a: Auth | null, fetchImpl: typeof fetch = site().fetchImpl) {
  document.body.innerHTML = main();
  await init({ auth: a, fetchImpl, now: () => NOW });
  const root = document.querySelector<HTMLElement>('[data-settings-page]')!;
  const $ = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  return { root, $ };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('settings page', () => {
  it('explains that settings only work on atpota.to on hosts without sign-in', async () => {
    const { root, $ } = await mount(null);
    expect(root.dataset.state).toBe('unavailable');
    expect($('[data-settings-lede]').textContent).toBe(SETTINGS_COPY.unavailableLede);
    expect($('[data-settings-memory]').hidden).toBe(true);
    expect($('[data-settings-signin]').hidden).toBe(true);
  });

  it('asks a signed-out reader to sign in, through the header, without loading the library', async () => {
    const a = auth(null, false);
    const { root, $ } = await mount(a);
    expect(a.start).not.toHaveBeenCalled();
    expect(root.dataset.state).toBe('signed-out');
    expect($('[data-settings-memory]').hidden).toBe(true);
    expect($('[data-settings-overlay]').hidden).toBe(true);
    const asked = vi.fn();
    window.addEventListener(SIGNIN_EVENT, asked);
    $<HTMLButtonElement>('[data-settings-signin-button]').click();
    window.removeEventListener(SIGNIN_EVENT, asked);
    expect(asked).toHaveBeenCalledOnce();
  });

  it('names a signed-in reader and offers to forget them, asking first', async () => {
    const { root, $ } = await mount(auth(fakeSession()));
    expect(root.dataset.state).toBe('signed-in');
    expect($('[data-settings-lede]').textContent).toBe(SETTINGS_COPY.lede('@someone.example'));
    expect($<HTMLImageElement>('[data-settings-avatar] img').src).toBe(PROFILE.avatar);
    expect($('[data-settings-memory]').hidden).toBe(false);
    expect($('[data-settings-overlay]').hidden).toBe(false);
    expect($<HTMLAnchorElement>('[data-settings-overlay] a.btn').getAttribute('href')).toBe('/overlay/setup');
    expect($('[data-forget-confirm]').hidden).toBe(true);
    $<HTMLButtonElement>('[data-forget-start]').click();
    expect($('[data-forget-confirm]').hidden).toBe(false);
    expect($('[data-forget-start]').hidden).toBe(true);
    $<HTMLButtonElement>('[data-forget-no]').click();
    expect($('[data-forget-confirm]').hidden).toBe(true);
    expect($('[data-forget-status]').textContent).toBe('');
  });

  it('forgets: a one-minute token for the forget method, sent with DELETE /api/poe', async () => {
    const session = fakeSession();
    const s = site();
    const { $ } = await mount(auth(session), s.fetchImpl);
    $<HTMLButtonElement>('[data-forget-start]').click();
    $<HTMLButtonElement>('[data-forget-yes]').click();
    await vi.waitFor(() => expect($('[data-forget-status]').textContent).toBe(SETTINGS_COPY.forgotten));
    expect($('[data-forget-status]').dataset.outcome).toBe('forgotten');
    // One token to list the notes, one to forget: both for the forget method.
    expect(session.asked).toHaveLength(2);
    for (const asked of session.asked) {
      expect(asked.pathname).toBe('/xrpc/com.atproto.server.getServiceAuth');
      expect(Object.fromEntries(asked.searchParams)).toEqual(FORGET_ASK);
    }
    const api = s.calls.find((c) => c.url === '/api/poe')!;
    expect(api.init.method).toBe('DELETE');
    expect(new Headers(api.init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect($('[data-forget-start]').hidden).toBe(false);
    expect($('[data-forget-signin]').hidden).toBe(true);
  });

  it('asks an older sign-in, without the forget permission, to sign in again', async () => {
    const session = fakeSession(() => Response.json({ error: 'InvalidToken' }, { status: 403 }));
    const s = site();
    const { $ } = await mount(auth(session), s.fetchImpl);
    $<HTMLButtonElement>('[data-forget-start]').click();
    $<HTMLButtonElement>('[data-forget-yes]').click();
    await vi.waitFor(() => expect($('[data-forget-status]').textContent).toBe(SETTINGS_COPY.needsSignIn));
    expect(s.calls.some((c) => c.url === '/api/poe')).toBe(false);
    expect($('[data-forget-signin]').hidden).toBe(false);
    const asked = vi.fn();
    window.addEventListener(SIGNIN_EVENT, asked);
    $<HTMLButtonElement>('[data-forget-signin]').click();
    window.removeEventListener(SIGNIN_EVENT, asked);
    expect(asked).toHaveBeenCalledOnce();
  });

  it('goes back to "sign in" when the reader signs out in the header', async () => {
    const { root, $ } = await mount(auth(fakeSession()));
    window.dispatchEvent(new CustomEvent(SESSION_EVENT, { detail: { did: null } }));
    expect(root.dataset.state).toBe('signed-out');
    expect($('[data-settings-memory]').hidden).toBe(true);
    expect($('[data-settings-overlay]').hidden).toBe(true);
  });
});

describe("poe's notes, one by one", () => {
  const items = () => [...document.querySelectorAll<HTMLElement>('[data-notes-list] .settings-note')];
  const texts = () => items().map((li) => li.querySelector('.settings-note__text')!.textContent);
  const button = (li: HTMLElement, attr: string) => li.querySelector<HTMLButtonElement>(`[${attr}]`)!;

  it('lists every note poe keeps, held-back ones marked private, with a forget-method token', async () => {
    const session = fakeSession();
    const s = site();
    const { $ } = await mount(auth(session), s.fetchImpl);
    expect(texts()).toEqual(NOTES.map((n) => n.text));
    expect($('[data-notes-list]').hidden).toBe(false);
    expect($('[data-notes-status]').textContent).toBe(SETTINGS_COPY.notesCount(3));
    expect(items().map((li) => li.querySelector('.settings-note__tag')?.textContent ?? null)).toEqual([null, SETTINGS_COPY.private, null]);
    expect($('[data-notes-private]').hidden).toBe(false);
    expect(button(items()[0]!, 'data-note-delete').getAttribute('aria-label')).toBe(SETTINGS_COPY.deleteNoteLabel(NOTES[0]!.text));
    expect(session.asked).toHaveLength(1);
    expect(Object.fromEntries(session.asked[0]!.searchParams)).toEqual(FORGET_ASK);
    const list = s.calls.find((c) => c.url === '/api/poe-notes')!;
    expect(list.init.method).toBe('GET');
    expect(new Headers(list.init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('shows a note as text, never as markup', async () => {
    const sneaky: PoeNote = { index: 1, text: '<img src=x onerror="alert(1)"> likes <b>bold</b>', heldBack: false };
    await mount(auth(fakeSession()), site(undefined, notesBackend([sneaky])).fetchImpl);
    expect(texts()).toEqual([sneaky.text]);
    expect(document.querySelector('[data-notes-list] img, [data-notes-list] b')).toBeNull();
  });

  it('says so when poe has no notes, and hides the list and the private explainer', async () => {
    const { $ } = await mount(auth(fakeSession()), site(undefined, notesBackend([])).fetchImpl);
    expect($('[data-notes-status]').textContent).toBe(SETTINGS_COPY.notesNone);
    expect($('[data-notes-list]').hidden).toBe(true);
    expect($('[data-notes-private]').hidden).toBe(true);
    expect(SETTINGS_COPY.notesCount(1)).toBe("here's the one note poe keeps about you.");
  });

  it('offers to try again when the notes do not load', async () => {
    let down = true;
    const backend = notesBackend();
    const s = site(undefined, (init, url) => (down ? new Response('<html>', { status: 502 }) : backend(init, url)));
    const { $ } = await mount(auth(fakeSession()), s.fetchImpl);
    expect($('[data-notes-status]').textContent).toBe(SETTINGS_COPY.notesFailed);
    expect($('[data-notes-retry]').hidden).toBe(false);
    down = false;
    $<HTMLButtonElement>('[data-notes-retry]').click();
    await vi.waitFor(() => expect(texts()).toHaveLength(3));
    expect($('[data-notes-retry]').hidden).toBe(true);
  });

  it('asks an older sign-in to sign in again to see them', async () => {
    const s = site();
    const { $ } = await mount(auth(fakeSession(() => Response.json({ error: 'InvalidToken' }, { status: 403 }))), s.fetchImpl);
    expect($('[data-notes-status]').textContent).toBe(SETTINGS_COPY.notesNeedsSignIn);
    expect(s.calls.some((c) => c.url.startsWith('/api/poe-notes'))).toBe(false);
    const asked = vi.fn();
    window.addEventListener(SIGNIN_EVENT, asked);
    $<HTMLButtonElement>('[data-notes-signin]').click();
    window.removeEventListener(SIGNIN_EVENT, asked);
    expect(asked).toHaveBeenCalledOnce();
  });

  it('asks before deleting, and "keep it" sends nothing', async () => {
    const s = site();
    await mount(auth(fakeSession()), s.fetchImpl);
    const li = items()[1]!;
    button(li, 'data-note-delete').click();
    expect(button(li, 'data-note-confirm').hidden).toBe(false);
    expect(button(li, 'data-note-delete').hidden).toBe(true);
    expect(document.activeElement).toBe(button(li, 'data-note-yes'));
    // Opening another note's question closes this one.
    button(items()[0]!, 'data-note-delete').click();
    expect(button(li, 'data-note-confirm').hidden).toBe(true);
    button(items()[0]!, 'data-note-no').click();
    expect(button(items()[0]!, 'data-note-confirm').hidden).toBe(true);
    expect(document.activeElement).toBe(button(items()[0]!, 'data-note-delete'));
    expect(s.calls.filter((c) => c.init.method === 'DELETE')).toHaveLength(0);
  });

  it('deletes one note with DELETE ?note=<index>, then shows what is left', async () => {
    const session = fakeSession();
    const s = site();
    const { $ } = await mount(auth(session), s.fetchImpl);
    const li = items()[1]!;
    button(li, 'data-note-delete').click();
    button(li, 'data-note-yes').click();
    await vi.waitFor(() => expect($('[data-notes-status]').textContent).toBe(SETTINGS_COPY.deleted));
    expect($('[data-notes-status]').dataset.outcome).toBe('deleted');
    expect(texts()).toEqual([NOTES[0]!.text, NOTES[2]!.text]);
    expect($('[data-notes-private]').hidden).toBe(true);
    const del = s.calls.find((c) => c.init.method === 'DELETE')!;
    expect(del.url).toBe('/api/poe-notes?note=4');
    expect(new Headers(del.init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(session.asked).toHaveLength(2);
    expect(Object.fromEntries(session.asked[1]!.searchParams)).toEqual(FORGET_ASK);
    // The reader's place: the note that moved up into this one's spot.
    expect(document.activeElement).toBe(button(items()[1]!, 'data-note-delete'));
    expect(s.calls.some((c) => c.url === '/api/poe')).toBe(false);
  });

  it('says when the public copy has not caught up, and when the last note goes', async () => {
    const { $ } = await mount(auth(fakeSession()), site(undefined, notesBackend([NOTES[0]!], false)).fetchImpl);
    button(items()[0]!, 'data-note-delete').click();
    button(items()[0]!, 'data-note-yes').click();
    await vi.waitFor(() => expect($('[data-notes-status]').textContent).toBe(SETTINGS_COPY.deletedLocal));
    expect(items()).toHaveLength(0);
    expect($('[data-notes-list]').hidden).toBe(true);
    expect(document.activeElement).toBe($('[data-notes-status]'));
  });

  it('drops a note that was already gone, and keeps one that failed to delete', async () => {
    let failing = false;
    const backend = notesBackend();
    const s = site(undefined, (init, url) => {
      if (init.method !== 'DELETE') return backend(init, url);
      if (failing) return Response.json({ error: { code: 'upstream', message: 'not now' } }, { status: 502 });
      return Response.json({ error: { code: 'bad_request', message: 'gone' } }, { status: 404 });
    });
    const { $ } = await mount(auth(fakeSession()), s.fetchImpl);
    button(items()[0]!, 'data-note-delete').click();
    button(items()[0]!, 'data-note-yes').click();
    await vi.waitFor(() => expect($('[data-notes-status]').textContent).toBe(SETTINGS_COPY.deleteGone));
    expect(texts()).toEqual([NOTES[1]!.text, NOTES[2]!.text]);

    failing = true;
    button(items()[0]!, 'data-note-delete').click();
    button(items()[0]!, 'data-note-yes').click();
    await vi.waitFor(() => expect($('[data-notes-status]').textContent).toBe('not now'));
    expect(texts()).toEqual([NOTES[1]!.text, NOTES[2]!.text]);
    expect(button(items()[0]!, 'data-note-confirm').hidden).toBe(true);
    expect(button(items()[0]!, 'data-note-delete').hidden).toBe(false);
  });

  it('empties the list once poe has forgotten everything, and when the reader signs out', async () => {
    const { $ } = await mount(auth(fakeSession()));
    $<HTMLButtonElement>('[data-forget-start]').click();
    $<HTMLButtonElement>('[data-forget-yes]').click();
    await vi.waitFor(() => expect($('[data-forget-status]').textContent).toBe(SETTINGS_COPY.forgotten));
    expect(items()).toHaveLength(0);
    expect($('[data-notes-status]').textContent).toBe(SETTINGS_COPY.notesNone);

    const again = await mount(auth(fakeSession()));
    expect(items()).toHaveLength(3);
    window.dispatchEvent(new CustomEvent(SESSION_EVENT, { detail: { did: null } }));
    expect(items()).toHaveLength(0);
    expect(again.$('[data-notes-status]').textContent).toBe('');
  });
});

describe('loadNotes and deleteNote', () => {
  const run = <T>(call: (s: Session, f: typeof fetch) => Promise<T>, api: Api, pds?: (url: URL) => Response) =>
    call(fakeSession(pds), site(undefined, api).fetchImpl);

  it("report the proxy's answers", async () => {
    const load = (api: Api) => run((s, f) => loadNotes(s, f, () => NOW), api);
    expect(await load(() => Response.json({ notes: NOTES }))).toEqual({ kind: 'notes', notes: NOTES });
    expect(await load(() => Response.json({ error: { message: 'x' } }, { status: 401 }))).toEqual({ kind: 'needs-sign-in' });
    expect(await load(() => Response.json({ error: { code: 'not_configured', message: 'not now' } }, { status: 503 }))).toEqual({ kind: 'failed', message: 'not now' });
    expect(await load(() => Response.json({ notes: [{ index: 'one', text: 'x', heldBack: false }] }))).toEqual({ kind: 'failed', message: null });
    expect(await load(() => Promise.reject(new TypeError('offline')))).toEqual({ kind: 'failed', message: null });

    const del = (api: Api) => run((s, f) => deleteNote(s, f, 4, () => NOW), api);
    expect(await del(() => Response.json({ notes: [], published: true }))).toEqual({ kind: 'deleted', notes: [], published: true });
    expect(await del(() => Response.json({ notes: [] }))).toEqual({ kind: 'failed', message: null });
    expect(await del(() => Response.json({ error: { message: 'gone' } }, { status: 404 }))).toEqual({ kind: 'gone' });
    expect(await del(() => Response.json({ error: { message: 'x' } }, { status: 401 }))).toEqual({ kind: 'needs-sign-in' });
    expect(await del(() => new Response('<html>', { status: 500 }))).toEqual({ kind: 'failed', message: null });
  });

  it('never ask the proxy without a token', async () => {
    for (const pds of [() => Response.json({ token: 'not a jwt' }), () => new Response(null, { status: 500 })]) {
      const s = site();
      expect(await loadNotes(fakeSession(pds), s.fetchImpl, () => NOW)).toEqual({ kind: 'failed', message: null });
      expect(await deleteNote(fakeSession(pds), s.fetchImpl, 0, () => NOW)).toEqual({ kind: 'failed', message: null });
      expect(s.calls).toHaveLength(0);
    }
  });

  it('read only well-formed notes, and say what happened in words', () => {
    expect(readNotes(NOTES)).toEqual(NOTES);
    expect(readNotes([{ index: 0, text: '', heldBack: false }])).toBeNull();
    expect(readNotes({ notes: NOTES })).toBeNull();
    expect(deleteText({ kind: 'deleted', notes: [], published: true })).toBe(SETTINGS_COPY.deleted);
    expect(deleteText({ kind: 'deleted', notes: [], published: false })).toBe(SETTINGS_COPY.deletedLocal);
    expect(deleteText({ kind: 'gone' })).toBe(SETTINGS_COPY.deleteGone);
    expect(deleteText({ kind: 'needs-sign-in' })).toBe(SETTINGS_COPY.deleteNeedsSignIn);
    expect(deleteText({ kind: 'failed', message: null })).toBe(SETTINGS_COPY.deleteFailed);
    expect(SETTINGS_COPY.deleteNoteLabel('x'.repeat(80))).toBe(`delete the note: ${'x'.repeat(60)}…`);
  });
});

describe('forgetMe', () => {
  it('lets the PDS pick the lifetime when this clock is off', async () => {
    let first = true;
    const session = fakeSession(() => {
      if (!first) return Response.json({ token: TOKEN });
      first = false;
      return Response.json({ error: 'BadExpiration' }, { status: 400 });
    });
    expect(await forgetMe(session, site().fetchImpl, () => NOW)).toEqual({ kind: 'forgotten', hadNotes: true, published: true });
    expect(session.asked[1]!.searchParams.has('exp')).toBe(false);
  });

  it("reports the proxy's answers", async () => {
    const run = (api: () => Response | Promise<Response>) => forgetMe(fakeSession(), site(api).fetchImpl, () => NOW);
    expect(await run(() => Response.json({ hadNotes: false, published: false }))).toEqual({ kind: 'forgotten', hadNotes: false, published: false });
    expect(await run(() => Response.json({ error: { code: 'bad_request', message: 'x' } }, { status: 401 }))).toEqual({ kind: 'needs-sign-in' });
    expect(await run(() => Response.json({ error: { code: 'not_configured', message: 'not now' } }, { status: 503 }))).toEqual({ kind: 'failed', message: 'not now' });
    expect(await run(() => Promise.reject(new TypeError('offline')))).toEqual({ kind: 'failed', message: null });
    expect(await run(() => new Response('<html>', { status: 500 }))).toEqual({ kind: 'failed', message: null });
  });

  it('never sends a malformed token, or anything when the PDS is down', async () => {
    for (const pds of [() => Response.json({ token: 'not a jwt' }), () => new Response(null, { status: 500 })]) {
      const s = site();
      expect(await forgetMe(fakeSession(pds), s.fetchImpl, () => NOW)).toEqual({ kind: 'failed', message: null });
      expect(s.calls).toHaveLength(0);
    }
  });

  it('says what happened in words', () => {
    expect(outcomeText({ kind: 'forgotten', hadNotes: true, published: true })).toBe(SETTINGS_COPY.forgotten);
    expect(outcomeText({ kind: 'forgotten', hadNotes: true, published: false })).toBe(SETTINGS_COPY.forgottenLocal);
    expect(outcomeText({ kind: 'forgotten', hadNotes: false, published: false })).toBe(SETTINGS_COPY.nothing);
    expect(outcomeText({ kind: 'failed', message: null })).toBe(SETTINGS_COPY.failed);
  });
});
