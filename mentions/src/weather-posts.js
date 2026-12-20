// weather-posts.js
// Poe's weather posts, the droplet's half. Every few minutes the watcher reads the
// weather station through atpota.to's public endpoints (the ones /weather reads),
// and when gates/weather.js finds a moment worth a post (the daily report, a
// storm, an hour well off usual, a more mixed sky, a new app) and the caps allow
// one, it hands Poe that moment. Poe reads the station and answers with a post or
// "skip" on the callback URL replies use. The draft goes through the weather gates and, when
// WEATHER_POSTS=post, is posted from Poe's account with a link card to the weather
// report, or to the page of it Poe said the post is about, with that page's live
// weather card.
//
// One moment at a time, one row per moment in weather_post, and every step
// records its result before the next one starts. Like the dispatch, the post's
// TID record key is stored before createRecord is called, so a post whose fate a
// crash left unknown is looked up under that key rather than posted again.
//
// The kill switch, a nap and STAGE below 4 all stop a post. The kill switch and a
// nap also stop the watcher asking Poe at all, so a quiet potato costs nothing.

import { Resolver } from 'node:dns/promises';
import { config, gates, killSwitchEngaged } from './config.js';
import { db, isDenied, nowIso } from './db.js';
import { logger } from './logger.js';
import { profilesByHandle } from './atproto.js';
import { isNapping } from './nap.js';
import { faceRules, findSiteNames } from './richtext.js';
import { siteOpens } from './public-web.js';
import { buildAnnouncement, defaultDeps as dispatchDeps, nextTid, ogContent, postUrl } from './dispatch.js';
import {
  MOMENT_KINDS, WEATHER_PAGES, appAccountProblem, appLinkable, askGate, cardAppOf, dueMoments, enoughAccounts, evaluateWeatherDraft, isSkip,
  lexiconAuthority, linkApps, maxTags, perSecond, pickMoment, postGate, skipCode, weatherPageOf, weatherPageUrl,
} from './gates/weather.js';

db.exec(`
  -- One row per moment Poe was asked about (or the watcher tried to ask about).
  CREATE TABLE IF NOT EXISTS weather_post (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    kind        TEXT NOT NULL,             -- daily | storm | unusual | mixed | new_app
    subject     TEXT NOT NULL,             -- what it is about: a UTC date or hour, an app
    facts       TEXT NOT NULL,             -- JSON, as Poe was shown it
    status      TEXT NOT NULL,             -- dispatched|failed|expired|drafted|skipped|rejected|held|posting|posted|post_failed
    gate        TEXT,                      -- which gate stopped it
    detail      TEXT,
    skip_code   TEXT,                      -- why Poe skipped, as a code (gates/weather.js SKIP_CODES), or null
    draft_key   TEXT UNIQUE,
    draft_text  TEXT,
    page        TEXT,                      -- the report's page Poe said it's about (gates/weather.js WEATHER_PAGES), or null
    app         TEXT,                      -- the app Poe named for that page's picture (a domain), or null
    tag_accounts TEXT,                     -- JSON [{ handle, did, displayName }]: the app accounts Poe was offered to tag
    tagged      TEXT,                      -- JSON, the same shape: the ones the post tagged (or, held, would have)
    post_text   TEXT,                      -- what was (or would have been) posted
    post_rkey   TEXT UNIQUE,               -- claimed before posting
    post_uri    TEXT,
    post_cid    TEXT,
    posted_at   TEXT,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS weather_post_created_idx ON weather_post(created_at);
  CREATE INDEX IF NOT EXISTS weather_post_status_idx ON weather_post(status);
`);
// Added after the table shipped; harmless when they already exist. link_apps is the
// apps whose names a post may link, checked when Poe was asked (JSON [{ domain, did }]),
// and linked the ones it did link (JSON [domain]).
for (const column of ['page', 'tag_accounts', 'tagged', 'app', 'skip_code', 'link_apps', 'linked']) {
  try { db.exec(`ALTER TABLE weather_post ADD COLUMN ${column} TEXT`); }
  catch { /* column already present */ }
}

const CARD_TITLE = 'the atmosphere weather report · atpotato';
const CARD_DESCRIPTION = "how busy bluesky is right now, how much of the network isn't bluesky at all, " +
  'and which other apps are writing records, read live from the firehose.';
const FETCH_MS = 8000;
const MAX_JSON_BYTES = 1_000_000;
/** A post whose fate is unknown this long is looked up under its key. */
const POSTING_STUCK_MS = 10 * 60_000;
const DAY = 86_400_000;

/**
 * The weather report's live card (website/server/og-weather.ts). Every weather post
 * goes out under it or not at all, fetched here by its own address: the page's
 * og:image is not trusted for it. On 2026-10-21 the droplet deployed a few minutes
 * before the website, and the first post went out under the home page's card,
 * which the page still named.
 */
export const WEATHER_CARD = 'https://atpota.to/og/weather.png';
/** How long a draft waits for the card (the website mid-deploy, say) before it is dropped. */
export const CARD_WAIT_MS = 30 * 60_000;
const CARD_MAX_BYTES = 1_000_000;   // app.bsky.embed.external#external.thumb maxSize

