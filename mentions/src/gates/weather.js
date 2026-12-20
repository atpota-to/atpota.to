// gates/weather.js
// Every decision about Poe's weather posts (weather-posts.js), in code: which
// moments in the weather station's readings are worth asking Poe about, how often
// it may be asked and may post, and whether its draft is safe to post. Poe
// decides whether a moment is worth a post and what to say; these decide whether
// it gets the chance, and whether what it said goes out.
//
// No inbound post is involved, but the readings carry other people's text: an
// app's name is whatever namespace somebody wrote records under. Those reach Poe
// only as validated domains (and an app's account, offered for tagging, as its
// handle and display name), and the draft goes through the same outbound gates
// as a reply, with a stricter link rule: the weather report's pages, or nothing.
// The one other kind of link is a facet the droplet adds itself, never a URL in
// Poe's text: an app's name written bare, for an app that passed the tagging
// checks before Poe was asked (appLinkable).

import { evaluateOutbound } from './outbound.js';
import { detectHandles } from '../richtext.js';

/** The whole weather report: what a weather post's card links unless Poe names one of its pages. */
export const WEATHER_PAGE = 'https://atpota.to/weather';

/**
 * The report's pages (website/src/scripts/weather-topics.ts), each one part of it at
 * /weather/<page>, and the card design its og:image names. Poe says which one a post is
 * about (bot/agent/tools/choose_weather_page.ts), and the card links that page and shows
 * its design, so a post about accounts moving house doesn't unfurl as the whole sky.
 */
export const WEATHER_PAGES = Object.freeze({
  diversity: 'mix',
  trends: 'trend',
  today: 'today',
  hosts: 'hosts',
  migration: 'migration',
});

/** A page Poe named, if it's one of the report's, or null for the whole report. */
export const weatherPageOf = (page) => (typeof page === 'string' && Object.hasOwn(WEATHER_PAGES, page) ? page : null);

/** The address a weather post's card links: the page Poe named, or the whole report. */
export const weatherPageUrl = (page) => (weatherPageOf(page) ? `${WEATHER_PAGE}/${page}` : WEATHER_PAGE);

/** An app as the weather station names it: its namespace's domain, two labels (weather-posts.js DOMAIN). */
const APP_DOMAIN = /^[a-z0-9-]{1,63}\.[a-z0-9-]{1,63}$/;

/**
 * The app a post's card shows on its own (the website's mix card, `&app=`), from the one Poe
 * named with its page: only if the post's own text names it too, as its domain or its
 * @handle, so the card can't feature an app the post doesn't talk about. Null otherwise. The
 * website draws it only if the station heard it in the last 24 hours (og-weather-cards.ts
 * focusOf), so an address can't put a name of its own on the card either.
 */
export function cardAppOf(app, text) {
  if (typeof app !== 'string' || !APP_DOMAIN.test(app) || typeof text !== 'string') return null;
  const named = new RegExp(`(?:^|[^a-z0-9.-])${app.replace(/[.-]/g, '\\$&')}(?![a-z0-9-]|\\.[a-z0-9])`, 'i');
  return named.test(text) ? app : null;
}

/** The links a weather post may carry: the report and its pages. Its card links one whatever the text says. */
const WEATHER_LINKS = new Set([WEATHER_PAGE, ...Object.keys(WEATHER_PAGES).map(weatherPageUrl)]);

/** Every kind of moment, most newsworthy first: when two are due at once, the first is asked about. */
export const MOMENT_KINDS = ['storm', 'unusual', 'new_app', 'mixed', 'daily'];

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/**
 * Statuses that mean Poe was asked (or is being asked) about a moment. Only
 * `failed`, the agent never taking it, leaves the moment open to ask again; a
 * post that failed (`post_failed`) may have gone out, so it is never redone.
 */
const ASKED = new Set(['dispatched', 'drafted', 'skipped', 'held', 'rejected', 'posting', 'posted', 'post_failed', 'expired']);

