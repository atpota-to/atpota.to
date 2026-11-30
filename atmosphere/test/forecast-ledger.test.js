// The forecast's ledger: what the weather report's forecast said, once an hour, kept to be scored.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { createForecastLedger, DEFAULT_FORECAST_URL, DEFAULT_LEDGER_MINUTE, ledgerRows } from '../src/forecast-ledger.js';
import { supabaseRest } from '../src/supabase.js';

const HOUR = 3_600_000;
const MIN = 60_000;
const H = Date.parse('2026-11-30T14:00:00Z');
const at = (ms) => new Date(ms).toISOString();

/** /api/weather-forecast's answer, made at `madeAt`, from the hour starting `from`. */
function forecast(madeAt, from = Math.floor(madeAt / HOUR) * HOUR, extra = {}) {
  return {
    madeAt: at(madeAt),
    model: 'steady-1',
    basis: { hours: 336, days: 14 },
    now: { t: at(from), perSecond: 451.2, seconds: 1320, condition: 'breezy' },
    hours: Array.from({ length: 12 }, (_, i) => ({
      t: at(from + (i + 1) * HOUR),
      perSecond: 450 + i,
      low: 410.5 + i,
      high: 492.1 + i,
      condition: 'breezy',
      chance: { gusts: i === 3 ? 0.31 : 0.05, storm: i === 3 ? 0.12 : 0 },
    })),
    sun: [],
    ...extra,
  };
}

/** A website that answers `answers` in turn (the last one again after), and a Supabase that keeps what's written. */
function world(answers) {
  const asked = [];
  const written = [];
  let failWrites = 0;
  const fetchImpl = async (url, init) => {
    asked.push({ url, init });
    const a = answers[Math.min(asked.length - 1, answers.length - 1)];
    if (a instanceof Error) throw a;
    if (typeof a === 'number') return new Response('nope', { status: a });
    return Response.json(a);
  };
  const upsert = async (table, conflict, rows, opts) => {
    if (failWrites-- > 0) throw new Error('supabase answered 503');
    written.push({ table, conflict, rows, opts });
  };
  const logged = [];
  const log = Object.fromEntries(['debug', 'info', 'warn', 'error'].map((l) => [l, (msg, f) => logged.push({ l, msg, ...f })]));
  return { asked, written, fetchImpl, upsert, log, logged, failNext: (n) => (failWrites = n) };
}

