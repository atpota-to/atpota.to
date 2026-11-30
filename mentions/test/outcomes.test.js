// What the weekly digest says about how Poe's week went (src/outcomes.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.OPERATOR_DM_ENABLED = 'true';

const db = await import('../src/db.js');
// Loaded for their tables, as on a droplet with these features on.
await import('../src/weather-posts.js');
await import('../src/operator-posts.js');
await import('../src/dispatch-drafts.js');
const { addGuidance, MAX_PER_ARENA } = await import('../src/guidance.js');
const { FALLBACK_REPLIES } = await import('../src/poster.js');
const outcomes = await import('../src/outcomes.js');

const WEEK_START = '2026-11-23T00:00:00.000Z';
const WEEK_END = '2026-11-30T00:00:00.000Z';
const IN_WEEK = '2026-11-25T12:00:00.000Z';
const WEEK_BEFORE = '2026-11-18T12:00:00.000Z';
const AFTER = '2026-11-30T06:00:00.000Z';

let n = 0;
function queueRow(status, extra = {}) {
  n++;
  const did = `did:plc:outcomes${String(n).padStart(17, '0')}`;
  const uri = `at://${did}/app.bsky.feed.post/3out${n}`;
  const id = db.enqueue({
    did, rkey: `3out${n}`, uri, cid: 'bafy', authorDid: did, authorHandle: `p${n}.test`, text: 'hi poe',
    reason: 'mention', threadRoot: uri, rootUri: uri, rootCid: 'bafy', parentUri: uri, parentCid: 'bafy', source: 'test',
  });
  db.db.prepare('UPDATE queue SET matched_at = ? WHERE id = ?').run(extra.matched_at ?? IN_WEEK, id);
  db.setStatus(id, status, extra.set ?? {});
  return id;
}
function reply(text, at = IN_WEEK) {
  const id = queueRow('posted', { set: { settled_at: at } });
  db.db.prepare(`INSERT INTO replies (queue_id, author_did, in_reply_to, reply_uri, reply_cid, text, post_count, posted_at)
    VALUES (?, 'did:plc:x', 'at://x', 'at://reply', 'bafy', ?, 1, ?)`).run(id, text, at);
}
function rejection(direction, gate, subject, at = IN_WEEK) {
  db.db.prepare('INSERT INTO rejections (queue_id, direction, gate, detail, subject, rejected_at) VALUES (NULL, ?, ?, NULL, ?, ?)')
    .run(direction, gate, subject, at);
}
function weather(kind, status, code = null, at = IN_WEEK) {
  db.db.prepare(`INSERT INTO weather_post (kind, subject, facts, status, skip_code, created_at, updated_at) VALUES (?, ?, '{}', ?, ?, ?, ?)`)
    .run(kind, `${kind}-${++n}`, status, code, at, at);
}

