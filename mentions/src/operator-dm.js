// Private DM transport. Never hands messages to the public reply pipeline.
import { config, isAdmin, killSwitchEngaged } from './config.js';
import { db, nowIso } from './db.js';
import { logger } from './logger.js';
import * as chat from './atproto.js';
import { parseNapCommand } from './nap-time.js';
import { applyNapCommand } from './nap.js';
import { byteLength, expandLinks, graphemeLength } from './richtext.js';
import {
  parseAnnounceCommand, recordCommand, runCommand,
  attachProposal, parseConfirmation, liveProposalFor, decideProposal,
} from './dispatch.js';
import {
  attachPostProposal, livePostProposalFor, decidePostProposal, publishPostProposal,
} from './operator-posts.js';
import { addGuidance, isGuidanceDm, parseGuidanceDm } from './guidance.js';
import {
  attachIdea, decideIdea, freeRangeMode, liveIdeaFor, parseIdeaAnswer, parseModeCommand, parseWanderCommand, publishIdea,
  runModeCommand, runWanderCommand,
} from './free-range.js';
import { attachGuidanceProposals, decideGuidanceProposals, liveGuidanceProposalsFor } from './guidance-proposals.js';
import {
  attachDraftReply, currentDraft, decideCorrection, decidePublish, liveCorrectionFor, livePublishFor, parseDraftCommand,
  runConfirmed, runDraftCommand,
} from './dispatch-drafts.js';

// "style:" DMs were kept in a style_feedback table until 2026-11-02; they are
// guidance now (guidance.js), and db.js copied the old rows in.
db.exec(`
  CREATE TABLE IF NOT EXISTS operator_dm_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    started_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS operator_dm (
    message_id TEXT PRIMARY KEY,
    convo_id TEXT NOT NULL,
    operator_did TEXT NOT NULL,
    received_at TEXT NOT NULL,
    status TEXT NOT NULL,
    draft_key TEXT UNIQUE,
    draft_text TEXT,
    reply_id TEXT,
    request_status TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS operator_dm_status_idx ON operator_dm(status, updated_at);
`);
try { db.exec('ALTER TABLE operator_dm ADD COLUMN request_status TEXT'); }
catch { /* already added */ }
try { db.exec('ALTER TABLE operator_dm ADD COLUMN shared_text TEXT'); }
catch { /* already added */ }

/**
 * A line for Poe naming the post (or other record) the operator attached to a
 * DM. The app sends an attached post as the message's embed, not its text, so
 * without this Poe sees "this post" and nothing else. Links only: Poe looks
 * the post up itself. Null when nothing is attached.
 */
export function describeShared(embed) {
  const record = embed?.record;
  const uri = typeof record?.uri === 'string' ? record.uri : null;
  if (!uri || !uri.startsWith('at://')) return null;
  const post = /^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([^/?#]+)$/.exec(uri);
  if (!post) return `(attached to this message: ${uri})`;
  if (!String(record.$type ?? '').endsWith('#viewRecord')) {
    return `(attached to this message: a post that can't be seen, ${uri})`;
  }
  const who = typeof record.author?.handle === 'string' && record.author.handle !== 'handle.invalid'
    ? record.author.handle : post[1];
  return `(attached to this message: the post https://bsky.app/profile/${who}/post/${post[2]}, ${uri})`;
}

try { db.exec('ALTER TABLE operator_dm ADD COLUMN seen_reaction TEXT'); }
catch { /* already added */ }
try { db.exec('ALTER TABLE operator_dm ADD COLUMN parts_sent INTEGER NOT NULL DEFAULT 0'); }
catch { /* already added */ }

// chat.bsky.convo.defs#messageInput: text is at most 1000 graphemes and 10000
// bytes. A longer reply goes out as several messages, at most DM_MAX_PARTS.
export const DM_MAX_GRAPHEMES = 1000;
const DM_MAX_BYTES = 10000;
export const DM_MAX_PARTS = 4;

const dmGraphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });
const fitsDm = (text) => graphemeLength(text) <= DM_MAX_GRAPHEMES && byteLength(text) <= DM_MAX_BYTES;

/** Pieces of `text` that each fit a DM: whole units joined by `glue` where they fit, else split finer. */
function packDm(units, glue, finer) {
  const out = [];
  let current = '';
  for (const unit of units) {
    const joined = current ? `${current}${glue}${unit}` : unit;
    if (fitsDm(joined)) { current = joined; continue; }
    if (current) out.push(current);
    if (fitsDm(unit)) { current = unit; continue; }
    const pieces = finer(unit);
    current = pieces.pop() ?? '';
    out.push(...pieces);
  }
  if (current) out.push(current);
  return out;
}

