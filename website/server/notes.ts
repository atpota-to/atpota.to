/**
 * Poe's notes about the signed-in visitor, one at a time, for the settings page:
 *
 *   GET    /api/poe-notes            -> 200 { notes: [{ index, text, heldBack }] }
 *   DELETE /api/poe-notes?note=<n>   -> 200 { notes, published }: the notes left once note n is gone
 *
 * Every note Poe keeps is listed, including the ones the droplet holds back from the public
 * record in Poe's repo (a link, or over 300 graphemes; `heldBack`), so the page shows the whole
 * of what Poe remembers and not only what anyone can read in the repo.
 *
 * Who: both need `Authorization: Bearer <jwt>`, an atproto service-auth token the visitor's own
 * PDS signed for atpota.to and to.atpota.poe.forget, the method "forget me" already uses
 * (server/identity.ts checks it). Reading reuses that method rather than getting one of its own,
 * on purpose:
 *
 *   - Whoever holds a forget token can already empty every note, so letting the same token read
 *     them grants nothing new. The line that matters runs between the chat token, which the
 *     widget sends with every message, and anything that changes notes. A chat token is still
 *     refused here, so it can never delete one.
 *   - A method of its own would have to join the rpc permission in atpotato's permission set
 *     (lexicons/to/atpota/authFull.json). The production build refuses to go out until the
 *     published set matches the file (scripts/publish-lexicons.ts --vercel), and a sign-in only
 *     picks a changed set up when its session refreshes, so the list would fail for every
 *     signed-in visitor until then. Nothing new is declared: public/oauth-client-metadata.json
 *     and src/blog/auth.ts SCOPE stay as they are.
 *
 * Where: the verified DID goes to the bot's website channel over the chat's shared secret
 * (bot/agent/channels/website.ts):
 *
 *   POST {agentUrl}/website/notes          { did }          -> { notes }
 *   POST {agentUrl}/website/notes/remove   { did, index }   -> { notes, published }, or 404
 *
 * The bot deletes a note the way an admin's remove does (bot/agent/lib/memory-admin.ts), which
 * is the change Poe's own person__remove_memory makes: the Blob copy Poe recalls, then the
 * droplet's copy, its backup log and the public record. `published` is whether the droplet took
 * the new version; when it didn't, Poe's next turn with the visitor hands it over again.
 *
 * Order: origin (403) -> identity / config (503) -> note number (400) -> rate limit by IP (429)
 * -> token (401) -> rate limit by DID (429) -> bot (502, or 404 for a note that's already gone)
 * -> 200. Like "forget me", POE_CHAT_DISABLED does not stop this; POE_IDENTITY_DISABLED does,
 * since then there is no way to tell who is asking. A delete also clears the conversation
 * cookie, as forgetting does: a chat that already recalled the note starts over without it.
 */

import { readConfig, type Env } from './config.js';
import { clearedCookie } from './cookie.js';
import { jsonError } from './http.js';
import { bearerToken, identify, POE_FORGET_LXM, type IdentifyResult } from './identity.js';
import { consoleLogger, errorName, type Logger } from './log.js';
import type { ErrorCode } from './messages.js';
import { isAllowedOrigin } from './origin.js';
import { clientIp, SlidingWindowLimiter, type WindowRule } from './rate-limit.js';
import { SECRET_HEADER } from './upstream.js';

/** Above the bot's own Blob timeouts and its hand-off to the droplet. */
export const NOTES_TIMEOUT_MS = 20_000;
/** More than any one person's notes; a longer answer from the bot is treated as nonsense. */
export const MAX_NOTES = 500;
export const MAX_NOTE_LENGTH = 4000;
export const NOTES_ALLOW = 'GET, DELETE';

const MINUTE = 60_000;
/**
 * Per instance, like the chat's limiter (server/rate-limit.ts), and best effort the same way.
 * Counted per IP before a token is checked, since checking one can reach plc.directory, and per
 * verified DID before the bot is asked. Room for someone to read their notes and delete every
 * one of them, a few times over.
 */
