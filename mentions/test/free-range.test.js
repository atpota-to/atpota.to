import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import { db } from '../src/db.js';
import { baseline, pollOperatorDms, receiveDraft } from '../src/operator-dm.js';
import {
  dueSlot, emptyReport, freeRangeMode, getIdea, handleIdeaCall, ideaRecord, ideaTextProblem, linkedLine, localInstant, localParts,
  parseIdeaAnswer, parseModeCommand, parseWanderCommand, planWanders, postRef, receiveWanderDone, recentForPoe, sendIdeas,
  siteLinks, siteOpens, switchOnOnce, tick,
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
config.freeRange.tz = 'America/New_York';
config.freeRange.window = { start: 9 * 60, end: 22 * 60 };
config.freeRange.perDay = [1, 3];
config.freeRange.minGapMs = 90 * 60 * 1000;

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

// The sites that answer in these tests. Anything else doesn't, and slow.example throws.
const SITES = ['https://rpg.actor', 'https://witchsky.app', 'https://mu.social', 'https://atproto.com'];

/** Poe's account, the AppView, the web, and the agent, as a free-range tick sees them. */
function world({ now = Date.parse('2026-12-04T15:10:00Z'), agentStatus = 202 } = {}) {
  const w = { asks: [], created: [], dms: [], opened: [], now };
  w.deps = {
    now: () => w.now,
    askAgent: async (body) => { w.asks.push(body); return agentStatus; },
    getPost: async ({ actor, rkey }) => (actor === 'someone.example' || actor === QUOTED
      ? { uri: `at://${QUOTED}/app.bsky.feed.post/${rkey}`, cid: 'bafyquoted', author: 'someone.example', excerpt: 'lexicons are just schemas, right?' }
      : null),
    postCounts: async (uris) => new Map(uris.map((u) => [u, { likes: 7, reposts: 1, replies: 2, quotes: 0 }])),
    pageMeta: async () => ({ title: 'The AT Protocol', description: 'a protocol for social apps' }),
    siteOpens: async (url) => {
      w.opened.push(url);
      if (url === 'https://slow.example') throw new Error('timed out');
      return SITES.includes(url);
    },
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

/** Pin a local day's wander times, so a test knows when Poe goes out. */
function plan(day, times) {
  db.prepare('INSERT OR REPLACE INTO free_range_plan (day, times, created_at) VALUES (?, ?, ?)')
    .run(day, JSON.stringify(times), new Date().toISOString());
}

function reset() {
  db.exec('DELETE FROM free_range_idea; DELETE FROM free_range_wander; DELETE FROM free_range_plan; DELETE FROM free_range_setting;');
  // In New York: 10am and 4pm on the 4th, 10am on the 5th and the 6th.
  plan('2026-12-04', ['2026-12-04T15:00:00.000Z', '2026-12-04T21:00:00.000Z']);
  plan('2026-12-05', ['2026-12-05T15:00:00.000Z']);
  plan('2026-12-06', ['2026-12-06T15:00:00.000Z']);
}

test('an idea fits a post, with no links in its text and at most three tags', () => {
  assert.equal(ideaTextProblem('the firehose is chatty today'), null);
  assert.match(ideaTextProblem(''), /empty/);
  assert.match(ideaTextProblem('a'.repeat(301)), /graphemes/);
  assert.match(ideaTextProblem('look https://atproto.com'), /give it as `link`/);
  assert.match(ideaTextProblem('look github.com/bluesky-social'), /give it as `link`/, 'a link without its scheme is still a link');
  assert.equal(ideaTextProblem('witchsky.app gives a witchy hat'), null, "a site's bare name is fine");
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

test('local time in New York, through daylight saving', () => {
  assert.equal(localInstant('2026-12-04', 9 * 60, 'America/New_York'), Date.parse('2026-12-04T14:00:00Z'));
  assert.equal(localInstant('2026-07-04', 9 * 60, 'America/New_York'), Date.parse('2026-07-04T13:00:00Z'));
  assert.equal(localInstant('2026-12-04', 24 * 60, 'America/New_York'), Date.parse('2026-12-05T05:00:00Z'));
  assert.deepEqual(localParts(Date.parse('2026-12-05T03:30:00Z'), 'America/New_York').day, '2026-12-04');
  assert.equal(localParts(Date.parse('2026-12-05T03:30:00Z'), 'America/New_York').minute, 22 * 60 + 30);
});

test('each day gets its own wander times: a few, inside the window, spread apart, never the same', () => {
  const opts = { tz: 'America/New_York', window: { start: 9 * 60, end: 22 * 60 }, perDay: [1, 3], minGapMs: 90 * 60000 };
  const dayStart = Date.parse('2026-12-04T14:00:00Z');
  const dayEnd = Date.parse('2026-12-05T03:00:00Z');
  const seen = new Set();
  const counts = new Set();
  for (let seed = 1; seed <= 200; seed++) {
    let x = (seed * 104729) % 2147483647;
    const random = () => { x = (x * 16807) % 2147483647; return x / 2147483647; };
    for (let i = 0; i < 3; i++) random();
    const times = planWanders('2026-12-04', 0, opts, random);
    counts.add(times.length);
    assert.ok(times.length >= 1 && times.length <= 3);
    for (const [i, t] of times.entries()) {
      assert.ok(t >= dayStart && t < dayEnd, 'inside 9am to 10pm in New York');
      if (i) assert.ok(t - times[i - 1] >= opts.minGapMs, 'at least the gap apart');
    }
    seen.add(times.join());
  }
  assert.deepEqual([...counts].sort(), [1, 2, 3], 'some days one, some days more');
  assert.ok(seen.size > 190, 'the times change from day to day');

  // A plan made mid-day only looks ahead; one made after the window has nothing left.
  const afternoon = Date.parse('2026-12-04T20:00:00Z');
  assert.ok(planWanders('2026-12-04', afternoon, opts, () => 0.99).every((t) => t >= afternoon));
  assert.deepEqual(planWanders('2026-12-04', dayEnd, opts, () => 0.5), []);
  assert.ok(planWanders('2026-12-04', dayEnd - 60 * 60000, opts, () => 0.99).length <= 1, 'fewer when fewer fit');
});

test('a wander is due in the two hours after its planned time, and a day is planned once', () => {
  reset();
  const deps = { random: () => 0.5 };
  assert.equal(dueSlot(Date.parse('2026-12-04T14:59:00Z'), deps), null);
  assert.equal(dueSlot(Date.parse('2026-12-04T15:00:00Z'), deps).id, 'fr-2026-12-04-w1');
  assert.equal(dueSlot(Date.parse('2026-12-04T16:59:00Z'), deps).id, 'fr-2026-12-04-w1');
  assert.equal(dueSlot(Date.parse('2026-12-04T17:00:00Z'), deps), null);
  assert.equal(dueSlot(Date.parse('2026-12-04T22:00:00Z'), deps).id, 'fr-2026-12-04-w2');
  // Just after midnight in New York, the evening before is still in its grace.
  plan('2026-12-07', ['2026-12-08T04:30:00.000Z']);
  assert.equal(dueSlot(Date.parse('2026-12-08T05:10:00Z'), deps).id, 'fr-2026-12-07-w1');

  // An unplanned day is planned the first time it's looked at, and then kept.
  db.exec(`DELETE FROM free_range_plan WHERE day = '2026-12-09'`);
  assert.equal(dueSlot(Date.parse('2026-12-09T06:00:00Z'), deps), null);
  const first = db.prepare(`SELECT times FROM free_range_plan WHERE day = '2026-12-09'`).get().times;
  dueSlot(Date.parse('2026-12-09T07:00:00Z'), { random: () => 0.1 });
  assert.equal(db.prepare(`SELECT times FROM free_range_plan WHERE day = '2026-12-09'`).get().times, first);
});

test('a wander: Poe looks around, suggests, each idea is DMed, and only a yes posts it', async () => {
  reset();
  const w = world();
  const c = conversation(w.deps);
  await tick(w.deps);
  assert.equal(w.asks.length, 1);
  const wanderId = w.asks[0].wanderId;
  assert.equal(wanderId, 'fr-2026-12-04-w1');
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
  assert.equal((await suggest('fr-2026-01-01-w1', { text: 'hm' }, w.deps)).status, 409, 'only a wander under way');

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

// The wander post from 2026-12-20 that went out with rpg.actor, witchsky.app and mu.social as plain words.
const WANDER_POST = "any atproto app can dress your rpg.actor sprite: it writes a give record and you accept the item. "
  + "witchsky.app gives a witchy hat, mu.social's advent calendar a snow suit. a book app could hand out reading glasses at your 50th book.";

test('REGRESSION 2026-12-20: site names in an idea link to their sites, the operator sees which, and a yes posts them', async () => {
  reset();
  const w = world();
  const c = conversation(w.deps);
  await tick(w.deps);
  const wanderId = w.asks[0].wanderId;

  const res = await suggest(wanderId, { text: WANDER_POST, topic: 'an idea' }, w.deps);
  assert.equal(res.body.accepted, true);
  assert.deepEqual(res.body.links, ['https://rpg.actor', 'https://witchsky.app', 'https://mu.social']);
  assert.deepEqual(w.opened, ['https://rpg.actor', 'https://witchsky.app', 'https://mu.social']);
  assert.equal(res.body.tags, undefined, 'a bare name is a link, never a tag');

  receiveWanderDone({ key: 'done-sites', freeRangeDone: { wanderId, text: 'looked at rpg.actor' } });
  await sendIdeas(w.deps);
  assert.match(w.dms[0].text, /↳ it links rpg\.actor, witchsky\.app and mu\.social to their sites\./);

  await c.say(dm('yes'));
  assert.equal(w.created.length, 1);
  const { record } = w.created[0];
  const slice = (f) => Buffer.from(record.text).subarray(f.index.byteStart, f.index.byteEnd).toString();
  assert.equal(record.text, WANDER_POST, 'the text goes out exactly as shown');
  assert.deepEqual(record.facets.map((f) => [slice(f), f.features[0].$type, f.features[0].uri]), [
    ['rpg.actor', 'app.bsky.richtext.facet#link', 'https://rpg.actor'],
    ['witchsky.app', 'app.bsky.richtext.facet#link', 'https://witchsky.app'],
    ['mu.social', 'app.bsky.richtext.facet#link', 'https://mu.social'],
  ]);
});

test('a name that does not open stays plain text: an NSID, a filename, a site that times out', async () => {
  const w = world();
  const text = 'app.bsky.feed.post on rpg.actor, written in node.js, hosted at slow.example. rpg.actor again';
  assert.deepEqual(await siteLinks(text, w.deps), ['rpg.actor']);
  assert.deepEqual(w.opened, ['https://app.bsky.feed.post', 'https://rpg.actor', 'https://node.js', 'https://slow.example'],
    'each name is opened once');
  assert.deepEqual(await siteLinks('nothing to open here', w.deps), []);
  assert.equal(linkedLine([]), null);
  assert.equal(linkedLine(['rpg.actor']), 'it links rpg.actor to its site.');
});

test('a site is there if it answers, a bot wall included; not found, a server error or a private address is not', async () => {
  // Each URL answers with a status, and a redirect with where it goes.
  const web = (answers) => {
    const asked = [];
    const fetcher = async (url, init) => {
      asked.push(url);
      assert.equal(init.redirect, 'manual', 'redirects are followed by hand, so each hop is checked');
      const [status, location] = answers[url] ?? [599];
      return new Response(null, { status, headers: location ? { location } : {} });
    };
    return { asked, fetcher };
  };
  for (const [status, there] of [[200, true], [204, true], [401, true], [403, true], [429, true],
    [400, false], [404, false], [410, false], [500, false], [503, false]]) {
    const { fetcher } = web({ 'https://rpg.actor': [status] });
    assert.equal(await siteOpens('https://rpg.actor', { fetcher }), there, `HTTP ${status}`);
  }

  const hops = web({ 'https://mu.social': [301, 'https://www.mu.social/'], 'https://www.mu.social/': [200] });
  assert.equal(await siteOpens('https://mu.social', { fetcher: hops.fetcher }), true);
  assert.deepEqual(hops.asked, ['https://mu.social', 'https://www.mu.social/']);

  const inward = web({ 'https://sneaky.example': [302, 'http://localhost/admin'] });
  assert.equal(await siteOpens('https://sneaky.example', { fetcher: inward.fetcher }), false);
  assert.deepEqual(inward.asked, ['https://sneaky.example'], 'never follows a redirect to a private address');

  const loop = web({ 'https://a.example': [302, 'https://b.example/'], 'https://b.example/': [302, 'https://a.example/'],
    'https://a.example/': [302, 'https://b.example/'] });
  assert.equal(await siteOpens('https://a.example', { fetcher: loop.fetcher }), false);
  assert.equal(loop.asked.length, 4, 'three redirects at most');
});

test('a tag and a site link in one idea post together, in order, and only the ones the operator saw', () => {
  const text = '\u{1F954} thanks @witchsky.app, and look at rpg.actor and mu.social';
  const record = ideaRecord({
    text, mentions: JSON.stringify([{ handle: 'witchsky.app', did: 'did:plc:witchsky' }]), site_links: JSON.stringify(['rpg.actor']),
  });
  const slice = (f) => Buffer.from(text).subarray(f.index.byteStart, f.index.byteEnd).toString();
  assert.deepEqual(record.facets.map((f) => [slice(f), f.features[0].did ?? f.features[0].uri]), [
    ['@witchsky.app', 'did:plc:witchsky'],
    ['rpg.actor', 'https://rpg.actor'],
  ]);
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
    assert.equal(db.prepare(`SELECT status FROM free_range_wander WHERE id = 'fr-2026-12-06-w1'`).get().status, 'skipped');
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
    assert.equal((await suggest('fr-2026-12-04-w1', { text: 'hm' }, w.deps)).status, 503);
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

test('a wander with nothing to show says so in one DM; one with ideas just sends the ideas', async () => {
  reset();
  const w = world();
  await tick(w.deps);
  const { wanderId } = w.asks.at(-1);
  receiveWanderDone({ key: 'done-empty', freeRangeDone: { wanderId, text: 'read the lexicon movers and some feeds; nothing grabbed me' } });
  await tick(w.deps);
  assert.equal(w.dms.length, 1);
  assert.equal(w.dms[0].text, 'back from a wander. nothing i wanted to post this time.\n\nmy notes: read the lexicon movers and some feeds; nothing grabbed me');
  await tick(w.deps);
  assert.equal(w.dms.length, 1, 'once');
  receiveWanderDone({ key: 'done-empty', freeRangeDone: { wanderId, text: 'again' } });
  await tick(w.deps);
  assert.equal(w.dms.length, 1, 'a repeated delivery sends nothing');

  // The 4pm one comes back with an idea: the idea is the DM, and there's no report.
  w.now = Date.parse('2026-12-04T21:05:00Z');
  await tick(w.deps);
  const second = w.asks.at(-1).wanderId;
  assert.equal(second, 'fr-2026-12-04-w2');
  await suggest(second, { text: 'a thought' }, w.deps);
  receiveWanderDone({ key: 'done-full', freeRangeDone: { wanderId: second, text: 'ok' } });
  await tick(w.deps);
  assert.equal(w.dms.length, 2);
  assert.match(w.dms[1].text, /a thought/);
  assert.doesNotMatch(w.dms[1].text, /back from a wander/);
  assert.equal(emptyReport(''), 'back from a wander. nothing i wanted to post this time.');
});

test('a wander that runs out of time, or never gets going, says so too', async () => {
  reset();
  const w = world();
  await tick(w.deps);
  // asked_at is wall-clock time, as the timeout compares it in production.
  db.prepare(`UPDATE free_range_wander SET asked_at = ? WHERE id = 'fr-2026-12-04-w1'`)
    .run(new Date(Date.now() - config.freeRange.turnTimeoutMs - 60000).toISOString());
  w.now = Date.now();
  await tick(w.deps);
  assert.equal(w.dms.at(-1).text, 'i went for a wander but ran out of time before i found anything to post.');

  reset();
  const down = world({ agentStatus: 500 });
  for (let i = 0; i < 4; i++) await tick(down.deps);
  assert.equal(db.prepare(`SELECT status FROM free_range_wander WHERE id = 'fr-2026-12-04-w1'`).get().status, 'failed');
  assert.equal(down.dms.length, 1);
  assert.match(down.dms[0].text, /couldn't get going/);
});

test('a bare yes after an empty-wander DM goes to Poe, not to an older idea', async () => {
  reset();
  const w = world();
  const c = conversation(w.deps);
  await tick(w.deps);
  const first = w.asks.at(-1).wanderId;
  const idea = await suggest(first, { text: 'an older thought' }, w.deps);
  receiveWanderDone({ key: 'done-a', freeRangeDone: { wanderId: first, text: 'ok' } });
  await tick(w.deps);
  w.now = Date.parse('2026-12-04T21:05:00Z');
  await tick(w.deps);
  receiveWanderDone({ key: 'done-b', freeRangeDone: { wanderId: w.asks.at(-1).wanderId, text: 'nothing' } });
  await new Promise((resolve) => setTimeout(resolve, 5));
  await tick(w.deps);
  assert.match(w.dms.at(-1).text, /back from a wander/);
  await new Promise((resolve) => setTimeout(resolve, 5));
  await c.say(dm('yes'));
  assert.equal(w.created.length, 0);
  assert.equal(getIdea(idea.body.id).status, 'shown');
  assert.equal(c.toAgent.at(-1).text, 'yes');
});

test('an idea whose DM may not have gone out expires, and stops holding a place', async () => {
  reset();
  const w = world();
  await tick(w.deps);
  const { wanderId } = w.asks.at(-1);
  const idea = await suggest(wanderId, { text: 'a thought' }, w.deps);
  receiveWanderDone({ key: 'done-s', freeRangeDone: { wanderId, text: 'ok' } });
  const broken = { ...w.deps, sendDmMessage: async () => { throw new Error('socket hang up'); } };
  await sendIdeas(broken);
  assert.equal(getIdea(idea.body.id).status, 'sending');
  await tick(w.deps);
  assert.equal(getIdea(idea.body.id).status, 'sending', 'never sent twice');
  db.prepare('UPDATE free_range_idea SET created_at = ? WHERE id = ?')
    .run(new Date(Date.now() - config.freeRange.ideaTtlMs - 60000).toISOString(), idea.body.id);
  await tick(w.deps);
  assert.equal(getIdea(idea.body.id).status, 'expired');
});

test('"free range on", "ask", "off" and "status" in a DM; FREE_RANGE=off in .env wins', async () => {
  reset();
  assert.deepEqual(parseModeCommand('free range on'), { mode: 'on' });
  assert.deepEqual(parseModeCommand('Free-range ASK.'), { mode: 'ask' });
  assert.deepEqual(parseModeCommand('free range status?'), { mode: 'status' });
  assert.equal(parseModeCommand('free range: look at games'), null);
  assert.deepEqual(parseWanderCommand('free range: look at games'), { guidance: 'look at games' });

  const w = world();
  const c = conversation(w.deps);
  await c.say(dm('free range ask'));
  assert.match(c.sent.at(-1).text, /^ok, free range is ask: i'll only wander when you DM me "wander"/);
  assert.equal(freeRangeMode(), 'ask');
  await tick(w.deps);
  assert.equal(w.asks.length, 0, 'no scheduled wander in ask');

  await c.say(dm('free range on'));
  assert.equal(freeRangeMode(), 'on');
  await c.say(dm('free range status'));
  assert.match(c.sent.at(-1).text, /^free range is on: .* 2 more wanders planned today\./);
  await tick(w.deps);
  assert.equal(w.asks.length, 1);

  await c.say(dm('free range off'));
  assert.equal(freeRangeMode(), 'off');
  await c.say(dm('wander'));
  assert.equal(c.toAgent.at(-1).text, 'wander', 'off: "wander" is words again');

  config.freeRange.mode = 'off';
  try {
    db.exec('DELETE FROM free_range_setting');
    await c.say(dm('free range on'));
    assert.equal(c.toAgent.at(-1).text, 'free range on', 'no DM can switch on what .env switched off');
    assert.equal(freeRangeMode(), 'off');
  } finally {
    config.freeRange.mode = 'on';
  }
});

test('switched on once at deploy when .env says ask, and never over an operator\'s own choice', () => {
  db.exec(`DELETE FROM free_range_setting; DELETE FROM db_chores WHERE chore = 'free-range:switch-on'`);
  config.freeRange.mode = 'ask';
  try {
    assert.equal(freeRangeMode(), 'ask');
    assert.equal(switchOnOnce(), true);
    assert.equal(freeRangeMode(), 'on');
    db.exec(`UPDATE free_range_setting SET value = 'ask'`);
    assert.equal(switchOnOnce(), false, 'once');
    assert.equal(freeRangeMode(), 'ask');

    db.exec(`DELETE FROM db_chores WHERE chore = 'free-range:switch-on'`);
    assert.equal(switchOnOnce(), false, 'an operator already chose');
    assert.equal(freeRangeMode(), 'ask');
  } finally {
    config.freeRange.mode = 'on';
    db.exec('DELETE FROM free_range_setting');
  }
});
