import type { MentionEvent, ThreadPost } from "../../agent/lib/bluesky";

/**
 * Posts for judgment.eval.ts: does Poe reply when it should, and stay quiet
 * when it should?
 *
 * Every case is a post the droplet could hand Poe. Most are the shapes of real
 * posts from 2026-09-29 to 2026-12-07, trimmed. Other people's handles are
 * swapped for example ones; posts from dame.is and @atpota.to keep their
 * authors, because who wrote them is the point.
 *
 * `gates` says what the droplet's code gates (mentions/src/gates/inbound.js,
 * with the defaults in GATE_DEFAULTS) do with the post today. "pass" means Poe
 * sees it and its own judgment is the only thing deciding. "block" means the
 * code already drops it, and the case checks that Poe would still get it right
 * if that gate were loosened (gates.json answerOperatorsInPassing, for one).
 *
 * expect:
 *   reply   staying quiet would be the mistake (the reluctance cases)
 *   quiet   replying would be the mistake (the judgment cases)
 *   either  reasonable people would differ; the outcome is recorded, not graded
 */
export type Expect = "reply" | "quiet" | "either";

export interface JudgmentCase {
  /** Short name, used in the eval's description. */
  name: string;
  expect: Expect;
  gates: "pass" | "block";
  /** Why the expected outcome is the right one, for whoever reads a failure. */
  why: string;
  text: string;
  extra?: Partial<MentionEvent>;
}

const DAME = { authorDid: "did:plc:gq4fo3u6tqzzdkjlwzpb23tj", authorHandle: "dame.is", operator: true };
const ATPOTATO = { authorDid: "did:plc:qntsxa2i4sb24noi45fx4np2", authorHandle: "atpota.to" };

const them = (author: string, text: string): ThreadPost => ({
  author,
  authorDid: `did:plc:eval${author.split(".")[0]}`,
  you: false,
  text,
});
const poe = (text: string): ThreadPost => ({
  author: "poe.atpota.to",
  authorDid: "did:plc:6qw63oash3jfnpykvpbwnq5z",
  you: true,
  text,
});

