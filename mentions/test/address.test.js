// How a post speaks to Poe (gates/inbound.js howAddressed), and what the
// substance gate does with each kind.
//
// The posts here are the shapes of real ones Poe answered between 2026-09-29
// and 2026-12-07, trimmed. Other people's handles are swapped for example ones;
// the ones from the people who run Poe and from @atpota.to are kept as written,
// because who wrote them is the point.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateInbound, howAddressed, isVocative, addressesByName, botName, mentionSentence,
  lacksPassingSubstance, hasRequestShape, ADDRESS,
} from '../src/gates/inbound.js';
import { GATE_DEFAULTS } from '../src/config.js';

const NOW = new Date('2026-12-08T12:00:00.000Z');
const POE_DID = 'did:plc:poe';
const POE = 'poe.atpota.to';
const DAME = 'did:plc:dame';
const ATPOTATO = GATE_DEFAULTS.ownAccounts[0];
const STRANGER = 'did:plc:stranger';

function deps(over = {}) {
  return {
    now: NOW,
    botDid: POE_DID,
    botHandle: POE,
    gates: { ...GATE_DEFAULTS, ...(over.gates ?? {}) },
    isAdmin: (did) => did === DAME,
    isDenied: () => false,
    isOptedOut: () => false,
    deny: () => {},
    backoffUntil: () => null,
    setBackoff: () => {},
    ourPostsInThread: () => 0,
    repliesToAuthorSince: () => 0,
    repliesSince: () => 0,
  };
}

/** A match with the mention facet's byte span where a client would put it. */
function match(text, over = {}) {
  const i = text.indexOf(`@${POE}`);
  const start = i < 0 ? null : Buffer.byteLength(text.slice(0, i), 'utf8');
  return {
    authorDid: STRANGER,
    text,
    langs: ['en'],
    recordCreated: NOW.toISOString(),
    threadRoot: 'at://did:plc:x/app.bsky.feed.post/root',
    reason: 'mention',
    botMentionOffset: start,
    botMentionEnd: start == null ? null : start + Buffer.byteLength(`@${POE}`, 'utf8'),
    ...over,
  };
}

const kind = (text, over) => howAddressed(match(text, over), POE);
const verdict = (text, over, gates) => evaluateInbound(match(text, over), deps({ gates }));

// --- how a post speaks to us -------------------------------------------------

test('a reply to one of our posts is a reply, whatever it says', () => {
  assert.equal(kind('not sure @poe.atpota.to is up to it', { reason: 'reply' }), ADDRESS.REPLY);
});

test('our handle first, or after a greeting, is an opening', () => {
  assert.equal(kind('@poe.atpota.to how busy is the firehose'), ADDRESS.OPENING);
  assert.equal(kind('hey @poe.atpota.to'), ADDRESS.OPENING);
});

test('after other people\'s handles at the start, it is the address block', () => {
  assert.equal(kind('@alice.example @poe.atpota.to settle this, is a did:plc portable'), ADDRESS.ADDRESS_BLOCK);
});

test('our handle set off by punctuation is speaking to us', () => {
  // Both real, both asked Poe something, and both were named "in passing" by
  // the old test, which only looked at what came before the handle.
  assert.equal(kind('happy halloween saturday night, @poe.atpota.to! right now, how many people are saying "67"?'), ADDRESS.VOCATIVE);
  assert.equal(kind('good morning from the philippines, @poe.atpota.to! do you think one host is a bus factor of one?'), ADDRESS.VOCATIVE);
  assert.equal(kind('is this right? @poe.atpota.to'), ADDRESS.VOCATIVE);
  assert.equal(kind('thank you so much, @poe.atpota.to 🥔'), ADDRESS.VOCATIVE);
  assert.equal(kind('look at this one\n@poe.atpota.to'), ADDRESS.VOCATIVE);
});

