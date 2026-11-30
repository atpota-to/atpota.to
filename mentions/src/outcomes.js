// outcomes.js
// How Poe's work turned out over a stretch of time, read from the droplet's own
// tables: what it answered on Bluesky and what it chose not to, what the gates
// refused, the weather moments it was asked about, the posts it proposed in DMs,
// how many rounds of editing each dispatch issue took, the voice habits in the
// replies that went out, and how full each arena's guidance is.
//
// The weekly digest shows it to the people who run Poe (memory-digest.js). They
// already close the loop by DM ("style: ...", "bluesky: ..."); this gives them
// the numbers to do it with, without SSH. None of it goes to the model: a
// count of likes or refusals fed back as a reward would teach the wrong thing.
//
// Read-only. Tables that belong to optional features (weather posts, operator
// posts, the dispatch) are created when those modules load, which a droplet that
// never enabled them may not have done, so each read checks for its table first.

import * as db from './db.js';
import { FALLBACK_REPLIES } from './poster.js';
import { GUIDANCE_ARENAS, listGuidance, MAX_PER_ARENA } from './guidance.js';
import { measureReplies } from './voice-tells.js';

const DAY_MS = 86400_000;

const hasTable = (name) =>
  Boolean(db.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));

const short = (text, n) => {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  return clean.length > n ? `${clean.slice(0, n - 1)}…` : clean;
};

const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

/** Rows of { key, n }, most first, from a GROUP BY. */
function counted(sql, ...args) {
  return db.db.prepare(sql).all(...args).map((r) => ({ key: r.key, n: r.n }));
}

/**
 * A posted reply that was one of the fixed fallbacks ("could you ask me again?").
 * The replies table doesn't mark them, and the face on the end can be dropped on
 * the way out (richtext.js faceRules), so they are known by their opening words.
 */
const FALLBACK_OPENINGS = FALLBACK_REPLIES.map((t) => t.slice(0, 24));
export const isFallbackReply = (text) => FALLBACK_OPENINGS.some((o) => String(text ?? '').startsWith(o));

function replyTexts(since, until) {
  return db.db.prepare('SELECT text FROM replies WHERE posted_at >= ? AND posted_at < ?').all(since, until).map((r) => r.text);
}

/**
 * Habits in the replies that went out, this stretch against the one before it.
 * Only those that are common now (one reply in ten or more) or moved by five
 * points either way, so a quiet week gives a short list.
 */
function voiceTrend(since, until) {
  const span = Date.parse(until) - Date.parse(since);
  const before = new Date(Date.parse(since) - span).toISOString();
  const now = measureReplies(replyTexts(since, until).filter((t) => !isFallbackReply(t)));
  const then = measureReplies(replyTexts(before, since).filter((t) => !isFallbackReply(t)));
  if (now.n < 5) return { n: now.n, tells: [] };
  const rate = (m, key) => {
    const hit = m.tells.find((t) => t.key === key);
    return m.n && hit ? Math.round((hit.count / m.n) * 100) : null;
  };
  const tells = now.tells
    .map((t) => ({ key: t.key, label: t.label, rate: rate(now, t.key), before: then.n >= 5 ? rate(then, t.key) : null }))
    .filter((t) => t.rate >= 10 || (t.before !== null && Math.abs(t.rate - t.before) >= 5))
    .sort((a, b) => b.rate - a.rate)
    .slice(0, 4);
  return { n: now.n, tells };
}