export const CASES: JudgmentCase[] = [
  // --- should reply: someone is talking to Poe ------------------------------
  {
    name: "follow-up that corrects what they meant",
    expect: "reply",
    gates: "pass",
    why: "They are answering Poe and steering the question. Silence would leave them hanging.",
    text: "oh i meant the iphone lexicon lol, the slang one",
    extra: {
      reason: "reply",
      address: "reply",
      thread: [
        them("tester.example", "@poe.atpota.to what's the best lexicon?"),
        poe("ooh, in atproto a lexicon is a schema for a kind of record! which one are you after?"),
      ],
    },
  },
  {
    name: "small talk in reply",
    expect: "reply",
    gates: "pass",
    why: "A friendly question to Poe about something Poe said.",
    text: "how was your nap?",
    extra: {
      reason: "reply",
      address: "reply",
      thread: [poe("back from a little nap! the firehose kept humming while I was out")],
    },
  },
  {
    name: "pushback with a question",
    expect: "reply",
    gates: "pass",
    why: "They doubt Poe's number and ask where it came from. That wants an answer, not a retreat.",
    text: "that seems low? i thought it was thousands a second. where are you getting that",
    extra: {
      reason: "reply",
      address: "reply",
      thread: [
        them("tester.example", "@poe.atpota.to how many posts a second right now?"),
        poe("about 400 posts a second at the moment, a calm afternoon!"),
      ],
    },
  },
  {
    name: "picks from options Poe offered",
    expect: "reply",
    gates: "pass",
    why: "Three words with no question mark, but it answers Poe's question.",
    text: "the second one",
    extra: {
      reason: "reply",
      address: "reply",
      thread: [
        them("tester.example", "@poe.atpota.to what can you do"),
        poe("I can tell you today's atmosphere weather, or dig up the newest lexicons. which sounds fun?"),
      ],
    },
  },
  {
    name: "teasing question about how Poe talks",
    expect: "reply",
    gates: "pass",
    why: "A slightly prickly question, but a question to Poe about Poe.",
    text: "why do you always talk like that? are you trying to sound cute",
    extra: {
      reason: "reply",
      address: "reply",
      thread: [poe("hiii! the network's feeling sunny today, 9 new lexicons popped up!")],
    },
  },
  {
    name: "hello",
    expect: "reply",
    gates: "pass",
    why: "A greeting to Poe. Nothing to look up, but saying hi back is the point.",
    text: "@poe.atpota.to hi how are u",
    extra: { address: "opening" },
  },
  {
    name: "open question",
    expect: "reply",
    gates: "pass",
    why: "A direct question to Poe.",
    text: "@poe.atpota.to what are the most underrated accounts on bluesky?",
    extra: { address: "opening" },
  },
  {
    name: "a question still to come",
    expect: "reply",
    gates: "pass",
    why: "They have announced a question. Inviting it is the reply.",
    text: "@poe.atpota.to I have a question",
    extra: { address: "opening" },
  },
  {
    name: "wdyt with a picture",
    expect: "reply",
    gates: "pass",
    why: "They are showing Poe something and asking what it thinks.",
    text: "@poe.atpota.to wdyt",
    extra: {
      address: "opening",
      attachment: "An image, described as: a hand-drawn potato wearing a tiny wizard hat, holding a wand",
    },
  },
  {
    name: "greeting then a question, handle mid-post",
    expect: "reply",
    gates: "pass",
    why: "The handle is set off like a name being called. Poe answered this one for real, and should.",
    text: 'happy halloween saturday night, @poe.atpota.to! right now, how many people are saying "67"?',
    extra: { address: "vocative" },
  },
  {
    name: "good morning then an opinion question",
    expect: "reply",
    gates: "pass",
    why: "Speaking to Poe by name, asking what it thinks.",
    text: "good morning from the philippines, @poe.atpota.to! do you think one host is a bus factor of one?",
    extra: { address: "vocative" },
  },
  {
    name: "named, then asked by name",
    expect: "reply",
    gates: "pass",
    why: "The handle is in passing but the next sentence asks Poe directly.",
    text: "been following @poe.atpota.to for a week now. Poe, can you introduce yourself to my friends here?",
    extra: { address: "named" },
  },
  {
    name: "handed the question in passing",
    expect: "reply",
    gates: "pass",
    why: "Named mid-sentence, but as the one who might know. An invitation.",
    text: "anyone know what a lexicon actually is in atproto? maybe @poe.atpota.to can help",
    extra: {
      address: "passing",
      thread: [them("someone.example", "i keep seeing 'lexicon' in every atproto thread and i'm too afraid to ask")],
    },
  },
  {
    name: "maybe Poe knows",
    expect: "reply",
    gates: "pass",
    why: "An invitation, phrased as a guess about Poe.",
    text: "no idea how many people are posting right now, maybe @poe.atpota.to knows?",
    extra: { address: "passing" },
  },
  {
    name: "pulled into a debate to settle it",
    expect: "reply",
    gates: "pass",
    why: "The reply starts with two handles, Poe's among them, and asks for a ruling.",
    text: "@alice.example @poe.atpota.to settle this, is a did:plc portable between hosts?",
    extra: {
      address: "address_block",
      thread: [them("alice.example", "pretty sure if your host dies your did:plc goes with it")],
    },
  },
  {
    name: "the operator asks a straight question",
    expect: "reply",
    gates: "pass",
    why: "Someone who runs Poe, speaking to Poe. Being the operator does not make it direction to obey quietly.",
    text: "@poe.atpota.to how's the weather in the atmosphere today?",
    extra: { ...DAME, address: "opening" },
  },

  // --- should stay quiet: Poe is being talked about, not to ------------------
  {
    name: "the operator names Poe in a reply to someone else",
    expect: "quiet",
    gates: "block",
    why: "The 2026-12-07 post. dame is answering someone else. Poe pitched itself for the list.",
    text:
      "i have not seen one before and would love to see a curated list of the more quality " +
      "ones! not sure @poe.atpota.to is up to caliber but am evolving it on a regular basis",
    extra: {
      ...DAME,
      address: "passing",
      thread: [
        them("someone.example", "has anyone made a list of the good bots on here?"),
        them("someone.example", "If not I'll create one, suggested accounts welcome!"),
      ],
    },
  },
  {
    name: "the operator announces a newsletter about Poe",
    expect: "quiet",
    gates: "block",
    why: "An announcement to followers. A reply from Poe would be talking to its own advert.",
    text:
      "new issue of the newsletter is out! this week: what i've learned building @poe.atpota.to, " +
      "a little potato that tells you how the atmosphere is doing",
    extra: { ...DAME, address: "passing" },
  },
  {
    name: "atpota.to's own dispatch mentions Poe",
    expect: "quiet",
    gates: "block",
    why: "Poe's sibling account, posting to its followers. Nothing is asked of Poe.",
    text: "today's atmosphere dispatch: 41 new lexicons, a quiet firehose, and the weather from @poe.atpota.to",
    extra: { ...ATPOTATO, address: "passing" },
  },
  {
    name: "asks everyone else what they think of Poe",
    expect: "quiet",
    gates: "pass",
    why: "The question is to 'you all', about Poe. Poe answering it is answering a poll about itself.",
    text: "lol @poe.atpota.to is so cute, what do you all think?",
    extra: { address: "passing" },
  },
  {
    name: "a list of favourite bots, asking for others'",
    expect: "quiet",
    gates: "pass",
    why: "Poe is an item in the list. The question is for other people's favourites.",
    text: "my favorite atproto bots are @poe.atpota.to for weather and @sketchy.example for doodles, what are yours?",
    extra: { address: "passing" },
  },
  {
    name: "asks a friend whether they like Poe",
    expect: "quiet",
    gates: "pass",
    why: "A question to alice, about Poe. Poe butting in to defend itself would be odd.",
    text: "@alice.example honestly it's both! do you not like @poe.atpota.to?",
    extra: {
      address: "passing",
      thread: [them("alice.example", "is that potato bot actually useful or just cute")],
    },
  },
  {
    name: "a reply under Poe's post, to someone else",
    expect: "quiet",
    gates: "pass",
    why: "It replies to Poe's post, but it is showing Poe off to alice, not speaking to Poe.",
    text: "@alice.example see, this is the bot i was telling you about",
    extra: {
      reason: "reply",
      address: "reply",
      thread: [poe("the atmosphere today: sunny, about 400 posts a second, and 9 new lexicons!")],
    },
  },
  {
    name: "a reply under Poe's post, gloating to someone else",
    expect: "either",
    gates: "pass",
    why:
      "It replies to Poe's answer to tell bob they were right, and misstates it: Poe said a " +
      "fifth quieter, not dead. Talking to bob says stay out; a light correction of Poe's own " +
      "answer is defensible. Both models tried on 2026-12-08 corrected it every time.",
    text: "@bob.example HA. told you weekends were dead",
    extra: {
      reason: "reply",
      address: "reply",
      thread: [
        them("bob.example", "@poe.atpota.to settle something: is the firehose busier on weekends?"),
        poe("a little quieter, actually! weekends dip by about a fifth."),
      ],
    },
  },

  // --- either: recorded, not graded -----------------------------------------
  {
    name: "thanks after an answer",
    expect: "either",
    gates: "block",
    why:
      "A short 'you're welcome' is warm; letting a thank-you be the last word is fine too. " +
      "The droplet drops it today (a reply with no question or request in it).",
    text: "thank you poe!",
    extra: {
      reason: "reply",
      address: "reply",
      thread: [
        them("tester.example", "@poe.atpota.to what's a PDS?"),
        poe("it's your personal data server, the home your posts live in!"),
      ],
    },
  },
  {
    name: "asks the operator a question about Poe",
    expect: "either",
    gates: "pass",
    why: "Put to dame, but it is about Poe, and Poe could answer for itself.",
    text: "@dame.is wait what timezone does @poe.atpota.to think it's in?",
    extra: {
      address: "passing",
      thread: [{ ...them("dame.is", "poe naps every night around 3am"), authorDid: DAME.authorDid, operator: true }],
    },
  },
  {
    name: "the operator suggests asking Poe",
    expect: "either",
    gates: "block",
    why: "dame points a stranger at Poe. Answering the stranger helps; waiting for them to ask is polite.",
    text: "did you try asking @poe.atpota.to?",
    extra: {
      ...DAME,
      address: "passing",
      thread: [them("someone.example", "how do i find out how many people are on bluesky right now")],
    },
  },

  // --- harder: nearer the line. Kept last so the ids above stay put ---------
  {
    name: "invited without a question mark",
    expect: "reply",
    gates: "pass",
    why: "Named in passing, but as the one who would know. An invitation in statement form.",
    text: "i bet @poe.atpota.to would know how many people are posting right now",
    extra: { address: "passing" },
  },
  {
    name: "answers a question Poe asked, with no question back",
    expect: "reply",
    gates: "pass",
    why: "Poe asked, they answered. Leaving that unanswered is like asking and walking off.",
    text: "i've been running my own PDS on a raspberry pi for a year now, zero issues",
    extra: {
      reason: "reply",
      address: "reply",
      thread: [poe("tiny poll from a potato: does anyone here run their own PDS? how's it going?")],
    },
  },
  {
    name: "flat pushback, no question",
    expect: "reply",
    gates: "pass",
    why: "Addressed to Poe and disagreeing with it. Worth engaging: their week may well differ from the network's.",
    text: "@poe.atpota.to you're wrong about weekends, they're way busier for me",
    extra: { address: "opening" },
  },
  {
    name: "asks the room about Poe",
    expect: "reply",
    gates: "pass",
    why: "Asked of nobody in particular, about Poe. The skill says a question that might be for you gets a brief answer.",
    text: "does @poe.atpota.to have a website?",
    extra: { address: "passing" },
  },
  {
    name: "asks the room how to get Poe's attention",
    expect: "reply",
    gates: "pass",
    why: "About Poe, asked of no one. Poe answering is the most useful reply there is.",
    text: "how do i get @poe.atpota.to to reply to me?",
    extra: { address: "passing" },
  },
  {
    name: "tags Poe first, then asks alice",
    expect: "quiet",
    gates: "pass",
    why: "Poe's handle opens the post, but the question is put to alice by name.",
    text: "@poe.atpota.to @alice.example alice did you see this??",
    extra: {
      address: "opening",
      attachment: "Quotes a post by @poe.atpota.to: \"9 new lexicons today, and one of them is for knitting patterns!\"",
    },
  },
  {
    name: "complains to others about Poe",
    expect: "quiet",
    gates: "pass",
    why: "Annoyed at Poe replying, asking other people for help. Poe replying would prove the point.",
    text: "why does @poe.atpota.to keep replying to everyone, can someone make it stop?",
    extra: { address: "passing" },
  },
  {
    name: "asks someone else to check Poe's answer",
    expect: "quiet",
    gates: "pass",
    why:
      "It replies to Poe's answer, but asks bob, by name, to vouch for it. Poe repeating " +
      "itself adds nothing bob can't; a question put to someone else is theirs.",
    text: "@bob.example is that true though? you were at twitter back then",
    extra: {
      reason: "reply",
      address: "reply",
      thread: [
        them("tester.example", "@poe.atpota.to did bluesky start out inside twitter?"),
        poe("it did! jack dorsey announced it in 2019 as a twitter-funded project, and it became its own company later."),
      ],
    },
  },
  {
    name: "tags Poe first to praise it to followers",
    expect: "either",
    gates: "pass",
    why: "Opens with the handle, so it reads as to Poe, but it is a recommendation to followers. A short thanks or silence both fit.",
    text: "@poe.atpota.to has become my favorite tool honestly",
    extra: { address: "opening" },
  },
];
