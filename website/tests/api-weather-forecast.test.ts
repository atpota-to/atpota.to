import { describe, expect, it } from 'vitest';
import * as api from '../api/weather-forecast.js';
import {
  ACCURACY_DAYS,
  CACHE,
  center,
  createForecastHandlers,
  fit,
  forecast,
  FORECAST_HOURS,
  hoursPath,
  HISTORY_MS,
  median,
  MIN_NOW_SECONDS,
  MIN_SCORED,
  MIN_SECONDS,
  MODEL_VERSION,
  seeded,
  skillOf,
  SKILL_LEAD,
  SKILL_LEADS,
  sunEvents,
  toAccuracy,
  toObs,
  type Obs,
} from '../server/weather-forecast.js';

// /api/weather-forecast against a made-up sky: a day that wakes at 8 and settles at 20 (UTC),
// days that run a little busy or quiet for a few hours at a time, and some noise.

const HOUR = 3_600_000;
const NOW = Date.parse('2026-11-03T17:20:00.000Z');
const CURRENT = Math.floor(NOW / HOUR) * HOUR;

/** ln(new records a second) usually at the hour starting t: 450 a second on average, busiest at 14:00. */
const usualAt = (t: number) => Math.log(450) + 0.3 * Math.sin((2 * Math.PI * (new Date(t).getUTCHours() + 0.5 - 8)) / 24);

/** `days` of hours up to the one going on at NOW (part heard), each running `phi` of the hour before's difference. */
function sky(days: number, phi = 0.6, seed = 7): Array<{ hour: string; seconds_covered: number; creates: number }> {
  const random = seeded(seed);
  const normal = () => Math.sqrt(-2 * Math.log(random() || 1e-9)) * Math.cos(2 * Math.PI * random());
  const rows = [];
  let x = 0;
  for (let t = CURRENT - days * 24 * HOUR; t <= CURRENT; t += HOUR) {
    x = phi * x + 0.05 * normal();
    const seconds = t === CURRENT ? 1200 : 3600;
    rows.push({ hour: new Date(t).toISOString(), seconds_covered: seconds, creates: Math.round(Math.exp(usualAt(t) + x) * seconds) });
  }
  return rows;
}

/** The ledger's scores, as atmosphere_forecast_skill answers them. */
const lead = (n: number, hours: number, error: number, inside: number) => ({
  lead: n,
  hours,
  error,
  inside,
  storm: { brier: 0.031, happened: 0.04 },
  gusts: { brier: '0.0820', happened: 0.11 },
});
const LEDGER = { since: '2026-10-20T17:00:00+00:00', model: MODEL_VERSION, leads: [lead(1, 300, 0.034, 0.79), lead(6, 290, 0.061, 0.74), lead(12, 4, 0.2, 0.5)] };

/** A scripted Supabase: the hours from atmosphere_hour, and the ledger's scores (a 404 without them, as before its migration). */
function supabase(rows: unknown, ok = true, ledger: unknown = undefined) {
  const asked: string[] = [];
  const bodies: unknown[] = [];
  const fetch = (async (url: string, init?: RequestInit) => {
    asked.push(url);
    if (!ok) return new Response('nope', { status: 500 });
    if (url.includes('/rpc/atmosphere_forecast_skill')) {
      bodies.push(JSON.parse(String(init?.body)));
      return ledger === undefined ? new Response('{"code":"PGRST202"}', { status: 404 }) : Response.json(ledger);
    }
    return Response.json(rows);
  }) as typeof globalThis.fetch;
  return { asked, bodies, fetch };
}

const quiet = () => {};
const get = (h: ReturnType<typeof createForecastHandlers>) => h.GET(new Request('https://atpota.to/api/weather-forecast'));

