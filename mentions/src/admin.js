// admin.js
// The droplet's half of the admin page on atpota.to (website/server/admin.ts):
// the potato's state, its guidance, the backup log of its memory, a nap, and
// what Poe didn't say, with an admin's verdict on each.
// Served under /admin/ on the callback server, behind nginx's /admin/ prefix
// block, so a new /admin/... route needs nothing new in nginx.
//
// Two checks, both required:
//   x-atpotato-admin-secret  ADMIN_SHARED_SECRET, held only by the website's
//                            admin proxy. Never DROPLET_SHARED_SECRET.
//   x-atpotato-admin-did     the signed-in admin the proxy verified, which must
//                            also be on ADMIN_DIDS here, or the potato itself.
// The proxy checks its own allowlist first; this one is the droplet's own say.

import { timingSafeEqual, createHash } from 'node:crypto';
import { config, isAdmin, killSwitchEngaged } from './config.js';
import { logger } from './logger.js';
import * as db from './db.js';
import { napStatus, applyNapCommand } from './nap.js';
import { parseNapCommand } from './nap-time.js';
import { currentDraft, previewUrl } from './dispatch-drafts.js';
import {
  GUIDANCE_ARENAS, GUIDANCE_KINDS, GuidanceError, addGuidance, editGuidance, getGuidance, listGuidance, restoreGuidance,
  retireGuidance,
} from './guidance.js';
import { loggedDocuments, memoryHistory, memoryVersion } from './memory-log.js';
import { composeDigest, lastDigest } from './memory-digest.js';
import { publishLesson, retireLesson } from './memory.js';
import { FALLBACK_REPLIES } from './poster.js';
import { faceRules } from './richtext.js';

const MAX_BODY = 16 * 1024;
const DAY_MS = 86400_000;

