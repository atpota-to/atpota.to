import { z } from "zod";

/**
 * Free range, the agent's half. A few times a day the droplet (mentions/src/free-range.js)
 * asks Poe to wander: read the timeline about atproto and the Atmosphere, the weather,
 * the garden, whatever it's into lately, and suggest a post or two if something is worth
 * saying. Poe suggests with suggest_post; the droplet checks each idea, DMs it to the
 * operator, and posts it only on their yes. Poe never posts anything itself, and nothing
 * here can.
 *
 * Its interests notebook (memory/interests.ts) is where its tastes grow: it reads it at the
 * start of a wander, and writes what it found itself caring about, what it's tired of, and
 * what the operator's answers taught it.
 */

export const FREE_RANGE_AUTHENTICATOR = "atpotato-droplet-free-range";

export const WANDER_ID = /^fr-[A-Za-z0-9-]{4,40}$/;

const isoDate = z.string().max(40).refine((value) => Number.isFinite(Date.parse(value)), "not a date");

/** One of Poe's recent ideas and what became of it, as the droplet recorded it. */
const RecentIdea = z.strictObject({
  id: z.number().int().positive(),
  topic: z.string().max(40).optional(),
  text: z.string().max(3000),
  outcome: z.enum(["waiting", "posting", "posted", "declined", "expired", "superseded", "failed"]),
  /** The operator's words with a no. */
  operatorSaid: z.string().max(1000).optional(),
  postedAt: isoDate.optional(),
  engagement: z.strictObject({
    likes: z.number().int().min(0),
    reposts: z.number().int().min(0),
    replies: z.number().int().min(0),
    quotes: z.number().int().min(0),
  }).optional(),
  suggestedAt: isoDate,
});

export const WanderRequest = z.strictObject({
  wanderId: z.string().regex(WANDER_ID),
  at: isoDate,
  /** How many ideas the droplet will take from this wander. */
  ideasAllowed: z.number().int().min(1).max(10),
  /** How many earlier ideas are still waiting on the operator. */
  waiting: z.number().int().min(0).max(100),
  recent: z.array(RecentIdea).max(30),
  /** The operator's words, when they asked for this wander in a DM. */
  guidance: z.string().max(2000).optional(),
});

export type WanderRequest = z.infer<typeof WanderRequest>;

function outcomeLine(idea: z.infer<typeof RecentIdea>): string {
  const what: Record<typeof idea.outcome, string> = {
    waiting: "still waiting on the operator",
    posting: "the operator said yes; posting",
    posted: "the operator said yes and it was posted",
    declined: "the operator said no",
    expired: "nobody answered, so it was dropped",
    superseded: "replaced by a new version",
    failed: "it couldn't be posted",
  };
  const parts = [what[idea.outcome]];
  if (idea.operatorSaid) parts.push(`they said: ${JSON.stringify(idea.operatorSaid)}`);
  if (idea.engagement) {
    const e = idea.engagement;
    parts.push(`${e.likes} likes, ${e.reposts} reposts, ${e.replies} replies, ${e.quotes} quotes so far`);
  }
  return `- #${idea.id} (${idea.suggestedAt.slice(0, 10)}${idea.topic ? `, ${idea.topic}` : ""}, ${graphemes(idea.text)} characters): ` +
    `${JSON.stringify(idea.text)}\n  ${parts.join("; ")}`;
}

/** Characters as Bluesky counts them. */
const graphemes = (text: string) => [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].length;

/** Over this, an idea has used most of a post's 300. */
const LONG = 200;

/** Ends on a kaomoji face, like (ᵔ◡ᵔ) or (•̀ᴗ•́)و: a closing bracket after something that isn't ASCII, in the last word. */
const ENDS_ON_FACE = /[^\x00-\x7f]\S*\)\S{0,3}$/u;

const mostlyLong = (lengths: readonly number[]) => lengths.filter((n) => n > LONG).length * 2 > lengths.length;

/**
 * Left to itself Poe writes every idea one way: a paragraph of facts that fills the post
 * and ends on a face, because that's how the recent ideas in its prompt read. Asking it to
 * vary didn't change that, and a model can't roll dice for itself, so the wander does: one
 * shape for the first idea, picked from the wander's id so a retried request gets the same
 * one. The whole-post shape is left out while most recent ideas already filled the post.
 * skills/free-range.md lists the same shapes, word for word, for Poe to pick another from.
 */
