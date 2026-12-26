-- Every PDS host the station has ever seen listed, whatever its state, with when it was
-- first and last seen: a lasting record of the hosts, not a census. atmosphere_host_day
-- (atmosphere_hosts.sql) keeps only the hosts the relay calls active, a day at a time, so a
-- host that's idle, offline or throttled (about 4,600 of the 7,200 the relay listed on
-- 2026-12-11) was never kept anywhere, and once one went quiet nothing said it had been
-- there. This keeps one row per hostname, forever (a few thousand a year).
--
-- Written by the station (atmosphere/src/registry.js) after each census of the relay it
-- counts by (RELAY_URL), and from any other relays it's asked to read for the record alone
-- (EXTRA_RELAYS), through atmosphere_host_seen below. Read by /api/weather-history?tld= and
-- ?tlds (website/server/weather-hosts.ts), for Poe's read_weather `tld`.
--
-- Apply it as migration `atmosphere_host_registry`, before the station that writes it is
-- deployed. The seed at the bottom fills it from atmosphere_host_day, so hosts the station
-- saw active since 2026-10-08 start with the first and last days it saw them.
--
-- Only the service role writes; anyone can read (RLS).

create table if not exists public.atmosphere_host_registry (
  hostname      text        not null primary key check (hostname ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$' and length(hostname) <= 253),
  tld           text        generated always as (substring(hostname from '[^.]+$')) stored,  -- its top-level domain, without the dot
  bluesky       boolean     not null,             -- one of Bluesky's own (*.host.bsky.network)
  first_seen    timestamptz not null,             -- the first census any relay listed it in (a seeded row: its first active day, see `seeded`)
  last_seen     timestamptz not null,             -- the last
  status        text        check (length(status) <= 32),  -- the relay's state for it (active, idle, offline, throttled, banned); null on a seeded row no census has listed since
  accounts      integer     check (accounts >= 0),         -- the relay's accountCount then: every account it holds, active or not
  status_at     timestamptz,                      -- when status and accounts were read
  status_relay  text        check (length(status_relay) <= 253),  -- which relay said so: the one the station counts by, or, for a host it doesn't list, the first other one that did
  first_active  date,                             -- the first UTC day a relay called it active
  last_active   date,                             -- the last
  relays        text[]      not null default '{}',  -- every relay that has listed it, by hostname
  seeded        boolean     not null default false  -- first_seen came from atmosphere_host_day, which began 2026-10-08 and kept active hosts only: it was there by then, maybe long before
);
create index if not exists atmosphere_host_registry_tld on public.atmosphere_host_registry (tld);
create index if not exists atmosphere_host_registry_last_seen on public.atmosphere_host_registry (last_seen);

alter table public.atmosphere_host_registry enable row level security;
drop policy if exists "anyone can read" on public.atmosphere_host_registry;
create policy "anyone can read" on public.atmosphere_host_registry for select using (true);

-- One relay's list as the station read it at `seen_at`: [{ hostname, status, accounts }].
-- New hosts are added; known ones have their first and last seen, active days and relays
-- widened, never narrowed, so a retried or late write can't walk them back. Their status and
-- accounts change only for a newer reading from the relay that set them, or from the main
-- relay (`main`), which always wins. Hostnames that aren't plain ones are skipped. Answers
-- how many rows it wrote.
create or replace function public.atmosphere_host_seen(seen_at timestamptz, relay text, main boolean, hosts jsonb)
returns integer
language sql
security invoker
set search_path = ''
as $$
  with h as (
    select distinct on (x.hostname) x.hostname, left(x.status, 32) as status, greatest(coalesce(x.accounts, 0), 0) as accounts
    from jsonb_to_recordset(hosts) as x(hostname text, status text, accounts integer)
    where x.hostname ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$' and length(x.hostname) <= 253
    order by x.hostname
  ),
  up as (
    insert into public.atmosphere_host_registry as r
      (hostname, bluesky, first_seen, last_seen, status, accounts, status_at, status_relay, first_active, last_active, relays)
    select h.hostname, h.hostname ~ '\.host\.bsky\.network$', seen_at, seen_at, h.status, h.accounts, seen_at, relay,
      case when h.status = 'active' then (seen_at at time zone 'utc')::date end,
      case when h.status = 'active' then (seen_at at time zone 'utc')::date end,
      array[relay]
    from h
    on conflict (hostname) do update set
      first_seen = least(r.first_seen, excluded.first_seen),
      last_seen = greatest(r.last_seen, excluded.last_seen),
      status = case when excluded.status_at >= coalesce(r.status_at, '-infinity') and (main or r.status_relay is null or r.status_relay = relay) then excluded.status else r.status end,
      accounts = case when excluded.status_at >= coalesce(r.status_at, '-infinity') and (main or r.status_relay is null or r.status_relay = relay) then excluded.accounts else r.accounts end,
      status_relay = case when excluded.status_at >= coalesce(r.status_at, '-infinity') and (main or r.status_relay is null or r.status_relay = relay) then relay else r.status_relay end,
      status_at = case when excluded.status_at >= coalesce(r.status_at, '-infinity') and (main or r.status_relay is null or r.status_relay = relay) then excluded.status_at else r.status_at end,
      first_active = least(r.first_active, excluded.first_active),
      last_active = greatest(r.last_active, excluded.last_active),
      relays = case when relay = any(r.relays) then r.relays else r.relays || relay end
    returning 1
  )
  select count(*)::integer from up;
$$;
revoke all on function public.atmosphere_host_seen(timestamptz, text, boolean, jsonb) from public, anon, authenticated;
grant execute on function public.atmosphere_host_seen(timestamptz, text, boolean, jsonb) to service_role;

-- What the website reads: each host with whether it's one of Tangled's knots
-- (atmosphere_host_kind), which aren't PDS hosts and count nowhere.
create or replace view public.atmosphere_host_list with (security_invoker = true) as
  select r.hostname, r.tld, r.bluesky, r.first_seen, r.last_seen, r.status, r.accounts, r.status_at,
    r.first_active, r.last_active, r.relays, r.seeded, coalesce(k.knot, false) as knot
  from public.atmosphere_host_registry r
  left join public.atmosphere_host_kind k using (hostname);

-- Every top-level domain independent hosts have used, knots left out: how many hosts were
-- ever seen on it, how many a relay listed in the last day, how many of those it calls
-- active, and the accounts on the active ones.
create or replace view public.atmosphere_host_tlds with (security_invoker = true) as
  select tld,
    count(*)::integer as hosts,
    (count(*) filter (where last_seen > now() - interval '1 day'))::integer as listed,
    (count(*) filter (where last_seen > now() - interval '1 day' and status = 'active'))::integer as active,
    coalesce(sum(accounts) filter (where last_seen > now() - interval '1 day' and status = 'active'), 0)::bigint as accounts
  from public.atmosphere_host_list
  where not bluesky and not knot
  group by tld;

-- The website reads these with the publishable key, so say so rather than lean on the
-- schema's default grants.
grant select on public.atmosphere_host_registry, public.atmosphere_host_list, public.atmosphere_host_tlds to anon, authenticated;

-- ---------- the seed ----------
-- Every host atmosphere_host_day has, with the first and last days it was active and its
-- accounts on the last. Its status is left null: the first census after the deploy sets it
-- for every host the relay still lists. Every row there came from the relay the station
-- counts by (relay1.us-east.bsky.network since 2026-10-22), estimated days included.
insert into public.atmosphere_host_registry as r
  (hostname, bluesky, first_seen, last_seen, accounts, first_active, last_active, relays, seeded)
select d.hostname, bool_or(d.bluesky),
  min(d.day)::timestamp at time zone 'utc',
  max(d.day)::timestamp at time zone 'utc',
  (array_agg(d.accounts order by d.day desc))[1],
  min(d.day), max(d.day),
  array['relay1.us-east.bsky.network'],
  true
from public.atmosphere_host_day d
group by d.hostname
on conflict (hostname) do update set
  seeded = r.seeded or excluded.first_seen < r.first_seen,
  first_seen = least(r.first_seen, excluded.first_seen),
  last_seen = greatest(r.last_seen, excluded.last_seen),
  first_active = least(r.first_active, excluded.first_active),
  last_active = greatest(r.last_active, excluded.last_active),
  relays = case when 'relay1.us-east.bsky.network' = any(r.relays) then r.relays else r.relays || 'relay1.us-east.bsky.network'::text end;
