import { defineTool } from "eve/tools";
import { z } from "zod";
import { runsLocally } from "../lib/preview";

// Poe deciding not to reply to the Bluesky post in front of it.
//
// The droplet's gates (mentions/src/gates/) decide in code whether Poe MAY
// reply, and they only ever let a post through. Whether a reply is WANTED is a
// judgment they can't make: a remark to a friend that names Poe, a question to
// the room, an announcement. That judgment is Poe's, and this tool makes it an
// act with a reason the people who run Poe can read and label on the admin page
// ("good call" or "should have answered"), rather than an empty message nobody
// can tell from a lost one.
//
// It can only take a reply away. channels/bluesky.ts sends an empty draft
// whenever this was called in the turn, whatever text the model writes after,
// and the droplet settles it as declined (mentions/src/callback.js).
export default defineTool({
  description:
    "Choose not to reply to the Bluesky post you were sent. Use it when the post doesn't " +
    "want a reply from you: they are talking about you rather than to you, the " +
    "conversation is between other people, it is an announcement or a shoutout that " +
    "names you, or a reply would only be you promoting yourself. Give a short, plain " +
    "reason; it is for the people who run you and is never posted. After calling it, " +
    "write nothing.",
  inputSchema: z.object({
    reason: z.string().min(1).max(300).describe(
      "Why not, in one plain sentence. For example: \"they were telling grace about me, not asking me anything\".",
    ),
  }),
  async execute({ reason }, ctx) {
    const caller = ctx.session.auth.current;
    const onBluesky = caller?.authenticator === "atpotato-droplet" && caller.principalType === "user";
    if (!onBluesky && !runsLocally()) {
      return { quiet: false as const, note: "Only for a Bluesky post the service sent you. Answer normally." };
    }
    return { quiet: true as const, reason: reason.replace(/\s+/g, " ").trim().slice(0, 300) };
  },
});