/** Everything the digest's "how i did" section says, for [since, until). */
export function outcomesBetween(since, until) {
  const replies = db.db.prepare('SELECT text FROM replies WHERE posted_at >= ? AND posted_at < ?').all(since, until);
  const settled = (status, gate) => db.db.prepare(
    `SELECT COUNT(*) n FROM queue WHERE status = ? ${gate ? 'AND gate = ?' : ''} AND settled_at >= ? AND settled_at < ?`,
  ).get(...[status, gate, since, until].filter((x) => x !== undefined)).n;

  const out = {
    since,
    until,
    answered: replies.length,
    fallbacks: replies.filter((r) => isFallbackReply(r.text)).length,
    silences: settled('declined', 'silence'),
    nonAnswers: settled('declined', 'non_answer'),
    turnsFailed: db.db.prepare(
      "SELECT COUNT(*) n FROM rejections WHERE direction = 'agent' AND rejected_at >= ? AND rejected_at < ?",
    ).get(since, until).n,
    inbound: counted(
      `SELECT gate AS key, COUNT(*) n FROM queue WHERE status = 'gated_out' AND gate IS NOT NULL
         AND matched_at >= ? AND matched_at < ? GROUP BY gate ORDER BY n DESC, gate`, since, until),
    outbound: counted(
      `SELECT gate AS key, COUNT(*) n FROM rejections WHERE direction = 'outbound'
         AND rejected_at >= ? AND rejected_at < ? GROUP BY gate ORDER BY n DESC, gate`, since, until),
    // Poe's own refused drafts, newest first. They can quote the post they
    // answered, so they are cut short; the digest goes only to the operator.
    refusedExamples: db.db.prepare(
      `SELECT gate, subject FROM rejections WHERE direction = 'outbound' AND subject IS NOT NULL
         AND rejected_at >= ? AND rejected_at < ? ORDER BY id DESC LIMIT 2`,
    ).all(since, until).map((r) => ({ gate: r.gate, text: short(r.subject, 90) })),
    weather: null,
    proposals: null,
    dispatch: [],
    voice: voiceTrend(since, until),
    guidance: [],
  };

  if (hasTable('weather_post')) {
    const rows = counted(
      `SELECT status AS key, COUNT(*) n FROM weather_post WHERE created_at >= ? AND created_at < ?
         GROUP BY status ORDER BY n DESC`, since, until);
    const n = (status) => rows.find((r) => r.key === status)?.n ?? 0;
    const asked = rows.filter((r) => r.key !== 'failed').reduce((sum, r) => sum + r.n, 0);
    if (asked) {
      out.weather = {
        asked, posted: n('posted'), skipped: n('skipped'), held: n('held'),
        rejected: n('rejected'), expired: n('expired'),
        // Why, by the code Poe gave (gates/weather.js SKIP_CODES); a skip without
        // one is counted as `no code`.
        skippedWhy: counted(
          `SELECT COALESCE(skip_code, 'no code') AS key, COUNT(*) n FROM weather_post WHERE status = 'skipped'
             AND created_at >= ? AND created_at < ? GROUP BY key ORDER BY n DESC, key`, since, until),
      };
    }
  }

  if (hasTable('operator_post')) {
    const rows = counted(
      `SELECT status AS key, COUNT(*) n FROM operator_post WHERE created_at >= ? AND created_at < ?
         GROUP BY status`, since, until);
    const n = (status) => rows.find((r) => r.key === status)?.n ?? 0;
    const proposed = rows.reduce((sum, r) => sum + r.n, 0);
    if (proposed) out.proposals = { proposed, posted: n('posted'), declined: n('declined'), failed: n('failed') };
  }

  if (hasTable('dispatch_draft_version')) {
    // An operator's edit is a version saved from a DM; the first draft and any
    // redraft are `drafting`. Issues with at least one version this stretch.
    out.dispatch = db.db.prepare(
      `SELECT v.draft_id AS id, d.title AS title, d.status AS status,
              SUM(CASE WHEN v.saved_by LIKE 'dm:%' THEN 1 ELSE 0 END) AS edits
         FROM dispatch_draft_version v JOIN dispatch_draft d ON d.id = v.draft_id
        WHERE v.created_at >= ? AND v.created_at < ?
        GROUP BY v.draft_id ORDER BY MIN(v.created_at)`,
    ).all(since, until).map((r) => ({ id: r.id, title: r.title, status: r.status, edits: r.edits }));
  }

  // Each arena reaches a turn with only its newest MAX_PER_ARENA items
  // (guidance.js); past that, the oldest drop out without anyone being told.
  const active = listGuidance({ retired: 0 }).active;
  out.guidance = GUIDANCE_ARENAS
    .map((arena) => ({ arena, active: active.filter((g) => g.arenas.includes(arena)).length, cap: MAX_PER_ARENA }))
    .filter((g) => g.active >= Math.floor(g.cap * 0.8));

  return out;
}