export const NOTES_RULES: readonly WindowRule[] = [
  { limit: 60, windowMs: 10 * MINUTE },
  { limit: 300, windowMs: 24 * 60 * MINUTE },
];

/** Every message a visitor can see from these routes. Lowercase, friendly, no internals. */
export const NOTES_MESSAGES = {
  origin: 'poe only shows its notes on atpota.to.',
  method: 'poe only lists or deletes notes here.',
  unavailable: "poe can't show its notes from the website right now. try again a little later.",
  which: "poe couldn't tell which note you meant.",
  rate_limited: "that's a lot of asking in a short time. give poe a few minutes to catch up.",
  sign_in: "poe couldn't tell it's you. sign in again, then ask once more.",
  gone: 'that note was already gone.',
  read_failed: "poe couldn't find its notes just now. try again in a moment.",
  remove_failed: "poe couldn't delete that note just now. try again in a moment.",
} as const;

export interface PoeNote {
  /** The number Poe keeps the note under. Never reused, so a stale one can only miss. */
  index: number;
  text: string;
  /** Kept out of the public record in Poe's repo; Poe still remembers it. */
  heldBack: boolean;
}

/** The notes in a bot answer, or null for anything that isn't a list of them. */
export function readNotes(value: unknown): PoeNote[] | null {
  if (!Array.isArray(value) || value.length > MAX_NOTES) return null;
  const notes: PoeNote[] = [];
  for (const item of value) {
    const n = item as Partial<PoeNote> | null;
    if (typeof n !== 'object' || n === null) return null;
    if (typeof n.index !== 'number' || !Number.isSafeInteger(n.index) || n.index < 0) return null;
    if (typeof n.text !== 'string' || n.text.length === 0 || n.text.length > MAX_NOTE_LENGTH) return null;
    if (typeof n.heldBack !== 'boolean') return null;
    notes.push({ index: n.index, text: n.text, heldBack: n.heldBack });
  }
  return notes;
}

/** The note number in `?note=<n>`: digits only, no sign, no leading zero. Null otherwise. */
export function noteIndex(requestUrl: string): number | null {
  let raw: string | null;
  try {
    raw = new URL(requestUrl).searchParams.get('note');
  } catch {
    return null;
  }
  return raw !== null && /^(?:0|[1-9]\d{0,14})$/.test(raw) ? Number(raw) : null;
}

/* ---------- the bot ---------- */

export type BotAnswer<T> = { ok: true; value: T } | { ok: false; status?: number; error?: unknown; gone?: boolean };

/** What the bot says when the note asked for isn't there (bot/agent/channels/website.ts). */
export const NO_SUCH_NOTE = 'no such note';

interface BotCall {
  agentUrl: string;
  secret: string;
  did: string;
  fetch: typeof fetch;
}