test('a week of outcomes: answers, silences, refusals, weather, proposals, the dispatch and the voice', () => {
  // Bluesky: eight replies this week (one a fallback), more than a week ago, and after it.
  for (let i = 0; i < 7; i++) reply(`a lexicon is a schema, not a vibe. want me to look it up? (${i})`);
  reply(FALLBACK_REPLIES[1]);
  reply('the week before this one', WEEK_BEFORE);
  reply('next week', AFTER);

  queueRow('declined', { set: { gate: 'silence', settled_at: IN_WEEK } });
  queueRow('declined', { set: { gate: 'silence', settled_at: IN_WEEK } });
  queueRow('declined', { set: { gate: 'non_answer', settled_at: IN_WEEK } });
  for (const gate of ['language', 'language', 'language', 'substance', 'per_account_rate']) {
    queueRow('gated_out', { set: { gate } });
  }
  queueRow('gated_out', { set: { gate: 'language' }, matched_at: WEEK_BEFORE });
  rejection('agent', 'turn_failed', null);
  rejection('outbound', 'unsourced_link', 'see https://aturi.to/invented for the record you asked about, it is right there');
  rejection('outbound', 'length_graphemes', 'a very long answer');
  rejection('outbound', 'unsourced_link', 'last week', WEEK_BEFORE);

  weather('storm', 'posted');
  weather('unusual', 'skipped', 'one_account');
  weather('unusual', 'skipped');
  weather('mixed', 'held');
  weather('daily', 'failed'); // the agent never took it: not an ask

  const now = IN_WEEK;
  db.db.prepare(`INSERT INTO operator_post (dm_message_id, operator_did, text, card, status, created_at) VALUES
    ('m1', 'did:plc:op', 'a post', 'none', 'posted', ?), ('m2', 'did:plc:op', 'b post', 'none', 'declined', ?),
    ('m3', 'did:plc:op', 'c post', 'none', 'superseded', ?)`).run(now, now, now);

  db.db.prepare(`INSERT INTO dispatch_draft (id, kind, window_start, window_end, operator_did, status, preview_token, title, created_at, updated_at)
    VALUES ('dd-2026-11-23', 'weekly', ?, ?, 'did:plc:op', 'published', 'tok-outcomes', 'spaces, labels and a cow', ?, ?)`)
    .run(WEEK_START, WEEK_END, now, now);
  const version = db.db.prepare(`INSERT INTO dispatch_draft_version (draft_id, version, title, markdown, record, saved_by, created_at)
    VALUES ('dd-2026-11-23', ?, 't', 'm', '{}', ?, ?)`);
  version.run(1, 'drafting', now);
  version.run(2, 'dm:msg-1', now);
  version.run(3, 'dm:msg-2', now);

  for (let i = 0; i < MAX_PER_ARENA + 2; i++) addGuidance({ kind: 'rule', text: `weather rule ${i}`, arenas: ['weather'] });

  const o = outcomes.outcomesBetween(WEEK_START, WEEK_END);
  assert.equal(o.answered, 8);
  assert.equal(o.fallbacks, 1);
  assert.equal(o.silences, 2);
  assert.equal(o.nonAnswers, 1);
  assert.equal(o.turnsFailed, 1);
  assert.deepEqual(o.inbound, [{ key: 'language', n: 3 }, { key: 'per_account_rate', n: 1 }, { key: 'substance', n: 1 }]);
  assert.deepEqual(o.outbound, [{ key: 'length_graphemes', n: 1 }, { key: 'unsourced_link', n: 1 }]);
  assert.equal(o.refusedExamples.length, 2);
  assert.ok(o.refusedExamples.every((e) => e.text.length <= 90), 'drafts are cut short');
  assert.deepEqual({ ...o.weather, skippedWhy: undefined },
    { asked: 4, posted: 1, skipped: 2, held: 1, rejected: 0, expired: 0, skippedWhy: undefined });
  assert.deepEqual(o.weather.skippedWhy, [{ key: 'no code', n: 1 }, { key: 'one_account', n: 1 }]);
  assert.deepEqual(o.proposals, { proposed: 3, posted: 1, declined: 1, failed: 0 });
  assert.deepEqual(o.dispatch, [{ id: 'dd-2026-11-23', title: 'spaces, labels and a cow', status: 'published', edits: 2 }]);
  assert.equal(o.voice.n, 7, 'the fallback is not counted as Poe\'s voice');
  const contrast = o.voice.tells.find((t) => t.key === 'contrast');
  assert.equal(contrast.rate, 100);
  assert.equal(contrast.before, null, 'one reply the week before is too few to compare');
  assert.deepEqual(o.guidance, [{ arena: 'weather', active: MAX_PER_ARENA + 2, cap: MAX_PER_ARENA }]);

  const text = outcomes.formatOutcomes(o).join('\n');
  assert.match(text, /answered 8 posts on bluesky \(1 of them the "ask me again" fallback\)/);
  assert.match(text, /stayed quiet on 2 on purpose, 1 draft that said nothing, 1 turn that failed/);
  assert.match(text, /5 mentions never reached me: 3 language, 1 per_account_rate, 1 substance/);
  assert.match(text, /the gates refused 2 drafts of mine/);
  assert.match(text, /weather: asked 4 times, posted 1, skipped 2, held 1 \(skips: 1 no code, 1 one_account\)/);
  assert.match(text, /posts i proposed in DMs: 1 posted, 1 declined, 1 never answered or replaced/);
  assert.match(text, /dispatch "spaces, labels and a cow": 2 rounds of edits \(published\)/);
  assert.match(text, /explained by what it isn't \(x, not y\) 100%/);
  assert.match(text, /guidance for weather: 42 items, over the cap of 40, so the oldest 2 don't reach me/);
});

test('a quiet week says nothing', () => {
  const o = outcomes.outcomesBetween('2020-01-01T00:00:00.000Z', '2020-01-08T00:00:00.000Z');
  // Guidance is not tied to a week; leave it out to see the rest is empty.
  assert.deepEqual(outcomes.formatOutcomes({ ...o, guidance: [] }), []);
});

test('a fallback is recognised with or without its face', () => {
  for (const text of FALLBACK_REPLIES) {
    assert.equal(outcomes.isFallbackReply(text), true);
    assert.equal(outcomes.isFallbackReply(text.replace(/\s*\([^)]*\)\s*$/u, '')), true);
  }
  assert.equal(outcomes.isFallbackReply('a lexicon is a schema'), false);
});
