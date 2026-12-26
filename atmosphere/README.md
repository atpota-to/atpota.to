# atpotato-weather

The atpotato weather station. It counts the whole AT Protocol firehose one second
at a time and answers "what has the atmosphere looked like for the last 60
seconds?" for atpota.to's home page tile and `/weather`. Every minute it also
writes one summary row to Supabase for the trend charts. It also counts **active
accounts**: how many different DIDs wrote anything, with HyperLogLog sketches, so
no DID is ever kept.

The brief is [`SPEC.md`](SPEC.md). The counting rules in `src/atmosphere.js` are
copied from [`website/server/atmosphere.ts`](../website/server/atmosphere.ts), and
the tests reuse its cases. **If you change a rule, change it in both places.**

It holds no atproto credential and never writes to the network. Its only secrets
are `WEATHER_SECRET` and the Supabase service key. It runs on the droplet next to
the mentions service, as its own process with its own Jetstream connection. See
[`droplet/README.md`](../droplet/README.md) for how code and data are laid out
there.

## Endpoints

Public, through nginx on `hook.atpota.to`:

| URL | Auth | Answer |
|---|---|---|
| `GET https://hook.atpota.to/weather/v1/now` | header `x-atpotato-weather-secret: $WEATHER_SECRET` | `200` the website's `Reading` plus `accounts`, `window`, `series` (one entry per second; `null` means missing), `hosts` (below) and `health` (`ok`, `lagSeconds`, `covered60`, and the repair's `missing`, `lost`, `repairing`: the page's station line); `503 {"error":"unavailable"}` under 30 covered seconds; `401` without the right secret |
| `GET https://hook.atpota.to/weather/healthz` | none | `{"ok","connected","lagSeconds","covered60","repair"}`: `200` when connected, lag is under 10 s and at least 30 of the last 60 s are covered; otherwise `503`. `repair` is `{"missing","lost","repairing"}` (below) |

The process listens on `127.0.0.1:8790` and serves `/v1/now` and `/healthz`.
nginx maps the two `/weather/...` paths onto those and 404s everything else.

The brief suggested `weather.atpota.to`, but that name resolves to the PDS's
wildcard record, not to the droplet. To move it there:

1. Add an A record for `weather` pointing to 143.244.172.52 at Namecheap.
2. Add a server block.
3. Run certbot.

```bash
curl -s -H "x-atpotato-weather-secret: $(grep ^WEATHER_SECRET= /root/atpotato-weather/.env | cut -d= -f2-)" https://hook.atpota.to/weather/v1/now
```

## How it counts

