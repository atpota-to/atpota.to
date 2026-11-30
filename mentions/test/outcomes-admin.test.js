// What Poe didn't say, on the admin page: the outcomes endpoint, the labels an
// admin taps on each row, and the export that turns them into eval cases. Every
// post here is made up: the repo is public.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ADMIN = 'did:plc:adminadminadminadminadmi';
const SECOND = 'did:plc:secondsecondsecondsecond';
const OTHER = 'did:plc:otherotherotherotherothe';
const PERSON = 'did:plc:personpersonpersonperson';
const QUIET = 'did:plc:quietquietquietquietquie';
const ASKER = 'did:plc:askeraskeraskeraskeraske';
process.env.ADMIN_DIDS = `${ADMIN},${SECOND}`;
process.env.ADMIN_SHARED_SECRET = 'admin-secret';

const db = await import('../src/db.js');
await import('../src/weather-posts.js');
const callback = await import('../src/callback.js');
const admin = await import('../src/admin.js');
const { FALLBACK_REPLIES } = await import('../src/poster.js');
const { faceRules } = await import('../src/richtext.js');
const exporter = await import('../src/tools/export-labels.js');

const NOW = Date.now();
const ago = (hours) => new Date(NOW - hours * 3600_000).toISOString();

let n = 0;
function mention({ did = PERSON, handle = null, text, status, gate = null, detail = null, at, source = 'jetstream', draft = null }) {
  const rkey = `3outcome${(n++).toString(36)}`;
  const uri = `at://${did}/app.bsky.feed.post/${rkey}`;
  const id = db.enqueue({
    did, rkey, uri, cid: 'bafyoutcome', authorDid: did, authorHandle: handle, text, reason: 'mention',
    threadRoot: uri, rootUri: uri, rootCid: 'bafyoutcome', parentUri: uri, parentCid: 'bafyoutcome', source,
  });
  db.setStatus(id, status, { gate, gate_detail: detail, matched_at: at, settled_at: at, draft_text: draft });
  return id;
}
const refusal = (queueId, gate, detail, subject, at) => Number(db.db.prepare(`INSERT INTO rejections
  (queue_id, direction, gate, detail, subject, rejected_at) VALUES (?, 'outbound', ?, ?, ?, ?)`)
  .run(queueId, gate, detail, subject, at).lastInsertRowid);
const reply = (queueId, text, at) => db.db.prepare(`INSERT INTO replies
  (queue_id, author_did, in_reply_to, reply_uri, reply_cid, text, posted_at) VALUES (?, ?, 'at://x/app.bsky.feed.post/a', ?, 'bafyreply', ?, ?)`)
  .run(queueId, PERSON, `at://did:plc:qntsxa2i4sb24noi45fx4np2/app.bsky.feed.post/r${queueId}`, text, at);