/**
 * Which of the weather card's designs (website/server/og-weather-cards.ts) goes
 * under each kind of post: the sky for a storm, the barometer for an hour off
 * usual, the other apps for a mixed sky or a new one, and today so far (the last
 * hour against usual, today's quietest and busiest minute) for the daily report,
 * which is what it reads out. The day's chart showed the last 24 hours by the hour,
 * so a report's "low 99 at 07:47" sat over a chart whose quietest hour was 232. A
 * post Poe said is about one page of the report gets that page's design instead
 * (WEATHER_PAGES), whatever the moment was.
 */
export const CARD_FOR = { daily: 'today', storm: 'forecast', unusual: 'today', mixed: 'mix', new_app: 'mix' };

/** The design a post's card is drawn in: its page's, else its kind's. */
export function cardDesign(kind, page = null) {
  return weatherPageOf(page) ? WEATHER_PAGES[page] : CARD_FOR[kind] ?? null;
}

/** The app a moment is about, for the mix card to show on its own: a new app's moment names it. */
export const appOf = (kind, subject) => (kind === 'new_app' && typeof subject === 'string' && DOMAIN.test(subject) ? subject : null);

/**
 * The card as of this minute, in the design for this post: its page's, or its
 * kind's. The CDN keeps the bare URL for several minutes, and a storm post under a
 * card from before the storm would say the opposite of the post. `app` is the app
 * the post is about, which the mix card shows on its own (when the station heard it).
 */
export function freshCardUrl(url, kind, nowMs = Date.now(), page = null, app = null) {
  const u = new URL(url);
  const design = cardDesign(kind, page);
  if (design) u.searchParams.set('card', design);
  if (design === 'mix' && app) u.searchParams.set('app', app);
  u.searchParams.set('v', String(Math.floor(nowMs / 60_000)));
  return u.href;
}

// --- reading the weather ------------------------------------------------------

// The same checks the bot's lib/weather.ts makes: app names are other people's
// text, so only a domain-shaped name and NSID-shaped collections reach Poe.
const DOMAIN = /^[a-z0-9-]{1,63}\.[a-z0-9-]{1,63}$/;
const NSID = /^[a-z][a-z0-9-]{0,62}(?:\.[a-z0-9][a-z0-9-]{0,62}){1,}\.[a-z][a-z0-9]{0,62}$/i;
const CONDITIONS = new Set(['calm', 'light', 'breezy', 'gusty', 'stormy']);
const LEVELS = new Set(['low', 'moderate', 'high', 'very high', 'extreme']);

const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
const list = (x) => (Array.isArray(x) ? x : []);

