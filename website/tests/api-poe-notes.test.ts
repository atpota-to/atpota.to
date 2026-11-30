import { afterEach, describe, expect, it, vi } from 'vitest';
import * as api from '../api/poe-notes.js';
import { clearIdentityCache } from '../server/identity.js';
import type { LogFields } from '../server/log.js';
import {
  createNotesHandlers,
  MOCK_NOTES,
  NO_SUCH_NOTE,
  NOTES_MESSAGES,
  noteIndex,
  readNotes,
  type NotesDeps,
  type PoeNote,
} from '../server/notes.js';
import { SlidingWindowLimiter } from '../server/rate-limit.js';

// Handler-level tests for /api/poe-notes (server/notes.ts). The bot is a stubbed fetch, and the
// token check is injected, except where the real one shows which method it insists on.

const SECRET = 'test-website-secret-0123456789abcdef';
const ENV = { WEBSITE_SHARED_SECRET: SECRET };
const URL_NOTES = 'https://atpota.to/api/poe-notes';
const BOT = 'https://atpotato-bot.vercel.app';
const DID = 'did:plc:abcdefghijklmnopqrstuvwx';
const NOTES: PoeNote[] = [
  { index: 0, text: 'builds feeds', heldBack: false },
  { index: 4, text: 'blogs at https://someone.example', heldBack: true },
];

const verified = async () => ({ ok: true as const, visitor: { did: DID, handle: 'someone.example' } });

interface Call {
  url: string;
  init: RequestInit;
  body: Record<string, unknown>;
  headers: Headers;
}

function stubFetch(make: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fn = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const call = { url: String(input), init, body: JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>, headers: new Headers(init.headers) };
    calls.push(call);
    return make(call);
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

let ipCounter = 0;
function request(method: 'GET' | 'DELETE', opts: { query?: string; headers?: Record<string, string>; ip?: string } = {}): Request {
  ipCounter++;
  return new Request(`${URL_NOTES}${opts.query ?? ''}`, {
    method,
    headers: { origin: 'https://atpota.to', authorization: 'Bearer aaa.bbb.ccc', 'x-forwarded-for': opts.ip ?? `198.51.100.${ipCounter % 250}`, ...opts.headers },
  });
}

function handlers(env: Record<string, string | undefined> = ENV, extra: NotesDeps = {}) {
  const logs: LogFields[] = [];
  const h = createNotesHandlers({ env: () => env, log: (f) => logs.push(f), identify: verified, ...extra });
  return { ...h, logs };
}

async function errorBody(res: Response): Promise<{ code: string; message: string }> {
  return ((await res.json()) as { error: { code: string; message: string } }).error;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  clearIdentityCache();
});

describe('reading the notes', () => {
  it('asks the bot for every note it keeps about the verified DID, held-back ones included', async () => {
    const bot = stubFetch(() => Response.json({ notes: NOTES }));
    const asked: string[] = [];
    const h = handlers(ENV, { fetch: bot.fn, identify: async (token) => (asked.push(token), verified()) });
    const res = await h.GET(request('GET'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ notes: NOTES });
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(asked).toEqual(['aaa.bbb.ccc']);
    expect(bot.calls).toHaveLength(1);
    expect(bot.calls[0]!.url).toBe(`${BOT}/website/notes`);
    expect(bot.calls[0]!.body).toEqual({ did: DID });
    expect(bot.calls[0]!.headers.get('x-atpotato-website-secret')).toBe(SECRET);
    expect(bot.calls[0]!.init.redirect).toBe('error');
    expect(h.logs).toEqual([{ event: 'notes', status: 200, identity: 'verified', code: 'read' }]);
    expect(JSON.stringify(h.logs)).not.toContain(DID);
    expect(JSON.stringify(h.logs)).not.toContain('builds feeds');
  });

  it('answers 502 when the bot fails, is unreachable or answers nonsense', async () => {
    for (const make of [
      () => new Response(null, { status: 502 }),
      () => Promise.reject(new TypeError('fetch failed')),
      () => Response.json({ notes: [{ index: -1, text: 'x', heldBack: false }] }),
      () => Response.json({ notes: [{ index: 0, text: 'x' }] }),
      () => Response.json({ notes: 'all of them' }),
      () => new Response('<html>', { status: 200 }),
    ]) {
      const h = handlers(ENV, { fetch: stubFetch(make).fn });
      const res = await h.GET(request('GET'));
      expect(res.status).toBe(502);
      expect(await errorBody(res)).toEqual({ code: 'upstream', message: NOTES_MESSAGES.read_failed });
      expect(h.logs[0]!.event).toBe('notes_error');
    }
  });
});