- **Jetstream v1, unfiltered.** It reads
  `wss://jetstream2.us-east.bsky.network/subscribe` with no `wantedCollections`,
  falling back to `jetstream1`. That's about 450 events/s and 240 KB/s inbound
  (~20 GB a day; DigitalOcean doesn't bill inbound). It uses v1, not the v2 that
  the mentions service uses, because the website's reference sampler reads v1.
- **Per-second buckets keyed by when each record was made**, kept for an hour
  (`src/clock.js`). Jetstream's `time_us` is when Jetstream handled an event; when it
  pauses, the backlog comes out together, stamped late. On 2026-10-20 jetstream2 sent
  nothing for 25 s from 17:37:35, then up to 2,100 events a second, so 17:37 read 263
  records/s and 17:38 read 642 around a steady ~450. A commit's `rev` is a TID its
  PDS stamped when the record was written, so a new record goes in the second its
  `rev` says. That's never later than `time_us`, and never more than 60 s before it.
  A `rev` more than 5 min behind is an old record arriving now (an import, a
  migration), and some `rev`s don't decode to a real time. Those, and identity and
  account events (no `rev`), go by `time_us`. Normally `rev` is about 0.15 s behind,
  so a calm day doesn't change. Events more than an hour old, or more than 5 s in
  the future, are ignored.
- **Coverage** goes by `time_us`, the stream's position. A second counts only if one connection saw all of it: from its
  first event (rounded up) to the second before its latest. A second with no
  coverage is *missing*, never zero.
- **Reconnects** resume 2 s before the last `time_us` seen, and drop events at or
  before it, so the overlap isn't counted twice. Backoff is 1, 2, 4 … 30 s. A
  failed attempt moves on to the other Jetstream. 15 s of silence counts as a dead
  socket.
- **The rolling window** is the 60 seconds ending 2 s ago. The buckets are merged
  into one tally and passed through the reference's `summarize`.

## Active accounts

Records say how much was written; active accounts say by how many. A bot writing a
thousand records a minute is a thousand records and one account.

- **Who counts:** the DID of every commit (create, update or delete) whose collection
  is an NSID. Identity and account events don't. A commit counts for **Bluesky** in
  `app.bsky.*` / `chat.bsky.*` and otherwise for **elsewhere** and its app (the same
  rules as records). Someone who likes a post and stars a repo is one active account,
  on both sides, so bluesky + elsewhere can be more than active.
- **Tangled's repositories aren't accounts** (since 2026-11-16). Each git repository on a
  knot (below, "Tangled's knots aren't hosts") writes as an identity of its own: its refs
  (`org.tangled.git.refs`), its manifest, and the issues, pull requests and comments
  people make on it, each naming the person in `x-tngl-editor`. Before, every one of them
  counted as an account: Poe posted on 2026-11-16 that 1,378 accounts wrote to
  tangled.org in a day, and checked against Jetstream, 907 of the 1,433 identities that
  wrote in that day were repositories. Now a Tangled record that names its editor counts
  for the editor, and a repository's refs and manifest count for nobody: 538 for that
  day, 9 of them still repositories (a collaborator added, a deletion: records that name
  no editor). It reads only the message (`accountOf` in
  [`src/accounts.js`](src/accounts.js), and the website's copy), so replays count the
  same way. Earlier days aren't recounted: tangled.org's accounts, accounts elsewhere
  and the diversity index all fall across the change (about 900 fewer accounts elsewhere
  a day, of some 7,900, in mid-November) without anyone leaving. The archive backfill
  gets records as raw bytes, so there a repository's issues and comments still count for
  the repository.
- **How:** [`src/hll.js`](src/hll.js) is a HyperLogLog sketch with 4096 registers:
  4 KB however many accounts it holds, within about 1.6% (2% to be safe in copy),
  counted with Ertl's improved estimator. Each DID is hashed with SHA-256 and only
  the register update is kept. Sketches merge by taking each register's maximum, so
  minutes add up to hours, days and months, and merging the same minute twice changes
  nothing. Each second keeps its commits' register updates (about 7 MB an hour).
- **Live:** `/v1/now` has `accounts: { active, bluesky, elsewhere, index, apps }`
  for its 60 seconds. `index` is the share of active accounts that wrote elsewhere,
  and `apps` is the 10 apps with the most accounts. Each of the reading's busiest
  apps by records carries its own `accounts` too (since 2026-11-07), so a flood of
  records from one account reads as that account's batch, not a crowd. The
  website's fallback sampler has no accounts: a few seconds of accounts don't add
  up to a minute's.
- **The diversity index** goes by them, not by records (since 2026-10-21): one account
  writing a thousand records is one account. `diversity.share` is the percent of active
  accounts that wrote elsewhere; `diversity.spread` is how many apps they're spread
  across, as an effective number (e to the Shannon entropy of the apps' accounts: ten
  apps with as many accounts each is 10, one app with nearly everyone about 1); and
  `diversity.index = share × √spread` (`diversityOf` in `src/atmosphere.js`). A usual
  minute in October 2026 was about 2 (1.3 to 3 nineteen minutes in twenty): half a
  percent of the ~9,000 accounts active, across about 15 apps' worth. Under the old
  records share, minutes where one account wrote over a thousand records
  (titlegraph.org, techne.app) read 6 to 7; by accounts they read 2.4 to 2.7, in line
  with the minutes around them. The trends work it out bucket by
  bucket from the sketches' `dids` (`website/server/weather-accounts.ts`). The almanac's
  "a more mixed sky than usual" compares the last whole hour's index with the same hour
  on the days or weeks before (`weather-almanac.ts` `readDiversity`), and Poe's week
  against the week before compares each week's daily indexes, averaged. Both leave out
  what came from the archive (before 2026-10-20T16:50Z): it keeps about a fifth of the
  edits the station hears, so its hours read 0.29% of accounts elsewhere against the
  station's 0.48%, and would make every live hour look more mixed than usual.
- **Stored:** see "Minute rows" below and
  [`sql/atmosphere_accounts.sql`](sql/atmosphere_accounts.sql). The website merges
  and counts the stored sketches itself (`website/server/hll.ts`,
  `weather-accounts.ts`). Postgres can't do it: on this project, merging takes about
  70 ms a sketch in PL/pgSQL.

## PDS hosts

Jetstream doesn't say which PDS a commit came from, so the hosts aren't counted from the
firehose. Instead, every 10 minutes the station pages through the relay's own list of
them (`com.atproto.sync.listHosts` on `relay1.us-east.bsky.network`, the relay jetstream2
reads; `RELAY_URL` to change it): about 6,400 hosts in 7 pages, in about 2 s. It keeps the
last whole list; a page that fails fails that poll, and the last list stays. A list over
2 hours old isn't served.

Each census is also kept, for the trends ([`sql/atmosphere_hosts.sql`](sql/atmosphere_hosts.sql),
applied 2026-10-22; `createHostWriter` in `src/hosts.js`):

- `atmosphere_hosts`: one row per census, the counts below and the hosting diversity's
  `share` and `spread`. Rows that fail wait for the next census (a day of them at most).
- `atmosphere_host_day`: one row per active host per UTC day (hostname, Bluesky's or not,
  accounts, seq), rewritten each census, so a day ends with its last one. A host's first
  row is when the station first saw it active; its seq moving from one day to the next
  means it wrote that day.

`atmosphere_host_trends(since, bucket)` reads them for `/api/weather-history`'s `hosts`
(`website/server/weather-hosts.ts`): the last census in each bucket, the independent hosts
first seen in the range (none count as new on the first day kept), the ones that
gained the most accounts, and day by day (at least the last 7): active hosts at the day's
last census, the change from the day before, and the independent hosts that joined and
left.

`/v1/now` carries it as `hosts` (`src/hosts.js` `summarizeHosts`):

- `listed`: every host the relay knows, in any state; `active`: the ones it calls active,
  split into `bluesky` (`*.host.bsky.network`, Bluesky's ~90 "mushrooms") and
  `independent`. On 2026-10-22: 6,442 listed, 1,887 active, 90 Bluesky's.
- `writing`: active hosts whose `seq` (the last event the relay took from them) moved in
  the last hour, as `{ bluesky, independent, minutes }`. It's null until the station has
  polled twice, and `minutes` is under 60 for the first hour after a restart.
- `accounts`: the accounts on active hosts, by the relay's `accountCount` (accounts it
  hosts, not accounts active): 23.8 million on Bluesky's, 364k elsewhere.
- `diversity`: the **hosting diversity**, worked out like the diversity index but by where
  accounts live: `share` is the percent of accounts on independent hosts, `spread` is
  how many independent hosts they're spread across as an effective number (`spreadOf`),
  and `index = share × √spread`. Bluesky's hosts count as one place, the way `app.bsky.*`
  counts as one app. On 2026-10-22: 1.51% × √24.5 = 7.48. It is its own number on its
  own scale, not folded into the diversity index: that one is who's *writing* this
  minute, this is where accounts *live*, and mixing them would break the index's history
  and Poe's copy of its levels. `atproto.brid.gy` (Bridgy Fed's bridged accounts) is the
  biggest independent host and counts like any other.
- `top`: the 10 independent hosts with the most accounts, less the quiet ones (below).
- `quiet`: the biggest 10 of the hosts passed over on the way, with `writers`, how many of
  their accounts wrote on an average day this past week, and `quietCount`, how many were
  passed over in all. `top` and `quiet` together always hold the 10 with the most accounts.

A census reading also has every listed host by the relay's state for it (`statuses`),
the independent hosts by size (`sizes`: how many hold 0, 1, up to 10, 100, 1,000, 10,000
accounts, and more) and their top-level domains (`tlds`), for the website's "where the
atmosphere lives" tiles.

### Every host ever seen, kept

`atmosphere_host_day` keeps only the hosts a relay calls active, so a host that goes
idle, offline or throttled drops out of it, and `/v1/now` names only the biggest. The
host registry keeps every host the station has ever seen listed, in any state
([`sql/atmosphere_host_registry.sql`](sql/atmosphere_host_registry.sql); `src/registry.js`):

- `atmosphere_host_registry`: one row per hostname, with its top-level domain, whether
  it's Bluesky's, when it was first and last seen listed, its last status and accounts
  (and which relay said so, and when), the first and last days it was active, and every
  relay that has listed it. The migration seeds it from `atmosphere_host_day`; those rows
  say `seeded` and their first and last seen are days, not census times.
- `atmosphere_host_seen(seen_at, relay, main, hosts)`: the station's upsert, service role
  only. Times and days only widen; a status changes only for a newer census, and a
  relay other than the main one never overwrites the main one's.
- `atmosphere_host_list` (each host, with `knot` from `atmosphere_host_kind`) and
  `atmosphere_host_tlds` (per top-level domain, knots and Bluesky's left out: hosts ever
  seen, listed in the last day, active, and their accounts) for the website.

After each census the station sends the hosts that are new, changed status, or weren't
sent in the last hour, 1,000 to a request, so most censuses send a few rows and the
hourly one sends them all. A request that fails is logged and its hosts are sent again
next census; it never holds up the census itself.

`EXTRA_RELAYS` (comma-separated https relays, off by default) has the station read other
relays' `listHosts` every 6 hours too, so a host one relay doesn't list still gets kept.
Their hosts go into the registry only; the counts above stay the main relay's.

`/api/weather-history?tld=gay` lists every non-Bluesky, non-knot host on an ending (up
to 1,000, the ones listed now first) and `?tlds` lists every ending with its counts. Poe
reads them through `read_weather` with `tld`.

### Today's identity weather, live

After each census the station also reads the PLC directory's log of identity changes
([`src/plc-watch.js`](src/plc-watch.js), with [`src/plc.js`](src/plc.js)) and keeps today's
row of `atmosphere_plc_day` up to date: new accounts by where they signed up, new accounts
with a handle on their own domain, the ones made in bulk and the ones with no handle,
accounts moving out of Bluesky's hosts, back in and between independent hosts, and
deletions; today's rows of `atmosphere_host_arrival_day`, who arrived on each
independent host; and today's rows of `atmosphere_host_move_day`, which host each mover
left for which (the columns of both are under "Backfilling hosts" below). It counts exactly as
the backfill does. A move needs to know where the account was
before, so an account that names an independent host (or deletes itself), and wasn't seen
earlier today, has its history read once. The log runs at about 250,000 operations a day,
about 250 pages, so each poll reads a few dozen; on 2026-10-22 reading the day from midnight
took 17 s and 137 MB. After a restart it reads today again from midnight UTC. A day the
station was down across the end of isn't finished, and the backfill rewrites it.

Some days are far bigger. On 2026-11-30 the directory logged updates for accounts on
Bluesky's hosts at one to two million a day, four to eight times the usual. Every identity
seen is remembered for the day, so that a move later the same day is a move, and as records
on the heap (about 200 bytes each) they filled the station's 160 MB at about 400,000
operations: from 06:15 UTC it ran out of memory soon after each restart had read that far,
every ten minutes, and the day's row stopped there. So the watch keeps its history compact
(`PlcHistory`'s `compact`, [`src/keyset.js`](src/keyset.js)): an identity that has only been
updated on one of Bluesky's hosts, with nothing to audit, is a number in a typed array (8
bytes, off the heap), and comes back as a record when it does anything else. The counts and
the histories read come out the same (`test/backfill-hosts.test.js`), and two million
operations fit in about 40 MB of heap. The keys hold 1.57 million identities in 16.8 MB;
past that an identity isn't remembered at all (`forgotten` in the "plc counted" log line),
and one of those moving out later the same day wouldn't be counted as a move, which the
backfill would put right. The backfill itself keeps every identity whole, so a day like
this wants a machine with a gigabyte of heap to spare.

A move back to Bluesky's hosts is the one kind the log hides. Its operation names a Bluesky
host, and so do the handle changes there: about 1,100 accounts a day (1,102 on 2026-11-09,
none of which had moved). Reading every one's history to find the few that came from
somewhere else isn't worth it, and one day Bluesky may shuffle millions of accounts between
its own hosts. So the station asks its directory of who lives on which independent host
(below, "Who's active on each host") first: an account the directory has on one, now naming
a Bluesky host, has its history read, and the history decides. That costs nothing on a day
nobody moves back. It's as good as the directory, which is read from the hosts once a week
and kept up from this log while the station runs, but only saved at each read: after a
restart it can miss an account that arrived on an independent host since then and went back.
The writes of the moves fail on their own, so a missing table never holds up the day's row.

### Big on paper: quiet hosts aren't among the biggest

The relay's account count is every account a host holds, including ones it throttles and
never passes on. In December 2026 four of the ten independent hosts with the most accounts
were hollow: tdpl.io (about 20,000, a bridge mirroring Lemmy and other threadiverse
accounts), goodmkt.id and pds.1095.me were being written to, but the relay reported their
accounts as `throttled`, so none of it reached Jetstream, and pds.si46.world's accounts
simply weren't writing. On each, 0 to 2 accounts a day were seen writing.

So `top` leaves out any host where fewer than 1 in 1,000 of its accounts wrote anything on
an average day of the last week (`isQuiet` in [`src/hosts.js`](src/hosts.js)). Busy hosts
are far above that: eurosky.social about 1 in 5, pds.wsocial.network 1 in 70,
certified.one 1 in 500. Once a day the station reads the last 7 whole days of
`atmosphere_host_active_day` back ("Who's active on each host", below), averaged over the
days it was counting (a day with nobody at all in the `*` row wasn't counted), and judges
a host against the accounts its directory knows on it. A host it knows fewer than a tenth
of the accounts of isn't judged: nobody seen writing there may only mean its list couldn't
be read. With fewer than 3 days counted, or without Supabase, nobody's judged and `top` goes
by accounts alone. Quiet hosts still count everywhere else: the accounts, the hosting
diversity, the sizes.

### Tangled's knots aren't hosts

The relay lists Tangled's knots beside the PDS hosts: git servers that serve the atproto
sync endpoints, whose "accounts" are git repositories, each with an identity of its own
(it holds an `org.tangled.repo.manifest` record naming the repository and its owner).
knot1.tangled.sh held 8,829 of them on 2026-10-31, and 47 knots were listed. So they don't
count as hosts anywhere ([`src/knots.js`](src/knots.js)). A knot says what it is when asked:
`GET /xrpc/_health` answers `{"version":"knot 2.0.0"}`, where a PDS answers its own version
or its software's name. After each census the station asks the active independent hosts it
hasn't asked in a week (300 at a time, a day later for one that didn't answer) and keeps the
answers in `atmosphere_host_kind`, read back on start. The census leaves knots out and says
how many (`knots` in the reading and in `atmosphere_hosts`). `atmosphere_host_day` and
`atmosphere_host_active_day` still have rows for them, as for any active host, and the
trends leave them out by `atmosphere_host_kind`; a census from before (its `knots` null) has
that day's knots taken out of it when it's read. The repositories they hold don't count as
active accounts either ("Active accounts", above).

### Who's active on each host

The relay's account counts are every account a host holds, quiet ones too. To count the
accounts that actually wrote something, the station keeps a directory of which
independent host each account lives on ([`src/host-activity.js`](src/host-activity.js)):
every independent host's own list of accounts (`com.atproto.sync.listRepos`), read once a
week, about 400 pages for some 364,000 accounts, and kept up to date in between from the
PLC log above (accounts moving to an independent host, away, or deleting themselves).
Accounts not in it live on Bluesky's hosts. It's keyed by a 53-bit hash of each DID, not
the DID, about 40 MB in memory, and saved beside the state file (`host-directory.json`,
or `HOST_DIRECTORY_FILE`), so a restart doesn't wait a week or read every host again.

Every Jetstream commit by an account in the directory goes into its host's HyperLogLog
sketch for the UTC day, and into one for all independent hosts together (`*`). After each
census today's sketches are written to `atmosphere_host_active_day`, merged first with
what's there (an earlier run's after a restart, a backfill's), so nothing's lost or
counted twice.
The website shares `*` against the day's `atmosphere_account_sketch` (everyone active),
and lists the liveliest hosts. Until the directory is first read (the first census after
the first deploy, plus a few minutes), nothing is counted.

### Backfilling hosts from the PLC directory

The relay's list only says how hosts stand now, so the days before the station kept them
are estimated from the PLC directory's public log of identity changes, with
[`src/backfill-hosts.js`](src/backfill-hosts.js) (and [`src/plc.js`](src/plc.js)). It runs
anywhere with Node 22, a laptop included, and needs nothing but the Supabase service key
to write:

```bash
cd atmosphere
printf 'SUPABASE_URL=https://zdzjtziydmwkxbzlkwxv.supabase.co\nSUPABASE_SERVICE_ROLE_KEY=%s\n' "<the key>" > .env   # .env is git-ignored
node --env-file=.env src/backfill-hosts.js --from 2026-10-08 --dry-run   # prints each day, writes nothing
node --env-file=.env src/backfill-hosts.js --from 2026-10-08             # writes them (reuses the dry run's cache)
```

It starts from the relay's census now and walks back through the log: an account created
on a day wasn't on its host before it, and one that moved was on its old host until it
moved. Only identities that changed in the window are kept in memory. One whose first
operation in the window isn't its creation, and names an independent host or deletes it,
has its whole history read to find where it was before. Pages and histories are cached in
`plc-cache/` (git-ignored), so a stopped run picks up where it was and the real run reuses
the dry run's reading. Days the station wrote itself are left alone unless `--overwrite`.

It has no directory to ask about moves back to Bluesky's hosts (above), so it only sees one
when the account did something else in the window first. `--moves-back` reads the history of
every account that named a Bluesky host instead, about 1,100 more a day, and finds them all.
Without it, a day the station counted live can come out of a backfill with a lower
`moved_in` than it had, while its rows to `bluesky` in `atmosphere_host_move_day` stay (a
backfill adds and rewrites rows, it never removes one).

What it writes, for each day from `--from` to yesterday:

- `atmosphere_hosts` (one row, as at 23:59:59Z) and `atmosphere_host_day` (a row per host),
  marked `estimated`. Only hosts the relay lists count: the log is full of hosts nobody
  relays (on 2026-10-22, three days of it held 4,265 new accounts on `pds.trump.com` and 61
  on `pds.test`). A host counts as active on a day if the relay calls it active now (or the
  station has seen it active in the last two days: small hosts drift between active and
  idle) and it had an account then, so one that went offline since is missed; `writing` is
  null; and `listed` is today's. The relay's account count can lag a bulk sign-up, which
  would walk a host back to no accounts at all, so before leaving one out the script asks
  the host for its own list of accounts (`listRepos`) and keeps it if any was there before
  the window.

  The first run (2026-10-22, from 2026-10-08) didn't have those two checks yet and left
  out four hosts on every estimated day: goodmkt.id, which took 3,903 accounts in one
  sweep that day while the relay still counted a few hundred, and three small ones that
  were idle when it ran. Their rows were added by hand from their own account lists and
  the PLC log, and the estimated days' `atmosphere_hosts` rows recomputed from
  `atmosphere_host_day`; a run of the fixed script gives the same numbers.
- `atmosphere_plc_day`: the day's identity weather, counted exactly from the log: new
  accounts on Bluesky's hosts, on independent ones and on unlisted ones; how many new
  accounts on listed hosts started with a handle on their own domain; how many of the
  independent ones were made in bulk (runs of sign-ups shaped as no crowd makes them:
  `bulkRun`, and the hosts that made them) and how many had no handle at all; accounts
  moving out of Bluesky's hosts, back in, and between independent hosts; and deletions.
- `atmosphere_host_arrival_day`: who arrived on each independent host that day, a row per
  host: people signing up (a handle, not in bulk), accounts made in bulk, identities with no
  handle (made or moved there), and accounts with a handle moving in. The relay's count of
  a host's accounts goes up for all of them alike: in October 2026 goodmkt.id went from 20
  to 11,022 in scripted batches, and knot1.tangled.sh, a git server for Tangled, from 2,157
  to 8,564 in a day, with identities that have no handle: each is a git repository (it holds
  an `org.tangled.repo.manifest` record naming the repository and its owner). So
  the weather report's "growing fastest" and "new hosts" go by people arriving, from here,
  not by the relay's count. Unlike the hosts' days, these are always rewritten.

  The rows are what the log says, and `atmosphere_host_trends` reads them with two more
  rules, since `bulkRun` only catches the obvious runs: a host caught making accounts in
  bulk in the last 30 days has none of its sign-ups counted as people, and a day of 100 or
  more sign-ups on a host after which it signed nobody up for 3 days isn't people either.
- `atmosphere_host_move_day`: which host each mover left for which that day, a row per pair
  of hosts (`from_host`, `to_host`, `accounts`). `bluesky` is any of Bluesky's own hosts,
  which count as one place, as they do everywhere else. `atmosphere_plc_day` says how many
  moved and where to; this says where from, so "how many of today's movers left
  pds.tophhie.cloud?" has an answer (two on 2026-11-09, one to blacksky.app and one to
  eurosky.social). A day's rows add up to its `moved_out + moved_in + moved_between`, less
  any move to or from a host whose name isn't a plain hostname: on 2026-11-09, 13 pairs for
  32 moves. The run prints the busiest pairs at the end as a check. Always rewritten, like
  the arrivals. The website reads the table directly: each day's pairs on
  `/api/weather-history` (`hosts.identities[].moves`), and one host's own arrivals and
  departures on `/api/weather-history?host=`.
  Two stretches of the log aren't what they look like, checked against plc.directory's own
  export on 2026-11-12:

  - **Oct 8 to Oct 18: a scripted wave on Bluesky's hosts.** `created_bluesky` runs about
    58,000 a day, then about 18,000 from Oct 19 on. In hours sampled from Oct 8 to Oct 18, 54
    to 74% of new accounts on `*.host.bsky.network` had handles from the Faker library, a
    first name and a word of lorem ipsum (`penelope_explicabo.bsky.social`); by 23:00 UTC on
    Oct 18 there were none. Without them Oct 18 had the same rate as Oct 19 and Nov 11. The
    rules here only catch scripts on independent hosts, so these are counted; the website
    shades the wave on sign-ups over time and stars what takes it in
    (`website/src/scripts/weather-signups.ts` SIGNUP_WAVES).
  - **Oct 30 to Nov 4: clear air.** `created_unlisted` fell from about 245,000 a day to 200
    or 300, and came back at 251,424 on Nov 5. Nearly all of it is one host, `pds.trump.com`
    (about 9,100 an hour in the hours sampled), which paused from about 20:00 UTC on Oct 29.

  The relay's own count of a host's accounts can be far off either way: on 2026-11-12
  nacg.club went from 5,850 to 20,019 overnight with nobody arriving in the log, and
  seiran-beta.org lists 5,115 accounts of its own (`listRepos`) where the relay counts 173,
  which is why its liveliest row has more active accounts than accounts.

  The sign-ups tile goes by the same rules (`created_scripted` on each day, and the hosts). A host
  only counts as new if it had 25 or fewer accounts when the station first saw it, or at
  least half its accounts arrived in the range. Checked on 2026-10-31 against the log from
  Oct 8 (a backfill dry run, and the functions run over a copy of the live tables):

  | host | relay's count, 30 days | people arriving | what else came |
  | --- | --- | --- | --- |
  | goodmkt.id | +11,017 | none counted | 13,451 in bulk; 1,206 more in uneven runs (on Oct 23 runs of 50 every five minutes on the dot) |
  | knot1.tangled.sh | +6,643 | 0 | 403 new git repositories; the rest were made before Oct 8, and the relay began counting them on Oct 28 |
  | pds.1095.me | +1,739 | none counted | 1,617 in bulk (`customerNNN` handles, about 78 a day) |
  | refpds.oyster.cafe | first seen with 1,062 | none counted | 1,062 in 45 minutes on Oct 26, then none |
  | haruhwa.com | first seen with 14,217 | 0 | accounts from January 2025: not new |
  | pds.wsocial.network | +4,329 | 4,893 | |
  | eurosky.social | +2,946 | 3,141 (748 moving in) | |

  The rules flagged nothing on the hosts people were plainly signing up to (eurosky.social,
  pds.wsocial.network, blacksky.app, 01.pds.objkt.network, pds.oso.social, tngl.sh).
  tdpl.io, a bridge from Lemmy, counts as people, as atproto.brid.gy does.