async function askBot(call: BotCall, path: string, body: Record<string, unknown>): Promise<BotAnswer<unknown> & { detail?: unknown }> {
  let res: Response;
  try {
    res = await call.fetch(`${call.agentUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [SECRET_HEADER]: call.secret },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(NOTES_TIMEOUT_MS),
    });
  } catch (error) {
    return { ok: false, error };
  }
  if (!res.ok) {
    // Kept for removeNoteOnBot, which needs to know why a 404 is one.
    const detail = (await res.json().catch(() => null)) as unknown;
    return { ok: false, status: res.status, detail };
  }
  const value = (await res.json().catch(() => null)) as unknown;
  return value === null ? { ok: false, status: res.status } : { ok: true, value };
}

/** Every note Poe keeps about a verified DID. */
export async function notesOnBot(call: BotCall): Promise<BotAnswer<PoeNote[]>> {
  const answer = await askBot(call, '/website/notes', { did: call.did });
  if (!answer.ok) return { ok: false, status: answer.status, error: answer.error };
  const notes = readNotes((answer.value as { notes?: unknown }).notes);
  return notes ? { ok: true, value: notes } : { ok: false, status: 200 };
}

/** Deletes one of a verified DID's notes. A note that's already gone answers `gone: true`. */
export async function removeNoteOnBot(call: BotCall & { index: number }): Promise<BotAnswer<{ notes: PoeNote[]; published: boolean }>> {
  const answer = await askBot(call, '/website/notes/remove', { did: call.did, index: call.index });
  if (!answer.ok) {
    // Only the bot's own word that the note is gone counts. A bare 404 is a bot that doesn't
    // have this route yet (the website deployed first), and the note is still there.
    const gone = answer.status === 404 && (answer.detail as { error?: unknown } | null)?.error === NO_SUCH_NOTE;
    return { ok: false, status: answer.status, error: answer.error, gone };
  }
  const body = answer.value as { notes?: unknown; published?: unknown };
  const notes = readNotes(body.notes);
  if (!notes || typeof body.published !== 'boolean') return { ok: false, status: 200 };
  return { ok: true, value: { notes, published: body.published } };
}

/* ---------- the handlers ---------- */

/** What `POE_MOCK=1` shows: one of each kind, so the page can be worked on without the bot. */
export const MOCK_NOTES: readonly PoeNote[] = [
  { index: 0, text: 'builds a bluesky client for knitters, and likes answers with an example in them.', heldBack: false },
  { index: 1, text: 'prefers short answers.', heldBack: false },
  { index: 3, text: 'keeps a garden on atpota.to and writes about it at https://example.com/garden', heldBack: true },
];

export interface NotesDeps {
  env?: () => Env;
  /** Defaults to the global fetch, looked up on every call. */
  fetch?: typeof fetch;
  now?: () => number;
  log?: Logger;
  limiter?: SlidingWindowLimiter;
  /** Verifies a forget token. Defaults to server/identity.ts with this fetch and clock. */
  identify?: (token: string) => Promise<IdentifyResult>;
}

export interface NotesHandlers {
  GET(request: Request): Promise<Response>;
  DELETE(request: Request): Promise<Response>;
  methodNotAllowed(request: Request): Promise<Response>;
}

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

const answer = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { ...JSON_HEADERS, ...headers } });

export function createNotesHandlers(deps: NotesDeps = {}): NotesHandlers {
  const env = deps.env ?? (() => process.env);
  const doFetch: typeof fetch = deps.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const now = deps.now ?? (() => Date.now());
  const log = deps.log ?? consoleLogger;
  const limiter = deps.limiter ?? new SlidingWindowLimiter(NOTES_RULES);
  const verify = deps.identify ?? ((token: string) => identify(token, { fetch: doFetch, now, lxm: POE_FORGET_LXM }));
  /** POE_MOCK's notes, per instance, so a delete under `npm run dev` sticks until a restart. */
  const mockNotes = new Map<string, PoeNote[]>();

  /** A refusal before the bot, logged by its fixed reason code. */
  const refuse = (status: number, code: ErrorCode, message: string, reason: string, headers?: Record<string, string>) => {
    log({ event: 'notes', status, code: reason });
    return jsonError(status, code, message, headers);
  };

  /** Null when `key` may go ahead (and counts it), else the 429. */
  function limited(key: string): Response | null {
    const t = now();
    const wait = limiter.wait(key, t);
    if (wait > 0) {
      return refuse(429, 'rate_limited', NOTES_MESSAGES.rate_limited, key.startsWith('did:') ? 'local_did' : 'local_ip', {
        'retry-after': String(Math.max(1, Math.ceil(wait / 1000))),
      });
    }
    limiter.record(key, t);
    return null;
  }

  type Ready = { did: string; agentUrl: string; secret: string; mock: boolean };

  /** Everything both methods check before the bot: who is asking, and whether they may. */
  async function visitor(request: Request): Promise<Ready | Response> {
    const config = readConfig(env());
    if (!config.identity) return refuse(503, 'not_configured', NOTES_MESSAGES.unavailable, 'identity_disabled');
    if (!config.mock && (!config.secret || !config.agentUrl)) {
      return refuse(503, 'not_configured', NOTES_MESSAGES.unavailable, config.secret ? 'bad_agent_url' : 'no_secret');
    }
    const byIp = limited(`ip:${clientIp(request.headers)}`);
    if (byIp) return byIp;
    const token = bearerToken(request);
    const result: IdentifyResult = token
      ? await verify(token).catch((): IdentifyResult => ({ ok: false, reason: 'no_key' }))
      : { ok: false, reason: 'malformed' };
    if (!result.ok) {
      log({ event: 'notes', status: 401, identity: result.reason });
      return jsonError(401, 'bad_request', NOTES_MESSAGES.sign_in);
    }
    const byDid = limited(`did:${result.visitor.did}`);
    if (byDid) return byDid;
    return { did: result.visitor.did, agentUrl: config.agentUrl ?? '', secret: config.secret ?? '', mock: config.mock };
  }

  const mockFor = (did: string) => mockNotes.get(did) ?? mockNotes.set(did, [...MOCK_NOTES]).get(did)!;

  const failed = (outcome: { status?: number; error?: unknown }, message: string) => {
    log({
      event: 'notes_error',
      status: 502,
      ...(outcome.status !== undefined ? { code: `bot_${outcome.status}` } : {}),
      ...(outcome.error !== undefined ? { error: errorName(outcome.error) } : {}),
    });
    return jsonError(502, 'upstream', message);
  };

  async function GET(request: Request): Promise<Response> {
    if (!isAllowedOrigin(request.headers.get('origin'), request.url)) {
      return refuse(403, 'bad_request', NOTES_MESSAGES.origin, 'origin');
    }
    const ready = await visitor(request);
    if (ready instanceof Response) return ready;
    if (ready.mock) {
      log({ event: 'notes', status: 200, identity: 'verified', code: 'read', mock: true });
      return answer({ notes: mockFor(ready.did) });
    }
    const outcome = await notesOnBot({ agentUrl: ready.agentUrl, secret: ready.secret, did: ready.did, fetch: doFetch });
    if (!outcome.ok) return failed(outcome, NOTES_MESSAGES.read_failed);
    log({ event: 'notes', status: 200, identity: 'verified', code: 'read' });
    return answer({ notes: outcome.value });
  }

  async function DELETE(request: Request): Promise<Response> {
    if (!isAllowedOrigin(request.headers.get('origin'), request.url)) {
      return refuse(403, 'bad_request', NOTES_MESSAGES.origin, 'origin');
    }
    const index = noteIndex(request.url);
    if (index === null) return refuse(400, 'bad_request', NOTES_MESSAGES.which, 'note_index');
    const ready = await visitor(request);
    if (ready instanceof Response) return ready;
    // The visitor's own chat may hold the note, recalled before; the next one starts without it.
    const cleared = { 'set-cookie': clearedCookie(request.url) };

    if (ready.mock) {
      const notes = mockFor(ready.did);
      if (!notes.some((n) => n.index === index)) return refuse(404, 'bad_request', NOTES_MESSAGES.gone, 'gone');
      mockNotes.set(ready.did, notes.filter((n) => n.index !== index));
      log({ event: 'notes', status: 200, identity: 'verified', code: 'removed', mock: true });
      return answer({ notes: mockNotes.get(ready.did), published: true }, cleared);
    }
    const outcome = await removeNoteOnBot({ agentUrl: ready.agentUrl, secret: ready.secret, did: ready.did, index, fetch: doFetch });
    if (!outcome.ok && outcome.gone) return refuse(404, 'bad_request', NOTES_MESSAGES.gone, 'gone');
    if (!outcome.ok) return failed(outcome, NOTES_MESSAGES.remove_failed);
    log({ event: 'notes', status: 200, identity: 'verified', code: outcome.value.published ? 'removed' : 'removed_local' });
    return answer(outcome.value, cleared);
  }

  async function methodNotAllowed(_request: Request): Promise<Response> {
    return refuse(405, 'bad_request', NOTES_MESSAGES.method, 'method', { allow: NOTES_ALLOW });
  }

  return { GET, DELETE, methodNotAllowed };
}