function count(x) {
  const n = typeof x === 'number' ? x : typeof x === 'string' && x.trim() !== '' ? Number(x) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function iso(x) {
  if (typeof x !== 'string') return null;
  const t = Date.parse(x);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

const domainOf = (x) => (typeof x === 'string' && DOMAIN.test(x) ? x : null);
const collectionsOf = (x) => list(x).filter((c) => typeof c === 'string' && c.length <= 253 && NSID.test(c)).slice(0, 3);

/** The last 60 seconds (/api/atmosphere), checked, or null. */
export function parseReading(body) {
  if (!isObject(body) || !isObject(body.records)) return null;
  const measuredAt = iso(body.measuredAt);
  const total = count(body.records.perSecond);
  const condition = CONDITIONS.has(body.condition) ? body.condition : null;
  if (!measuredAt || total === null || !condition) return null;
  const d = isObject(body.diversity) ? body.diversity : null;
  const index = count(d?.index);
  const rates = isObject(body.perSecond) ? body.perSecond : {};
  const accounts = isObject(body.accounts) ? body.accounts : null;
  return {
    measuredAt,
    source: body.source === 'station' ? 'station' : 'sample',
    perSecond: total,
    condition,
    blueskyPerSecond: count(body.records.bluesky),
    elsewherePerSecond: count(body.records.elsewhere),
    bluesky: {
      postsPerSecond: count(rates.posts), likesPerSecond: count(rates.likes),
      repostsPerSecond: count(rates.reposts), followsPerSecond: count(rates.follows),
    },
    diversity: index === null ? null : {
      index,
      level: LEVELS.has(d.level) ? d.level : null,
      accountSharePercent: count(d.share),
      spreadAcrossApps: count(d.spread),
      apps: count(d.apps),
    },
    apps: list(body.apps).flatMap((a) => {
      const domain = isObject(a) ? domainOf(a.domain) : null;
      const records = isObject(a) ? count(a.count) : null;
      // the different accounts that wrote them, when the station counted
      const accounts = isObject(a) ? count(a.accounts) : null;
      return domain && records !== null
        ? [{ domain, recordsLastMinute: records, ...(accounts === null ? {} : { accounts }), collections: collectionsOf(a.collections) }]
        : [];
    }).slice(0, 5),
    accounts: accounts && count(accounts.active) !== null
      ? { active: count(accounts.active), writingElsewhere: count(accounts.elsewhere) }
      : null,
  };
}

const WEEKDAY = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' });

/** Today in UTC, the last hour against usual and the new apps (/api/weather-almanac?tz=UTC), checked, or null. */
export function parseAlmanac(body, nowMs = Date.now()) {
  if (!isObject(body)) return null;
  const out = { today: null, lastHour: null, newApps: [] };

  const t = isObject(body.today) ? body.today : null;
  const start = iso(t?.start);
  const seconds = count(t?.seconds);
  const creates = count(t?.creates);
  if (start && seconds && creates !== null) {
    const extreme = (x) => (isObject(x) && iso(x.minute) && count(x.perSecond) !== null
      ? { minute: iso(x.minute), perSecond: count(x.perSecond) } : null);
    out.today = {
      since: start,
      heardPercent: Math.min(100, Math.round((seconds * 1000 / Math.max(nowMs - Date.parse(start), 1)) * 100)),
      perSecond: perSecond(creates, seconds),
      high: extreme(t.high),
      low: extreme(t.low),
    };
  }

  // The last hour against the same hour before, as the page words it: on the same
  // weekday once the station has weeks of them, otherwise on the days before. Only
  // when the station heard most of the last hour, so an outage of its own never
  // reads as a quiet sky.
  const n = isObject(body.normal) ? body.normal : null;
  const now = n && count(n.now?.seconds) >= 2700 && count(n.now?.creates) !== null ? n.now : null;
  const basis = [['weeks', n?.weeks], ['days', n?.days]]
    .find(([, b]) => isObject(b) && count(b.windows) > 0 && count(b.seconds) >= 1800 && count(b.creates) !== null);
  if (now && basis) {
    const [kind, b] = basis;
    const windows = count(b.windows);
    const weekday = WEEKDAY.format(new Date(nowMs)).toLowerCase();
    out.lastHour = {
      perSecond: perSecond(count(now.creates), count(now.seconds)),
      usualPerSecond: perSecond(count(b.creates), count(b.seconds)),
      comparedWith: kind === 'weeks'
        ? windows === 1 ? `this hour last ${weekday}` : `this hour on the last ${windows} ${weekday}s`
        : windows === 1 ? 'this hour yesterday' : `this hour on the last ${windows} days`,
    };
  }

  const apps = isObject(body.newApps) && body.newApps.warmingUp === false ? list(body.newApps.apps) : [];
  out.newApps = apps.flatMap((a) => {
    const domain = isObject(a) ? domainOf(a.domain) : null;
    const firstSeen = isObject(a) ? iso(a.firstSeen) : null;
    const records = isObject(a) ? count(a.creates) : null;
    // the different accounts that wrote them (gates/weather.js enoughAccounts), when the station had counted
    const accounts = isObject(a) ? count(a.accounts) : null;
    return domain && firstSeen && records !== null
      ? [{ domain, firstSeen, records, ...(accounts === null ? {} : { accounts }), collections: collectionsOf(a.collections) }]
      : [];
  }).slice(0, 20);
  return out;
}

async function fetchJson(url, fetcher) {
  const res = await fetcher(url, {
    headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(FETCH_MS),
  });
  if (!res.ok) {
    await res.body?.cancel?.().catch(() => undefined);
    throw new Error(`${url} answered ${res.status}`);
  }
  const text = await res.text();
  if (text.length > MAX_JSON_BYTES) throw new Error(`${url} is too large`);
  return JSON.parse(text);
}

/**
 * What Poe is shown with a moment: why it was asked, and the sky around it. The
 * new apps shown are the ones enough accounts wrote (enoughAccounts): one
 * account's batch is not news, whatever moment it rides along with.
 */
export function factsFor(moment, reading, almanac, g = gates()) {
  const newToday = (almanac?.newApps ?? []).filter((a) => enoughAccounts(a, g));
  return {
    timeZone: 'UTC',
    trigger: moment.trigger,
    ...(reading ? { lastMinute: reading } : {}),
    ...(almanac?.today ? { today: almanac.today } : {}),
    ...(almanac?.lastHour ? { lastHour: almanac.lastHour } : {}),
    ...(newToday.length
      ? { newToday: [...newToday].sort((a, b) => b.records - a.records).slice(0, 3) }
      : {}),
  };
}

// --- the apps' own accounts, for tagging ----------------------------------------------
// Which accounts a weather post may tag is settled before Poe is asked, in code
// (gates/weather.js appAccountProblem), and Poe is shown only those. Poe can name
// any app read_weather tells it about, so they are looked up for the moment's apps
// and the last day's busiest, by records and by accounts.

/** How many app accounts Poe is offered with one moment. */
const MAX_OFFERED = 6;

/** The last 24 hours' busiest apps outside Bluesky (/api/weather-history?range=day), checked: [{ domain, accounts, collections }]. */
export function parseHistoryApps(body) {
  if (!isObject(body)) return [];
  const app = (a, accounts) => {
    const domain = isObject(a) ? domainOf(a.domain) : null;
    return domain ? [{ domain, ...(accounts === null ? {} : { accounts }), collections: collectionsOf(a.collections) }] : [];
  };
  return [
    ...list(body.apps).flatMap((a) => app(a, isObject(a) ? count(a.accounts) : null)),
    ...list(isObject(body.accounts) ? body.accounts.apps : []).flatMap((a) => app(a, isObject(a) ? count(a.active) : null)),
  ].slice(0, 40);
}

/**
 * The apps a post about this moment might name, each once, the moment's own first:
 * { domain, accounts, collections }, with the most accounts any reading counted and
 * every collection any heard (the namespace's lexicon authority is checked for each).
 */
export function appsNamed(facts, historyApps = []) {
  const byDomain = new Map();
  const add = (a) => {
    if (!a?.domain) return;
    const was = byDomain.get(a.domain) ?? { domain: a.domain, accounts: null, collections: [] };
    const accounts = [was.accounts, a.accounts].filter(Number.isFinite);
    byDomain.set(a.domain, {
      domain: a.domain,
      accounts: accounts.length ? Math.max(...accounts) : null,
      collections: [...new Set([...was.collections, ...(a.collections ?? [])])].slice(0, 6),
    });
  };
  add(facts?.trigger?.app);
  for (const a of facts?.newToday ?? []) add(a);
  for (const a of facts?.lastMinute?.apps ?? []) add(a);
  for (const a of historyApps) add(a);
  return [...byDomain.values()];
}

const dnsResolver = new Resolver({ timeout: 3000, tries: 2 });

/**
 * The DIDs a lexicon authority's `_lexicon` TXT record names (`did=did:plc:...`): []
 * when it has none, a throw when DNS couldn't say.
 */
export async function lexiconDids(authority) {
  if (!authority) return [];
  let records;
  try {
    records = await dnsResolver.resolveTxt(`_lexicon.${authority}`);
  } catch (err) {
    if (err.code === 'ENOTFOUND' || err.code === 'ENODATA') return [];
    throw err;
  }
  return records.map((chunks) => chunks.join('').trim())
    .filter((t) => t.startsWith('did='))
    .map((t) => t.slice(4).trim());
}

/** Whether a weather post tagged (or, held, would have tagged) this DID in the last weatherTagCooldownDays. */
function taggedRecently(did, nowMs, g) {
  const days = Number.isFinite(g.weatherTagCooldownDays) ? g.weatherTagCooldownDays : 7;
  const since = new Date(nowMs - days * DAY).toISOString();
  return db.prepare(`SELECT tagged FROM weather_post WHERE tagged IS NOT NULL
    AND ((status = 'posted' AND posted_at >= ?) OR (status IN ('held', 'posting', 'post_failed') AND updated_at >= ?))`)
    .all(since, since).some((r) => {
      try { return JSON.parse(r.tagged).some((m) => m.did === did); }
      catch { return true; }   // can't tell: treat it as tagged
    });
}

/**
 * The apps a post about this moment might name, each looked up and checked against
 * appAccountProblem: [{ app, profile, problem }]. Throws when a lookup fails.
 */
async function checkedApps(facts, { nowMs, deps, g }) {
  const history = await fetchJson(`${config.weather.apiBase}/weather-history?range=day`, deps.fetcher)
    .then(parseHistoryApps)
    .catch((err) => {
      logger.warn('weather history unavailable for app accounts', { error: err.message });
      return [];
    });
  const apps = appsNamed(facts, history).filter((a) => enoughAccounts(a, g) && a.collections.length).slice(0, 25);
  if (!apps.length) return [];
  const profiles = await deps.profilesByHandle(apps.map((a) => a.domain));
  const looked = await Promise.all(apps.map(async (app) => {
    const profile = profiles.get(app.domain) ?? null;
    // DNS only for an app that has an account by its name. A lookup that fails is
    // null, and an app whose namespace can't be read isn't offered.
    const authorities = profile?.handle === app.domain
      ? new Map(await Promise.all(app.collections.map(async (c) =>
        [c, await deps.lexiconDids(lexiconAuthority(c)).catch(() => null)])))
      : null;
    return { app, profile, authorities };
  }));
  // An app that publishes its lexicons from a second account (lexicon.germnetwork.com
  // for germnetwork.com): that account's handle, for the DIDs named in the app's own
  // zone only, the one place appAccountProblem lets a second account count. Usually
  // nobody, so no call; a failed one leaves those apps not offered, as before.
  const seconds = [...new Set(looked.flatMap(({ app, profile, authorities }) => [...(authorities ?? [])]
    .filter(([c]) => lexiconAuthority(c) === app.domain)
    .flatMap(([, dids]) => dids ?? [])
    .filter((did) => did !== profile.did)))].slice(0, 25);
  const handles = seconds.length
    ? await deps.handlesByDid(seconds).catch((err) => {
      logger.warn('lexicon accounts not looked up; apps that publish from one are not offered', { error: err.message });
      return new Map();
    })
    : new Map();
  const ctx = {
    gates: g, botDid: config.botDid, isDenied, taggedRecently: (did) => taggedRecently(did, nowMs, g),
    handleOf: (did) => handles.get(did) ?? null,
  };
  const checked = looked.map(({ app, profile, authorities }) =>
    ({ app, profile, problem: appAccountProblem(app, profile, authorities, ctx) }));
  for (const { app, profile, problem } of checked) {
    if (problem && profile) logger.debug('app account not offered for tagging', { app: app.domain, problem });
  }
  return checked;
}

/**
 * What a post about this moment may do with the apps it names, settled before Poe is
 * asked: `accounts` it may tag ([{ handle, did, displayName }], each an app's own account
 * that passed appAccountProblem) and `links`, the apps whose names link to their sites
 * ([{ domain, did }]: appLinkable, and the site answered). Never throws: a lookup that
 * fails leaves the post with nobody to tag and no name to link, and the moment goes to
 * Poe as before.
 */
export async function appsFor(facts, { nowMs = Date.now(), deps = defaultDeps, g = gates() } = {}) {
  const tagging = maxTags(g) > 0;
  const linking = linkApps(g);
  if (!tagging && !linking) return { accounts: [], links: [] };
  let checked;
  try {
    checked = await checkedApps(facts, { nowMs, deps, g });
  } catch (err) {
    logger.warn('app accounts not looked up; the post tags nobody and links no app', { error: err.message });
    return { accounts: [], links: [] };
  }
  const accounts = tagging
    ? checked.filter((c) => !c.problem).slice(0, MAX_OFFERED)
      .map(({ profile }) => ({ handle: profile.handle, did: profile.did, displayName: profile.displayName }))
    : [];
  const vetted = linking ? checked.filter((c) => appLinkable(c.problem)) : [];
  const answered = await Promise.all(vetted.map(async ({ app }) => {
    try {
      return (await deps.siteOpens(`https://${app.domain}`)) === true;
    } catch {
      return false;
    }
  }));
  for (const [i, { app }] of vetted.entries()) {
    if (!answered[i]) logger.debug('app name not linked: its site did not answer', { app: app.domain });
  }
  const links = vetted.filter((_, i) => answered[i]).map(({ app, profile }) => ({ domain: app.domain, did: profile.did }));
  return { accounts, links };
}

/** The accounts a post about this moment may tag: appsFor's `accounts`, with no site checked. */
export async function appAccountsFor(facts, { nowMs = Date.now(), deps = defaultDeps, g = gates() } = {}) {
  return (await appsFor(facts, { nowMs, deps, g: { ...g, weatherLinkApps: false } })).accounts;
}

// --- state --------------------------------------------------------------------

const getRow = (id) => db.prepare('SELECT * FROM weather_post WHERE id = ?').get(id);

/** The last two days of moments, enough for every cap and cooldown. */
function recentRows(nowMs) {
  return db.prepare('SELECT * FROM weather_post WHERE created_at >= ? ORDER BY id')
    .all(new Date(nowMs - 2 * DAY).toISOString());
}

/** Move a row on, only from the status `from` when given, so two hands can't both settle it. */
function finish(id, status, extra = {}, from = null) {
  const cols = Object.keys(extra);
  return db.prepare(`UPDATE weather_post SET status = ?, ${cols.map((c) => `${c} = ?, `).join('')}updated_at = ?
    WHERE id = ?${from ? ' AND status = ?' : ''}`)
    .run(status, ...cols.map((c) => extra[c]), nowIso(), id, ...(from ? [from] : [])).changes > 0;
}

/** How many of Poe's weather posts it reads as its last few, the ones not to open, list or end like. */
export const RECENT_POSTS = 8;
/**
 * How far back the ones before those go, and how many at most. Poe comes back to the
 * same subjects every few weeks, and with only its last eight (four days) in view it
 * couldn't tell: on 2026-12-18 it opened "the atmosphere has its headphones on" for
 * the third time since November, the last 28 days before.
 */
export const EARLIER_DAYS = 42;
export const EARLIER_POSTS = 60;

/**
 * Poe's weather posts, newest first, so it doesn't repeat itself: `recent`, its last
 * few, and `earlier`, the six weeks before them.
 */
export function pastPosts(nowMs = Date.now()) {
  // Only the watcher's own kinds: the agent's schema refuses any other, and an
  // operator's weather post (operator-posts.js, kind 'operator') is here for the caps.
  const rows = db.prepare(`SELECT kind, post_text AS text, posted_at AS postedAt FROM weather_post
    WHERE status = 'posted' AND kind IN (${MOMENT_KINDS.map(() => '?').join(', ')})
    ORDER BY posted_at DESC LIMIT ?`).all(...MOMENT_KINDS, RECENT_POSTS + EARLIER_POSTS);
  const since = new Date(nowMs - EARLIER_DAYS * DAY).toISOString();
  return { recent: rows.slice(0, RECENT_POSTS), earlier: rows.slice(RECENT_POSTS).filter((p) => p.postedAt >= since) };
}

/**
 * The weather card, or a throw. Redirects are refused, not followed: when the card
 * can't be drawn at all, the website redirects to the home page's card, and that is
 * the one card a weather post must never carry.
 */
async function fetchCard(url) {
  const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20_000) });
  const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (res.status !== 200 || type !== 'image/png' || Number(res.headers.get('content-length')) > CARD_MAX_BYTES) {
    await res.body?.cancel?.().catch(() => undefined);
    throw new Error(`the weather card answered ${res.status} ${type || 'untyped'}`);
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > CARD_MAX_BYTES) throw new Error('the weather card is over 1 MB');
  return { bytes, mimeType: 'image/png' };
}