The log runs at about 190,000 operations a day (October 2026).

## Minute rows

About a minute and a quarter after a minute ends, the station sums the minute's
covered seconds and upserts it. It waits until the stream is 60 s past the minute,
because a backlog after a pause can still add records to it. The rows:

- `atmosphere_minute`: one row of raw counts, plus `seconds_covered`, plus the
  minute's active accounts (`dids`, `dids_bluesky`, `dids_elsewhere`)
- `atmosphere_minute_app`: one row per app outside Bluesky, with its `dids`
- `atmosphere_account_sketch` / `atmosphere_account_app_sketch`, period `minute`:
  the minute's sketches (Bluesky and elsewhere, and one per app), as bytea

[`src/rollup.js`](src/rollup.js) also merges each minute into its UTC hour, day and
month, in memory, and rewrites those rows every 5 minutes and when they end. Each
row's `through` is the last minute merged into it. After a restart, the first minute
of each period reloads that period's row, then merges the minute rows after its
`through`. So a restart loses nothing, and a retry never counts a minute twice.
pg_cron (`atmosphere-prune-sketches`, hourly at :17) keeps minute sketches for 26 hours
(the last hour's apps and diversity index are compared with the same hour yesterday)
and apps' hour sketches for 30 days. Everyone's hours, days and months stay.

A partly covered minute is written with its real `seconds_covered`. A minute with
no coverage isn't written. Failed writes wait in memory and are retried oldest
first, with backoff.

`state.json`, in the data folder, keeps the last minute written. On start, the
station resumes Jetstream from just before the next minute, at most
`MAX_REPLAY_SECONDS` (30 min) back. A restart or `kill -9` therefore replays the
minutes it would have lost and never rewrites one it already wrote. This was
tested on 2026-10-20: after a `kill -9` mid-minute, that minute was still written
with 60/60 seconds.

The data is in the Supabase project **atpota.to** (`zdzjtziydmwkxbzlkwxv`). The
migration is in [`supabase/atmosphere_weather_station.sql`](supabase/atmosphere_weather_station.sql),
applied 2026-10-20. Besides the two tables, it adds views `atmosphere_hour` and
`atmosphere_day` (security_invoker). Anyone can read; only the service role
writes (RLS). The later SQL is in [`sql/`](sql/): the almanac, the accounts tables
([`atmosphere_accounts.sql`](sql/atmosphere_accounts.sql)), what's kept for how long
([`atmosphere_retention.sql`](sql/atmosphere_retention.sql)) and the steady counts that
keep one app's bulk import out of the weather
([`atmosphere_steady.sql`](sql/atmosphere_steady.sql)), all applied. Two written on
2026-11-30 go on before the code that uses them merges:
[`atmosphere_normal_steady.sql`](sql/atmosphere_normal_steady.sql) (the almanac's last hour
against usual by steady counts, below) and [`atmosphere_forecast.sql`](sql/atmosphere_forecast.sql)
(the forecast's ledger, below).
[`sql/atmosphere_accounts_cleanup.sql`](sql/atmosphere_accounts_cleanup.sql) drops a
first try at the accounts tables that was never used. It has **not** been run yet:
the Supabase connector holds DROPs for confirmation. For any range:

```sql
-- the index and rates over a range: divide sums, never average per-minute numbers
select 100.0 * sum(elsewhere) / nullif(sum(creates), 0) as index,
       sum(posts)::numeric / sum(seconds_covered)      as posts_per_second
from atmosphere_minute where minute >= now() - interval '24 hours';
```

## Steady counts

One app can write millions of records in a minute (podping.at wrote 3.6 million at 00:59
UTC on 2026-10-17, against about 27,000 in a usual minute). That's in the counts, but it
isn't weather. So wherever the report says how busy the sky is against usual, it goes by
**steady** counts: no minute counts for more than 3 times its hour's median minute, by new
records a second. Live, an ordinary minute runs at most about 1.2 times its hour's median
(1.18 from 2026-10-20 to 21), so steady equals creates on an ordinary hour.

- `atmosphere_hour` and `atmosphere_day` have `steady` ([`atmosphere_steady.sql`](sql/atmosphere_steady.sql)):
  the busiest and quietest hours and days, the usual week, and the forecast
  (`/api/weather-forecast`) go by it.
- `atmosphere_normal()`, the almanac's last 60 minutes against the same 60 minutes on the
  days and weeks before, gives each window a `steady` too
  ([`atmosphere_normal_steady.sql`](sql/atmosphere_normal_steady.sql)). The last 60 minutes
  straddle two clock hours, so the cap there is 3 times the window's own median minute: a
  window is an hour's worth of minutes, and a burst shorter than half of it can't move its
  median. The website then compares by `steady` (and says so with `raw`, every record), so
  the page, Poe and the droplet's `unusual` weather post all go by it without changes of
  their own. Until it's applied, the comparison goes by every record, as before.

## The forecast's ledger

The weather report forecasts new records a second (steady) for each of the next 12 hours,
with a likely range and the chances of gusts and a storm (`website/server/weather-forecast.ts`).
On each request it checks itself by forecasting the last three days again, 1, 3, 6 and 12
hours ahead, against usual alone, the last hour carried forward and the same hour a week
before. That never kept what it actually said, so [`src/forecast-ledger.js`](src/forecast-ledger.js)
does: once an hour, `FORECAST_LEDGER_MINUTE` (20) minutes past, the station reads
`https://atpota.to/api/weather-forecast` and writes it to `atmosphere_forecast`
([`sql/atmosphere_forecast.sql`](sql/atmosphere_forecast.sql)), one row per hour forecast:
the hour it was made in, the target hour, the lead (hours between them), `p10`, `p50` and
`p90` (the likely range and the middle), the `gusts` and `storm` chances, and the model's
version string. It reads the public forecast rather than running the model itself, so the
model lives in one place.

- It only takes a forecast made this hour from this hour (the forecast starts from the hour
  going on once it's heard 10 minutes of it, and the CDN can hand out a copy from earlier),
  so a lead is always hours after the hour it was made in. Until then it asks again every 5
  minutes.
- Rows are keyed by (made hour, target) and written with ignore-duplicates: the first
  forecast of an hour stands, and a restart can't rewrite it.
- A failed read or write waits for the next tick. An hour it never gets is left out. A
  forecast still learning writes nothing.

`atmosphere_forecast_skill(since, model_version)` scores the ledger against what the station
heard, by lead: `error`, the median miss as a fraction of what came; `inside`, the share of
hours that landed in the likely range (about 0.8 when the range is as wide as it should be);
and for the storm and gust chances a Brier score and how often each happened. The forecast
reports it as `accuracy`, for its own model version over the last 14 days, once a lead has 12
hours scored; Poe's `read_weather` passes it on as the forecast's `trackRecord`.

```sql
select jsonb_pretty(atmosphere_forecast_skill(now() - interval '30 days', 'steady-1'));
```

## What's kept, and for how long

Everything kept is an exact sum, or a sketch that merges exactly. So keeping less
detail of old data never makes the report less accurate.
[`sql/atmosphere_retention.sql`](sql/atmosphere_retention.sql) has the details.

| Table | Kept | Size |
|---|---|---|
| `atmosphere_minute`: the whole firehose and its active accounts, each minute | forever | ~100 MB a year |
| `atmosphere_minute_app`: each app, each minute | 30 days | ~150 MB, flat |
| `atmosphere_hour_app`: each app, each hour | forever | ~80 MB a year |
| `atmosphere_day_app`: each app, each day | forever | small |
| `atmosphere_account_sketch`: everyone's active accounts | minutes 2 h; hours, days, months forever | ~50 MB a year |
| `atmosphere_account_app_sketch`: each app's | minutes 26 h, hours 30 days; days, months forever | ~25 MB a year |
| `atmosphere_hosts`: a census of the PDS hosts every 10 minutes | forever | ~5 MB a year |
| `atmosphere_host_day`: each active host, each day | forever | ~60 MB a year |
| `atmosphere_plc_day`: each day's identity changes, from the PLC log | forever | tiny |
| `atmosphere_host_arrival_day`: who arrived on each independent host, each day | forever | ~5 MB a year |
| `atmosphere_host_move_day`: which host each mover left for which, each day | forever | tiny |
| `atmosphere_host_kind`: which independent hosts are Tangled's knots, asked weekly | forever | tiny |
| `atmosphere_host_active_day`: each independent host's active accounts, a sketch a day | forever | ~150 MB a year |
| `atmosphere_forecast`: what the forecast said, the first of each hour, a row per hour forecast | forever | ~15 MB a year |

The per-app minute rows were the long tail, about 23k rows (5 MB) a day.
pg_cron re-sums each hour of them into `atmosphere_hour_app` every 10 minutes
(`atmosphere-hour-apps`, at :01, :11 …). Once a day, `atmosphere-prune-minute-apps`
(04:23 UTC) deletes the ones over 30 days old. It deletes only rows whose hour is in
`atmosphere_hour_app` with the same total; anything else stays, to be looked at.

## Replaying and backfilling

`src/replay.js` recounts minutes from Jetstream's own history and rewrites them. Use
it to repair minutes a glitch got into, or to fill a gap. It counts exactly as the
live station does, and only rewrites a minute it heard whole (60/60 s), so it can't
overwrite a good minute with part of one. Run it with `--dry-run` first: that prints
each minute's counts and writes nothing.

```bash
cd /root/atpotato-weather && /opt/node22/bin/node --env-file=.env \
  /root/atpota-live/atmosphere/src/replay.js --from 2026-10-20T17:36Z --to 2026-10-20T17:40Z --dry-run
```

It rewrites a minute's row and all its app rows, then re-sums the hourly and daily
roll-ups (`atmosphere_hour_app`, `atmosphere_day_app`) from `--from` on. It's safe while the live station runs:
`--to` must be at least 3 minutes ago, and the station never goes back to a minute
it has written. It takes up to 48 hours a run, and reads about 6 minutes of history
in 30 s. Bluesky's hosts hang up on a long replay (on 2026-10-21, after about 95 s
and 300 MB); it says `jetstream hung up at …; picking it back up` and carries on from
there, counting nothing twice. It writes only once the whole window is read.

**How far back.** Jetstream keeps a lookback of about a day and a half on Bluesky's
hosts. Minutes before it come back partial, are listed, and are left alone.

**Older history** comes from Jetstream v2's archive, with `src/archive.js` (next
section).

**The repair on 2026-10-20.** 17:37 and 17:38 were recounted from jetstream2
(26,985 and 27,311 records, against 15,774 and 38,531 by `time_us`) and upserted.
Three stale app rows from before the recount are still under 17:38:
blacksky.community, tngl.sh and mycrab.space, 7 records that belong to 17:37. To
clear them, run `replay.js --from 2026-10-20T17:37Z --to 2026-10-20T17:39Z` here,
while those minutes are still inside Jetstream's lookback (before about
2026-10-22T05:00Z).