const utcDate = (ms) => new Date(ms).toISOString().slice(0, 10);
const utcHour = (ms) => new Date(ms).toISOString().slice(0, 13);
const round1 = (n) => Math.round(n * 10) / 10;

/**
 * Whether enough different accounts wrote an app's records for it to be news
 * (weatherNewAppMinAccounts): one account's batch is not an app blowing in. An
 * app with no count (the station hadn't counted it yet) doesn't pass; the check
 * is off when the minimum is 0 or not a number.
 */
export function enoughAccounts(app, g) {
  const min = g.weatherNewAppMinAccounts;
  if (!Number.isFinite(min) || min <= 0) return true;
  return Number.isFinite(app?.accounts) && app.accounts >= min;
}

/**
 * The moments due in this reading, most newsworthy first, before any cap or
 * cooldown. `reading` is the last 60 seconds (/api/atmosphere), `almanac` today
 * against usual (/api/weather-almanac), both already checked field by field;
 * either may be null. Each moment is { kind, subject, trigger }: `subject` says
 * what it is about (a UTC date, an hour, an app) so the same thing is asked
 * about once.
 */
export function dueMoments({ reading, almanac, nowMs, gates: g }) {
  const kinds = new Set(Array.isArray(g.weatherKinds) ? g.weatherKinds : []);
  const out = [];
  // The live readings count only when they come from the station: a website
  // sample is a few seconds of the firehose, too short to call a storm on.
  const live = reading?.source === 'station' ? reading : null;

  if (kinds.has('storm') && live?.condition === 'stormy') {
    out.push({ kind: 'storm', subject: utcHour(nowMs), trigger: { perSecond: live.perSecond, condition: live.condition } });
  }

  const hour = almanac?.lastHour;
  if (kinds.has('unusual') && hour && hour.usualPerSecond > 0) {
    const ratio = hour.perSecond / hour.usualPerSecond;
    const direction = ratio >= g.weatherUnusualBusier ? 'busier' : ratio <= g.weatherUnusualQuieter ? 'quieter' : null;
    if (direction) {
      out.push({
        kind: 'unusual',
        subject: `${utcHour(nowMs)}:${direction}`,
        trigger: { direction, percent: Math.round((ratio - 1) * 100), ...hour },
      });
    }
  }

  const fresh = (almanac?.newApps ?? [])
    .filter((a) => a.records >= g.weatherNewAppMinRecords && enoughAccounts(a, g) && nowMs - Date.parse(a.firstSeen) <= DAY)
    .sort((a, b) => b.records - a.records);
  if (kinds.has('new_app')) {
    for (const app of fresh) out.push({ kind: 'new_app', subject: app.domain, trigger: { app } });
  }

  if (kinds.has('mixed') && live?.diversity && live.diversity.index >= g.weatherMixedMinIndex) {
    out.push({ kind: 'mixed', subject: utcHour(nowMs), trigger: { diversity: live.diversity } });
  }

  if (kinds.has('daily') && Number.isInteger(g.weatherDailyHourUtc) &&
      new Date(nowMs).getUTCHours() >= g.weatherDailyHourUtc && (live || almanac?.today)) {
    out.push({ kind: 'daily', subject: utcDate(nowMs), trigger: {} });
  }
  return out;
}

/** The cooldown for a kind, in hours: one more of it is not news until this has passed. */
function cooldownHours(kind, g) {
  return {
    storm: g.weatherStormCooldownHours,
    unusual: g.weatherUnusualCooldownHours,
    mixed: g.weatherMixedCooldownHours,
    new_app: g.weatherNewAppCooldownHours,
    daily: 0,
  }[kind] ?? 0;
}

const within = (at, ms, nowMs) => !!at && nowMs - Date.parse(at) < ms;

