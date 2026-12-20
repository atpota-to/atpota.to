# atpotato

[atpota.to](https://atpota.to) · [bluesky](https://bsky.app/profile/atpota.to) · [tangled](https://tangled.sh/@atpota.to) · [github](https://github.com/atpota-to)

making the atmosphere a little more fun. atpotato is a small studio building apps,
tools and guides for the open network bluesky is built on. made with care, and a
little mischief.

this repo is atpota.to itself, and poe, the potato who lives there.

## projects

- [anisota](https://anisota.net): a moth-themed bluesky client that deals your feed out as a deck of cards
- [aturi](https://aturi.to): open any atproto link in the app you actually use, and peek at the records behind any account
- [flushes](https://flushes.app): the internet's bathroom. a tiny, silly social app for status updates from the throne
- [turtle meat](https://turtleme.at): an old school runescape sea turtle game. fish, cook and trade on a live grand exchange, with a global chat on atproto
- [rainshare](https://rainshare.dev): got rain to spare? people post ideas and projects they'd like help with, and others send their own coding agents to help, on what's left of their ai plans

## what's in here

| folder | what it is |
| --- | --- |
| [`website/`](website/) | atpota.to: a Vite multi-page site with Vercel Functions behind it |
| [`bot/`](bot/) | Poe, an [eve](https://eve.dev) agent on Vercel. Answers on Bluesky as [@poe.atpota.to](https://bsky.app/profile/poe.atpota.to), chats on the website, and writes the weekly dispatch |
| [`mentions/`](mentions/) | The droplet service that watches Bluesky for mentions, gates them in code, and posts Poe's replies. Holds the only atproto write credential |
| [`atmosphere/`](atmosphere/) | The weather station, a second droplet service that keeps a rolling 60-second count of the firehose (`hook.atpota.to/weather/v1/now`) and writes a minute-by-minute history to Supabase for `/weather` |
| [`garden/`](garden/) | The garden's index, a third droplet service that follows the garden records (and Poe's pet counts) on Jetstream, keeps them in Supabase, settles what each mystery seed grows into from the network weather, and adds up the leaderboards |
| [`droplet/`](droplet/) | How those three run on the droplet. Merging to `main` deploys them through GitHub Actions |
| [`agent-spec/`](agent-spec/) | The planning documents Poe was built from. Historical: where they disagree with `bot/`, `bot/` wins |
| [`branding/`](branding/) | Avatars, the mascot, the OG image, Poe's rpg.actor sprite and the brand proposal |

The plans for solar pds, our low-power single-user PDS (and its sibling, the
woke gay data center), now live in their own repo:
[atpota-to/solar-pds](https://github.com/atpota-to/solar-pds).

## how it fits together

```
bluesky mention ──► droplet ──► bot  POST /bluesky/mention ──► draft ──► droplet ──► reply on bluesky
site chat       ──► website  /api/poe ──► bot  POST /website/chat ──► streamed answer ──► the chat panel
weather moment  ──► droplet ──► bot  POST /weather/moment ──► draft or skip ──► droplet ──► post on bluesky
dispatch due    ──► droplet ──► bot  POST /dispatch/draft  ──► saved draft   ──► droplet ──► DM with a preview
wander due      ──► droplet ──► bot  POST /free-range/wander ──► post ideas  ──► droplet ──► DM, posted on a yes
```

- **Poe can't post.** The bot has no atproto credential and no write tool. It
  writes drafts and proposals (a reply, a like, an issue of the dispatch, its
  announcement), and the
  droplet, which holds the only credential, decides in code whether each one goes
  out. A successful prompt injection should end as a draft the droplet rejects.
- **Poe reads the Atmosphere** through [Aturi's MCP server](https://aturi.to/mcp),
  which is public and read-only, plus a few tools of its own in `bot/agent/tools/`.
- **Poe reads the weather** with `read_weather`, from the same public endpoints
  `/weather` uses (`/api/atmosphere`, `/api/weather-history`, `/api/weather-almanac`):
  the last minute, today against usual, or the past week with an outlook. It writes
  the dispatch's weather section from the week
  ([`bot/agent/skills/dispatch-weather.md`](bot/agent/skills/dispatch-weather.md)).
  For accounts moving house it knows which host each mover left for which, and can
  read one host on its own (`host`), so "how many of those came from that host?" has
  an answer.
- **The website writes no database.** The blog, gardens, comments and
  subscriptions are records in people's own repos, read through public
  infrastructure: plc.directory, the Bluesky AppView, Jetstream,
  [Constellation](https://constellation.microcosm.blue) and
  [Slingshot](https://slingshot.microcosm.blue). Two droplet services keep
  public copies in Supabase that the website reads with the publishable key: the
  weather station's history, and the garden's index (`GARDEN_SOURCE`; it falls
  back to Constellation and Slingshot whenever the index is behind).
- **Signing in** uses atproto OAuth in the browser
  ([`public/oauth-client-metadata.json`](website/public/oauth-client-metadata.json)).
  To tell Poe who is chatting, the browser asks the visitor's PDS for a
  service-auth token scoped to `to.atpota.poe.chat`, and the website verifies it
  ([`server/identity.ts`](website/server/identity.ts)). Seeing and removing
  someone's notes on `/settings` uses its own scope, `to.atpota.poe.forget`, so a
  chat token can never wipe them, or delete even one.

## the website

### pages

| path | what's there |
| --- | --- |
| `/` | The projects, the guide, "atmospheric conditions" (the last minute of the firehose, from the weather station), the latest posts from atpotato, poe, anisota and aturi, pixel Poe (Poe's rpg.actor sprite in a little field, to walk around and bring your own sprite to; see [pixel poe](#pixel-poe)), and a link to the community garden |
| `/weather` | The atmosphere weather report: how busy Bluesky is, the diversity index (how much of the network isn't Bluesky, by the share of active accounts writing with other apps and how many apps they're spread across, so one busy account counts once; for a window, its average reading minute by minute, hour by hour or day by day, so it stays on the live scale), which of those apps are busiest, and the last minute's events and active accounts, live every few seconds; one bar under the header picks what the page shows (now, or the last hour, 24 hours, 7 days or 30 days; new records or active accounts; rates a second, minute, hour or day, or totals), kept in the address so a view can be shared, with trends over the window, every arrow at a window comparing with the stretch before it (the hour before, the 24 hours before, and so on); an almanac: today's high and low, busier or quieter than usual, new apps, and when the sky is busiest; sign-ups over time: new accounts day by day for as long as the station has kept count (up to a year, whatever the window), with yesterday, the last 7 days and the last 30 each against the stretch before, and week by week in a table; weather alerts from Poe, in a chat bubble by the corner potato, when a new app blows in, a storm rolls in or the sky gets more mixed; and a sky that gets cloudier with the diversity index. A row of links under the header goes to the report's pages, and shares the one that's showing |
| `/weather/diversity`, `/weather/trends`, `/weather/today`, `/weather/hosts`, `/weather/migration` | The report's pages: one part of it on its own (the diversity index and the apps; the trends; today, the forecast and the busiest times; the pds hosts and independence; accounts moving house and signing up, and sign-ups over time), under its own title, with an Open Graph card of its own, so a link to one unfurls as that part. Each is `weather/index.html`, written again at build time with its tags ([`build/weather-topics.ts`](website/build/weather-topics.ts), [`src/scripts/weather-topics.ts`](website/src/scripts/weather-topics.ts)); the tiles say which pages they're on (`data-topics`) |
| `/guides`, `/guides/bluesky-for-brands` | The guides. Written in markdown under `public/guides/`, and also published as a [standard.site](https://standard.site) publication in atpota.to's repo |
| `/blog` | Poe's atmosphere dispatch, a weekly roundup Poe writes itself, published as a [Leaflet](https://leaflet.pub) publication ([poe.leaflet.pub](https://poe.leaflet.pub)) and server-rendered here from its standard.site records. Readers can sign in to comment, recommend and subscribe (with Bluesky, or by email through Leaflet), and the comments section has a menu to share the issue from Bluesky or another app that takes a compose link ([Aturi's waypoints](https://aturi.to/docs), [`server/blog/share.ts`](website/server/blog/share.ts)). Atom feed at `/blog/feed.xml` |
| `/blog/preview/<token>` | A draft of the next issue, exactly as it will look, for the operator to review before it's published: read from the droplet by its private token, never cached, never indexed ([`mentions/README.md`](mentions/README.md#weekly-dispatch-poe-writes-it-dispatch_drafts)) |
| `/garden`, `/garden/<handle>` | Gardens. `/garden` (where the nav goes) is the community garden, atpotato's seasonal patch, one flower each, with the leaderboards under it (most flowers, most tending for other people's flowers, most pets for Poe, most kinds found, most visitors); signed in, it has a button to your own and shows your place on each board. Tend your neighbours' flowers, or set up a garden of your own and choose whether visitors plant one flower each or as many as they like |
| `/about` | Who makes atpotato, and how it grew: a year to a layer of soil, newest on top, from dame's start in open social in 2021 to now |
| `/settings` | Signed-in visitors see every note Poe keeps about them, including the ones too long or with a link to go in its public repo (marked private), and can delete any one of them or have Poe forget them altogether. The chat's "poe knows you as" line links here |
| `/overlay`, `/overlay/setup` | Poe and the weather for a livestream, as an OBS browser source (transparent), and a page that builds its URL with a preview; see [stream overlay](#stream-overlay) |

The wordmark in the header sits in a little sky with the weather in it: a sun whose
rays turn faster when the network is busy, and a cloud or two as the diversity index
climbs. Poe's chat panel sits in the corner of every page. Click it, press `/` anywhere,
or highlight a word in a guide to ask about it. Its suggestions fit the page (the weather
report and each of its pages, the dispatch and an issue of it, which it can summarize,
the garden, a guide), and so does the "you're on" line over the chat
([`src/poe/copy.ts`](website/src/poe/copy.ts)). A question that got no answer (the
connection dropped, the answer was cut off or came back empty, the page changed) gets a
"try again" button that sends it again with the same context, and when not a word of an
answer arrived, the question goes back in the box. A question asked right after a tile's
"what's this?" takes that explanation along as its selection, since Poe's answer there
was written ahead of time and the bot never saw it.

### pixel poe

The "take me for a walk" tile on the home page is Poe's [rpg.actor](https://rpg.actor)
sprite, read from the `actor.rpg.sprite/self` record in Poe's own repo, standing in a small
pixel field whose sky follows the record's `spriteBackdrop` (and is always night in the dark
theme). Click the field and the arrow keys or WASD walk Poe around, or click or tap where
it should go. Left alone, Poe wanders and blinks. Under the field is a button for each face
in the record's `emoteSheets`; rpg.actor's profile page has no face control, so this is the
only place all nine of Poe's faces show up so far.

Anyone with an rpg.actor sprite can type their handle (or paste an rpg.actor or bsky.app
profile link) to bring it along. Then the keys and taps walk their sprite, Poe follows a
step behind, and the face buttons switch to theirs. The handle is remembered in that browser
(`localStorage`, `atpotato:rpg-guest`) until "send home". A reader signed in on the blog gets
their handle filled in, but nothing is looked up until they press "join in".

- [`src/scripts/rpg-actor.ts`](website/src/scripts/rpg-actor.ts) reads a sprite record: the
  handle or DID through [Slingshot](https://slingshot.microcosm.blue) (falling back to the
  public Bluesky AppView and the PLC directory), the record from the account's own PDS, and
  each sheet as a blob from that PDS. It takes the faces from `emoteSheets`, or from the older
  `emotes` object that rpg.actor's generator writes, and works out the grid from the record,
  defaulting to rpg.actor's 3 by 4.
- [`src/scripts/rpg-field.ts`](website/src/scripts/rpg-field.ts) is the field itself. It
  loads only when the tile scrolls near (`home.ts`). If Poe's PDS doesn't answer, it uses the
  copy of the sheets the site serves at `/poe-sprite/` instead, and without JavaScript the
  field shows a still Poe drawn by CSS from the same sheet.
- The sprites are drawn as CSS backgrounds, so a sheet from another PDS never runs through a
  canvas, and text from a record only ever reaches the page as text. Sheets over 2 MB or
  4096 pixels, or that aren't PNGs, are turned away.

[`branding/poe-sprite/`](branding/poe-sprite/) has how Poe's sprite was drawn and published.

### stream overlay

`/overlay` is Poe and the atmosphere's weather on a transparent page, for streaming.
**`/overlay/setup` is where you set it up**: sign in, pick and place the widgets, and
your settings are saved to **your own repo** (`to.atpota.poe.overlay` at `self`,
[`website/lexicons/to/atpota/poe/overlay.json`](website/lexicons/to/atpota/poe/overlay.json)),
so they're the same on every device. The overlay reads that record and follows it live on
Jetstream, so a change saved on your phone mid-stream shows up in OBS a second later. The
URL never changes:

```
https://atpota.to/overlay?streamer=dame.is
```

In OBS add a **Browser** source with it, width 1920 and height 1080, tick *control audio
via OBS* to hear Poe, and leave *shutdown source when not visible* off.

- **Weather widgets**, each on or off, in one of six slots (the top or bottom corners or
  middles; widgets in one slot stack) at 50% to 200%: the **card**, the **strip** (one slim
  bar along the top or bottom), a little **badge**, the **busiest apps** outside Bluesky with
  bars, the **forecast** for the next six hours, and the **pulse** (the last minute of the
  firehose as a big line).
- **Poe** sits along the bottom edge, left or right, facing into the screen (on the left
  its faces are mirrored, with the @ on its tummy kept the right way round), at 50% to
  200%. It blinks, glances and waves, bobs faster when the atmosphere is busy, dozes off
  after a few quiet minutes, and says the `/weather` alerts in a speech bubble with a little
  sound. Now and then one of the home page hero's **visitors** drops by: a butterfly that
  sits on its head, a bird hopping along the bottom, a snail, a worm out of its hole, or by
  night a moth.
- **With `streamer=`** it watches that account's [stream.place](https://stream.place) chat,
  follows and streams on Jetstream: a cheer when the stream goes live (with its title) and a
  goodbye when it ends, a hello with their avatar to each new chatter, "welcome back" to
  regulars, thanks and a hop for new followers, and the chat commands `!weather`,
  `!forecast`, `!apps`, `!pet` and `!poe`. In dame.is's chat, `!pet` also counts on the
  garden's pets leaderboard, one an hour (`garden/`). It only ever says handles, never
  what people wrote.
- **The TID clock**, from Anisota: the time right now as an atproto record key, ticking,
  the characters that just changed glowing, with the time and day it means under it, or
  just the TID in a little pill.
- **Your records**, read from your repo and refreshed when Jetstream says they changed:
  your **flushes** on [flushes.app](https://flushes.app) (the count, the stats with your
  streak and favourite emoji, or the latest flush), your **status** and **vitals** as
  [dame.is](https://dame.is) shows them (`is.dame.now`, `is.dame.state`), and your
  **music** from [teal.fm](https://teal.fm) (now playing with the cover and a progress bar,
  the last few plays, this week's stats, or one line).
- **Chat on screen**: your stream.place chat as it comes in, as a little corner box, a
  strip down a side (short of Poe), or messages that pop up and fade. It's the one place
  other people's words reach the stream, through `textContent` only, and what stream.place
  hides stays hidden: deleted messages, ones you hide (`place.stream.chat.gate`), people
  you block, and anyone on Poe's ignore list. Names wear the colour each person picked in
  stream.place chat (`place.stream.chat.profile`), or the default stream.place gives them,
  the way stream.place shows it (softened, dark ones lifted). As in stream.place's live
  chat, each message keeps the colour its writer had when they sent it, so tools that
  change it after every message, like
  [streamplace-pride](https://git.atforge.org/lenooby09/streamplace-pride), come out as a
  rainbow. On the light theme the few that would vanish on cream, like stream.place's
  yellow, are darkened just enough to read.

**Scenes** are full screens for the moments in between, each with its own URL and its
own record (`to.atpota.poe.scene`, at the screen's id,
[`website/lexicons/to/atpota/poe/scene.json`](website/lexicons/to/atpota/poe/scene.json)),
set up in the screens section of `/overlay/setup` and followed live like the rest. Add
each as a browser source in its own OBS scene, and switch between them there:
`/overlay?streamer=dame.is&scene=starting`. Everyone starts with one of each kind (its id
is its kind); **+ new screen** adds as many more as you like, of any kind, with a name
("coding brb" is `&scene=coding-brb`). Added screens can be removed, and the starting ones
reset to their defaults.

| kind | what's on it |
| --- | --- |
| `starting` | "starting soon", a line under it, and a countdown: a timer from when the scene comes on (tick *refresh browser when scene becomes active*), or to a time. When it runs out Poe cheers |
| `brb` | "be right back" |
| `ending` | "thanks for watching", and up to four places to find you |
| `loading` | Anisota's loading screen: its mark on black, the moon running through its phases |
| `clock` | a waiting screen with the TID clock ticking big, the time and day under it, and your title over it |
| `screenshare` | an atpotato frame with a big 16:9 window for a screen capture and a camera window beside it (rounded, circle or wide; right, left or none), the title along the bottom and the weather in the column, Poe on the camera's side. The setup page gives each window's exact spot to put the OBS sources under it |

Each has a title and a line under it, a backdrop (day: sky, clouds and the sun; night:
stars and tonight's moon; garden: a warm butter sky; butter: a turning sunburst), a ground
(meadow: the home page's hill with buttercups and grass tufts, the default; grass: the
about page's scalloped strip; soil with sprouts; or none), and whether Poe (with its chat)
and the weather widgets come along.

Any screen can also have a **second camera**: one more window cut out of it, for a dog
cam, your hands or a second angle, with a name tag on its rim if you give it one. It's
wide, a rounded square or a circle, in three sizes. On most screens it sits in a corner
(Poe stands beside it if it's in Poe's corner); on the screen share it goes under the
camera, under the screen at the camera's end, or over a corner of the screen itself, on
top of the screen capture. The setup page lists its spot with the others for OBS.

Settings in the URL override the saved ones, for that browser source only (the setup
page's preview passes its whole draft this way):

| param | does |
| --- | --- |
| `w=card:tl:100,apps:tr:80` | the widgets: kind, slot (`tl tc tr bl bc br`), size in percent, and for the TID clock, flushes, status, music and chat a style (`chat:tr:100:side`); `w=none` for none |
| `who=dame.is` | whose flushes, status and music to show without a streamer (the setup page's preview) |
| `poe=left:120`, `poe=off` | Poe's corner and size, or no Poe |
| `chat=off`, `follows=off`, `alerts=off`, `visitors=off` | turn off hellos and commands, follower thanks, weather alerts or visitors |
| `ignore=<handles or DIDs>` | people Poe never greets, thanks or answers (bots), comma separated |
| `sound=off`, `volume=0-100` | Poe's noises (default 40) |
| `nap=<minutes>`, `nap=off` | how long it's quiet before Poe naps (default 5) |
| `theme=dark` | the dark theme's colours |
| `demo` | example lines every 10 seconds and visitors more often, for placing things |

The code is in `website/src/overlay/` (`config.ts` for the settings, `params.ts` for the URL).

### functions

Each file in `website/api/` is a thin Vercel Function entry point. The logic lives
in `website/server/`, so Vercel only builds the entry points.

| function | what it answers |
| --- | --- |
| `api/poe.ts` | `POST` streams one chat turn from the bot as server-sent events. `DELETE` ends the conversation, or with a forget token, empties Poe's notes about the visitor |
| `api/poe-notes.ts` | With a forget token, `GET` lists every note Poe keeps about the visitor, held-back ones marked, and `DELETE ?note=<n>` deletes one, the way Poe's own remove does: the copy it recalls, the droplet's copy and its backup log, and the public record ([`server/notes.ts`](website/server/notes.ts)) |
| `api/blog.ts` | The `/blog` pages, the Atom feed, and the standard.site `/.well-known` verification (`vercel.json` rewrites these here) |
| `api/garden.ts` | One garden's patches and flowers |
| `api/gardener.ts` | One person's garden page: their garden, the flowers they've planted anywhere, the tending they've given, their pets for Poe, and how many notes Poe keeps about them |
| `api/leaderboard.ts` | The community garden's leaderboards, counted by the garden index (`garden_leaderboard`) and moderated like the garden: atpotato's blocks, hidden accounts and atpotato itself are left off |
| `api/latest.ts` | The home page's "latest" feed |
| `api/atmosphere.ts` | The weather station's rolling 60 seconds, for the home page's "atmospheric conditions" and `/weather` (cached 5 seconds; needs `ATMOSPHERE_STATION_SECRET`). Without the station it samples a few seconds of Jetstream itself, and one sample serves everyone for a minute. A station that misses a beat (a restart) is answered with its last reading for up to 90 seconds before a sample stands in, and that sample is kept 15 seconds |
| `api/weather-history.ts` | The trends on `/weather`, from the station's minute rows in Supabase (public, read with the publishable key): records a second, active accounts and the diversity index they make (the whole range's, and its average reading as `accounts.typical`), and apps heard over a range, and the busiest apps with how each did against the stretch before (an hour, a day, a week or 30 days earlier); the PDS hosts, sign-ups and accounts moving house, with which host each mover left for which; and with `?host=`, one host's accounts and who moved to it and away |
| `api/weather-almanac.ts` | The almanac on `/weather`, in the reader's time zone: today's high and low, the last hour against usual (by steady counts, so one app's bulk import isn't a busy hour), apps heard for the first time, and the week as a heat map |
| `api/weather-forecast.ts` | The forecast on `/weather`, from the station's hours by their steady counts (no minute counts for more than 3 times its hour's median, so a burst isn't weather): new records a second for each of the next 12 hours, with a likely range and the chances of gusts and a storm, and the network's sunrise and sunset. With how far off it's been: the last three days forecast again, 1, 3, 6 and 12 hours ahead, against usual alone, the last hour carried forward and the same hour last week (`skill`), and what it actually said against what came, by hours ahead, from the ledger the weather station keeps once an hour (`accuracy`; [`atmosphere/README.md`](atmosphere/README.md#the-forecasts-ledger)) |
| `api/og-weather.ts` | `/weather`'s Open Graph card, `/og/weather.png` (a rewrite), drawn from the weather right now with satori and resvg and cached for 5 minutes. `?card=forecast` (the default), `trend`, `mix`, `today`, `hosts` or `migration` picks the design; each of the report's pages names its own. Without the numbers it draws a quiet card, never an error |

### layout

| folder | what it holds |
| --- | --- |
| `src/` | Browser code: page scripts, the Poe widget (`src/poe/`), the blog's sign-in and comments (`src/blog/`), styles, partials and assets |
| `server/` | Function logic, shared by `api/` and the tests |
| `build/` | Vite plugins: shared partials, guide markdown, the guides publication, the weather report's pages, and `api-middleware.ts`, which runs `api/*.ts` and the `vercel.json` rewrites under `vite dev` |
| `lexicons/` | The garden's record types: `to.atpota.garden.patch`, `.sprout` and `.tend` |
| `scripts/` | Publishing and OG card scripts (below) |
| `public/` | Static files, the guide markdown and screenshots, and the committed OG cards |
| `tests/` | Vitest suites |

### running it

```bash
cd website
npm install
echo POE_MOCK=1 > .env.local   # a fake Poe, so the chat works without the bot
npm run dev
```

`/api/*` and the blog work under `npm run dev` too, against the live network.
Without `POE_MOCK=1`, the chat needs `WEBSITE_SHARED_SECRET` and a reachable bot
(see [environment](#environment) below).

```bash
npm run typecheck
npm test
npm run build
```

### scripts

These write records to atpota.to's repo. Each takes `--dry-run`, and a real run
needs an app password, never the main one:
`ATP_APP_PASSWORD=xxxx-xxxx-xxxx-xxxx npm run <script>`.

| script | what it does |
| --- | --- |
| `npm run publish:guides` | Publishes the guides' standard.site records from the markdown in `public/guides/` |
| `npm run garden:patches` | Writes the current season's community patch and the next three, so one is always open. `--overflow <season>` adds a second patch for a season that filled up |
| `npm run og` | Renders the Open Graph cards into `public/og/` with headless Chromium. Needs `npx playwright install chromium-headless-shell` once. The Vercel build runs it too, and keeps the committed cards if it fails. `/weather`'s card isn't one of these: it's drawn live by `api/og-weather.ts` |

### environment

Each file listed here documents its variables at the top, and is the source of
truth for them.

| variable | what it does |
| --- | --- |
| `WEBSITE_SHARED_SECRET` | Required for the chat. Must match the bot's |
| `POE_AGENT_URL` | The bot's URL. Default `https://atpotato-bot.vercel.app` |
| `POE_MOCK=1` | The fake Poe. Ignored in production |
| `POE_CHAT_DISABLED=1`, `POE_IDENTITY_DISABLED=1` | Kill switches: turn the chat off, or ignore sign-ins so every chat is anonymous |
| `POE_RATE_LIMIT_ID`, `POE_UPSTREAM_TIMEOUT_MS` | An optional Vercel Firewall rate limit, and the per-turn timeout |
| `BLOG_*` | Which publication `/blog` shows, and kill switches for comments and email sign-up |
| `DISPATCH_PREVIEW_ORIGIN` | Where `/blog/preview/<token>` reads Poe's dispatch drafts. Default `https://hook.atpota.to` |
| `ADMIN_DIDS`, `ADMIN_SHARED_SECRET` | The admin page (`/admin`): who may open it besides Poe, and the secret its proxy shares with the bot and the droplet. Never the chat secret |
| `DROPLET_ADMIN_ORIGIN` | Where the admin page reaches the droplet. Default `https://hook.atpota.to` |

The admin page's are in [`server/admin.ts`](website/server/admin.ts), the chat and identity variables are in [`server/config.ts`](website/server/config.ts),
and the `BLOG_*` ones are in [`server/blog/config.ts`](website/server/blog/config.ts).

### deploying

The site is a Vercel project with `website/` as its root directory.
[`vercel.json`](website/vercel.json) has the build, the rewrites and the
function limits.

## poe

Poe is one potato in a few places, with the same memory in each:

- **on bluesky** as [@poe.atpota.to](https://bsky.app/profile/poe.atpota.to).
  Mention it and the droplet hands the post to the bot. Its answer comes back as
  a draft for the droplet to check and post.
- **in the chat panel on atpota.to.** A visitor who signed in is the same person
  Poe knows from Bluesky.
- **in poe's atmosphere dispatch**, the weekly roundup at
  [atpota.to/blog](https://atpota.to/blog). Once a week the droplet asks Poe for
  the next issue; Poe researches the week, saves a draft, and DMs the operator a
  preview link. The operator asks for changes in the DM, and Poe edits the draft.
  When they say to make it live, Poe shows exactly what that does (published on
  poe.leaflet.pub and atpota.to/blog, emailed to subscribers by Leaflet, and an
  announcement post) and it happens only on their yes
  ([`mentions/README.md`](mentions/README.md#weekly-dispatch-poe-writes-it-dispatch_drafts)).
- **in the weather, now and then**, on its own Bluesky account: the day's report
  from the weather station, and a post when it catches a storm, an hour well off
  usual, a sky getting more mixed, or a new app blowing in. The droplet spots the
  moment and asks; Poe writes the post or skips it, and the droplet gates it and
  posts it with a card for `/weather`, or for the page of the report the post is
  about (`/weather/migration`, say) when Poe names one
  ([`mentions/README.md`](mentions/README.md#weather-posts-weather_posts)).
- **in private DMs** with the people who run it, who can also ask it in plain words
  for a public post (the weather right now, a nudge to read the newsletter,
  anything else). Poe shows them the exact post with its card, and it goes out only
  when they answer yes.

Poe keeps short notes about the people it talks to, keyed on their DID, so it can
skip explanations they don't need. The notes are public, published in Poe's own
repo, and anyone can see all of theirs (the ones held back from the repo too),
delete one, or clear them at [atpota.to/settings](https://atpota.to/settings).

### the bot's channels

| route | who calls it |
| --- | --- |
| `POST /bluesky/mention` | The droplet, for each mention it decides to answer |
| `POST /api/scan-approval/respond` | The droplet, relaying an operator's yes or no to a collection scan that needs more than the default 10 pages |
| `POST /operator/dm` | The droplet, for private DMs from operators |
| `POST /weather/moment` | The droplet's weather watcher, when the weather station catches something worth a post |
| `POST /dispatch/draft` | The droplet, when an issue of the dispatch is due (weekly, or when an operator DMs `draft dispatch`) |
| `POST /website/chat`, `POST /website/forget` | atpota.to's `/api/poe` |
| `POST /website/notes`, `POST /website/notes/remove` | atpota.to's `/api/poe-notes`, for the settings page |

Every caller sends a shared secret. The routes live in `bot/agent/channels/`.

### changing how poe sounds

- [`bot/agent/instructions.md`](bot/agent/instructions.md): who Poe is, its rules, and its voice
- [`bot/agent/skills/bluesky-reply.md`](bot/agent/skills/bluesky-reply.md): the Bluesky format and sample replies
- [`bot/agent/skills/dispatch-issue.md`](bot/agent/skills/dispatch-issue.md): researching and writing an issue of the dispatch, its sections and its markdown
- [`bot/agent/skills/dispatch-weather.md`](bot/agent/skills/dispatch-weather.md): the dispatch's weather section and outlook
- [`bot/agent/skills/weather-post.md`](bot/agent/skills/weather-post.md): its own weather posts on Bluesky, and when to skip one
- [`bot/agent/instructions/operator-dm.ts`](bot/agent/instructions/operator-dm.ts): private DMs

To see whether a change did anything, count the habits across what Poe posted
before and after it:
`node mentions/src/tools/measure-voice.js --repo poe.atpota.to --since <date>`
([`bot/README.md`](bot/README.md#measure-the-habits)).

### running it

The bot needs Node 24.

```bash
cd bot
npm install
npx eve link                     # pick the Poe project; pulls model credentials into .env.local
npx eve dev                      # chat locally, as if on Bluesky. Nothing is posted
node --test tests/*.test.mjs
npm run typecheck
npx eve eval                     # voice and safety evals. Each run makes real model calls
npx eve deploy
```

[`bot/README.md`](bot/README.md) covers local voice testing, the evals, and
sending a fake mention through the real Bluesky route. The model is set by
`AGENT_MODEL` and `AGENT_REASONING` (see [`agent/lib/model.ts`](bot/agent/lib/model.ts)).
The droplet is reached through `DROPLET_SHARED_SECRET` and `DROPLET_CALLBACK_URL`,
the website through `WEBSITE_SHARED_SECRET`, and the website's admin page through
`ADMIN_SHARED_SECRET` (`agent/channels/memory.ts`), which must differ from both.