export const defaultDeps = {
  fetcher: (...args) => fetch(...args),
  fetchPage: dispatchDeps.fetchPage,
  fetchCard,
  uploadBlob: dispatchDeps.uploadBlob,
  createPost: dispatchDeps.createPost,
  getOwnPost: dispatchDeps.getOwnPost,
  // the apps' own accounts (appsFor)
  profilesByHandle: (handles) => profilesByHandle(handles),
  lexiconDids,
  // getProfiles takes DIDs as well as handles, and leaves out a handle that doesn't verify
  handlesByDid: async (dids) => new Map([...(await profilesByHandle(dids)).values()].map((p) => [p.did, p.handle])),
  // whether a vetted app's site answers, before its name may link (appsFor)
  siteOpens: (url) => siteOpens(url),
};

// --- the card as the moment saw it ------------------------------------------------

/**
 * Each moment's card, drawn when the moment came (id -> { design, card, at, createdAt }), so the
 * post shows the sky Poe was told about rather than the sky once it has written: a
 * storm at 606 new records a second that fell back to 597 while Poe wrote went out as
 * "stormy!" over a card saying gusty. Kept in memory: after a restart, or when Poe
 * picks a page drawn in another design, the post fetches its card fresh, as before.
 */
const captured = new Map();

async function captureCard(id, createdAt, moment, nowMs, deps) {
  try {
    const app = appOf(moment.kind, moment.subject);
    const card = await deps.fetchCard(freshCardUrl(WEATHER_CARD, moment.kind, nowMs, null, app));
    // with the row's created_at, so a card is only ever its own moment's
    captured.set(id, { design: cardDesign(moment.kind), app, card, at: nowMs, createdAt });
  } catch (err) {
    logger.warn('weather card not drawn with the moment; the post fetches its own', { id, kind: moment.kind, error: err.message });
  }
}