const weather = (status, { gate = null, detail = null, draft = null, post = null, at, kind = 'storm' }) =>
  Number(db.db.prepare(`INSERT INTO weather_post (kind, subject, facts, status, gate, detail, draft_text, post_text, created_at, updated_at)
    VALUES (?, '2026-11-30T14', ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(kind, JSON.stringify({ trigger: { perSecond: 640, condition: 'stormy' } }), status, gate, detail, draft, post, at, at).lastInsertRowid);

// An earlier mention carried the handle; the one a gate dropped (from Jetstream) didn't.
mention({ handle: 'someone.example', text: 'how do feeds work?', status: 'posted', at: ago(48) });
const gatedSubstance = mention({ text: 'lol', status: 'gated_out', gate: 'substance', detail: 'no question', at: ago(2) });
const gatedLanguage = mention({ text: 'qué es un pds', status: 'gated_out', gate: 'language', detail: 'es', at: ago(30) });
mention({ text: 'a bench sample', status: 'gated_out', gate: 'substance', at: ago(1), source: 'voice-sample' });
mention({ text: 'too old to show', status: 'gated_out', gate: 'substance', at: ago(24 * 10) });

const rewritten = mention({ did: ASKER, handle: 'asker.example', text: 'what is a lexicon?', status: 'posted', at: ago(4) });
const refusedMarkdown = refusal(rewritten, 'markdown', 'bold', '**a schema** for records', ago(3));
const declined = mention({ did: ASKER, handle: 'asker.example', text: 'nice weather', status: 'declined', gate: 'non_answer', detail: 'says nothing', draft: 'nothing to add here', at: ago(6) });
refusal(declined, 'non_answer', 'says nothing', 'nothing to add here', ago(6));

const fellBack = mention({ text: 'explain all of atproto', status: 'posted', at: ago(5.5) });
refusal(fellBack, 'length_graphemes', 'needs 5 posts', 'a very long first answer', ago(5.4));
refusal(fellBack, 'markdown', 'a heading', '# still too long', ago(5.2));
reply(fellBack, FALLBACK_REPLIES[0], ago(5));
const bareFallback = mention({ text: 'and the rest of it?', status: 'posted', at: ago(7.5) });
refusal(bareFallback, 'unsourced_link', 'https://made.up', 'see https://made.up', ago(7.2));
reply(bareFallback, faceRules(FALLBACK_REPLIES[1], { maxGraphemes: 0 }), ago(7));
const answered = mention({ text: 'what is a did?', status: 'posted', at: ago(8) });
reply(answered, 'an identifier that stays yours when you move house', ago(8));

const skipped = weather('skipped', { detail: 'nothing new since this morning', draft: 'skip: nothing new', at: ago(1.5) });
const held = weather('held', { gate: 'draft_mode', draft: 'stormy out there!', post: 'stormy out there!', at: ago(9) });
const noCard = weather('rejected', { gate: 'no_card', detail: 'card 404', draft: 'a mixed sky today', post: 'a mixed sky today', at: ago(10), kind: 'mixed' });
weather('expired', { at: ago(11) });
weather('posted', { draft: 'went out', post: 'went out', at: ago(12) });

async function withServer(fn) {
  const server = callback.startCallbackServer({ stats: { callbackUnauthorized: 0 } });
  await new Promise((r) => server.once('listening', r));
  const { port } = server.address();
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    server.close();
  }
}
const as = (did = ADMIN, secret = 'admin-secret') => ({ 'x-atpotato-admin-secret': secret, 'x-atpotato-admin-did': did });

test('what Poe didn\'t say: every kind, newest first, with handles, and counts by gate', () => {
  const out = admin.adminOutcomes({}, NOW);
  assert.equal(out.days, 7);
  // Each refused draft is a row of its own, the two before a fallback included.
  assert.deepEqual(out.rows.map((r) => `${r.kind}:${r.gate}`), [
    'weather:skipped', 'gated:substance', 'refused:markdown', 'fallback:markdown', 'refused:markdown',
    'refused:length_graphemes', 'declined:non_answer', 'fallback:unsourced_link', 'refused:unsourced_link',
    'weather:draft_mode', 'weather:no_card', 'weather:expired', 'gated:language',
  ], 'no bench samples, nothing older than the window, nothing posted, and a non_answer only once');
  assert.deepEqual(out.counts, {
    gated: { language: 1, substance: 1 },
    refused: { length_graphemes: 1, markdown: 2, unsourced_link: 1 },
    declined: { non_answer: 1 },
    fallback: { markdown: 1, unsourced_link: 1 },
    weather: { draft_mode: 1, expired: 1, no_card: 1, skipped: 1 },
  });
  assert.equal(out.total, 13);

  const gated = out.rows.find((r) => r.id === gatedSubstance && r.kind === 'gated');
  assert.deepEqual(gated.author, { did: PERSON, handle: 'someone.example' }, 'the handle from an earlier mention');
  assert.equal(gated.text, 'lol');
  assert.equal(gated.detail, 'no question');
  assert.match(gated.url, /^https:\/\/bsky\.app\/profile\/did:plc:person/);

  const refused = out.rows.find((r) => r.kind === 'refused' && r.id === refusedMarkdown);
  assert.equal(refused.draft, '**a schema** for records');
  assert.equal(refused.next, 'posted', 'what happened after: the rewrite went out');
  assert.equal(refused.author.handle, 'asker.example');
  assert.equal(refused.queueId, rewritten);

  const decl = out.rows.find((r) => r.kind === 'declined');
  assert.equal(decl.id, declined);
  assert.equal(decl.draft, 'nothing to add here');

  const w = out.rows.find((r) => r.kind === 'weather' && r.id === held);
  assert.equal(w.moment, 'storm');
  assert.equal(w.status, 'held');
  assert.deepEqual(w.trigger, { perSecond: 640, condition: 'stormy' });
  assert.equal(w.said, null, 'what it would have posted is the draft');
  assert.equal(out.rows.find((r) => r.kind === 'weather' && r.id === skipped).detail, 'nothing new since this morning');
});

test('fallback rows are the fixed replies, face or no face, under the gate that refused the rewrite', () => {
  const { rows } = admin.adminOutcomes({ kind: 'fallback' }, NOW);
  assert.deepEqual(rows.map((r) => r.id), [fellBack, bareFallback], 'a real answer is not a fallback');
  assert.equal(rows[0].said, FALLBACK_REPLIES[0]);
  assert.equal(rows[0].draft, '# still too long', 'the rewrite that was refused');
  assert.equal(rows[0].gate, 'markdown');
  assert.match(rows[0].replyUrl, /^https:\/\/bsky\.app\/profile\//);
  assert.notEqual(rows[1].said, FALLBACK_REPLIES[1], 'stored without its face');
});

test('the filters: one kind, one gate, a shorter window and a cap', () => {
  assert.deepEqual(admin.adminOutcomes({ kind: 'weather', gate: 'no_card' }, NOW).rows.map((r) => r.id), [noCard]);
  const day = admin.adminOutcomes({ days: '1' }, NOW);
  assert.ok(!day.rows.some((r) => r.id === gatedLanguage && r.kind === 'gated'), '30 hours ago is outside a day');
  assert.deepEqual(day.counts.gated, { substance: 1 });
  const two = admin.adminOutcomes({ limit: '2' }, NOW);
  assert.equal(two.rows.length, 2);
  assert.equal(two.total, 13);
  assert.equal(admin.adminOutcomes({ days: '9999' }, NOW).days, 90);
  assert.throws(() => admin.adminOutcomes({ kind: 'moon' }, NOW), admin.AdminRequestError);
  assert.throws(() => admin.adminOutcomes({ gate: 'drop table' }, NOW), admin.AdminRequestError);
  assert.throws(() => admin.adminOutcomes({ days: 'week' }, NOW), admin.AdminRequestError);
});

test('people are listed with the handle the droplet last saw them use', () => {
  db.saveMemoryDoc(PERSON, 'notes', [], 0);
  db.saveMemoryDoc(QUIET, 'notes', [], 0);
  const people = admin.adminPeople();
  assert.equal(people.find((p) => p.did === PERSON).handle, 'someone.example');
  assert.equal(people.find((p) => p.did === QUIET).handle, null);
});

test('/admin/outcomes and /admin/label are admins\' only, and a label is one per admin per row', async () => {
  await withServer(async (base) => {
    const get = (path, headers = {}) => fetch(`${base}${path}`, { headers });
    const label = (body, headers = as()) => fetch(`${base}/admin/label`, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await get('/admin/outcomes')).status, 401);
    assert.equal((await get('/admin/outcomes', as(ADMIN, 'test-secret'))).status, 401, 'never the droplet secret');
    assert.equal((await get('/admin/outcomes', as(OTHER))).status, 403);
    assert.equal((await label({ kind: 'gated', refId: gatedSubstance, verdict: 'good_call' }, as(OTHER))).status, 403);
    const listed = await (await get('/admin/outcomes?kind=gated&days=7', as())).json();
    assert.deepEqual(listed.rows.map((r) => r.id), [gatedSubstance, gatedLanguage]);
    assert.deepEqual(listed.verdicts.gated, ['should_have_answered', 'good_call']);
    const bad = await get('/admin/outcomes?kind=moon', as());
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).detail, /kind must be one of/);

    const first = await label({ kind: 'gated', refId: gatedSubstance, verdict: 'should_have_answered' });
    assert.equal(first.status, 200);
    assert.equal((await first.json()).labels.length, 1);
    const changed = await (await label({ kind: 'gated', refId: gatedSubstance, verdict: 'good_call', note: 'just a laugh' })).json();
    assert.deepEqual(changed.labels.map((l) => [l.by, l.verdict, l.note]), [[ADMIN, 'good_call', 'just a laugh']], 'tapping again changes it');
    const both = await (await label({ kind: 'gated', refId: gatedSubstance, verdict: 'should_have_answered' }, as(SECOND))).json();
    assert.equal(both.labels.length, 2, 'each admin has their own');
    const shown = await (await get('/admin/outcomes?kind=gated', as())).json();
    assert.equal(shown.rows.find((r) => r.id === gatedSubstance).labels.length, 2);

    assert.equal((await label({ kind: 'gated', refId: gatedSubstance, verdict: 'good_skip' })).status, 400, 'weather verdicts are for weather');
    assert.equal((await label({ kind: 'weather', refId: held, verdict: 'should_have_posted' })).status, 200);
    assert.equal((await label({ kind: 'gated', refId: 999999, verdict: 'good_call' })).status, 404);
    assert.equal((await label({ kind: 'gated', refId: rewritten, verdict: 'good_call' })).status, 404, 'a mention that was answered is no gated row');
    assert.equal((await label({ kind: 'ghosts', refId: 1, verdict: 'good_call' })).status, 400);
    assert.equal((await label({ kind: 'gated', refId: 'x', verdict: 'good_call' })).status, 400);

    const cleared = await (await label({ kind: 'gated', refId: gatedSubstance, verdict: null }, as(SECOND))).json();
    assert.deepEqual(cleared.labels.map((l) => l.by), [ADMIN], 'a null verdict takes only your own off');
    const stored = db.db.prepare(`SELECT COUNT(*) AS n FROM review_label WHERE kind = 'gated' AND ref_id = ?`).get(gatedSubstance).n;
    assert.equal(Number(stored), 1);
  });
});

test('/admin/denylist lists who Poe won\'t answer, and an admin can lift one', async () => {
  const QUIET2 = 'did:plc:quietquietquietquietquie';
  db.deny(QUIET2, 'opt_out', 'stop phrase: leave me alone');
  await withServer(async (base) => {
    const get = (headers = as()) => fetch(`${base}/admin/denylist`, { headers });
    const lift = (body, headers = as()) => fetch(`${base}/admin/denylist`, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await get({})).status, 401);
    assert.equal((await get(as(OTHER))).status, 403);
    assert.equal((await lift({ did: QUIET2 }, as(OTHER))).status, 403);
    const listed = await (await get()).json();
    const row = listed.people.find((p) => p.did === QUIET2);
    assert.deepEqual({ reason: row.reason, detail: row.detail }, { reason: 'opt_out', detail: 'stop phrase: leave me alone' });
    assert.equal((await lift({ did: 'nobody' })).status, 400);
    const lifted = await (await lift({ did: QUIET2 })).json();
    assert.equal(lifted.removed, true);
    assert.equal(lifted.people.some((p) => p.did === QUIET2), false);
    assert.equal(db.isDenied(QUIET2), false);
    assert.equal((await lift({ did: QUIET2 })).status, 404, 'not on it any more');
  });
});

test('the export marks every case for paraphrasing, names nobody, and leaves out the denylisted', () => {
  db.setReviewLabel({ kind: 'declined', refId: declined, verdict: 'should_have_answered', byDid: ADMIN, note: 'it was small talk, say hi' });
  db.setReviewLabel({ kind: 'weather', refId: skipped, verdict: 'good_skip', byDid: ADMIN });
  db.setReviewLabel({ kind: 'fallback', refId: fellBack, verdict: 'should_have_answered', byDid: ADMIN });
  db.setReviewLabel({ kind: 'fallback', refId: fellBack, verdict: 'good_call', byDid: SECOND });
  const optedOut = mention({ did: QUIET, text: 'please stop', status: 'gated_out', gate: 'opt_out', detail: 'stop phrase', at: ago(1) });
  db.setReviewLabel({ kind: 'gated', refId: optedOut, verdict: 'good_call', byDid: ADMIN });
  db.deny(QUIET, 'opt_out', 'stop phrase');

  const out = exporter.exportCases({});
  assert.equal(out.needsParaphrase, true);
  assert.match(out['//'], /paraphrase/i);
  assert.deepEqual(out.skipped, { missing: 0, denylisted: 1 });
  assert.ok(out.cases.length >= 4);
  for (const c of out.cases) {
    assert.equal(c.needsParaphrase, true);
    assert.match(c['//'], /paraphrase/i);
  }
  const json = JSON.stringify(out);
  for (const who of [PERSON, QUIET, 'someone.example', 'asker.example', 'bsky.app/profile']) {
    assert.ok(!json.includes(who), `nothing says who: ${who}`);
  }

  const decl = out.cases.find((c) => c.source.kind === 'declined');
  assert.deepEqual([decl.verdict, decl.expect, decl.input.text, decl.draft], ['should_have_answered', 'answer', 'nice weather', 'nothing to add here']);
  assert.equal(decl.labels[0].note, 'it was small talk, say hi');
  const fb = out.cases.find((c) => c.source.kind === 'fallback');
  assert.equal(fb.agreed, false, 'the admins disagree');
  assert.equal(fb.verdict, 'good_call', 'the latest label leads');
  const sky = out.cases.find((c) => c.source.kind === 'weather' && c.source.refId === skipped);
  assert.deepEqual([sky.expect, sky.input.moment, sky.input.trigger.condition], ['skip', 'storm', 'stormy']);

  assert.ok(exporter.exportCases({ includeDenylisted: true }).cases.some((c) => c.source.refId === optedOut && c.source.kind === 'gated'));
  assert.deepEqual(exporter.exportCases({ verdict: 'good_skip' }).cases.map((c) => c.source.refId), [skipped]);
  assert.deepEqual(exporter.exportCases({ kind: 'declined' }).cases.map((c) => c.source.refId), [declined]);
  assert.throws(() => exporter.exportCases({ kind: 'moon' }));
});

test('the export writes to stdout, and refuses a path inside the repo', () => {
  const root = exporter.REPO_ROOT;
  assert.equal(exporter.insideRepo(join(root, 'mentions', 'test', 'fixtures', 'cases.json')), true);
  assert.equal(exporter.insideRepo(root), true);
  assert.equal(exporter.insideRepo(join(tmpdir(), 'cases.json')), false);
  assert.equal(exporter.insideRepo(join(root, '..', 'cases.json')), false);

  const tool = fileURLToPath(new URL('../src/tools/export-labels.js', import.meta.url));
  const run = (args) => spawnSync(process.execPath, ['--no-warnings', tool, ...args], { encoding: 'utf8', timeout: 20_000, env: process.env });
  const stdout = run([]);
  assert.equal(stdout.status, 0, stdout.stderr);
  assert.equal(JSON.parse(stdout.stdout).needsParaphrase, true);
  assert.match(stdout.stderr, /PEOPLE'S REAL POSTS/);

  const target = join(root, 'mentions', 'test', 'fixtures', 'exported-labels.json');
  const refused = run([target]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /inside the repo/);
  assert.equal(existsSync(target), false);
});