/** A request the admin page shouldn't have made: answered with its status and the reason. */
export class AdminRequestError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function adminSecretMatches(given) {
  const expected = config.adminSecret;
  if (!expected || expected === config.sharedSecret || typeof given !== 'string') return false;
  const digest = (v) => createHash('sha256').update(v).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

/** The admin a request is from, or an error status. */
export function adminOf(headers) {
  if (!config.adminSecret || config.adminSecret === config.sharedSecret) return { status: 503 };
  if (!adminSecretMatches(headers['x-atpotato-admin-secret'])) return { status: 401 };
  const did = headers['x-atpotato-admin-did'];
  if (typeof did !== 'string' || !(isAdmin(did) || did === config.botDid)) return { status: 403 };
  return { did };
}

const postUrl = (uri) => {
  const m = /^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([^/]+)$/.exec(uri ?? '');
  return m ? `https://bsky.app/profile/${m[1]}/post/${m[2]}` : null;
};

/** What the potato is up to, for the top of the admin page. */
export function adminState(nowMs = Date.now()) {
  const kill = killSwitchEngaged();
  const nap = napStatus(new Date(nowMs));
  const day = new Date(nowMs - 86400_000).toISOString();
  const week = new Date(nowMs - 7 * 86400_000).toISOString();
  const statuses = db.db.prepare('SELECT status, COUNT(*) AS n FROM queue WHERE matched_at >= ? GROUP BY status').all(day);
  const recent = db.db.prepare(`SELECT r.text AS reply, r.reply_uri, r.posted_at, q.text AS asked, q.author_handle, q.uri
    FROM replies r JOIN queue q ON q.id = r.queue_id ORDER BY r.id DESC LIMIT 12`).all();
  const draft = currentDraft();
  return {
    stage: config.stage,
    posting: config.stage >= 4 && !kill && !nap.active,
    killSwitch: kill ?? false,
    nap,
    uptimeSec: Math.round(process.uptime()),
    dms: config.dmEnabled,
    dispatch: {
      enabled: config.dispatch.enabled,
      drafts: config.dispatch.drafts.mode,
      draft: draft ? { id: draft.id, status: draft.status, version: draft.version, title: draft.title, preview: previewUrl(draft) } : null,
    },
    activity: {
      matched24h: Object.fromEntries(statuses.map((s) => [s.status, s.n])),
      replies24h: db.db.prepare('SELECT COUNT(*) AS n FROM replies WHERE posted_at >= ?').get(day).n,
      replies7d: db.db.prepare('SELECT COUNT(*) AS n FROM replies WHERE posted_at >= ?').get(week).n,
    },
    recent: recent.map((r) => ({
      postedAt: r.posted_at, author: r.author_handle ?? null,
      asked: String(r.asked).slice(0, 300), reply: String(r.reply).slice(0, 600),
      askedUrl: postUrl(r.uri), replyUrl: postUrl(r.reply_uri),
    })),
    memory: {
      people: db.memoryDocs().length,
      documents: loggedDocuments().length,
      digest: { enabled: config.memoryDigest.enabled, day: config.memoryDigest.day, hourUtc: config.memoryDigest.hour, last: lastDigest() },
    },
    guidance: { active: listGuidance({ retired: 0 }).active.length, arenas: GUIDANCE_ARENAS, kinds: GUIDANCE_KINDS },
  };
}

// The handle an account last mentioned Poe with, from the queue. A Jetstream match
// has no handle until it is dispatched, so a mention a gate dropped often has none
// of its own; an earlier mention from the same account usually does. Local and
// cheap: nothing here asks the network.
const KNOWN_HANDLE = (did) => `(SELECT h.author_handle FROM queue h
  WHERE h.author_did = ${did} AND h.author_handle IS NOT NULL ORDER BY h.id DESC LIMIT 1)`;

/** Everyone the potato keeps notes on, as the droplet last received them. */
export function adminPeople() {
  const handleOf = db.db.prepare(`SELECT ${KNOWN_HANDLE('?')} AS handle`);
  return db.memoryDocs().map((d) => ({
    did: d.did,
    handle: handleOf.get(d.did)?.handle ?? null,
    notes: JSON.parse(d.notes ?? '[]').length,
    heldBack: d.held_back ?? 0,
    updatedAt: d.updated_at,
    published: Boolean(d.published_at) && !d.publish_note?.startsWith('not published'),
    publishNote: d.publish_note ?? null,
  }));
}

// --- people Poe won't answer -----------------------------------------------------
// The denylist: everyone who opted out ("stop", "leave me alone", "forget me") and
// anyone blocked by hand. Someone who opted out can come back themselves by
// saying "poe come back" (gates/inbound.js comeBackPhrase); a manual block, or
// someone who can't or won't say it, is lifted here.

/** Everyone on the denylist, newest first, with the handle they last wrote to Poe with. */
export function adminDenylist() {
  return db.denylist().map((d) => ({
    did: d.did, handle: d.handle ?? null, reason: d.reason, detail: d.detail ?? null, addedAt: d.added_at,
  }));
}

/** Take one account off the denylist: { did }. */
export function adminUndeny(by, body) {
  const did = typeof body?.did === 'string' ? body.did : '';
  if (!/^did:(plc|web):[^\s]{1,290}$/.test(did)) throw new AdminRequestError('that is not a DID');
  const removed = db.undeny(did);
  if (!removed) throw new AdminRequestError('that account is not on the denylist', 404);
  logger.warn('denylist: lifted on the admin page', { did, by, reason: removed.reason });
  return { did, removed: true, people: adminDenylist() };
}

// --- what Poe didn't say -------------------------------------------------------
// The mentions it let go, the drafts it wasn't allowed to send or chose not to,
// the fallback replies it sent instead, and the weather it didn't post: the rows
// `npm run review` and `npm run weather` read over SSH, for the admin page's
// "what poe didn't say" panel. Each kind (REVIEW_VERDICTS in db.js) is one query
// with the same columns, so the window, the gate filter, the counts and a single
// row are all read the same way. `gate` is what stopped it: for a fallback, the
// gate that refused the rewrite; for weather, the gate, or the status when no
// gate was involved (skipped, expired).

export const OUTCOME_DAYS = 7;
export const OUTCOME_DAYS_MAX = 90;
export const OUTCOME_LIMIT = 100;
export const OUTCOME_LIMIT_MAX = 300;
const TEXT_MAX = 3000;
const GATE_RE = /^[A-Za-z0-9_:-]{1,60}$/;

// The fixed replies the poster sends after a refused rewrite, as they're stored:
// with the face, and without it when faceRules took it off.
const FALLBACK_TEXTS = JSON.stringify([...new Set(FALLBACK_REPLIES
  .flatMap((t) => [t.trim(), faceRules(t, { maxGraphemes: 0 }).trim()]))]);

const ASKED_BY = `q.author_did, COALESCE(q.author_handle, ${KNOWN_HANDLE('q.author_did')}) AS handle,
  q.reason, q.uri, q.text`;
const LAST_REFUSAL = (col) => `(SELECT x.${col} FROM rejections x
  WHERE x.queue_id = q.id AND x.direction = 'outbound' ORDER BY x.id DESC LIMIT 1)`;

/** Each kind's rows: id, at and gate, and whatever else that kind has. Null when it has no table yet. */
const OUTCOME_SQL = {
  gated: () => ({
    sql: `SELECT q.id, q.matched_at AS at, q.gate, q.gate_detail AS detail, NULL AS draft, NULL AS said,
        q.status AS next, ${ASKED_BY}
      FROM queue q WHERE q.status = 'gated_out' AND q.source <> 'voice-sample'`,
    params: [],
  }),
  // A non_answer is a draft Poe declined, which `declined` already has.
  refused: () => ({
    sql: `SELECT r.id, r.rejected_at AS at, r.gate, r.detail, r.subject AS draft, NULL AS said,
        q.status AS next, q.id AS queue_id, ${ASKED_BY}
      FROM rejections r LEFT JOIN queue q ON q.id = r.queue_id
      WHERE r.direction = 'outbound' AND r.gate <> 'non_answer' AND COALESCE(q.source, '') <> 'voice-sample'`,
    params: [],
  }),
  declined: () => ({
    sql: `SELECT q.id, COALESCE(q.settled_at, q.drafted_at, q.matched_at) AS at, q.gate, q.gate_detail AS detail,
        q.draft_text AS draft, NULL AS said, q.status AS next, ${ASKED_BY}
      FROM queue q WHERE q.status = 'declined' AND q.source <> 'voice-sample'`,
    params: [],
  }),
  fallback: () => ({
    sql: `SELECT q.id, p.posted_at AS at, ${LAST_REFUSAL('gate')} AS gate, ${LAST_REFUSAL('detail')} AS detail,
        ${LAST_REFUSAL('subject')} AS draft, p.text AS said, q.status AS next, p.reply_uri, ${ASKED_BY}
      FROM replies p JOIN queue q ON q.id = p.queue_id
      WHERE p.text IN (SELECT value FROM json_each(?)) AND q.source <> 'voice-sample'`,
    params: [FALLBACK_TEXTS],
  }),
  // weather-posts.js creates this table; a database that never loaded it has none.
  weather: () => (weatherTableExists() ? {
    sql: `SELECT w.id, w.created_at AS at, COALESCE(w.gate, w.status) AS gate, w.detail, w.draft_text AS draft,
        w.post_text AS said, w.status AS next, w.kind AS moment, w.subject, w.page, w.facts, w.tag_accounts
      FROM weather_post w WHERE w.status IN ('skipped', 'held', 'rejected', 'expired')`,
    params: [],
  } : null),
};

function weatherTableExists() {
  return Boolean(db.db.prepare(`SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'weather_post'`).get());
}

const clip = (text, max = TEXT_MAX) => (text == null ? null : String(text).slice(0, max));

function parsed(json) {
  try { return json ? JSON.parse(json) : null; } catch { return null; }
}

/** One row as the admin page shows it, with every admin's label on it. */
function shapeOutcome(kind, r, labels) {
  const id = Number(r.id);
  const base = {
    kind, id, at: r.at, gate: r.gate ?? null, detail: clip(r.detail, 600),
    draft: clip(r.draft), labels: labels.get(id) ?? [],
  };
  if (kind === 'weather') {
    const tags = parsed(r.tag_accounts);
    return {
      ...base,
      moment: r.moment, subject: r.subject, status: r.next, page: r.page ?? null,
      trigger: parsed(r.facts)?.trigger ?? null,
      // What a held or capped draft would have gone out as, when that differs from the draft.
      said: r.said && r.said !== r.draft ? clip(r.said) : null,
      tagAccounts: Array.isArray(tags) ? tags.map((a) => a?.handle).filter((h) => typeof h === 'string') : [],
    };
  }
  return {
    ...base,
    author: { did: r.author_did ?? null, handle: r.handle ?? null },
    reason: r.reason ?? null,
    text: clip(r.text),
    said: clip(r.said),
    next: r.next ?? null,
    url: postUrl(r.uri),
    ...(kind === 'refused' ? { queueId: r.queue_id == null ? null : Number(r.queue_id) } : {}),
    ...(kind === 'fallback' ? { replyUrl: postUrl(r.reply_uri) } : {}),
  };
}

function intIn(value, min, max, fallback) {
  if (value == null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n)) throw new AdminRequestError(`${String(value).slice(0, 20)} is not a whole number`);
  return Math.min(max, Math.max(min, n));
}

