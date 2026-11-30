-- The forecast's ledger: what the weather report's forecast said, kept, and scored against
-- what the station then heard. To be applied as migration `atmosphere_forecast`.
--
-- /api/weather-forecast (website/server/weather-forecast.ts) forecasts new records a second
-- (steady counts, atmosphere_steady.sql) for each of the next 12 hours, with a likely range
-- and the chance of gusts and of a storm. On each request it checks itself by forecasting
-- the last three days again from what came before them, but nothing kept what it actually
-- said, so its 6- and 12-hour forecasts and its chances were never checked. Now the weather
-- station asks it once an hour and writes what it said here (atmosphere/src/forecast-ledger.js).
--
--   atmosphere_forecast           one row per hour forecast: the first forecast made in each
--                                 hour that had heard part of that hour
--   atmosphere_forecast_skill()   how those forecasts did, lead by lead
--
-- Anyone can read; only the service role (the station) writes. Kept forever, like the
-- minute rows: 12 rows an hour, about 15 MB a year.

create table if not exists public.atmosphere_forecast (
  made_hour  timestamptz not null,  -- the UTC hour it was made in, and the latest hour it had heard (part of)
  target     timestamptz not null,  -- the UTC hour forecast
  lead       smallint    not null check (lead between 1 and 48),  -- hours from made_hour to target
  made_at    timestamptz not null,  -- when the website made it (its madeAt)
  -- new records a second (steady): the likely range's bottom, the middle forecast, and the
  -- range's top. 8 runs in 10 of its simulations land inside the range.
  p10        real        not null check (p10 >= 0),
  p50        real        not null check (p50 >= p10),
  p90        real        not null check (p90 >= p50),
  -- the chance (0 to 1) the hour runs gusty or stormier (500 a second), and stormy (600)
  gusts      real        not null check (gusts between 0 and 1),
  storm      real        not null check (storm between 0 and 1 and storm <= gusts),
  model      text        not null check (length(model) between 1 and 40),  -- the forecast's MODEL_VERSION
  primary key (made_hour, target),
  check (target = made_hour + make_interval(hours => lead)),
  check (made_at >= made_hour and made_at < made_hour + interval '1 hour')
);
create index if not exists atmosphere_forecast_target on public.atmosphere_forecast (target);
comment on table public.atmosphere_forecast is 'atpotato weather station: what /api/weather-forecast said, the first forecast of each hour, one row per hour forecast. Written by atpotato-weather (service role). Public read. Scored by atmosphere_forecast_skill().';
alter table public.atmosphere_forecast enable row level security;
drop policy if exists "anyone can read" on public.atmosphere_forecast;
create policy "anyone can read" on public.atmosphere_forecast for select using (true);

-- ---------- how it's done ----------
-- Each forecast for an hour since `since` (by `model_version`, or every version when null)
-- against what the station heard that hour, wherever it heard at least half of it, by new
-- records a second with any burst taken out: atmosphere_hour's `steady`, worked out the
-- same way (no minute counts for more than 3 times its hour's median minute) but from
-- the minutes since `since`, so the minute table's index does the reading. Hours still
-- going on aren't scored. By lead:
--
--   hours    how many forecasts were scored
--   error    the median miss, as a fraction of what came: |forecast / actual - 1|
--   inside   the share of hours that landed in the likely range; about 0.8 when the range
--            is as wide as it should be, less when it's too sure of itself
--   storm, gusts   `brier`: the mean of (chance - what happened)^2, where what happened is 1
--            or 0 (0 is perfect; always saying 0% scores the share of hours it happened);
--            `happened`: the share of hours that ran stormy (600 a second) or gusty (500),
--            the lines in website/server/atmosphere.ts CONDITIONS

create or replace function public.atmosphere_forecast_skill(since timestamptz default now() - interval '30 days', model_version text default null)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with b as (select date_trunc('hour', since, 'UTC') as lo, date_trunc('hour', now(), 'UTC') as hi),
  f as (
    select f.target, f.lead, f.p10, f.p50, f.p90, f.gusts, f.storm
    from public.atmosphere_forecast f, b
    where f.target >= b.lo and f.target < b.hi
      and (model_version is null or f.model = model_version)
  ),
  minutes as (
    select date_trunc('hour', m.minute, 'UTC') as hour, m.creates, m.seconds_covered
    from public.atmosphere_minute m, b
    where m.minute >= b.lo and m.minute < b.hi
  ),
  med as (
    select hour, percentile_cont(0.5) within group (order by creates::float8 / seconds_covered) as per_second
    from minutes
    group by hour
  ),
  heard as (
    select x.hour, sum(least(x.creates::float8, 3 * med.per_second * x.seconds_covered)) / sum(x.seconds_covered) as actual
    from minutes x join med using (hour)
    group by x.hour
    having sum(x.seconds_covered) >= 1800
  ),
  scored as (
    select f.lead,
           abs(f.p50 / h.actual - 1) as miss,
           (h.actual >= f.p10 and h.actual <= f.p90)::int as inside,
           (h.actual >= 600)::int as stormy,
           (h.actual >= 500)::int as gusty,
           f.storm, f.gusts
    from f join heard h on h.hour = f.target
    where h.actual > 0
  )
  select jsonb_build_object(
    'since', (select lo from b),
    'model', model_version,
    'leads', coalesce((
      select jsonb_agg(jsonb_build_object(
        'lead', s.lead,
        'hours', s.hours,
        'error', round(s.error::numeric, 3),
        'inside', round(s.inside, 3),
        'storm', jsonb_build_object('brier', round(s.storm_brier::numeric, 4), 'happened', round(s.stormy, 3)),
        'gusts', jsonb_build_object('brier', round(s.gusts_brier::numeric, 4), 'happened', round(s.gusty, 3))
      ) order by s.lead)
      from (
        select lead, count(*) as hours,
               percentile_cont(0.5) within group (order by miss) as error,
               avg(inside) as inside,
               avg((storm - stormy)::float8 ^ 2) as storm_brier, avg(stormy) as stormy,
               avg((gusts - gusty)::float8 ^ 2) as gusts_brier, avg(gusty) as gusty
        from scored
        group by lead
      ) s
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.atmosphere_forecast_skill(timestamptz, text) from public;
grant execute on function public.atmosphere_forecast_skill(timestamptz, text) to anon, authenticated;