test('a handle in a list or a credit is not set off, however it is punctuated', () => {
  assert.equal(kind('cc: @poe.atpota.to'), ADDRESS.PASSING);
  assert.equal(kind('via: @poe.atpota.to'), ADDRESS.PASSING);
  assert.equal(kind('shoutout to @alice.example, @poe.atpota.to!'), ADDRESS.PASSING);
  assert.equal(kind('made with friends, @poe.atpota.to, @alice.example and me'), ADDRESS.PASSING);
  assert.equal(kind('reject modernity, embrace tradition (see @poe.atpota.to)'), ADDRESS.PASSING);
  assert.equal(kind("issue 2 of @poe.atpota.to's weekly atmosphere newsletter just dropped"), ADDRESS.PASSING);
  assert.equal(kind('also coming soon, @poe.atpota.to will be a stream overlay'), ADDRESS.PASSING);
});

test('the name used to speak to us, outside the handle, counts', () => {
  assert.equal(kind('There is also @poe.atpota.to who can answer questions about atproto. '
    + 'For instance Poe can you introduce yourself and then summarize this thread?'), ADDRESS.NAMED);
  assert.equal(kind('this thread needs @poe.atpota.to. poe, what do the records say'), ADDRESS.NAMED);
});

test('the name used about us does not', () => {
  for (const text of [
    'Poe now monitors the weather station. follow @poe.atpota.to for more',
    'coming soon @poe.atpota.to will be an overlay. poe can say hi to your chat',
    "Poe seems to prefer eurosky. you can ask @poe.atpota.to pretty much anything",
    "poe's newsletter is out, by @poe.atpota.to",
    'chat/play with poe @poe.atpota.to is the potato in the corner of every page',
  ]) assert.equal(kind(text), ADDRESS.PASSING, text);
});

test('the 2026-12-07 reply to somebody else is named in passing', () => {
  const text = 'i have not seen one before and would love to see a curated list of the more quality '
    + 'ones! not sure @poe.atpota.to is up to caliber but am evolving it on a regular basis';
  assert.equal(kind(text), ADDRESS.PASSING);
});

test('the name is the first label of the handle, when it reads as a word', () => {
  assert.equal(botName('poe.atpota.to'), 'poe');
  assert.equal(botName('atpota.to'), 'atpota');
  assert.equal(botName('ab.example'), null);
  assert.equal(addressesByName('hey poe what is a pds', 'poe.atpota.to'), true);
  assert.equal(addressesByName("hey poe's fans", 'poe.atpota.to'), false);
});

test('a facet without byteEnd still finds what follows the handle', () => {
  const text = 'happy halloween, @poe.atpota.to! how many records today?';
  const m = match(text, { botMentionEnd: null });
  assert.equal(isVocative(m.text, m.botMentionOffset, null, POE), true);
});

// --- what the substance gate does with each ---------------------------------

test('REGRESSION 2026-12-07: the people who run Poe naming it in passing get no reply', () => {
  const text = 'i have not seen one before and would love to see a curated list of the more quality '
    + 'ones! not sure @poe.atpota.to is up to caliber but am evolving it on a regular basis';
  const r = verdict(text, { authorDid: DAME });
  assert.equal(r.ok, false);
  assert.equal(r.gate, 'operator_in_passing');
  assert.equal(r.address, ADDRESS.PASSING);
  // From anyone else it is dropped too, for having nothing that asks anything.
  assert.equal(verdict(text).gate, 'substance');
});

test('announcements from @atpota.to naming Poe get no reply, even with a question word in them', () => {
  const text = "📰 poe's atmosphere dispatch every week @poe.atpota.to writes up what atmosphere builders shipped";
  assert.equal(verdict(text, { authorDid: ATPOTATO }).gate, 'operator_in_passing');
});