describe('deleting one note', () => {
  it('has the bot delete that note for the verified DID, passes on what is left, and clears the cookie', async () => {
    const bot = stubFetch(() => Response.json({ notes: [NOTES[0]], published: true }));
    const h = handlers(ENV, { fetch: bot.fn });
    const res = await h.DELETE(request('DELETE', { query: '?note=4' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ notes: [NOTES[0]], published: true });
    expect(res.headers.get('set-cookie')).toMatch(/^poe_conversation=; .*Max-Age=0/);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(bot.calls).toHaveLength(1);
    expect(bot.calls[0]!.url).toBe(`${BOT}/website/notes/remove`);
    expect(bot.calls[0]!.body).toEqual({ did: DID, index: 4 });
    expect(bot.calls[0]!.headers.get('x-atpotato-website-secret')).toBe(SECRET);
    expect(h.logs).toEqual([{ event: 'notes', status: 200, identity: 'verified', code: 'removed' }]);
  });

  it('passes on that the public copy has not caught up yet', async () => {
    const h = handlers(ENV, { fetch: stubFetch(() => Response.json({ notes: [], published: false })).fn });
    const res = await h.DELETE(request('DELETE', { query: '?note=0' }));
    expect(await res.json()).toEqual({ notes: [], published: false });
    expect(h.logs[0]!.code).toBe('removed_local');
  });

  it('says a note that is already gone is gone, without clearing the cookie', async () => {
    const h = handlers(ENV, { fetch: stubFetch(() => Response.json({ error: NO_SUCH_NOTE }, { status: 404 })).fn });
    const res = await h.DELETE(request('DELETE', { query: '?note=9' }));
    expect(res.status).toBe(404);
    expect(await errorBody(res)).toEqual({ code: 'bad_request', message: NOTES_MESSAGES.gone });
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('refuses a missing or malformed note number before checking anyone', async () => {
    let asked = false;
    const bot = stubFetch(() => Response.json({ notes: [], published: true }));
    const h = handlers(ENV, { fetch: bot.fn, identify: async () => ((asked = true), verified()) });
    for (const query of ['', '?note=', '?note=-1', '?note=01', '?note=1.5', '?note=abc', '?note=1e3', '?index=1', `?note=${'9'.repeat(20)}`]) {
      const res = await h.DELETE(request('DELETE', { query }));
      expect(res.status, query).toBe(400);
      expect(await errorBody(res)).toEqual({ code: 'bad_request', message: NOTES_MESSAGES.which });
    }
    expect(asked).toBe(false);
    expect(bot.calls).toHaveLength(0);
  });

  it('answers 502 when the bot fails or answers nonsense', async () => {
    for (const make of [
      () => new Response(null, { status: 500 }),
      // A bot without this route yet: its 404 isn't "no such note", and nothing was deleted.
      () => new Response('Not Found', { status: 404 }),
      () => Response.json({ error: 'not found' }, { status: 404 }),
      () => Promise.reject(new TypeError('fetch failed')),
      () => Response.json({ notes: [] }),
      () => Response.json({ published: true }),
    ]) {
      const h = handlers(ENV, { fetch: stubFetch(make).fn });
      const res = await h.DELETE(request('DELETE', { query: '?note=0' }));
      expect(res.status).toBe(502);
      expect(await errorBody(res)).toEqual({ code: 'upstream', message: NOTES_MESSAGES.remove_failed });
      expect(res.headers.get('set-cookie')).toBeNull();
    }
  });
});

describe('who may ask', () => {
  it('refuses a token that does not verify, without reaching the bot', async () => {
    const bot = stubFetch(() => Response.json({ notes: NOTES, published: true }));
    for (const headers of [{ authorization: 'Bearer aaa.bbb.ccc' }, { authorization: 'Basic abc' }, { authorization: '' }]) {
      const h = handlers(ENV, { fetch: bot.fn, identify: async () => ({ ok: false, reason: 'bad_signature' }) });
      for (const res of [await h.GET(request('GET', { headers })), await h.DELETE(request('DELETE', { query: '?note=0', headers }))]) {
        expect(res.status).toBe(401);
        expect(await errorBody(res)).toEqual({ code: 'bad_request', message: NOTES_MESSAGES.sign_in });
      }
    }
    expect(bot.calls).toHaveLength(0);
  });

  it('insists on a forget token: a chat token is refused before any key is looked up', async () => {
    const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const token = (lxm: string) =>
      `${b64({ alg: 'ES256K', typ: 'JWT' })}.${b64({ iss: DID, aud: 'did:web:atpota.to', lxm, exp: Math.floor(Date.now() / 1000) + 60 })}.${'A'.repeat(86)}`;
    // plc.directory is "down", so a token that gets that far fails there; the bot is never asked.
    const net = stubFetch(() => new Response(null, { status: 503 }));
    const h = createNotesHandlers({ env: () => ENV, fetch: net.fn, log: () => undefined });
    const chat = await h.GET(request('GET', { headers: { authorization: `Bearer ${token('to.atpota.poe.chat')}` } }));
    expect(chat.status).toBe(401);
    expect(net.calls).toHaveLength(0);
    const forget = await h.DELETE(request('DELETE', { query: '?note=0', headers: { authorization: `Bearer ${token('to.atpota.poe.forget')}` } }));
    expect(forget.status).toBe(401);
    expect(net.calls.length).toBeGreaterThan(0);
    expect(net.calls.every((c) => c.url.startsWith('https://plc.directory/'))).toBe(true);
  });

  it('works with the chat switched off, but not without identity or configuration', async () => {
    const bot = stubFetch(() => Response.json({ notes: NOTES }));
    expect((await handlers({ ...ENV, POE_CHAT_DISABLED: '1' }, { fetch: bot.fn }).GET(request('GET'))).status).toBe(200);
    let asked = false;
    for (const env of [{ ...ENV, POE_IDENTITY_DISABLED: '1' }, {}, { ...ENV, POE_AGENT_URL: 'http://bot.example' }]) {
      const h = handlers(env, { fetch: bot.fn, identify: async () => ((asked = true), verified()) });
      for (const res of [await h.GET(request('GET')), await h.DELETE(request('DELETE', { query: '?note=0' }))]) {
        expect(res.status).toBe(503);
        expect(await errorBody(res)).toEqual({ code: 'not_configured', message: NOTES_MESSAGES.unavailable });
      }
    }
    expect(asked).toBe(false);
  });

  it('is refused from a foreign origin before anything is verified', async () => {
    let asked = false;
    const h = handlers(ENV, { identify: async () => ((asked = true), verified()) });
    for (const res of [
      await h.GET(request('GET', { headers: { origin: 'https://evil.example' } })),
      await h.DELETE(request('DELETE', { query: '?note=0', headers: { origin: 'https://evil.example' } })),
    ]) {
      expect(res.status).toBe(403);
      expect(await errorBody(res)).toEqual({ code: 'bad_request', message: NOTES_MESSAGES.origin });
    }
    expect(asked).toBe(false);
  });

  it('limits each IP before a token is checked, and each verified DID before the bot', async () => {
    const bot = stubFetch(() => Response.json({ notes: NOTES }));
    let checks = 0;
    const rules = [{ limit: 2, windowMs: 60_000 }];
    const h = handlers(ENV, { fetch: bot.fn, limiter: new SlidingWindowLimiter(rules), now: () => 1_000_000, identify: async () => (checks++, verified()) });
    expect((await h.GET(request('GET', { ip: '203.0.113.1' }))).status).toBe(200);
    expect((await h.GET(request('GET', { ip: '203.0.113.1' }))).status).toBe(200);
    const byIp = await h.GET(request('GET', { ip: '203.0.113.1' }));
    expect(byIp.status).toBe(429);
    expect(byIp.headers.get('retry-after')).toBe('60');
    expect(await errorBody(byIp)).toEqual({ code: 'rate_limited', message: NOTES_MESSAGES.rate_limited });
    expect(checks).toBe(2);
    // The same person from another address: their DID has had its two already.
    const byDid = await h.GET(request('GET', { ip: '203.0.113.2' }));
    expect(byDid.status).toBe(429);
    expect(checks).toBe(3);
    expect(bot.calls).toHaveLength(2);
    expect(h.logs.filter((l) => l.status === 429).map((l) => l.code)).toEqual(['local_ip', 'local_did']);
  });
});

describe('mock mode (POE_MOCK=1)', () => {
  it('lists the sample notes and deletes them without the bot, per visitor', async () => {
    const bot = stubFetch(() => new Response(null, { status: 500 }));
    const h = handlers({ POE_MOCK: '1' }, { fetch: bot.fn });
    expect(await (await h.GET(request('GET'))).json()).toEqual({ notes: MOCK_NOTES });
    const res = await h.DELETE(request('DELETE', { query: `?note=${MOCK_NOTES[0]!.index}` }));
    expect(await res.json()).toEqual({ notes: MOCK_NOTES.slice(1), published: true });
    expect((await h.DELETE(request('DELETE', { query: `?note=${MOCK_NOTES[0]!.index}` }))).status).toBe(404);
    expect(await (await h.GET(request('GET'))).json()).toEqual({ notes: MOCK_NOTES.slice(1) });
    expect(bot.calls).toHaveLength(0);
  });

  it('is ignored in production', async () => {
    const bot = stubFetch(() => Response.json({ notes: [] }));
    const h = handlers({ ...ENV, POE_MOCK: '1', VERCEL_ENV: 'production' }, { fetch: bot.fn });
    expect(await (await h.GET(request('GET'))).json()).toEqual({ notes: [] });
    expect(bot.calls).toHaveLength(1);
  });
});

describe('helpers', () => {
  it('reads a note number only as plain digits', () => {
    expect(noteIndex(`${URL_NOTES}?note=0`)).toBe(0);
    expect(noteIndex(`${URL_NOTES}?note=12`)).toBe(12);
    for (const q of ['', '?note=', '?note=+1', '?note=0x1', '?note= 1', '?note=007']) expect(noteIndex(`${URL_NOTES}${q}`), q).toBeNull();
  });

  it('takes only a list of well-formed notes from the bot', () => {
    expect(readNotes(NOTES)).toEqual(NOTES);
    expect(readNotes([{ ...NOTES[0], extra: 'dropped' }])).toEqual([NOTES[0]]);
    expect(readNotes(null)).toBeNull();
    expect(readNotes([{ index: 0, text: '', heldBack: false }])).toBeNull();
    expect(readNotes([{ index: 0, text: 'x'.repeat(4001), heldBack: false }])).toBeNull();
    expect(readNotes(Array.from({ length: 501 }, (_, i) => ({ index: i, text: 'x', heldBack: false })))).toBeNull();
  });
});

describe('api/poe-notes.ts entry point', () => {
  it('wires GET and DELETE to the handlers, and refuses everything else with 405', async () => {
    vi.stubEnv('WEBSITE_SHARED_SECRET', '');
    vi.stubEnv('POE_MOCK', '');
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    // Without the secret both answer 503 before any token is checked or the network is used.
    expect((await api.GET(request('GET'))).status).toBe(503);
    expect((await api.DELETE(request('DELETE', { query: '?note=0' }))).status).toBe(503);
    for (const method of ['POST', 'PUT', 'PATCH', 'OPTIONS', 'HEAD'] as const) {
      const res = await api[method](new Request(URL_NOTES, { method }));
      expect(res.status, method).toBe(405);
      expect(res.headers.get('allow')).toBe('GET, DELETE');
    }
  });
});