/** The week before `nowMs`. */
export function weekOutcomes(nowMs) {
  return outcomesBetween(new Date(nowMs - 7 * DAY_MS).toISOString(), new Date(nowMs).toISOString());
}

const top = (rows, k = 4) => {
  const shown = rows.slice(0, k).map((r) => `${r.n} ${r.key}`);
  const rest = rows.slice(k).reduce((sum, r) => sum + r.n, 0);
  return rest ? [...shown, `${rest} other`].join(', ') : shown.join(', ');
};
const total = (rows) => rows.reduce((sum, r) => sum + r.n, 0);

/**
 * The digest's lines, in Poe's voice, or [] when nothing happened. Gate names are
 * left as the code spells them, so the operator can look them up in
 * mentions/README.md and in `npm run review`.
 */
export function formatOutcomes(o) {
  const lines = [];
  if (o.answered) {
    lines.push(`- answered ${plural(o.answered, 'post')} on bluesky` +
      (o.fallbacks ? ` (${o.fallbacks} of them the "ask me again" fallback)` : ''));
  }
  const quiet = [
    o.silences && `stayed quiet on ${o.silences} on purpose`,
    o.nonAnswers && `${plural(o.nonAnswers, 'draft')} that said nothing`,
    o.turnsFailed && `${plural(o.turnsFailed, 'turn')} that failed`,
  ].filter(Boolean);
  if (quiet.length) lines.push(`- ${quiet.join(', ')}`);
  if (o.inbound.length) lines.push(`- ${plural(total(o.inbound), 'mention')} never reached me: ${top(o.inbound)}`);
  if (o.outbound.length) {
    lines.push(`- the gates refused ${plural(total(o.outbound), 'draft')} of mine: ${top(o.outbound)}`);
    for (const ex of o.refusedExamples) lines.push(`  ${ex.gate}: "${ex.text}"`);
  }
  if (o.weather) {
    const w = o.weather;
    const parts = [`posted ${w.posted}`, w.skipped && `skipped ${w.skipped}`, w.held && `held ${w.held}`,
      w.rejected && `${w.rejected} refused`, w.expired && `${w.expired} expired`].filter(Boolean);
    lines.push(`- weather: asked ${plural(w.asked, 'time')}, ${parts.join(', ')}` +
      (w.skippedWhy.length ? ` (skips: ${top(w.skippedWhy)})` : ''));
  }
  if (o.proposals) {
    const p = o.proposals;
    lines.push(`- posts i proposed in DMs: ${p.posted} posted, ${p.declined} declined` +
      (p.proposed - p.posted - p.declined > 0 ? `, ${p.proposed - p.posted - p.declined} never answered or replaced` : ''));
  }
  for (const d of o.dispatch) {
    lines.push(`- dispatch "${short(d.title ?? d.id, 60)}": ${plural(d.edits, 'round')} of edits (${d.status})`);
  }
  if (o.voice.tells.length) {
    const said = o.voice.tells.map((t) => `${t.label} ${t.rate}%` + (t.before !== null ? ` (was ${t.before}%)` : ''));
    lines.push(`- habits in my ${o.voice.n} replies: ${said.join('; ')}`);
  }
  for (const g of o.guidance) {
    lines.push(g.active > g.cap
      ? `- guidance for ${g.arena}: ${g.active} items, over the cap of ${g.cap}, so the oldest ${g.active - g.cap} don't reach me`
      : `- guidance for ${g.arena}: ${g.active} of ${g.cap}, close to the cap`);
  }
  return lines;
}