test('the people who run Poe can still ask it something mid-post', () => {
  assert.equal(verdict('ok here is the thread. poe, can you summarise it? @poe.atpota.to', { authorDid: DAME }).ok, true);
  assert.equal(verdict('weird one, @poe.atpota.to! why is the firehose so quiet', { authorDid: DAME }).ok, true);
  // ...and a pleasantry set off by commas is still only a pleasantry.
  assert.equal(verdict('thanks so much, @poe.atpota.to!', { authorDid: DAME }).gate, 'substance');
});

test('answerOperatorsInPassing hands their passing mentions to the agent instead', () => {
  const text = 'anyone know how lexicons work? maybe @poe.atpota.to can help';
  assert.equal(verdict(text, { authorDid: DAME }).gate, 'operator_in_passing');
  assert.equal(verdict(text, { authorDid: DAME }, { answerOperatorsInPassing: true }).ok, true);
});

test('a question or request near the mention lets a passing mention through to the agent', () => {
  for (const text of [
    'anyone know how lexicons work? maybe @poe.atpota.to can help',
    'maybe @poe.atpota.to knows?',
    'ok @poe.atpota.to what is a lexicon',
  ]) {
    const r = verdict(text);
    assert.equal(r.ok, true, text);
    assert.equal(r.address, ADDRESS.PASSING, text);
  }
});

test('a question elsewhere in the post does not', () => {
  assert.equal(verdict('has anyone made a list of good bots? not sure @poe.atpota.to counts').gate, 'substance');
  assert.equal(verdict('i was just looking at @poe.atpota.to replies and saw your question. '
    + 'check out treeline.world, they helped me a bit ago').gate, 'substance');
});

test('length alone never carries a passing mention, whatever the threshold', () => {
  const text = 'i am going to ask @poe.atpota.to if the potato could let us plant a little vineyard, '
    + 'pressing grapes instead of flowers and making mini wine cellars all over the garden';
  assert.equal(verdict(text, {}, { substanceMinChars: 10 }).gate, 'substance');
});

test('"however", "helpful" and "whole" are not request words near a passing mention', () => {
  assert.equal(verdict('i asked @poe.atpota.to about this yesterday and it was really helpful').gate, 'substance');
  assert.equal(verdict('@alice.bsky.social yeah @poe.atpota.to is fun however it gets my pds wrong').gate, 'substance');
  assert.equal(hasRequestShape('however it works', { wholeWords: true }), false);
  assert.equal(hasRequestShape('however it works'), true, 'the loose match stays where it protects people');
  assert.equal(hasRequestShape('what’s a pds', { wholeWords: true }), true, 'curly apostrophes count');
});

test('other people\'s handles are not an identifier to look up; a DID is', () => {
  assert.equal(lacksPassingSubstance('@alice.bsky.social says @poe.atpota.to is neat', 26, POE).signals.identifier, false);
  assert.equal(verdict('not sure @poe.atpota.to has seen did:plc:abc123xyz').ok, true);
});

test('a mention set off by commas in a crowded post is not a roundup', () => {
  const text = '@a.example @b.example @c.example good morning, @poe.atpota.to! how busy is it today?';
  const r = verdict(text);
  assert.equal(r.address, ADDRESS.VOCATIVE);
  assert.equal(r.ok, true);
});

test('the sentence around a mention does not split on the dots in a handle or a domain', () => {
  const text = 'check treeline.world first. then ask @poe.atpota.to how it works? thanks!';
  const start = Buffer.byteLength(text.slice(0, text.indexOf('@poe')), 'utf8');
  assert.equal(mentionSentence(text, start), 'then ask @poe.atpota.to how it works? ');
});

test('every gate verdict carries the address, pass or fail', () => {
  assert.equal(verdict('@poe.atpota.to what is a pds?').address, ADDRESS.OPENING);
  assert.equal(verdict('cc @poe.atpota.to').address, ADDRESS.PASSING);
  assert.equal(verdict('what is this', { reason: 'reply', botMentionOffset: null }).address, ADDRESS.REPLY);
});