function hardSplit(text) {
  const out = [];
  let current = '';
  for (const { segment } of dmGraphemes.segment(text)) {
    if (!fitsDm(current + segment)) { out.push(current); current = ''; }
    current += segment;
  }
  return current ? [...out, current] : out;
}

/**
 * A reply cut into DMs: at paragraph breaks where it can, then at sentence
 * ends, then between words, and mid-word only for a word longer than a DM.
 * At most DM_MAX_PARTS; past that the last part ends with an ellipsis.
 */
export function splitDmText(text) {
  const words = (s) => packDm(s.split(/(?<=\S)\s+(?=\S)/u), ' ', hardSplit);
  const sentences = (s) => packDm(s.split(/(?<=[.!?…)])\s+/u), ' ', words);
  const parts = packDm(text.trim().split(/\n\s*\n/u), '\n\n', (p) => packDm(p.split('\n'), '\n', sentences))
    .map((p) => p.trim()).filter(Boolean);
  if (parts.length <= DM_MAX_PARTS) return parts;
  const kept = parts.slice(0, DM_MAX_PARTS);
  let last = kept[DM_MAX_PARTS - 1];
  while (!fitsDm(`${last}…`)) last = [...dmGraphemes.segment(last)].slice(0, -1).map((s) => s.segment).join('');
  kept[DM_MAX_PARTS - 1] = `${last.trimEnd()}…`;
  return kept;
}

// Put on a DM as soon as it is picked up and taken off once the reply is sent,
// so the operator can tell "seen, working on it" from "not seen yet".
export const SEEN_REACTION = '👀';

/** React to a DM Poe has picked up. Best effort: a reply never waits on it. */
async function markSeen(api, convoId, messageId) {
  if (!api.addDmReaction) return;
  try {
    await api.addDmReaction(convoId, messageId, SEEN_REACTION);
    db.prepare('UPDATE operator_dm SET seen_reaction = ? WHERE message_id = ?').run(SEEN_REACTION, messageId);
  } catch (err) {
    logger.warn('operator DM seen reaction failed', { messageId, error: err.message });
  }
}

async function clearSeen(api, row) {
  if (!row.seen_reaction || !api.removeDmReaction) return;
  try {
    await api.removeDmReaction(row.convo_id, row.message_id, row.seen_reaction);
    db.prepare('UPDATE operator_dm SET seen_reaction = NULL WHERE message_id = ?').run(row.message_id);
  } catch (err) {
    logger.warn('operator DM seen reaction not removed', { messageId: row.message_id, error: err.message });
  }
}

export function baseline() {
  // First enablement deliberately ignores old inbox messages, even across restarts.
  db.prepare('INSERT OR IGNORE INTO operator_dm_state(id, started_at) VALUES (1, ?)').run(nowIso());
  return db.prepare('SELECT started_at FROM operator_dm_state WHERE id = 1').get().started_at;
}

export function acceptMessage(convo, message, cutoff) {
  if (!convo || !message || typeof message.text !== 'string' ||
      (!message.text.trim() && !describeShared(message.embed)) ||
      typeof message.id !== 'string' || !message.id || !Number.isFinite(Date.parse(message.sentAt)) ||
      Date.parse(message.sentAt) <= Date.parse(cutoff) || !isAdmin(message.sender?.did) ||
      !Array.isArray(convo.members) || convo.members.length !== 2 ||
      !convo.members.some((m) => m.did === config.botDid) ||
      !convo.members.some((m) => m.did === message.sender.did) ||
      typeof convo.id !== 'string' || !convo.id) return false;
  const inserted = db.prepare(`INSERT OR IGNORE INTO operator_dm
    (message_id, convo_id, operator_did, received_at, status, request_status, updated_at)
    VALUES (?, ?, ?, ?, 'queued', ?, ?)`).run(
      message.id, convo.id, message.sender.did, message.sentAt, convo.status === 'request' ? 'request' : null, nowIso(),
    ).changes > 0;
  if (inserted) {
    // "style: ...", "dispatch: ..." and the like are standing guidance, saved
    // here, in code, before the agent ever reads the DM.
    const guidance = parseGuidanceDm(message.text);
    if (guidance) {
      try {
        addGuidance({ ...guidance, authorDid: message.sender.did, sourceUri: `dm:${message.id}`, oncePerSource: true });
      } catch (err) {
        logger.warn('guidance DM not saved', { error: err.message });
      }
    }
  }
  return inserted;
}

