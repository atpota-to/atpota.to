// config.js
// Environment for identity and secrets; a separate, hot-reloaded JSON file for
// the gate thresholds.
//
// The split is deliberate. Secrets belong in the unit's EnvironmentFile and
// change almost never. Thresholds are the numbers you actually want to move at
// 2am while watching the log, and the brief asks for them to be changeable
// without a deploy — so they live in gates.json, which is re-read when its mtime
// changes. A malformed edit keeps the last good values and logs loudly rather
// than taking the service down or, worse, silently reverting to defaults that
// are more permissive than what you had.

import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();

function req(name) {
  const v = process.env[name];
  if (!v || !v.trim()) throw new Error(`Missing required env var ${name}`);
  return v.trim();
}
function opt(name, fallback) {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : fallback;
}
function num(name, fallback) {
  const v = process.env[name];
  if (v == null || !String(v).trim()) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`env ${name} is not a number: ${v}`);
  return n;
}

// --- Jetstream hosts -------------------------------------------------------
// The brief names wss://jetstream.us-east.bsky.network. On 2026-09-18 that host
// answered 503 to both the v2 xrpc path and the v1 /subscribe path from this
// droplet, while us-west served both. So the default is west-first with east as
// a fallback, and JETSTREAM_URL still accepts a single URL for an override.
//
// Consuming more than one host at a time is supported (comma-separate them) and
// is the pattern the other consumers on this box use, because a single instance
// has been observed silently dropping records. Duplicates cost nothing: the
// `seen` table de-dupes on (did, rkey) before anything else happens.
const DEFAULT_JETSTREAM = [
  'wss://jetstream.us-west.bsky.network',
  'wss://jetstream.us-east.bsky.network',
];