## Backfilling from the archive

`src/archive.js` fills minutes from Jetstream v2's archive
(<https://bsky.network/docs/jetstream-replay>): history older than the day and a
half `replay.js` can reach. It counts with the same code as the station and
`replay.js`, active accounts included, and writes the same rows an hour at a time,
so the website can't tell the difference except in one way, below.

**What the archive holds.** On 2026-10-20, Bluesky's us-east instance listed 7,542
segments, about 2 TB. Almost all of that (about 1.9 TB, 2026-10-02 to 2026-10-06
13:37Z) is a one-time crawl of every repo: records that already existed, stamped when
they were crawled. That's no history of activity, so `archive.js` refuses any range
that reaches into it. Since then the archive is the live stream, about 3.5 GB a day.
So the earliest it can fill is **2026-10-06 14:00Z**; before that, nothing official
has the history.

**Why archive minutes run a little low.** The server periodically rewrites older
segments to remove records that were deleted since (a like taken back, a post
deleted, a whole account deleted). As far as the archive knows, those were never
made, so a minute's creates come out a few percent below what the station would have
counted. For that reason `archive.js` leaves alone any minute that already has a row
(the station's own minutes are exact) unless you pass `--overwrite`. That also makes
a run that stopped safe to start again.

**Cost.** The API key is free. Downloads count against the key's byte allowance, which
Bluesky doesn't publish ([their rules](https://bsky.network/docs/jetstream-replay)). When
it runs out, the server answers 429 with a `Retry-After`; the SDK waits that long
(`archive.js` lifts its 30 s cap to 15 minutes) and resumes from its byte offset, so a
small allowance makes a run slower, not broken. It says when it's waiting.

**Once, on the droplet:**

1. Make a key at <https://bsky.network/account> and add it to `.env` as
   `JETSTREAM_API_KEY` (this reads it without echoing it, or putting it in the
   shell's history):

   ```bash
   cd /root/atpotato-weather && read -rsp 'paste the key: ' KEY && echo && printf 'JETSTREAM_API_KEY=%s\n' "$KEY" >> .env && unset KEY
   ```

2. Install the official SDK (`@bsky/jetstream`), pinned by `archive-sdk/`'s lockfile.
   It lives outside the release because deploys copy code only; the station itself
   has no dependencies:

   ```bash
   mkdir -p /root/atpotato-weather/jetstream-sdk && cp /root/atpota-live/atmosphere/archive-sdk/package*.json /root/atpotato-weather/jetstream-sdk/ \
     && (cd /root/atpotato-weather/jetstream-sdk && PATH=/opt/node22/bin:$PATH npm ci --ignore-scripts)
   ```

**Running it.** Do a dry run of one hour the station already has first, and compare
it with what the station wrote: that shows how far below the archive runs. It prints
one line an hour and writes nothing:

```bash
cd /root/atpotato-weather && nice -n 10 /opt/node22/bin/node --env-file=.env \
  /root/atpota-live/atmosphere/src/archive.js --from 2026-10-20T17:00Z --to 2026-10-20T18:00Z --dry-run
```

Then the real run, in `tmux` or `screen` since it takes hours (14 days is about
50 GB). It's safe while the station runs:

```bash
cd /root/atpotato-weather && nice -n 10 /opt/node22/bin/node --env-file=.env \
  /root/atpota-live/atmosphere/src/archive.js --from 2026-10-06T14:00Z --to 2026-10-20T16:50Z
```

It takes up to 31 days in one run, re-sums each UTC day's app roll-ups
(`atmosphere_hour_app`, `atmosphere_day_app`) as it finishes it, and ends with a summary: minutes written,
minutes left alone because they already existed, and any it didn't hear whole. If it
stops, run it again with `--from` at 00:00Z of the last day it printed, so that day's
account sketch comes out whole.

**Active accounts.** Archive minutes carry their `dids` counts like the station's.
For the trends it also writes hour and day sketches (`atmosphere_account_sketch`,
`atmosphere_account_app_sketch`), but only for an hour or day wholly inside
`--from`..`--to` that has no row yet: the station keeps rewriting today's and this
month's from memory, so the backfill never touches those, nor any the station wrote.
So with the run above, every hour from Oct 6 14:00 to Oct 20 16:00 and the days
Oct 7 to 19 get sketches; Oct 6 (a partial day), Oct 20 and October as a month count
only what the station heard.

**What it adds to Supabase.** For the 14 days above: about 20,000 minute rows
(6 MB, kept), about 320,000 minute app rows (75–80 MB, trimmed after 30 days once
their hours are in `atmosphere_hour_app`, as the station's are), the hour and day app
roll-ups, and a few MB of sketches. No schema changes. Everything before
2026-10-20T16:50Z came from the archive, so it can be taken out by time if ever
needed.

`--host` picks another v2 instance (default `https://jetstream.us-east.bsky.network`),
and `JETSTREAM_SDK_DIR` another SDK folder.

### Backfilling who was active on each host

`src/backfill-host-activity.js` fills `atmosphere_host_active_day` for the days before
the station counted it ("Who's active on each host", above), from the same archive with
the same key and SDK: every commit in a UTC day, looked up in the station's directory of
where accounts live, into the same per-host sketches. Wait until the station has saved
its directory (`host-directory.json` in the data folder, 10 to 30 minutes after it
starts, and `host directory read` in its log); without one the script reads every host
itself first.

A dry run of one day prints the day's line (active accounts on independent hosts, how
many hosts, the busiest three) and writes nothing:

```bash
cd /root/atpotato-weather && nice -n 10 /opt/node22/bin/node --env-file=.env \
  /root/atpota-live/atmosphere/src/backfill-host-activity.js --from 2026-10-21 --to 2026-10-21 --dry-run
```

Then every day the archive has as live stream, up to today, in `tmux` (about 3.5 GB
to download and a few minutes to read per day):

```bash
cd /root/atpotato-weather && nice -n 10 /opt/node22/bin/node --env-file=.env \
  /root/atpota-live/atmosphere/src/backfill-host-activity.js --from 2026-10-07 --to 2026-10-22
```

Today goes as far as the archive does (its last sealed segment, usually within the hour),
which covers the morning before the station started counting; the station merges what's
in Supabase before each of its writes, so the two add up. With today in the range, the
run ends by writing today once more after the station's next census (11 minutes), in case
the two writes crossed. Each day is merged with whatever rows it already has, so a
stopped run can be started again as it was, and a day run twice comes out the same. A
short dense stretch in the archive (on 2026-10-22, segment #7571: 3½ minutes at 12,800
events a second, a re-crawl or a flushed backlog) is left out rather than counted, since
crawled records would make accounts look active that weren't; the run says so. A long
one, like the crawl the archive began with, still refuses the range. It goes by where accounts live now: an
account that moved between hosts in the window counts for the one it's on now, and one
that has since left independent hosts isn't counted. That's a few hundred accounts
against tens of thousands active (`atmosphere_plc_day` has the moves).

It steps aside for the live station: every 30 s it asks the station's `/healthz`
(`STATION_HEALTH_URL`, default `http://127.0.0.1:8790/healthz`), and when the station has
fallen behind it stops reading, which closes its download, waits until the station has
been healthy for 2 minutes, and picks up a segment before where it stopped. Where no
station answers (a laptop) it just reads. To stop it, Ctrl-C; never `kill -STOP` (above,
"When the whole machine's network is slow").

## Config

`/root/atpotato-weather/.env` on the droplet, mode 600. Start from
[`.env.example`](.env.example).

| Var | What |
|---|---|
| `WEATHER_SECRET` | shared with Vercel as `ATMOSPHERE_STATION_SECRET`; at least 32 chars |
| `PORT` | the localhost port, 8790 |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | the atpota.to project. Without both, the writer is off and `/v1/now` still works |
| `JETSTREAM_URLS` | comma-separated; defaults to the two above |
| `MAX_REPLAY_SECONDS` | how far back a cursor may reach (1800) |
| `RELAY_URL` | whose list of PDS hosts to count (`https://relay1.us-east.bsky.network`) |
| `EXTRA_RELAYS` | other relays whose host lists the registry keeps too, comma-separated https URLs (none) |
| `STATE_FILE`, `LOG_LEVEL` | `state.json`, `info` |
| `HOST_DIRECTORY_FILE` | where accounts live, by a hash of their DID (`host-directory.json` beside the state file) |
| `FORECAST_LEDGER` | `on` (the default, with Supabase) or `off`: the forecast's ledger |
| `FORECAST_URL` | the forecast it records (`https://atpota.to/api/weather-forecast`) |
| `FORECAST_LEDGER_MINUTE` | how many minutes past each hour it starts asking (20; 0 to 59) |

## Running it

```bash
npm test                                         # node:test, 127 tests, about a second, no network
/root/atpota-live/deploy.sh atmosphere           # what a merge to main runs (via GitHub Actions)
systemctl status atpotato-weather
journalctl -u atpotato-weather -f -o cat         # one JSON line per event; "stats" every minute
journalctl -u atpotato-weather -o cat | grep 'minute written' | tail
```

A restart costs nothing. On start the station replays from Jetstream: the minutes
after the last one written, and at least the last 65 s, so `/v1/now` is complete
again within seconds. The unit is
[`atpotato-weather.service`](atpotato-weather.service), capped at MemoryMax=256M
and CPUQuota=50%. Measured on 2026-10-20: ~7% of one core and 30–70 MB.

**Falling behind.** A replay only helps if it runs faster than the live stream. With
the unit's half a core it can do about 7× on a quiet box, so even 30 minutes of
replay is back in about 5. On a busy box it may not keep up: on 2026-10-21, with the
archive backfill running alongside, it replayed at a fifth of real time, fell further
behind every second, and `/v1/now` had nothing to give for over an hour. So once the
stream is more than a minute behind, `src/jetstream.js` times how fast it's catching
up, and if it won't be back within 5 minutes it gives the replay up and reconnects at
the live tail. The live reading comes back at once; the minutes it skipped aren't
written (or are written partly covered), and it logs them:

```bash
journalctl -u atpotato-weather -o cat | grep 'skipping to the live tail'   # gapFrom, gapTo
```

The station fills them in itself (below), or fill them with `src/replay.js` (above)
while they're inside Jetstream's lookback.

**Filling in what it missed.** `src/repair.js`: every 10 minutes, once the station has
been healthy for 5, it looks for minutes in the last 30 hours with no row or a short
one, and replays the oldest run of them, two hours at most at a time, with `replay.js`
as a child process in a systemd scope of its own (outside the unit's MemoryMax and
CPUQuota, niced, 320 MB at most). If the station falls behind meanwhile, it stops the
replay with SIGTERM and tries again in 30 minutes; a minute that comes back short twice
is past Jetstream's lookback and is left alone. `healthz` and the reading say how many
minutes are still `missing`, how many are `lost`, and what it's `repairing`; so does the
weather page, in the line under its title. In the log:

```bash
journalctl -u atpotato-weather -o cat | grep -E 'repair(ing|ed) missed minutes|repair (stopped|failed)'
```

**When the whole machine's network is slow.** On 2026-10-22, from 20:21 UTC, every
connection on the droplet crawled (16 KB/s to Cloudflare) while ping stayed perfect: the
backfill below had been paused with `kill -STOP`, its download held 4 MB nothing would
read, and the kernel's TCP memory (`grep TCP /proc/net/sockstat`, `mem` against the
third number of `/proc/sys/net/ipv4/tcp_mem`, in pages) was over its limit, which
squeezes every socket. Killing it fixed it at once. Never pause a downloading process
with `-STOP`; stop it and run it again. The droplet now has more room for it:

```bash
echo 'net.ipv4.tcp_mem = 65536 98304 131072' > /etc/sysctl.d/90-tcp-mem.conf && sysctl --system
```

## Files

```
src/atmosphere.js  counting rules (copy of the reference) + mergeTally
src/accounts.js    who counts as an active account, per-second lists, the reading's `accounts`
src/hll.js         HyperLogLog sketches: hashing, merging, counting, bytes
src/station.js     per-second buckets, coverage, rolling window, minute sums
src/jetstream.js   the connection: cursor, replay dedupe, fallback, backoff, stall and catch-up watchdogs
src/clock.js       when a record was made: its rev, within limits, else time_us
src/writer.js      minute rows, Supabase upserts, retries
src/rollup.js      accounts by hour, day and month: merged in memory, written every 5 minutes
src/supabase.js    PostgREST upserts and paged reads
src/replay.js      recount and rewrite minutes from Jetstream's history (repairs, gaps)
src/archive.js     backfill minutes from Jetstream v2's archive (older history)
src/hosts.js       the PDS hosts, from the relay's list every 10 minutes, and their rows
src/registry.js    every host ever seen, into atmosphere_host_registry, and other relays' lists
src/plc.js         reading the PLC directory's log of identity changes
src/plc-watch.js   today's identity changes from that log, live, into atmosphere_plc_day (and who arrived where, and who left which host for which)
src/knots.js       which hosts are Tangled's knots (git servers, not counted), into atmosphere_host_kind
src/host-activity.js  who's active on each independent host, a sketch a day, into atmosphere_host_active_day
src/backfill-host-activity.js  the same, for days before the station counted, from the archive
src/backfill-hosts.js  the hosts' days before the station kept them, estimated from that log
src/repair.js      fills in the minutes the station missed, from Jetstream's lookback, once it's healthy
src/forecast-ledger.js  what the weather report's forecast said, once an hour, into atmosphere_forecast
src/server.js      /v1/now and /healthz
src/state.js       last minute written; where to resume after a restart
src/index.js       wiring, timers, stats line
supabase/          the migration as applied
sql/               the later ones (almanac, accounts, steady counts, the forecast's ledger)
```
