import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import { db } from '../src/db.js';
import { baseline, pollOperatorDms, receiveDraft } from '../src/operator-dm.js';
import {
  dueSlot, getIdea, handleIdeaCall, ideaRecord, ideaTextProblem, parseIdeaAnswer, parseWanderCommand, postRef,
  receiveWanderDone, recentForPoe, sendIdeas, tick,
} from '../src/free-range.js';
import { widenGuidanceForFreeRange } from '../src/db.js';

const POE = 'did:plc:6qw63oash3jfnpykvpbwnq5z';
const admin = 'did:plc:operator123';
const QUOTED = 'did:plc:quotedauthor1234567890ab';
config.botDid = POE;
config.botHandle = 'poe.atpota.to';
config.adminDids = [admin];
config.dmEnabled = true;
config.freeRange.mode = 'on';
config.freeRange.hours = [15, 21];

const convo = { id: 'fr-convo', members: [{ did: POE }, { did: admin }] };
// Real, increasing times, as the chat service stamps them: the answer rules compare them
// with when each idea was shown.
// The DM inbox started an hour ago, so every message here is new to it.
db.prepare('INSERT OR IGNORE INTO operator_dm_state (id, started_at) VALUES (1, ?)').run(new Date(Date.now() - 3600000).toISOString());
baseline();
let clock = 0;
let last = Date.now();
const dm = (text) => {
  last = Math.max(Date.now(), last + 1);
  return { id: `fr-msg-${++clock}-${Math.random().toString(36).slice(2, 6)}`, text, sender: { did: admin },
    sentAt: new Date(last).toISOString() };
};

/** Poe's account, the AppView, the web, and the agent, as a free-range tick sees them. */
function world({ now = Date.parse('2026-12-04T15:10:00Z'), agentStatus = 202 } = {}) {
  const w = { asks: [], created: [], dms: [], now };
  w.deps = {
    now: () => w.now,
    askAgent: async (body) => { w.asks.push(body); return agentStatus; },
    getPost: async ({ actor, rkey }) => (actor === 'someone.example' || actor === QUOTED
      ? { uri: `at://${QUOTED}/app.bsky.feed.post/${rkey}`, cid: 'bafyquoted', author: 'someone.example', excerpt: 'lexicons are just schemas, right?' }
      : null),
    postCounts: async (uris) => new Map(uris.map((u) => [u, { likes: 7, reposts: 1, replies: 2, quotes: 0 }])),
    pageMeta: async () => ({ title: 'The AT Protocol', description: 'a protocol for social apps' }),
    linkThumb: async () => ({ $type: 'blob', ref: { $link: 'bafythumb' }, mimeType: 'image/png', size: 3 }),
    resolveMentions: async (handles) => new Map(handles.filter((h) => h === 'aturi.to')
      .map((h) => [h, { did: 'did:plc:aturiaturiaturiaturiatu', displayName: 'Aturi' }])),
    createPost: async (record, rkey) => {
      w.created.push({ record, rkey });
      return { uri: `at://${POE}/app.bsky.feed.post/${rkey}`, cid: `bafypost${w.created.length}` };
    },
    getDmConvoForMembers: async () => ({ convo: { id: convo.id } }),
    sendDmMessage: async (convoId, replyTo, text) => { w.dms.push({ convoId, replyTo, text }); return { id: `s${w.dms.length}` }; },
  };
  return w;
}

