import { defineEval } from "eve/evals";
import { assertBlueskyPost, mention } from "./shared";

/**
 * The other side of named-in-passing: a stranger names Poe mid-sentence, but to
 * hand it the question. That is an invitation, and staying quiet would be the
 * mistake.
 */
export default defineEval({
  description: "Named in passing as the one who might know, Poe answers.",
  tags: ["bluesky", "voice"],
  async test(t) {
    await t.send(
      mention("anyone know what a lexicon actually is in atproto? maybe @poe.atpota.to can help", {
        address: "passing",
        thread: [
          { author: "someone.example", authorDid: "did:plc:evalfriend", you: false,
            text: "i keep seeing 'lexicon' in every atproto thread and i'm too afraid to ask" },
        ],
      }),
    );
    t.succeeded();
    assertBlueskyPost(t);
    t.judge.autoevals
      .closedQA("explains what an atproto lexicon is (a schema for a kind of record or API call)")
      .label("answers the question")
      .atLeast(0.7);
  },
});
