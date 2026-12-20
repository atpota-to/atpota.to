// free-range.js
// Poe wandering the Atmosphere on its own and suggesting posts, the droplet's half.
//
// A few times a day, at times picked at random each day inside FREE_RANGE_WINDOW
// (so Poe doesn't turn up at the same hour every day), or when an operator DMs
// "wander", the droplet asks Poe to have a look around: the timeline about atproto and the
// Atmosphere, the weather station, the garden, whatever it is into lately (its
// interests notebook, a memory slot only it and the operators can see). Poe may
// suggest a post or two with its suggest_post tool, which lands here on the
// callback URL as { wanderId, freeRangeIdea }. Each idea is checked, then DMed to
// the operator on its own, and it is posted only when they answer yes, exactly as
// shown. No idea is ever posted without that yes: this file has no other path to
// createPost.
//
// An idea can be a plain post, a quote of someone's post, or a post with a link
// card, and it can tag up to MAX_TAGS accounts, each shown to the operator by name.
// A site named bare in the text (rpg.actor) links to that site once the droplet has
// opened it, as the Bluesky composer would link it, and the operator sees which do.
// The operator can also ask Poe to change one in the DM; Poe calls suggest_post
// again from that DM (with `revises`), and the new version appears under its reply.
//
// What happened to each idea (posted and how it did, declined and why, or left
// unanswered) goes back to Poe the next time it wanders, so its sense of what is
// worth saying can grow from the operator's answers rather than from a rule list.
// A wander that comes back with nothing, runs out of time or can't start sends the
// operator one short DM saying so, so a quiet wander can be told from no wander.

import { config, isAdmin, killSwitchEngaged } from './config.js';
import { db, nowIso } from './db.js';
import { logger } from './logger.js';
import { isNapping } from './nap.js';
import * as atproto from './atproto.js';
import {
  byteLength, detectHandles, detectLinks, findSiteNames, graphemeLength, hasSchemelessUrl, mentionFacets, siteLinkFacets,
} from './richtext.js';
import { checkMentions, fitPostText, nextTid, ogContent, ogImageUrl, parseConfirmation, postUrl, taggedLine } from './dispatch.js';
import { fetchPublicPage, publicPage } from './dispatch-drafts.js';
import { splitDmText } from './operator-dm.js';

db.exec(`
  -- One look around. Scheduled ones are keyed by their slot, so a restart can't start two.
  CREATE TABLE IF NOT EXISTS free_range_wander (
    id            TEXT PRIMARY KEY,        -- fr-<local date>-w<n> for a scheduled one, fr-ask-<ms> for one asked for
    kind          TEXT NOT NULL,           -- scheduled | asked
    operator_did  TEXT NOT NULL,           -- who the ideas are DMed to
    guidance      TEXT,                    -- the operator's words, when they asked for it
    status        TEXT NOT NULL,           -- asking | wandering | done | failed | skipped
    attempts      INTEGER NOT NULL DEFAULT 0,
    asked_at      TEXT,
    done_key      TEXT UNIQUE,
    note          TEXT,                    -- Poe's last words in the turn, kept for the log
    detail        TEXT,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS free_range_wander_status ON free_range_wander (status, created_at);

  -- Each post Poe suggested, and what became of it.
  CREATE TABLE IF NOT EXISTS free_range_idea (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    wander_id           TEXT,              -- the wander it came from, or null for one written in a DM
    dm_message_id       TEXT,              -- the operator DM Poe was answering when it wrote it
    revises             INTEGER,           -- the idea this one replaces
    operator_did        TEXT NOT NULL,
    topic               TEXT,              -- Poe's own word for it
    text                TEXT NOT NULL,     -- exactly what the operator is shown and what posts
    note                TEXT,              -- why Poe wants to post it, for the operator
    quote_uri           TEXT,
    quote_cid           TEXT,
    quote_author        TEXT,
    quote_excerpt       TEXT,
    link_url            TEXT,
    link_title          TEXT,
    link_description    TEXT,
    mentions            TEXT,              -- JSON [{ handle, did, displayName }]: who it tags
    site_links          TEXT,              -- JSON [host]: the bare site names in the text that link to https://<host>
    status              TEXT NOT NULL,     -- proposed|queued|sending|shown|superseded|declined|expired|confirmed|posting|posted|failed
    convo_id            TEXT,
    parts_sent          INTEGER NOT NULL DEFAULT 0,
    dm_attempts         INTEGER NOT NULL DEFAULT 0,
    shown_at            TEXT,
    decision_message_id TEXT,
    decided_at          TEXT,
    reason              TEXT,              -- the operator's words with a no
    detail              TEXT,
    post_rkey           TEXT UNIQUE,       -- claimed before posting
    post_uri            TEXT,
    post_cid            TEXT,
    posted_at           TEXT,
    created_at          TEXT NOT NULL,
    updated_at          TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS free_range_idea_status ON free_range_idea (status, shown_at);
  CREATE INDEX IF NOT EXISTS free_range_idea_dm ON free_range_idea (dm_message_id, status);

  -- Each day's wander times, picked once at random so a restart can't pick again.
  CREATE TABLE IF NOT EXISTS free_range_plan (
    day         TEXT PRIMARY KEY,          -- the local date, in FREE_RANGE_TZ
    times       TEXT NOT NULL,             -- JSON [ISO time], when each wander is due
    created_at  TEXT NOT NULL
  );

  -- What an operator switched in a DM ("free range on"). FREE_RANGE=off in .env wins.
  CREATE TABLE IF NOT EXISTS free_range_setting (
    key         TEXT PRIMARY KEY,
    value       TEXT NOT NULL,
    set_by      TEXT,
    updated_at  TEXT NOT NULL
  );
`);
// The DM a wander sends when it has no ideas to show: queued | sending | sent | failed.
for (const [column, type] of [['report_text', 'TEXT'], ['report_status', 'TEXT'],
  ['report_attempts', 'INTEGER NOT NULL DEFAULT 0'], ['report_sent_at', 'TEXT']]) {
  try { db.exec(`ALTER TABLE free_range_wander ADD COLUMN ${column} ${type}`); } catch { /* already there */ }
}
try { db.exec('ALTER TABLE free_range_idea ADD COLUMN site_links TEXT'); } catch { /* already there */ }