export function receiveDraft(body) {
  if (!body || typeof body !== 'object' || typeof body.key !== 'string' ||
      !body.key || body.key.length > 500 || typeof body.dmId !== 'string' ||
      typeof body.operatorDid !== 'string' || typeof body.text !== 'string') return 'invalid';
  const row = db.prepare('SELECT * FROM operator_dm WHERE message_id = ?').get(body.dmId);
  if (!row || row.operator_did !== body.operatorDid || !isAdmin(row.operator_did) ||
      row.status !== 'dispatched') return 'ignored';
  // Kept whole: deliverDm splits it into as many DMs as it needs.
  const text = body.text.trim() || 'oopsie, my words got lost on the way here (╥﹏╥) please try me again?';
  const accepted = db.prepare(`UPDATE operator_dm SET status = 'drafted', draft_key = ?, draft_text = ?, updated_at = ?
    WHERE message_id = ? AND status = 'dispatched'`).run(body.key, text, nowIso(), body.dmId).changes > 0;
  if (accepted) {
    // What Poe did to the dispatch draft in this turn (dispatch-drafts.js) goes
    // under its reply: the preview link for a new version, and the steps of
    // making it live when it proposed that. Then an announcement or a post it
    // proposed, verbatim. One proposal per reply, so a yes always means one thing.
    const withDraft = attachDraftReply(body.dmId, text);
    const base = withDraft?.text ?? text;
    const withProposal = withDraft?.proposal ? null
      : (config.dispatch.enabled ? attachProposal(body.dmId, base) : null) ?? attachPostProposal(body.dmId, base) ??
        attachIdea(body.dmId, base);
    // Rules Poe proposed with save_guidance, kept on a yes (guidance-proposals.js),
    // unless this reply already asks the operator to say yes to something else.
    const withRules = attachGuidanceProposals(body.dmId, withProposal ?? withDraft?.text ?? text, {
      taken: Boolean(withDraft?.proposal || withProposal),
    });
    const final = withRules ?? withProposal ?? withDraft?.text;
    if (final) {
      db.prepare(`UPDATE operator_dm SET draft_text = ? WHERE message_id = ? AND status = 'drafted'`)
        .run(final, body.dmId);
    }
  }
  return accepted ? 'accepted' : 'ignored';
}

export async function deliverDm(row, api = chat) {
  if (config.stage < 4 || killSwitchEngaged() || !config.dmEnabled || !isAdmin(row.operator_did)) return;
  // An ambiguous network failure must NOT resend: chat sendMessage has no
  // idempotency key. Leave `sending` for manual review rather than duplicate.
  if (!db.prepare(`UPDATE operator_dm SET status = 'sending', updated_at = ?
    WHERE message_id = ? AND status = 'drafted'`).run(nowIso(), row.message_id).changes) return;
  const parts = splitDmText(row.draft_text ?? '');
  let sent = row.parts_sent ?? 0;
  try {
    if (row.request_status === 'request' && sent === 0) await api.acceptDmConvo(row.convo_id);
    // The first part answers the operator's message; the rest follow it.
    for (; sent < parts.length; sent++) {
      const reply = await api.sendDmMessage(row.convo_id, sent === 0 ? row.message_id : null, parts[sent]);
      db.prepare(`UPDATE operator_dm SET parts_sent = ?, reply_id = COALESCE(reply_id, ?), updated_at = ?
        WHERE message_id = ?`).run(sent + 1, reply.id, nowIso(), row.message_id);
    }
    db.prepare(`UPDATE operator_dm SET status = 'sent', updated_at = ? WHERE message_id = ?`)
      .run(nowIso(), row.message_id);
    logger.info('operator DM delivered', { messageId: row.message_id, parts: parts.length });
    await clearSeen(api, db.prepare('SELECT * FROM operator_dm WHERE message_id = ?').get(row.message_id));
  } catch (err) {
    logger.error('operator DM send uncertain; manual review required', {
      messageId: row.message_id, error: err.message, part: sent + 1, parts: parts.length,
    });
  }
}

