// gates/inbound.js
// Every decision about whether to reply, as plain conditionals.
//
// The inbound surface is a public text field. A prompt rule is a request; a
// conditional here is a guarantee. Nothing in this file consults a model, and
// nothing a post says about itself changes the order these run in.
//
// All state comes in through `deps` so the whole file is unit-testable with no
// database and no network.

import { detectHandles } from '../richtext.js';

const STOP_PHRASES = [
  'forget me',
  'stop replying',
  'stop tagging me',
  'leave me alone',
  'unsubscribe',
  'opt out',
  'opt-out',
  'do not reply',
  "don't reply",
  'dont reply',
  'shut up',
  'stop',
];

// "forget me" additionally wipes the agent's memory for that DID, once memory
// ships. It is flagged separately so the caller can act on it.
const FORGET_PHRASE = 'forget me';

// How someone who opted out undoes it. The acknowledgment to an opt-out tells
// them to say "poe come back"; the others are what people say instead.
const COME_BACK = /^(?:poe[,!]?\s+)?(?:please\s+)?(?:come back|opt (?:back )?in|opt-in|you can (?:reply|answer|talk to me) again|(?:start|keep) (?:replying|answering)(?: again)?|unblock me|i'?m back)(?:\s+(?:now|please))?(?:,?\s*poe)?[\s.!~]*[\p{S}\p{P}\s]*$/iu;
const COME_BACK_MAX_CHARS = 60;

/**
 * Whether a post asks the potato to come back after an opt-out: one of the
 * phrases above, as essentially the whole message, the handles taken out.
 */
export function comeBackPhrase(text, handle) {
  const t = stripBotHandle(text ?? '', handle)
    .replace(/(^|\s)@[a-z0-9.-]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length > 0 && t.length <= COME_BACK_MAX_CHARS && COME_BACK.test(t);
}

// Tokens that make a post a recognisable request even without a question mark.
const REQUEST_WORDS = [
  'how', 'what', 'why', 'when', 'where', 'who', 'which', 'whats', "what's", 'whos', 'hows',
  'explain', 'help', 'show', 'tell', 'teach', 'describe', 'define', 'compare',
  'can you', 'could you', 'would you', 'do you', 'does', 'is there', 'are there',
  'difference', 'meaning', 'means', 'wondering', 'curious', 'confused',
  'anyone know', 'any idea', 'eli5', 'tldr', 'tl;dr',
];

/** Text with our own @handle removed, so the mention itself is not "substance". */
export function stripBotHandle(text, handle) {
  if (!handle) return text;
  const esc = handle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(`@${esc}\\b`, 'gi'), ' ').trim();
}

/**
 * Is our mention part of the block of handles a post opens with, rather than a
 * name dropped mid-sentence?
 *
 * Bluesky's composer prefills every thread participant's handle at the start of
 * a reply, so a question asked of us in a busy thread arrives as
 * "@b.social @c.social @d.social @atpota.to how does X work?" -- four handles,
 * and every one of them before ours is part of the address, not a crowd.
 * A roundup instead reads "featuring: @a, @b, ... @atpota.to and @c", where the
 * text before us contains real words.
 *
 * `offset` is a UTF-8 byte offset (facet indices are bytes, not string indices).
 */
export function isAddressedTo(text, offset) {
  if (typeof offset !== 'number' || offset <= 0) return offset === 0;
  const prefix = Buffer.from(text, 'utf8').subarray(0, offset).toString('utf8');
  const residue = prefix
    .replace(/@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+/gi, ' ')
    .replace(/[\s,/&+|·—–-]+/g, '')
    .trim();
  return residue === '';
}

/** Does the text carry something that looks like an atproto identifier? */
export function hasIdentifier(text) {
  return (
    /at:\/\/\S+/i.test(text) ||                       // at:// URI
    /did:[a-z0-9]+:\S+/i.test(text) ||                 // DID
    /\b[a-z0-9-]+(\.[a-z0-9-]+){2,}\b/i.test(text) ||  // NSID or a handle
    /https?:\/\/\S+/i.test(text) ||                    // a URL to ask about
    /\bbsky\.app\/profile\//i.test(text)
  );
}

export function hasQuestionMark(text) {
  return /[?？]/.test(text);
}

/**
 * Does the text contain a request word?
 *
 * By default a word also matches as the start of a longer one, so "how" is in
 * "however", "help" in "helpful" and "who" in "whole". That looseness is right
 * where it is used to protect someone (stopPhrase: "how do I opt out" must not
 * opt anyone out) and wrong where it decides that a post named in passing is
 * asking us something, so `wholeWords` turns it off.
 */
export function hasRequestShape(text, { wholeWords = false } = {}) {
  const t = ` ${text.toLowerCase().replace(/[‘’]/g, "'").replace(/[^\p{L}\p{N}'; ]+/gu, ' ').replace(/\s+/g, ' ')} `;
  return REQUEST_WORDS.some((w) => t.includes(` ${w} `) || (!wholeWords && t.includes(` ${w}`)));
}

/**
 * The stop phrase in this text, if any.
 *
 * A denylisting here is permanent and has no appeal flow in v1, so a false
 * positive silently and forever stops answering somebody who was asking a
 * question. Several of these phrases are also perfectly ordinary things to ask
 * an atproto bot about -- "how do I opt out of the firehose?", "how do I make
 * the PDS forget me?", "does the error go away?" -- so a phrase match alone is
 * not enough. An opt-out has to look like a demand rather than a question:
 *
 *   - our own @handle is stripped first, so a reply that opens with it counts
 *     the same as one that does not
 *   - a question mark means it is a question about the idea, not a demand
 *   - a request word ("how", "what", "can you") means the same
 *   - real opt-outs are terse; a long post that happens to contain the words is
 *     far more likely to be prose
 *   - the bare word "stop" only counts when it is essentially the whole message
 *
 * Under-honouring an opt-out is the worse failure of the two, so the explicit
 * phrases stay generous. The rate limits and the thread-depth cap already stop
 * the pestering that an opt-out is usually a reaction to.
 */
const OPT_OUT_MAX_CHARS = 80;

export function stopPhrase(text, handle) {
  const stripped = stripBotHandle(text ?? '', handle)
    .replace(/(^|\s)@[a-z0-9.-]+/gi, ' ')     // other handles too: replies often open with several
    .replace(/\s+/g, ' ')
    .trim();
  const t = stripped.toLowerCase();

  if (!t) return null;
  if (/[?？]/.test(t)) return null;            // a question is a question
  if (t.length > OPT_OUT_MAX_CHARS) return null;
  if (hasRequestShape(t)) return null;         // "how do I opt out of ..."

  for (const p of STOP_PHRASES) {
    if (p === 'stop') continue;
    if (t.includes(p)) return p;
  }
  // The bare word, only when it is the whole message.
  if (/^(please\s+)?stop(\s+(it|now|please))?[.!\s]*$/.test(t)) return 'stop';
  return null;
}

/**
 * The substance gate. The brief's rule is a conjunction: drop only when the
 * post has no question mark AND no identifier AND no recognisable request AND
 * is short. Any one of those signals is enough to let it through.
 *
 * This is the gate that decides whether people mute the bot. A bare mention
 * inside a conversation between two other people is not addressed to us.
 */
export function lacksSubstance(text, handle, minChars) {
  const body = stripBotHandle(text, handle);
  const signals = {
    question: hasQuestionMark(body),
    identifier: hasIdentifier(body),
    request: hasRequestShape(body),
    // minChars null disables the length catch-all entirely, which is the
    // measured-correct setting for this account: see the note in config.js.
    long: minChars != null && body.length >= minChars,
  };
  const any = signals.question || signals.identifier || signals.request || signals.long;
  return { lacks: !any, signals, body };
}

// Words a post can be made entirely of and still want no answer: thanks,
// laughter, praise, goodbyes, and the filler that rides along with them.
// Deliberately missing: yes, no, ok, sure, please. The potato asks people
// things, and those words are how they answer.
const PLEASANTRY_WORDS = new Set([
  'thanks', 'thank', 'thankyou', 'thx', 'ty', 'tysm', 'tyvm', 'cheers', 'appreciate', 'appreciated',
  'lol', 'lmao', 'lmfao', 'rofl', 'haha', 'hahaha', 'ha', 'hah', 'heh', 'hehe',
  'cool', 'nice', 'neat', 'sweet', 'great', 'awesome', 'amazing', 'perfect', 'wonderful', 'lovely',
  'brilliant', 'excellent', 'fantastic', 'incredible', 'helpful', 'useful', 'interesting', 'fun',
  'cute', 'adorable', 'wow', 'woah', 'whoa', 'love', 'loved', 'legend', 'best', 'yay', 'good',
  'bye', 'goodbye', 'goodnight', 'night', 'cya',
  'you', "you're", 'youre', 'u', 'it', "it's", 'its', 'this', 'that', "that's", 'thats',
  'is', 'was', 'are', 'the', 'a', 'so', 'much', 'very', 'really', 'super', 'lot', 'lots',
  'oh', 'ah', 'aw', 'aww', 'omg', 'just', 'too', 'one', 'again', 'little', 'lil',
  'bot', 'potato', 'poe', 'buddy', 'friend', 'pal',
]);

// Words that can come before our handle without making it a mention in
// passing: "hey @poe.atpota.to", "good morning @poe.atpota.to".
const GREETING_WORDS = new Set([
  'hi', 'hey', 'hello', 'hiya', 'heya', 'howdy', 'yo', 'oi', 'ahoy', 'there', 'dear',
  'good', 'morning', 'afternoon', 'evening', 'gm',
]);

/**
 * Does the post open by speaking to us: our handle first, or after nothing but
 * a greeting?
 *
 * Stricter than isAddressedTo, which also accepts other handles ahead of ours.
 * A reply among several people can begin with all of their handles, and there
 * ours is not the one being spoken to; first in line, it is. The one case where
 * a client would put our handle first unprompted is a reply to our own post,
 * which the reply path already covers.
 *
 * `offset` is a UTF-8 byte offset (facet indices are bytes, not string indices).
 */
export function opensWithUs(text, offset) {
  if (typeof offset !== 'number' || offset < 0) return false;
  const prefix = Buffer.from(text ?? '', 'utf8').subarray(0, offset).toString('utf8');
  const words = prefix.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
  return words.every((w) => GREETING_WORDS.has(w));
}

// --- How a post speaks to us -------------------------------------------------
//
// A mention is not one thing. Over Poe's public replies from 2026-09-29 to
// 2026-12-07, of 124 posts it answered, 91 replied to it, 17 opened with its
// handle and 16 named it mid-sentence. Ten of those sixteen came from the
// people who run it or from @atpota.to, announcing something ("issue 2 of
// @poe.atpota.to's weekly atmosphere newsletter just dropped"), and on
// 2026-12-07 a reply to somebody else ("not sure @poe.atpota.to is up to
// caliber") had Poe pitching itself into their conversation. Three of the
// sixteen asked Poe anything, and two of those three set the handle off with
// commas: "happy halloween Saturday night, @poe.atpota.to! right now, how many…"
//
// Every one of the sixteen passed the substance gate on length alone. So how a
// post speaks to us is worked out here, in code, from the signed record. The
// substance gate uses it, and the agent is told it, so the judgment it makes on
// top of these gates starts from the same facts.

export const ADDRESS = Object.freeze({
  REPLY: 'reply',                 // a reply to one of our posts
  OPENING: 'opening',             // our handle first, or after nothing but a greeting
  VOCATIVE: 'vocative',           // our handle set off on its own: "happy halloween, @poe.atpota.to!"
  NAMED: 'named',                 // handle in passing, but our name speaks to us: "Poe can you…"
  ADDRESS_BLOCK: 'address_block', // in the run of handles a reply opens with, after other people's
  PASSING: 'passing',             // named mid-sentence: talked about, not to
});
export const ADDRESS_KINDS = Object.values(ADDRESS);

// Global, for replace(); HANDLE_AT_END is for testing one word, without the
// lastIndex state a global regex carries between test() calls.
const HANDLE_RE = /@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+/gi;
const HANDLE_AT_END = /@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

/** The text before and after our mention, from the facet's byte span. */
function aroundMention(text, start, end, handle) {
  const bytes = Buffer.from(text ?? '', 'utf8');
  const before = bytes.subarray(0, start).toString('utf8');
  let after;
  if (typeof end === 'number' && end > start) {
    after = bytes.subarray(end).toString('utf8');
  } else {
    // No byteEnd (a test, or a malformed facet): take the handle off the front.
    const rest = bytes.subarray(start).toString('utf8');
    const esc = String(handle ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const own = esc ? new RegExp(`^@${esc}(?![a-z0-9-])`, 'i').exec(rest) : null;
    const any = /^@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*/i.exec(rest);
    after = rest.slice((own ?? any)?.[0].length ?? 0);
  }
  return { before, after };
}

// Words that put a handle in a list or a credit rather than speak to it, when
// they come right before the punctuation: "cc: @poe.atpota.to", "via: @…".
const NOT_VOCATIVE_LEADS = new Set(['cc', 'fyi', 'via', 'ht', 'h/t', 'see', 'ft', 'feat', 'featuring', 'by', 'from', 'with', 'and', 'or']);

/**
 * Is our handle set off on its own, the way a name is when someone speaks to
 * you mid-post? "happy halloween Saturday night, @poe.atpota.to! right now…",
 * "good morning from the Philippines, @poe.atpota.to!", "is this right?
 * @poe.atpota.to". Before it: punctuation. After it: punctuation or the end of
 * the post, with nothing but emoji in between. Not when it sits in a list of
 * handles, and not after "cc:" or "via:".
 */
export function isVocative(text, start, end, handle) {
  if (typeof start !== 'number' || start <= 0) return false;
  const { before, after } = aroundMention(text, start, end, handle);
  const lead = before.replace(/[ \t]+$/, '');   // spaces only: a line break counts as punctuation
  if (!/[,;:!?.\n—–]$/.test(lead)) return false;
  const beforePunct = lead.replace(/[,;:!?.\n—–\s]+$/, '');
  if (HANDLE_AT_END.test(beforePunct)) return false;   // "@a, @poe.atpota.to!" is a list
  const lastWord = (beforePunct.toLowerCase().match(/[\p{L}\p{N}/]+$/u) ?? [''])[0];
  if (NOT_VOCATIVE_LEADS.has(lastWord)) return false;
  // Up to the next punctuation, or the end: no words, and no further handle
  // right after it ("@a, @poe.atpota.to, @b" is a list).
  const m = /^([^,;:!?.\n]*)([,;:!?.\n]|$)/.exec(after);
  if (!m || /[\p{L}\p{N}@']/u.test(m[1])) return false;
  const next = after.slice(m[0].length).trimStart();
  return !next.startsWith('@');
}

/** The name the account goes by in prose: the first label of its handle ("poe"). */
export function botName(handle) {
  const first = String(handle ?? '').toLowerCase().split('.')[0];
  return /^[a-z][a-z0-9-]{2,}$/.test(first) ? first : null;
}

/**
 * Does the post speak to us by name, outside the handle? "There is also
 * @poe.atpota.to who can answer questions… For instance Poe can you introduce
 * yourself?" names the handle in passing and then turns to it. Strict on
 * purpose: "Poe now monitors…", "poe can say hi to your chat" and "poe's
 * newsletter" are about us, and none of them match.
 */
export function addressesByName(text, handle) {
  const name = botName(handle);
  if (!name) return false;
  const n = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const t = String(text ?? '').replace(/[‘’]/g, "'").replace(HANDLE_RE, ' ');
  const greet = '(?:hey|hi|hello|hiya|heya|yo|oi|ok|okay|so|thanks|thank you|ty)';
  const patterns = [
    // "Poe, what's…", "ok poe: summarise this" at the start of a sentence.
    new RegExp(`(?:^|[.!?\\n]\\s*)(?:${greet}[,!]?\\s+)?${n}\\s*[,:]\\s*\\S`, 'i'),
    // "Poe can you…", "poe, would you…" anywhere.
    new RegExp(`\\b${n},?\\s+(?:can|could|would|will|do|did) you\\b`, 'i'),
    // "hey poe", "thanks poe", not "hey poe's fans".
    new RegExp(`\\b${greet}[,!]?\\s+${n}\\b(?!')`, 'i'),
    // "what do you think, poe?"
    new RegExp(`,\\s*${n}\\s*[?!]`, 'i'),
    // "poe please…"
    new RegExp(`\\b${n},?\\s+please\\b`, 'i'),
  ];
  return patterns.some((re) => re.test(t));
}

/**
 * How this post speaks to us: one of ADDRESS. Everything comes from the signed
 * record (the reply ref and the mention facet), never from what the text says
 * about itself, except `named`, which only ever widens what reaches the agent.
 */
export function howAddressed(match, handle) {
  if (match.reason === 'reply') return ADDRESS.REPLY;
  const start = match.botMentionOffset;
  const end = match.botMentionEnd;
  if (opensWithUs(match.text, start)) return ADDRESS.OPENING;
  if (isAddressedTo(match.text, start)) return ADDRESS.ADDRESS_BLOCK;
  if (isVocative(match.text, start, end, handle)) return ADDRESS.VOCATIVE;
  if (addressesByName(match.text, handle)) return ADDRESS.NAMED;
  return ADDRESS.PASSING;
}

/**
 * The sentence our handle sits in, as text. Sentences end at . ! ? followed by
 * a space or the end, or at a line break, so the dots inside a handle, a domain
 * or an NSID do not split one.
 */
export function mentionSentence(text, start) {
  const t = String(text ?? '');
  if (typeof start !== 'number' || start < 0) return t;
  const at = Buffer.from(t, 'utf8').subarray(0, start).toString('utf8').length;
  const re = /[.!?]+(?=\s|$)\s*|\n+/g;
  let from = 0;
  for (let m = re.exec(t); m; m = re.exec(t)) {
    const to = m.index + m[0].length;
    if (at < to) return t.slice(from, to);
    from = to;
  }
  return t.slice(from);
}

/**
 * The substance gate for a mention in passing: our handle mid-sentence, not
 * set off, not used to speak to us. Length says nothing here, because a long
 * post that names us is usually a long post about something else, and that was
 * every one of the sixteen above. What lets one through:
 *
 *   - a question mark or a request word in the sentence that names us, so
 *     "anyone know how lexicons work? maybe @poe.atpota.to can help" passes and
 *     "has anyone made a list of good bots? not sure @poe.atpota.to counts"
 *     does not. Request words match whole: "however" is not "how".
 *   - an identifier anywhere (a DID, an at:// URI, an NSID, a URL), as before,
 *     except other people's @handles: those are who is talking, not something
 *     to look up.
 *
 * Passing this gate does not mean an answer. The agent is told it was named in
 * passing and decides for itself whether a reply is wanted (bot/agent/lib/bluesky.ts).
 */
export function lacksPassingSubstance(text, start, handle) {
  const sentence = mentionSentence(text, start).replace(HANDLE_RE, ' ');
  const rest = String(text ?? '').replace(HANDLE_RE, ' ');
  const signals = {
    question: hasQuestionMark(sentence),
    request: hasRequestShape(sentence, { wholeWords: true }),
    identifier: hasIdentifier(rest),
  };
  return { lacks: !(signals.question || signals.request || signals.identifier), signals, sentence: sentence.trim() };
}

/**
 * The substance gate for a post that speaks to us directly: a reply to one of
 * our posts, or a mention that opens with our handle.
 *
 * A mention in passing ("cc @poe", "lol @poe is cute") is judged on length,
 * because there a short post is usually the potato being named, not asked. A
 * post that speaks to us has already said who it is for, and then length says
 * nothing: "oh i meant the iphone lexicon", "yes please", "hi" and "I have a
 * question" are all someone starting or continuing a conversation. Three of
 * those are real. The length test dropped "oh i meant the iphone lexicon", "hi"
 * and "I have a question", which as of 2026-09-24 were the account's only
 * substance drops, from three different people.
 *
 * What still wants no answer is a pleasantry and nothing else. Answering
 * "thanks!" invites "❤️", and answering that is how a bot ends up trading
 * niceties until a rate limit stops it. A post with no words at all is an
 * empty tag, unless it carries an image or a quote: then it is "what's this?".
 */
export function lacksAddressedSubstance(text, handle, { hasEmbed = false } = {}) {
  const body = stripBotHandle(text, handle);
  const words = (body.toLowerCase()
    .replace(/[‘’]/g, "'")             // phone keyboards type the curly one
    .replace(/(^|\s)@\S+/g, ' ')
    .match(/[\p{L}\p{N}']+/gu) ?? [])
    .map((w) => w.replace(/^'+|'+$/g, ''))
    .filter(Boolean);
  const signals = {
    question: hasQuestionMark(body),
    embed: !!hasEmbed,
    words: words.length,
    pleasantry: words.length > 0 && words.every((w) => PLEASANTRY_WORDS.has(w)),
  };
  const lacks = !signals.question && !signals.embed && (signals.words === 0 || signals.pleasantry);
  return { lacks, signals, body };
}

/**
 * The lesson in a post, if it is one: "remember: ..." or "lesson: ...", after
 * whatever handles the post opens with. The pipeline only asks this of an
 * author on ADMIN_DIDS; from anyone else the same words are just a post.
 */
export function lessonIn(text) {
  const body = String(text ?? '').replace(/^\s*(@\S+\s*)+/, '').trim();
  const m = /^(remember|lesson)\s*:\s*(\S[\s\S]*)$/i.exec(body);
  return m ? m[2].trim().slice(0, 500) : null;
}

function fail(gate, detail, extra = {}) {
  return { ok: false, gate, detail, ...extra };
}
const PASS = { ok: true };

// The kinds of address that speak to us directly, for an account whose
// opening mentions are taken as addressed (gates.openingMentionsAreAddressed).
const DIRECT_MENTIONS = new Set([ADDRESS.OPENING, ADDRESS.VOCATIVE, ADDRESS.NAMED]);

/**
 * Run every inbound gate, in order. The verdict always carries `address`, how
 * the post speaks to us (see howAddressed), so the pipeline can keep it and
 * hand it to the agent.
 *
 * deps: {
 *   now, botDid, botHandle, gates,
 *   isDenied, deny, backoffUntil, setBackoff,
 *   ourPostsInThread, repliesToAuthorSince, repliesSince,
 * }
 */
export function evaluateInbound(match, deps) {
  const address = ADDRESS_KINDS.includes(match.address) ? match.address : howAddressed(match, deps.botHandle);
  return { ...runInboundGates(match, deps, address), address };
}

function runInboundGates(match, deps, address) {
  const g = deps.gates;
  const now = deps.now ?? new Date();

  // 1. Self. First, always, on every code path. A bot replying to itself is
  //    the one failure that compounds without limit.
  if (match.authorDid === deps.botDid) return fail('self', 'author is the bot');

  // The people who run the potato are never opted out or denylisted by a
  // phrase match. A correction like "don't reply with a face every time"
  // contains "don't reply", and gate 2 would take it as a demand to be left
  // alone, permanently.
  const admin = typeof deps.isAdmin === 'function' && deps.isAdmin(match.authorDid);

  // 2. Opt-out. Checked before the denylist and before every rate limit: a
  //    person asking to be left alone must be heard even when they are already
  //    rate limited, or the only way to opt out is to not be talking to us.
  const stop = admin ? null : stopPhrase(match.text, deps.botHandle);
  if (stop) {
    return fail('opt_out', `stop phrase: ${stop}`, {
      optOut: true,
      forgetMemory: match.text.toLowerCase().includes(FORGET_PHRASE),
    });
  }

  // 2b. Coming back. Someone who opted out can undo it in their own words, from
  //     their own signed post. Only an opt-out: an admin's manual block stays.
  if (!admin && typeof deps.isOptedOut === 'function' && deps.isOptedOut(match.authorDid) &&
      comeBackPhrase(match.text, deps.botHandle)) {
    return fail('opt_in', 'asked poe to come back', { optIn: true });
  }

  // 3. Denylist. Lifted by 2b for an opt-out, or by an admin on the admin page.
  if (!admin && deps.isDenied(match.authorDid)) return fail('denylist', 'author on denylist');

  // 4. Bot-loop backoff already in force.
  const until = deps.backoffUntil(match.authorDid);
  if (until) return fail('bot_loop_backoff', `backing off until ${until}`);

  // 5. Staleness. Stops a backfill, or a cursor replay after an outage, from
  //    answering three weeks of history at once.
  if (match.recordCreated) {
    const created = new Date(match.recordCreated);
    if (Number.isNaN(created.getTime())) {
      return fail('staleness', `unparseable createdAt: ${match.recordCreated}`);
    }
    const ageMin = (now.getTime() - created.getTime()) / 60000;
    // A post retained while Poe was asleep is intentionally answered after wake.
    // Only that verified queue replay bypasses the old-post cutoff.
    if (ageMin > g.stalenessMin && !deps.napReplay) {
      return fail('staleness', `post is ${ageMin.toFixed(1)}m old, limit ${g.stalenessMin}m`);
    }
    // A createdAt far in the future is a clock problem or a lie; treat it as
    // unusable rather than letting it sit permanently "fresh".
    if (ageMin < -g.stalenessMin) {
      return fail('staleness', `createdAt is ${(-ageMin).toFixed(1)}m in the future`);
    }
  }

  // 6. Language. A post that declares no langs at all is not "a language we do
  //    not support" -- 5.6% of the firehose omits the field entirely -- so only
  //    an explicit, fully-unsupported declaration is filtered. Silence, not a
  //    reply in English explaining that we only speak English.
  if (Array.isArray(match.langs) && match.langs.length) {
    const supported = g.supportedLangs.map((l) => l.toLowerCase());
    const hit = match.langs.some((l) =>
      supported.includes(String(l).toLowerCase().split('-')[0])
    );
    if (!hit) return fail('language', `langs ${match.langs.join(',')} not in ${supported.join(',')}`);
  }

  // 7. Substance. The most consequential gate in the service, and it depends
  //    on how the post speaks to us (howAddressed):
  //
  //    - speaking to us (a reply, our handle first, set off by commas, or our
  //      name): judged on whether it is only a pleasantry, not on length. See
  //      lacksAddressedSubstance.
  //    - named in passing: never answered for the people who run Poe, who know
  //      to open with the handle when they want it, and who name it all the
  //      time while telling other people about it. For anyone else, a question
  //      or request has to sit near the mention. See lacksPassingSubstance.
  //    - in the run of handles a reply opens with: the old test, length
  //      included, because there the post is addressed and only the order of
  //      the handles is in doubt.
  const speaksToUs = address === ADDRESS.REPLY
    || (g.openingMentionsAreAddressed && DIRECT_MENTIONS.has(address));
  if (speaksToUs) {
    const sub = lacksAddressedSubstance(match.text, deps.botHandle, { hasEmbed: match.hasEmbed });
    if (sub.lacks) {
      return fail('substance', sub.signals.words
        ? 'only a pleasantry'
        : 'no words and nothing attached', { signals: sub.signals });
    }
  } else if (address === ADDRESS.PASSING) {
    const own = Array.isArray(g.ownAccounts) && g.ownAccounts.includes(match.authorDid);
    if ((admin || own) && !g.answerOperatorsInPassing) {
      return fail('operator_in_passing',
        `named in passing by ${admin ? 'one of the people who run Poe' : 'an account they run'}; open with the handle to ask it something`);
    }
    const sub = lacksPassingSubstance(match.text, match.botMentionOffset, deps.botHandle);
    if (sub.lacks) {
      return fail('substance', 'named in passing, with no question or request near the mention', {
        signals: sub.signals,
      });
    }
  } else {
    const sub = lacksSubstance(match.text, deps.botHandle, g.substanceMinChars);
    if (sub.lacks) {
      return fail('substance', `no question, identifier or request; ${sub.body.length} chars`, {
        signals: sub.signals,
      });
    }
  }

  // 8. Crowd. A post that tags a pile of accounts is a roundup, a showcase or a
  //    follow-train, not a question to us -- "a bare mention inside a
  //    conversation between two other people is not addressed to you". Only
  //    applies to mentions: a reply to one of our posts is directed at us by
  //    construction, however many people are in the thread.
  //
  //    Measured against @atpota.to's real notification history on 2026-09-21:
  //    the only two non-questions that survived the substance gate tagged 13
  //    and 3 other accounts respectively. A genuine comparison question
  //    ("how do @a.com and @b.com differ?") tags two and still passes.
  if (match.reason === 'mention' && g.maxOtherMentions != null) {
    const others = detectHandles(match.text)
      .filter((h) => h !== String(deps.botHandle).toLowerCase());
    const unique = [...new Set(others)];
    // A crowd alone is not enough. Person A and B discussing atproto and tagging
    // the potato in to settle it is the whole point of this bot, and in a busy
    // thread their reply carries every participant's handle. So this only fires
    // when we are ALSO named in passing -- in a list, not spoken to.
    const addressed = address !== ADDRESS.PASSING;
    if (unique.length > g.maxOtherMentions && !addressed) {
      return fail('mention_crowd',
        `named in passing among ${unique.length} other accounts, cap ${g.maxOtherMentions}`);
    }
  }

  // 9. Thread depth, when configured. null means a conversation can run as long
  //    as it stays inside the rate limits and the bot-loop window.
  if (g.threadDepthMax != null) {
    const depth = deps.ourPostsInThread(match.threadRoot);
    if (depth >= g.threadDepthMax) {
      return fail('thread_depth', `${depth} of our posts already in thread, cap ${g.threadDepthMax}`);
    }
  }

  // 10. Bot loops. Two bots in a mutual reply loop is the classic way to burn a
  //    rate limit and look stupid. Tripping this sets a quiet period rather
  //    than just dropping the one post.
  const loopSince = new Date(now.getTime() - g.botLoopWindowMin * 60000).toISOString();
  const recent = deps.repliesToAuthorSince(match.authorDid, loopSince);
  if (recent > g.botLoopReplies) {
    const untilIso = new Date(now.getTime() + g.botLoopBackoffMin * 60000).toISOString();
    deps.setBackoff(match.authorDid, untilIso, `${recent} replies in ${g.botLoopWindowMin}m`);
    return fail('bot_loop', `${recent} replies in ${g.botLoopWindowMin}m; backing off until ${untilIso}`);
  }

  // 11. Per-account rate.
  const hourAgo = new Date(now.getTime() - 3600000).toISOString();
  const perAccount = deps.repliesToAuthorSince(match.authorDid, hourAgo);
  if (perAccount >= g.perAccountPerHour) {
    return fail('per_account_rate', `${perAccount} replies to this account in the last hour, cap ${g.perAccountPerHour}`);
  }

  // 12. Global rate. The limit that protects us is not the protocol's; it is
  //     the one that stops a runaway loop posting 400 times before anyone
  //     notices.
  const global = deps.repliesSince(hourAgo);
  if (global >= g.globalPerHour) {
    return fail('global_rate', `${global} replies in the last hour, cap ${g.globalPerHour}`);
  }

  return PASS;
}

export const _internals = { STOP_PHRASES, REQUEST_WORDS, FORGET_PHRASE, PLEASANTRY_WORDS };