/** Cards kept longer than a draft can take, and its card after it: their moments are over. */
function forgetOldCards(nowMs) {
  const keep = config.weather.draftTimeoutMs + CARD_WAIT_MS;
  for (const [id, c] of captured) if (nowMs - c.at > keep) captured.delete(id);
}

// --- asking Poe -------------------------------------------------------------------

async function dispatchMoment(payload, fetcher) {
  const res = await fetcher(`${config.agentUrl}/weather/moment`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-atpotato-secret': config.sharedSecret },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });
  await res.body?.cancel?.().catch(() => undefined);
  if (res.status !== 202) throw new Error(`agent answered ${res.status}`);
}

/**
 * Settle what a crash or a lost draft left behind: a moment with no draft after
 * WEATHER_DRAFT_TIMEOUT_MS expires, a draft never processed is processed, and a
 * post whose fate is unknown is looked up under its record key.
 */
async function settle(nowMs, deps) {
  forgetOldCards(nowMs);
  db.prepare(`UPDATE weather_post SET status = 'expired', updated_at = ? WHERE status = 'dispatched' AND created_at < ?`)
    .run(nowIso(), new Date(nowMs - config.weather.draftTimeoutMs).toISOString());
  // A minute old, so the callback's own run of a fresh draft isn't raced.
  for (const { id } of db.prepare(`SELECT id FROM weather_post WHERE status = 'drafted' AND updated_at < ?`)
    .all(new Date(nowMs - 60_000).toISOString())) {
    await handleWeatherDraft(id, deps);
  }
  const stuck = db.prepare(`SELECT * FROM weather_post WHERE status = 'posting' AND updated_at < ?`)
    .all(new Date(nowMs - POSTING_STUCK_MS).toISOString());
  for (const row of stuck) {
    const found = await deps.getOwnPost(row.post_rkey).catch(() => undefined);
    if (found === undefined) continue;   // couldn't tell; try again next time
    if (found) finish(row.id, 'posted', { post_uri: found.uri, post_cid: found.cid, posted_at: row.updated_at }, 'posting');
    else finish(row.id, 'post_failed', { detail: 'the post never appeared under its key' }, 'posting');
  }
}

/**
 * One look at the sky. Returns what happened, for the log and the tests:
 * { asked: { id, kind, subject } } or { skipped: <reason> }.
 */
export async function weatherTick({ nowMs = Date.now(), deps = defaultDeps } = {}) {
  const w = config.weather;
  if (w.mode === 'off' || config.stage < 3) return { skipped: 'off' };
  await settle(nowMs, deps);
  if (killSwitchEngaged()) return { skipped: 'kill_switch' };
  if (isNapping()) return { skipped: 'nap' };
  const g = gates();
  const rows = recentRows(nowMs);
  const blocked = askGate(rows, nowMs, g);
  if (blocked) return { skipped: blocked };

  const [reading, almanac] = await Promise.all([
    fetchJson(`${w.apiBase}/atmosphere`, deps.fetcher).then(parseReading).catch((err) => {
      logger.warn('weather reading unavailable', { error: err.message });
      return null;
    }),
    fetchJson(`${w.apiBase}/weather-almanac?tz=UTC`, deps.fetcher).then((b) => parseAlmanac(b, nowMs)).catch((err) => {
      logger.warn('weather almanac unavailable', { error: err.message });
      return null;
    }),
  ]);
  if (!reading && !almanac) return { skipped: 'no_weather' };

  const moment = pickMoment(dueMoments({ reading, almanac, nowMs, gates: g }), rows, nowMs, g);
  if (!moment) return { skipped: 'nothing_due' };

  const facts = factsFor(moment, reading, almanac, g);
  // The accounts it may tag, checked now: Poe is shown their handles and names, and
  // the post can tag only those DIDs, so a handle that moves before it posts can't
  // change who is tagged. The apps whose names it may link are checked in the same
  // lookup; Poe isn't told which, since a name it writes bare links or doesn't
  // whatever it says.
  const { accounts, links } = await appsFor(facts, { nowMs, deps, g });
  if (accounts.length) {
    facts.tagging = { upTo: maxTags(g), accounts: accounts.map(({ handle, displayName }) => ({ handle, displayName })) };
  }
  const at = new Date(nowMs).toISOString();
  const id = Number(db.prepare(`INSERT INTO weather_post (kind, subject, facts, tag_accounts, link_apps, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'dispatched', ?, ?)`).run(moment.kind, moment.subject, JSON.stringify(facts),
    accounts.length ? JSON.stringify(accounts) : null, links.length ? JSON.stringify(links) : null, at, at).lastInsertRowid);
  // the card first, as the sky is now, before Poe takes its few minutes to write
  await captureCard(id, at, moment, nowMs, deps);
  // `earlier` only when there is some, so a moment with none is the one the agent always took.
  const { recent, earlier } = pastPosts(nowMs);
  try {
    await dispatchMoment({ momentId: `wx-${id}`, kind: moment.kind, facts, recent, ...(earlier.length ? { earlier } : {}) },
      deps.fetcher);
  } catch (err) {
    captured.delete(id);
    finish(id, 'failed', { detail: err.message }, 'dispatched');
    logger.error('weather moment not dispatched', { id, kind: moment.kind, error: err.message });
    return { skipped: 'dispatch_failed' };
  }
  logger.info('weather moment sent to Poe', { id, kind: moment.kind, subject: moment.subject });
  return { asked: { id, kind: moment.kind, subject: moment.subject } };
}

// --- Poe's answer -------------------------------------------------------------------

/**
 * Validate and store a weather draft from the callback URL (callback.js). Returns { status, body, id? }.
 * `page` is the page of the report Poe said the post is about; one this droplet doesn't
 * know (a page newer than it, say) leaves the card on the whole report. `app` is the app Poe
 * named for that page's picture; it's kept if it looks like one, and whether the card shows
 * it is settled with the post (cardAppOf).
 */
export function receiveWeatherDraft(body) {
  if (!isObject(body)) return { status: 400, body: { error: 'BadRequest' } };
  const { key, momentId, text, links, page, app } = body;
  const id = typeof momentId === 'string' ? /^wx-(\d{1,15})$/.exec(momentId)?.[1] : null;
  if (typeof key !== 'string' || !key.trim() || key.length > 500 || !id || typeof text !== 'string' ||
      text.length > 10000 || (links != null && (!Array.isArray(links) || links.some((l) => typeof l !== 'string'))) ||
      (page != null && (typeof page !== 'string' || page.length > 64)) ||
      (app != null && (typeof app !== 'string' || app.length > 127))) {
    return { status: 400, body: { error: 'BadRequest' } };
  }
  if (page != null && !weatherPageOf(page)) logger.warn('weather draft named a page this droplet doesn\'t know', { momentId, page });
  let claimed;
  try {
    claimed = db.prepare(`UPDATE weather_post SET status = 'drafted', draft_key = ?, draft_text = ?, page = ?, app = ?, updated_at = ?
      WHERE id = ? AND status = 'dispatched'`).run(key.trim(), text, weatherPageOf(page), domainOf(app), nowIso(), Number(id)).changes > 0;
  } catch (err) {
    if (!/UNIQUE/i.test(err.message)) throw err;
    claimed = false;   // the same draft delivered twice
  }
  if (!claimed) return { status: 200, body: { ok: true, ignored: true } };
  return { status: 200, body: { ok: true }, id: Number(id) };
}

/** The app accounts a moment's post may tag, as they were checked when Poe was asked. */
function offeredAccounts(row) {
  try {
    const list = JSON.parse(row.tag_accounts ?? '[]');
    return Array.isArray(list) ? list.filter((a) => typeof a?.handle === 'string' && typeof a?.did === 'string') : [];
  } catch {
    return [];
  }
}

/** The apps whose names a moment's post may link, as they were checked when Poe was asked. */
function offeredLinks(row) {
  try {
    const list = JSON.parse(row.link_apps ?? '[]');
    return Array.isArray(list) ? list.filter((a) => typeof a?.domain === 'string' && typeof a?.did === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Gate a stored draft and, when allowed, post it. Never throws; each outcome is
 * the row's status. Safe to call twice: only a `drafted` row is processed. A post
 * tags only the app accounts the moment offered (`tag_accounts`), at the DIDs they
 * were checked at, and links only the app names it was cleared to (`link_apps`).
 */
export async function handleWeatherDraft(id, deps = defaultDeps) {
  const row = getRow(id);
  if (row?.status !== 'drafted') return;
  const draft = String(row.draft_text ?? '').trim();
  const page = weatherPageOf(row.page);
  const log = { id, kind: row.kind, subject: row.subject, ...(page ? { page } : {}) };

  if (isSkip(draft)) {
    const code = skipCode(draft);
    if (!finish(id, 'skipped', {
      detail: draft.replace(/^skip\s*[:\-–—.!]?\s*/i, '').slice(0, 300) || null, skip_code: code,
    }, 'drafted')) return;
    logger.info('Poe skipped a weather moment', { ...log, why: draft, code });
    return;
  }

  const g = gates();
  const last = db.prepare(`SELECT post_text FROM weather_post WHERE status = 'posted' ORDER BY posted_at DESC LIMIT 1`).get();
  const verdict = evaluateWeatherDraft(draft, {
    gates: g, killSwitch: killSwitchEngaged, lastPostText: last?.post_text ?? null, taggable: offeredAccounts(row),
  });
  if (!verdict.ok) {
    if (!finish(id, 'rejected', { gate: verdict.gate, detail: verdict.detail }, 'drafted')) return;
    logger.warn('weather draft rejected', { ...log, gate: verdict.gate, detail: verdict.detail, draft });
    return;
  }
  const text = faceRules(verdict.text, { maxGraphemes: g.faceMaxGraphemes });
  // Somebody who asked Poe to leave them alone since the moment was asked is left alone.
  const mentions = (verdict.mentions ?? []).filter((m) => !isDenied(m.did));
  const tagged = mentions.length ? JSON.stringify(mentions) : null;
  if (mentions.length) log.tags = mentions.map((m) => m.handle);
  // The same for the apps whose names link: those cleared when Poe was asked, that the
  // text names bare, less any whose account has opted out since.
  const linkable = offeredLinks(row).filter((l) => !isDenied(l.did)).map((l) => l.domain);
  const named = [...new Set(findSiteNames(text).map((s) => s.host))].filter((h) => linkable.includes(h));
  const linked = named.length ? JSON.stringify(named) : null;
  if (named.length) log.links = named;

  if (config.weather.mode !== 'post' || config.stage < 4) {
    if (!finish(id, 'held', { gate: 'draft_mode', post_text: text, tagged, linked }, 'drafted')) return;
    logger.info('weather draft held (WEATHER_POSTS is not post, or stage < 4)', { ...log, draft: text });
    return;
  }
  if (isNapping()) {
    finish(id, 'rejected', { gate: 'nap', post_text: text }, 'drafted');
    return;
  }
  const capped = postGate(recentRows(Date.now()), Date.now(), g);
  if (capped) {
    if (!finish(id, 'rejected', { gate: capped, post_text: text }, 'drafted')) return;
    logger.info('weather draft over the caps', { ...log, gate: capped });
    return;
  }

  // The card before anything is claimed: the one drawn with the moment when the post
  // keeps its design and its app, else a fresh one. Without it the draft stays drafted, and
  // the next tick (settle) tries again, until CARD_WAIT_MS has passed since it came in.
  // The app on it: the one Poe named, if the post names it too, else a new app's moment's own.
  const app = cardAppOf(row.app, text) ?? appOf(row.kind, row.subject);
  if (row.app) log.app = app === row.app ? app : `${row.app} (not named in the post)`;
  let thumb;
  try {
    const kept = captured.get(id);
    const card = kept?.createdAt === row.created_at && kept.design === cardDesign(row.kind, page) &&
      (kept.design !== 'mix' || kept.app === app)
      ? kept.card
      : await deps.fetchCard(freshCardUrl(WEATHER_CARD, row.kind, Date.now(), page, app));
    thumb = await deps.uploadBlob(card.bytes, card.mimeType);
    captured.delete(id);
  } catch (err) {
    if (Date.now() - Date.parse(row.updated_at) < CARD_WAIT_MS) {
      logger.warn('weather card not ready; the post waits for it', { ...log, error: err.message });
      return;
    }
    if (finish(id, 'rejected', { gate: 'no_card', detail: err.message, post_text: text }, 'drafted')) {
      logger.warn('weather post dropped: no weather card', { ...log, error: err.message });
    }
    return;
  }

  // The key first, so a post whose fate a crash leaves unknown is found, not repeated.
  const rkey = nextTid();
  if (!db.prepare(`UPDATE weather_post SET status = 'posting', post_rkey = ?, post_text = ?, tagged = ?, linked = ?, updated_at = ?
    WHERE id = ? AND status = 'drafted'`).run(rkey, text, tagged, linked, nowIso(), id).changes) return;

  // The page only for the card's words; its image is never used (WEATHER_CARD).
  const pageUrl = weatherPageUrl(page);
  let html = null;
  try {
    const res = await deps.fetchPage(pageUrl);
    if (res.status === 200) html = res.html;
  } catch (err) {
    logger.warn('weather page unreachable for the card', { page: pageUrl, error: err.message });
  }
  const record = buildAnnouncement({
    text,
    pageUrl,
    title: (html && ogContent(html, 'og:title')) || CARD_TITLE,
    description: (html && ogContent(html, 'og:description')) || CARD_DESCRIPTION,
    thumb,
    mentions,
    siteLinks: named,
  });
  try {
    const res = await deps.createPost(record, rkey);
    finish(id, 'posted', { post_uri: res.uri, post_cid: res.cid, posted_at: nowIso() }, 'posting');
    logger.info('weather post posted', { ...log, uri: res.uri, url: postUrl(res.uri) });
  } catch (err) {
    finish(id, 'post_failed', { detail: err.message }, 'posting');
    logger.error('weather post failed', { ...log, rkey, error: err.message });
  }
}

// --- the watcher ------------------------------------------------------------------

export function startWeatherWatch() {
  const w = config.weather;
  if (w.mode === 'off') return null;
  if (config.stage < 3 || !config.agentUrl || !config.sharedSecret) {
    logger.warn('weather posts disabled: they need stage 3 or higher and the agent', { mode: w.mode, stage: config.stage });
    return null;
  }
  if (!config.callbackUrl) logger.warn('weather posts: DROPLET_CALLBACK_URL is unset, so no draft can come back');
  if (w.mode === 'post' && config.stage < 4) logger.warn('WEATHER_POSTS=post below stage 4: every draft is held');
  logger.info('weather watch starting', { mode: w.mode, pollMs: w.pollMs, api: w.apiBase });
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const result = await weatherTick();
      if (!result.asked) logger.debug('weather tick', result);
    } catch (err) {
      logger.error('weather tick failed', { error: err.message });
    } finally {
      running = false;
    }
  };
  const first = setTimeout(tick, 30000);
  first.unref?.();
  const timer = setInterval(tick, w.pollMs);
  timer.unref?.();
  return timer;
}