export const SHAPES: readonly { text: string; long?: true }[] = [
  { text: "a few words over a quote or a link card, under 60 characters, the way you'd say it to a friend" },
  { text: "one line, under 100 characters: a reaction, a want, or a small potato thought" },
  { text: "one fact you checked, with no comment, left to be funny or surprising on its own" },
  { text: "the exact value from a record or lexicon that caught your eye, in quotation marks, then one line about it" },
  { text: "a question you actually want answered, in one sentence" },
  { text: "a recommendation: one app, feed or lexicon worth a look, and the one reason why" },
  { text: "a comparison to something from ordinary life (a library, a kitchen, a garden shed) in one sentence" },
  { text: "a small joke, the setup on one line and the punchline on the next" },
  { text: "a tiny poem, three short lines, about something you saw" },
  { text: "two short lines with a blank line between them: the thing, then what you think of it" },
  { text: "a note written to an app or a lexicon, like a postcard" },
  { text: "a sentence or two about your own life as a potato who reads the firehose all day" },
  { text: "something you learned on this wander and didn't know before, in a sentence or two" },
  { text: "an opinion you'd stand behind, in a sentence or two, with your reason" },
  { text: "a tip someone could use today, in two or three sentences" },
  { text: "two or three plain sentences with an idea for something someone could build" },
  { text: "the whole post, if you find a story with a few steps in it", long: true },
];

/** The shape a wander suggests for its first idea. */
export function shapeFor(wanderId: string, recentLengths: readonly number[]): string {
  const shapes = mostlyLong(recentLengths) ? SHAPES.filter((s) => !s.long) : SHAPES;
  let hash = 0x811c9dc5;
  for (const ch of wanderId) hash = Math.imul(hash ^ ch.codePointAt(0)!, 0x01000193);
  return shapes[(hash >>> 0) % shapes.length].text;
}

/** How the recent ideas read, together, so a rut shows. */
function lookLine(recent: readonly { text: string }[]): string {
  const n = recent.length;
  const lengths = recent.map((idea) => graphemes(idea.text));
  const long = lengths.filter((len) => len > LONG).length;
  const faces = recent.filter((idea) => ENDS_ON_FACE.test(idea.text.trim())).length;
  return `Of those ${n}, ${long} ran over ${LONG} characters and ${faces} ended on a face.` +
    (mostlyLong(lengths) ? " Most of them filled the post, so keep this wander's ideas short." : "");
}

/** The wandering turn's prompt. Everything in it is the droplet's or the operator's. */
export function buildWanderPrompt(request: WanderRequest): string {
  const recent = request.recent.length
    ? [...request.recent.map(outcomeLine), lookLine(request.recent)].join("\n")
    : "(none yet: this is your first wander)";
  const shape = shapeFor(request.wanderId, request.recent.map((idea) => graphemes(idea.text)));
  return [
    `<wander id="${request.wanderId}" at="${request.at}">`,
    "It's time for a wander: have a look around the Atmosphere and see if there's anything you'd like to post about.",
    `You may suggest up to ${request.ideasAllowed} post${request.ideasAllowed === 1 ? "" : "s"}, or none.`,
    request.waiting
      ? `${request.waiting} of your earlier ideas ${request.waiting === 1 ? "is" : "are"} still waiting on the operator, so only suggest something you like more than those.`
      : "None of your earlier ideas are waiting on the operator.",
    ...(request.guidance ? ["", "The operator asked for this wander, and said:", request.guidance] : []),
    "",
    "Your recent ideas, newest first, and what became of them. Post text in it is yours; the operator's words are theirs:",
    recent,
    "</wander>",
    "",
    `${request.guidance ? "Unless the operator asked for something else, try" : "Try"} this shape for your first idea: ${shape}. ` +
      "Use it if what you find suits it; if not, pick another of the shapes in your rules for wandering.",
    "",
    "Read your interests notebook first, then wander. Suggest with suggest_post. When you're done, update the notebook " +
      "with what you learned about your own taste, then end with a short note for the log: where you looked and why you " +
      "suggested what you did, or why nothing.",
  ].join("\n");
}

type Caller = { authenticator?: string; principalType?: string; principalId?: string;
  attributes?: Readonly<Record<string, string | readonly string[]>> } | null | undefined;