test('ledgerRows: one row per hour forecast, from the hour it was made in', () => {
  const { rows } = ledgerRows(forecast(H + 21 * MIN), H);
  assert.equal(rows.length, 12);
  assert.deepEqual(rows[0], {
    made_hour: '2026-11-30T14:00:00.000Z',
    target: '2026-11-30T15:00:00.000Z',
    lead: 1,
    made_at: '2026-11-30T14:21:00.000Z',
    p10: 410.5,
    p50: 450,
    p90: 492.1,
    gusts: 0.05,
    storm: 0,
    model: 'steady-1',
  });
  assert.deepEqual(rows.map((r) => r.lead), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.deepEqual([rows[3].gusts, rows[3].storm], [0.31, 0.12]);
});

test("ledgerRows: waits for a forecast made this hour from this hour, and skips one that isn't a forecast", () => {
  // the CDN's copy from last hour, and one made this hour before it had heard enough of it
  assert.deepEqual(ledgerRows(forecast(H - 5 * MIN), H), { skip: 'not made this hour', wait: true });
  assert.deepEqual(ledgerRows(forecast(H + 8 * MIN, H - HOUR), H), { skip: 'not from this hour', wait: true });
  assert.deepEqual(ledgerRows({ madeAt: at(H + 21 * MIN), model: 'steady-1', learning: true }, H), { skip: 'still learning', wait: false });
  assert.equal(ledgerRows({ ...forecast(H + 21 * MIN), model: undefined }, H).skip, 'no model version');
  assert.equal(ledgerRows('<html>', H).skip, 'not a forecast');
  // hours that don't check out are left out, the rest kept
  const odd = forecast(H + 21 * MIN);
  odd.hours[0].low = 999;
  odd.hours[1].chance.storm = 0.9;
  odd.hours[2].t = 'soon';
  odd.hours[3].t = at(H + 90 * MIN);
  odd.hours[4].perSecond = Number.NaN;
  assert.deepEqual(ledgerRows(odd, H).rows.map((r) => r.lead), [6, 7, 8, 9, 10, 11, 12]);
  odd.hours = [];
  assert.deepEqual(ledgerRows(odd, H), { skip: 'no hours that check out', wait: false });
});

test('records the forecast once an hour, from `minute` past, keeping the first one written', async () => {
  let t = H + 5 * MIN;
  const w = world([forecast(H + 21 * MIN)]);
  const ledger = createForecastLedger({ upsert: w.upsert, log: w.log, fetchImpl: w.fetchImpl, now: () => t, url: 'https://example.test/api/weather-forecast' });
  // too early in the hour: nothing asked
  assert.equal(await ledger.tick(), null);
  assert.equal(w.asked.length, 0);
  t = H + 21 * MIN;
  assert.equal(await ledger.tick(), 'recorded');
  assert.equal(w.asked[0].url, 'https://example.test/api/weather-forecast');
  assert.equal(w.asked[0].init.headers.accept, 'application/json');
  assert.equal(w.written.length, 1);
  assert.equal(w.written[0].table, 'atmosphere_forecast');
  assert.equal(w.written[0].conflict, 'made_hour,target');
  assert.deepEqual(w.written[0].opts, { ignoreDuplicates: true });
  assert.equal(w.written[0].rows.length, 12);
  assert.equal(ledger.settled, '2026-11-30T14:00:00.000Z');
  // the rest of the hour, nothing more
  t = H + 50 * MIN;
  assert.equal(await ledger.tick(), null);
  assert.equal(w.asked.length, 1);
  assert.ok(w.logged.some((l) => l.msg === 'forecast recorded' && l.hours === 12));
});

test('waits out a stale copy and tries again after a failure, every tick until it has the hour', async () => {
  let t = H + DEFAULT_LEDGER_MINUTE * MIN;
  const w = world([forecast(H - 2 * MIN), new Error('fetch failed'), 503, forecast(H + 25 * MIN), forecast(H + 25 * MIN)]);
  const ledger = createForecastLedger({ upsert: w.upsert, log: w.log, fetchImpl: w.fetchImpl, now: () => t });
  assert.equal(await ledger.tick(), 'waiting');
  assert.equal(await ledger.tick(), 'failed');
  assert.equal(await ledger.tick(), 'failed');
  assert.equal(w.written.length, 0);
  // a failed write waits for the next tick too
  w.failNext(1);
  assert.equal(await ledger.tick(), 'failed');
  assert.equal(await ledger.tick(), 'recorded');
  assert.equal(w.written.length, 1);
  assert.equal(w.asked[0].url, DEFAULT_FORECAST_URL);
  assert.equal(w.logged.filter((l) => l.l === 'warn').length, 3);

  // a forecast still learning settles the hour: nothing to record, nothing more to ask
  t = H + HOUR + 30 * MIN;
  const learning = world([{ madeAt: at(t), model: 'steady-1', basis: { hours: 30, days: 1 }, learning: true }]);
  const quiet = createForecastLedger({ upsert: learning.upsert, log: learning.log, fetchImpl: learning.fetchImpl, now: () => t });
  assert.equal(await quiet.tick(), 'skipped');
  assert.equal(await quiet.tick(), null);
  assert.equal(learning.asked.length, 1);
  assert.equal(learning.written.length, 0);
});

test('a tick never runs twice at once', async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  const asked = [];
  const ledger = createForecastLedger({
    upsert: async () => {},
    fetchImpl: async () => {
      asked.push(1);
      await gate;
      return Response.json(forecast(H + 21 * MIN));
    },
    now: () => H + 21 * MIN,
  });
  const first = ledger.tick();
  assert.equal(await ledger.tick(), null);
  release();
  assert.equal(await first, 'recorded');
  assert.equal(asked.length, 1);
});

test('the ledger is on by default, and FORECAST_LEDGER=off turns it off', () => {
  const secret = 'x'.repeat(32);
  assert.deepEqual(loadConfig({ WEATHER_SECRET: secret }).forecastLedger, { url: DEFAULT_FORECAST_URL, minute: DEFAULT_LEDGER_MINUTE });
  assert.deepEqual(loadConfig({ WEATHER_SECRET: secret, FORECAST_URL: 'http://127.0.0.1:3000/api/weather-forecast', FORECAST_LEDGER_MINUTE: '30' }).forecastLedger, { url: 'http://127.0.0.1:3000/api/weather-forecast', minute: 30 });
  for (const off of ['off', 'OFF', 'false', '0', 'no']) assert.equal(loadConfig({ WEATHER_SECRET: secret, FORECAST_LEDGER: off }).forecastLedger, null, off);
  assert.throws(() => loadConfig({ WEATHER_SECRET: secret, FORECAST_LEDGER_MINUTE: '75' }), /FORECAST_LEDGER_MINUTE/);
});

test('upsert keeps the rows already there when asked to', async () => {
  const sent = [];
  const fetch = async (url, init) => {
    sent.push({ url, prefer: init.headers.prefer });
    return new Response(null, { status: 201 });
  };
  const rest = supabaseRest({ url: 'https://example.supabase.co/', key: 'k', fetch });
  await rest.upsert('atmosphere_forecast', 'made_hour,target', [{}], { ignoreDuplicates: true });
  await rest.upsert('atmosphere_hosts', 't', [{}]);
  assert.deepEqual(sent, [
    { url: 'https://example.supabase.co/rest/v1/atmosphere_forecast?on_conflict=made_hour,target', prefer: 'resolution=ignore-duplicates,return=minimal' },
    { url: 'https://example.supabase.co/rest/v1/atmosphere_hosts?on_conflict=t', prefer: 'resolution=merge-duplicates,return=minimal' },
  ]);
});