/**
 * Whether one more weather post may go out now, and if not, why. Checked before
 * Poe is asked and again right before posting. `rows` is the weather_post
 * history (at least the last day's), each { kind, subject, status, created_at,
 * updated_at, posted_at }. A draft held in draft mode counts as the post it would
 * have been, so draft mode shows the cadence posting would have.
 */
export function postGate(rows, nowMs, g) {
  const went = rows.flatMap((r) => (r.status === 'posted' ? [r.posted_at] : r.status === 'held' ? [r.updated_at] : []));
  if (went.filter((t) => within(t, DAY, nowMs)).length >= g.weatherPostsPerDay) return 'posts_per_day';
  if (went.some((t) => within(t, g.weatherMinGapMin * 60_000, nowMs))) return 'min_gap';
  return null;
}

/** Whether Poe may be asked about anything right now, and if not, why. */
export function askGate(rows, nowMs, g) {
  if (rows.some((r) => r.status === 'dispatched' || r.status === 'drafted' || r.status === 'posting')) {
    return 'in_flight';
  }
  const capped = postGate(rows, nowMs, g);
  if (capped) return capped;
  if (rows.filter((r) => ASKED.has(r.status) && within(r.created_at, DAY, nowMs)).length >= g.weatherAsksPerDay) {
    return 'asks_per_day';
  }
  // The agent didn't take the last one: give it a while before trying again.
  const last = rows.reduce((a, r) => (!a || r.created_at > a.created_at ? r : a), null);
  if (last?.status === 'failed' && within(last.created_at, 15 * 60_000, nowMs)) return 'agent_backoff';
  return null;
}

/**
 * Why Poe skipped a moment, as a code the droplet can count. Poe answers
 * `skip: <code>` (bot/agent/skills/weather-post.md); a bare "skip" or a word that
 * isn't one of these is kept as null, and its words stay in `detail` either way.
 *
 *   no_data      the station was out of reach or heard too little
 *   not_real     nothing there on a closer look: the storm was over, the hour
 *                wasn't unusual, the new app wrote a handful of test records
 *   one_account  one or two accounts wrote all of it
 *   name         an app name Poe won't repeat
 *   repeat       real, but it would say what a recent post said
 *   other        anything else
 */
export const SKIP_CODES = ['no_data', 'not_real', 'one_account', 'name', 'repeat', 'other'];

/**
 * Skips that mean the moment was a false alarm. One of these starts only the
 * short `weatherFalseAlarmCooldownHours`, not the kind's own cooldown: a burst
 * that turned out to be one account's import shouldn't keep a real storm an hour
 * later from being asked about. The same subject is still never asked twice,
 * and `weatherAsksPerDay` still bounds the bill.
 */
export const FALSE_ALARM_SKIPS = new Set(['no_data', 'not_real', 'one_account', 'name']);

/** The code in a skip ("skip: one_account, it was a backfill"), or null. */
export function skipCode(text) {
  const m = /^skip\s*[:\-–—.]?\s*([a-z_]+)/i.exec(String(text ?? '').trim());
  const code = m?.[1]?.toLowerCase();
  return SKIP_CODES.includes(code) ? code : null;
}

/** How long an asked row keeps others of its kind from being asked, in hours. */
function heldFor(row, kindHours, g) {
  if (row.status === 'skipped' && FALSE_ALARM_SKIPS.has(row.skip_code)) {
    return Math.min(kindHours, g.weatherFalseAlarmCooldownHours ?? 2);
  }
  return kindHours;
}

/** The first due moment Poe hasn't been asked about and whose kind isn't cooling down, or null. */
export function pickMoment(due, rows, nowMs, g) {
  for (const m of due) {
    const asked = rows.filter((r) => r.kind === m.kind && ASKED.has(r.status));
    if (asked.some((r) => r.subject === m.subject)) continue;
    const hours = cooldownHours(m.kind, g);
    if (hours > 0 && asked.some((r) => nowMs - Date.parse(r.created_at) < heldFor(r, hours, g) * HOUR)) continue;
    return m;
  }
  return null;
}