describe('the forecast model', () => {
  it('reads hours heard well enough, and the hour going on now from less', () => {
    const obs = toObs(
      [
        { hour: '2026-11-03T15:00:00+00:00', seconds_covered: 3600, creates: 3600 * 450 },
        { hour: '2026-11-03T14:00:00+00:00', seconds_covered: MIN_SECONDS - 1, creates: 900_000 },
        { hour: '2026-11-03T16:00:00+00:00', seconds_covered: '3000', creates: '1350000' },
        { hour: '2026-11-03T17:00:00+00:00', seconds_covered: MIN_NOW_SECONDS, creates: 270_000 },
        { hour: 'nope', seconds_covered: 3600, creates: 1 },
        { hour: '2026-11-03T13:00:00+00:00', seconds_covered: 3600, creates: 0 },
        null,
      ],
      NOW,
    );
    expect(obs.map((o) => new Date(o.t).toISOString())).toEqual(['2026-11-03T15:00:00.000Z', '2026-11-03T16:00:00.000Z', '2026-11-03T17:00:00.000Z']);
    expect(Math.exp(obs[0]!.v)).toBeCloseTo(450);
    expect(obs[2]!.seconds).toBe(MIN_NOW_SECONDS);
    expect(toObs('nope', NOW)).toEqual([]);
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
  });

  it('goes by steady counts, and by every record only for an hour without one', () => {
    const obs = toObs(
      [
        // a bulk import: 3.6 million records in one minute, which the steady count leaves out
        { hour: '2026-11-03T14:00:00+00:00', seconds_covered: 3600, creates: 3600 * 450 + 3_600_000, steady: 3600 * 452 },
        { hour: '2026-11-03T15:00:00+00:00', seconds_covered: 3600, creates: 3600 * 450, steady: '1620000' },
        // the view before atmosphere_steady.sql, or a null
        { hour: '2026-11-03T16:00:00+00:00', seconds_covered: 3600, creates: 3600 * 440 },
        { hour: '2026-11-03T17:00:00+00:00', seconds_covered: 3600, creates: 3600 * 430, steady: null },
        // most of its minutes heard nothing: not heard, whatever a few minutes said
        { hour: '2026-11-03T13:00:00+00:00', seconds_covered: 3600, creates: 900_000, steady: 0 },
      ],
      NOW + 2 * HOUR,
    );
    expect(obs.map((o) => [new Date(o.t).getUTCHours(), Math.round(Math.exp(o.v))])).toEqual([
      [14, 452],
      [15, 450],
      [16, 440],
      [17, 430],
    ]);
  });

  it("doesn't take a burst for weather: the forecast is the same with or without one in the counts", () => {
    const rows = sky(21).map((r) => ({ ...r, steady: r.creates }));
    const burst = rows.map((r, i) => (i === rows.length - 30 || i === rows.length - 3 ? { ...r, creates: r.creates + 3_600_000 } : r));
    const calm = forecast(fit(toObs(rows, NOW), NOW)!);
    expect(forecast(fit(toObs(burst, NOW), NOW)!)).toEqual(calm);
    // going by every record, the burst three hours ago would still be in it
    const raw = forecast(fit(toObs(burst.map(({ steady, ...r }) => r), NOW), NOW)!);
    expect(raw[0]!.perSecond).toBeGreaterThan(calm[0]!.perSecond);
  });

  it("won't forecast until each hour of the day has been heard on a couple of days", () => {
    expect(fit(toObs(sky(1), NOW), NOW)).toBeNull();
    expect(fit(toObs(sky(3), NOW), NOW)).not.toBeNull();
    // nor from hours that have gone quiet
    expect(fit(toObs(sky(10), NOW), NOW + 5 * HOUR)).toBeNull();
  });

  it("learns the usual day, and how long a busy spell lasts", () => {
    const m = fit(toObs(sky(21), NOW), NOW)!;
    for (const h of [2, 8, 14, 20]) {
      const t = Date.UTC(2026, 10, 4, h);
      expect(Math.abs(m.usual(t)! + m.level - usualAt(t)), `hour ${h}`).toBeLessThan(0.08);
    }
    expect(m.phi).toBeGreaterThan(0.35);
    expect(m.phi).toBeLessThanOrEqual(0.95);
    expect(m.start.t).toBe(CURRENT);
  });

  it('eases a busy hour back toward usual, a little less each hour ahead', () => {
    const rows = sky(21);
    // the last two hours ran 40% busy
    for (const r of rows.slice(-2)) r.creates = Math.round(r.creates * 1.4);
    const m = fit(toObs(rows, NOW), NOW)!;
    expect(m.away).toBeGreaterThan(0.2);
    const offs = [1, 2, 3, 6].map((k) => center(m, k)! - m.usual(m.start.t + k * HOUR)! - m.level);
    expect(offs[0]).toBeGreaterThan(0);
    expect(offs).toEqual([...offs].sort((a, b) => b - a));
    expect(offs[3]).toBeLessThan(offs[0]! / 4);
  });

  it('forecasts the next hours with a likely range and the chance of a gust or a storm, the same every time', () => {
    const m = fit(toObs(sky(21), NOW), NOW)!;
    const hours = forecast(m);
    expect(hours).toHaveLength(FORECAST_HOURS);
    hours.forEach((h, i) => {
      expect(Date.parse(h.t)).toBe(CURRENT + (i + 1) * HOUR);
      expect(h.low).toBeLessThanOrEqual(h.perSecond);
      expect(h.high).toBeGreaterThanOrEqual(h.perSecond);
      expect(h.chance.storm).toBeLessThanOrEqual(h.chance.gusts);
      expect(h.chance.gusts).toBeGreaterThanOrEqual(0);
      expect(h.chance.gusts).toBeLessThanOrEqual(1);
    });
    // 14:00 to 15:00 tomorrow is the busiest the made-up day gets, and still under the gusty line
    expect(hours.every((h) => h.condition !== 'stormy')).toBe(true);
    expect(forecast(m)).toEqual(hours);
    // a sky running hot gets a fair chance of a storm
    const hot = { ...m, level: m.level + Math.log(1.35) };
    expect(Math.max(...forecast(hot).map((h) => h.chance.storm))).toBeGreaterThan(0.25);
  });

  it("finds the network's sunrise and sunset in the usual day", () => {
    const m = fit(toObs(sky(21), NOW), NOW)!;
    const events = sunEvents(m);
    expect(events.length).toBeGreaterThanOrEqual(4);
    for (const e of events) {
      const d = new Date(e.at);
      const minutes = d.getUTCHours() * 60 + d.getUTCMinutes();
      const expected = e.kind === 'wakes' ? 8 * 60 : 20 * 60;
      expect(Math.abs(minutes - expected), e.at).toBeLessThanOrEqual(40);
      expect(d.getUTCMinutes() % 5).toBe(0);
    }
    // wakes and settles take turns
    expect(events.every((e, i) => i === 0 || e.kind !== events[i - 1]!.kind)).toBe(true);
  });

  it('checks itself against the hours since, and beats usual alone when busy spells last', () => {
    const obs: Obs[] = toObs(sky(21), NOW);
    const skill = skillOf(obs, NOW)!;
    expect(skill.lead).toBe(SKILL_LEAD);
    expect(skill.hours).toBeGreaterThan(48);
    expect(skill.error).toBeLessThan(skill.usualError);
    // with no memory in the sky it can't do better than usual by much
    const flat = skillOf(toObs(sky(21, 0, 3), NOW), NOW)!;
    expect(flat.error).toBeGreaterThan(skill.error);
    expect(skillOf(toObs(sky(2), NOW), NOW)).toBeNull();
  });

  it('checks itself further ahead too, against the hour before carried forward and the same hour last week', () => {
    const skill = skillOf(toObs(sky(21), NOW), NOW)!;
    expect(skill.leads.map((l) => l.lead)).toEqual([...SKILL_LEADS]);
    // the top level is the next hour's, as the page shows it
    const { leads, ...top } = skill;
    expect(top).toEqual(leads[0]);
    for (const l of skill.leads) {
      expect(l.hours, `lead ${l.lead}`).toBeGreaterThan(48);
      // the day's shape is the most of it: carrying an hour forward misses it, more the further ahead
      expect(l.error, `lead ${l.lead}`).toBeLessThan(l.persistenceError);
      expect(l.error, `lead ${l.lead}`).toBeLessThan(l.lastWeekError!);
      expect(l.lastWeekHours).toBe(l.hours);
    }
    const [one, , , twelve] = skill.leads;
    expect(twelve!.persistenceError).toBeGreaterThan(one!.persistenceError);
    // twelve hours on, a busy spell has worn off and it's back to usual
    expect(Math.abs(twelve!.error - twelve!.usualError)).toBeLessThan(0.01);
    // under a week of hours, there's no last week to go by
    const young = skillOf(toObs(sky(5), NOW), NOW)!;
    expect(young.lastWeekError).toBeUndefined();
    expect(young.persistenceError).toBeGreaterThan(0);
  });

  it('reads the ledger\'s scores, leaving out a lead with too few hours and anything odd', () => {
    const a = toAccuracy(LEDGER)!;
    expect(a.since).toBe('2026-10-20T17:00:00.000Z');
    expect(a.model).toBe(MODEL_VERSION);
    expect(a.leads.map((l) => l.lead)).toEqual([1, 6]);
    expect(a.leads[0]).toEqual({ lead: 1, hours: 300, error: 0.034, inside: 0.79, storm: { brier: 0.031, happened: 0.04 }, gusts: { brier: 0.082, happened: 0.11 } });
    expect(toAccuracy({ ...LEDGER, leads: [lead(1, MIN_SCORED - 1, 0.1, 0.8)] })).toBeNull();
    expect(toAccuracy({ ...LEDGER, leads: [{ ...lead(1, 300, 0.1, 1.2) }, { ...lead(2, 300, 0.1, 0.8), storm: { brier: 2, happened: 0 } }, { ...lead(3, 300, 0.1, 0.8), gusts: null }, lead(0.5, 300, 0.1, 0.8)] })).toBeNull();
    expect(toAccuracy({ leads: [] })).toBeNull();
    expect(toAccuracy([])).toBeNull();
  });
});

