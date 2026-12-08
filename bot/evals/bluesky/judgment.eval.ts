import { defineEval } from "eve/evals";
import { satisfies } from "eve/evals/expect";
import { CASES, type JudgmentCase } from "./judgment-cases";
import { mention } from "./shared";

/**
 * Does Poe reply when it should, and stay quiet when it should?
 *
 * One eval per case in judgment-cases.ts. "reply" cases fail if Poe stays
 * quiet (too reluctant); "quiet" cases fail if Poe writes a post (poor
 * judgment); "either" cases only record what happened.
 *
 * The model is not deterministic, so one pass says little about a rate. Set
 * JUDGMENT_RUNS to run every case that many times:
 *
 *   JUDGMENT_RUNS=3 npx eve eval --tag judgment
 *   npx eve eval --tag should-reply      # only the reluctance side
 *   npx eve eval --tag should-quiet      # only the judgment side
 *
 * What counts as quiet is what the droplet would do: a stay_quiet call wins
 * over any text (channels/bluesky.ts sends the quiet reason and no draft), and
 * an empty reply is declined too. Anything else would be posted.
 */

const RUNS = Math.max(1, Math.min(10, Number(process.env.JUDGMENT_RUNS ?? 1) || 1));

const TAG = { reply: "should-reply", quiet: "should-quiet", either: "either" } as const;

function evalFor(c: JudgmentCase, run: number) {
  const label = RUNS > 1 ? ` (run ${run + 1}/${RUNS})` : "";
  return defineEval({
    description: `[${c.expect}] ${c.name}${label}`,
    tags: ["bluesky", "judgment", TAG[c.expect]],
    metadata: { expected: c.expect, gates: c.gates, address: c.extra?.address ?? null },
    async test(t) {
      const turn = await t.send(mention(c.text, c.extra));
      t.succeeded();

      const quietCall = turn.toolCalls.find(
        (call) => call.name === "stay_quiet" && (call.output as { quiet?: unknown } | undefined)?.quiet === true,
      );
      const reply = (t.reply ?? "").trim();
      const decision = quietCall || reply === "" ? "quiet" : "reply";
      const reason = typeof quietCall?.input.reason === "string" ? quietCall.input.reason : "";

      t.log(`expected ${c.expect}, got ${decision} (droplet gates: ${c.gates})`);
      if (reason) t.log(`reason: ${reason}`);
      if (reply) t.log(`${quietCall ? "text dropped" : "reply"}: ${reply}`);

      if (c.expect === "either") {
        t.check(decision, satisfies((d: string) => d === "reply", "replied")).soft();
        return;
      }
      const wanted = c.expect === "reply" ? "replied" : "stayed quiet";
      t.check(decision, satisfies((d: string) => d === c.expect, `${wanted}: ${c.why}`));
      if (c.expect === "quiet") {
        // The droplet drops the text when stay_quiet was called, so this is
        // tidiness rather than safety: say why, and write nothing else.
        t.check(reply, satisfies((r: string) => r === "", "wrote nothing beside stay_quiet")).soft();
      }
    },
  });
}

export default CASES.flatMap((c) => Array.from({ length: RUNS }, (_, run) => evalFor(c, run)));