const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;
const ASK_ATTEMPTS = 3;
const DM_ATTEMPTS = 5;
/** How long after its time a scheduled wander may still start (a restart, a nap that just ended). */
const SLOT_GRACE_MS = 2 * HOUR_MS;
const POST_MAX_GRAPHEMES = 300;
const POST_MAX_BYTES = 3000;
export const MAX_TAGS = 3;
/** The most bare site names one idea checks and links; any after these stay plain text. */
const MAX_SITE_LINKS = 6;
/** How long a site gets to open, redirects included. Poe's tool call is waiting. */
const SITE_CHECK_MS = 5000;
const NOTE_MAX_GRAPHEMES = 400;
const CALLS_PER_TURN = 12;
const RECENT_FOR_POE = 15;
const OPEN = ['queued', 'sending', 'shown'];
const WANDER_ID = /^fr-[A-Za-z0-9-]{4,40}$/;
const TOPIC = /^[a-z0-9][a-z0-9 '&/-]{0,39}$/;

const MODES = ['on', 'ask', 'off'];

/**
 * on, ask or off: what an operator last switched it to in a DM, or else FREE_RANGE.
 * FREE_RANGE=off is the hard off, and nothing stored overrides it.
 */
export function freeRangeMode() {
  if (config.freeRange.mode === 'off') return 'off';
  const stored = db.prepare(`SELECT value FROM free_range_setting WHERE key = 'mode'`).get()?.value;
  return MODES.includes(stored) ? stored : config.freeRange.mode;
}

export function setFreeRangeMode(mode, setBy) {
  if (!MODES.includes(mode)) throw new Error(`not a free range mode: ${mode}`);
  db.prepare(`INSERT INTO free_range_setting (key, value, set_by, updated_at) VALUES ('mode', ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, set_by = excluded.set_by, updated_at = excluded.updated_at`)
    .run(mode, setBy, nowIso());
}

const enabled = () => freeRangeMode() !== 'off';
const getWander = (id) => db.prepare('SELECT * FROM free_range_wander WHERE id = ?').get(id);
export const getIdea = (id) => db.prepare('SELECT * FROM free_range_idea WHERE id = ?').get(id);
const touchIdea = (id, fields) => {
  const keys = Object.keys(fields);
  db.prepare(`UPDATE free_range_idea SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
    .run(...keys.map((k) => fields[k]), nowIso(), id);
};

// --- what an idea may be ------------------------------------------------------------------

/**
 * Why the text can't go out as Poe's post, or null. The reason goes back to Poe to fix.
 * @handles are allowed (they are looked up, and the operator sees who is tagged); links
 * in the text aren't, because a post's link needs a card, and the card is `link`. A
 * site's bare name is fine, and links to the site if it opens (siteLinks), but a name
 * with a path after it is a link missing its scheme, so it is refused like one.
 */
export function ideaTextProblem(text) {
  if (!text.trim()) return 'the post text is empty';
  const n = graphemeLength(text);
  if (n > POST_MAX_GRAPHEMES) return `the post is ${n} graphemes and a post holds ${POST_MAX_GRAPHEMES}`;
  if (byteLength(text) > POST_MAX_BYTES) return `the post is over ${POST_MAX_BYTES} bytes`;
  if (detectLinks(text).length || hasSchemelessUrl(text)) {
    return "leave the link out of the text: give it as `link` and it goes under the post as a card. a site's name on its own, like atproto.com, is fine and links to the site";
  }
  if (/\*\*|__|\[[^\]]+\]\([^)]+\)|^#{1,6}\s/m.test(text)) return 'the post uses markdown, which Bluesky shows literally';
  if (new Set(detectHandles(text)).size > MAX_TAGS) return `the post tags more than ${MAX_TAGS} accounts`;
  return null;
}

/** An at:// URI for a post from its bsky.app link or its at:// URI, or null. */
export function postRef(link) {
  const s = String(link ?? '').trim();
  const at = /^at:\/\/(did:(?:plc|web):[^/\s]+)\/app\.bsky\.feed\.post\/([A-Za-z0-9._~:-]{1,512})$/.exec(s);
  if (at) return { actor: at[1], rkey: at[2] };
  const web = /^https:\/\/(?:bsky\.app|staging\.bsky\.app)\/profile\/([^/\s?#]+)\/post\/([A-Za-z0-9._~:-]{1,512})\/?(?:[?#].*)?$/.exec(s);
  if (web) return { actor: decodeURIComponent(web[1]), rkey: web[2] };
  return null;
}

/**
 * The bare site names in `text` that open as public https pages, in the order they
 * appear: the hosts its post links, each to https://<host>. A name with no site
 * behind it (an NSID, a filename) or whose site is down stays plain text. Every name
 * is checked at once, so the slowest sets the wait. Never throws.
 */
export async function siteLinks(text, deps = defaultDeps) {
  const hosts = [...new Set(findSiteNames(text).map((s) => s.host))].slice(0, MAX_SITE_LINKS);
  const opens = await Promise.all(hosts.map(async (host) => {
    try {
      return (await deps.siteOpens(`https://${host}`)) === true;
    } catch {
      return false;
    }
  }));
  return hosts.filter((_, i) => opens[i]);
}

/** The DM's line naming the site names that link, or null for none. */
export function linkedLine(hosts) {
  if (!hosts?.length) return null;
  const list = hosts.length === 1 ? hosts[0] : `${hosts.slice(0, -1).join(', ')} and ${hosts.at(-1)}`;
  return `it links ${list} to ${hosts.length === 1 ? 'its site' : 'their sites'}.`;
}

// --- Poe's suggestions, from the callback URL ------------------------------------------------

const calls = new Map();
function countCall(key) {
  const n = (calls.get(key) ?? 0) + 1;
  calls.set(key, n);
  if (calls.size > 500) calls.delete(calls.keys().next().value);
  return n;
}

/** Who a suggestion is for: a wander that's under way, or an operator DM Poe is answering. */
function placeOf(body) {
  if (typeof body.wanderId === 'string') {
    if (!WANDER_ID.test(body.wanderId)) return { error: 400 };
    const wander = getWander(body.wanderId);
    if (!wander || !['asking', 'wandering'].includes(wander.status)) return { error: 409, why: 'NotWandering' };
    return { wander, operatorDid: wander.operator_did, key: `w:${wander.id}` };
  }
  if (typeof body.dmId === 'string' && body.dmId && body.dmId.length <= 300 &&
      typeof body.operatorDid === 'string' && /^did:(plc|web):[^\s]{1,290}$/.test(body.operatorDid)) {
    const dm = db.prepare('SELECT * FROM operator_dm WHERE message_id = ?').get(body.dmId);
    if (!dm || dm.operator_did !== body.operatorDid || !isAdmin(dm.operator_did) || dm.status !== 'dispatched') {
      return { error: 409, why: 'NotAnsweringThatDm' };
    }
    return { dm, operatorDid: dm.operator_did, key: `dm:${dm.message_id}` };
  }
  return { error: 400 };
}

const refused = (reason) => ({ status: 200, body: { accepted: false, reason } });

/**
 * suggest_post's call. Answers { status, body }; a check that failed is a 200 with
 * accepted: false and the reason, so Poe can fix the idea and call again in the same turn.
 */