/**
 * Poe declining the moment: "skip", or "skip: why", and nothing else. Narrow on
 * purpose, so a post that happens to start with the word is still a post.
 */
export function isSkip(text) {
  const t = String(text ?? '').trim();
  return /^skip[.!]?$/i.test(t) || (t.length <= 300 && /^skip\s*[:\-–—]/i.test(t));
}

// --- tagging an app's own account --------------------------------------------------
// A weather post that names an app may tag that app's own account, so it gets the
// notification, and nobody else. Before Poe is asked, the watcher looks up an
// account for each app it might name (the moment's and the day's busiest), and
// offers Poe only the ones that pass every check here. A draft may tag those and
// no other: any other @handle still rejects it. Poe decides whether to tag one
// at all, reading its profile: these decide who it can be.
//
// An app's name is its namespace as a domain (`org.tangled.*` is tangled.org), and
// its account is the one whose handle is that domain: only whoever controls the
// domain can hold that handle. That alone can be a person, though (a personal
// domain is a common handle, and a person's own site can write records under it),
// so it also has to be the account that claimed the namespace for its lexicons
// (`_lexicon.<authority>` names its DID, for the collections the station heard),
// be written by enough accounts that it isn't one person's project, have a name
// and no pronouns, and carry no labels.
//
// Some apps publish their lexicons from a second account of their own: Germ's
// `_lexicon.germnetwork.com` names lexicon.germnetwork.com, not germnetwork.com.
// That claim counts as the app's when the record is `_lexicon.<the app's domain>`
// itself, which only whoever holds the domain can write, and the account it names
// has a handle under that domain, which only they can hand out. A subdomain's record
// can be somebody else's (a shared host lets anybody run `you.shared.host`), so for
// a namespace below the app's domain only the app's own account counts, as before.

/** The domain an NSID's lexicon authority answers on: its name dropped and the rest reversed ("org.tangled.feed.star" is feed.tangled.org). */
export function lexiconAuthority(nsid) {
  const parts = String(nsid ?? '').toLowerCase().split('.');
  return parts.length >= 3 && parts.every(Boolean) ? parts.slice(0, -1).reverse().join('.') : null;
}

// --- linking an app's name ----------------------------------------------------------
// A post that names an app bare ("rocksky.app scrobbles are up") would read as a link
// to anyone who typed it into the Bluesky app, and a weather post goes out with no
// person reading it first, so which names become links is settled here, before Poe is
// asked: the apps whose accounts pass appAccountProblem. Those checks are what make a
// name the app's own (its domain's holder has its handle and claimed its lexicons),
// so linking one sends readers to the site the app's people run. Without them anybody
// could write records under a real company's namespace and have Poe link its site.
//
// Two things differ from a tag. The week's cooldown doesn't apply, because it is there
// so an app isn't notified every day and a link notifies nobody. And the person-or-app
// question that the skill leaves to Poe for a tag matters less: a link points at the
// site the post already names and tells nobody. New apps without a `_lexicon` record,
// PDS hosts, and any name Poe found on its own stay plain text.

/** Whether weather posts link app names (weatherLinkApps): on unless it is false. */
export const linkApps = (g) => g.weatherLinkApps !== false;

/**
 * Whether an app whose account check (appAccountProblem) came back `problem` may have
 * its name linked: it passed every check, or failed only the tag cooldown, which comes
 * after every other check and is about notifications.
 */
export const appLinkable = (problem) => problem === null || problem === 'tagged_recently';

/** How many accounts a weather post may tag (weatherMaxTags): 0 when tagging is off. */
export const maxTags = (g) => (Number.isInteger(g.weatherMaxTags) && g.weatherMaxTags > 0 ? g.weatherMaxTags : 0);

