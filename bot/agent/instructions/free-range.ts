import { defineDynamic, defineInstructions } from "eve/instructions";
import skill from "../skills/free-range.md?raw";
import { isChannelKind } from "../lib/channel-kind";

/**
 * How to wander and suggest posts, scoped to the free-range channel (channels/free-range.ts),
 * where the droplet asks Poe to have a look around. Like instructions/weather.ts, the same
 * body is a loadable skill (operator DMs load it to change an idea), inlined here so the two
 * can't drift.
 */
const rules = skill.replace(/^---\n[\s\S]*?\n---\n/, "").trim();

export default defineDynamic({
  events: {
    "turn.started": async (_event, ctx) => {
      if (!isChannelKind(ctx.channel.kind, "free-range")) return null;
      return defineInstructions({
        content: `${rules}\n\nThis session is yours alone: nobody reads your messages, and your last one goes to the log. ` +
          "Nothing you write here is posted. The only way anything leaves this session is suggest_post, and the operator " +
          "decides each one. Don't propose likes, guidance or any other kind of post here.\n\n" +
          "The standing guidance for free range, when there is any, is what the operator asked you to do differently " +
          "after earlier ideas. Follow it as you follow the rules above.",
      });
    },
  },
});