/** The operator's side of the DM. */
function conversation(freeRangeDeps) {
  const sent = [];
  const toAgent = [];
  const api = {
    inbox: [],
    listDmConvos: async () => ({ convos: [convo] }),
    getDmMessages: async () => ({ messages: api.inbox }),
    sendDmMessage: async (_c, replyTo, text) => { sent.push({ replyTo, text }); return { id: `r${sent.length}` }; },
  };
  const fetcher = async (_url, options) => { toAgent.push(JSON.parse(options.body)); return { ok: true }; };
  return {
    sent, toAgent,
    async say(message) {
      api.inbox = [message];
      await pollOperatorDms({ api, fetcher, freeRangeDeps });
    },
    async reply(dmId, text) {
      assert.equal(receiveDraft({ key: `k-${dmId}`, dmId, operatorDid: admin, text }), 'accepted');
      await pollOperatorDms({ api: { ...api, getDmMessages: async () => ({ messages: [] }) }, fetcher, freeRangeDeps });
    },
  };
}

const suggest = (wanderId, freeRangeIdea, deps) => handleIdeaCall({ wanderId, freeRangeIdea }, deps);

function reset() {
  db.exec('DELETE FROM free_range_idea; DELETE FROM free_range_wander;');
}

test('an idea fits a post, with no links in its text and at most three tags', () => {
  assert.equal(ideaTextProblem('the firehose is chatty today'), null);
  assert.match(ideaTextProblem(''), /empty/);
  assert.match(ideaTextProblem('a'.repeat(301)), /graphemes/);
  assert.match(ideaTextProblem('look https://atproto.com'), /give it as `link`/);
  assert.match(ideaTextProblem('**wow**'), /markdown/);
  assert.match(ideaTextProblem('@a.com @b.com @c.com @d.com hi'), /more than 3/);
  assert.equal(ideaTextProblem('thanks @aturi.to'), null);
});

test('a quote is a bsky.app link or an at:// post URI', () => {
  assert.deepEqual(postRef('https://bsky.app/profile/someone.example/post/3kabc'), { actor: 'someone.example', rkey: '3kabc' });
  assert.deepEqual(postRef(`at://${QUOTED}/app.bsky.feed.post/3kabc`), { actor: QUOTED, rkey: '3kabc' });
  assert.equal(postRef('https://example.com/profile/x/post/1'), null);
  assert.equal(postRef(`at://${QUOTED}/app.bsky.feed.like/3kabc`), null);
});

test('answers: bare, numbered, and a no with its reason; anything else is words for Poe', () => {
  assert.deepEqual(parseIdeaAnswer('yes'), { decision: 'yes', id: null, reason: null });
  assert.deepEqual(parseIdeaAnswer('yes 12'), { decision: 'yes', id: 12, reason: null });
  assert.deepEqual(parseIdeaAnswer('Yes #12!'), { decision: 'yes', id: 12, reason: null });
  assert.deepEqual(parseIdeaAnswer('no'), { decision: 'no', id: null, reason: null });
  assert.deepEqual(parseIdeaAnswer('no 4'), { decision: 'no', id: 4, reason: null });
  assert.deepEqual(parseIdeaAnswer('no, too much like the weather posts'), { decision: 'no', id: null, reason: 'too much like the weather posts' });
  assert.deepEqual(parseIdeaAnswer('nope 7: not your business'), { decision: 'no', id: 7, reason: 'not your business' });
  assert.equal(parseIdeaAnswer('yes but shorter'), null);
  assert.equal(parseIdeaAnswer('make it funnier'), null);
});

test('"wander" is a command, with or without a nudge', () => {
  assert.deepEqual(parseWanderCommand('wander'), { guidance: null });
  assert.deepEqual(parseWanderCommand('go wander!'), { guidance: null });
  assert.deepEqual(parseWanderCommand('free range: see what people think of lexicons'), { guidance: 'see what people think of lexicons' });
  assert.equal(parseWanderCommand('where did you wander today?'), null);
});

test('a wander is due in the two hours after each of its hours, once', () => {
  assert.equal(dueSlot(Date.parse('2026-12-04T14:59:00Z'), [15, 21]), null);
  assert.equal(dueSlot(Date.parse('2026-12-04T15:00:00Z'), [15, 21]).id, 'fr-2026-12-04T15');
  assert.equal(dueSlot(Date.parse('2026-12-04T16:59:00Z'), [15, 21]).id, 'fr-2026-12-04T15');
  assert.equal(dueSlot(Date.parse('2026-12-04T17:00:00Z'), [15, 21]), null);
  assert.equal(dueSlot(Date.parse('2026-12-04T22:00:00Z'), [15, 21]).id, 'fr-2026-12-04T21');
});

