import { defineTool } from "eve/tools";
import { z } from "zod";
import { callDraftDesk, draftCaller } from "../lib/dispatch-draft";

// What the operator changed in an issue of the dispatch, between Poe's last draft of
// its own and the newest version: the clearest lesson there is for the next issue.
// The droplet computes it (mentions/src/dispatch-drafts.js draftEdits). Read-only and
// only in an operator DM. What Poe learns from it goes through save_guidance, which
// only proposes: the operator keeps or drops each rule.
export default defineTool({
  description:
    "Only in a private DM with the operator. Shows what they changed in an issue of the dispatch, between your " +
    "last draft of your own and the newest version: the title, the description, and each run of paragraphs as " +
    "you wrote it and as it became. Use it when they ask what you learned from their edits, or to write down " +
    "what changed. Then propose one to three rules with save_guidance for the dispatch arena: habits that would " +
    "have saved the edits (how to frame, what to check, what to leave out), each one sentence a future drafting " +
    "session can follow without this issue. Not fixes to this one issue, and not a summary of it. Defaults to " +
    "the draft in review, or the latest published issue when there is none.",
  inputSchema: z.object({
    issue: z.string().min(1).max(300).optional()
      .describe('Leave out for the draft in review (or the latest issue). "latest", or a published issue\'s link'),
  }),
  async execute(input, ctx) {
    const caller = draftCaller(ctx);
    if (!caller || !("dmId" in caller)) return { found: false, reason: "only in a private DM with the operator" };
    const reply = await callDraftDesk(caller, { action: "edits", ...(input.issue ? { issue: input.issue } : {}) });
    if (!reply.ok) return { found: false, reason: reply.reason };
    return reply.body;
  },
});
