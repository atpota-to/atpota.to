import { defineTool } from "eve/tools";
import { z } from "zod";
import { APP_DOMAIN, APP_PAGE, WEATHER_AUTHENTICATOR, WEATHER_PAGES, WEATHER_PAGE_NAMES, weatherPageUrl } from "../lib/weather-post";

// This tool only chooses; it sends and posts nothing. The weather channel
// (channels/weather.ts) reads the choice off this call's result and hands it to the
// droplet with the draft, which links that page of the report under the post and shows
// its card (mentions/src/weather-posts.js). Anywhere but a weather moment it does nothing.
export default defineTool({
  description:
    "Only when your weather station has handed you a weather moment to post about: say which page of the " +
    "weather report your post is about, so the link card under it opens that page and shows its picture " +
    "instead of the whole report. Call it when the post is mostly about one part of the report, before " +
    "you answer; if you call it again, the last call counts. Skip it for a post about the sky as a whole. " +
    `A post mostly about one app outside bluesky: choose "${APP_PAGE}" and give that app, and the picture shows it ` +
    "on its own, with its accounts and records, as long as the post names it and the station heard it in the last 24 hours. " +
    "The pages: " +
    Object.entries(WEATHER_PAGES).map(([page, what]) => `"${page}" is ${what}`).join("; ") + ".",
  inputSchema: z.object({
    page: z.enum(WEATHER_PAGE_NAMES).describe("the page of the weather report the post is about"),
    app: z.string().max(127).regex(APP_DOMAIN).optional()
      .describe(`only with "${APP_PAGE}": the app outside bluesky the post is about, as the station names it (its domain, lowercase, e.g. "standard.site")`),
  }),
  async execute(input, ctx) {
    const caller = ctx.session.auth.current;
    if (caller?.authenticator !== WEATHER_AUTHENTICATOR || caller.principalType !== "service" ||
        typeof caller.attributes?.momentId !== "string") {
      return { chosen: false, reason: "only for a weather post your station asked you for" };
    }
    const app = input.page === APP_PAGE ? input.app ?? null : null;
    return {
      chosen: true,
      page: input.page,
      url: weatherPageUrl(input.page),
      ...(app ? { app } : {}),
      ...(input.app && !app ? { note: `only the "${APP_PAGE}" page's picture shows an app on its own, so this one shows none` } : {}),
    };
  },
});