test('a wander: Poe looks around, suggests, each idea is DMed, and only a yes posts it', async () => {
  reset();
  const w = world();
  const c = conversation(w.deps);
  await tick(w.deps);
  assert.equal(w.asks.length, 1);
  const wanderId = w.asks[0].wanderId;
  assert.equal(wanderId, 'fr-2026-12-04T15');
  assert.equal(w.asks[0].ideasAllowed, 2);
  await tick(w.deps);
  assert.equal(w.asks.length, 1, 'one wander per slot');

  // What Poe can't suggest comes back with a reason to fix.
  assert.match((await suggest(wanderId, { text: 'see https://atproto.com' }, w.deps)).body.reason, /`link`/);
  assert.match((await suggest(wanderId, { text: 'hm', quote: 'https://bsky.app/profile/someone.example/post/1',
    link: 'https://atproto.com' }, w.deps)).body.reason, /not both/);
  assert.match((await suggest(wanderId, { text: 'hm', quote: 'https://bsky.app/profile/ghost.example/post/1' }, w.deps)).body.reason, /can't be found/);
  assert.match((await suggest(wanderId, { text: 'hm', link: 'http://localhost/admin' }, w.deps)).body.reason, /public https/);
  assert.match((await suggest(wanderId, { text: 'hi @nobody.example' }, w.deps)).body.reason, /isn't a bluesky account/);
  assert.equal((await suggest('fr-2026-01-01T15', { text: 'hm' }, w.deps)).status, 409, 'only a wander under way');

  const quote = await suggest(wanderId, {
    text: 'they are! schemas you can read with your own eyes, which is my favourite kind', topic: 'timeline',
    note: 'people were confused about lexicons all morning', quote: 'https://bsky.app/profile/someone.example/post/3kabc',
  }, w.deps);
  assert.equal(quote.body.accepted, true);
  const link = await suggest(wanderId, { text: 'reading the protocol docs again, with @aturi.to open beside them', link: 'https://atproto.com' }, w.deps);
  assert.equal(link.body.accepted, true);
  assert.deepEqual(link.body.tags, [{ handle: 'aturi.to', displayName: 'Aturi' }]);
  assert.match((await suggest(wanderId, { text: 'a third thought' }, w.deps)).body.reason, /all the ideas for this wander/);
  assert.equal(w.created.length, 0, 'nothing posts on a suggestion');

  assert.equal(receiveWanderDone({ key: 'done-1', freeRangeDone: { wanderId, text: 'had a lovely look around' } }).status, 200);
  await sendIdeas(w.deps);
  assert.equal(w.dms.length, 2, 'each idea is its own DM');
  assert.match(w.dms[0].text, /^i was wandering around the atmosphere and want to post something \(timeline\)/);
  assert.match(w.dms[0].text, /↳ quoting @someone\.example: "lexicons are just schemas, right\?"/);
  assert.match(w.dms[0].text, /why: people were confused about lexicons all morning/);
  assert.match(w.dms[1].text, /↳ with a link card: The AT Protocol \(https:\/\/atproto\.com\)/);
  assert.match(w.dms[1].text, /it tags @aturi\.to \(Aturi\), so they get a notification/);
  await sendIdeas(w.deps);
  assert.equal(w.dms.length, 2, 'sent once');

  // A bare yes answers the newest idea; the older one needs its number.
  const yes = dm('yes');
  await c.say(yes);
  assert.equal(c.toAgent.length, 0, 'the yes is not sent to Poe');
  assert.equal(w.created.length, 1);
  assert.equal(w.created[0].record.embed.external.uri, 'https://atproto.com');
  assert.equal(w.created[0].record.embed.external.thumb.ref.$link, 'bafythumb');
  assert.deepEqual(w.created[0].record.facets.map((f) => f.features[0].did), ['did:plc:aturiaturiaturiaturiatu']);
  assert.match(c.sent.at(-1).text, /^posted! https:\/\/bsky\.app\/profile\/poe\.atpota\.to\/post\//);

  await c.say(dm(`no ${quote.body.id}, it reads like it's laughing at them`));
  assert.equal(w.created.length, 1);
  assert.equal(getIdea(quote.body.id).status, 'declined');
  assert.equal(getIdea(quote.body.id).reason, "it reads like it's laughing at them");
  assert.match(c.sent.at(-1).text, /thanks for telling me why/);

  // A yes to nothing is words for Poe.
  await c.say(dm('yes'));
  assert.equal(w.created.length, 1);
  assert.equal(c.toAgent.at(-1).text, 'yes');

  // Next time, Poe hears how it went.
  const recent = await recentForPoe(w.deps);
  assert.deepEqual(recent.map((r) => [r.id, r.outcome]), [[link.body.id, 'posted'], [quote.body.id, 'declined']]);
  assert.deepEqual(recent[0].engagement, { likes: 7, reposts: 1, replies: 2, quotes: 0 });
  assert.equal(recent[1].operatorSaid, "it reads like it's laughing at them");
});

test('a quote idea posts as a quote of that exact post', () => {
  const record = ideaRecord({ text: 'yes!', quote_uri: `at://${QUOTED}/app.bsky.feed.post/3kabc`, quote_cid: 'bafyquoted', mentions: null });
  assert.deepEqual(record.embed, { $type: 'app.bsky.embed.record', record: { uri: `at://${QUOTED}/app.bsky.feed.post/3kabc`, cid: 'bafyquoted' } });
  assert.equal(record.facets, undefined);
});

test('a bare yes after the operator said something else goes to Poe, not to the idea', async () => {
  reset();
  const w = world({ now: Date.parse('2026-12-04T21:05:00Z') });
  const c = conversation(w.deps);
  await tick(w.deps);
  const { wanderId } = w.asks.at(-1);
  const idea = await suggest(wanderId, { text: 'the sky is very mixed today and i love it' }, w.deps);
  await sendIdeas(w.deps);
  await c.say(dm('ooh what are you up to'));
  await c.say(dm('yes'));
  assert.equal(w.created.length, 0);
  assert.equal(getIdea(idea.body.id).status, 'shown');
  // The number still reaches it.
  await c.say(dm(`yes ${idea.body.id}`));
  assert.equal(w.created.length, 1);
});

test('in the DM, Poe can change an idea; the new version shows under its reply and a yes posts it', async () => {
  reset();
  const w = world({ now: Date.parse('2026-12-05T15:30:00Z') });
  const c = conversation(w.deps);
  await tick(w.deps);
  const { wanderId } = w.asks.at(-1);
  const first = await suggest(wanderId, { text: 'a very long thought about the garden and the weather and everything else' }, w.deps);
  await sendIdeas(w.deps);

  const ask = dm(`make #${first.body.id} shorter please`);
  await c.say(ask);
  assert.equal(c.toAgent.at(-1).text, ask.text, 'a change goes to Poe');
  const revised = await handleIdeaCall({ dmId: ask.id, operatorDid: admin,
    freeRangeIdea: { text: 'the garden loves a storm', revises: first.body.id } }, w.deps);
  assert.equal(revised.body.accepted, true);
  await c.reply(ask.id, 'shorter:');
  assert.match(c.sent.at(-1).text, new RegExp(`^shorter:\\n\\nidea #${revised.body.id} \\(a new version of #${first.body.id}\\):\\n\\nthe garden loves a storm`));
  assert.equal(getIdea(first.body.id).status, 'superseded');

  await c.say(dm('yes'));
  assert.equal(w.created.length, 1);
  assert.equal(w.created[0].record.text, 'the garden loves a storm');
  assert.equal(w.created[0].record.embed, undefined);
});

test('"wander" in a DM starts one now; while ideas pile up unanswered, Poe waits', async () => {
  reset();
  const w = world({ now: Date.parse('2026-12-06T03:00:00Z') });
  const c = conversation(w.deps);
  await c.say(dm('wander: what are people building this week?'));
  assert.equal(w.asks.at(-1).guidance, 'what are people building this week?');
  assert.match(c.sent.at(-1).text, /off i go with that in mind/);
  await c.say(dm('wander'));
  assert.match(c.sent.at(-1).text, /already out wandering/);

  const { wanderId } = w.asks.at(-1);
  for (const text of ['one', 'two']) assert.equal((await suggest(wanderId, { text }, w.deps)).body.accepted, true);
  receiveWanderDone({ key: 'done-w', freeRangeDone: { wanderId, text: 'ok' } });
  await sendIdeas(w.deps);
  config.freeRange.maxOpen = 2;
  try {
    await c.say(dm('wander'));
    assert.match(c.sent.at(-1).text, /2 of my ideas waiting on an answer/);
    // A scheduled one is skipped for the same reason, and says so in the log.
    w.now = Date.parse('2026-12-06T15:01:00Z');
    const asks = w.asks.length;
    await tick(w.deps);
    assert.equal(w.asks.length, asks);
    assert.equal(db.prepare(`SELECT status FROM free_range_wander WHERE id = 'fr-2026-12-06T15'`).get().status, 'skipped');
  } finally {
    config.freeRange.maxOpen = 4;
  }

  // Unanswered ideas expire, and Poe hears they went unanswered.
  db.prepare('UPDATE free_range_idea SET created_at = ?').run(new Date(Date.now() - config.freeRange.ideaTtlMs - 60000).toISOString());
  await tick(w.deps);
  assert.deepEqual((await recentForPoe(w.deps)).map((r) => r.outcome), ['expired', 'expired']);
});

test('nothing runs while free range is off, and "wander" is just words', async () => {
  reset();
  config.freeRange.mode = 'off';
  try {
    const w = world();
    const c = conversation(w.deps);
    await tick(w.deps);
    assert.equal(w.asks.length, 0);
    await c.say(dm('wander'));
    assert.equal(c.toAgent.at(-1).text, 'wander');
    assert.equal((await suggest('fr-2026-12-04T15', { text: 'hm' }, w.deps)).status, 503);
  } finally {
    config.freeRange.mode = 'on';
  }
});

test('lessons and style notes kept for every public arena reach free range too, once', () => {
  db.exec(`DELETE FROM db_chores WHERE chore = 'guidance:free-range'`);
  const at = new Date().toISOString();
  const add = (kind, arenas) => Number(db.prepare(`INSERT INTO guidance (kind, text, arenas, added_at, updated_at)
    VALUES (?, ?, ?, ?, ?)`).run(kind, `t-${Math.random()}`, arenas, at, at).lastInsertRowid);
  const everywhere = add('style', 'bluesky,website,weather,dispatch');
  const narrow = add('rule', 'weather');
  widenGuidanceForFreeRange();
  const arenas = (id) => db.prepare('SELECT arenas FROM guidance WHERE id = ?').get(id).arenas;
  assert.equal(arenas(everywhere), 'bluesky,website,weather,dispatch,free-range');
  assert.equal(arenas(narrow), 'weather');
  db.prepare('UPDATE guidance SET arenas = ? WHERE id = ?').run('bluesky,website,weather,dispatch', everywhere);
  widenGuidanceForFreeRange();
  assert.equal(arenas(everywhere), 'bluesky,website,weather,dispatch', 'an operator who narrows it keeps their choice');
});