/**
 * What Poe didn't say in the last `days`, newest first, at most `limit` rows, of
 * one kind or all of them, stopped by one gate or any. The counts are by kind and
 * gate over the whole window, whatever the filters, so the page can offer them.
 */
export function adminOutcomes({ days, kind = null, gate = null, limit } = {}, nowMs = Date.now()) {
  const window = intIn(days, 1, OUTCOME_DAYS_MAX, OUTCOME_DAYS);
  const cap = intIn(limit, 1, OUTCOME_LIMIT_MAX, OUTCOME_LIMIT);
  if (kind != null && !db.REVIEW_KINDS.includes(kind)) {
    throw new AdminRequestError(`kind must be one of ${db.REVIEW_KINDS.join(', ')}`);
  }
  if (gate != null && !GATE_RE.test(gate)) throw new AdminRequestError('that is not a gate');
  const since = new Date(nowMs - window * DAY_MS).toISOString();

  const counts = {};
  let rows = [];
  let total = 0;
  for (const k of db.REVIEW_KINDS) {
    counts[k] = {};
    const query = OUTCOME_SQL[k]();
    if (!query) continue;
    const byGate = db.db.prepare(`SELECT gate, COUNT(*) AS n FROM (${query.sql}) WHERE at >= ?
      GROUP BY gate ORDER BY n DESC, gate`).all(...query.params, since);
    for (const c of byGate) counts[k][c.gate ?? 'unknown'] = Number(c.n);
    if (kind && k !== kind) continue;
    total += gate ? counts[k][gate] ?? 0 : Object.values(counts[k]).reduce((a, b) => a + b, 0);
    const found = db.db.prepare(`SELECT * FROM (${query.sql}) WHERE at >= ? AND (? IS NULL OR gate = ?)
      ORDER BY at DESC, id DESC LIMIT ?`).all(...query.params, since, gate, gate, cap);
    const labels = db.reviewLabelsFor(k, found.map((r) => Number(r.id)));
    rows = rows.concat(found.map((r) => shapeOutcome(k, r, labels)));
  }
  rows.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  rows = rows.slice(0, cap);
  return { days: window, since, kind, gate, limit: cap, total, counts, verdicts: db.REVIEW_VERDICTS, rows };
}