/** Whether a handle is a subdomain of `domain` ("lexicon.germnetwork.com" is under germnetwork.com; germnetwork.com itself isn't). */
export const handleUnder = (handle, domain) =>
  typeof handle === 'string' && Boolean(domain) && handle.toLowerCase().endsWith(`.${domain}`);

/**
 * Why an app's account can't be tagged in a weather post, or null when it can.
 *
 *   app          { domain, collections, accounts }: what the station heard of it
 *   profile      the AppView's profile for the handle `domain`: { did, handle,
 *                displayName, pronouns, labels }, or null when there is none
 *   authorities  Map of each of the app's collections to the DIDs its
 *                `_lexicon` record names ([] for none), or null when the lookup failed
 *   ctx          { gates, botDid, isDenied(did), taggedRecently(did), handleOf(did) }:
 *                handleOf is the AppView's handle for a DID a `_lexicon` record names
 *                (null when it has none), for apps that publish from a second account
 */
export function appAccountProblem(app, profile, authorities, ctx) {
  // One person writing an app's records is somebody's project, whatever it's called.
  if (!enoughAccounts(app, ctx.gates)) return 'few_accounts';
  if (!profile || profile.handle !== app.domain || !/^did:(plc|web):/.test(String(profile.did))) return 'no_account';
  if (!profile.displayName) return 'no_name';
  // People say their pronouns on their profile; an app's account doesn't.
  if (profile.pronouns) return 'pronouns';
  if (profile.labels?.length) return 'labeled';
  const claims = (app.collections ?? []).map((c) => [c, authorities?.get(c)]);
  if (!claims.length || claims.some(([, dids]) => dids == null)) return 'lexicon_unknown';
  if (!claims.some(([, dids]) => dids.length)) return 'no_lexicon';
  // The app's own account, or (in the app's own zone only) a second account under its domain.
  const appsClaim = (collection, did) => did === profile.did
    || (lexiconAuthority(collection) === app.domain && handleUnder(ctx.handleOf?.(did), app.domain));
  if (claims.some(([c, dids]) => dids.length && (dids.length !== 1 || !appsClaim(c, dids[0])))) return 'not_lexicon_authority';
  if (profile.did === ctx.botDid) return 'self';
  if (ctx.isDenied(profile.did)) return 'opted_out';
  if (ctx.taggedRecently(profile.did)) return 'tagged_recently';
  return null;
}

/**
 * Whether a draft is safe to post: the reply gates (markdown, non-answers, length,
 * @handles, links) for a single post, with no link but the weather report's own,
 * plus not repeating the last weather post. The only @handles allowed are the app
 * accounts the watcher offered (`taggable`, [{ handle, did, displayName }]), up to
 * weatherMaxTags; on a pass, `mentions` is the ones it tags.
 */
export function evaluateWeatherDraft(draft, { gates: g, killSwitch, lastPostText = null, taggable = [] }) {
  const max = maxTags(g);
  const offered = new Map(max ? taggable.map((a) => [String(a.handle).toLowerCase(), a]) : []);
  const tags = [...new Set(detectHandles(String(draft ?? '')))].filter((h) => offered.has(h));
  if (tags.length > max) {
    return { ok: false, gate: 'too_many_tags', detail: `draft tags ${tags.length} accounts, cap ${max}` };
  }
  const verdict = evaluateOutbound(draft, {
    gates: { ...g, maxPosts: 1, maxLinks: 1 },
    replyingToDid: null,
    replyingToHandle: null,
    botHandle: null,
    lastReplyText: lastPostText,
    allowedLinks: WEATHER_LINKS,
    allowedHandles: tags,
    killSwitch,
  });
  return verdict.ok ? { ...verdict, mentions: tags.map((h) => offered.get(h)) } : verdict;
}

/** Records a second over a span, one decimal. */
export const perSecond = (n, seconds) => (seconds > 0 ? round1(n / seconds) : 0);
