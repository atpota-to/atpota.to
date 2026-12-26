/**
 * The Atmosphere's weather, as the weather report at atpota.to/weather tells it: how
 * many new records a second the whole network writes, how much of the network isn't
 * Bluesky (the diversity index: the share of active accounts writing elsewhere, scaled by
 * how many apps they're spread across), which apps are busiest, and how it compares
 * with usual. Not the weather outside.
 *
 * The numbers come from the weather station (atmosphere/ in this repo), an always-on
 * firehose counter on the droplet, through atpota.to's own public endpoints, the ones
 * the page reads:
 *
 *   /api/atmosphere               the last 60 seconds
 *   /api/weather-history?range=   day | week | month, from the station's rows
 *   /api/weather-almanac?tz=      today's high and low, the last hour against usual,
 *                                 apps heard for the first time, the week as a heat map
 *   /api/weather-span?span=hour   the last hour against the hour before: feels like,
 *                                 gusts, humidity, visibility, active accounts
 *   /api/weather-forecast         the next 12 hours, the network's sunrise and sunset,
 *                                 and how good the forecast has been
 *
 * And where the atmosphere lives: the PDS hosts, from the station's census of the relay's
 * list every 10 minutes (`hosts` on /api/atmosphere), with their history and the PLC
 * directory's day by day (sign-ups, accounts moving house and which host each mover left
 * for which, air quality; `hosts` on /api/weather-history). And one host on its own
 * (/api/weather-history?host=): its accounts, and who moved in and away, by the other host.
 * And every host on one top-level domain, or every top-level domain, from the station's host
 * registry (/api/weather-history?tld= and ?tlds): hosts in any state, first and last seen.
 *
 * No credentials, and nothing here can write. The website checks every field first;
 * this checks again (app names are someone else's text) and does the arithmetic, so the
 * model gets rates, percentages and comparisons instead of hundreds of raw rows.
 *
 * Coverage is part of every answer. The station only reports what it heard, and a week
 * it heard half of is half a week, so `heardPercent` says how much, and a comparison is
 * left out when either side is too thin to say. Each part is read on its own; one that
 * fails is named in `unavailable` and the rest still comes back.
 *
 * tools/read_weather.ts hands these to the model.
 */

export const WEATHER_PAGE = "https://atpota.to/weather";
const API = "https://atpota.to/api";
const FETCH_MS = 6_000;
const MAX_BYTES = 1_000_000;
const DAY = 86_400_000;
const WEEK = 7 * DAY;
/** How long the station listens before an outlook means anything: one of every hour of the week. */
const OUTLOOK_MIN_SECONDS = 6 * 86_400;
const TOP = 10;
/**
 * The station has listened live since this; before, its days came from Jetstream's
 * archive, which keeps few edits and so hears fewer accounts outside Bluesky. Their
 * diversity index isn't comparable with a live day's (website/server/weather-almanac.ts
 * LIVE_SINCE, the same date).
 */
const LIVE_SINCE = Date.parse("2026-10-20T16:50:00Z");

/**
 * The weather words, as the website and the station have them (website/server/atmosphere.ts
 * and atmosphere/src/atmosphere.js; change all three together). New records a second,
 * every app, at which each condition starts, and the diversity index at which each level
 * starts. tests/weather.test.mjs checks these against the website's.
 */
export const CONDITIONS = [["stormy", 600], ["gusty", 500], ["breezy", 400], ["light", 300]] as const;
export const DIVERSITY_LEVELS = [["extreme", 11], ["very high", 8], ["high", 6], ["moderate", 3]] as const;
/** The hosting diversity at which each level starts, on its own (logarithmic) scale; below the first, "early days". */
export const HOSTING_LEVELS = [["flourishing", 200], ["well spread", 75], ["spreading", 25], ["taking root", 10]] as const;

export type Condition = "calm" | (typeof CONDITIONS)[number][0];
export type DiversityLevel = "low" | (typeof DIVERSITY_LEVELS)[number][0];
export type Report = "now" | "today" | "week" | "hosts" | "forecast";

export function conditionFor(perSecond: number): Condition {
  for (const [name, from] of CONDITIONS) if (perSecond >= from) return name;
  return "calm";
}

export function diversityLevel(index: number): DiversityLevel {
  for (const [name, from] of DIVERSITY_LEVELS) if (index >= from) return name;
  return "low";
}

export function hostingLevel(index: number): "early days" | (typeof HOSTING_LEVELS)[number][0] {
  for (const [name, from] of HOSTING_LEVELS) if (index >= from) return name;
  return "early days";
}

// ---------- checking what came back ----------

const DOMAIN_RE = /^[a-z0-9-]{1,63}\.[a-z0-9-]{1,63}$/;
const NSID_RE = /^[a-z][a-z0-9-]{0,62}(?:\.[a-z0-9][a-z0-9-]{0,62}){1,}\.[a-z][a-z0-9]{0,62}$/i;
const TZ_RE = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+){0,2}$/;

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);

