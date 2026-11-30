-- The almanac's "the last hour against usual", with any burst taken out the way the hours'
-- steady counts take it out (atmosphere_steady.sql). To be applied as migration
-- `atmosphere_normal_steady`, after atmosphere_almanac.sql, which it replaces
-- atmosphere_normal() from.
--
-- atmosphere_normal() compares the last 60 minutes with the same 60 minutes on each of the
-- 6 days before and on the same weekday in each of the 8 weeks before, by summing the
-- minute rows. Summed raw, one app's bulk import is weather: podping.at wrote 3.6 million
-- records in the minute at 00:59 utc on 2026-10-17, against about 27,000 in a usual minute,
-- so any hour-long window holding it summed to about three times usual, and it pulls up the
-- usual the same window is compared with for 8 weeks after. The website words this
-- comparison (website/server/weather-almanac.ts), and the droplet posts it when it runs far
-- from usual (mentions/src/gates/weather.js, the `unusual` moment), so a burst there is a
-- public post about a storm nobody saw.
--
-- So each window now has a `steady` count too: no minute counts for more than 3 times the
-- window's own median minute, by new records a second. It's atmosphere_hour's rule with the
-- window in place of the clock hour. The last 60 minutes straddle two clock hours, so the
-- clock hours' medians don't fit them; a window is an hour's worth of minutes, and the
-- median of the minutes it sums is what a usual minute in it looks like. A burst shorter
-- than half the window can't move that median. Live, a minute runs at most about 1.2 times
-- its hour's median, so steady equals creates except where a burst is.
--
--   now, days, weeks   each gain `steady`; `creates` stays every new record
--
-- The website compares by `steady` when every window has it (weather-almanac.ts toNormal),
-- and by `creates` until this is applied.

create or replace function public.atmosphere_normal()
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with w as (
    select k, now() - make_interval(days => k) - interval '1 hour' as lo, now() - make_interval(days => k) as hi
    from unnest(array[0, 1, 2, 3, 4, 5, 6, 7, 14, 21, 28, 35, 42, 49, 56]) as k
  ),
  m as (
    select w.k, x.seconds_covered, x.posts, x.creates, x.elsewhere
    from w join public.atmosphere_minute x on x.minute >= w.lo and x.minute < w.hi
  ),
  -- each window's median minute, by new records a second (seconds_covered is never 0)
  med as (
    select m.k, percentile_cont(0.5) within group (order by m.creates::float8 / m.seconds_covered) as per_second
    from m
    group by m.k
  ),
  s as (
    select w.k,
           coalesce(sum(m.seconds_covered), 0)::bigint as seconds,
           coalesce(sum(m.posts), 0)::bigint as posts,
           coalesce(sum(m.creates), 0)::bigint as creates,
           coalesce(sum(m.elsewhere), 0)::bigint as elsewhere,
           coalesce(round(sum(least(m.creates::float8, 3 * med.per_second * m.seconds_covered))), 0)::bigint as steady
    from w
    left join m on m.k = w.k
    left join med on med.k = w.k
    group by w.k
  ),
  heard as (select * from s where k > 0 and seconds >= 1800)
  select jsonb_build_object(
    'historyStart', (select min(minute) from public.atmosphere_minute),
    'now', (select jsonb_build_object('seconds', seconds, 'posts', posts, 'creates', creates, 'elsewhere', elsewhere, 'steady', steady) from s where k = 0),
    'days', (select jsonb_build_object('windows', count(*), 'seconds', coalesce(sum(seconds), 0), 'posts', coalesce(sum(posts), 0), 'creates', coalesce(sum(creates), 0), 'elsewhere', coalesce(sum(elsewhere), 0), 'steady', coalesce(sum(steady), 0)) from heard where k < 7),
    'weeks', (select jsonb_build_object('windows', count(*), 'seconds', coalesce(sum(seconds), 0), 'posts', coalesce(sum(posts), 0), 'creates', coalesce(sum(creates), 0), 'elsewhere', coalesce(sum(elsewhere), 0), 'steady', coalesce(sum(steady), 0)) from heard where k >= 7)
  );
$$;

revoke all on function public.atmosphere_normal() from public;
grant execute on function public.atmosphere_normal() to anon, authenticated;