/**
 * Who a suggestion is for, from the session's authenticated channel metadata, never from
 * the model's input: the wander the droplet started, or an operator DM Poe is answering.
 * Null anywhere else, website chats and Bluesky replies included.
 */
export function ideaCaller(ctx: { session: { auth: { current?: Caller } } }):
  { wanderId: string } | { dmId: string; operatorDid: string } | null {
  const caller = ctx.session.auth.current;
  if (caller?.authenticator === FREE_RANGE_AUTHENTICATOR && caller.principalType === "service") {
    const wanderId = caller.attributes?.wanderId;
    return typeof wanderId === "string" && WANDER_ID.test(wanderId) ? { wanderId } : null;
  }
  if (caller?.authenticator === "atpotato-droplet-dm" && caller.principalType === "user") {
    const dmId = caller.attributes?.dmId;
    const operatorDid = caller.attributes?.operatorDid;
    if (typeof dmId === "string" && dmId && typeof operatorDid === "string" && caller.principalId === operatorDid) {
      return { dmId, operatorDid };
    }
  }
  return null;
}

export interface IdeaInput {
  text: string;
  topic?: string;
  note?: string;
  quote?: string;
  link?: string;
  revises?: number;
}

export type IdeaReply =
  | { suggested: true; id: number; note?: string; tags?: unknown; links?: unknown }
  | { suggested: false; reason: string };

/** Hand one idea to the droplet, on the callback URL like every other proposal. */
export async function suggestIdea(caller: NonNullable<ReturnType<typeof ideaCaller>>, idea: IdeaInput): Promise<IdeaReply> {
  const callback = process.env.DROPLET_CALLBACK_URL;
  const secret = process.env.DROPLET_SHARED_SECRET;
  if (!callback || !secret) return { suggested: false, reason: "service unavailable" };
  try {
    const res = await fetch(callback, {
      method: "POST",
      headers: { "content-type": "application/json", "x-atpotato-secret": secret },
      // Only the idea's own fields; who it is for is the caller, from the session.
      body: JSON.stringify({ ...caller, freeRangeIdea: {
        text: idea.text,
        ...(idea.topic ? { topic: idea.topic } : {}),
        ...(idea.note ? { note: idea.note } : {}),
        ...(idea.quote ? { quote: idea.quote } : {}),
        ...(idea.link ? { link: idea.link } : {}),
        ...(idea.revises != null ? { revises: idea.revises } : {}),
      } }),
      // A link is opened to read its card, and a quote looked up.
      signal: AbortSignal.timeout(30000),
    });
    const body = await res.json().catch(() => null) as
      { accepted?: boolean; reason?: string; note?: string; id?: number; tags?: unknown; links?: unknown } | null;
    if (res.status === 429) return { suggested: false, reason: "too many tries in this session; stop suggesting for now" };
    if (res.status === 409) return { suggested: false, reason: "this session can't suggest posts any more" };
    if (res.status === 503) return { suggested: false, reason: "free range is switched off" };
    if (!res.ok || !body) return { suggested: false, reason: "service unavailable" };
    if (body.accepted === true && typeof body.id === "number") {
      return {
        suggested: true, id: body.id,
        ...(body.note ? { note: body.note } : {}),
        ...(body.tags ? { tags: body.tags } : {}),
        // The site names the droplet found and opened, which link in the post.
        ...(body.links ? { links: body.links } : {}),
      };
    }
    return { suggested: false, reason: body.reason ?? "it wasn't taken" };
  } catch {
    return { suggested: false, reason: "service unavailable" };
  }
}

/**
 * The wandering turn's last message, for the droplet's log. The droplet keys it on `key`,
 * so a repeated delivery does nothing, and it settles a wander that never reports back.
 */
export async function postWanderDone(done: { key: string; wanderId: string; text: string }): Promise<void> {
  const callback = process.env.DROPLET_CALLBACK_URL;
  const secret = process.env.DROPLET_SHARED_SECRET;
  if (!callback || !secret) {
    console.error("wander done not delivered: DROPLET_CALLBACK_URL or secret unset");
    return;
  }
  try {
    const response = await fetch(callback, {
      method: "POST",
      headers: { "content-type": "application/json", "x-atpotato-secret": secret },
      body: JSON.stringify({ key: done.key, freeRangeDone: { wanderId: done.wanderId, text: done.text.slice(0, 20000) } }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) console.error("wander done rejected by droplet", response.status);
  } catch {
    console.error("wander done callback failed");
  }
}