/** One row of one kind, however old, or null. */
export function outcomeRow(kind, id) {
  const query = db.REVIEW_KINDS.includes(kind) ? OUTCOME_SQL[kind]() : null;
  if (!query || !Number.isInteger(id)) return null;
  const row = db.db.prepare(`SELECT * FROM (${query.sql}) WHERE id = ?`).get(...query.params, id);
  return row ? shapeOutcome(kind, row, db.reviewLabelsFor(kind, [id])) : null;
}

/**
 * An admin's verdict on one row: { kind, refId, verdict, note? }. A null verdict
 * takes theirs off again. Answers with every label the row has now.
 */
export function adminLabel(by, body) {
  const kind = body?.kind;
  if (!db.REVIEW_KINDS.includes(kind)) throw new AdminRequestError(`kind must be one of ${db.REVIEW_KINDS.join(', ')}`);
  const refId = Number(body.refId);
  if (!Number.isInteger(refId) || refId < 1) throw new AdminRequestError('refId must be a row id');
  const verdict = body.verdict ?? null;
  if (verdict !== null && !db.REVIEW_VERDICTS[kind].includes(verdict)) {
    throw new AdminRequestError(`verdict must be ${db.REVIEW_VERDICTS[kind].join(' or ')}, or null to take it off`);
  }
  if (body.note != null && typeof body.note !== 'string') throw new AdminRequestError('note must be text');
  if (!outcomeRow(kind, refId)) throw new AdminRequestError(`there is no ${kind} row ${refId}`, 404);
  if (verdict === null) db.clearReviewLabel(kind, refId, by);
  else db.setReviewLabel({ kind, refId, verdict, byDid: by, note: body.note ?? null });
  return { kind, refId, verdict, labels: db.reviewLabelsFor(kind, [refId]).get(refId) ?? [] };
}

async function syncLesson(id) {
  const lesson = db.getLesson(id);
  if (!lesson) return;
  const api = await import('./atproto.js');
  if (lesson.removed_at) await retireLesson(id, { api });
  else await publishLesson(id, { api });
}

