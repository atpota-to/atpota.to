// guidance-proposals.js
// A standing rule Poe wants to keep, waiting for the operator's yes.
//
// Guidance is rendered to every turn in its arenas as instructions that win over
// Poe's others (bot/agent/lib/guidance.ts), so the words matter. Until 2026-11-30
// save_guidance wrote Poe's own phrasing straight into the store, from a DM the
// operator was in but without showing them the sentence first. Now the call only
// proposes: the droplet keeps the rule here, shows it under Poe's reply exactly as
// it would be saved, and saves it when the operator answers yes to that message,
// the same confirmation a proposed post has (operator-posts.js, dispatch.js
// answersProposal). Several rules from one reply are shown together and kept or
// dropped together.
//
// A guidance DM the operator types themselves ("style: ...", "dispatch: ...") and
// the admin page still save at once: those words are already theirs.

import { db, nowIso } from './db.js';
import { logger } from './logger.js';
import { answersProposal } from './dispatch.js';
import { GuidanceError, activeGuidanceId, addGuidance, normaliseGuidance } from './guidance.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS guidance_proposal (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    dm_message_id       TEXT NOT NULL,  -- the operator DM Poe was answering
    operator_did        TEXT NOT NULL,
    text                TEXT NOT NULL,  -- exactly what the operator is shown and what is saved
    arenas              TEXT NOT NULL,  -- comma-separated, as guidance stores them
    status              TEXT NOT NULL,  -- proposed|attached|superseded|declined|confirmed
    decision_message_id TEXT,
    guidance_id         INTEGER,        -- the item a yes saved
    created_at          TEXT NOT NULL,
    decided_at          TEXT
  );
  CREATE INDEX IF NOT EXISTS guidance_proposal_dm_idx ON guidance_proposal (dm_message_id, status);
