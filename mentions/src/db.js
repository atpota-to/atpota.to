// db.js
// SQLite via node:sqlite (Node 22 built-in — no native module to compile, which
// matters on a 1 GB droplet). Synchronous by design: every write here is a
// single small row, the volume is a few hundred rows a day, and synchronous
// calls mean the cursor watermark and the row it describes cannot interleave.
//
// WAL so a reader (`npm run review`) never blocks the consumer.

import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';
import { logger } from './logger.js';

export const db = new DatabaseSync(config.dbFile);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA busy_timeout = 5000;
  PRAGMA foreign_keys = ON;

  -- Last processed Jetstream position. One row, id = the host it belongs to,
  -- because two hosts do not share a sequence space.
  CREATE TABLE IF NOT EXISTS cursor (
    host       TEXT PRIMARY KEY,
    seq        INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  );

  -- Dedup. Jetstream is at-least-once and a reconnect redelivers; the
  -- notification sweep re-offers the same posts on every poll.
  CREATE TABLE IF NOT EXISTS seen (
    did        TEXT NOT NULL,
    rkey       TEXT NOT NULL,
    first_seen TEXT NOT NULL,
    source     TEXT NOT NULL,
    PRIMARY KEY (did, rkey)
  );

  -- Matched posts and their progress through the pipeline.
  CREATE TABLE IF NOT EXISTS queue (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    did            TEXT NOT NULL,
    rkey           TEXT NOT NULL,
    uri            TEXT NOT NULL,
    cid            TEXT NOT NULL,
    author_did     TEXT NOT NULL,
    author_handle  TEXT,
    text           TEXT NOT NULL,
    reason         TEXT NOT NULL,          -- mention | reply
    langs          TEXT,                   -- JSON array as posted
    record_created TEXT,                   -- record.createdAt, verbatim
    thread_root    TEXT NOT NULL,          -- session address for the agent
    root_uri       TEXT NOT NULL,          -- strong ref for reply.root
    root_cid       TEXT NOT NULL,
    parent_uri     TEXT NOT NULL,          -- strong ref for reply.parent
    parent_cid     TEXT NOT NULL,
    upstream_uri   TEXT,                   -- what the matched post replies to
    thread_context TEXT,                   -- JSON: the thread as the agent was shown it
    status         TEXT NOT NULL,          -- matched|gated_out|sent_to_agent|drafted|posted|rejected|declined|failed
    gate           TEXT,                   -- which gate stopped it, if any
    gate_detail    TEXT,
    draft_key      TEXT UNIQUE,            -- the agent's idempotency key
    draft_text     TEXT,
    draft_links    TEXT,                   -- JSON array of the turn's tool-result URLs
    source         TEXT NOT NULL,          -- jetstream | notification
    attempts       INTEGER NOT NULL DEFAULT 0,
    matched_at     TEXT NOT NULL,
    sent_at        TEXT,
    drafted_at     TEXT,
    settled_at     TEXT,
    UNIQUE (did, rkey)
  );
  CREATE INDEX IF NOT EXISTS queue_status_idx ON queue (status, matched_at);
  CREATE INDEX IF NOT EXISTS queue_author_idx ON queue (author_did, matched_at);
  CREATE INDEX IF NOT EXISTS queue_thread_idx ON queue (thread_root);

  -- What actually got posted.
  CREATE TABLE IF NOT EXISTS replies (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    queue_id    INTEGER NOT NULL REFERENCES queue(id),
    author_did  TEXT NOT NULL,             -- who we replied TO
    in_reply_to TEXT NOT NULL,
    reply_uri   TEXT NOT NULL,
    reply_cid   TEXT NOT NULL,
    text        TEXT NOT NULL,
    post_count  INTEGER NOT NULL DEFAULT 1,
    posted_at   TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS replies_author_idx ON replies (author_did, posted_at);
  CREATE INDEX IF NOT EXISTS replies_posted_idx ON replies (posted_at);

  -- Every draft a gate refused, with the gate that refused it. This is the eval
  -- corpus for the agent's prompt, so it keeps the whole draft, not a summary.
  CREATE TABLE IF NOT EXISTS rejections (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    queue_id    INTEGER REFERENCES queue(id),
    direction   TEXT NOT NULL,             -- inbound | outbound | agent (a turn that failed)
    gate        TEXT NOT NULL,
    detail      TEXT,
    subject     TEXT,                      -- the post text (inbound) or draft (outbound)
    rejected_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS rejections_gate_idx ON rejections (gate, rejected_at);

  -- Opt-outs and manual blocks. An opt-out can be undone by the person ("poe come
  -- back", gates/inbound.js comeBackPhrase) or by an admin on the admin page;
  -- a manual block only by an admin.
  CREATE TABLE IF NOT EXISTS denylist (
    did        TEXT PRIMARY KEY,
    reason     TEXT NOT NULL,              -- opt_out | manual
    detail     TEXT,
    added_at   TEXT NOT NULL
  );

  -- When we last told an account we were out of answers, so the notice goes
  -- once per cooldown window rather than on every question after the limit.
  CREATE TABLE IF NOT EXISTS cooldowns (
    did         TEXT PRIMARY KEY,
    notified_at TEXT NOT NULL,
    gate        TEXT NOT NULL
  );

  -- Standing corrections from the people who run the potato, sent to the
  -- agent with every turn. Written only from a post whose signed author is on
  -- ADMIN_DIDS, or from the command line (src/tools/lessons.js).
  CREATE TABLE IF NOT EXISTS lessons (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    text        TEXT NOT NULL,
    author_did  TEXT,                      -- null when added from the command line
    source_uri  TEXT,                      -- the post that taught it, if any
    added_at    TEXT NOT NULL,
    removed_at  TEXT
  );

  -- The potato's notes about each person, as the agent last saved them, and
  -- whether that version is in the public repo yet. The agent keeps the
  -- primary copy in Vercel Blob; this is what gets published, and what
  -- npm run memory reads.
  CREATE TABLE IF NOT EXISTS memory_docs (
    did           TEXT PRIMARY KEY,
    content       TEXT NOT NULL,           -- the document exactly as the agent stored it
    notes         TEXT NOT NULL,           -- JSON: the notes that may be published
    held_back     INTEGER NOT NULL DEFAULT 0, -- notes kept private by the publish rules
    updated_at    TEXT NOT NULL,
    published_at  TEXT,                    -- null until the repo has this version
    publish_note  TEXT                     -- why it is not published, when it is not
  );

  -- Scan approvals are tied to one agent dispatch generation. A fixed post
  -- record key makes retries of the escalation safe after uncertain PDS writes.
  CREATE TABLE IF NOT EXISTS scan_approvals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    turn_id TEXT NOT NULL,
    post_uri TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    queue_id INTEGER NOT NULL REFERENCES queue(id),
    escalation_uri TEXT NOT NULL UNIQUE,
    escalation_cid TEXT,
    post_text TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    bot_expires_at INTEGER,
    approval_token TEXT,
    failure_reason TEXT,
    status TEXT NOT NULL,
    admin_reply_uri TEXT UNIQUE,
    admin_did TEXT,
    option_id TEXT,
    updated_at TEXT NOT NULL,
    UNIQUE(session_id, request_id)
  );
  CREATE INDEX IF NOT EXISTS scan_approvals_status_idx ON scan_approvals(status, expires_at);

  -- One scan per dispatched post and attempt, regardless of how many workers
  -- share the session. A subsequent dispatch generation gets a fresh claim.
  CREATE TABLE IF NOT EXISTS scan_budget_claims (
    post_uri TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    session_id TEXT NOT NULL,
    queue_id INTEGER NOT NULL REFERENCES queue(id),
    claimed_at TEXT NOT NULL,
    PRIMARY KEY (post_uri, attempt)
  );

  -- Raw list_records reservations are separate from the one-shot scan claim.
  -- The primary key serializes all workers for one dispatch generation.
  CREATE TABLE IF NOT EXISTS list_records_budget_claims (
    post_uri TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    queue_id INTEGER NOT NULL REFERENCES queue(id),
    session_id TEXT NOT NULL,
    pages_claimed INTEGER NOT NULL DEFAULT 0 CHECK (pages_claimed BETWEEN 0 AND 10),
    records_claimed INTEGER NOT NULL DEFAULT 0 CHECK (records_claimed BETWEEN 0 AND 1000),
    claimed_at TEXT NOT NULL,
    PRIMARY KEY (post_uri, attempt)
  );

  -- Non-Bluesky sessions (website and operator DM) have no queued post.
  -- This is a session-lifetime cap, NOT a per-turn cap: never reset it on a
  -- new turn or server restart. It is independent of post-bound reservations.
  CREATE TABLE IF NOT EXISTS list_records_session_budget_claims (
    session_id TEXT PRIMARY KEY,
    pages_claimed INTEGER NOT NULL DEFAULT 0 CHECK (pages_claimed BETWEEN 0 AND 10),
    records_claimed INTEGER NOT NULL DEFAULT 0 CHECK (records_claimed BETWEEN 0 AND 1000),
    claimed_at TEXT NOT NULL
  );

  -- Search pages are reserved before contacting the PDS. A retry of the
  -- same dispatch cannot recover spent pages; a new attempt gets three more.
  CREATE TABLE IF NOT EXISTS bluesky_search_budget_claims (
    post_uri TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    queue_id INTEGER NOT NULL REFERENCES queue(id),
    session_id TEXT NOT NULL,
    pages_claimed INTEGER NOT NULL CHECK (pages_claimed BETWEEN 1 AND 3),
    claimed_at TEXT NOT NULL,
    PRIMARY KEY (post_uri, attempt)
  );
  CREATE TABLE IF NOT EXISTS bluesky_search_session_budget_claims (
    session_id TEXT PRIMARY KEY,
    pages_claimed INTEGER NOT NULL CHECK (pages_claimed BETWEEN 1 AND 3),
    claimed_at TEXT NOT NULL
  );

  -- Bot-loop backoff: a per-account quiet period with an expiry.
  CREATE TABLE IF NOT EXISTS backoff (
    did        TEXT PRIMARY KEY,
    until      TEXT NOT NULL,
    reason     TEXT NOT NULL,
    set_at     TEXT NOT NULL
  );
`);

// SQLite cannot ALTER a CHECK constraint. Rebuild only legacy budget tables,
// copying every reservation so an upgrade never grants previously spent pages.
const budgetTables = [
  ['list_records_budget_claims', `
    CREATE TABLE list_records_budget_claims_upgrade (
      post_uri TEXT NOT NULL,
      attempt INTEGER NOT NULL,
      queue_id INTEGER NOT NULL REFERENCES queue(id),
      session_id TEXT NOT NULL,
      pages_claimed INTEGER NOT NULL DEFAULT 0 CHECK (pages_claimed BETWEEN 0 AND 10),
      records_claimed INTEGER NOT NULL DEFAULT 0 CHECK (records_claimed BETWEEN 0 AND 1000),
      claimed_at TEXT NOT NULL,
      PRIMARY KEY (post_uri, attempt)
    )`, 'post_uri, attempt, queue_id, session_id, pages_claimed, records_claimed, claimed_at'],
  ['list_records_session_budget_claims', `
    CREATE TABLE list_records_session_budget_claims_upgrade (
      session_id TEXT PRIMARY KEY,
      pages_claimed INTEGER NOT NULL DEFAULT 0 CHECK (pages_claimed BETWEEN 0 AND 10),
      records_claimed INTEGER NOT NULL DEFAULT 0 CHECK (records_claimed BETWEEN 0 AND 1000),
      claimed_at TEXT NOT NULL
    )`, 'session_id, pages_claimed, records_claimed, claimed_at'],
];
function isLegacyBudgetTable(name) {
  const { sql } = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name);
  return /BETWEEN\s+0\s+AND\s+3\b/i.test(sql) || /BETWEEN\s+0\s+AND\s+300\b/i.test(sql);
}
const legacyBudgetTables = budgetTables.filter(([name]) => isLegacyBudgetTable(name));
if (legacyBudgetTables.length) {
  // PRAGMA foreign_keys must be set outside the transaction. Check integrity
  // before commit and restore enforcement even if the rebuild fails.
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const [name, create, columns] of legacyBudgetTables) {
        // Another process may have migrated this table while we waited for the lock.
        if (!isLegacyBudgetTable(name)) continue;
        const upgrade = `${name}_upgrade`;
        db.exec(create);
        db.exec(`INSERT INTO ${upgrade} (${columns}) SELECT ${columns} FROM ${name}`);
        db.exec(`DROP TABLE ${name}`);
        db.exec(`ALTER TABLE ${upgrade} RENAME TO ${name}`);
      }
      if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('Budget migration violated foreign keys');
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

// Existing installations have scan_approvals but not the bot's signed fields.
// Old approvals without a token must not be forwarded as signed responses.
for (const [column, type] of [['bot_expires_at', 'INTEGER'], ['approval_token', 'TEXT'], ['failure_reason', 'TEXT']]) {
  try { db.exec(`ALTER TABLE scan_approvals ADD COLUMN ${column} ${type}`); }
  catch { /* column already present */ }
}

// Added after the replies table shipped; harmless when it already exists.
try { db.exec('ALTER TABLE replies ADD COLUMN post_count INTEGER NOT NULL DEFAULT 1'); }
catch { /* column already present */ }
// Without this the links a turn's tools returned are lost the moment postReply
// finishes, so anything re-evaluating a stored draft -- the bench, a review, a
// retry -- silently falls back to the host allowlist and can reject a link that
// production would have accepted.
try { db.exec('ALTER TABLE queue ADD COLUMN draft_links TEXT'); }
catch { /* column already present */ }
try { db.exec('ALTER TABLE queue ADD COLUMN draft_retries INTEGER NOT NULL DEFAULT 0'); }
catch { /* column already present */ }
// Where reading the thread above a post starts, and what was read, kept so a
// retry shows the agent the same thread and a review can see what it saw.
try { db.exec('ALTER TABLE queue ADD COLUMN upstream_uri TEXT'); }
catch { /* column already present */ }
try { db.exec('ALTER TABLE queue ADD COLUMN thread_context TEXT'); }
catch { /* column already present */ }
// How the post spoke to Poe (gates/inbound.js ADDRESS): reply, opening,
// vocative, named, address_block or passing. Kept so a later dispatch can tell
// the agent, and so a review can see why a mention was or wasn't answered.
try { db.exec('ALTER TABLE queue ADD COLUMN address TEXT'); }
catch { /* column already present */ }
// The lesson's record key in the potato's repo, once it is published there.
try { db.exec('ALTER TABLE lessons ADD COLUMN rkey TEXT'); }
catch { /* column already present */ }
// JSON: when each note was first seen here, by its text. Added 2026-10-21;
// every record then goes back to the sweep, so the repo gains the dates.
try {
  db.exec('ALTER TABLE memory_docs ADD COLUMN noted_at TEXT');
  db.exec('UPDATE memory_docs SET published_at = NULL');
} catch { /* column already present */ }

// --- guidance ----------------------------------------------------------------
// Standing guidance from the people who run the potato, in one place: the
// lessons an admin's "remember:" post teaches (published as records), the
// private "style:" voice notes from a DM, and rules for one arena ("dispatch:"
// and the like, or saved by the agent when the operator asks it to remember
// what changed in a round of edits). Each names the arenas it applies to; the
// agent reads them all through POST /memory and gives each turn the ones for
// its arena (bot/agent/instructions/guidance.ts). See src/guidance.js.
//
// Until 2026-11-02 lessons and style notes were two tables sent only with
// Bluesky replies. Both are copied in once, lessons keeping their ids (so their
// published records and `npm run lessons -- remove <id>` still line up); the
// old tables stay, unwritten, as they were.
db.exec(`
  CREATE TABLE IF NOT EXISTS guidance (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    kind        TEXT NOT NULL CHECK (kind IN ('lesson', 'style', 'rule')),
    text        TEXT NOT NULL,
    arenas      TEXT NOT NULL,             -- comma-separated, from GUIDANCE_ARENAS
    author_did  TEXT,                      -- null when added from the command line
    source_uri  TEXT,                      -- the post or DM it came from, if any
    added_at    TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    removed_at  TEXT,
    rkey        TEXT,                      -- a lesson's record key once published
    legacy      TEXT UNIQUE                -- 'lessons:<id>' / 'style:<id>' when copied in
  );
`);

/** Where guidance can apply: the agent's arenas (bot/agent/lib/memory-access.ts). */
export const GUIDANCE_ARENAS = ['bluesky', 'website', 'weather', 'dispatch', 'free-range', 'operator-dm'];
/** Everywhere Poe speaks in public. Lessons and style notes apply here unless narrowed. */
export const PUBLIC_ARENAS = ['bluesky', 'website', 'weather', 'dispatch', 'free-range'];

/** Copy lessons and style notes in, once each. Runs at startup; safe to run again. */
export function migrateGuidance() {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(`
      INSERT INTO guidance (id, kind, text, arenas, author_did, source_uri, added_at, updated_at, removed_at, rkey, legacy)
      SELECT l.id, 'lesson', l.text, ?, l.author_did, l.source_uri, l.added_at, COALESCE(l.removed_at, l.added_at),
             l.removed_at, l.rkey, 'lessons:' || l.id
      FROM lessons l
      WHERE NOT EXISTS (SELECT 1 FROM guidance g WHERE g.legacy = 'lessons:' || l.id)
        AND NOT EXISTS (SELECT 1 FROM guidance g WHERE g.id = l.id)
    `).run(PUBLIC_ARENAS.join(','));
    const styleTable = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'style_feedback'`).get();
    if (styleTable) {
      db.prepare(`
        INSERT INTO guidance (kind, text, arenas, author_did, source_uri, added_at, updated_at, removed_at, legacy)
        SELECT 'style', s.text, ?, s.author_did, s.source_uri, s.added_at, COALESCE(s.removed_at, s.added_at),
               s.removed_at, 'style:' || s.id
        FROM style_feedback s
        WHERE NOT EXISTS (SELECT 1 FROM guidance g WHERE g.legacy = 'style:' || s.id)
        ORDER BY s.id
      `).run(PUBLIC_ARENAS.join(','));
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
migrateGuidance();

/**
 * Free range (free-range.js) arrived on 2026-12-04, after many lessons and style notes
 * were kept for every public arena of the time. Those that still apply everywhere in
 * public apply to Poe's free-range posts too. Once: an operator who narrows one later
 * keeps their choice.
 */
export function widenGuidanceForFreeRange() {
  db.exec(`CREATE TABLE IF NOT EXISTS db_chores (chore TEXT PRIMARY KEY, done_at TEXT NOT NULL)`);
  db.exec('BEGIN IMMEDIATE');
  try {
    const claimed = db.prepare(`INSERT OR IGNORE INTO db_chores (chore, done_at) VALUES ('guidance:free-range', ?)`)
      .run(new Date().toISOString()).changes > 0;
    if (claimed) {
      const old = ['bluesky', 'website', 'weather', 'dispatch'];
      for (const g of db.prepare(`SELECT id, arenas FROM guidance WHERE kind IN ('lesson', 'style')`).all()) {
        const arenas = g.arenas.split(',');
        if (old.every((a) => arenas.includes(a)) && !arenas.includes('free-range')) {
          db.prepare('UPDATE guidance SET arenas = ? WHERE id = ?').run([...arenas, 'free-range'].join(','), g.id);
        }
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
widenGuidanceForFreeRange();

export const nowIso = () => new Date().toISOString();

// --- cursor ---------------------------------------------------------------
const qSaveCursor = db.prepare(
  `INSERT INTO cursor (host, seq, updated_at) VALUES (?, ?, ?)
   ON CONFLICT(host) DO UPDATE SET seq = excluded.seq, updated_at = excluded.updated_at`
);
const qLoadCursor = db.prepare(`SELECT seq FROM cursor WHERE host = ?`);

export function saveCursor(host, seq) {
  qSaveCursor.run(host, Number(seq), nowIso());
}
export function loadCursor(host) {
  const row = qLoadCursor.get(host);
  return row ? Number(row.seq) : null;
}
export function clearCursor(host) {
  db.prepare(`DELETE FROM cursor WHERE host = ?`).run(host);
}

// --- seen -----------------------------------------------------------------
const qMarkSeen = db.prepare(
  `INSERT INTO seen (did, rkey, first_seen, source) VALUES (?, ?, ?, ?)
   ON CONFLICT(did, rkey) DO NOTHING`
);
const qIsSeen = db.prepare(`SELECT 1 AS hit FROM seen WHERE did = ? AND rkey = ?`);

/** True the first time this (did, rkey) is offered, false every time after. */
export function claimUnseen(did, rkey, source) {
  const res = qMarkSeen.run(did, rkey, nowIso(), source);
  return res.changes > 0;
}
export function isSeen(did, rkey) {
  return !!qIsSeen.get(did, rkey);
}

// --- queue ----------------------------------------------------------------
const qInsertQueue = db.prepare(`
  INSERT INTO queue (
    did, rkey, uri, cid, author_did, author_handle, text, reason, langs,
    record_created, thread_root, root_uri, root_cid, parent_uri, parent_cid,
    upstream_uri, address, status, source, matched_at
  ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  ON CONFLICT(did, rkey) DO NOTHING
`);

export function enqueue(m, status = 'matched') {
  const res = qInsertQueue.run(
    m.did, m.rkey, m.uri, m.cid, m.authorDid, m.authorHandle ?? null, m.text, m.reason,
    m.langs ? JSON.stringify(m.langs) : null, m.recordCreated ?? null,
    m.threadRoot, m.rootUri, m.rootCid, m.parentUri, m.parentCid,
    m.upstreamUri ?? null, m.address ?? null, status, m.source, nowIso()
  );
  if (res.changes === 0) return null;
  return Number(res.lastInsertRowid);
}

/** Record how a queued post spoke to Poe, once the inbound gates have worked it out. */
export function setAddress(id, address) {
  db.prepare(`UPDATE queue SET address = ? WHERE id = ? AND address IS NULL`).run(address ?? null, id);
}

export function setStatus(id, status, extra = {}) {
  const sets = ['status = ?'];
  const vals = [status];
  for (const [col, val] of Object.entries(extra)) {
    sets.push(`${col} = ?`);
    vals.push(val);
  }
  vals.push(id);
  db.prepare(`UPDATE queue SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
}

/**
 * Replies on their way: queue rows that haven't settled (matched, sent to the agent,
 * replaying after a nap, or drafted and not yet posted), touched in the last
 * `freshMin` minutes. Older ones belong to the reconciliation sweep and don't count,
 * so one stuck row can't hold up a deploy forever. droplet/deploy.sh waits for this
 * to be empty before restarting the service (`npm run in-flight`).
 */
export function openWork(freshMin = 30, now = Date.now()) {
  const since = new Date(now - freshMin * 60_000).toISOString();
  return db.prepare(`
    SELECT status, COUNT(*) AS n FROM queue
     WHERE (status IN ('matched', 'sent_to_agent', 'replaying') OR (status = 'drafted' AND settled_at IS NULL))
       AND MAX(matched_at, COALESCE(sent_at, ''), COALESCE(drafted_at, '')) >= ?
     GROUP BY status ORDER BY status`).all(since).map((r) => ({ status: r.status, n: Number(r.n) }));
}

export function getQueueRow(id) {
  return db.prepare(`SELECT * FROM queue WHERE id = ?`).get(id);
}
export function findByDraftKey(key) {
  return db.prepare(`SELECT * FROM queue WHERE draft_key = ?`).get(key);
}
/** Find only the exact pending post and dispatch generation. A thread root may
 * contain several people; a late draft for one may never answer another. */
export function findPendingByPostUri(postUri, threadRoot, attempt) {
  return db.prepare(`SELECT * FROM queue WHERE uri = ? AND thread_root = ?
    AND attempts = ? AND status = 'sent_to_agent' LIMIT 1`
  ).get(postUri, threadRoot, attempt);
}

/**
 * Put a refused turn back in flight for one more attempt.
 *
 * The draft key is UNIQUE and already claimed by the refused turn, so it has to
 * be released or the retry's callback is collapsed as a duplicate and the new
 * answer is silently dropped.
 */
export function rearmForRetry(id) {
  db.prepare(`
    UPDATE queue
       SET draft_key = NULL, draft_text = NULL, draft_links = NULL,
           gate = NULL, gate_detail = NULL, settled_at = NULL,
           status = 'sent_to_agent', sent_at = ?, draft_retries = draft_retries + 1
     WHERE id = ?
  `).run(nowIso(), id);
}

/**
 * Make a row that is waiting on the agent due at the next reconcile sweep.
 *
 * reconcile.js re-dispatches `sent_to_agent` rows whose `sent_at` is older than
 * the stuck window. When the agent reports that a turn failed, waiting out that
 * window helps nobody, so `sent_at` is moved back past it. The sweep then
 * applies its usual checks (nap, staleness, live approvals, attempt cap).
 */
export function makeDueForRetry(id, stuckMin) {
  const due = new Date(Date.now() - stuckMin * 60000 - 1000).toISOString();
  db.prepare(`UPDATE queue SET sent_at = ? WHERE id = ? AND status = 'sent_to_agent'`).run(due, id);
}

/** Claim the draft key for a queue row. False if some other row already holds
 *  it — which is how a duplicate callback delivery is collapsed to one post. */
export function claimDraftKey(id, key) {
  try {
    const res = db.prepare(
      `UPDATE queue SET draft_key = ? WHERE id = ? AND draft_key IS NULL`
    ).run(key, id);
    return res.changes > 0;
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) return false;
    throw err;
  }
}

// --- rate limiting --------------------------------------------------------
export function repliesToAuthorSince(authorDid, sinceIso) {
  return db.prepare(
    `SELECT COUNT(*) AS n FROM replies WHERE author_did = ? AND posted_at >= ?`
  ).get(authorDid, sinceIso).n;
}
export function repliesSince(sinceIso) {
  return db.prepare(`SELECT COUNT(*) AS n FROM replies WHERE posted_at >= ?`).get(sinceIso).n;
}
export function ourPostsInThread(threadRoot) {
  return db.prepare(
    `SELECT COUNT(*) AS n FROM replies r JOIN queue q ON q.id = r.queue_id
     WHERE q.thread_root = ?`
  ).get(threadRoot).n;
}
/** The whole text of our most recent answer in a thread, cooldown notes included. */
export function lastReplyTextInThread(threadRoot) {
  const row = db.prepare(
    `SELECT r.text FROM replies r JOIN queue q ON q.id = r.queue_id
     WHERE q.thread_root = ? ORDER BY r.posted_at DESC LIMIT 1`
  ).get(threadRoot);
  return row ? row.text : null;
}
export function lastReplyTextTo(authorDid) {
  const row = db.prepare(
    `SELECT text FROM replies WHERE author_did = ? ORDER BY posted_at DESC LIMIT 1`
  ).get(authorDid);
  return row ? row.text : null;
}

/**
 * One row per ANSWER, not per post. A three-post thread is still one reply as
 * far as the rate limits and the thread-depth cap are concerned: those gates
 * exist to stop the potato answering too often, not to stop it finishing a
 * sentence. reply_uri is the first post, which is the one to link to.
 */
export function recordReply(r) {
  db.prepare(`
    INSERT INTO replies (queue_id, author_did, in_reply_to, reply_uri, reply_cid, text, post_count, posted_at)
    VALUES (?,?,?,?,?,?,?,?)
  `).run(r.queueId, r.authorDid, r.inReplyTo, r.replyUri, r.replyCid, r.text, r.postCount ?? 1, nowIso());
}

// --- denylist / backoff ---------------------------------------------------
export function isDenied(did) {
  return !!db.prepare(`SELECT 1 AS hit FROM denylist WHERE did = ?`).get(did);
}
/** Whether this account is on the denylist because it asked to be left alone. */
export function isOptedOut(did) {
  return !!db.prepare(`SELECT 1 AS hit FROM denylist WHERE did = ? AND reason = 'opt_out'`).get(did);
}
/** Take an account off the denylist. Returns the row it had, or null. */
export function undeny(did, { onlyReason = null } = {}) {
  const row = db.prepare(`SELECT * FROM denylist WHERE did = ?`).get(did);
  if (!row || (onlyReason && row.reason !== onlyReason)) return null;
  db.prepare(`DELETE FROM denylist WHERE did = ?`).run(did);
  logger.warn('denylist remove', { did, reason: row.reason });
  return row;
}
/** Everyone on the denylist, newest first, with the handle they last wrote to Poe with. */
export function denylist() {
  return db.prepare(`SELECT d.did, d.reason, d.detail, d.added_at,
      (SELECT q.author_handle FROM queue q WHERE q.author_did = d.did AND q.author_handle IS NOT NULL
        ORDER BY q.id DESC LIMIT 1) AS handle
    FROM denylist d ORDER BY d.added_at DESC`).all();
}
export function deny(did, reason, detail) {
  db.prepare(
    `INSERT INTO denylist (did, reason, detail, added_at) VALUES (?,?,?,?)
     ON CONFLICT(did) DO NOTHING`
  ).run(did, reason, detail ?? null, nowIso());
  logger.warn('denylist add', { did, reason, detail });
}
export function backoffUntil(did) {
  const row = db.prepare(`SELECT until FROM backoff WHERE did = ?`).get(did);
  if (!row) return null;
  return row.until > nowIso() ? row.until : null;
}
export function setBackoff(did, untilIso, reason) {
  db.prepare(
    `INSERT INTO backoff (did, until, reason, set_at) VALUES (?,?,?,?)
     ON CONFLICT(did) DO UPDATE SET until = excluded.until, reason = excluded.reason, set_at = excluded.set_at`
  ).run(did, untilIso, reason, nowIso());
}

// --- lessons --------------------------------------------------------------
// Lessons are the guidance rows of kind 'lesson': taught by an admin's post,
// published as records. Same fields as the old lessons table.
/** How many go to the agent at once. Past this, fold the old ones into the skill. */
export const MAX_LESSONS = 30;

export function addLesson(text, authorDid = null, sourceUri = null) {
  const now = nowIso();
  const res = db.prepare(
    `INSERT INTO guidance (kind, text, arenas, author_did, source_uri, added_at, updated_at) VALUES ('lesson',?,?,?,?,?,?)`
  ).run(String(text).slice(0, 500), PUBLIC_ARENAS.join(','), authorDid, sourceUri, now, now);
  return Number(res.lastInsertRowid);
}
/** Active lessons, oldest first, the newest MAX_LESSONS of them. */
export function activeLessons() {
  return db.prepare(
    `SELECT id, text, author_did, source_uri, added_at, rkey FROM guidance
     WHERE kind = 'lesson' AND removed_at IS NULL ORDER BY id DESC LIMIT ?`
  ).all(MAX_LESSONS).reverse();
}
export function removeLesson(id) {
  const now = nowIso();
  return db.prepare(`UPDATE guidance SET removed_at = ?, updated_at = ? WHERE id = ? AND kind = 'lesson' AND removed_at IS NULL`)
    .run(now, now, id).changes > 0;
}
export function getLesson(id) {
  return db.prepare(`SELECT * FROM guidance WHERE id = ? AND kind = 'lesson'`).get(id);
}
export function setLessonRkey(id, rkey) {
  db.prepare(`UPDATE guidance SET rkey = ? WHERE id = ? AND kind = 'lesson'`).run(rkey, id);
}
/** Active lessons not yet in the repo, and retired ones still in it. */
export function lessonsOutOfStep() {
  return {
    unpublished: db.prepare(`SELECT * FROM guidance WHERE kind = 'lesson' AND removed_at IS NULL AND rkey IS NULL`).all(),
    lingering: db.prepare(`SELECT * FROM guidance WHERE kind = 'lesson' AND removed_at IS NOT NULL AND rkey IS NOT NULL`).all(),
  };
}

// --- memory documents ------------------------------------------------------
export function getMemoryDoc(did) {
  return db.prepare(`SELECT * FROM memory_docs WHERE did = ?`).get(did);
}
export function saveMemoryDoc(did, content, notes, heldBack, notedAt = {}) {
  db.prepare(`
    INSERT INTO memory_docs (did, content, notes, held_back, noted_at, updated_at, published_at, publish_note)
    VALUES (?,?,?,?,?,?,NULL,NULL)
    ON CONFLICT(did) DO UPDATE SET content = excluded.content, notes = excluded.notes,
      held_back = excluded.held_back, noted_at = excluded.noted_at, updated_at = excluded.updated_at,
      published_at = NULL, publish_note = NULL
  `).run(did, content, JSON.stringify(notes), heldBack, JSON.stringify(notedAt), nowIso());
}
export function markMemoryPublished(did, note = null) {
  db.prepare(`UPDATE memory_docs SET published_at = ?, publish_note = ? WHERE did = ?`).run(nowIso(), note, did);
}
export function markMemoryUnpublished(did, note) {
  db.prepare(`UPDATE memory_docs SET published_at = NULL, publish_note = ? WHERE did = ?`).run(note, did);
}
export function deleteMemoryDoc(did) {
  db.prepare(`DELETE FROM memory_docs WHERE did = ?`).run(did);
}
export function memoryDocs() {
  return db.prepare(`SELECT * FROM memory_docs ORDER BY updated_at DESC`).all();
}
/** Versions the repo does not have yet, for the reconcile sweep to retry. */
export function unpublishedMemoryDocs() {
  return db.prepare(`SELECT * FROM memory_docs WHERE published_at IS NULL`).all();
}

/** The lesson a given post taught, so a retry of its turn still says so. */
export function lessonFromPost(uri) {
  const row = db.prepare(
    `SELECT text FROM guidance WHERE kind = 'lesson' AND source_uri = ? AND removed_at IS NULL ORDER BY id DESC LIMIT 1`
  ).get(uri);
  return row ? row.text : null;
}

// --- cooldown notices -----------------------------------------------------
/** True if this account has not been told we are out of answers recently. */
export function claimCooldownNotice(did, gate, withinMins) {
  const cutoff = new Date(Date.now() - withinMins * 60000).toISOString();
  const row = db.prepare(`SELECT notified_at FROM cooldowns WHERE did = ?`).get(did);
  if (row && row.notified_at >= cutoff) return false;
  db.prepare(
    `INSERT INTO cooldowns (did, notified_at, gate) VALUES (?,?,?)
     ON CONFLICT(did) DO UPDATE SET notified_at = excluded.notified_at, gate = excluded.gate`
  ).run(did, nowIso(), gate);
  return true;
}

// --- rejections -----------------------------------------------------------
export function recordRejection(queueId, direction, gate, detail, subject) {
  db.prepare(`
    INSERT INTO rejections (queue_id, direction, gate, detail, subject, rejected_at)
    VALUES (?,?,?,?,?,?)
  `).run(queueId ?? null, direction, gate, detail ?? null, subject ?? null, nowIso());
}

// --- review labels ----------------------------------------------------------
// An admin's verdict on something Poe didn't say, tapped on the admin page's
// "what poe didn't say" panel (admin.js adminOutcomes): a mention a gate dropped,
// a draft a gate refused or Poe declined, a fallback reply, or a weather moment
// that wasn't posted. One label per admin per row, so tapping again changes it
// rather than adding another. `npm run export-labels` turns them into eval cases.
db.exec(`
  CREATE TABLE IF NOT EXISTS review_label (
    kind        TEXT NOT NULL,             -- a key of REVIEW_VERDICTS
    ref_id      INTEGER NOT NULL,          -- the queue, rejections or weather_post row it is about
    verdict     TEXT NOT NULL,             -- one of REVIEW_VERDICTS[kind]
    by_did      TEXT NOT NULL,             -- the admin who labelled it
    labeled_at  TEXT NOT NULL,
    note        TEXT,
    PRIMARY KEY (kind, ref_id, by_did)
  );
  CREATE INDEX IF NOT EXISTS review_label_verdict_idx ON review_label (verdict, labeled_at);
`);

/**
 * The kinds of thing Poe didn't say, and the two verdicts each can get. The row
 * each kind's ref_id names:
 *   gated     queue.id        a mention an inbound gate dropped
 *   refused   rejections.id   a draft an outbound gate refused
 *   declined  queue.id        a draft that chose not to answer (non_answer)
 *   fallback  queue.id        a fixed "ask me again" reply, sent after a rewrite was refused too
 *   weather   weather_post.id a weather moment skipped, held, rejected or expired
 */
export const REVIEW_VERDICTS = {
  gated: ['should_have_answered', 'good_call'],
  refused: ['should_have_answered', 'good_call'],
  declined: ['should_have_answered', 'good_call'],
  fallback: ['should_have_answered', 'good_call'],
  weather: ['should_have_posted', 'good_skip'],
};
export const REVIEW_KINDS = Object.keys(REVIEW_VERDICTS);
const NOTE_MAX = 500;

/** Label a row, or change this admin's label on it. Idempotent per (kind, ref_id, by_did). */
export function setReviewLabel({ kind, refId, verdict, byDid, note = null }) {
  if (!REVIEW_VERDICTS[kind]?.includes(verdict)) throw new Error(`no verdict ${verdict} for ${kind}`);
  const text = typeof note === 'string' && note.trim() ? note.trim().slice(0, NOTE_MAX) : null;
  db.prepare(`
    INSERT INTO review_label (kind, ref_id, verdict, by_did, labeled_at, note) VALUES (?,?,?,?,?,?)
    ON CONFLICT(kind, ref_id, by_did) DO UPDATE SET verdict = excluded.verdict, labeled_at = excluded.labeled_at,
      note = excluded.note
  `).run(kind, refId, verdict, byDid, nowIso(), text);
}

/** Take this admin's label off a row. True when there was one. */
export function clearReviewLabel(kind, refId, byDid) {
  return db.prepare(`DELETE FROM review_label WHERE kind = ? AND ref_id = ? AND by_did = ?`)
    .run(kind, refId, byDid).changes > 0;
}

/** Every label on these rows of one kind: Map(ref_id -> [{ by, verdict, note, labeledAt }]). */
export function reviewLabelsFor(kind, refIds) {
  const out = new Map();
  if (!refIds.length) return out;
  const rows = db.prepare(`SELECT ref_id, by_did, verdict, note, labeled_at FROM review_label
    WHERE kind = ? AND ref_id IN (SELECT value FROM json_each(?)) ORDER BY labeled_at`).all(kind, JSON.stringify(refIds));
  for (const r of rows) {
    const id = Number(r.ref_id);
    if (!out.has(id)) out.set(id, []);
    out.get(id).push({ by: r.by_did, verdict: r.verdict, note: r.note ?? null, labeledAt: r.labeled_at });
  }
  return out;
}

/** Labels for the export, oldest first, optionally of one kind or verdict, or since a time. */
export function reviewLabels({ kind = null, verdict = null, sinceIso = null } = {}) {
  return db.prepare(`SELECT kind, ref_id, by_did, verdict, note, labeled_at FROM review_label
    WHERE (?1 IS NULL OR kind = ?1) AND (?2 IS NULL OR verdict = ?2) AND (?3 IS NULL OR labeled_at >= ?3)
    ORDER BY labeled_at, kind, ref_id`).all(kind, verdict, sinceIso)
    .map((r) => ({ kind: r.kind, refId: Number(r.ref_id), by: r.by_did, verdict: r.verdict, note: r.note ?? null, labeledAt: r.labeled_at }));
}

// --- scan budget ----------------------------------------------------------
/** The queue check and unique claim share one statement, so concurrent workers
 * cannot both see an unclaimed turn and begin a collection scan. */
export function claimScanBudget(sessionId, postUri, attempt) {
  return db.prepare(`INSERT INTO scan_budget_claims (post_uri, attempt, session_id, queue_id, claimed_at)
    SELECT uri, attempts, ?, id, ? FROM queue
    WHERE uri = ? AND attempts = ? AND status = 'sent_to_agent'
    ON CONFLICT(post_uri, attempt) DO NOTHING`)
    .run(sessionId, nowIso(), postUri, attempt).changes === 1;
}

// --- raw list_records budget ----------------------------------------------
/** Reserve one page and its requested record limit in a single SQLite write.
 * The queue check also runs on conflict, so a completed or retried turn cannot
 * spend a previously created budget. */
export function claimListRecordsBudget(sessionId, postUri, attempt, limit) {
  const row = db.prepare(`
    INSERT INTO list_records_budget_claims
      (post_uri, attempt, queue_id, session_id, pages_claimed, records_claimed, claimed_at)
    SELECT uri, attempts, id, ?, 1, ?, ? FROM queue
    WHERE uri = ? AND attempts = ? AND status = 'sent_to_agent'
    ON CONFLICT(post_uri, attempt) DO UPDATE SET
      pages_claimed = list_records_budget_claims.pages_claimed + 1,
      records_claimed = list_records_budget_claims.records_claimed + excluded.records_claimed,
      claimed_at = excluded.claimed_at,
      session_id = excluded.session_id
    WHERE list_records_budget_claims.pages_claimed < 10
      AND list_records_budget_claims.records_claimed + excluded.records_claimed <= 1000
      AND EXISTS (SELECT 1 FROM queue
        WHERE id = list_records_budget_claims.queue_id
          AND uri = excluded.post_uri AND attempts = excluded.attempt
          AND status = 'sent_to_agent')
    RETURNING pages_claimed, records_claimed
  `).get(sessionId, limit, nowIso(), postUri, attempt);
  return row ? { remainingPages: 10 - row.pages_claimed, remainingRecords: 1000 - row.records_claimed } : null;
}

/** Reserve against a non-Bluesky session's lifetime budget. The single
 * upsert serializes parallel workers and never resets the count per turn. */
export function claimListRecordsSessionBudget(sessionId, limit) {
  const row = db.prepare(`
    INSERT INTO list_records_session_budget_claims
      (session_id, pages_claimed, records_claimed, claimed_at)
    VALUES (?, 1, ?, ?)
    ON CONFLICT(session_id) DO UPDATE SET
      pages_claimed = list_records_session_budget_claims.pages_claimed + 1,
      records_claimed = list_records_session_budget_claims.records_claimed + excluded.records_claimed,
      claimed_at = excluded.claimed_at
    WHERE list_records_session_budget_claims.pages_claimed < 10
      AND list_records_session_budget_claims.records_claimed + excluded.records_claimed <= 1000
    RETURNING pages_claimed, records_claimed
  `).get(sessionId, limit, nowIso());
  return row ? { remainingPages: 10 - row.pages_claimed, remainingRecords: 1000 - row.records_claimed } : null;
}

// --- Bluesky search budget ------------------------------------------------
export function claimBlueskySearchBudget(sessionId, postUri, attempt) {
  return db.prepare(`
    INSERT INTO bluesky_search_budget_claims
      (post_uri, attempt, queue_id, session_id, pages_claimed, claimed_at)
    SELECT uri, attempts, id, ?, 1, ? FROM queue
    WHERE uri = ? AND attempts = ? AND status = 'sent_to_agent'
    ON CONFLICT(post_uri, attempt) DO UPDATE SET
      pages_claimed = bluesky_search_budget_claims.pages_claimed + 1,
      claimed_at = excluded.claimed_at,
      session_id = excluded.session_id
    WHERE bluesky_search_budget_claims.pages_claimed < 3
      AND EXISTS (SELECT 1 FROM queue
        WHERE id = bluesky_search_budget_claims.queue_id
          AND uri = excluded.post_uri AND attempts = excluded.attempt
          AND status = 'sent_to_agent')
    RETURNING pages_claimed
  `).get(sessionId, nowIso(), postUri, attempt)?.pages_claimed ?? null;
}

export function claimBlueskySearchSessionBudget(sessionId) {
  return db.prepare(`
    INSERT INTO bluesky_search_session_budget_claims (session_id, pages_claimed, claimed_at)
    VALUES (?, 1, ?)
    ON CONFLICT(session_id) DO UPDATE SET
      pages_claimed = bluesky_search_session_budget_claims.pages_claimed + 1,
      claimed_at = excluded.claimed_at
    WHERE bluesky_search_session_budget_claims.pages_claimed < 3
    RETURNING pages_claimed
  `).get(sessionId, nowIso())?.pages_claimed ?? null;
}

// --- reconciliation -------------------------------------------------------
/** Rows dispatched to the agent that never came back with a draft. */
// Only the current dispatch generation is held. Expired or terminal approvals
// release the queue row to the usual retry/abandon handling.
const noLiveApproval = `NOT EXISTS (SELECT 1 FROM scan_approvals AS approval
  WHERE approval.queue_id = queue.id AND approval.attempt = queue.attempts
    AND approval.status IN ('posting', 'awaiting', 'responding') AND approval.expires_at > ?)`;

export function stuckRows(olderThanIso, maxAttempts, atIso = nowIso()) {
  return db.prepare(`
    SELECT * FROM queue
    WHERE status = 'sent_to_agent' AND sent_at IS NOT NULL AND sent_at < ?
      AND attempts < ? AND ${noLiveApproval}
    ORDER BY sent_at ASC LIMIT 20
  `).all(olderThanIso, maxAttempts, atIso);
}
export function abandonedRows(olderThanIso, maxAttempts, atIso = nowIso()) {
  return db.prepare(`
    SELECT * FROM queue
    WHERE status = 'sent_to_agent' AND sent_at IS NOT NULL AND sent_at < ?
      AND attempts >= ? AND ${noLiveApproval}
  `).all(olderThanIso, maxAttempts, atIso);
}

export function closeDb() {
  try { db.close(); } catch { /* already closed */ }
}