/** One guidance change from the admin page. */
export async function adminGuidance(by, body) {
  const { action } = body ?? {};
  if (action === 'add') {
    const kind = body.kind ?? 'rule';
    const { id } = addGuidance({ kind, text: body.text, arenas: body.arenas, authorDid: by });
    if (kind === 'lesson') await syncLesson(id);
    return { id, item: getGuidance(id) };
  }
  const id = Number(body?.id);
  if (!Number.isInteger(id) || id < 1) throw new GuidanceError('id must be a guidance id');
  const before = getGuidance(id);
  if (!before) throw new GuidanceError('no such guidance');
  if (action === 'edit') {
    const result = editGuidance(id, { text: body.text, arenas: body.arenas }, by);
    if (before.kind === 'lesson') {
      await syncLesson(id);
      if (result.id !== id) await syncLesson(result.id);
    }
    return { id: result.id, item: getGuidance(result.id) };
  }
  if (action === 'retire' || action === 'restore') {
    const changed = action === 'retire' ? retireGuidance(id) : restoreGuidance(id);
    if (!changed) throw new GuidanceError(`it is already ${action === 'retire' ? 'retired' : 'active'}`);
    if (before.kind === 'lesson') await syncLesson(id);
    return { id, item: getGuidance(id) };
  }
  throw new GuidanceError('action must be add, edit, retire or restore');
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(Object.assign(new Error('bad json'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function reply(res, status, body) {
  const payload = JSON.stringify(body ?? {});
  res.writeHead(status, {
    'content-type': 'application/json', 'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store', 'x-robots-tag': 'noindex',
  });
  res.end(payload);
}

/** Every /admin/ request. */
export async function handleAdmin(req, res) {
  const who = adminOf(req.headers);
  if (who.status) {
    if (who.status !== 503) logger.warn('admin request refused', { status: who.status, ip: req.socket.remoteAddress });
    return reply(res, who.status, { error: who.status === 503 ? 'AdminNotConfigured' : 'Unauthorized' });
  }
  const url = new URL(req.url, 'http://droplet.local');
  const route = `${req.method} ${url.pathname}`;
  try {
    switch (route) {
      case 'GET /admin/state': return reply(res, 200, adminState());
      case 'GET /admin/guidance': return reply(res, 200, listGuidance());
      case 'POST /admin/guidance': return reply(res, 200, await adminGuidance(who.did, await readJson(req)));
      case 'GET /admin/people': return reply(res, 200, { people: adminPeople() });
      case 'GET /admin/outcomes': {
        const param = (name) => url.searchParams.get(name) || null;
        return reply(res, 200, adminOutcomes({ days: param('days'), kind: param('kind'), gate: param('gate'), limit: param('limit') }));
      }
      case 'POST /admin/label': return reply(res, 200, adminLabel(who.did, await readJson(req)));
      case 'GET /admin/denylist': return reply(res, 200, { people: adminDenylist() });
      case 'POST /admin/denylist': return reply(res, 200, adminUndeny(who.did, await readJson(req)));
      case 'GET /admin/memory/history': {
        const slot = url.searchParams.get('slot') ?? '';
        const scope = url.searchParams.get('scope') ?? '';
        const limit = Number(url.searchParams.get('limit') ?? 30);
        return reply(res, 200, { versions: memoryHistory(slot, scope, Number.isFinite(limit) ? limit : 30) });
      }
      case 'GET /admin/memory/version': {
        const version = memoryVersion(Number(url.searchParams.get('id')));
        return version ? reply(res, 200, version) : reply(res, 404, { error: 'NotFound' });
      }
      case 'GET /admin/digest': {
        const operator = config.adminDids.includes(who.did) ? who.did : config.adminDids[0];
        return reply(res, 200, { text: operator ? composeDigest(Date.now(), operator) : null });
      }
      case 'POST /admin/nap': {
        const body = await readJson(req);
        const command = parseNapCommand(String(body?.text ?? ''), new Date(), config.botHandle);
        if (!command) return reply(res, 400, { error: 'BadRequest', detail: 'say "nap: 2h", "nap: until tomorrow at 9am", "wake" or "nap status"' });
        const result = applyNapCommand(`admin:${who.did}:${Date.now()}`, command);
        return reply(res, 200, { message: result.message, nap: napStatus() });
      }
      default: return reply(res, 404, { error: 'NotFound' });
    }
  } catch (err) {
    if (err instanceof GuidanceError) return reply(res, 400, { error: 'BadRequest', detail: err.message });
    if (err instanceof AdminRequestError) {
      return reply(res, err.status, { error: err.status === 404 ? 'NotFound' : 'BadRequest', detail: err.message });
    }
    if (err?.status) return reply(res, err.status, { error: 'BadRequest' });
    logger.error('admin request failed', { route, err: err.message });
    return reply(res, 500, { error: 'Internal' });
  }
}