describe('/api/weather-forecast', () => {
  it('reads four weeks of hours from atmosphere_hour, with their steady counts', () => {
    const path = hoursPath(NOW);
    expect(path).toMatch(/^atmosphere_hour\?/);
    const q = new URLSearchParams(path.split('?')[1]);
    expect(q.get('select')).toBe('hour,seconds_covered,creates,steady');
    expect(q.get('hour')).toBe(`gte.${new Date(NOW - HISTORY_MS).toISOString()}`);
  });

  it('answers the forecast, cached for a few minutes', async () => {
    const db = supabase(sky(21));
    const logged: string[] = [];
    const res = await get(createForecastHandlers({ fetch: db.fetch, now: () => NOW, env: () => ({}), log: (f) => logged.push(f.event) }));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe(CACHE);
    expect(db.asked.some((u) => u.includes('/rest/v1/atmosphere_hour?'))).toBe(true);
    const body = (await res.json()) as Record<string, any>;
    expect(body.madeAt).toBe(new Date(NOW).toISOString());
    expect(body.model).toBe(MODEL_VERSION);
    expect(body.basis.days).toBeGreaterThanOrEqual(13);
    expect(body.now.t).toBe(new Date(CURRENT).toISOString());
    expect(body.now.seconds).toBe(1200);
    expect(body.hours).toHaveLength(FORECAST_HOURS);
    expect(body.sun.length).toBeGreaterThan(0);
    expect(body.skill.lead).toBe(SKILL_LEAD);
    expect(body.skill.leads.map((l: { lead: number }) => l.lead)).toEqual([...SKILL_LEADS]);
    expect(body.learning).toBeUndefined();
    // before the ledger's migration there's nothing to score: no accuracy, and a line in the log
    expect(body.accuracy).toBeUndefined();
    expect(logged).toEqual(['forecast_accuracy_error']);
  });

  it("says how far off what it said has been, from the ledger, for this model's last few weeks", async () => {
    const db = supabase(sky(21), true, LEDGER);
    const res = await get(createForecastHandlers({ fetch: db.fetch, now: () => NOW, env: () => ({}), log: quiet }));
    const body = (await res.json()) as Record<string, any>;
    expect(body.accuracy).toEqual(toAccuracy(LEDGER));
    expect(body.accuracy.leads.map((l: { lead: number }) => l.lead)).toEqual([1, 6]);
    expect(db.bodies).toEqual([{ since: new Date(Math.floor((NOW - ACCURACY_DAYS * 86_400_000) / HOUR) * HOUR).toISOString(), model_version: MODEL_VERSION }]);
    // an odd answer is left out like a missing one
    const odd = await get(createForecastHandlers({ fetch: supabase(sky(21), true, { leads: 'nope' }).fetch, now: () => NOW, env: () => ({}), log: quiet }));
    expect(((await odd.json()) as Record<string, any>).accuracy).toBeUndefined();
  });

  it("says it's still learning without enough hours", async () => {
    const res = await get(createForecastHandlers({ fetch: supabase(sky(1)).fetch, now: () => NOW, env: () => ({}), log: quiet }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, any>;
    expect(body.learning).toBe(true);
    expect(body.model).toBe(MODEL_VERSION);
    expect(body.hours).toBeUndefined();
  });

  it("answers 503 when Supabase can't be read, and 405 to anything but GET or HEAD", async () => {
    const logged: string[] = [];
    const res = await get(createForecastHandlers({ fetch: supabase([], false).fetch, now: () => NOW, env: () => ({}), log: (f) => logged.push(f.event) }));
    expect(res.status).toBe(503);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(logged).toEqual(['forecast_error']);
    const odd = await get(createForecastHandlers({ fetch: supabase({ not: 'rows' }).fetch, now: () => NOW, env: () => ({}), log: quiet }));
    expect(odd.status).toBe(503);
    const post = await api.POST(new Request('https://atpota.to/api/weather-forecast', { method: 'POST' }));
    expect(post.status).toBe(405);
  });
});