function parseJetstream() {
  const raw = opt('JETSTREAM_URL', '');
  if (!raw) return DEFAULT_JETSTREAM;
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

// --- Gate thresholds -------------------------------------------------------
// Defaults are the brief's numbers. Anything in gates.json overrides them.
export const GATE_DEFAULTS = {
  // Our own posts in one thread, then stop. null disables it.
  //
  // Disabled, because it was solving a problem that no longer exists. The brief
  // wrote this when a reply was always exactly one post, so "3 of our posts in
  // a thread" meant "3 exchanges". Now that a long answer can be split across
  // posts, maxPosts caps that, and this was instead ending conversations after
  // three questions -- which is a conversation going well, not a fault.
  //
  // The loop it was guarding against is better handled by botLoopReplies, which
  // is time-windowed and backs off for an hour whether or not the replies are
  // in the same thread.
  threadDepthMax: null,
  // > this many replies to one account inside botLoopWindowMin, then back off.
  //
  // This gate exists to catch another bot in a reply loop, and it has to do
  // that without catching a person who is enjoying the conversation. Rate is
  // the only signal it has, so the window is sized from both:
  //
  //   A person, measured 2026-09-23: testing.dame.is answered within 17-76s of
  //   each reply, 9 replies in 15 minutes, never more than 5 in any 5. At the
  //   old 8-in-15 that tripped the gate, the potato went quiet for an hour, and
  //   "how was your nap?" was dropped in silence.
  //
  //   A bot: the potato takes 5-33s to answer, so a loop with a fast bot on
  //   the other end runs 2 to 8 exchanges a minute, 10 or more in 5.
  //
  // A loop slower than that is left to perAccountPerHour.
  botLoopReplies: 8,
  botLoopWindowMin: 5,          // ... within this window ...
  botLoopBackoffMin: 60,        // ... and we go quiet toward them for this long
  perAccountPerHour: 20,
  // Raised alongside perAccountPerHour: at 15 per person a global of 10 binds
  // first and makes the per-account number decorative. Still far under the
  // protocol's 1,666 records/hour; this exists to stop a runaway, not to ration.
  globalPerHour: 60,
  stalenessMin: 15,             // ignore posts older than this at processing time
  supportedLangs: ['en'],       // a post with no langs at all is NOT filtered
  // The length catch-all in the substance gate, or null to disable it. Applies
  // to mentions only; a reply to one of our posts is judged on whether it is
  // only a pleasantry, which is code, not a threshold (gates/inbound.js).
  //
  // This number depends entirely on WHICH ACCOUNT is being watched, and it has
  // been wrong twice already by being set without that in mind.
  //
  //   A brand account (@atpota.to) gets tagged in roundups, sponsorship
  //   thanks and jokes. Measured 2026-09-21 over its whole 47-day notification
  //   history: a threshold of 80 passed 8 of 12 mentions and NONE was a
  //   question. null -- length off entirely -- passed 3, and later 1 once the
  //   crowd gate landed. For that population the catch-all was pure cost.
  //
  //   A dedicated bot account (@poe.atpota.to) is mentioned in order to be
  //   used. Roundups do not tag it, so the false positives that justified null
  //   mostly disappear, and the risk asymmetry inverts: ignoring a real
  //   question defeats the entire point, while answering a compliment is
  //   merely chatty. 40 lets an unpunctuated question through without
  //   answering "nice" or "cc".
  //
  // 40 is a PRIOR, not a measurement -- there is no traffic for the new
  // account yet. Sit at stage 1 or 2 long enough to collect some, then read
  // the sensitivity table in `npm run stats` and set it from data.
  //
  // Since 2026-12-08 it no longer applies to a mention in passing (our handle
  // mid-sentence, not set off or spoken to): every one of the sixteen such
  // posts Poe answered between 2026-09-29 and 2026-12-07 got through on length
  // alone, and three of them were asking it anything. Those are judged by
  // lacksPassingSubstance instead. It still applies when our handle is in the
  // run of handles a reply opens with, after other people's.
  substanceMinChars: 40,

  // A mention in passing from the people who run Poe (ADMIN_DIDS), or from one
  // of these accounts, is never answered while this is false. Ten of the
  // sixteen passing mentions Poe answered in the ten weeks to 2026-12-07 were
  // theirs, and every one was an announcement or a remark to somebody else.
  // They can still ask by opening with the handle, setting it off ("thanks,
  // @poe.atpota.to!") or using the name ("poe, can you…"). Set it true to hand
  // those posts to the agent and let Poe decide instead.
  answerOperatorsInPassing: false,
  // Accounts the people who run Poe post from, besides ADMIN_DIDS. Only used by
  // the rule above; this grants nothing else. did:plc:qntsxa2i4sb24noi45fx4np2
  // is @atpota.to.
  ownAccounts: ['did:plc:qntsxa2i4sb24noi45fx4np2'],

  // Whether a mention that opens with our handle ("@poe.atpota.to hi", "hey
  // @poe.atpota.to") is judged like a reply to us, answered unless it is only
  // a pleasantry, instead of by the length catch-all above. Right for a bot
  // people tag in order to use: as of 2026-09-24 the length test had dropped
  // "hi" and "I have a question" from two different people, and nothing else.
  // Wrong for a brand account, where a post opening with the handle is as
  // likely to be a shoutout; set it false alongside substanceMinChars null.
  openingMentionsAreAddressed: true,

  // The longest reply, in graphemes, that may end in one of the potato's faces
  // (see faceRules in richtext.js). null lets a face go on anything.
  faceMaxGraphemes: 200,

  // How long to stay quiet toward one account after telling them we are out of
  // answers, so the notice is sent once rather than on every further question.
  cooldownNoticeMins: 60,

  // Likes Poe proposes with appreciate_post (likes.js). The prompt asks it to
  // like only a post that truly stands out; these make sure a chatty day or a
  // talked-into-it turn cannot turn into a stream of likes.
  likesPerHour: 10,
  likesPerAuthorPerDay: 3,

  // Poe's weather posts (weather-posts.js, gates/weather.js). Poe decides whether
  // a moment is worth a post; these decide how often it is asked and how often it
  // may post. A quiet weather vane is better than a chatty one.
  weatherPostsPerDay: 3,        // posted, rolling 24 hours, every kind together
  weatherMinGapMin: 120,        // between two weather posts
  weatherAsksPerDay: 8,         // moments handed to Poe in 24 hours, skips included: the model bill
  // Which moments Poe may be asked about. Remove one to stop it.
  weatherKinds: ['daily', 'storm', 'unusual', 'mixed', 'new_app'],
  // The daily report is asked for once a UTC day, from this hour. null turns it off.
  // 16 is noon in New York and 9 in San Francisco.
  weatherDailyHourUtc: 16,
  // After one of a kind is asked about, the next of that kind waits this long.
  weatherStormCooldownHours: 12,
  weatherUnusualCooldownHours: 12,
  weatherMixedCooldownHours: 24,
  weatherNewAppCooldownHours: 24,
  // ...unless Poe skipped it as a false alarm (gates/weather.js FALSE_ALARM_SKIPS:
  // no data, nothing there on a closer look, one account's batch, an unsayable
  // name). Then the next of that kind waits only this long.
  weatherFalseAlarmCooldownHours: 2,
  // An hour this much busier than usual for it (a ratio), or this much quieter.
  weatherUnusualBusier: 1.4,
  weatherUnusualQuieter: 0.65,
  // A new app is worth asking about once it has written this many records. The
  // station hears a few new apps a day, most of them a handful of test records.
  weatherNewAppMinRecords: 250,
  // ...and once at least this many different accounts have written them. One
  // account's batch (an import, a backfill, a bot, a developer testing their own
  // app) can be thousands of records and still isn't an app blowing in: on
  // 2026-11-07 one account's 5,800 scrobbles went out as a new app. An app the
  // station couldn't count accounts for yet waits until it can. 0 or null turns
  // the check off. The same rule keeps one account's batch out of the new apps
  // shown with every other moment.
  weatherNewAppMinAccounts: 3,
  // The diversity index from which the sky counts as mixed: "high" on the page.
  // A usual minute in October 2026 was about 2.
  weatherMixedMinIndex: 6,
  // A weather post may tag the accounts of the apps it names, up to this many, and
  // only accounts that pass every check in gates/weather.js appAccountProblem (the
  // app's own handle, the namespace's lexicon authority (it, or in the app's own zone
  // a second account under its domain), enough accounts writing it,
  // no pronouns, no labels). 0 turns tagging off.
  weatherMaxTags: 2,
  // An account a weather post tagged isn't offered again for this many days, so a
  // busy app isn't notified every day it's busy.
  weatherTagCooldownDays: 7,
  // A weather post links an app's name, written without the @, to https://<its
  // domain> only when the app passes the same checks as tagging (gates/weather.js
  // appLinkable) and its site answers. Every other name stays plain text. false
  // turns the links off and leaves tagging as it is.
  weatherLinkApps: true,

  maxOtherMentions: 2,
  // A reply may tag the people who run Poe (ADMIN_DIDS), checked by DID at post
  // time (gates/outbound.js operatorMentions), so it can ask them for help.
  // false: a reply tags nobody, as before 2026-11-16.
  replyOperatorTags: true,
  maxGraphemes: 300,            // from the live app.bsky.feed.post lexicon
  maxBytes: 3000,               // ditto
  // How many posts one answer may become. 1 disables threading entirely.
  // Two is the intended ceiling in practice; three exists so a genuinely long
  // explanation is not silently dropped.
  maxPosts: 3,
  // Three, so an answer that lists a few records can link each on its own line
  // instead of inventing one URL that covers them all -- which is what it did
  // when the cap was two and it had four real ones in hand.
  maxLinks: 3,
  replyLangs: ['en'],
};

const gatesPath = path.resolve(root, opt('GATES_FILE', 'gates.json'));
let gateCache = { ...GATE_DEFAULTS };
let gateMtime = 0;
let gateWarned = false;

// The brief names GLOBAL_RATE_PER_HOUR as an environment variable. It is
// honoured under that name and wins over gates.json, so following either the
// brief or the JSON file gives the behaviour it describes. Applied inside
// gates() rather than alongside it, so there is exactly one way to read a
// threshold and no way for a caller to pick the wrong one.
function applyEnvOverrides(g) {
  const n = Number(process.env.GLOBAL_RATE_PER_HOUR);
  return Number.isFinite(n) && process.env.GLOBAL_RATE_PER_HOUR?.trim()
    ? { ...g, globalPerHour: n }
    : g;
}

/** Thresholds, re-read from gates.json whenever that file's mtime changes. */
export function gates() {
  let stat;
  try {
    stat = fs.statSync(gatesPath);
  } catch {
    return applyEnvOverrides(gateCache); // no file: defaults, or last loaded
  }
  if (stat.mtimeMs === gateMtime) return applyEnvOverrides(gateCache);
  try {
    const parsed = JSON.parse(fs.readFileSync(gatesPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      gateCache = { ...GATE_DEFAULTS, ...parsed };
      gateMtime = stat.mtimeMs;
      gateWarned = false;
      // eslint-disable-next-line no-console
      console.log(JSON.stringify({ level: 'info', msg: 'gates reloaded', file: gatesPath }));
    } else throw new Error('gates.json must contain a JSON object');
  } catch (err) {
    if (!gateWarned) {
      gateWarned = true;
      // eslint-disable-next-line no-console
      console.error(JSON.stringify({
        level: 'error',
        msg: 'gates.json unreadable; keeping last good thresholds',
        file: gatesPath,
        err: err.message,
      }));
    }
    gateMtime = stat.mtimeMs; // do not re-log every call for the same bad file
  }
  return applyEnvOverrides(gateCache);
}

// --- Kill switch -----------------------------------------------------------
// Checked immediately before every createRecord, never cached. Two ways to trip
// it, because the point is to go quiet in ten seconds without a deploy:
//   * KILL_SWITCH set in the environment (needs a restart, survives one)
//   * a file at KILL_SWITCH_FILE existing (takes effect on the next post, and
//     `touch` is faster than editing a unit file under pressure)
const killFile = path.resolve(root, opt('KILL_SWITCH_FILE', 'KILL'));

export function killSwitchEngaged() {
  if (process.env.KILL_SWITCH && process.env.KILL_SWITCH.trim() &&
      process.env.KILL_SWITCH.trim().toLowerCase() !== 'false') {
    return 'env';
  }
  try {
    fs.accessSync(killFile);
    return 'file';
  } catch {
    return null;
  }
}
export const killSwitchPath = killFile;

// --- weekly dispatch -------------------------------------------------------
// Issues live in atpota.to's repo, not the potato's, so publishing needs a
// second credential. It is used for site.standard.document writes in this one
// publication and nothing else (atproto.js enforces that), and it is optional:
// without it the announce command still posts, and tells the operator how to
// link the post to the issue by hand.
const DISPATCH_PUBLICATION =
  'at://did:plc:qntsxa2i4sb24noi45fx4np2/site.standard.publication/3myar4h4pls2n';
export const DISPATCH_PAGE_BASES = ['https://poe.leaflet.pub', 'https://atpota.to/blog'];

function flag(name) {
  return opt(name, 'false').toLowerCase() === 'true';
}

function parseDispatch() {
  const publicationUri = opt('DISPATCH_PUBLICATION_URI', DISPATCH_PUBLICATION);
  const pub = /^at:\/\/(did:(?:plc|web):[a-zA-Z0-9._:%-]+)\/site\.standard\.publication\/([a-zA-Z0-9._:~-]{1,512})$/
    .exec(publicationUri);
  if (!pub) throw new Error(`DISPATCH_PUBLICATION_URI is not a site.standard.publication at-uri: ${publicationUri}`);
  const announceUrlBase = opt('DISPATCH_ANNOUNCE_URL_BASE', 'https://atpota.to/blog').replace(/\/+$/, '');
  if (!DISPATCH_PAGE_BASES.includes(announceUrlBase)) {
    throw new Error(`DISPATCH_ANNOUNCE_URL_BASE must be one of ${DISPATCH_PAGE_BASES.join(', ')}`);
  }
  return {
    enabled: flag('DISPATCH_ENABLED'),
    announceUrlBase,
    publicationUri,
    publisherDid: pub[1],
    publicationRkey: pub[2],
    // Signs in by DID when no identifier is given, for the reason createSession
    // in atproto.js gives. Either way the session's DID is checked.
    publisherIdentifier: opt('DISPATCH_PUBLISHER_IDENTIFIER', pub[1]),
    publisherAppPassword: opt('DISPATCH_PUBLISHER_APP_PASSWORD', ''),
    pagePollMs: num('DISPATCH_PAGE_POLL_MS', 20000),
    pageTimeoutMs: num('DISPATCH_PAGE_TIMEOUT_MS', 600000),
    // Leaflet emails subscribers when its job for a newly created document runs,
    // about a minute after the last change it saw (a debounce of 60 s, at most
    // 3 min). If the document changes again before that, the job sees an update
    // instead of a create and sends nothing. So a document stays untouched this
    // long after it was published before its announcement is linked to it.
    leafletSettleMs: num('DISPATCH_LEAFLET_SETTLE_MS', 300000),
    drafts: parseDispatchDrafts(),
  };
}

// --- weekly drafts ---------------------------------------------------------
// Poe researching and writing each week's issue on its own (dispatch-drafts.js):
//   on   once a week, at DISPATCH_DRAFT_DAY and DISPATCH_DRAFT_HOUR_UTC, the
//        droplet asks Poe for a draft and DMs it to the operator for review.
//        Needs DISPATCH_ENABLED and OPERATOR_DM_ENABLED, and stage 4.
//   ask  no weekly draft; one is written only when an operator asks in a DM
//   off  nothing runs, and "draft dispatch" in a DM goes to Poe as plain words
// Publishing a draft also needs DISPATCH_PUBLISHER_APP_PASSWORD.
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

function parseDispatchDrafts() {
  const mode = opt('DISPATCH_DRAFTS', 'off').toLowerCase();
  if (!['off', 'ask', 'on'].includes(mode)) throw new Error(`DISPATCH_DRAFTS must be off, ask or on, got ${mode}`);
  const dayName = opt('DISPATCH_DRAFT_DAY', 'monday').toLowerCase();
  const day = /^[0-6]$/.test(dayName) ? Number(dayName) : DAYS.indexOf(dayName);
  if (day < 0) throw new Error(`DISPATCH_DRAFT_DAY must be a day of the week, got ${dayName}`);
  const hour = num('DISPATCH_DRAFT_HOUR_UTC', 12);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new Error(`DISPATCH_DRAFT_HOUR_UTC must be 0 to 23, got ${hour}`);
  const previewUrlBase = opt('DISPATCH_PREVIEW_URL_BASE', 'https://atpota.to/blog/preview').replace(/\/+$/, '');
  if (!/^https:\/\/[^/]+(\/.*)?$/.test(previewUrlBase)) throw new Error(`DISPATCH_PREVIEW_URL_BASE must be an https URL: ${previewUrlBase}`);
  return {
    mode,
    day,
    hour,
    previewUrlBase,
    tickMs: Math.max(num('DISPATCH_DRAFT_TICK_MS', 300000), 60000),
    // A drafting turn that hasn't finished in this long is settled with what it saved.
    turnTimeoutMs: num('DISPATCH_DRAFT_TIMEOUT_MS', 5400000),
  };
}

// --- the memory digest -------------------------------------------------------
// Once a week, a DM to the first ADMIN_DIDS operator saying what Poe remembered
// and forgot, from the backup log (memory-digest.js). On unless MEMORY_DIGEST=off.
// Needs OPERATOR_DM_ENABLED and stage 4, like every DM the droplet starts.
function parseMemoryDigest() {
  const mode = opt('MEMORY_DIGEST', 'on').toLowerCase();
  if (!['off', 'on'].includes(mode)) throw new Error(`MEMORY_DIGEST must be on or off, got ${mode}`);
  const dayName = opt('MEMORY_DIGEST_DAY', 'sunday').toLowerCase();
  const day = /^[0-6]$/.test(dayName) ? Number(dayName) : DAYS.indexOf(dayName);
  if (day < 0) throw new Error(`MEMORY_DIGEST_DAY must be a day of the week, got ${dayName}`);
  const hour = num('MEMORY_DIGEST_HOUR_UTC', 18);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new Error(`MEMORY_DIGEST_HOUR_UTC must be 0 to 23, got ${hour}`);
  return { enabled: mode === 'on', day, hour };
}

// --- weather posts ---------------------------------------------------------
// Poe posting the Atmosphere's weather on its own account (weather-posts.js).
//   post   gated drafts are posted (the default, chosen by the operator on
//          2026-10-21; stage 4 only)
//   draft  the watcher asks Poe and gates its drafts, and holds every one: read
//          them in the log or with `npm run weather`
//   off    nothing runs
function parseWeatherPosts() {
  const mode = opt('WEATHER_POSTS', 'post').toLowerCase();
  if (!['off', 'draft', 'post'].includes(mode)) throw new Error(`WEATHER_POSTS must be off, draft or post, got ${mode}`);
  const apiBase = opt('WEATHER_API_BASE', 'https://atpota.to/api').replace(/\/+$/, '');
  if (!/^https:\/\/[^/]+(\/.*)?$/.test(apiBase)) throw new Error(`WEATHER_API_BASE must be an https URL: ${apiBase}`);
  return {
    mode,
    apiBase,
    pollMs: Math.max(num('WEATHER_POLL_MS', 300000), 60000),
    // A moment with no draft after this long is given up on.
    draftTimeoutMs: num('WEATHER_DRAFT_TIMEOUT_MS', 900000),
  };
}

// --- Poe's profile look ----------------------------------------------------
// Poe's avatar and banner changing with the sky over New York (profile-look.js),
// picked from the library the website serves (website/scripts/poe-profile.ts).
//   on       the avatar and banner are changed (the default, chosen by the
//            operator on 2026-10-22; stage 4 only)
//   dry-run  each change is worked out and logged, and nothing is written: read
//            them with `npm run profile-look`
//   off      nothing runs
function parseProfileLook() {
  const mode = opt('PROFILE_LOOK', 'on').toLowerCase();
  if (!['off', 'dry-run', 'on'].includes(mode)) throw new Error(`PROFILE_LOOK must be off, dry-run or on, got ${mode}`);
  const base = opt('PROFILE_LOOK_BASE', 'https://atpota.to/poe-profile').replace(/\/+$/, '');
  if (!/^https:\/\/[^/]+(\/.*)?$/.test(base)) throw new Error(`PROFILE_LOOK_BASE must be an https URL: ${base}`);
  return {
    mode,
    base,
    pollMs: Math.max(num('PROFILE_LOOK_POLL_MS', 300000), 60000),
  };
}

// --- free range ------------------------------------------------------------
// Poe wandering the Atmosphere on its own and suggesting posts of any kind
// (free-range.js): it reads the timeline, the weather and whatever catches its
// eye, keeps a notebook of its own interests, and proposes a post or two. Every
// one is DMed to the operator and goes out only on their yes.
//   on   Poe wanders on its own a few times a day, at times picked at random
//        each day inside FREE_RANGE_WINDOW (local to FREE_RANGE_TZ), and when asked
//   ask  Poe wanders only when an operator DMs "wander"
//   off  nothing runs, and "wander" in a DM goes to Poe as plain words
// With ask or on here, an operator can switch between on, ask and off in a DM
// ("free range on"); off here is a hard off that no DM can change.
// Needs OPERATOR_DM_ENABLED and stage 4, like every DM the droplet starts.

/** "9-22" or "8:30-21:45": local clock times, as minutes into the day. */
export function parseWindow(text) {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*-\s*(\d{1,2})(?::(\d{2}))?$/.exec(text);
  if (!m) return null;
  const start = Number(m[1]) * 60 + Number(m[2] ?? 0);
  const end = Number(m[3]) * 60 + Number(m[4] ?? 0);
  if (Number(m[2] ?? 0) > 59 || Number(m[4] ?? 0) > 59 || end > 1440 || end - start < 60) return null;
  return { start, end };
}

/** "2" or "1-3": how many wanders a day, as [min, max]. */
export function parseRange(text) {
  const m = /^(\d{1,2})(?:\s*-\s*(\d{1,2}))?$/.exec(text);
  if (!m) return null;
  const min = Number(m[1]);
  const max = Number(m[2] ?? m[1]);
  return min <= max && max >= 1 && max <= 8 ? [min, max] : null;
}

function parseFreeRange() {
  const mode = opt('FREE_RANGE', 'off').toLowerCase();
  if (!['off', 'ask', 'on'].includes(mode)) throw new Error(`FREE_RANGE must be off, ask or on, got ${mode}`);
  const tz = opt('FREE_RANGE_TZ', 'America/New_York');
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); } catch {
    throw new Error(`FREE_RANGE_TZ must be an IANA time zone like America/New_York, got ${tz}`);
  }
  const window = parseWindow(opt('FREE_RANGE_WINDOW', '9-22'));
  if (!window) throw new Error(`FREE_RANGE_WINDOW must be local hours like 9-22, at least an hour long, got ${opt('FREE_RANGE_WINDOW', '')}`);
  const perDay = parseRange(opt('FREE_RANGE_WANDERS_PER_DAY', '1-3'));
  if (!perDay) throw new Error(`FREE_RANGE_WANDERS_PER_DAY must be a number or a range like 1-3, at most 8, got ${opt('FREE_RANGE_WANDERS_PER_DAY', '')}`);
  const minGapMinutes = num('FREE_RANGE_MIN_GAP_MINUTES', 90);
  if (!(minGapMinutes >= 15 && minGapMinutes <= 720)) throw new Error(`FREE_RANGE_MIN_GAP_MINUTES must be 15 to 720, got ${minGapMinutes}`);
  const ideasPerWander = num('FREE_RANGE_IDEAS_PER_WANDER', 2);
  const maxOpen = num('FREE_RANGE_MAX_OPEN', 4);
  for (const [name, v] of [['FREE_RANGE_IDEAS_PER_WANDER', ideasPerWander], ['FREE_RANGE_MAX_OPEN', maxOpen]]) {
    if (!Number.isInteger(v) || v < 1 || v > 10) throw new Error(`${name} must be 1 to 10, got ${v}`);
  }
  return {
    mode,
    // Each day's wanders are picked at random inside the window, at least minGapMs apart.
    tz,
    window,
    perDay,
    minGapMs: minGapMinutes * 60 * 1000,
    // The fixed hours this replaced; set, they are ignored and the log says so.
    legacyHoursSet: Boolean(opt('FREE_RANGE_HOURS_UTC', '')),
    // Ideas one wander may DM; a wander is skipped while this many are waiting on an answer.
    ideasPerWander,
    maxOpen,
    // An idea nobody answered in this long is dropped, and Poe hears it went unanswered.
    ideaTtlMs: num('FREE_RANGE_IDEA_TTL_HOURS', 36) * 3600 * 1000,
    // A wandering turn that hasn't finished in this long is settled with what it suggested.
    turnTimeoutMs: num('FREE_RANGE_TIMEOUT_MS', 1800000),
    tickMs: Math.max(num('FREE_RANGE_TICK_MS', 120000), 30000),
  };
}

