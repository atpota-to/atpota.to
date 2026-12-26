/**
 * /api/weather-history: the weather report's trends, from the weather station's minute
 * rows in Supabase (atmosphere/SPEC.md, server/supabase-public.ts). Everything there is
 * readable by anyone; this only picks the right table, checks the rows and lets the CDN
 * cache them.
 *
 *   GET /api/weather-history?range=hour   the last 60 minutes, a point a minute
 *                                ?range=day    the last 24 hours, a point an hour
 *                                ?range=week   the last 7 days, a point an hour
 *                                ?range=month  the last 30 days, a point a day
 *                                ?range=year   the last 12 months, a point a month
 *   ->  { range, points: Point[], total: Point, apps?, compare?, appsOverTime?, accounts?, hosts?, bursts? }
 *
 *   GET /api/weather-history?host=<hostname>   one host: its accounts day by day, who was
 *                                              active, and who moved in and away, by the
 *                                              other host (weather-hosts.ts readHost)
 *   ->  { host: { hostname, bluesky, days, moves, movesSince?, similar? } }
 *   GET /api/weather-history?tld=<tld>        every independent host ever listed on one
 *                                              top-level domain, from the host registry
 *   ->  { tld: { tld, counts, hosts, truncated? } }      (weather-hosts.ts readTld)
 *   GET /api/weather-history?tlds              every top-level domain they've used
 *   ->  { tlds: [{ tld, hosts, listed, active, accounts }] }   (readTlds)
 *
 * Points are raw counts with the seconds they cover, never rates: a rate is
 * count / seconds, worked out in the page, so summing points (into months, or into the
 * total) stays exact. The diversity index goes by accounts, so it comes with them.
 *
 * Alongside, each from a read-only function (atmosphere/sql/atmosphere_almanac.sql) and
 * left out if it fails:
 *   apps          the busiest apps outside Bluesky over the range, each with its count in
 *                 an earlier window of the same length (atmosphere_app_trends): the hour
 *                 before, the day before, the week before, the 30 days before,
 *                 the year before. And, when the sketches could be read, how many different
 *                 accounts wrote each one over the range (`accounts`), so thousands of
 *                 records from one account read as that account's batch, not a crowd
 *   compare       how much of the range and of that earlier window the station heard, so
 *                 the page compares rates, not counts
 *   appsOverTime  how many apps outside Bluesky were heard each minute, hour, day or
 *                 month (atmosphere_apps_over_time)
 *   accounts      active accounts (different DIDs) over the range and in each bucket, the
 *                 diversity index they make, and the apps with the most, from the
 *                 station's sketches (weather-accounts.ts); and everyone in the earlier
 *                 window with its diversity index (prev), when that was all heard live
 *   hosts         the PDS hosts in each bucket from the station's censuses, the
 *                 independent hosts new or growing over the range, and each day's sign-ups
 *                 and accounts moving house, with which host each mover left for which
 *                 (weather-hosts.ts)
 *   bursts        for a week: the hours that ran far past their steady count
 *                 (below), biggest first, each with the app whose busiest minute made it,
 *                 when one did, and how many accounts wrote to it that minute
 *                 (atmosphere_minute_app)
 *
 * Hours and days also carry `steady`: their new records with any burst taken out, where
 * no minute counts for more than 3 times its hour's median minute
 * (atmosphere/sql/atmosphere_steady.sql). One app's bulk import can write millions of
 * records in a minute; that's in `creates`, but it isn't the weather, so the busiest and
 * quietest hours and the usual week go by `steady`.
 *
 * An answer missing any of these is only cached briefly (PARTIAL_CACHE), so one slow
 * read doesn't leave a chart blank for as long as the range's cache lasts.
 */

import { readAccounts } from './weather-accounts.js';
import { LIVE_SINCE } from './weather-almanac.js';
import { askedHost, askedTld, readHost, readHosts, readTld, readTlds } from './weather-hosts.js';
import { collectionsOf, counts, DOMAIN_RE, isCount, isRecord, iso, json, methodNotAllowed, num, supabase, type Env, type Fetch, type Supabase } from './supabase-public.js';

export { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from './supabase-public.js';

export const COUNTS = ['creates', 'bluesky', 'elsewhere', 'posts', 'likes', 'reposts', 'follows', 'updates', 'deletes', 'identity', 'account'] as const;
export type CountKey = (typeof COUNTS)[number];

export type Point = { t: string; seconds: number; steady?: number } & Record<CountKey, number>;

export interface App {
  domain: string;
  creates: number;
  /** Its records in the earlier window. */
  prevCreates: number;
  collections: string[];
  /** Different accounts that wrote to it over the range, when the station's sketches could be read. */
  accounts?: number;
}

export interface Burst {
  /** The hour it came in. */
  t: string;
  /** Its records past the hour's steady count. */
  records: number;
  /** The app whose busiest minute that hour holds most of it, when one does, and the different accounts that wrote to it that minute. */
  app?: { domain: string; minute: string; records: number; collections: string[]; accounts?: number };
}

export interface Compare {
  seconds: number;
  prevSeconds: number;
  /** How far back the earlier window is. */
  lagMs: number;
}

export type Bucket = 'minute' | 'hour' | 'day' | 'month';

export const TOP_APPS = 10;
const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
/** An hour is a burst once its records run this far past its steady count (as a share of it). */
export const BURST_SHARE = 0.1;
export const MAX_BURSTS = 3;
/** An app's busiest minute names a burst when it holds at least this share of it. */
const BURST_APP_SHARE = 0.5;

export const RANGES = {
  hour: { table: 'atmosphere_minute', key: 'minute', steady: false, bursts: false, spanMs: 60 * 60_000, lagMs: HOUR, bucket: 'minute', cache: 'public, max-age=0, s-maxage=30, stale-while-revalidate=300' },
  day: { table: 'atmosphere_hour', key: 'hour', steady: true, bursts: false, spanMs: DAY, lagMs: DAY, bucket: 'hour', cache: 'public, max-age=0, s-maxage=300, stale-while-revalidate=3600' },
  week: { table: 'atmosphere_hour', key: 'hour', steady: true, bursts: true, spanMs: 7 * DAY, lagMs: 7 * DAY, bucket: 'hour', cache: 'public, max-age=0, s-maxage=900, stale-while-revalidate=3600' },
  month: { table: 'atmosphere_day', key: 'day', steady: true, bursts: false, spanMs: 30 * DAY, lagMs: 30 * DAY, bucket: 'day', cache: 'public, max-age=0, s-maxage=1800, stale-while-revalidate=86400' },
  year: { table: 'atmosphere_day', key: 'day', steady: true, bursts: false, spanMs: 366 * DAY, lagMs: 366 * DAY, bucket: 'month', cache: 'public, max-age=0, s-maxage=3600, stale-while-revalidate=86400' },
} as const satisfies Record<string, { table: string; key: string; steady: boolean; bursts: boolean; spanMs: number; lagMs: number; bucket: Bucket; cache: string }>;

export type Range = keyof typeof RANGES;

/** The cache for an answer that left an extra out: short, so the next asks try again soon. */
export const PARTIAL_CACHE = 'public, max-age=0, s-maxage=15';

export function isRange(v: string | null): v is Range {
  return v !== null && Object.hasOwn(RANGES, v);
}

/**
 * Where a range ends: now, except the hour, which ends on the minute going on, so it's the
 * same 60 whole minutes the "last hour" tile counts (weather-span.ts stretches) and the
 * header's number and its chip are about one stretch.
 */
export function rangeEnd(range: Range, now: number): number {
  return range === 'hour' ? Math.floor(now / MINUTE) * MINUTE : now;
}

/** The start of a range ending at `now`. */
export function rangeStart(range: Range, now: number): string {
  return new Date(rangeEnd(range, now) - RANGES[range].spanMs).toISOString();
}

/** The PostgREST path (under /rest/v1/) for a range ending at `now`. */
export function queryPath(range: Range, now: number): string {
  const { table, key, steady } = RANGES[range];
  const params = new URLSearchParams({ select: [key, 'seconds_covered', ...COUNTS, ...(steady ? ['steady'] : [])].join(','), order: `${key}.asc`, limit: '1000' });
  params.set(key, `gte.${rangeStart(range, now)}`);
  // the hour stops at the minute going on, as the "last hour" tile does
  if (range === 'hour') params.append(key, `lt.${new Date(rangeEnd(range, now)).toISOString()}`);
  return `${table}?${params}`;
}

export function queryUrl(base: string, range: Range, now: number): string {
  return `${base}/rest/v1/${queryPath(range, now)}`;
}

/**
 * How far back the earlier window is: the stretch right before (each range's lagMs), or with
 * `?vs=cycle` the same stretch a cycle ago, where the network's rhythm repeats: the same hour
 * yesterday, the same 24 hours a week ago. A week or more is always against the stretch before.
 */
export const CYCLE_LAG_MS: Partial<Record<Range, number>> = { hour: DAY, day: 7 * DAY };

export function lagFor(range: Range, vs: string | null): number {
  return (vs === 'cycle' ? CYCLE_LAG_MS[range] : undefined) ?? RANGES[range].lagMs;
}

/** The arguments to atmosphere_app_trends: the range, and the same span `lagMs` earlier. */
export function trendArgs(range: Range, now: number, lagMs: number = RANGES[range].lagMs) {
  const { spanMs } = RANGES[range];
  const end = rangeEnd(range, now);
  const at = (ms: number) => new Date(ms).toISOString();
  return { since: at(end - spanMs), until: at(end), prev_since: at(end - spanMs - lagMs), prev_until: at(end - lagMs), max_apps: TOP_APPS };
}

/** A row as a Point, or null if anything is off. Views sum to numeric, which may arrive as strings. */
export function toPoint(row: unknown, key: string): Point | null {
  if (!isRecord(row)) return null;
  const t = iso(row[key]);
  const seconds = num(row.seconds_covered);
  if (!t || !Number.isFinite(seconds) || seconds <= 0) return null;
  const c = counts(row, COUNTS);
  if (!c) return null;
  return { t, seconds, ...c, ...(isCount(row.steady) ? { steady: num(row.steady) } : {}) } as Point;
}

/** An atmosphere_app_trends app, or null if it doesn't check out (names are someone else's text). */
export function toApp(row: unknown): App | null {
  if (!isRecord(row) || typeof row.domain !== 'string' || !DOMAIN_RE.test(row.domain)) return null;
  const c = counts(row, ['creates', 'prevCreates'] as const);
  return c ? { domain: row.domain, creates: c.creates, prevCreates: c.prevCreates, collections: collectionsOf(row.collections) } : null;
}

export function sumPoints(points: Point[], t: string): Point {
  const total = { t, seconds: 0 } as Point;
  for (const k of COUNTS) total[k] = 0;
  for (const p of points) {
    total.seconds += p.seconds;
    for (const k of COUNTS) total[k] += p[k];
  }
  // only when every point has one, or it would come up short
  if (points.length && points.every((p) => p.steady !== undefined)) total.steady = points.reduce((n, p) => n + p.steady!, 0);
  return total;
}

/** The hours that ran far past their steady count, biggest first. */
export function burstHours(points: Point[]): Burst[] {
  return points
    .flatMap((p) => (p.steady !== undefined && p.creates - p.steady > BURST_SHARE * p.steady ? [{ t: p.t, records: p.creates - p.steady }] : []))
    .sort((a, b) => b.records - a.records)
    .slice(0, MAX_BURSTS);
}

/** A burst with the app that made it: the busiest app-minute in its hour, if that holds most of the burst. */
export async function withBurstApp(db: Supabase, burst: Burst): Promise<Burst> {
  const until = new Date(Date.parse(burst.t) + HOUR).toISOString();
  const rows = await db.get(`atmosphere_minute_app?select=minute,domain,creates,collections,dids&minute=gte.${burst.t}&minute=lt.${until}&order=creates.desc&limit=1`);
  if (!Array.isArray(rows)) throw new Error('burst apps did not check out');
  const r: unknown = rows[0];
  const minute = isRecord(r) ? iso(r.minute) : null;
  const c = counts(r, ['creates'] as const);
  if (!isRecord(r) || !minute || !c || typeof r.domain !== 'string' || !DOMAIN_RE.test(r.domain) || c.creates < BURST_APP_SHARE * burst.records) return burst;
  return { ...burst, app: { domain: r.domain, minute, records: c.creates, collections: collectionsOf(r.collections), ...(isCount(r.dids) ? { accounts: num(r.dids) } : {}) } };
}

/**
 * The busiest apps with how many accounts wrote each, where the sketches have it. One they
 * don't (written in the last few minutes, before the hour's sketch was rewritten, or past
 * the 2,000 apps the station names at a time) is left without: unknown, never zero.
 */
export function withAccounts(apps: App[], byApp: Map<string, number> | undefined): App[] {
  return apps.map((a) => {
    const n = byApp?.get(a.domain);
    return n === undefined ? a : { ...a, accounts: n };
  });
}

/** Days into calendar months (UTC), oldest first. */
export function byMonth(days: Point[]): Point[] {
  const months = new Map<string, Point[]>();
  for (const d of days) {
    const key = `${d.t.slice(0, 7)}-01T00:00:00.000Z`;
    months.set(key, [...(months.get(key) ?? []), d]);
  }
  return [...months].map(([t, ps]) => sumPoints(ps, t));
}

export interface HistoryDeps {
  fetch?: Fetch;
  now?: () => number;
  env?: () => Env;
  log?: (fields: { event: string; [k: string]: unknown }) => void;
  /** When the station started listening live (LIVE_SINCE): earlier diversity indexes before it aren't compared with. */
  liveSince?: number;
}

export function createHistoryHandlers(deps: HistoryDeps = {}) {
  const fetchImpl: Fetch = deps.fetch ?? ((input, init) => fetch(input, init));
  const now = deps.now ?? (() => Date.now());
  const liveSince = deps.liveSince ?? LIVE_SINCE;
  const env = deps.env ?? (() => process.env);
  const log = deps.log ?? ((fields) => console.warn(JSON.stringify({ src: 'weather-history', ...fields })));

  /** ?host=: one host's days, for the page's host panel. */
  async function hostDays(request: Request, asked: string): Promise<Response> {
    const host = askedHost(asked);
    if (!host) return json(request, 400, { error: 'host must be a hostname' }, 'no-store');
    try {
      return json(request, 200, { host: await readHost(supabase(env(), fetchImpl), host, now()) }, RANGES.day.cache);
    } catch (error) {
      log({ event: 'history_host_error', error: (error as Error)?.message ?? 'Error' });
      return json(request, 503, { error: 'unavailable' }, 'no-store');
    }
  }

  /** ?tld= and ?tlds: every independent host on one top-level domain, or every top-level domain, from the host registry. */
  async function registry(request: Request, what: 'tld' | 'tlds', asked: string): Promise<Response> {
    const tld = what === 'tld' ? askedTld(asked) : null;
    if (what === 'tld' && !tld) return json(request, 400, { error: 'tld must be a top-level domain, like gay or social' }, 'no-store');
    try {
      const db = supabase(env(), fetchImpl);
      const body = tld ? { tld: await readTld(db, tld, now()) } : { tlds: await readTlds(db) };
      return json(request, 200, body, RANGES.hour.cache);
    } catch (error) {
      log({ event: 'history_registry_error', what, error: (error as Error)?.message ?? 'Error' });
      return json(request, 503, { error: 'unavailable' }, 'no-store');
    }
  }

  async function GET(request: Request): Promise<Response> {
    const params = new URL(request.url).searchParams;
    const asked = params.get('host');
    if (asked !== null) return hostDays(request, asked);
    const tld = params.get('tld');
    if (tld !== null) return registry(request, 'tld', tld);
    if (params.has('tlds')) return registry(request, 'tlds', '');
    const range = new URL(request.url).searchParams.get('range') ?? 'day';
    if (!isRange(range)) return json(request, 400, { error: 'range must be hour, day, week, month or year' }, 'no-store');
    const db = supabase(env(), fetchImpl);
    const at = now();
    const { key: column, cache, bucket, bursts: listBursts } = RANGES[range];
    const lagMs = lagFor(range, new URL(request.url).searchParams.get('vs'));
    let partial = false;
    /** An extra: asked alongside the points, and left out if it doesn't come. */
    const extra = async <T>(what: string, run: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await run();
      } catch (error) {
        partial = true;
        log({ event: `history_${what}_error`, range, error: (error as Error)?.message ?? 'Error' });
        return undefined;
      }
    };
    const trends = extra('apps', async () => {
      const body = await db.rpc('atmosphere_app_trends', trendArgs(range, at, lagMs));
      const c = counts(body, ['seconds', 'prevSeconds'] as const);
      if (!c || !isRecord(body) || !Array.isArray(body.apps)) throw new Error('apps did not check out');
      const apps = body.apps.map(toApp).filter((a): a is App => a !== null).slice(0, TOP_APPS);
      return { apps, compare: { seconds: c.seconds, prevSeconds: c.prevSeconds, lagMs } satisfies Compare };
    });
    const appsOverTime = extra('apps_over_time', async () => {
      const body = await db.rpc('atmosphere_apps_over_time', { since: rangeStart(range, at), bucket });
      if (!Array.isArray(body)) throw new Error('apps over time did not check out');
      const points = body.flatMap((p) => {
        const t = isRecord(p) ? iso(p.t) : null;
        const c = counts(p, ['apps'] as const);
        return t && c ? [{ t, apps: c.apps }] : [];
      });
      return { bucket, points };
    });
    const accounts = extra('accounts', () => {
      const { since, until, prev_since, prev_until } = trendArgs(range, at, lagMs);
      return readAccounts(db, { since, until, prev_since, prev_until, period: bucket, maxApps: TOP_APPS, liveSince });
    });
    const hosts = extra('hosts', () => readHosts(db, rangeStart(range, at), bucket, at));
    let rows: unknown;
    try {
      rows = await db.get(queryPath(range, at));
      if (!Array.isArray(rows)) throw new Error('supabase answered something other than rows');
    } catch (error) {
      log({ event: 'history_error', range, error: (error as Error)?.message ?? 'Error' });
      return json(request, 503, { error: 'unavailable' }, 'no-store');
    }
    const points = (rows as unknown[]).map((r) => toPoint(r, column)).filter((p): p is Point => p !== null);
    const shaped = range === 'year' ? byMonth(points) : points;
    const bursts = listBursts ? extra('bursts', () => Promise.all(burstHours(points).map((b) => withBurstApp(db, b)))) : undefined;
    const [t, overTime, acct, hostList, burstList] = await Promise.all([trends, appsOverTime, accounts, hosts, bursts]);
    const apps = t ? withAccounts(t.apps, acct?.byApp) : undefined;
    return json(
      request,
      200,
      { range, points: shaped, total: sumPoints(points, new Date(at).toISOString()), apps, compare: t?.compare, appsOverTime: overTime, accounts: acct?.accounts, hosts: hostList, bursts: burstList },
      partial ? PARTIAL_CACHE : cache,
    );
  }

  return { GET, HEAD: GET, methodNotAllowed: async (request: Request) => methodNotAllowed(request) };
}