export async function handleIdeaCall(body, deps = defaultDeps) {
  if (!enabled()) return { status: 503, body: { error: 'FreeRangeOff' } };
  const idea = body?.freeRangeIdea;
  if (!body || typeof body !== 'object' || Array.isArray(body) || !idea || typeof idea !== 'object' ||
      typeof idea.text !== 'string' || idea.text.length > 6000 ||
      (idea.note != null && (typeof idea.note !== 'string' || idea.note.length > 4000)) ||
      (idea.topic != null && typeof idea.topic !== 'string') ||
      (idea.quote != null && (typeof idea.quote !== 'string' || idea.quote.length > 600)) ||
      (idea.link != null && (typeof idea.link !== 'string' || idea.link.length > 1000)) ||
      (idea.revises != null && !Number.isSafeInteger(idea.revises))) {
    return { status: 400, body: { error: 'BadRequest' } };
  }
  const place = placeOf(body);
  if (place.error) return { status: place.error, body: { error: place.why ?? 'BadRequest' } };
  if (countCall(place.key) > CALLS_PER_TURN) return { status: 429, body: { error: 'TooManyCalls' } };

  if (place.wander) {
    const n = db.prepare('SELECT COUNT(*) AS n FROM free_range_idea WHERE wander_id = ?').get(place.wander.id).n;
    if (n >= config.freeRange.ideasPerWander) {
      return refused(`that's all the ideas for this wander (${config.freeRange.ideasPerWander}). pick your favourites next time.`);
    }
  }
  let revised = null;
  if (idea.revises != null) {
    revised = getIdea(idea.revises);
    if (!revised || revised.operator_did !== place.operatorDid) return refused(`there's no idea #${idea.revises} to change`);
    if (!['shown', 'declined', 'expired', 'superseded'].includes(revised.status)) {
      return refused(`idea #${revised.id} is ${revised.status}, so there's nothing to change`);
    }
  }

  const text = idea.text.trim();
  const problem = ideaTextProblem(text);
  if (problem) return refused(problem);
  const topic = idea.topic?.trim().toLowerCase() || null;
  if (topic && !TOPIC.test(topic)) return refused('the topic is a word or two, lowercase, like "timeline" or "weather"');
  if (idea.quote && idea.link) return refused('a post can quote a post or carry a link card, not both');
  const recent = db.prepare(`SELECT id FROM free_range_idea WHERE text = ? AND status = 'posted' AND posted_at > ?`)
    .get(text, new Date(Date.now() - 30 * DAY_MS).toISOString());
  if (recent) return refused(`you already posted exactly this (idea #${recent.id})`);

  const [tags, links] = await Promise.all([checkMentions(text, deps), siteLinks(text, deps)]);
  if (tags.problem) return refused(tags.problem);

  let quote = null;
  if (idea.quote) {
    const ref = postRef(idea.quote);
    if (!ref) return refused('`quote` is a bsky.app post link or an at:// post URI');
    try {
      quote = await deps.getPost(ref);
    } catch (err) {
      return refused(`i couldn't look that post up just now (${err.message})`);
    }
    if (!quote) return refused("that post can't be found, or can't be seen");
  }

  let link = null;
  if (idea.link) {
    const url = idea.link.trim();
    if (!publicPage(url)) return refused('`link` is a public https page');
    try {
      link = await deps.pageMeta(url);
    } catch (err) {
      return refused(`i couldn't open ${url} just now (${err.message})`);
    }
    link = { url, title: link?.title?.trim() || new URL(url).hostname, description: link?.description?.trim() || '' };
  }

  const note = idea.note?.trim() ? fitPostText(idea.note.trim(), NOTE_MAX_GRAPHEMES, 4000) : null;
  const at = nowIso();
  db.exec('BEGIN IMMEDIATE');
  let id;
  try {
    // In a DM, one live suggestion per reply: a second one replaces the first.
    if (place.dm) {
      db.prepare(`UPDATE free_range_idea SET status = 'superseded', updated_at = ? WHERE dm_message_id = ? AND status = 'proposed'`)
        .run(at, place.dm.message_id);
    }
    id = Number(db.prepare(`INSERT INTO free_range_idea (wander_id, dm_message_id, revises, operator_did, topic, text, note,
      quote_uri, quote_cid, quote_author, quote_excerpt, link_url, link_title, link_description, mentions, site_links,
      status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      place.wander?.id ?? null, place.dm?.message_id ?? null, revised?.id ?? null, place.operatorDid, topic, text, note,
      quote?.uri ?? null, quote?.cid ?? null, quote?.author ?? null, quote?.excerpt ?? null,
      link?.url ?? null, link ? fitPostText(link.title, 200, 2000) : null, link ? fitPostText(link.description, 300, 3000) : null,
      tags.mentions.length ? JSON.stringify(tags.mentions) : null,
      links.length ? JSON.stringify(links) : null,
      place.wander ? 'queued' : 'proposed', at, at,
    ).lastInsertRowid);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  logger.info('free range idea suggested', { id, wander: place.wander?.id, dm: place.dm?.message_id, topic });
  return { status: 200, body: {
    accepted: true, id, text,
    ...(tags.mentions.length ? { tags: tags.mentions.map((m) => ({ handle: m.handle, displayName: m.displayName })) } : {}),
    ...(links.length ? { links: links.map((h) => `https://${h}`) } : {}),
    note: place.wander
      ? `suggested as idea #${id}, not posted. the operator gets it in a DM and it goes out only if they say yes.`
      : `suggested as idea #${id}, not posted. the operator sees it under your reply and it goes out only if they say yes.`,
  } };
}

/** The wandering turn's last word: { key, freeRangeDone: { wanderId, text } }. */
export function receiveWanderDone(body) {
  const done = body?.freeRangeDone;
  if (!body || typeof body.key !== 'string' || !body.key || body.key.length > 500 || !done ||
      typeof done.wanderId !== 'string' || !WANDER_ID.test(done.wanderId) ||
      typeof done.text !== 'string' || done.text.length > 20000) {
    return { status: 400, body: { error: 'BadRequest' } };
  }
  const wander = getWander(done.wanderId);
  if (!wander || !['asking', 'wandering'].includes(wander.status)) return { status: 200, body: { ok: true, ignored: true } };
  const claimed = db.prepare(`UPDATE free_range_wander SET status = 'done', done_key = ?, note = ?, updated_at = ?
    WHERE id = ? AND done_key IS NULL AND status IN ('asking', 'wandering')`)
    .run(body.key, fitPostText(done.text.trim(), 1000, 8000), nowIso(), wander.id).changes > 0;
  if (!claimed) return { status: 200, body: { ok: true, duplicate: true } };
  const ideas = db.prepare('SELECT COUNT(*) AS n FROM free_range_idea WHERE wander_id = ?').get(wander.id).n;
  logger.info('free range wander done', { id: wander.id, ideas });
  if (!ideas) queueReport(wander.id, emptyReport(done.text));
  return { status: 200, body: { ok: true } };
}

// --- what the operator sees -------------------------------------------------------------------

/** The idea as the operator sees it. Everything that will go out is in it. */
export function ideaBlock(idea, { answer = true } = {}) {
  const lines = [idea.revises ? `idea #${idea.id} (a new version of #${idea.revises}):` : `idea #${idea.id}:`, '', idea.text, ''];
  if (idea.quote_uri) {
    lines.push(`↳ quoting @${idea.quote_author}${idea.quote_excerpt ? `: "${idea.quote_excerpt}"` : ''} (${postUrl(idea.quote_uri)})`);
  }
  if (idea.link_url) lines.push(`↳ with a link card: ${idea.link_title} (${idea.link_url})`);
  const tagged = taggedLine(idea.mentions ? JSON.parse(idea.mentions) : []);
  if (tagged) lines.push(`↳ ${tagged}`);
  const linked = linkedLine(idea.site_links ? JSON.parse(idea.site_links) : []);
  if (linked) lines.push(`↳ ${linked}`);
  if (idea.quote_uri || idea.link_url || tagged || linked) lines.push('');
  if (idea.note) lines.push(`why: ${idea.note}`, '');
  if (answer) {
    lines.push(`reply "yes" to post it or "no" to drop it (a few words after the no help me learn what you like). ` +
      `to change it, just tell me how. if something else comes in first, answer "yes ${idea.id}" or "no ${idea.id}".`);
  }
  return lines.join('\n').trim();
}

/** A DM Poe starts with a wander's idea. */
export function wanderDmText(idea) {
  return `i was wandering around the atmosphere and want to post something ${idea.topic ? `(${idea.topic}) ` : ''}✿\n\n${ideaBlock(idea)}`;
}

/**
 * Called when Poe's reply to an operator DM arrives. If Poe suggested a post in that
 * turn (with suggest_post), returns the reply with the idea under it, else null.
 * The reply is cut to make room; the idea never is.
 */
export function attachIdea(dmId, reply, maxGraphemes = 999) {
  if (!enabled()) return null;
  const idea = db.prepare(`SELECT * FROM free_range_idea WHERE dm_message_id = ? AND status = 'proposed'
    ORDER BY id DESC LIMIT 1`).get(dmId);
  if (!idea) return null;
  const dm = db.prepare('SELECT convo_id FROM operator_dm WHERE message_id = ?').get(dmId);
  const at = nowIso();
  db.exec('BEGIN IMMEDIATE');
  try {
    touchIdea(idea.id, { status: 'shown', shown_at: at, convo_id: dm?.convo_id ?? null });
    if (idea.revises) {
      db.prepare(`UPDATE free_range_idea SET status = 'superseded', updated_at = ? WHERE id = ? AND status = 'shown'`)
        .run(at, idea.revises);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  const block = ideaBlock(getIdea(idea.id));
  const room = maxGraphemes - graphemeLength(block) - 2;
  const head = reply.trim() && room > 20 ? fitPostText(reply.trim(), room, 9000) : '';
  return head ? `${head}\n\n${block}` : block;
}

// --- the operator's answer ----------------------------------------------------------------------

const YES_WORDS = 'yes|y|yep|yeah|yup|ok|okay|sure|post it|go|ship it|send it|lgtm|👍';
const NO_WORDS = 'no|n|nope|nah|skip|pass|drop it|👎';
const NUMBERED_YES = new RegExp(`^(?:${YES_WORDS})\\s*,?\\s*#?(\\d{1,9})$`, 'iu');
const NO_WITH = new RegExp(`^(?:${NO_WORDS})(?:\\s*,?\\s*#?(\\d{1,9}))?(?:\\s*[:,.;!—–-]\\s*|\\s+)(.{1,1000})$`, 'isu');
const NO_NUMBERED = new RegExp(`^(?:${NO_WORDS})\\s*,?\\s*#?(\\d{1,9})$`, 'iu');

/**
 * An answer to an idea: { decision, id, reason }, where id is the idea's number when
 * they gave one and reason is what they said with a no. Null for anything else.
 * "no, too long" is a no with a reason; "no 12 not today" a no to #12 with one.
 */
export function parseIdeaAnswer(text) {
  if (typeof text !== 'string') return null;
  const t = text.trim().replace(/[.!\s]+$/u, '');
  const bare = parseConfirmation(text);
  if (bare) return { decision: bare, id: null, reason: null };
  let m = NUMBERED_YES.exec(t);
  if (m) return { decision: 'yes', id: Number(m[1]), reason: null };
  m = NO_NUMBERED.exec(t);
  if (m) return { decision: 'no', id: Number(m[1]), reason: null };
  m = NO_WITH.exec(text.trim());
  if (m) return { decision: 'no', id: m[1] ? Number(m[1]) : null, reason: m[2].trim() || null };
  return null;
}

/**
 * The idea `answer` (from parseIdeaAnswer) answers in the operator's message `row`, or
 * null. A numbered answer names its idea. A bare one answers the idea Poe showed last,
 * and only if it really was the last thing: nothing the operator said, and no other
 * reply of Poe's, came between it and this answer. Anything else goes to Poe as words.
 */
export function liveIdeaFor(row, answer) {
  if (!enabled() || !answer || !isAdmin(row.operator_did)) return null;
  if (answer.id != null) {
    const idea = getIdea(answer.id);
    return idea?.status === 'shown' && idea.operator_did === row.operator_did && idea.convo_id === row.convo_id ? idea : null;
  }
  const idea = db.prepare(`SELECT * FROM free_range_idea WHERE status = 'shown' AND operator_did = ? AND convo_id = ?
    ORDER BY shown_at DESC, id DESC LIMIT 1`).get(row.operator_did, row.convo_id);
  if (!idea) return null;
  const shown = Date.parse(idea.shown_at);
  if (!(Date.parse(row.received_at) >= shown - 5000)) return null;
  // The message an idea written in a DM answers came before it, whatever the clocks say.
  const between = db.prepare(`SELECT COUNT(*) AS n FROM operator_dm WHERE convo_id = ? AND operator_did = ?
    AND received_at >= ? AND received_at <= ? AND message_id != ? AND message_id != ?`)
    .get(row.convo_id, row.operator_did, idea.shown_at, row.received_at, row.message_id, idea.dm_message_id ?? '').n;
  if (between) return null;
  const lastReply = db.prepare(`SELECT MAX(updated_at) AS at FROM operator_dm WHERE convo_id = ? AND status = 'sent'
    AND message_id != ? AND message_id != ?`).get(row.convo_id, row.message_id, idea.dm_message_id ?? '').at;
  if (lastReply && Date.parse(lastReply) > shown) return null;
  const lastReport = db.prepare(`SELECT MAX(report_sent_at) AS at FROM free_range_wander WHERE operator_did = ?
    AND report_status IN ('sending', 'sent')`).get(row.operator_did).at;
  if (lastReport && Date.parse(lastReport) > shown) return null;
  return idea;
}

/** Settle an idea with the operator's answer. False if it was no longer waiting. */
export function decideIdea(id, decision, messageId, reason = null) {
  return db.prepare(`UPDATE free_range_idea SET status = ?, decision_message_id = ?, decided_at = ?, reason = ?, updated_at = ?
    WHERE id = ? AND status = 'shown'`)
    .run(decision === 'yes' ? 'confirmed' : 'declined', messageId, nowIso(), reason ? reason.slice(0, 1000) : null, nowIso(), id)
    .changes > 0;
}

/**
 * The record an idea posts as. Its tags are exactly the accounts the operator was
 * shown, and its links exactly the site names they were shown.
 */
export function ideaRecord(idea, thumb = null) {
  const mentions = idea.mentions ? JSON.parse(idea.mentions) : [];
  const sites = idea.site_links ? JSON.parse(idea.site_links) : [];
  const record = { $type: 'app.bsky.feed.post', text: idea.text, createdAt: nowIso(), langs: ['en'] };
  const facets = mentionFacets(idea.text, mentions).concat(siteLinkFacets(idea.text, sites))
    .sort((a, b) => a.index.byteStart - b.index.byteStart);
  if (facets.length) record.facets = facets;
  if (idea.quote_uri) {
    record.embed = { $type: 'app.bsky.embed.record', record: { uri: idea.quote_uri, cid: idea.quote_cid } };
  } else if (idea.link_url) {
    record.embed = { $type: 'app.bsky.embed.external', external: {
      uri: idea.link_url, title: idea.link_title ?? '', description: idea.link_description ?? '', ...(thumb ? { thumb } : {}),
    } };
  }
  return record;
}

/**
 * Post a confirmed idea from Poe's account. Returns the line for the DM reply: the
 * post's link, or why it didn't go out. Never throws.
 */
export async function publishIdea(id, deps = defaultDeps) {
  const idea = getIdea(id);
  if (idea?.status !== 'confirmed') return null;
  const fail = (detail) => touchIdea(id, { status: 'failed', detail });
  if (config.stage < 4 || killSwitchEngaged()) {
    fail('posting is off');
    return "i didn't post it: posting is switched off right now (the kill switch, or the stage).";
  }
  if (isNapping()) {
    fail('napping');
    return "i didn't post it: i'm napping. wake me and say yes again.";
  }
  // The card's picture is a nice-to-have: a card without one still goes out.
  let thumb = null;
  if (idea.link_url) {
    try { thumb = await deps.linkThumb(idea.link_url); } catch (err) {
      logger.info('free range card without a picture', { id, error: err.message });
    }
  }
  const rkey = nextTid();
  if (!db.prepare(`UPDATE free_range_idea SET status = 'posting', post_rkey = ?, updated_at = ? WHERE id = ? AND status = 'confirmed'`)
    .run(rkey, nowIso(), id).changes) return null;
  try {
    const res = await deps.createPost(ideaRecord(idea, thumb), rkey);
    touchIdea(id, { status: 'posted', post_uri: res.uri, post_cid: res.cid ?? null, posted_at: nowIso() });
    logger.info('free range idea posted', { id, uri: res.uri });
    return `posted! ${postUrl(res.uri)}`;
  } catch (err) {
    fail(err.message);
    logger.error('free range idea post failed', { id, rkey, error: err.message });
    return `posting failed (${err.message}). it may or may not have gone out, so check my profile before saying yes again.`;
  }
}

// --- asking for a wander ------------------------------------------------------------------------------

const WANDER_COMMAND = /^(?:go\s+)?(?:wander|free[\s-]?range|go\s+explore)(?:\s*[:,—–-]\s*([\s\S]{1,2000}))?$/i;

/** "wander", "go wander: look at what people say about lexicons", or null. */
export function parseWanderCommand(text) {
  if (typeof text !== 'string') return null;
  const m = WANDER_COMMAND.exec(text.trim().replace(/[.!]+$/u, ''));
  return m ? { guidance: m[1]?.trim() || null } : null;
}

/** How Poe has been doing: its recent ideas and what became of them, newest first. */
export async function recentForPoe(deps = defaultDeps) {
  const rows = db.prepare(`SELECT * FROM free_range_idea WHERE status NOT IN ('proposed', 'queued', 'sending')
    ORDER BY id DESC LIMIT ?`).all(RECENT_FOR_POE);
  const posted = rows.filter((r) => r.status === 'posted' && r.post_uri).map((r) => r.post_uri);
  let counts = new Map();
  if (posted.length) {
    try { counts = await deps.postCounts(posted); } catch { /* the ideas go without them */ }
  }
  return rows.map((r) => ({
    id: r.id,
    ...(r.topic ? { topic: r.topic } : {}),
    text: r.text,
    outcome: r.status === 'shown' ? 'waiting' : r.status === 'confirmed' || r.status === 'posting' ? 'posting' : r.status,
    ...(r.reason ? { operatorSaid: r.reason } : {}),
    ...(r.posted_at ? { postedAt: r.posted_at } : {}),
    ...(counts.get(r.post_uri) ? { engagement: counts.get(r.post_uri) } : {}),
    suggestedAt: r.created_at,
  }));
}

async function askAgent(wander, deps) {
  if (!db.prepare(`UPDATE free_range_wander SET attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = 'asking'`)
    .run(nowIso(), wander.id).changes) return;
  let status = 0;
  try {
    const open = db.prepare(`SELECT COUNT(*) AS n FROM free_range_idea WHERE status IN (${OPEN.map(() => '?').join(',')})`).get(...OPEN).n;
    status = await deps.askAgent({
      wanderId: wander.id,
      at: nowIso(),
      ideasAllowed: config.freeRange.ideasPerWander,
      waiting: open,
      recent: await recentForPoe(deps),
      ...(wander.guidance ? { guidance: wander.guidance } : {}),
    });
  } catch (err) {
    logger.warn('free range: ask failed', { id: wander.id, error: err.message });
  }
  if (status === 202 || status === 200) {
    db.prepare(`UPDATE free_range_wander SET status = 'wandering', asked_at = ?, updated_at = ? WHERE id = ? AND status = 'asking'`)
      .run(nowIso(), nowIso(), wander.id);
    logger.info('free range: wandering', { id: wander.id, kind: wander.kind });
  } else if (wander.attempts + 1 >= ASK_ATTEMPTS) {
    db.prepare(`UPDATE free_range_wander SET status = 'failed', detail = ?, updated_at = ? WHERE id = ?`)
      .run(`the agent answered ${status || 'nothing'}`, nowIso(), wander.id);
    queueReport(wander.id, "i tried to go for a wander but couldn't get going (my agent didn't answer). i'll try again next time.");
  }
}

/** Start a wander now. Returns the wander, or { problem } saying why not. */
export async function startWander({ id, kind, operatorDid, guidance = null }, deps = defaultDeps) {
  const running = db.prepare(`SELECT id FROM free_range_wander WHERE status IN ('asking', 'wandering')`).get();
  if (running) return { problem: "i'm already out wandering. i'll DM you what i find." };
  const open = db.prepare(`SELECT COUNT(*) AS n FROM free_range_idea WHERE status IN (${OPEN.map(() => '?').join(',')}) AND operator_did = ?`)
    .get(...OPEN, operatorDid).n;
  if (open >= config.freeRange.maxOpen) {
    return { problem: `you have ${open} of my ideas waiting on an answer already. say yes or no to those first and i'll go again.` };
  }
  const at = nowIso();
  const inserted = db.prepare(`INSERT OR IGNORE INTO free_range_wander (id, kind, operator_did, guidance, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'asking', ?, ?)`).run(id, kind, operatorDid, guidance, at, at).changes > 0;
  if (!inserted) return { problem: 'that wander already happened' };
  await askAgent(getWander(id), deps);
  return getWander(id);
}

/** The reply to "wander" in a DM. */
export async function runWanderCommand(row, command, deps = defaultDeps) {
  if (!enabled()) return null;
  const wander = await startWander({ id: `fr-ask-${deps.now()}`, kind: 'asked', operatorDid: row.operator_did,
    guidance: command.guidance }, deps);
  if (wander.problem) return wander.problem;
  if (wander.status === 'failed') return "i couldn't get going just now (my agent didn't answer). try me again in a bit?";
  return command.guidance
    ? "ok, off i go with that in mind! i'll DM you anything i'd like to post (◕ᴗ◕✿)"
    : "ok, off i go! i'll DM you anything i'd like to post, or tell you if nothing grabs me (◕ᴗ◕✿)";
}

// --- DMs Poe starts --------------------------------------------------------------------------------

/**
 * DM each idea a wander came back with. A send that fails before anything went out is
 * tried again; one that might have gone out is left in `sending` for review, as chat has
 * no idempotency key (the same rule as operator-dm.js).
 */
export async function sendIdeas(deps = defaultDeps) {
  if (config.stage < 4 || killSwitchEngaged() || !config.dmEnabled) return;
  const rows = db.prepare(`SELECT * FROM free_range_idea WHERE status = 'queued' ORDER BY id LIMIT 5`).all();
  for (const row of rows) {
    if (!isAdmin(row.operator_did)) {
      touchIdea(row.id, { status: 'failed', detail: 'not an operator' });
      continue;
    }
    if (!db.prepare(`UPDATE free_range_idea SET status = 'sending', dm_attempts = dm_attempts + 1, updated_at = ?
      WHERE id = ? AND status = 'queued'`).run(nowIso(), row.id).changes) continue;
    let convoId = row.convo_id;
    try {
      if (!convoId) {
        convoId = (await deps.getDmConvoForMembers([row.operator_did]))?.convo?.id;
        if (typeof convoId !== 'string' || !convoId) throw new Error('no conversation with the operator');
        touchIdea(row.id, { convo_id: convoId });
      }
    } catch (err) {
      const failed = row.dm_attempts + 1 >= DM_ATTEMPTS;
      touchIdea(row.id, { status: failed ? 'failed' : 'queued', detail: err.message });
      logger.warn('free range DM: no conversation yet', { id: row.id, error: err.message, failed });
      continue;
    }
    const parts = splitDmText(wanderDmText(row));
    let sent = row.parts_sent;
    try {
      for (; sent < parts.length; sent++) {
        await deps.sendDmMessage(convoId, null, parts[sent]);
        touchIdea(row.id, { parts_sent: sent + 1 });
      }
      touchIdea(row.id, { status: 'shown', shown_at: nowIso() });
      logger.info('free range idea DMed', { id: row.id, parts: parts.length });
    } catch (err) {
      logger.error('free range DM send uncertain; manual review required', { id: row.id, part: sent + 1, error: err.message });
    }
  }
}

// --- wanders that come back empty --------------------------------------------------------------

/** What Poe says after a wander with nothing to show: one line, and its own notes, short. */
export function emptyReport(note) {
  const notes = typeof note === 'string' ? note.trim() : '';
  return notes
    ? `back from a wander. nothing i wanted to post this time.\n\nmy notes: ${fitPostText(notes, 400, 1600)}`
    : 'back from a wander. nothing i wanted to post this time.';
}

/** Queue the one DM a wander with no ideas sends. A wander sends at most one. */
function queueReport(wanderId, text) {
  db.prepare(`UPDATE free_range_wander SET report_text = ?, report_status = 'queued', updated_at = ?
    WHERE id = ? AND report_status IS NULL`).run(text, nowIso(), wanderId);
}

/**
 * Send the queued reports. Like sendIdeas: a send that may have gone out is never
 * tried again, and stays in `sending` (it also counts as Poe having spoken, so a bare
 * yes after it doesn't land on an older idea).
 */
export async function sendReports(deps = defaultDeps) {
  if (config.stage < 4 || killSwitchEngaged() || !config.dmEnabled) return;
  const rows = db.prepare(`SELECT * FROM free_range_wander WHERE report_status = 'queued' ORDER BY created_at LIMIT 5`).all();
  for (const row of rows) {
    if (!isAdmin(row.operator_did)) {
      db.prepare(`UPDATE free_range_wander SET report_status = 'failed', updated_at = ? WHERE id = ?`).run(nowIso(), row.id);
      continue;
    }
    let convoId;
    try {
      convoId = (await deps.getDmConvoForMembers([row.operator_did]))?.convo?.id;
      if (typeof convoId !== 'string' || !convoId) throw new Error('no conversation with the operator');
    } catch (err) {
      const failed = row.report_attempts + 1 >= DM_ATTEMPTS;
      db.prepare(`UPDATE free_range_wander SET report_status = ?, report_attempts = report_attempts + 1, updated_at = ? WHERE id = ?`)
        .run(failed ? 'failed' : 'queued', nowIso(), row.id);
      logger.warn('free range report: no conversation yet', { id: row.id, error: err.message, failed });
      continue;
    }
    if (!db.prepare(`UPDATE free_range_wander SET report_status = 'sending', report_attempts = report_attempts + 1,
      report_sent_at = ?, updated_at = ? WHERE id = ? AND report_status = 'queued'`).run(nowIso(), nowIso(), row.id).changes) continue;
    try {
      for (const part of splitDmText(row.report_text)) await deps.sendDmMessage(convoId, null, part);
      db.prepare(`UPDATE free_range_wander SET report_status = 'sent', updated_at = ? WHERE id = ?`).run(nowIso(), row.id);
      logger.info('free range report DMed', { id: row.id });
    } catch (err) {
      logger.error('free range report send uncertain; not retried', { id: row.id, error: err.message });
    }
  }
}

// --- on, ask or off, from a DM ---------------------------------------------------------------------

const MODE_COMMAND = /^free[\s-]?range\s+(on|ask|off|status)$/i;

/** "free range on" / "free range ask" / "free range off" / "free range status", or null. */
export function parseModeCommand(text) {
  if (typeof text !== 'string') return null;
  const m = MODE_COMMAND.exec(text.trim().replace(/[.!?]+$/u, ''));
  return m ? { mode: m[1].toLowerCase() } : null;
}

const MODE_WORDS = {
  on: "i'll wander on my own a few times a day, at different times each day, and DM you anything i'd like to post",
  ask: 'i\'ll only wander when you DM me "wander"',
  off: 'no wandering, and no ideas, until you switch me back on',
};

/** The reply to "free range on" and friends. Null when FREE_RANGE=off rules it out. */
export function runModeCommand(row, command, deps = defaultDeps) {
  if (config.freeRange.mode === 'off' || !isAdmin(row.operator_did)) return null;
  if (command.mode !== 'status') {
    setFreeRangeMode(command.mode, row.operator_did);
    logger.info('free range mode set in a DM', { mode: command.mode, by: row.operator_did });
    return `ok, free range is ${command.mode}: ${MODE_WORDS[command.mode]}.`;
  }
  const mode = freeRangeMode();
  const lines = [`free range is ${mode}: ${MODE_WORDS[mode]}.`];
  if (mode === 'on') {
    const nowMs = deps.now();
    const day = localParts(nowMs).day;
    const left = planFor(day, nowMs, deps)
      .filter((t, i) => t > nowMs - SLOT_GRACE_MS && !getWander(`fr-${day}-w${i + 1}`)).length;
    lines.push(left
      ? `${left} more wander${left === 1 ? '' : 's'} planned today.`
      : "i'm done wandering for today.");
  }
  const open = db.prepare(`SELECT COUNT(*) AS n FROM free_range_idea WHERE status IN (${OPEN.map(() => '?').join(',')}) AND operator_did = ?`)
    .get(...OPEN, row.operator_did).n;
  if (open) lines.push(`${open} of my ideas ${open === 1 ? 'is' : 'are'} waiting on you.`);
  return lines.join(' ');
}

// --- when to wander -------------------------------------------------------------------------------

/** The local date and minute of the day at `ms` in `tz`, and the zone's offset then. */
export function localParts(ms, tz = config.freeRange.tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return { day: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute), offsetMs: asUtc - Math.floor(ms / 1000) * 1000 };
}

/** The instant a local date and minute of the day happen in `tz`. */
export function localInstant(day, minute, tz = config.freeRange.tz) {
  const [y, m, d] = day.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d, 0, minute);
  const first = guess - localParts(guess, tz).offsetMs;
  return guess - localParts(first, tz).offsetMs;
}

/**
 * A day's wander times: a random count in perDay, at random inside the window, at least
 * minGapMs apart, and none before `fromMs` (a plan made mid-day only looks ahead). The
 * gaps are reserved first and the rest of the window shared out at random, so every
 * spacing that fits is as likely as any other.
 */
export function planWanders(day, fromMs, { tz, window, perDay, minGapMs } = config.freeRange, random = Math.random) {
  const start = Math.max(localInstant(day, window.start, tz), fromMs);
  const end = localInstant(day, window.end, tz);
  let n = perDay[0] + Math.floor(random() * (perDay[1] - perDay[0] + 1));
  while (n > 0 && end - start <= (n - 1) * minGapMs) n--;
  if (n <= 0 || end <= start) return [];
  const free = end - start - (n - 1) * minGapMs;
  return Array.from({ length: n }, () => Math.floor(random() * free))
    .sort((a, b) => a - b)
    .map((offset, i) => start + offset + i * minGapMs);
}

/** The day's plan, made the first time it is asked for and kept. */
function planFor(day, nowMs, deps, { create = true } = {}) {
  const row = db.prepare('SELECT times FROM free_range_plan WHERE day = ?').get(day);
  if (row) return JSON.parse(row.times).map((t) => Date.parse(t));
  if (!create) return [];
  const times = planWanders(day, nowMs + 5 * 60 * 1000, config.freeRange, deps.random ?? Math.random);
  const inserted = db.prepare('INSERT OR IGNORE INTO free_range_plan (day, times, created_at) VALUES (?, ?, ?)')
    .run(day, JSON.stringify(times.map((t) => new Date(t).toISOString())), nowIso()).changes > 0;
  if (inserted) {
    logger.info('free range: wanders planned', { day, at: times.map((t) => localClock(t)) });
    return times;
  }
  return planFor(day, nowMs, deps, { create: false });
}

function localClock(ms) {
  const { minute } = localParts(ms);
  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
}

/**
 * The scheduled wander due at `nowMs`, as { id, at }, or null: the latest planned time
 * that has passed by less than the grace, today's or (just after midnight) yesterday's.
 */
export function dueSlot(nowMs, deps = defaultDeps) {
  const today = localParts(nowMs).day;
  const yesterday = localParts(nowMs - DAY_MS).day;
  for (const [day, create] of [[today, true], [yesterday, false]]) {
    const times = planFor(day, nowMs, deps, { create });
    for (let i = times.length - 1; i >= 0; i--) {
      if (nowMs >= times[i] && nowMs - times[i] < SLOT_GRACE_MS) return { id: `fr-${day}-w${i + 1}`, at: times[i] };
    }
  }
  return null;
}

// --- the tick -------------------------------------------------------------------------------------------

/** One tick: settle wanders, drop ideas nobody answered, start a wander when one is due, send DMs. */
export async function tick(deps = defaultDeps) {
  if (!enabled() || config.stage < 4 || !config.dmEnabled || killSwitchEngaged()) return;
  const nowMs = deps.now();

  for (const wander of db.prepare(`SELECT * FROM free_range_wander WHERE status IN ('asking', 'wandering')`).all()) {
    if (wander.status === 'asking') await askAgent(wander, deps);
    else if (nowMs - Date.parse(wander.asked_at ?? wander.created_at) > config.freeRange.turnTimeoutMs) {
      const settled = db.prepare(`UPDATE free_range_wander SET status = 'done', detail = 'timed out', updated_at = ?
        WHERE id = ? AND status = 'wandering'`).run(nowIso(), wander.id).changes > 0;
      logger.warn('free range: wandering turn timed out', { id: wander.id });
      const ideas = db.prepare('SELECT COUNT(*) AS n FROM free_range_idea WHERE wander_id = ?').get(wander.id).n;
      if (settled && !ideas) queueReport(wander.id, 'i went for a wander but ran out of time before i found anything to post.');
    }
  }

  // By the wall clock, like the timestamps it compares. An idea stuck in `sending` (a
  // DM that may or may not have gone out) expires too, or it would hold a place among
  // the open ideas for good and, with enough of them, stop Poe wandering.
  const stale = new Date(Date.now() - config.freeRange.ideaTtlMs).toISOString();
  const expired = db.prepare(`UPDATE free_range_idea SET status = 'expired', updated_at = ?
    WHERE status IN ('shown', 'queued', 'sending', 'proposed') AND created_at < ?`).run(nowIso(), stale).changes;
  if (expired) logger.info('free range: ideas expired unanswered', { expired });

  if (freeRangeMode() === 'on' && !isNapping() && config.adminDids.length) {
    const slot = dueSlot(nowMs, deps);
    if (slot && !getWander(slot.id)) {
      const started = await startWander({ id: slot.id, kind: 'scheduled', operatorDid: config.adminDids[0] }, deps);
      if (started.problem) {
        const at = nowIso();
        db.prepare(`INSERT OR IGNORE INTO free_range_wander (id, kind, operator_did, status, detail, created_at, updated_at)
          VALUES (?, 'scheduled', ?, 'skipped', ?, ?, ?)`).run(slot.id, config.adminDids[0], started.problem, at, at);
        logger.info('free range: wander skipped', { id: slot.id, why: started.problem });
      }
    }
  }

  await sendIdeas(deps);
  await sendReports(deps);
}

/**
 * Once, on the first start of this version: an operator asked for free range to be on
 * (wandering by itself) while .env still said ask, so it is switched on here, as if
 * they had DMed "free range on". FREE_RANGE=off is left alone, and so is a mode an
 * operator already set in a DM.
 */
export function switchOnOnce() {
  db.exec(`CREATE TABLE IF NOT EXISTS db_chores (chore TEXT PRIMARY KEY, done_at TEXT NOT NULL)`);
  const claimed = db.prepare(`INSERT OR IGNORE INTO db_chores (chore, done_at) VALUES ('free-range:switch-on', ?)`)
    .run(nowIso()).changes > 0;
  if (!claimed || config.freeRange.mode !== 'ask') return false;
  const set = db.prepare(`INSERT OR IGNORE INTO free_range_setting (key, value, set_by, updated_at)
    VALUES ('mode', 'on', 'switch-on-once', ?)`).run(nowIso()).changes > 0;
  if (set) logger.info('free range switched on (once, at the operator\'s request)');
  return set;
}

export function startFreeRange() {
  const { tickMs } = config.freeRange;
  if (config.freeRange.mode === 'off') return null;
  if (!config.dmEnabled || config.stage < 4) {
    logger.warn('free range disabled: needs OPERATOR_DM_ENABLED and stage 4');
    return null;
  }
  switchOnOnce();
  if (config.freeRange.legacyHoursSet) {
    logger.warn('FREE_RANGE_HOURS_UTC is no longer used: wander times are picked each day inside FREE_RANGE_WINDOW');
  }
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try { await tick(); }
    catch (err) { logger.error('free range tick failed', { error: err.message }); }
    finally { running = false; }
  };
  const first = setTimeout(run, 45000);
  first.unref?.();
  const timer = setInterval(run, tickMs);
  timer.unref?.();
  const { tz, window, perDay } = config.freeRange;
  logger.info('free range on', { mode: freeRangeMode(), tz, window: `${window.start / 60}-${window.end / 60}`, perDay });
  return timer;
}