// Dispatch commands run beside the poll rather than inside it: the page check
// can wait up to ten minutes, and other DMs should not wait behind it. The
// command is stored first, so a restart picks it up again from the
// operator_dm row left in 'command'.
const commandJobs = new Map();

function startCommand(messageId, api, dispatchDeps) {
  if (commandJobs.has(messageId)) return commandJobs.get(messageId);
  const job = runCommand(messageId, dispatchDeps)
    .then(async (reply) => {
      if (reply == null) return;
      db.prepare(`UPDATE operator_dm SET status = 'drafted', draft_text = ?, updated_at = ?
        WHERE message_id = ? AND status = 'command'`).run(reply, nowIso(), messageId);
      const row = db.prepare('SELECT * FROM operator_dm WHERE message_id = ?').get(messageId);
      if (row?.status === 'drafted') await deliverDm(row, api);
    })
    .catch((err) => logger.error('dispatch command failed', { messageId, error: err.message }))
    .finally(() => commandJobs.delete(messageId));
  commandJobs.set(messageId, job);
  return job;
}

/**
 * Publishing a draft the operator said yes to (dispatch-drafts.js) runs beside
 * the poll the same way: it waits for the issue's page and for Leaflet. So does
 * correcting a live issue. The yes is left in 'issue' until the reply is ready,
 * so a restart finishes it.
 */
function startIssueJob(messageId, api, draftDeps) {
  if (commandJobs.has(messageId)) return commandJobs.get(messageId);
  const job = runConfirmed(messageId, draftDeps)
    .then(async (reply) => {
      db.prepare(`UPDATE operator_dm SET status = 'drafted', draft_text = ?, updated_at = ?
        WHERE message_id = ? AND status = 'issue'`).run(reply ?? "that's no longer waiting.", nowIso(), messageId);
      const row = db.prepare('SELECT * FROM operator_dm WHERE message_id = ?').get(messageId);
      if (row?.status === 'drafted') await deliverDm(row, api);
    })
    .catch((err) => logger.error('dispatch publish job failed', { messageId, error: err.message }))
    .finally(() => commandJobs.delete(messageId));
  commandJobs.set(messageId, job);
  return job;
}

/** Wait for every running dispatch command. For tests and shutdown. */
export function settleCommands() {
  return Promise.all(commandJobs.values());
}

/**
 * What Poe should know about the dispatch's drafts in this DM: that it writes them
 * (only said while DISPATCH_DRAFTS is on), and the draft waiting on the operator.
 */
function draftContext() {
  if (config.dispatch.drafts.mode === 'off' || !config.dispatch.enabled) return {};
  const draft = currentDraft();
  return {
    dispatchDrafts: true,
    ...(draft ? { dispatchDraft: { id: draft.id, status: draft.status, version: draft.version, title: (draft.title ?? '').slice(0, 300) } } : {}),
  };
}

// How much of the conversation goes with each DM. Each DM is its own agent
// session, so this is all Poe knows of what came before, its own replies
// included. Read from chat when the DM is handed over and never stored here.
export const DM_HISTORY_MAX_MESSAGES = 30;
export const DM_HISTORY_MAX_CHARS = 16000;
export const DM_HISTORY_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const DM_HISTORY_MAX_MESSAGE_CHARS = 4000;

/**
 * The conversation before `row`'s message, oldest first, as { you, text, sentAt }.
 * `messages` is a page of chat.bsky.convo.getMessages. Only the operator and Poe
 * count (the convo has just the two of them); deleted messages and anything
 * older than DM_HISTORY_MAX_AGE_MS are left out, and past the caps the oldest go.
 */
export function dmHistory(messages, row, now = Date.now()) {
  const before = Date.parse(row.received_at);
  if (!Array.isArray(messages) || !Number.isFinite(before)) return [];
  const picked = messages
    .filter((m) => m && m.id !== row.message_id && typeof m.text === 'string' &&
      (m.sender?.did === config.botDid || m.sender?.did === row.operator_did))
    .map((m) => ({ m, at: Date.parse(m.sentAt) }))
    .filter(({ at }) => Number.isFinite(at) && at < before && now - at <= DM_HISTORY_MAX_AGE_MS)
    .sort((a, b) => b.at - a.at)
    .slice(0, DM_HISTORY_MAX_MESSAGES)
    .map(({ m }) => {
      const full = [expandLinks(m.text, m.facets), describeShared(m.embed)].filter((t) => t?.trim()).join('\n\n');
      const text = full.length > DM_HISTORY_MAX_MESSAGE_CHARS ? `${full.slice(0, DM_HISTORY_MAX_MESSAGE_CHARS)}…` : full;
      return { you: m.sender.did === config.botDid, text, sentAt: m.sentAt };
    })
    .filter((m) => m.text.trim());
  const kept = [];
  let chars = 0;
  for (const m of picked) {
    chars += m.text.length;
    if (chars > DM_HISTORY_MAX_CHARS) break;
    kept.push(m);
  }
  return kept.reverse();
}

