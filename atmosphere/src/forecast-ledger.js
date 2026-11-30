// forecast-ledger.js
// The forecast's ledger. The weather report forecasts new records a second for each of the
// next 12 hours, with a likely range and the chances of gusts and of a storm
// (website/server/weather-forecast.ts, at https://atpota.to/api/weather-forecast). It checks
// itself by forecasting the last few days again, but nothing kept what it actually said, so
// its forecasts further out and its chances were never checked. Once an hour the station
// asks it and writes what it said to atmosphere_forecast (sql/atmosphere_forecast.sql),
// where atmosphere_forecast_skill() scores it against what the station heard, and the
// forecast reports that back as `accuracy`.
//
// It reads the public forecast rather than forecasting itself, so the model lives in one
// place. Each hour it waits until `minute` past (by then the forecast has heard enough of
// the hour to start from it, and the CDN's copy from earlier in the hour has gone stale),
// then asks every tick until it gets a forecast made this hour, from this hour, so a
// forecast's lead is always hours after the hour it was made in. Rows are keyed by
// (made_hour, target) and written with ignore-duplicates, so the first forecast of an hour
// stands and a restart can't rewrite it. A failure waits for the next tick; an hour it never
// gets (the station or the website down all hour) is left out, never made up.

export const DEFAULT_FORECAST_URL = 'https://atpota.to/api/weather-forecast';
/** Minutes past the hour before it asks: the forecast starts from the hour once it's heard 10 minutes of it. */
export const DEFAULT_LEDGER_MINUTE = 20;
export const LEDGER_TICK_MS = 5 * 60_000;
export const FETCH_TIMEOUT_MS = 20_000;
export const MAX_BYTES = 256 * 1024;
const HOUR = 3_600_000;
const MAX_LEAD = 48;
const USER_AGENT = 'atpota.to weather station (https://atpota.to/weather)';

const timeOf = (x) => {
  if (typeof x !== 'string') return null;
  const t = Date.parse(x);
  return Number.isFinite(t) ? t : null;
};
const finite = (x) => typeof x === 'number' && Number.isFinite(x);
const isChance = (x) => finite(x) && x >= 0 && x <= 1;

/**
 * The rows for a forecast (the API's answer) made in the hour starting `hour`, checked the
 * way the table checks them: `{ rows }`, or `{ skip, wait }` with why not, where `wait` means
 * a later answer this hour may do (a copy made last hour, or before this hour was heard).
 */
export function ledgerRows(body, hour) {
  if (!body || typeof body !== 'object') return { skip: 'not a forecast', wait: false };
  const madeAt = timeOf(body.madeAt);
  if (madeAt === null || madeAt < hour || madeAt >= hour + HOUR) return { skip: 'not made this hour', wait: true };
  if (body.learning === true) return { skip: 'still learning', wait: false };
  if (timeOf(body.now?.t) !== hour) return { skip: 'not from this hour', wait: true };
  const model = typeof body.model === 'string' && body.model.length >= 1 && body.model.length <= 40 ? body.model : null;
  if (!model) return { skip: 'no model version', wait: false };
  const rows = [];
  for (const h of Array.isArray(body.hours) ? body.hours : []) {
    const target = timeOf(h?.t);
    const lead = target === null ? NaN : (target - hour) / HOUR;
    if (!Number.isInteger(lead) || lead < 1 || lead > MAX_LEAD) continue;
    const { low, perSecond, high } = h;
    if (!finite(low) || !finite(perSecond) || !finite(high) || low < 0 || low > perSecond || perSecond > high) continue;
    const gusts = h.chance?.gusts;
    const storm = h.chance?.storm;
    if (!isChance(gusts) || !isChance(storm) || storm > gusts) continue;
    rows.push({
      made_hour: new Date(hour).toISOString(),
      target: new Date(target).toISOString(),
      lead,
      made_at: new Date(madeAt).toISOString(),
      p10: low,
      p50: perSecond,
      p90: high,
      gusts,
      storm,
      model,
    });
  }
  return rows.length ? { rows } : { skip: 'no hours that check out', wait: false };
}

async function readForecast(fetchImpl, url) {
  const res = await fetchImpl(url, { headers: { accept: 'application/json', 'user-agent': USER_AGENT }, redirect: 'error', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) {
    await res.body?.cancel?.().catch(() => undefined);
    throw new Error(`the forecast answered ${res.status}`);
  }
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new Error('the forecast is too large');
  return JSON.parse(text);
}

/**
 * The station's part: `tick` every LEDGER_TICK_MS. It answers what it did ('recorded',
 * 'waiting', 'skipped', 'failed') or null when there was nothing to do yet, and never throws.
 */
export function createForecastLedger({ upsert, log, url = DEFAULT_FORECAST_URL, minute = DEFAULT_LEDGER_MINUTE, fetchImpl = (u, i) => fetch(u, i), now = () => Date.now() }) {
  /** The last hour settled: written, or nothing to write. */
  let settled = null;
  let running = false;

  async function tick() {
    if (running) return null;
    const t = now();
    const hour = Math.floor(t / HOUR) * HOUR;
    if (settled === hour || t - hour < minute * 60_000) return null;
    running = true;
    try {
      let body;
      try {
        body = await readForecast(fetchImpl, url);
      } catch (err) {
        log?.warn('could not read the forecast', { err: err?.message ?? String(err) });
        return 'failed';
      }
      const { rows, skip, wait } = ledgerRows(body, hour);
      if (!rows) {
        if (wait) {
          log?.debug('forecast not this hour yet', { why: skip });
          return 'waiting';
        }
        settled = hour;
        log?.info('no forecast to record this hour', { hour: new Date(hour).toISOString(), why: skip });
        return 'skipped';
      }
      try {
        await upsert('atmosphere_forecast', 'made_hour,target', rows, { ignoreDuplicates: true });
      } catch (err) {
        log?.warn('could not write the forecast', { err: err?.message ?? String(err) });
        return 'failed';
      }
      settled = hour;
      log?.info('forecast recorded', { hour: new Date(hour).toISOString(), hours: rows.length, model: rows[0].model });
      return 'recorded';
    } finally {
      running = false;
    }
  }

  return {
    tick,
    /** The last hour it settled, or null. */
    get settled() {
      return settled === null ? null : new Date(settled).toISOString();
    },
  };
}
