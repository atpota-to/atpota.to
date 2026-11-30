// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Auth, Session } from '../src/blog/auth.js';
import { COPY } from '../src/poe/copy.js';
import { PoeIdentity } from '../src/poe/identity.js';
import { mountPoe, unmountPoe } from '../src/poe/index.js';
import { resetStoresForTests, session as sessionStore } from '../src/poe/storage.js';

// The chat's account line links "its notes" to /settings, where a signed-in reader can see
// every note Poe keeps about them and delete each one (src/poe/ui.ts renderAccount).

const DID = 'did:plc:abcdefghijklmnopqrstuvwx';

function signedIn(): Auth {
  const session: Session = {
    did: DID,
    pds: 'https://pds.example',
    fetch: vi.fn(async () => Response.json({ token: 'aaa.bbb.ccc' })),
    signOut: async () => undefined,
  };
  return {
    mode: 'site',
    eager: true,
    start: vi.fn(async () => ({ session, callback: false, error: null })),
    warm: () => undefined,
    prepare: async () => {
      throw new Error('not in these tests');
    },
    go: () => undefined,
  };
}

/** One answer from the proxy, naming the reader as it verified them. */
const answer = () =>
  new Response(
    [
      ['ready', { conversation: 'continued' }],
      ['visitor', { signedIn: true, handle: 'someone.example' }],
      ['block', { text: 'hi', block: 0 }],
      ['done', { text: 'hi', links: [] }],
    ]
      .map(([event, data]) => `event: ${event as string}\ndata: ${JSON.stringify(data)}\n\n`)
      .join(''),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );

describe("the chat's link to poe's notes", () => {
  beforeEach(() => {
    document.body.innerHTML = '<main id="main"></main>';
    document.body.dataset.page = 'home';
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    resetStoresForTests();
    window.sessionStorage.clear();
  });
  afterEach(() => unmountPoe());

  it('links "its notes" to /settings without changing the line, signed in and once named', async () => {
    const fetchImpl = vi.fn(async () => answer()) as unknown as typeof fetch;
    const widget = mountPoe({ fetchImpl, identity: new PoeIdentity(signedIn(), { store: sessionStore() }) })!;
    widget.open();
    await vi.waitFor(() => expect(widget.account.textContent).toBe(COPY.signedIn));
    const link = () => widget.account.querySelector('a')!;
    expect(link().getAttribute('href')).toBe('/settings');
    expect(link().textContent).toBe(COPY.notesLink);

    await widget.send('remember me?');
    expect(widget.account.textContent).toBe(COPY.knownAs('someone.example'));
    expect(link().getAttribute('href')).toBe('/settings');
    expect(link().textContent).toBe(COPY.notesLink);
  });

  it('leaves the page for /settings rather than opening the sign-in dialog', async () => {
    document.body.insertAdjacentHTML('beforeend', '<dialog data-blog-signin data-poe-ready></dialog>');
    const asked = vi.fn();
    window.addEventListener('poe:signin', asked);
    const widget = mountPoe({ identity: new PoeIdentity(signedIn(), { store: sessionStore() }) })!;
    widget.open();
    await vi.waitFor(() => expect(widget.account.querySelector('a')).not.toBeNull());
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    // The widget's handler sits on the account line, below the document. Note whether it
    // cancelled the click, then stop jsdom from trying to navigate.
    let cancelled: boolean | null = null;
    document.addEventListener('click', (e) => ((cancelled = e.defaultPrevented), e.preventDefault()), { once: true });
    widget.account.querySelector('a')!.dispatchEvent(click);
    window.removeEventListener('poe:signin', asked);
    expect(cancelled).toBe(false);
    expect(asked).not.toHaveBeenCalled();
    expect(widget.opened).toBe(true);
  });
});