`);

/** At most this many rules wait on one reply: a yes should be easy to read. */
export const RULES_PER_REPLY = 5;

const ARENA_WORDS = {
  bluesky: 'bluesky replies',
  website: 'the website chat',
  weather: 'weather posts',
  dispatch: 'the dispatch',
  'operator-dm': 'these DMs',
};
const arenaWords = (arenas) => arenas.split(',').map((a) => ARENA_WORDS[a] ?? a).join(' and ');

/**
 * Poe's save_guidance, from POST /memory while it answers `dmId`. The caller has
 * checked the DM. Answers what to tell Poe; throws a GuidanceError for a rule
 * that could never be saved, so Poe hears why in the same turn.
 */
export function proposeGuidance({ dmId, operatorDid, text, arenas }) {
  const clean = normaliseGuidance({ text, arenas });
  const existing = activeGuidanceId('rule', clean.text, clean.arenas);
  if (existing) return { proposed: false, alreadyThere: true, id: existing };
  const waiting = db.prepare(`SELECT COUNT(*) AS n FROM guidance_proposal WHERE dm_message_id = ? AND status = 'proposed'`)
    .get(dmId).n;
  if (waiting >= RULES_PER_REPLY) throw new GuidanceError(`at most ${RULES_PER_REPLY} rules can wait on one reply`);
  const res = db.prepare(`INSERT INTO guidance_proposal (dm_message_id, operator_did, text, arenas, status, created_at)
    VALUES (?, ?, ?, ?, 'proposed', ?)`).run(dmId, operatorDid, clean.text, clean.arenas.join(','), nowIso());
  logger.info('guidance proposed', { dmId, arenas: clean.arenas });
  return {
    proposed: true, id: Number(res.lastInsertRowid), text: clean.text,
    note: 'proposed, not saved yet. the operator sees this exact rule under your reply, and it is kept only if they answer yes.',
  };
}

/** The block under Poe's reply. */
export function guidanceConfirmationBlock(rules) {
  if (rules.length === 1) {
    return [`here's the rule i'd keep, for ${arenaWords(rules[0].arenas)}:`, '', rules[0].text, '',
      'reply "yes" to keep it, or "no" to drop it.'].join('\n');
  }
  return ["here are the rules i'd keep:", '',
    ...rules.map((r, i) => `${i + 1}. (${arenaWords(r.arenas)}) ${r.text}`), '',
    'reply "yes" to keep them all, or "no" to drop them.'].join('\n');
}

/**
 * Called when Poe's reply to a DM arrives, after the other proposals had their
 * turn. Returns the reply with the rules under it, or null when Poe proposed
 * none. `taken` is true when that reply already carries another proposal: a yes
 * has to mean one thing, so the rules are set aside and Poe's reply says so.
 */
export function attachGuidanceProposals(dmId, reply, { taken = false } = {}) {
  const rules = db.prepare(`SELECT * FROM guidance_proposal WHERE dm_message_id = ? AND status = 'proposed' ORDER BY id`)
    .all(dmId);
  if (!rules.length) return null;
  if (taken) {
    db.prepare(`UPDATE guidance_proposal SET status = 'superseded', decided_at = ?
      WHERE dm_message_id = ? AND status = 'proposed'`).run(nowIso(), dmId);
    return `${reply.trim()}\n\n(i also wanted to keep a rule from this, but one thing at a time: once this is settled, ask me to write it down again.)`;
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    // Only the newest reply's rules can be answered.
    db.prepare(`UPDATE guidance_proposal SET status = 'superseded', decided_at = ? WHERE status = 'attached'`).run(nowIso());
    db.prepare(`UPDATE guidance_proposal SET status = 'attached' WHERE dm_message_id = ? AND status = 'proposed'`).run(dmId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  const block = guidanceConfirmationBlock(rules);
  return reply.trim() ? `${reply.trim()}\n\n${block}` : block;
}

/** The rules an operator's message can answer: every one shown in the reply it answers. */
export function liveGuidanceProposalsFor(row) {
  const newest = db.prepare(`SELECT * FROM guidance_proposal WHERE status = 'attached' ORDER BY id DESC LIMIT 1`).get();
  if (!answersProposal(newest, row)) return [];
  return db.prepare(`SELECT * FROM guidance_proposal WHERE dm_message_id = ? AND status = 'attached' ORDER BY id`)
    .all(newest.dm_message_id);
}

/**
 * Settle the rules with the operator's answer, saving them on a yes. Returns
 * Poe's reply, or null when they were no longer waiting.
 */
export function decideGuidanceProposals(rules, decision, messageId) {
  const settled = [];
  for (const rule of rules) {
    if (decision !== 'yes') {
      const changed = db.prepare(`UPDATE guidance_proposal SET status = 'declined', decision_message_id = ?, decided_at = ?
        WHERE id = ? AND status = 'attached'`).run(messageId, nowIso(), rule.id).changes;
      if (changed) settled.push(rule);
      continue;
    }
    const claimed = db.prepare(`UPDATE guidance_proposal SET status = 'confirmed', decision_message_id = ?, decided_at = ?
      WHERE id = ? AND status = 'attached'`).run(messageId, nowIso(), rule.id).changes;
    if (!claimed) continue;
    const { id } = addGuidance({
      kind: 'rule', text: rule.text, arenas: rule.arenas.split(','),
      authorDid: rule.operator_did, sourceUri: `dm:${rule.dm_message_id}`,
    });
    db.prepare('UPDATE guidance_proposal SET guidance_id = ? WHERE id = ?').run(id, rule.id);
    settled.push({ ...rule, guidanceId: id });
  }
  if (!settled.length) return null;
  if (decision !== 'yes') return settled.length === 1 ? "ok, i won't keep that one." : "ok, i won't keep those.";
  logger.info('guidance kept on the operator\'s yes', { ids: settled.map((r) => r.guidanceId) });
  return settled.length === 1
    ? `kept, as guidance #${settled[0].guidanceId} for ${arenaWords(settled[0].arenas)}.`
    : `kept all ${settled.length}, as guidance ${settled.map((r) => `#${r.guidanceId}`).join(', ')}.`;
}
