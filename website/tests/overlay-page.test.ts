// @vitest-environment jsdom
/**
 * The whole overlay page (src/overlay/index.ts) wired up, with the network faked: the PDS,
 * PLC and appview lookups fail, and Jetstream is a socket the test sends messages down.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url).href), 'utf8');
const STREAMER = 'did:plc:streamerstreamer0000000';

class FakeSocket {
  static all: FakeSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  close() {}
  /** A new message in the streamer's stream.place chat. */
  chat(did: string, rkey: string, text: string) {
    const record = { $type: 'place.stream.chat.message', text, streamer: STREAMER, createdAt: new Date().toISOString() };
    this.onmessage?.({ data: JSON.stringify({ kind: 'commit', did, time_us: Date.now() * 1000, commit: { operation: 'create', collection: 'place.stream.chat.message', rkey, record } }) });
  }
}

async function openOverlay(search: string): Promise<FakeSocket> {
  vi.resetModules();
  FakeSocket.all = [];
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  window.history.replaceState(null, '', `/overlay/?streamer=${STREAMER}&${search}`);
  document.body.innerHTML = read('../overlay/index.html').split('<body')[1]!.replace(/^[^>]*>/, '');
  await import('../src/overlay/index.js');
  await vi.waitFor(() => expect(FakeSocket.all.length).toBe(1), { timeout: 3000 });
  return FakeSocket.all[0]!;
}

const chatLines = () => [...document.querySelectorAll('[data-ov-widget="chat"] [data-ov-chat-list] > *')].map((li) => li.textContent!.replace(/\s+/g, ' ').trim());

describe('the overlay page', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows the stream's chat in a chat box on a screen share's frame, which isn't in the main layout", async () => {
    const socket = await openOverlay('scene=screenshare&sk=screenshare&fw=chat:beside:100&sw=off');
    const box = document.querySelector<HTMLElement>('[data-ov-widget="chat"]')!;
    expect(box.hidden).toBe(false);
    expect(box.closest('[data-ov-frame-slot]')).not.toBeNull();
    socket.chat('did:plc:viewerone000000000000000', '3abc1', 'is that a dog on stream');
    await vi.waitFor(() => expect(chatLines()).toHaveLength(1));
    expect(chatLines()[0]).toContain('is that a dog on stream');
    expect(box.dataset.state).toBe('ready');
  });

  it('shows it in a chat box in the main layout, and leaves it off the screen when there is no chat box', async () => {
    let socket = await openOverlay('w=chat:tr:100');
    socket.chat('did:plc:viewerone000000000000000', '3abc1', 'hello');
    await vi.waitFor(() => expect(chatLines()).toHaveLength(1));
    socket = await openOverlay('w=badge:tr:100');
    socket.chat('did:plc:viewerone000000000000000', '3abc2', 'hello again');
    await new Promise((r) => setTimeout(r, 50));
    expect(chatLines()).toEqual([]);
    expect(document.querySelector<HTMLElement>('[data-ov-widget="chat"]')!.hidden).toBe(true);
  });
});
