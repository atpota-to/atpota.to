import { defineTool } from "eve/tools";
import { z } from "zod";
import { ideaCaller, suggestIdea } from "../lib/free-range";

// Suggests a post from Poe's own account; it cannot post one. The droplet checks the idea
// and shows the operator the exact post (in a DM of its own after a wander, or under this
// turn's reply in a DM), and it goes out only if they answer yes. Who it is for comes from
// authenticated channel metadata, never from the model's input. See lib/free-range.ts.
export default defineTool({
  description:
    "Suggest a post for your own Bluesky account, while you're wandering, or in a private DM with the operator when " +
    "they ask you to change one of your ideas (pass `revises` with its number). This suggests; it never posts. The " +
    "operator sees the exact post and it goes out only if they say yes. A post can be words alone, a quote of " +
    "someone's post (`quote`), or carry a link card (`link`), not both. If it comes back with a reason, fix the idea " +
    "and try again, or let it go.",
  inputSchema: z.object({
    text: z.string().min(1).max(3000)
      .describe("The post, in your voice, as long as the thought and no longer: often one line, and 300 characters at the very most. No URLs in the text and no markdown. A site named bare (rpg.actor) links to that site; @rpg.actor tags its account instead (three tags at most). The operator sees which words link and who is tagged."),
    topic: z.string().max(40).optional()
      .describe('A word or two for what it\'s about, lowercase, like "timeline", "weather", "garden", "lexicons" or "a thought"'),
    note: z.string().max(1000).optional()
      .describe("For the operator, not the post: in a sentence or two, what you saw and why you want to say this."),
    quote: z.string().max(600).optional()
      .describe("A bsky.app link or at:// URI of a post to quote. Only a post you actually read this session."),
    link: z.string().max(1000).optional()
      .describe("An https page for a link card under the post. Only a page you actually read this session."),
    revises: z.number().int().positive().optional()
      .describe("In a DM, the number of the idea this is a new version of."),
  }),
  async execute(input, ctx) {
    const caller = ideaCaller(ctx);
    if (!caller) return { suggested: false, reason: "only while wandering, or in a private DM with the operator" };
    if ("wanderId" in caller && input.revises != null) {
      return { suggested: false, reason: "change an idea in the DM it's being talked about in; here, suggest a new one" };
    }
    return suggestIdea(caller, input);
  },
});