export function isAdmin(did) {
  return typeof did === 'string' && config.adminDids.includes(did);
}

// --- Stage -----------------------------------------------------------------
// The brief's milestones, as a runtime dial rather than four branches:
//   1 detect only      - match and queue, touch nothing else
//   2 detect + gates   - run the inbound gates, record the verdict, stop
//   3 + draft          - call the agent, store drafts, run outbound gates, never post
//   4 + post           - actually reply
// Every stage below 4 is incapable of posting: the poster is not merely skipped,
// it is never reached, and stage is re-checked at the post call itself.
const stage = num('STAGE', 1);
if (![1, 2, 3, 4].includes(stage)) throw new Error(`STAGE must be 1..4, got ${stage}`);

export const config = {
  stage,

  botDid: req('ATPOTATO_DID'),
  botHandle: opt('ATPOTATO_HANDLE', 'atpota.to'),
  pdsUrl: opt('PDS_URL', 'https://pds.atpota.to').replace(/\/+$/, ''),
  appPassword: stage >= 4 ? req('ATPROTO_APP_PASSWORD') : opt('ATPROTO_APP_PASSWORD', ''),

  agentUrl: stage >= 3 ? req('AGENT_URL').replace(/\/+$/, '') : opt('AGENT_URL', '').replace(/\/+$/, ''),
  sharedSecret: stage >= 3 ? req('DROPLET_SHARED_SECRET') : opt('DROPLET_SHARED_SECRET', ''),
  callbackUrl: opt('DROPLET_CALLBACK_URL', ''),
  dmEnabled: opt('OPERATOR_DM_ENABLED', 'false').toLowerCase() === 'true',
  dmPollMs: num('OPERATOR_DM_POLL_MS', 60000),
  callbackPort: num('CALLBACK_PORT', 8787),
  callbackHost: opt('CALLBACK_HOST', '127.0.0.1'),

  jetstreamHosts: parseJetstream(),
  jetstreamPath: opt('JETSTREAM_PATH', '/xrpc/network.bsky.jetstream.subscribeEvents'),
  // v2 replays from a `seq`, exactly: cursor=seq-N lands N events back. Rewind a
  // little on reconnect so an event mid-flight is redelivered rather than skipped.
  // Redelivery is free; the `seen` table collapses it.
  cursorRewindSeq: num('CURSOR_REWIND_SEQ', 200),
  cursorSaveMs: num('CURSOR_SAVE_MS', 5000),
  reconnectBaseMs: num('RECONNECT_BASE_MS', 1000),
  reconnectMaxMs: num('RECONNECT_MAX_MS', 60000),

  notifyPollMs: num('NOTIFY_POLL_MS', 180000),     // the safety-net sweep
  reconcileMs: num('RECONCILE_MS', 120000),        // stuck-queue sweep
  reconcileStuckMin: num('RECONCILE_STUCK_MIN', 20),
  reconcileMaxRetries: num('RECONCILE_MAX_RETRIES', 2),

  // ':memory:' is passed through untouched so tests get a private database.
  dbFile: opt('DB_FILE', 'mentions.db') === ':memory:'
    ? ':memory:'
    : path.resolve(root, opt('DB_FILE', 'mentions.db')),
  logLevel: opt('LOG_LEVEL', 'info'),
  statsEveryMs: num('STATS_EVERY_MS', 300000),
  dryRun: !!opt('DRY_RUN', ''),

  // The people who run the potato. A post from one of these DIDs is taken as
  // direction rather than as a stranger's claim, and "remember: ..." from one
  // is saved for every future conversation. Matched against the DID on the
  // signed record, which a post cannot fake by saying who it is from.
  // Comma-separated; empty means nobody.
  adminDids: opt('ADMIN_DIDS', '').split(',').map((s) => s.trim()).filter((s) => s.startsWith('did:')),
  // The website's admin proxy (website/server/admin.ts) presents this on /admin/.
  // Never the same as DROPLET_SHARED_SECRET; unset, /admin/ answers 503.
  adminSecret: opt('ADMIN_SHARED_SECRET', ''),
  memoryDigest: parseMemoryDigest(),

  dispatch: parseDispatch(),
  weather: parseWeatherPosts(),
  profileLook: parseProfileLook(),
  freeRange: parseFreeRange(),
};