/** A count: sums of numeric arrive as numbers or strings. null if it isn't one. */
function count(x: unknown): number | null {
  const n = typeof x === "number" ? x : typeof x === "string" && x.trim() !== "" ? Number(x) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function counts<K extends string>(x: unknown, keys: readonly K[]): Record<K, number> | null {
  if (!isRecord(x)) return null;
  const out = {} as Record<K, number>;
  for (const k of keys) {
    const n = count(x[k]);
    if (n === null) return null;
    out[k] = n;
  }
  return out;
}

function iso(x: unknown): string | null {
  if (typeof x !== "string") return null;
  const t = Date.parse(x);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

const domainOf = (x: unknown): string | null => (typeof x === "string" && DOMAIN_RE.test(x) ? x : null);

const HOSTNAME_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** A PDS's hostname, checked (someone else's text). */
const hostnameOf = (x: unknown): string | null => (typeof x === "string" && HOSTNAME_RE.test(x) ? x : null);

/** Up to three collection names that look like NSIDs. */
const collectionsOf = (x: unknown): string[] =>
  list(x).filter((c): c is string => typeof c === "string" && c.length <= 253 && NSID_RE.test(c)).slice(0, 3);

/** An IANA time zone this runtime knows, or null. */
export function timeZoneOf(raw: string | undefined): string | null {
  const tz = raw?.trim() || "UTC";
  if (tz.length > 64 || !TZ_RE.test(tz)) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
}

// ---------- arithmetic ----------

const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Records a second, one decimal. */
const rate = (n: number, seconds: number) => (seconds > 0 ? round1(n / seconds) : 0);

/** The percent of new records written outside Bluesky, two decimals (it is often under one). */
const indexOf = (elsewhere: number, creates: number) => (creates > 0 ? round2((100 * elsewhere) / creates) : 0);

/** How much of a span the station heard, in percent; a sliver keeps a decimal, so it never reads as nothing. */
function heardPercent(seconds: number, spanMs: number): number {
  const pct = spanMs > 0 ? Math.min(100, (seconds * 100_000) / spanMs) : 0;
  return pct < 1 ? round1(pct) : Math.round(pct);
}

const changePercent = (now: number, before: number) => Math.round((now / before - 1) * 100);

const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const UTC_WEEKDAYS = ["sunday", ...WEEKDAYS.slice(0, 6)];

function local(ms: number, tz: string, opts: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("en-US", { ...opts, timeZone: tz }).format(ms).toLowerCase();
}

/** "thursday, oct 15, 15:00" in `tz`. */
const hourAt = (t: string, tz: string) =>
  local(Date.parse(t), tz, { weekday: "long", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** How an app did against an earlier window, by rate, in words. null when the earlier window is too thin to say. */
function appChange(creates: number, prevCreates: number, seconds: number, prevSeconds: number, earlier: string): string | null {
  if (seconds <= 0 || prevSeconds < seconds * 0.5) return null;
  if (prevCreates === 0) return `new: none at all ${earlier}`;
  return percentWords(changePercent(creates / seconds, prevCreates / prevSeconds), earlier);
}

/** Accounts don't scale with time, so only when both windows were heard about as well. */
function accountChange(active: number, prevActive: number, seconds: number, prevSeconds: number, earlier: string): string | null {
  if (seconds <= 0 || prevSeconds < seconds * 0.9 || prevSeconds > seconds * 1.1) return null;
  if (prevActive === 0) return `new: nobody at all ${earlier}`;
  return percentWords(changePercent(active, prevActive), earlier);
}

function percentWords(pct: number, earlier: string): string {
  if (pct >= 15) return `up ${Math.min(pct, 999)}% on ${earlier}`;
  if (pct <= -15) return `down ${-pct}% on ${earlier}`;
  return `about the same as ${earlier}`;
}

/** A diversity index against an earlier one, as the weather page words it. */
function mixWords(index: number, before: number, earlier: string): string | null {
  if (before <= 0) return null;
  const mix = index / before;
  if (mix >= 1.3) return `a more mixed sky than ${earlier}`;
  if (mix <= 0.77) return `a little less mixed than ${earlier}`;
  return `about as mixed as ${earlier}`;
}

const mean = (xs: number[]) => round2(xs.reduce((sum, x) => sum + x, 0) / xs.length);

// ---------- fetching ----------

type Fetch = typeof fetch;

async function getJson(fetchImpl: Fetch, path: string): Promise<unknown> {
  const res = await fetchImpl(`${API}/${path}`, {
    headers: { accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(FETCH_MS),
  });
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`status ${res.status}`);
  }
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new Error("response too large");
  return JSON.parse(text);
}

// ---------- now: the last 60 seconds ----------

export function nowReport(body: unknown, span?: unknown) {
  if (!isRecord(body)) return null;
  const measuredAt = iso(body.measuredAt);
  const seconds = count(body.seconds);
  const records = counts(body.records, ["perSecond", "bluesky", "elsewhere"] as const);
  const perSecond = counts(body.perSecond, ["posts", "likes", "reposts", "follows"] as const);
  const diversity = counts(body.diversity, ["index", "apps", "collections"] as const);
  if (!measuredAt || !seconds || !records || !perSecond || !diversity) return null;
  const parts = counts(body.diversity, ["share", "spread"] as const);
  const events = counts(body.events, ["updates", "deletes", "identity", "account"] as const);
  const apps = list(body.apps).flatMap((a) => {
    const domain = isRecord(a) ? domainOf(a.domain) : null;
    const c = counts(a, ["perSecond", "count"] as const);
    const accounts = isRecord(a) ? count(a.accounts) : null;
    return domain && c && isRecord(a)
      ? [{ domain, perSecond: c.perSecond, records: c.count, ...(accounts === null ? {} : { accounts }), collections: collectionsOf(a.collections) }]
      : [];
  }).slice(0, TOP);
  const a = counts(body.accounts, ["active", "bluesky", "elsewhere", "index"] as const);
  const accounts = a && isRecord(body.accounts)
    ? {
      active: a.active,
      bluesky: a.bluesky,
      elsewhere: a.elsewhere,
      indexPercent: Math.min(a.index, 100),
      apps: list(body.accounts.apps).flatMap((x) => {
        const domain = isRecord(x) ? domainOf(x.domain) : null;
        const n = isRecord(x) ? count(x.accounts) : null;
        return domain && n !== null ? [{ domain, accounts: n }] : [];
      }).slice(0, TOP),
    }
    : undefined;
  return {
    report: "now" as const,
    page: WEATHER_PAGE,
    measuredAt,
    seconds,
    // "sample": the station was out of reach, so the website listened to a few seconds of the firehose itself
    source: body.source === "station" ? "station" : "sample",
    condition: conditionFor(records.perSecond),
    records: { perSecond: records.perSecond, blueskyPerSecond: records.bluesky, elsewherePerSecond: records.elsewhere },
    bluesky: { postsPerSecond: perSecond.posts, likesPerSecond: perSecond.likes, repostsPerSecond: perSecond.reposts, followsPerSecond: perSecond.follows },
    ...(events ? { events: { updatesPerSecond: events.updates, deletesPerSecond: events.deletes, identityPerSecond: events.identity, accountPerSecond: events.account } } : {}),
    diversity: {
      index: diversity.index,
      level: diversityLevel(diversity.index),
      // what the index is made of: the percent of active accounts that wrote elsewhere, and how many apps' worth they're spread across
      ...(parts ? { accountSharePercent: Math.min(parts.share, 100), spreadAcrossApps: round1(parts.spread) } : {}),
      apps: diversity.apps,
      collections: diversity.collections,
    },
    apps,
    ...(accounts ? { accounts } : {}),
    ...hostsBrief(body.hosts),
    ...(() => {
      const lastHour = span === undefined ? null : lastHourOf(span);
      return lastHour ? { lastHour } : {};
    })(),
  };
}

/** The live census, short, for the reports that aren't about hosts (report "hosts" has the rest). */
function hostsBrief(x: unknown) {
  const h = hostsNowOf(x);
  if (!h) return {};
  return {
    hosts: {
      activeHosts: h.activeHosts,
      independentHosts: h.independentHosts,
      hostingDiversity: h.hostingDiversity,
      ...(h.wroteLately ? { wroteLately: h.wroteLately } : {}),
      more: 'report "hosts" has the whole census, sign-ups, accounts moving house and air quality',
    },
  };
}

// ---------- the station's rows (/api/weather-history) ----------

const POINT_KEYS = ["creates", "bluesky", "elsewhere", "posts", "likes", "reposts", "follows", "updates", "deletes", "identity", "account"] as const;
export type Point = { t: string; seconds: number; steady?: number } & Record<(typeof POINT_KEYS)[number], number>;
/** Active accounts, and the diversity index they make when the website sent it. */
type AccountTotals = { active: number; bluesky: number; elsewhere: number; index?: number };

/** `c` with the index on `x`, when there is one. */
function withIndex<T extends object>(x: unknown, c: T): T & { index?: number } {
  const index = isRecord(x) ? count(x.index) : null;
  return index === null ? c : { ...c, index };
}

function toPoint(x: unknown): Point | null {
  if (!isRecord(x)) return null;
  const t = iso(x.t);
  const seconds = count(x.seconds);
  const c = counts(x, POINT_KEYS);
  const steady = count(x.steady);
  return t && seconds && c ? { t, seconds, ...c, ...(steady === null ? {} : { steady }) } : null;
}

/** An hour that ran far past its steady count: one app's bulk import, mostly (website/server/weather-history.ts). */
type Burst = { t: string; records: number; app?: { domain: string; minute: string; records: number; collections: string[]; accounts?: number } };

function toBurst(x: unknown): Burst | null {
  const t = isRecord(x) ? iso(x.t) : null;
  const records = isRecord(x) ? count(x.records) : null;
  if (!isRecord(x) || !t || records === null) return null;
  const a = isRecord(x.app) ? x.app : null;
  const domain = a ? domainOf(a.domain) : null;
  const minute = a ? iso(a.minute) : null;
  const appRecords = a ? count(a.records) : null;
  const accounts = a ? count(a.accounts) : null;
  return domain && minute && appRecords !== null
    ? { t, records, app: { domain, minute, records: appRecords, collections: collectionsOf(a!.collections), ...(accounts === null ? {} : { accounts }) } }
    : { t, records };
}

export function parseHistory(body: unknown) {
  if (!isRecord(body) || !Array.isArray(body.points)) return null;
  const points = body.points.map(toPoint).filter((p): p is Point => p !== null);
  const compare = counts(body.compare, ["seconds", "prevSeconds"] as const);
  const apps = Array.isArray(body.apps)
    ? body.apps.flatMap((a) => {
      const domain = isRecord(a) ? domainOf(a.domain) : null;
      const c = counts(a, ["creates", "prevCreates"] as const);
      // different accounts that wrote it over the range, when the station's sketches had it
      const accounts = isRecord(a) ? count(a.accounts) : null;
      return domain && c && isRecord(a) ? [{ domain, ...c, ...(accounts === null ? {} : { accounts }), collections: collectionsOf(a.collections) }] : [];
    }).slice(0, TOP)
    : null;
  const appsOverTime = isRecord(body.appsOverTime)
    ? list(body.appsOverTime.points).flatMap((p) => {
      const t = isRecord(p) ? iso(p.t) : null;
      const n = isRecord(p) ? count(p.apps) : null;
      return t && n !== null ? [{ t, apps: n }] : [];
    })
    : null;
  let accounts: {
    seconds: number; prevSeconds: number; total: AccountTotals;
    /** Everyone in the earlier window, when the station kept their sketches, with the seconds those cover. */
    prev?: { seconds: number } & AccountTotals;
    points: ({ t: string; seconds: number } & AccountTotals)[];
    apps: { domain: string; active: number; prevActive: number; collections: string[] }[];
  } | null = null;
  const acc = isRecord(body.accounts) ? body.accounts : null;
  const accCover = counts(acc, ["seconds", "prevSeconds"] as const);
  const accTotal = counts(acc?.total, ["active", "bluesky", "elsewhere"] as const);
  const accPrev = counts(acc?.prev, ["seconds", "active", "bluesky", "elsewhere"] as const);
  // a range's diversity index is its average reading (minute, hour or day) when the server sends
  // one, as the weather page shows it: the whole range's own index climbs with its length
  const typical = (x: unknown) => (isRecord(x) && isRecord(x.typical) ? x.typical : x);
  if (acc && accCover && accTotal) {
    accounts = {
      ...accCover,
      total: withIndex(isRecord(acc.typical) ? acc.typical : acc.total, accTotal),
      ...(accPrev ? { prev: withIndex(typical(acc.prev), accPrev) } : {}),
      points: list(acc.points).flatMap((p) => {
        const t = isRecord(p) ? iso(p.t) : null;
        const c = counts(p, ["seconds", "active", "bluesky", "elsewhere"] as const);
        return t && c ? [withIndex(p, { t, ...c })] : [];
      }),
      apps: list(acc.apps).flatMap((a) => {
        const domain = isRecord(a) ? domainOf(a.domain) : null;
        const c = counts(a, ["active", "prevActive"] as const);
        return domain && c && isRecord(a) ? [{ domain, ...c, collections: collectionsOf(a.collections) }] : [];
      }).slice(0, TOP),
    };
  }
  const bursts = list(body.bursts).map(toBurst).filter((b): b is Burst => b !== null).slice(0, TOP);
  return { points, compare, apps, appsOverTime, accounts, bursts };
}

type History = NonNullable<ReturnType<typeof parseHistory>>;

export function sumPoints(points: Point[]): Point {
  const total = { t: points[0]?.t ?? "", seconds: 0 } as Point;
  for (const k of POINT_KEYS) total[k] = 0;
  for (const p of points) {
    total.seconds += p.seconds;
    for (const k of POINT_KEYS) total[k] += p[k];
  }
  // only when every point has one, or it would come up short
  if (points.length && points.every((p) => p.steady !== undefined)) total.steady = points.reduce((n, p) => n + p.steady!, 0);
  return total;
}

/**
 * The records that make the weather: new records with any burst left out, when the station
 * sent that (`steady`: no minute counts for more than 3 times its hour's median minute),
 * else all of them. One app's bulk import is in the record counts, not in the sky.
 */
const busy = (p: { creates: number; steady?: number }) => p.steady ?? p.creates;

/** A stretch of the station's rows, in weather words. */
function weatherOf(p: { seconds: number; creates: number; steady?: number }) {
  const perSecond = rate(busy(p), p.seconds);
  return { perSecond, condition: conditionFor(perSecond) };
}

/** The diversity index over a range, with its level, from the range's accounts (none without them). */
function diversityOf(a: { index?: number } | undefined) {
  return a?.index === undefined ? {} : { diversityIndex: a.index, diversityLevel: diversityLevel(a.index) };
}

/**
 * The diversity index against the earlier window's, as the weather page words it: only when
 * the station heard both about as well, like the apps' accounts.
 */
function mixOf(h: History, earlier: string) {
  const a = h.accounts;
  const was = a?.prev;
  if (!a || a.total.index === undefined || was?.index === undefined || a.seconds <= 0) return {};
  if (was.seconds < a.seconds * 0.9 || was.seconds > a.seconds * 1.1) return {};
  const mix = mixWords(a.total.index, was.index, earlier);
  return mix ? { diversityIndexBefore: was.index, mix } : {};
}

/** The busiest apps outside Bluesky over a range, each against the window before it. */
function appsOf(h: History, total: Point, earlier: string) {
  return (h.apps ?? []).map((a) => {
    const change = h.compare ? appChange(a.creates, a.prevCreates, h.compare.seconds, h.compare.prevSeconds, earlier) : null;
    return {
      domain: a.domain,
      records: a.creates,
      // how many different accounts wrote those records: thousands of records from one or two is somebody's batch, not a crowd
      ...(a.accounts === undefined ? {} : { accounts: a.accounts }),
      // its share of everything written outside Bluesky
      sharePercent: total.elsewhere > 0 ? round1((100 * a.creates) / total.elsewhere) : 0,
      ...(change ? { change } : {}),
      // its busiest collections in its single busiest minute of the range: what it writes, not a breakdown of the range
      collections: a.collections,
    };
  });
}

function accountsOf(h: History, spanMs: number, earlier: string) {
  const a = h.accounts;
  if (!a || a.seconds <= 0) return null;
  return {
    active: a.total.active,
    bluesky: a.total.bluesky,
    elsewhere: a.total.elsewhere,
    heardPercent: heardPercent(a.seconds, spanMs),
    apps: a.apps.map((x) => {
      const change = accountChange(x.active, x.prevActive, a.seconds, a.prevSeconds, earlier);
      // collections: its busiest in its single busiest minute of the last two days, not what its accounts wrote over the range.
      // tangled.org's accounts left its git repositories out from 2026-11-16 (atmosphere/src/accounts.js), so a change
      // against a window before that runs low
      return { domain: x.domain, accounts: x.active, ...(change ? { change } : {}), collections: x.collections };
    }),
  };
}

/** The busiest and quietest hours the station heard at least half of. */
function extremes(points: Point[], tz: string) {
  const heard = points.filter((p) => p.seconds >= 1800);
  if (!heard.length) return {};
  const byRate = [...heard].sort((a, b) => busy(b) / b.seconds - busy(a) / a.seconds);
  const describe = (p: Point) => ({ hour: hourAt(p.t, tz), ...weatherOf(p) });
  return { busiestHour: describe(byRate[0]!), quietestHour: describe(byRate[byRate.length - 1]!) };
}

// ---------- the almanac (/api/weather-almanac) ----------

const SUMS = ["seconds", "posts", "creates", "elsewhere"] as const;

export function parseAlmanac(body: unknown) {
  if (!isRecord(body)) return null;
  const today = (() => {
    const t = body.today;
    const sums = counts(t, SUMS);
    const start = isRecord(t) ? iso(t.start) : null;
    if (!isRecord(t) || !sums || !start) return null;
    const extreme = (x: unknown) => {
      const minute = isRecord(x) ? iso(x.minute) : null;
      const c = counts(x, ["perSecond"] as const);
      return minute && c ? { minute, perSecond: c.perSecond } : null;
    };
    return { start, ...sums, high: extreme(t.high), low: extreme(t.low) };
  })();
  const normal = (() => {
    const n = body.normal;
    if (!isRecord(n)) return null;
    const now = counts(n.now, SUMS);
    const days = counts(n.days, [...SUMS, "windows"] as const);
    const weeks = counts(n.weeks, [...SUMS, "windows"] as const);
    if (!now || !days || !weeks) return null;
    // the diversity index of the last whole hour, and on average of the same hour on the days and weeks before
    const d = isRecord(n.diversity) ? n.diversity : null;
    const dNow = counts(d?.now, ["index", "elsewhere"] as const);
    const dDays = counts(d?.days, ["windows", "index"] as const);
    const dWeeks = counts(d?.weeks, ["windows", "index"] as const);
    const hour = d ? iso(d.hour) : null;
    // and that hour's active accounts against the same hours', where each was heard nearly whole
    const acc = isRecord(d?.accounts) ? d.accounts : null;
    const aNow = acc ? count(acc.now) : null;
    const aDays = counts(acc?.days, ["windows", "active"] as const);
    const aWeeks = counts(acc?.weeks, ["windows", "active"] as const);
    const accounts = aNow !== null && aDays && aWeeks ? { now: aNow, days: aDays, weeks: aWeeks } : null;
    const diversity = hour && dNow && dDays && dWeeks
      ? { hour, now: dNow, days: dDays, weeks: dWeeks, ...(accounts ? { accounts } : {}) }
      : null;
    return { historyStart: iso(n.historyStart), now, days, weeks, diversity };
  })();
  const newApps = (() => {
    const n = body.newApps;
    if (!isRecord(n) || typeof n.warmingUp !== "boolean") return null;
    return {
      warmingUp: n.warmingUp,
      readyAt: iso(n.readyAt),
      heard: count(n.heard),
      apps: list(n.apps).flatMap((a) => {
        const domain = isRecord(a) ? domainOf(a.domain) : null;
        const firstSeen = isRecord(a) ? iso(a.firstSeen) : null;
        const c = counts(a, ["creates"] as const);
        // different accounts that wrote to it, when the station's sketches had it
        const accounts = isRecord(a) ? count(a.accounts) : null;
        return domain && firstSeen && c && isRecord(a)
          ? [{ domain, firstSeen, records: c.creates, ...(accounts === null ? {} : { accounts }), collections: collectionsOf(a.collections) }]
          : [];
      }).slice(0, TOP),
    };
  })();
  const heatmap = (() => {
    const h = body.heatmap;
    const total = counts(h, ["seconds"] as const);
    if (!isRecord(h) || !total) return null;
    const cells = list(h.cells).flatMap((c) => {
      const v = counts(c, ["dow", "hour", "seconds", "posts", "creates"] as const);
      const steady = isRecord(c) ? count(c.steady) : null;
      return v && Number.isInteger(v.dow) && v.dow >= 1 && v.dow <= 7 && Number.isInteger(v.hour) && v.hour <= 23
        ? [steady === null ? v : { ...v, steady }]
        : [];
    });
    return { seconds: total.seconds, cells };
  })();
  return { today, normal, newApps, heatmap };
}

type Almanac = NonNullable<ReturnType<typeof parseAlmanac>>;

/** The last hour against usual, as the weather page has it (website/src/scripts/weather-almanac.ts). */
function usualOf(normal: NonNullable<Almanac["normal"]>, now: number, tz: string) {
  const basis = normal.weeks.windows > 0 ? "weeks" : normal.days.windows > 0 ? "days" : null;
  if (!basis || normal.now.seconds < 1800) {
    return { ready: false as const, listeningSince: normal.historyStart, reason: "the station is still learning what usual looks like: after a day it compares with this time yesterday, and after a week with the same weekday" };
  }
  const base = normal[basis];
  const lastHour = rate(normal.now.creates, normal.now.seconds);
  const usual = rate(base.creates, base.seconds);
  const ratio = usual > 0 ? lastHour / usual : 1;
  const how = usualWords(ratio);
  const weekday = local(now, tz, { weekday: "long" });
  const against = (by: "weeks" | "days", windows: number) => by === "weeks"
    ? windows === 1 ? `this hour last ${weekday}` : `this hour on the last ${windows} ${weekday}s`
    : windows === 1 ? "this hour yesterday" : `this hour on the last ${windows} days`;
  const comparedWith = against(basis, base.windows);
  // the diversity index goes by the hour (the last whole one), against the same hours as the records
  const d = normal.diversity;
  const was = d?.[basis];
  const diversity = d && was && was.windows > 0 && d.now.elsewhere >= 50
    ? { hour: hourAt(d.hour, tz), index: d.now.index, usualIndex: was.index, mix: mixWords(d.now.index, was.index, "usual") }
    : null;
  // Who was about: the last whole hour's active accounts against the same hour before (the weeks when there are any,
  // else the days), each heard nearly whole. The weather cards lead with this one, so a post that gives a
  // "than usual" number should give this one, or say it's records.
  const acc = d?.accounts;
  const accBasis = acc ? (acc.weeks.windows > 0 ? "weeks" : acc.days.windows > 0 ? "days" : null) : null;
  const accounts = acc && accBasis && acc.now > 0 && acc[accBasis].active > 0
    ? {
        hour: hourAt(d!.hour, tz),
        activeAccounts: acc.now,
        usualActiveAccounts: acc[accBasis].active,
        percent: Math.round((acc.now / acc[accBasis].active - 1) * 100),
        words: usualWords(acc.now / acc[accBasis].active),
        comparedWith: against(accBasis, acc[accBasis].windows),
      }
    : null;
  return {
    ready: true as const,
    words: how,
    lastHourPerSecond: lastHour,
    usualPerSecond: usual,
    comparedWith,
    ...(accounts ? { accounts } : {}),
    ...(diversity ? { diversity } : {}),
  };
}

/** How a ratio to usual reads, as the weather page words it. */
function usualWords(ratio: number): string {
  return ratio >= 1.25 ? "much busier than usual" : ratio >= 1.08 ? "busier than usual" : ratio <= 0.8 ? "much quieter than usual" : ratio <= 0.93 ? "quieter than usual" : "about as busy as usual";
}

function newAppsOf(n: NonNullable<Almanac["newApps"]>) {
  return n.warmingUp
    ? { warmingUp: true, readyAt: n.readyAt, note: "until the station has listened for a week, every app is new to it, so it names none" }
    : { warmingUp: false, appsHeardOutsideBluesky: n.heard, apps: n.apps };
}

/**
 * What the station's usual week looks like, from its heat map (every hour of the week
 * in `tz` over the last 8 weeks), as the makings of a forecast: the usual weekday,
 * the busiest and quietest hours of the week, how many hours of each condition a usual
 * week has, and the apps that are on the rise. Patterns, not predictions: the model
 * writes the forecast and says so.
 */
function outlookOf(heat: NonNullable<Almanac["heatmap"]>, historyStart: string | null, risers: { domain: string; change?: string }[], tz: string) {
  const byDay = WEEKDAYS.map((weekday, i) => {
    const cells = heat.cells.filter((c) => c.dow === i + 1);
    const seconds = cells.reduce((n, c) => n + c.seconds, 0);
    return { weekday, seconds, records: cells.reduce((n, c) => n + busy(c), 0), posts: cells.reduce((n, c) => n + c.posts, 0) };
  });
  if (heat.seconds < OUTLOOK_MIN_SECONDS || byDay.some((d) => d.seconds < 12 * 3600)) {
    const readyAt = historyStart ? new Date(Date.parse(historyStart) + WEEK).toISOString() : null;
    return {
      ready: false as const,
      heardDays: round1(heat.seconds / 86_400),
      ...(readyAt ? { readyAt } : {}),
      reason: "an outlook needs the station to have heard every day of the week at least once",
    };
  }
  const hours = heat.cells.filter((c) => c.seconds >= 1800).map((c) => {
    const perSecond = rate(busy(c), c.seconds);
    return { weekday: WEEKDAYS[c.dow - 1]!, hour: `${String(c.hour).padStart(2, "0")}:00`, perSecond, condition: conditionFor(perSecond) };
  }).sort((a, b) => b.perSecond - a.perSecond);
  const conditions: Record<Condition, number> = { stormy: 0, gusty: 0, breezy: 0, light: 0, calm: 0 };
  for (const h of hours) conditions[h.condition]++;
  const usualPerSecond = rate(heat.cells.reduce((n, c) => n + busy(c), 0), heat.seconds);
  return {
    ready: true as const,
    timeZone: tz,
    heardDays: round1(heat.seconds / 86_400),
    usualPerSecond,
    weekdays: byDay.map((d) => ({ weekday: d.weekday, perSecond: rate(d.records, d.seconds), postsPerSecond: rate(d.posts, d.seconds) })),
    busiestHours: hours.slice(0, 3),
    quietestHours: hours.slice(-3).reverse(),
    // how many of a usual week's hours fall in each condition
    hoursByCondition: conditions,
    appsToWatch: risers
      .filter((a) => a.change && /^(new|up)/.test(a.change))
      .slice(0, 3)
      .map((a) => ({ domain: a.domain, change: a.change! })),
  };
}

// ---------- where the atmosphere lives: PDS hosts and identities ----------

/**
 * The independent hosts by size, as the station buckets them (atmosphere/src/hosts.js
 * SIZE_BOUNDS: 0, 1, up to 10, 100, 1,000, 10,000, more) and the weather page names them.
 */
const HOST_SIZES = ["empty", "justOnePerson", "household2to10", "village11to100", "town101to1000", "city1001to10000", "metropolis10000plus"] as const;
/**
 * The air quality: the share of a day's new identities in the plc directory that point at hosts no relay carries
 * (website weather-hosts.ts SMOG_LEVELS). They're not sign-ups: nobody can see what's on those hosts, and nearly all
 * of them lately are one script's (pds.trump.com, about 9,000 an hour, paused oct 30 to nov 4).
 */
const SMOG_LEVELS = [["thick smog", 90], ["smoggy", 50], ["hazy", 10]] as const;

export function smogOf(created: { bluesky: number; independent: number; unlisted: number }) {
  const all = created.bluesky + created.independent + created.unlisted;
  const percent = all > 0 ? round1((100 * created.unlisted) / all) : 0;
  return { level: SMOG_LEVELS.find(([, from]) => percent >= from)?.[0] ?? "clear", unlistedIdentitiesPercent: percent };
}

/** Which way accounts are moving between Bluesky's hosts and independent ones. */
export function windOf(out: number, back: number): string {
  if (out === 0 && back === 0) return "still: nobody moved between bluesky and an independent host";
  if (out === back) return "calm: as many moved back to bluesky as out of it";
  return out > back ? "blowing out of bluesky" : "blowing back to bluesky";
}

/** The live census on /api/atmosphere (`hosts`), in the page's words, or null. */
export function hostsNowOf(x: unknown) {
  if (!isRecord(x)) return null;
  const c = counts(x, ["listed", "active", "bluesky", "independent"] as const);
  const measuredAt = iso(x.measuredAt);
  const accounts = counts(x.accounts, ["bluesky", "independent"] as const);
  const d = counts(x.diversity, ["index", "share", "spread"] as const);
  if (!c || !measuredAt || !accounts || !d) return null;
  const writing = counts(x.writing, ["bluesky", "independent", "minutes"] as const);
  const statuses = counts(x.statuses, ["active", "idle", "offline", "throttled", "banned", "other"] as const);
  const sizes = Array.isArray(x.sizes) && x.sizes.length === HOST_SIZES.length ? x.sizes.map(count) : null;
  const sizeAccounts = Array.isArray(x.sizeAccounts) && x.sizeAccounts.length === HOST_SIZES.length ? x.sizeAccounts.map(count) : null;
  const biggest = list(x.top).flatMap((h) => {
    const hostname = isRecord(h) ? hostnameOf(h.hostname) : null;
    const n = isRecord(h) ? count(h.accounts) : null;
    return hostname && n !== null ? [{ hostname, accounts: n }] : [];
  }).slice(0, TOP);
  const quiet = list(x.quiet).flatMap((h) => {
    const hostname = isRecord(h) ? hostnameOf(h.hostname) : null;
    const n = isRecord(h) ? count(h.accounts) : null;
    const writers = isRecord(h) ? count(h.writers) : null;
    return hostname && n !== null && writers !== null ? [{ hostname, accounts: n, writersOnAnAverageDay: writers }] : [];
  }).slice(0, TOP);
  // the ten with the most accounts, whoever is on them: the quiet ones hold theirs all the same
  const topTen = [...biggest, ...quiet].sort((a, b) => b.accounts - a.accounts).slice(0, 10).reduce((n, h) => n + h.accounts, 0);
  return {
    countedAt: measuredAt,
    activeHosts: c.active,
    blueskyHosts: c.bluesky,
    independentHosts: c.independent,
    // every host the relay has heard of, in any state, not counting tangled's knots
    hostsTheRelayKnows: c.listed,
    // tangled's knots, left out of every count here: git servers the relay lists beside the pds hosts, whose "accounts" are
    // git repositories, not people (knot1.tangled.sh held about 8,800). don't call them hosts or count them as accounts
    ...(count(x.knots) ? { tangledKnotsLeftOut: count(x.knots) } : {}),
    // active hosts that sent the relay anything lately
    ...(writing ? { wroteLately: { hosts: writing.bluesky + writing.independent, independent: writing.independent, overMinutes: writing.minutes } } : {}),
    // every account each host holds, active or not (the relay's count): how big hosts are, not how busy
    accounts: { onBlueskyHosts: accounts.bluesky, onIndependentHosts: accounts.independent },
    // like the diversity index, but by where accounts live: the percent on independent hosts, times the square root of how many hosts' worth they're spread across
    // its level on its own scale (early days below 10, taking root, spreading from 25, well spread from 75, flourishing from 200)
    hostingDiversity: { index: d.index, level: hostingLevel(d.index), accountsOnIndependentHostsPercent: d.share, spreadAcrossHosts: round1(d.spread) },
    // the independent hosts with the most accounts, less the quiet ones below
    biggestIndependentHosts: biggest,
    // hosts with enough accounts to be among the biggest, left out because fewer than 1 in 1,000 of their accounts wrote anything
    // on an average day this past week: accounts the relay counts but throttles (so nothing they write reaches anyone), or that
    // nobody uses. don't call them among the biggest or busiest; they're big on paper
    ...(quiet.length ? { quietHostsLeftOutOfBiggest: quiet, quietHostsLeftOutInAll: Math.max(count(x.quietCount) ?? 0, quiet.length) } : {}),
    // how concentrated the independent side is: the share of its accounts on its ten biggest hosts, quiet or not
    ...(biggest.length && accounts.independent > 0 ? { biggestTenHoldPercentOfIndependentAccounts: round1((topTen / accounts.independent) * 100) } : {}),
    ...(statuses ? { relayRollCall: statuses } : {}),
    ...(sizes && sizes.every((n) => n !== null) ? { independentHostsBySize: Object.fromEntries(HOST_SIZES.map((k, i) => [k, sizes[i]])) } : {}),
    // the accounts living on hosts of each size (the page's sizes tile weighs by these)
    ...(sizeAccounts && sizeAccounts.every((n) => n !== null) ? { independentAccountsByHostSize: Object.fromEntries(HOST_SIZES.map((k, i) => [k, sizeAccounts[i]])) } : {}),
    ...(Array.isArray(x.tlds)
      ? { topLevelDomains: list(x.tlds).flatMap((t) => {
        const c2 = counts(t, ["hosts", "accounts"] as const);
        return isRecord(t) && typeof t.tld === "string" && /^[a-z0-9-]{2,63}$/.test(t.tld) && c2 ? [{ tld: `.${t.tld}`, hosts: c2.hosts, accounts: c2.accounts }] : [];
      }).slice(0, 8) }
      : {}),
  };
}

/** Hostnames with a count, checked. */
const hostCounts = (x: unknown) => list(x).flatMap((h) => {
  const hostname = isRecord(h) ? hostnameOf(h.hostname) : null;
  const n = isRecord(h) ? count(h.accounts) : null;
  return hostname && n !== null ? [{ hostname, accounts: n }] : [];
}).slice(0, TOP);

/** The hosts that made accounts in bulk, checked: how many, in how many runs, over how many seconds in all. */
const bulkHostsOf = (x: unknown) => list(x).flatMap((h) => {
  const hostname = isRecord(h) ? hostnameOf(h.hostname) : null;
  const c = counts(h, ["accounts", "bursts", "seconds"] as const);
  return hostname && c ? [{ hostname, accounts: c.accounts, bursts: c.bursts, minutes: round1(c.seconds / 60) }] : [];
}).slice(0, TOP);

/** The hosts whose sign-ups the trends call scripted, checked: how many, and why ("bulk" or "stopped"). */
const scriptedHostsOf = (x: unknown) => list(x).flatMap((h) => {
  const hostname = isRecord(h) ? hostnameOf(h.hostname) : null;
  const n = isRecord(h) ? count(h.accounts) : null;
  const why = isRecord(h) && (h.why === "bulk" || h.why === "stopped") ? h.why : null;
  return hostname && n !== null && why ? [{ hostname, accounts: n, why }] : [];
}).slice(0, TOP);

/** The same over days, each host's added up, the most first. */
function mergeBulk(lists: ReturnType<typeof bulkHostsOf>[]) {
  const by = new Map<string, ReturnType<typeof bulkHostsOf>[number]>();
  for (const l of lists) for (const h of l) {
    const b = by.get(h.hostname);
    by.set(h.hostname, b ? { hostname: h.hostname, accounts: b.accounts + h.accounts, bursts: b.bursts + h.bursts, minutes: round1(b.minutes + h.minutes) } : h);
  }
  return [...by.values()].sort((a, b) => b.accounts - a.accounts || (a.hostname < b.hostname ? -1 : 1)).slice(0, TOP);
}

/** Hosts by name, added up, busiest first. */
function mergeHosts(lists: Array<Array<{ hostname: string; accounts: number }>>) {
  const by = new Map<string, number>();
  for (const l of lists) for (const h of l) by.set(h.hostname, (by.get(h.hostname) ?? 0) + h.accounts);
  return [...by].map(([hostname, accounts]) => ({ hostname, accounts })).sort((a, b) => b.accounts - a.accounts || (a.hostname < b.hostname ? -1 : 1)).slice(0, TOP);
}

/** Bluesky's own hosts, as one place, where a move names the host it left or went to (website server/weather-hosts.ts BLUESKY). */
const BLUESKY = "bluesky";
/** How many pairs of hosts a day, or a week, names. */
const ROUTES_TOP = 25;

/** A place a move names, checked: an independent host's name, or BLUESKY. */
const placeOf = (x: unknown): string | null => (x === BLUESKY ? BLUESKY : hostnameOf(x));

interface Route { from: string; to: string; accounts: number }
interface LeftHost { hostname: string; accounts: number; wentTo: Array<{ to: string; accounts: number }> }

const byAccounts = <T extends { accounts: number }>(name: (x: T) => string) => (a: T, b: T) => b.accounts - a.accounts || (name(a) < name(b) ? -1 : 1);

/** A day's moves by the host left and the host gone to, checked, the most first. */
const routesOf = (x: unknown): Route[] => list(x).flatMap((m) => {
  if (!isRecord(m)) return [];
  const from = placeOf(m.from);
  const to = placeOf(m.to);
  const n = count(m.accounts);
  return from && to && from !== to && n ? [{ from, to, accounts: n }] : [];
});

/** The same over days, each pair's added up, the most first. */
function mergeRoutes(lists: Route[][]): Route[] {
  const by = new Map<string, Route>();
  for (const l of lists) for (const r of l) {
    const key = `${r.from} ${r.to}`;
    const was = by.get(key);
    by.set(key, was ? { ...was, accounts: was.accounts + r.accounts } : { ...r });
  }
  return [...by.values()].sort(byAccounts((r) => `${r.from} ${r.to}`));
}

/** The independent hosts accounts left, each with where its movers went, the most first. */
function leftHosts(routes: Route[]): LeftHost[] {
  const by = new Map<string, LeftHost>();
  for (const r of routes) {
    if (r.from === BLUESKY) continue;
    const h = by.get(r.from) ?? { hostname: r.from, accounts: 0, wentTo: [] };
    h.accounts += r.accounts;
    h.wentTo.push({ to: r.to, accounts: r.accounts });
    by.set(r.from, h);
  }
  return [...by.values()].map((h) => ({ ...h, wentTo: h.wentTo.sort(byAccounts((w) => w.to)) })).sort(byAccounts((h) => h.hostname)).slice(0, TOP);
}

/**
 * Where movers came from, for a day or for days added up: `moved` is how many moves there were
 * in all, `routes` the pairs the station has for them.
 */
function whereFrom(routes: Route[], moved: number): { routes?: Route[]; movedFrom?: LeftHost[]; routesCoverMoves?: number; routesNotKept?: true } {
  // moves, and no pairs: from before the station kept which host each mover left. not known, never "none"
  if (!routes.length) return moved > 0 ? { routesNotKept: true } : {};
  const covered = routes.reduce((n, r) => n + r.accounts, 0);
  return {
    // every move by the host it left and the host it went to, the most first. "bluesky" is any of bluesky's own hosts,
    // which count as one place: from "bluesky" is a move out of bluesky, to "bluesky" a move back
    routes: routes.slice(0, ROUTES_TOP),
    // the independent hosts accounts left, for bluesky's hosts or for another independent host, each with where its
    // movers went. a host that isn't here had nobody leave that the station saw; to be sure of one host, ask for it by `host`
    movedFrom: leftHosts(routes),
    // how many of the moves the pairs account for, when it isn't all of them: the rest weren't kept by pair
    ...(covered < moved ? { routesCoverMoves: covered } : {}),
  };
}

/** A day of the PLC directory's log (atmosphere_plc_day), in the page's words. */
function identityDayOf(x: unknown) {
  if (!isRecord(x) || typeof x.day !== "string" || !DAY_RE.test(x.day)) return null;
  const c = counts(x, ["createdBluesky", "createdIndependent", "createdUnlisted", "createdCustomHandle", "movedOut", "movedIn", "movedBetween", "deleted"] as const);
  if (!c) return null;
  // the station finds these (atmosphere/src/backfill-hosts.js bulkRun); an older answer has none
  const bulk = Math.min(count(x.createdBulk) ?? 0, c.createdIndependent);
  const unnamed = Math.min(count(x.createdUnnamed) ?? 0, c.createdIndependent - bulk);
  const scripted = Math.min(count(x.createdScripted) ?? 0, c.createdIndependent - bulk - unnamed);
  const independent = c.createdIndependent - bulk - unnamed - scripted;
  return {
    date: x.day,
    signups: {
      onBlueskyHosts: c.createdBluesky,
      onIndependentHosts: independent,
      withOwnDomainHandle: c.createdCustomHandle,
      // new accounts on independent hosts that came the way only a script makes them: switched on at full speed, at a
      // machine's steady pace, stopped dead, or in floods out of nowhere again and again. a rush of people, even a huge one
      // for a new app, builds up and trails off and never counts. they're left out of onIndependentHosts and the percent;
      // don't read them as people leaving bluesky, or call them spam: they're accounts made in bulk. onHosts says how
      // many runs ("bursts") each host made and how many minutes they lasted in all
      ...(bulk > 0 ? { madeInBulk: { accounts: bulk, onHosts: bulkHostsOf(x.bulk) } } : {}),
      // new identities on independent hosts with no handle: nobody signs in to one (a git server, like tangled's knots,
      // makes them for its repositories). left out of onIndependentHosts and the percent too; they aren't people
      ...(unnamed > 0 ? { withNoHandle: unnamed } : {}),
      // new accounts the station's runs didn't catch but a script made all the same, left out of onIndependentHosts and
      // the percent too: on a host caught making accounts in bulk in the last 30 days ("bulk"), or on a day of 100 or more
      // after which the host signed nobody up for three days ("stopped": a crowd keeps coming, a script stops dead)
      ...(scripted > 0 ? { likelyScripted: { accounts: scripted, onHosts: scriptedHostsOf(x.scripted) } } : {}),
    },
    // of new accounts on hosts the relay carries, less the bulk, no-handle and scripted ones, the percent that started outside bluesky
    ...(c.createdBluesky + independent > 0 ? { newAccountsStartingOutsideBlueskyPercent: round1((independent / (c.createdBluesky + independent)) * 100) } : {}),
    movingHouse: {
      outOfBluesky: c.movedOut,
      backToBluesky: c.movedIn,
      betweenIndependentHosts: c.movedBetween,
      wind: windOf(c.movedOut, c.movedIn),
      // the independent hosts movers went to, busiest first
      movedTo: hostCounts(x.destinations),
      // and where they came from (routes, movedFrom), when the station kept it for this day
      ...whereFrom(routesOf(x.moves), c.movedOut + c.movedIn + c.movedBetween),
    },
    // identities on hosts no relay carries: test servers, typos, scripts by the hundred thousand. not sign-ups, and not the network's weather
    airQuality: { ...smogOf({ bluesky: c.createdBluesky, independent: c.createdIndependent, unlisted: c.createdUnlisted }), unlistedIdentities: c.createdUnlisted },
    deletedAccounts: c.deleted,
  };
}

/** The hosts over a range on /api/weather-history (`hosts`), or null. */
export function hostHistoryOf(x: unknown) {
  if (!isRecord(x) || !Array.isArray(x.points)) return null;
  const points = list(x.points).flatMap((p) => {
    const t = isRecord(p) ? iso(p.t) : null;
    const c = counts(p, ["active", "independent", "share", "spread"] as const);
    const index = isRecord(p) ? count(p.index) : null;
    return t && c ? [{ t, ...c, index: index ?? round2(c.share * Math.sqrt(c.spread)) }] : [];
  });
  const days = list(x.daily).flatMap((d) => {
    if (!isRecord(d) || typeof d.day !== "string" || !DAY_RE.test(d.day)) return [];
    const change = typeof d.change === "number" && Number.isFinite(d.change) ? d.change : null;
    return [{
      date: d.day,
      activeHosts: count(d.active),
      changeFromDayBefore: change,
      independentHostsJoined: count(d.joined),
      independentHostsLeft: count(d.left),
      // from before the station kept hosts, estimated from the plc directory's log
      ...(d.estimated === true ? { estimated: true } : {}),
    }];
  });
  const identities = list(x.identities).map(identityDayOf).filter((d): d is NonNullable<ReturnType<typeof identityDayOf>> => d !== null);
  const byDate = new Map(identities.map((d) => [d.date, d]));
  const first = points[0];
  const last = points[points.length - 1];
  return {
    ...(typeof x.since === "string" && DAY_RE.test(x.since) ? { keptSince: x.since } : {}),
    ...(first && last && first !== last
      ? { overTheRange: { activeHosts: { from: first.active, to: last.active }, independentHosts: { from: first.independent, to: last.independent }, hostingDiversity: { from: first.index, to: last.index }, accountsOnIndependentHostsPercent: { from: first.share, to: last.share } } }
      : {}),
    // new, not just newly seen: small when first seen, or most of their accounts arrived in the range. the most people
    // arrived on first
    newIndependentHosts: {
      count: count(x.newHosts) ?? 0,
      mostPeople: list(x.new).flatMap((h) => {
        const hostname = isRecord(h) ? hostnameOf(h.hostname) : null;
        const c = counts(h, ["accounts", "people"] as const);
        return hostname && c && c.people > 0 && isRecord(h) && typeof h.first === "string" && DAY_RE.test(h.first) ? [{ hostname, peopleArrived: c.people, accounts: c.accounts, firstSeen: h.first }] : [];
      }).slice(0, TOP),
    },
    // the independent hosts the most people arrived on over the range: signed up (not in bulk) or moved in, by the plc
    // directory's log. accounts is the relay's count of everything the host holds, which also goes up for accounts made
    // in bulk and identities with no handle (goodmkt.id's thousands of scripted accounts, a git server's repositories),
    // so don't read a jump in it as people arriving. people moving away aren't taken off
    growingFastest: list(x.growing).flatMap((h) => {
      const hostname = isRecord(h) ? hostnameOf(h.hostname) : null;
      const c = counts(h, ["accounts", "people"] as const);
      return hostname && c && c.people > 0 ? [{ hostname, peopleArrived: c.people, accounts: c.accounts }] : [];
    }).slice(0, TOP),
    // day by day (utc), each with the plc directory's sign-ups and moves when the station has them
    days: days.map((d) => ({ ...d, ...(byDate.get(d.date) ? { identities: byDate.get(d.date) } : {}) })),
    identities,
    // who wrote anything each day: accounts on independent hosts against everyone active, so the share of
    // the active network living off bluesky's hosts (compare with accountsOnIndependentHostsPercent, which counts quiet accounts too)
    activeAccountsByDay: list(x.activeDaily).flatMap((d) => {
      if (!isRecord(d) || typeof d.day !== "string" || !DAY_RE.test(d.day)) return [];
      const independent = count(d.independent);
      const all = count(d.all);
      if (independent === null) return [];
      return [{ date: d.day, onIndependentHosts: independent, ...(all ? { everyoneActive: all, onIndependentHostsPercent: round2((independent / all) * 100) } : {}) }];
    }),
    ...(isRecord(x.liveliest) && typeof x.liveliest.day === "string" && DAY_RE.test(x.liveliest.day)
      ? {
        // the independent hosts with the most accounts that wrote anything that day (utc)
        liveliestHosts: {
          date: x.liveliest.day,
          ...(x.liveliest.soFar === true ? { soFar: true } : {}),
          hosts: list(x.liveliest.hosts).flatMap((h) => {
            const hostname = isRecord(h) ? hostnameOf(h.hostname) : null;
            const active = isRecord(h) ? count(h.active) : null;
            const accounts = isRecord(h) ? count(h.accounts) : null;
            return hostname && active !== null ? [{ hostname, activeAccounts: active, ...(accounts ? { accountsHeld: accounts, activePercent: round1((active / accounts) * 100) } : {}) }] : [];
          }).slice(0, TOP),
        },
      }
      : {}),
  };
}

/** Where the days' movers went, adding up each day's busiest destinations. */
function movedTo(days: NonNullable<ReturnType<typeof identityDayOf>>[]) {
  return mergeHosts(days.map((d) => d.movingHouse.movedTo));
}

/** Sign-ups, moves and deletions summed over identity days. */
function identityTotals(days: NonNullable<ReturnType<typeof identityDayOf>>[]) {
  const sum = (f: (d: (typeof days)[number]) => number) => days.reduce((n, d) => n + f(d), 0);
  const out = sum((d) => d.movingHouse.outOfBluesky);
  const back = sum((d) => d.movingHouse.backToBluesky);
  const created = { bluesky: sum((d) => d.signups.onBlueskyHosts), independent: sum((d) => d.signups.onIndependentHosts), unlisted: sum((d) => d.airQuality.unlistedIdentities) };
  const bulk = sum((d) => d.signups.madeInBulk?.accounts ?? 0);
  const unnamed = sum((d) => d.signups.withNoHandle ?? 0);
  const scripted = sum((d) => d.signups.likelyScripted?.accounts ?? 0);
  const between = sum((d) => d.movingHouse.betweenIndependentHosts);
  // where movers came from, over the days the station kept it for: the pairs are added up whole, then cut
  const routes = mergeRoutes(days.map((d) => d.movingHouse.routes ?? []));
  const notKept = days.filter((d) => d.movingHouse.routesNotKept).length;
  const kept = days.filter((d) => d.movingHouse.routes).reduce((n, d) => n + d.movingHouse.outOfBluesky + d.movingHouse.backToBluesky + d.movingHouse.betweenIndependentHosts, 0);
  const scriptedHosts = new Map<string, { hostname: string; accounts: number; why: string }>();
  for (const d of days) for (const h of d.signups.likelyScripted?.onHosts ?? []) {
    const was = scriptedHosts.get(h.hostname);
    scriptedHosts.set(h.hostname, { hostname: h.hostname, accounts: (was?.accounts ?? 0) + h.accounts, why: was?.why === "bulk" ? "bulk" : h.why });
  }
  return {
    days: days.length,
    signups: {
      onBlueskyHosts: created.bluesky,
      onIndependentHosts: created.independent,
      withOwnDomainHandle: sum((d) => d.signups.withOwnDomainHandle),
      ...(bulk > 0 ? { madeInBulk: { accounts: bulk, onHosts: mergeBulk(days.map((d) => d.signups.madeInBulk?.onHosts ?? [])) } } : {}),
      ...(unnamed > 0 ? { withNoHandle: unnamed } : {}),
      ...(scripted > 0 ? { likelyScripted: { accounts: scripted, onHosts: [...scriptedHosts.values()].sort((a, b) => b.accounts - a.accounts || (a.hostname < b.hostname ? -1 : 1)).slice(0, TOP) } } : {}),
    },
    ...(created.bluesky + created.independent > 0 ? { newAccountsStartingOutsideBlueskyPercent: round1((created.independent / (created.bluesky + created.independent)) * 100) } : {}),
    movingHouse: {
      outOfBluesky: out,
      backToBluesky: back,
      betweenIndependentHosts: between,
      wind: windOf(out, back),
      movedTo: movedTo(days),
      ...whereFrom(routes, routes.length ? kept : out + back + between),
      // days here with moves whose pairs the station didn't keep: routes and movedFrom leave those days out
      ...(routes.length && notKept ? { routesNotKeptOnDays: notKept } : {}),
    },
    // against every sign-up, the bulk, no-handle and scripted ones included (as each day's)
    airQuality: smogOf({ ...created, independent: created.independent + bulk + unnamed + scripted }),
    deletedAccounts: sum((d) => d.deletedAccounts),
  };
}

// ---------- one host on its own ----------

/** A hostname as someone might give it: a bare name, or a URL to it. Lower-cased and checked, or null. */
export function hostNameOf(raw: string | undefined): string | null {
  let h = raw?.trim().toLowerCase() ?? "";
  h = h.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/^@/, "");
  h = h.split(/[/?#]/)[0]!.replace(/:\d+$/, "").replace(/\.$/, "");
  return hostnameOf(h);
}

/** A top-level domain as asked for (".gay", "GAY", "gay"), without its dot, or null (website weather-hosts.ts askedTld). */
export function tldOf(raw: string | undefined): string | null {
  const t = raw?.trim().toLowerCase().replace(/^\./, "") ?? "";
  return /^[a-z0-9-]{2,63}$/.test(t) ? t : null;
}

/** How many of a top-level domain's hosts a report names; the rest are counted. */
const TLD_HOSTS_SHOWN = 200;
const HOST_STATES = new Set(["active", "idle", "offline", "throttled", "banned", "other"]);

/**
 * Every independent host the station has seen listed on one top-level domain
 * (/api/weather-history?tld=), from its host registry: each with the relay's state for it, its
 * accounts, and when it was first and last seen. Hosts listed now first. null if the answer
 * doesn't check out.
 */
export function tldReport(body: unknown) {
  const t = isRecord(body) && isRecord(body.tld) ? body.tld : null;
  const tld = t && typeof t.tld === "string" && /^[a-z0-9-]{2,63}$/.test(t.tld) ? t.tld : null;
  if (!t || !tld || !Array.isArray(t.hosts)) return null;
  const hosts = list(t.hosts).flatMap((h) => {
    const hostname = isRecord(h) ? hostnameOf(h.hostname) : null;
    const firstSeen = isRecord(h) ? iso(h.firstSeen) : null;
    const lastSeen = isRecord(h) ? iso(h.lastSeen) : null;
    if (!isRecord(h) || !hostname || !firstSeen || !lastSeen) return [];
    const status = typeof h.status === "string" && HOST_STATES.has(h.status) ? h.status : null;
    const accounts = count(h.accounts);
    const day = (x: unknown) => (typeof x === "string" && DAY_RE.test(x) ? x : null);
    const firstActive = day(h.firstActive);
    const lastActive = day(h.lastActive);
    return [{
      hostname,
      listedNow: h.listedNow === true,
      ...(status ? { status } : {}),
      ...(accounts !== null ? { accounts } : {}),
      firstSeen: firstSeen.slice(0, 10),
      ...(h.firstSeenOrEarlier === true ? { firstSeenOrEarlier: true } : {}),
      lastSeen: lastSeen.slice(0, 10),
      ...(lastActive ? { lastActive } : {}),
      ...(firstActive ? { firstActive } : {}),
    }];
  });
  const c = counts(t.counts, ["hosts", "listed", "active", "accounts"] as const);
  const listed = hosts.filter((h) => h.listedNow);
  const gone = hosts.filter((h) => !h.listedNow);
  const shown = (xs: typeof hosts) => xs.slice(0, TLD_HOSTS_SHOWN).map(({ listedNow: _l, ...h }) => h);
  return {
    report: "hosts",
    tld: `.${tld}`,
    page: `${WEATHER_PAGE}/hosts`,
    known: hosts.length > 0,
    // independent hosts only: bluesky's own and tangled's knots aren't in it
    ...(c ? { counts: { everSeen: c.hosts, listedNow: c.listed, activeNow: c.active, accountsOnActive: c.accounts } } : {}),
    // listed by a relay in the last day, the most accounts first. status is the relay's state for it (active, idle,
    // offline, throttled, banned); accounts are every account it holds, active or not
    listedNow: shown(listed),
    ...(listed.length > TLD_HOSTS_SHOWN ? { listedNowNotShown: listed.length - TLD_HOSTS_SHOWN } : {}),
    // seen before, but no relay has listed them in the last day: gone, renamed, or dropped by the relay. lastSeen says when
    ...(gone.length ? { noLongerListed: shown(gone) } : {}),
    ...(gone.length > TLD_HOSTS_SHOWN ? { noLongerListedNotShown: gone.length - TLD_HOSTS_SHOWN } : {}),
    ...(t.truncated === true ? { cut: "there are more hosts on it than the station answers at once: the biggest are here, counts has them all" } : {}),
    note: hosts.length
      ? "the station's host registry: every host a relay it reads has listed, whatever its state, since the registry began. " +
        "firstSeenOrEarlier means it was there by that day, maybe long before (the station kept only active hosts before " +
        "the registry). a host a relay never listed isn't here, so this isn't every server that exists"
      : "the station has never seen a host on this top-level domain listed by a relay it reads. say that, not that none exist",
  };
}

/** Every top-level domain independent hosts have used (/api/weather-history?tlds), most listed now first. null if it doesn't check out. */
export function tldsReport(body: unknown) {
  if (!isRecord(body) || !Array.isArray(body.tlds)) return null;
  const tlds = list(body.tlds).flatMap((t) => {
    const c = counts(t, ["hosts", "listed", "active", "accounts"] as const);
    return isRecord(t) && typeof t.tld === "string" && /^[a-z0-9-]{2,63}$/.test(t.tld) && c
      ? [{ tld: `.${t.tld}`, everSeen: c.hosts, listedNow: c.listed, activeNow: c.active, accountsOnActive: c.accounts }]
      : [];
  });
  return {
    report: "hosts",
    page: `${WEATHER_PAGE}/hosts`,
    topLevelDomains: tlds.length,
    // independent hosts only, from the station's host registry. ask again with `tld` for one ending's hosts by name
    tlds,
  };
}

interface HostMoves { date: string; arrived: Array<{ from: string; accounts: number }>; left: Array<{ to: string; accounts: number }> }

/** One host's moves over the days from `since` on: how many moved in and away, and the other hosts, the most first. */
function movesOver(days: HostMoves[], since: string) {
  const cameFrom = new Map<string, number>();
  const wentTo = new Map<string, number>();
  for (const d of days) {
    if (d.date < since) continue;
    for (const a of d.arrived) cameFrom.set(a.from, (cameFrom.get(a.from) ?? 0) + a.accounts);
    for (const l of d.left) wentTo.set(l.to, (wentTo.get(l.to) ?? 0) + l.accounts);
  }
  const total = (m: Map<string, number>) => [...m.values()].reduce((n, v) => n + v, 0);
  const top = <K extends string>(m: Map<string, number>, key: K) =>
    [...m].map(([host, accounts]) => ({ host, accounts })).sort(byAccounts((x) => x.host)).slice(0, TOP).map((x) => ({ [key]: x.host, accounts: x.accounts }) as Record<K, string> & { accounts: number });
  return {
    movedIn: total(cameFrom),
    movedAway: total(wentTo),
    ...(cameFrom.size ? { cameFrom: top(cameFrom, "from") } : {}),
    ...(wentTo.size ? { wentTo: top(wentTo, "to") } : {}),
  };
}

/**
 * One PDS host's own story (/api/weather-history?host=): the accounts it holds day by day, how
 * many of them wrote anything, and who moved to it and away from it, by the other host, today,
 * over the last 7 days and over the last 30. null if the answer doesn't check out.
 */
export function oneHostReport(body: unknown, now: number) {
  const h = isRecord(body) && isRecord(body.host) ? body.host : null;
  const hostname = h ? hostnameOf(h.hostname) : null;
  if (!h || !hostname) return null;
  const out: Record<string, unknown> = { report: "hosts", host: hostname, page: `${WEATHER_PAGE}/hosts` };
  const days = list(h.days).flatMap((d) => {
    if (!isRecord(d) || typeof d.day !== "string" || !DAY_RE.test(d.day)) return [];
    const accounts = count(d.accounts);
    const active = count(d.active);
    return accounts === null ? [] : [{ date: d.day, accounts, estimated: d.estimated === true, ...(active !== null ? { active } : {}) }];
  });
  const first = days[0];
  const last = days[days.length - 1];
  if (!first || !last) {
    // the station has never had it in a census. don't read that as an empty host, or as nobody moving
    const couldBe = list(h.similar).flatMap((x) => hostnameOf(x) ?? []).slice(0, 5);
    return {
      ...out,
      known: false,
      note: "the station has never seen this hostname as an active pds host, so it has nothing on it: not its accounts, not who moved. " +
        "a service's name or website often isn't its pds (tophhie social's accounts live on pds.tophhie.cloud, not tophhie.social). " +
        "find the pds first, from couldBe or from an account on it (its did document names it), then ask again. don't answer \"none\" from this",
      ...(couldBe.length ? { couldBe } : {}),
    };
  }
  out.known = true;
  if (h.bluesky === true) out.oneOfBlueskysOwnHosts = true;
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const weekAgo = [...days].reverse().find((d) => d.date <= day(now - 7 * DAY));
  // every account it holds, active or not (the relay's count): how big it is, not how busy
  out.accountsHeld = {
    date: last.date,
    accounts: last.accounts,
    ...(weekAgo && weekAgo !== last ? { aWeekBefore: { date: weekAgo.date, accounts: weekAgo.accounts, change: last.accounts - weekAgo.accounts } } : {}),
    ...(first !== last ? { firstDayKept: { date: first.date, accounts: first.accounts, ...(first.estimated ? { estimated: true } : {}) } } : {}),
  };
  const lively = [...days].reverse().find((d) => d.active !== undefined);
  // the accounts on it that wrote anything that day (utc)
  if (lively?.active !== undefined) out.activeAccounts = { date: lively.date, accounts: lively.active, ...(lively.accounts > 0 ? { percentOfAccountsHeld: round1(Math.min(100, (lively.active / lively.accounts) * 100)) } : {}) };
  const keptSince = typeof h.movesSince === "string" && DAY_RE.test(h.movesSince) ? h.movesSince : null;
  if (h.bluesky === true) {
    // bluesky's own hosts are one place where moves are kept ("bluesky"), so none of them has moves of its own
    out.movingHouse = { note: 'one of bluesky\'s own hosts: for moves they count as one place, "bluesky". report "hosts" without a host has who left bluesky and who came back' };
    return out;
  }
  if (!keptSince) {
    out.movingHouse = { routesNotKept: true, note: "the station hasn't kept which host movers left for which yet, so who moved to this host or away from it isn't known. say you don't know, not none" };
    return out;
  }
  const moves: HostMoves[] = list(h.moves).flatMap((d) => {
    if (!isRecord(d) || typeof d.day !== "string" || !DAY_RE.test(d.day)) return [];
    const side = <K extends "from" | "to">(x: unknown, key: K) => list(x).flatMap((m) => {
      const host = isRecord(m) ? placeOf(m[key]) : null;
      const n = isRecord(m) ? count(m.accounts) : null;
      return host && n ? [{ [key]: host, accounts: n } as Record<K, string> & { accounts: number }] : [];
    });
    return [{ date: d.day, arrived: side(d.arrived, "from"), left: side(d.left, "to") }];
  });
  const today = day(now);
  const since = (daysBack: number) => {
    const from = day(now - (daysBack - 1) * DAY);
    // a window that starts before the station kept moves only covers from then
    return { ...(keptSince > from ? { since: keptSince } : {}), ...movesOver(moves, from) };
  };
  out.movingHouse = {
    // accounts that moved to this host (cameFrom) and away from it (wentTo), by the other host, from the plc directory's
    // log, in utc days. "bluesky" is any of bluesky's own hosts. kept since keptSince: a day or a window with none, from
    // then on, is nobody moving; before it, not known. a move away to bluesky's hosts is only seen when the station
    // already knew the account lived here, so wentTo "bluesky" can run low
    keptSince,
    todaySoFar: { date: today, ...movesOver(moves.filter((d) => d.date === today), today) },
    yesterday: { date: day(now - DAY), ...movesOver(moves.filter((d) => d.date === day(now - DAY)), day(now - DAY)) },
    last7Days: since(7),
    last30Days: since(30),
    // the days anyone moved, newest first
    days: [...moves].reverse().slice(0, 14).map((d) => ({ date: d.date, ...movesOver([d], d.date) })),
  };
  return out;
}

// ---------- the last hour, and the forecast ----------

const SPAN_KEYS = ["seconds", "creates", "posts", "updates", "deletes", "apps", "active"] as const;

/**
 * The weather page's "last hour" tile (/api/weather-span?span=hour), against the hour
 * before: feels like (new posts a second), gusts (the busiest minute, new records a
 * second), humidity (edits and deletions as a share of everything written), visibility
 * (apps outside Bluesky heard), and active accounts.
 */
export function lastHourOf(body: unknown) {
  if (!isRecord(body)) return null;
  const figures = (x: unknown) => {
    const c = counts(x, SPAN_KEYS);
    if (!c || c.seconds <= 0) return null;
    const gust = isRecord(x) ? count(x.gust) : null;
    const writes = c.creates + c.updates + c.deletes;
    return {
      feelsLikePostsPerSecond: rate(c.posts, c.seconds),
      ...(gust !== null ? { gustsPerSecond: round1(gust) } : {}),
      humidityPercent: writes > 0 ? round1((100 * (c.updates + c.deletes)) / writes) : 0,
      visibilityApps: c.apps,
      activeAccounts: c.active,
      perSecond: rate(c.creates, c.seconds),
    };
  };
  const now = figures(body.now);
  if (!now) return null;
  const before = figures(body.before);
  return { ...now, ...(before ? { hourBefore: before } : {}) };
}

/** The forecast (/api/weather-forecast), with times in `tz`, or null. */
export function forecastOf(body: unknown, tz: string) {
  if (!isRecord(body)) return null;
  if (body.learning === true) return { ready: false as const, reason: "the forecast is still learning: it needs a few days of the station's hours first" };
  const hours = list(body.hours).flatMap((h) => {
    const t = isRecord(h) ? iso(h.t) : null;
    const c = counts(h, ["perSecond", "low", "high"] as const);
    const chance = isRecord(h) ? counts(h.chance, ["gusts", "storm"] as const) : null;
    return t && c ? [{
      hour: hourAt(t, tz),
      perSecond: round1(c.perSecond),
      condition: conditionFor(c.perSecond),
      // where 8 runs in 10 land
      likelyRange: [round1(c.low), round1(c.high)],
      ...(chance ? { chanceOfGustsPercent: Math.round(chance.gusts * 100), chanceOfStormPercent: Math.round(chance.storm * 100) } : {}),
    }] : [];
  });
  if (!hours.length) return null;
  const sun = list(body.sun).flatMap((s) => {
    const at = isRecord(s) ? iso(s.at) : null;
    return at && isRecord(s) && (s.kind === "wakes" || s.kind === "settles") ? [{ [s.kind === "wakes" ? "networkSunrise" : "networkSunset"]: hourAt(at, tz) }] : [];
  });
  const skill = skillOf(body.skill);
  const furtherAhead = isRecord(body.skill)
    ? list(body.skill.leads).flatMap((l) => {
        const s = skillOf(l);
        const lead = isRecord(l) ? count(l.lead) : null;
        return s && lead !== null && Number.isInteger(lead) && lead > 1 ? [{ hoursAhead: lead, ...s }] : [];
      })
    : [];
  const trackRecord = isRecord(body.accuracy) ? trackRecordOf(body.accuracy.leads) : [];
  const trackSince = isRecord(body.accuracy) ? iso(body.accuracy.since) : null;
  return {
    ready: true as const,
    timeZone: tz,
    hours,
    ...(sun.length ? { sun } : {}),
    // how far off its forecasts have been, forecasting the last three days again, against
    // simpler forecasts on the same hours: the next hour, and further ahead
    ...(skill ? { skill: { ...skill, ...(furtherAhead.length ? { furtherAhead } : {}) } } : {}),
    // what it actually said, kept by the weather station once an hour and scored against what came
    ...(trackRecord.length ? { trackRecord: { ...(trackSince ? { sinceUtc: trackSince.slice(0, 10) } : {}), byHoursAhead: trackRecord } } : {}),
  };
}

/** One lead of the forecast's `skill`: its typical miss, and each simpler forecast's on the same hours, in percent. */
function skillOf(x: unknown) {
  const s = counts(x, ["hours", "error", "usualError"] as const);
  if (!s || !isRecord(x)) return null;
  const persistence = count(x.persistenceError);
  const lastWeek = count(x.lastWeekError);
  return {
    hoursChecked: s.hours,
    typicalMissPercent: round1(s.error * 100),
    usualAloneMissPercent: round1(s.usualError * 100),
    ...(persistence !== null ? { lastHourCarriedForwardMissPercent: round1(persistence * 100) } : {}),
    ...(lastWeek !== null ? { sameHourLastWeekMissPercent: round1(lastWeek * 100) } : {}),
  };
}

/**
 * The forecast's `accuracy`, by hours ahead: the typical miss of what it said, how often the
 * hour landed in its likely range (about 80% when the range is right), and Brier scores for
 * its chances of a storm and of gusts (0 is perfect).
 */
function trackRecordOf(leads: unknown) {
  return list(leads).flatMap((l) => {
    const c = counts(l, ["lead", "hours", "error", "inside"] as const);
    if (!c || !isRecord(l) || !Number.isInteger(c.lead) || c.lead < 1 || c.inside > 1) return [];
    const storm = count(isRecord(l.storm) ? l.storm.brier : null);
    const gusts = count(isRecord(l.gusts) ? l.gusts.brier : null);
    return [{
      hoursAhead: c.lead,
      forecastsScored: c.hours,
      typicalMissPercent: round1(c.error * 100),
      insideLikelyRangePercent: Math.round(c.inside * 100),
      ...(storm !== null && storm <= 1 ? { stormChanceBrier: round2(storm) } : {}),
      ...(gusts !== null && gusts <= 1 ? { gustChanceBrier: round2(gusts) } : {}),
    }];
  });
}

// ---------- the reports ----------

export type Parts = { day?: unknown; week?: unknown; month?: unknown; almanac?: unknown; live?: unknown; span?: unknown; forecast?: unknown };

/** Today so far in `tz`: the high and low, the last hour against usual, new apps, the last 24 hours' busiest apps. */
export function todayReport(parts: Parts, now: number, tz: string) {
  const almanac = parseAlmanac(parts.almanac);
  const day = parseHistory(parts.day);
  if (!almanac?.today && !day) return null;
  const unavailable: string[] = [];
  const out: Record<string, unknown> = { report: "today", page: WEATHER_PAGE, timeZone: tz };
  const t = almanac?.today;
  if (t) {
    const w = weatherOf(t);
    out.today = {
      since: t.start,
      heardPercent: heardPercent(t.seconds, now - Date.parse(t.start)),
      perSecond: w.perSecond,
      condition: w.condition,
      postsPerSecond: rate(t.posts, t.seconds),
      records: t.creates,
      // the share of today's new records written outside Bluesky: not the diversity index, which goes by accounts (see last24Hours)
      recordsElsewherePercent: indexOf(t.elsewhere, t.creates),
      // the busiest and quietest whole minute, new records a second
      ...(t.high ? { high: { minute: hourAt(t.high.minute, tz), perSecond: t.high.perSecond, condition: conditionFor(t.high.perSecond) } } : {}),
      ...(t.low ? { low: { minute: hourAt(t.low.minute, tz), perSecond: t.low.perSecond, condition: conditionFor(t.low.perSecond) } } : {}),
    };
  } else unavailable.push("today so far");
  if (almanac?.normal) out.lastHour = usualOf(almanac.normal, now, tz);
  else unavailable.push("the last hour against usual");
  if (almanac?.newApps) out.newApps = newAppsOf(almanac.newApps);
  else unavailable.push("new apps");
  if (day) {
    const total = sumPoints(day.points);
    const accounts = accountsOf(day, DAY, "the 24 hours before");
    out.last24Hours = {
      heardPercent: heardPercent(total.seconds, DAY),
      ...weatherOf(total),
      ...diversityOf(day.accounts?.total),
      ...mixOf(day, "the 24 hours before"),
      apps: appsOf(day, total, "the 24 hours before"),
      ...(accounts ? { accounts } : {}),
    };
  } else unavailable.push("the last 24 hours");
  const lastHour = parts.span === undefined ? null : lastHourOf(parts.span);
  if (lastHour) out.lastHourReadouts = lastHour;
  else unavailable.push("the last hour's readouts");
  // today's sign-ups, accounts moving house and air quality, from the plc directory (utc day, so far)
  const hosts = isRecord(parts.day) ? hostHistoryOf(parts.day.hosts) : null;
  const todayId = hosts?.identities.find((d) => d.date === new Date(now).toISOString().slice(0, 10));
  if (todayId) out.identitiesTodayUtc = todayId;
  else unavailable.push("today's sign-ups and moves");
  const forecast = parts.forecast === undefined ? null : forecastOf(parts.forecast, tz);
  if (forecast?.ready) out.forecast = { nextHours: forecast.hours.slice(0, 6), ...(forecast.sun ? { sun: forecast.sun.slice(0, 2) } : {}), more: 'report "forecast" has all 12 hours and how good it has been' };
  else if (forecast) out.forecast = forecast;
  else unavailable.push("the forecast");
  if (unavailable.length) out.unavailable = unavailable;
  return out;
}

/**
 * The past 7 days, for the dispatch: the week's weather, the week before, its busiest
 * and quietest hour, each day, the busiest apps against the week before, the month,
 * and an outlook. The week itself is the last 7×24 hours; the days, the week before and
 * the month are whole UTC days, the way the station keeps them. Its weather words go by
 * the records with bursts left out (busy), and the bursts come on their own (bursts): one
 * app's bulk import is something that happened, not the sky, and not a usual week.
 */
export function weekReport(parts: Parts, now: number, tz: string) {
  const week = parseHistory(parts.week);
  if (!week || !week.points.length) return null;
  const month = parseHistory(parts.month);
  const almanac = parseAlmanac(parts.almanac);
  const unavailable: string[] = [];
  const total = sumPoints(week.points);
  const w = weatherOf(total);
  const heard = heardPercent(total.seconds, WEEK);
  const out: Record<string, unknown> = {
    report: "week",
    page: WEATHER_PAGE,
    timeZone: tz,
    from: new Date(now - WEEK).toISOString(),
    to: new Date(now).toISOString(),
    heardPercent: heard,
    ...(heard < 90 ? { note: `the station heard ${heard}% of these 7 days, so every number here covers only what it heard` } : {}),
    perSecond: w.perSecond,
    condition: w.condition,
    records: { total: total.creates, bluesky: total.bluesky, elsewhere: total.elsewhere },
    bluesky: {
      postsPerSecond: rate(total.posts, total.seconds),
      likesPerSecond: rate(total.likes, total.seconds),
      repostsPerSecond: rate(total.reposts, total.seconds),
      followsPerSecond: rate(total.follows, total.seconds),
      posts: total.posts,
      likes: total.likes,
      reposts: total.reposts,
      follows: total.follows,
    },
    edits: { updates: total.updates, deletes: total.deletes },
    ...extremes(week.points, tz),
  };
  const index = week.accounts?.total.index;
  if (index !== undefined) out.diversity = { index, level: diversityLevel(index) };
  else unavailable.push("the diversity index");
  const accounts = accountsOf(week, WEEK, "the week before");
  if (accounts) out.accounts = accounts;
  else unavailable.push("active accounts");
  const apps = appsOf(week, total, "the week before");
  if (week.apps) out.apps = apps;
  else unavailable.push("the busiest apps");
  // hours that one app's bulk import, mostly, blew far past the weather: news, not weather
  if (week.bursts.length) {
    out.bursts = week.bursts.map((b) => ({
      hour: hourAt(b.t, tz),
      records: b.records,
      ...(b.app
        ? {
          app: b.app.domain,
          minute: hourAt(b.app.minute, tz),
          recordsThatMinute: b.app.records,
          perSecond: Math.round(b.app.records / 60),
          ...(b.app.accounts === undefined ? {} : { accountsThatMinute: b.app.accounts }),
          collections: b.app.collections,
        }
        : {}),
    }));
  }

  if (month && month.points.length) {
    const todayStart = Math.floor(now / DAY) * DAY;
    const thisFrom = todayStart - 6 * DAY;
    const beforeFrom = todayStart - 13 * DAY;
    const inside = (from: number, to: number) => month.points.filter((p) => Date.parse(p.t) >= from && Date.parse(p.t) < to);
    const accountsOn = new Map((month.accounts?.points ?? []).map((p) => [p.t, p]));
    out.days = inside(thisFrom, now).map((p) => {
      const d = weatherOf(p);
      const start = Date.parse(p.t);
      const a = accountsOn.get(p.t);
      return {
        date: p.t.slice(0, 10),
        weekday: UTC_WEEKDAYS[new Date(start).getUTCDay()],
        perSecond: d.perSecond,
        condition: d.condition,
        postsPerSecond: rate(p.posts, p.seconds),
        ...(a?.index !== undefined ? { diversityIndex: a.index } : {}),
        ...(a ? { activeAccounts: a.active } : {}),
        heardPercent: heardPercent(p.seconds, Math.min(DAY, now - start)),
      };
    });
    const thisWeek = sumPoints(inside(thisFrom, now));
    const before = sumPoints(inside(beforeFrom, thisFrom));
    const thisHeard = heardPercent(thisWeek.seconds, now - thisFrom);
    const beforeHeard = heardPercent(before.seconds, WEEK);
    if (thisHeard >= 50 && beforeHeard >= 50) {
      const b = weatherOf(before);
      // the mix by each week's days heard live and at least half, their diversity indexes
      // averaged: a week's accounts would spread over more apps than any day's, and only days come back
      const daily = (from: number, to: number) => inside(from, to).flatMap((p) => {
        const index = accountsOn.get(p.t)?.index;
        return Date.parse(p.t) >= LIVE_SINCE && p.seconds >= 43_200 && index !== undefined ? [index] : [];
      });
      const [thisDays, beforeDays] = [daily(thisFrom, now), daily(beforeFrom, thisFrom)];
      const mix = thisDays.length >= 4 && beforeDays.length >= 4 ? mixWords(mean(thisDays), mean(beforeDays), "the week before") : null;
      out.weekBefore = {
        from: new Date(beforeFrom).toISOString(),
        to: new Date(thisFrom).toISOString(),
        heardPercent: beforeHeard,
        perSecond: b.perSecond,
        // this week's records a second against the week before's, both by whole UTC days
        changePercent: changePercent(busy(thisWeek) / thisWeek.seconds, busy(before) / before.seconds),
        ...(mix ? { mix } : {}),
      };
    } else {
      out.weekBefore = { available: false, reason: `the station heard ${beforeHeard}% of the week before, too little to compare with` };
    }
    const monthFrom = todayStart - 29 * DAY;
    const days30 = inside(monthFrom, now);
    const m = sumPoints(days30);
    const wholeDays = days30.filter((p) => p.seconds >= 0.9 * 86_400).sort((a, b) => busy(b) / b.seconds - busy(a) / a.seconds);
    const day = (p: Point) => ({ date: p.t.slice(0, 10), weekday: UTC_WEEKDAYS[new Date(Date.parse(p.t)).getUTCDay()], perSecond: rate(busy(p), p.seconds) });
    out.month = {
      from: new Date(monthFrom).toISOString(),
      heardPercent: heardPercent(m.seconds, now - monthFrom),
      ...weatherOf(m),
      // over the station's last 30 days
      ...diversityOf(month.accounts?.total),
      ...mixOf(month, "the 30 days before"),
      ...(wholeDays.length >= 2 ? { busiestDay: day(wholeDays[0]!), quietestDay: day(wholeDays[wholeDays.length - 1]!) } : {}),
    };
    const perDay = (month.appsOverTime ?? []).filter((p) => Date.parse(p.t) >= thisFrom);
    if (perDay.length) {
      const most = perDay.reduce((a, b) => (b.apps > a.apps ? b : a));
      // apps outside Bluesky the station heard each UTC day
      out.appsPerDay = { average: Math.round(perDay.reduce((n, p) => n + p.apps, 0) / perDay.length), most: { date: most.t.slice(0, 10), apps: most.apps } };
    }
  } else unavailable.push("each day", "the week before", "the month");

  if (almanac?.newApps) out.newAppsLast24Hours = newAppsOf(almanac.newApps);
  else unavailable.push("new apps");
  if (almanac?.heatmap) {
    const historyStart = almanac.normal?.historyStart ?? null;
    out.outlook = outlookOf(almanac.heatmap, historyStart, apps, tz);
  } else unavailable.push("the outlook");
  const hosts = isRecord(parts.week) ? hostHistoryOf(parts.week.hosts) : null;
  if (hosts && (hosts.days.length || hosts.identities.length)) {
    out.whereTheAtmosphereLives = {
      ...(hosts.overTheRange ? { overTheWeek: hosts.overTheRange } : {}),
      newIndependentHosts: hosts.newIndependentHosts,
      growingFastest: hosts.growingFastest.slice(0, 5),
      ...(hosts.identities.length ? { thisWeek: identityTotals(hosts.identities.slice(-7)) } : {}),
      days: hosts.days.slice(-7),
    };
  } else unavailable.push("the pds hosts");
  if (unavailable.length) out.unavailable = unavailable;
  return out;
}

/**
 * Where the atmosphere lives: the PDS hosts now (the station's census of the relay's list),
 * and over the last 7 days (or 30, `month`): new and growing independent hosts, each day's
 * hosts, sign-ups, accounts moving house, air quality and deletions.
 */
export function hostsReport(parts: Parts, range: "week" | "month" = "week") {
  const live = isRecord(parts.live) ? hostsNowOf(parts.live.hosts) : null;
  const history = isRecord(parts[range]) ? hostHistoryOf((parts[range] as Record<string, unknown>).hosts) : null;
  if (!live && !history) return null;
  const unavailable: string[] = [];
  const out: Record<string, unknown> = { report: "hosts", page: `${WEATHER_PAGE}#weather-hosts-title`, range };
  if (live) out.now = live;
  else unavailable.push("the live census");
  if (history) {
    const today = history.identities[history.identities.length - 1];
    if (today) out.latestIdentityDay = today;
    if (history.identities.length) out.identityTotals = identityTotals(history.identities);
    out.history = { ...history, identities: undefined };
  } else unavailable.push("the hosts' history");
  if (unavailable.length) out.unavailable = unavailable;
  return out;
}

/**
 * One report, read fresh. Throws only when its main part can't be read. With `host` (a
 * hostname, checked: hostNameOf), it's that host's own story, whatever the report; with
 * `tld` (checked: tldOf, or "*" for every one), the hosts on that top-level domain.
 */
export async function readWeather(report: Report, tz: string, fetchImpl: Fetch = fetch, now = Date.now(), host?: string, tld?: string) {
  const read = (path: string) => getJson(fetchImpl, path).catch(() => undefined);
  if (tld) {
    const out = tld === "*"
      ? tldsReport(await getJson(fetchImpl, "weather-history?tlds"))
      : tldReport(await getJson(fetchImpl, `weather-history?tld=${encodeURIComponent(tld)}`));
    if (!out) throw new Error("the host registry could not be read");
    return out;
  }
  if (host) {
    const out = oneHostReport(await getJson(fetchImpl, `weather-history?host=${encodeURIComponent(host)}`), now);
    if (!out) throw new Error("the host could not be read");
    return out;
  }
  if (report === "now") {
    const [body, span] = await Promise.all([getJson(fetchImpl, "atmosphere"), read("weather-span?span=hour")]);
    const out = nowReport(body, span);
    if (!out) throw new Error("the reading did not check out");
    return out;
  }
  if (report === "forecast") {
    const out = forecastOf(await getJson(fetchImpl, "weather-forecast"), tz);
    if (!out) throw new Error("the forecast did not check out");
    return { report: "forecast", page: WEATHER_PAGE, ...out };
  }
  if (report === "hosts") {
    const [live, week] = await Promise.all([read("atmosphere"), read("weather-history?range=week")]);
    const out = hostsReport({ live, week });
    if (!out) throw new Error("the hosts could not be read");
    return out;
  }
  const almanac = read(`weather-almanac?tz=${encodeURIComponent(tz)}`);
  if (report === "today") {
    const [day, span, forecast] = await Promise.all([read("weather-history?range=day"), read("weather-span?span=hour"), read("weather-forecast")]);
    const out = todayReport({ almanac: await almanac, day, span, forecast }, now, tz);
    if (!out) throw new Error("today could not be read");
    return out;
  }
  const [week, month] = await Promise.all([read("weather-history?range=week"), read("weather-history?range=month")]);
  const out = weekReport({ week, month, almanac: await almanac }, now, tz);
  if (!out) throw new Error("the week could not be read");
  return out;
}