async function readHistory(row, api) {
  if (!api?.getDmMessages) return [];
  try {
    return dmHistory((await api.getDmMessages(row.convo_id))?.messages, row);
  } catch (err) {
    // Context only: a DM without it still gets its answer.
    logger.warn('operator DM history unavailable', { messageId: row.message_id, error: err.message });
    return [];
  }
}

async function dispatchDm(row, fetcher = fetch, api = chat) {
  if (config.stage < 4 || killSwitchEngaged() || !config.dmEnabled) return;
  // A retried dispatch may launch another agent turn; only the first accepted
  // draft wins. Avoid automatic re-dispatch after a successful 202.
  db.prepare(`UPDATE operator_dm SET status = 'dispatched', updated_at = ?
    WHERE message_id = ? AND status = 'queued'`).run(nowIso(), row.message_id);
  const drafts = draftContext();
  const history = await readHistory(row, api);
  const body = {
    dmId: row.message_id, operatorDid: row.operator_did,
    text: [row.text, row.shared_text].filter((t) => t?.trim()).join('\n\n'),
    guidance: isGuidanceDm(row.text),
    ...drafts,
  };
  const send = (payload) => fetcher(`${config.agentUrl}/operator/dm`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-atpotato-secret': config.sharedSecret },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });
  let response = await send(history.length ? { ...body, history } : body);
  // A 400 is the bot refusing the payload before any turn starts, so sending it
  // again can't answer twice. The history is the optional part, and a bot that
  // doesn't take it yet (a deploy ahead of the bot's) still gets the message.
  if (response.status === 400 && history.length) {
    logger.warn('operator DM history refused; sending the message without it', { messageId: row.message_id });
    response = await send(body);
  }
  if (!response.ok) throw new Error(`operator DM dispatch failed: ${response.status}`);
}

export async function pollOperatorDms({ api = chat, fetcher = fetch, dispatchDeps, postDeps, draftDeps, freeRangeDeps } = {}) {
  if (!config.dmEnabled || config.stage < 4 || !config.adminDids.length || killSwitchEngaged()) return;
  const cutoff = baseline();
  let cursor;
  // Bounded scan; if the admin conversation is buried beyond 1000 convos,
  // stop and alert rather than falsely treating another sender as an admin.
  for (const source of ['accepted', 'requests']) {
    cursor = undefined;
    for (let page = 0; page < 10; page++) {
    const result = source === 'accepted' ? await api.listDmConvos(cursor)
      : await (api.listDmRequests ?? (async () => ({ requests: [] })))(cursor);
    for (const convo of source === 'accepted' ? (result.convos ?? []) : (result.requests ?? [])) {
      if (!Array.isArray(convo.members) || convo.members.length !== 2 ||
          !convo.members.some((m) => m.did === config.botDid) ||
          !convo.members.some((m) => isAdmin(m.did))) continue;
      let msgCursor;
      for (let messagesPage = 0; messagesPage < 3; messagesPage++) {
        const messages = await api.getDmMessages(convo.id, msgCursor);
        let older = false;
        for (const message of messages.messages ?? []) {
          if (typeof message.sentAt === 'string' && Date.parse(message.sentAt) <= Date.parse(cutoff)) older = true;
          if (!older && acceptMessage(source === 'requests' ? { ...convo, status: 'request' } : convo, message, cutoff)) {
            // Keep the text locally only until the agent accepts dispatch.
            // Links are kept whole: the app shortens a link's text and leaves
            // the full URL only in the facet.
            db.prepare('UPDATE operator_dm SET draft_text = ?, shared_text = ? WHERE message_id = ?')
              .run(expandLinks(message.text, message.facets), describeShared(message.embed), message.id);
            // A request convo isn't accepted until the reply goes out, and
            // reacting in one would accept it early.
            if (source !== 'requests') await markSeen(api, convo.id, message.id);
          }
        }
        msgCursor = messages.cursor;
        if (older || !msgCursor) break;
      }
    }
    cursor = result.cursor;
    if (!cursor) break;
    if (page === 9) logger.warn('operator DM scan hit conversation page limit', { source });
    }
  }
  const drafts = db.prepare(`SELECT * FROM operator_dm WHERE status = 'drafted' LIMIT 10`).all();
  for (const row of drafts) await deliverDm(row, api);
  if (config.dispatch.enabled) {
    // Finish any command a restart interrupted.
    for (const row of db.prepare(`SELECT message_id FROM operator_dm WHERE status = 'command'`).all()) {
      startCommand(row.message_id, api, dispatchDeps);
    }
    for (const row of db.prepare(`SELECT message_id FROM operator_dm WHERE status = 'issue'`).all()) {
      startIssueJob(row.message_id, api, draftDeps);
    }
  }
  const queued = db.prepare(`SELECT *, draft_text AS text FROM operator_dm
    WHERE status = 'queued' ORDER BY received_at LIMIT 10`).all();
  const draftsOn = config.dispatch.enabled && config.dispatch.drafts.mode !== 'off';
  for (const row of queued) {
    try {
      // An answer to a post idea Poe DMed or showed (free-range.js). First, because a
      // bare yes counts for an idea only when the idea was the last thing Poe said, and
      // then it is the idea the operator means. Posting takes seconds, so it runs here;
      // 'publishing' keeps a restart from handing the yes to Poe as a new message.
      const ideaAnswer = parseIdeaAnswer(row.text);
      const idea = ideaAnswer ? liveIdeaFor(row, ideaAnswer) : null;
      if (idea && decideIdea(idea.id, ideaAnswer.decision, row.message_id, ideaAnswer.reason)) {
        db.prepare(`UPDATE operator_dm SET status = 'publishing', updated_at = ? WHERE message_id = ? AND status = 'queued'`)
          .run(nowIso(), row.message_id);
        const reply = ideaAnswer.decision === 'yes'
          ? (await publishIdea(idea.id, freeRangeDeps)) ?? 'that one already went out, or was dropped.'
          : ideaAnswer.reason ? "ok, dropped. thanks for telling me why, i'll keep it in mind." : 'ok, dropped.';
        db.prepare(`UPDATE operator_dm SET status = 'drafted', draft_text = ?, shared_text = NULL, updated_at = ?
          WHERE message_id = ? AND status = 'publishing'`).run(reply, nowIso(), row.message_id);
        await deliverDm(db.prepare('SELECT * FROM operator_dm WHERE message_id = ?').get(row.message_id), api);
        continue;
      }
      // "free range on" / "ask" / "off" / "status": switch free range, or ask how it's set.
      // FREE_RANGE=off in .env rules it out, and then these are words for Poe.
      const modeCommand = config.freeRange.mode !== 'off' && isAdmin(row.operator_did) ? parseModeCommand(row.text) : null;
      if (modeCommand) {
        db.prepare(`UPDATE operator_dm SET status = 'publishing', updated_at = ? WHERE message_id = ? AND status = 'queued'`)
          .run(nowIso(), row.message_id);
        const reply = runModeCommand(row, modeCommand, freeRangeDeps) ?? "i can't change that right now.";
        db.prepare(`UPDATE operator_dm SET status = 'drafted', draft_text = ?, shared_text = NULL, updated_at = ?
          WHERE message_id = ? AND status = 'publishing'`).run(reply, nowIso(), row.message_id);
        await deliverDm(db.prepare('SELECT * FROM operator_dm WHERE message_id = ?').get(row.message_id), api);
        continue;
      }
      // "wander": Poe goes for a look around now and DMs whatever it would like to post.
      const wander = freeRangeMode() !== 'off' && isAdmin(row.operator_did) ? parseWanderCommand(row.text) : null;
      if (wander) {
        db.prepare(`UPDATE operator_dm SET status = 'publishing', updated_at = ? WHERE message_id = ? AND status = 'queued'`)
          .run(nowIso(), row.message_id);
        const reply = (await runWanderCommand(row, wander, freeRangeDeps)) ?? "i can't go wandering right now.";
        db.prepare(`UPDATE operator_dm SET status = 'drafted', draft_text = ?, shared_text = NULL, updated_at = ?
          WHERE message_id = ? AND status = 'publishing'`).run(reply, nowIso(), row.message_id);
        await deliverDm(db.prepare('SELECT * FROM operator_dm WHERE message_id = ?').get(row.message_id), api);
        continue;
      }
      // "draft dispatch": Poe writes an issue in a session of its own and DMs
      // the preview when it's done, so this message only gets an "on it".
      const draftCommand = draftsOn && isAdmin(row.operator_did) ? parseDraftCommand(row.text) : null;
      if (draftCommand) {
        db.prepare(`UPDATE operator_dm SET status = 'publishing', updated_at = ? WHERE message_id = ? AND status = 'queued'`)
          .run(nowIso(), row.message_id);
        const reply = await runDraftCommand(row, draftCommand, draftDeps) ?? "i can't write drafts right now.";
        db.prepare(`UPDATE operator_dm SET status = 'drafted', draft_text = ?, shared_text = NULL, updated_at = ?
          WHERE message_id = ? AND status = 'publishing'`).run(reply, nowIso(), row.message_id);
        await deliverDm(db.prepare('SELECT * FROM operator_dm WHERE message_id = ?').get(row.message_id), api);
        continue;
      }
      // A plain yes or no straight back to Poe's proposal to make the draft live.
      const publishAnswer = draftsOn && isAdmin(row.operator_did) ? parseConfirmation(row.text) : null;
      const publishProposal = publishAnswer ? livePublishFor(row) : null;
      if (publishProposal && decidePublish(publishProposal.id, publishAnswer, row.message_id)) {
        if (publishAnswer === 'yes') {
          db.prepare(`UPDATE operator_dm SET status = 'issue', draft_text = NULL, shared_text = NULL, updated_at = ?
            WHERE message_id = ? AND status = 'queued'`).run(nowIso(), row.message_id);
          startIssueJob(row.message_id, api, draftDeps);
        } else {
          db.prepare(`UPDATE operator_dm SET status = 'drafted', draft_text = ?, shared_text = NULL, updated_at = ?
            WHERE message_id = ? AND status = 'queued'`)
            .run("ok, it stays a draft. tell me what to change, or ask me to make it live when it's ready.", nowIso(), row.message_id);
          await deliverDm(db.prepare('SELECT * FROM operator_dm WHERE message_id = ?').get(row.message_id), api);
        }
        continue;
      }
      // Or to Poe's proposed fix to an issue that's already live.
      const correction = publishAnswer ? liveCorrectionFor(row) : null;
      if (correction && decideCorrection(correction.id, publishAnswer, row.message_id)) {
        if (publishAnswer === 'yes') {
          db.prepare(`UPDATE operator_dm SET status = 'issue', draft_text = NULL, shared_text = NULL, updated_at = ?
            WHERE message_id = ? AND status = 'queued'`).run(nowIso(), row.message_id);
          startIssueJob(row.message_id, api, draftDeps);
        } else {
          db.prepare(`UPDATE operator_dm SET status = 'drafted', draft_text = ?, shared_text = NULL, updated_at = ?
            WHERE message_id = ? AND status = 'queued'`).run("ok, i'll leave the issue as it is.", nowIso(), row.message_id);
          await deliverDm(db.prepare('SELECT * FROM operator_dm WHERE message_id = ?').get(row.message_id), api);
        }
        continue;
      }
      // Dispatch commands are handled here and never forwarded to the agent.
      const dispatchCommand = config.dispatch.enabled && isAdmin(row.operator_did)
        ? parseAnnounceCommand(row.text) : null;
      if (dispatchCommand) {
        recordCommand(row.message_id, row.operator_did, dispatchCommand);
        db.prepare(`UPDATE operator_dm SET status = 'command', draft_text = NULL, shared_text = NULL, updated_at = ?
          WHERE message_id = ? AND status = 'queued'`).run(nowIso(), row.message_id);
        startCommand(row.message_id, api, dispatchDeps);
        continue;
      }
      // A plain yes or no straight back to Poe's proposed announcement.
      const answer = config.dispatch.enabled && isAdmin(row.operator_did) ? parseConfirmation(row.text) : null;
      const proposal = answer ? liveProposalFor(row) : null;
      if (proposal && decideProposal(proposal.id, answer, row.message_id)) {
        if (answer === 'yes') {
          recordCommand(row.message_id, row.operator_did,
            { kind: 'announce', rkey: proposal.document_rkey, text: proposal.text, mentions: proposal.mentions });
          db.prepare(`UPDATE operator_dm SET status = 'command', draft_text = NULL, shared_text = NULL, updated_at = ?
            WHERE message_id = ? AND status = 'queued'`).run(nowIso(), row.message_id);
          startCommand(row.message_id, api, dispatchDeps);
        } else {
          db.prepare(`UPDATE operator_dm SET status = 'drafted', draft_text = ?, shared_text = NULL, updated_at = ?
            WHERE message_id = ? AND status = 'queued'`).run("ok, i won't post it.", nowIso(), row.message_id);
          await deliverDm(db.prepare('SELECT * FROM operator_dm WHERE message_id = ?').get(row.message_id), api);
        }
        continue;
      }
      // A plain yes or no straight back to a post Poe proposed (operator-posts.js).
      // Posting takes seconds, so it runs here; 'publishing' keeps a restart from
      // handing the yes to Poe as a new message, and the post's own key from posting twice.
      const postAnswer = isAdmin(row.operator_did) ? parseConfirmation(row.text) : null;
      const postProposal = postAnswer ? livePostProposalFor(row) : null;
      if (postProposal && decidePostProposal(postProposal.id, postAnswer, row.message_id)) {
        db.prepare(`UPDATE operator_dm SET status = 'publishing', updated_at = ? WHERE message_id = ? AND status = 'queued'`)
          .run(nowIso(), row.message_id);
        const reply = postAnswer === 'yes'
          ? (await publishPostProposal(postProposal.id, postDeps)) ?? "that post already went out, or was dropped."
          : "ok, i won't post it.";
        db.prepare(`UPDATE operator_dm SET status = 'drafted', draft_text = ?, shared_text = NULL, updated_at = ?
          WHERE message_id = ? AND status = 'publishing'`).run(reply, nowIso(), row.message_id);
        await deliverDm(db.prepare('SELECT * FROM operator_dm WHERE message_id = ?').get(row.message_id), api);
        continue;
      }
      // A plain yes or no straight back to rules Poe proposed with save_guidance.
      const ruleAnswer = isAdmin(row.operator_did) ? parseConfirmation(row.text) : null;
      const rules = ruleAnswer ? liveGuidanceProposalsFor(row) : [];
      const ruleReply = rules.length ? decideGuidanceProposals(rules, ruleAnswer, row.message_id) : null;
      if (ruleReply) {
        db.prepare(`UPDATE operator_dm SET status = 'drafted', draft_text = ?, shared_text = NULL, updated_at = ?
          WHERE message_id = ? AND status = 'queued'`).run(ruleReply, nowIso(), row.message_id);
        await deliverDm(db.prepare('SELECT * FROM operator_dm WHERE message_id = ?').get(row.message_id), api);
        continue;
      }
      const command = parseNapCommand(row.text, new Date(), config.botHandle);
      if (command) {
        const result = applyNapCommand(`dm:${row.message_id}`, command);
        if (command.kind === 'wake' && !result.duplicate && !config.dryRun) {
          import('./reconcile.js').then(({ requestNapCatchup }) => requestNapCatchup())
            .catch((err) => logger.error('wake catch-up failed to start', { error: err.message }));
        }
        db.prepare(`UPDATE operator_dm SET status = 'drafted', draft_text = ?, shared_text = NULL, updated_at = ?
          WHERE message_id = ? AND status = 'queued'`).run(result.message, nowIso(), row.message_id);
        await deliverDm(db.prepare('SELECT * FROM operator_dm WHERE message_id = ?').get(row.message_id), api);
        continue;
      }
      await dispatchDm(row, fetcher, api);
      db.prepare('UPDATE operator_dm SET draft_text = NULL, shared_text = NULL WHERE message_id = ? AND status = ?')
        .run(row.message_id, 'dispatched');
    } catch (err) {
      logger.error('operator DM dispatch failed', { messageId: row.message_id, error: err.message });
    }
  }
}

export function startOperatorDmPoll() {
  if (!config.dmEnabled) return null;
  if (!config.adminDids.length || !config.appPassword || config.stage < 4) {
    logger.warn('operator DM disabled: requires stage 4, admin DID and app password');
    return null;
  }
  baseline();
  let polling = false;
  const tick = async () => {
    if (polling) return;
    polling = true;
    try { await pollOperatorDms(); }
    catch (err) { logger.error('operator DM poll failed', { error: err.message }); }
    finally { polling = false; }
  };
  const first = setTimeout(tick, 15000);
  first.unref?.();
  const timer = setInterval(tick, Math.max(config.dmPollMs, 30000));
  timer.unref?.();
  return timer;
}
