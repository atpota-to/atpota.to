import { defineChannel, POST } from "eve/channels";
import { secretMatches } from "../lib/bluesky";
import { FREE_RANGE_AUTHENTICATOR, WanderRequest, buildWanderPrompt, postWanderDone } from "../lib/free-range";

/**
 * Free range: the droplet (mentions/src/free-range.js) asks Poe to wander, one session per
 * wander, and nobody is on the other end. Poe looks around and suggests posts with
 * suggest_post; the droplet DMs each to the operator, who decides. Poe's last message goes
 * to the droplet's log. See lib/free-range.ts.
 */
export default defineChannel({
  turnPolicy: "queue",
  // What it suggests may be posted once the operator says yes, so nothing private about
  // anyone is recalled here: its public-safe self notes, its journal, and its own interests.
  audience: () => "public",
  state: { note: "" },
  context(state) {
    return { state };
  },
  routes: [
    POST("/free-range/wander", async (request, { from, waitUntil }) => {
      if (!secretMatches(request.headers.get("x-atpotato-secret"))) {
        return new Response(null, { status: 401 });
      }
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return new Response(null, { status: 400 });
      }
      const parsed = WanderRequest.safeParse(body);
      if (!parsed.success) return new Response(null, { status: 400 });
      const wander = parsed.data;

      waitUntil(from(wander.wanderId).send(buildWanderPrompt(wander), {
        auth: {
          authenticator: FREE_RANGE_AUTHENTICATOR,
          principalType: "service",
          principalId: "atpotato-free-range",
          attributes: { wanderId: wander.wanderId },
        },
      }).then(() => undefined));
      return new Response(null, { status: 202 });
    }),
  ],
  events: {
    "turn.started"(_event, channel) {
      channel.state.note = "";
    },
    "message.completed"(event, channel) {
      if (event.message) channel.state.note = event.message;
    },
    async "turn.completed"(event, channel, ctx) {
      const caller = ctx.session.auth.current;
      const wanderId = caller?.attributes?.wanderId;
      if (caller?.authenticator !== FREE_RANGE_AUTHENTICATOR || typeof wanderId !== "string" ||
          channel.continuation?.token !== wanderId) return;
      await postWanderDone({ key: `${ctx.session.id}:${event.turnId}`, wanderId, text: channel.state.note.trim() });
    },
  },
});