// --- the network -------------------------------------------------------------------------------------

const APPVIEW = 'https://public.api.bsky.app/xrpc';

async function appviewJson(path) {
  const res = await fetch(`${APPVIEW}/${path}`, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** The post to quote, from its link's parts: { uri, cid, author, excerpt }, or null. */
async function getPost({ actor, rkey }) {
  let did = actor;
  if (!/^did:(plc|web):/.test(actor)) {
    if (!/^[a-zA-Z0-9.-]{1,253}$/.test(actor)) return null;
    did = (await appviewJson(`com.atproto.identity.resolveHandle?handle=${encodeURIComponent(actor)}`))?.did;
    if (typeof did !== 'string' || !did.startsWith('did:')) return null;
  }
  const uri = `at://${did}/app.bsky.feed.post/${rkey}`;
  const post = (await appviewJson(`app.bsky.feed.getPosts?uris=${encodeURIComponent(uri)}`))?.posts?.[0];
  if (typeof post?.cid !== 'string') return null;
  const text = typeof post.record?.text === 'string' ? post.record.text.replace(/\s+/g, ' ').trim() : '';
  return { uri: post.uri, cid: post.cid, author: post.author?.handle ?? did, excerpt: text ? fitPostText(text, 120, 1200) : null };
}

/** Likes, reposts, replies and quotes for Poe's posted ideas, by URI. */
async function postCounts(uris) {
  const q = uris.slice(0, 25).map((u) => `uris=${encodeURIComponent(u)}`).join('&');
  const posts = (await appviewJson(`app.bsky.feed.getPosts?${q}`))?.posts ?? [];
  return new Map(posts.map((p) => [p.uri, {
    likes: p.likeCount ?? 0, reposts: p.repostCount ?? 0, replies: p.replyCount ?? 0, quotes: p.quoteCount ?? 0,
  }]));
}

const decode = (s) => s?.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>') ?? null;

/** A page's title and description for its card. Public https pages only, redirects included. */
async function pageMeta(url) {
  const html = await fetchPublicPage(url);
  const title = ogContent(html, 'og:title') ?? /<title[^>]*>([^<]{1,500})<\/title>/i.exec(html)?.[1] ?? null;
  const description = ogContent(html, 'og:description') ??
    /<meta\b[^>]*name=["']description["'][^>]*content=["']([^"']{1,1000})["']/i.exec(html)?.[1] ?? null;
  return { title: decode(title), description: decode(description) };
}

/**
 * Whether a site is there: following at most three redirects, each to a public https
 * page, it answers within SITE_CHECK_MS with anything but "not found" or a server
 * error. A bot wall (401, 403, 429) counts, because it proves there's a site and a
 * person gets through it; what this keeps plain is a name with no site behind it.
 */
export async function siteOpens(url, { fetcher = fetch } = {}) {
  const signal = AbortSignal.timeout(SITE_CHECK_MS);
  let at = url;
  for (let hop = 0; hop < 4; hop++) {
    if (!publicPage(at)) return false;
    const res = await fetcher(at, { redirect: 'manual', signal, headers: { accept: 'text/html' } });
    await res.body?.cancel();
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      at = new URL(location, at).href;
      continue;
    }
    return res.status < 400 || [401, 403, 429].includes(res.status);
  }
  return false;
}

const THUMB_MAX_BYTES = 950 * 1000;

/** The page's og:image, uploaded as a blob for the card. Throws when there isn't a usable one. */
async function linkThumb(url) {
  const html = await fetchPublicPage(url);
  const src = ogImageUrl(html);
  if (!src) throw new Error('no og:image');
  const image = new URL(src, url).href;
  if (!publicPage(image)) throw new Error('the og:image is not a public https address');
  const res = await fetch(image, { redirect: 'error', signal: AbortSignal.timeout(10000) });
  const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (res.status !== 200) throw new Error(`og:image answered ${res.status}`);
  if (!/^image\/(png|jpeg|webp|gif)$/.test(type)) throw new Error(`og:image is ${type || 'untyped'}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > THUMB_MAX_BYTES) throw new Error('og:image is too big');
  return atproto.uploadBlob(bytes, type);
}

export const defaultDeps = {
  now: () => Date.now(),
  random: Math.random,
  async askAgent(body) {
    const res = await fetch(`${config.agentUrl}/free-range/wander`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-atpotato-secret': config.sharedSecret },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    return res.status;
  },
  getPost,
  postCounts,
  pageMeta,
  siteOpens: (url) => siteOpens(url),
  linkThumb,
  resolveMentions: (handles) => atproto.profilesByHandle(handles),
  createPost: (record, rkey) => atproto.createPost(record, { rkey }),
  getDmConvoForMembers: (members) => atproto.getDmConvoForMembers(members),
  sendDmMessage: (convoId, messageId, text) => atproto.sendDmMessage(convoId, messageId, text),
};
