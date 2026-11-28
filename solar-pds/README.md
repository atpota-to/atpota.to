# solar pds

> **Planning only.** Nothing here is built yet. This is the feasibility study
> for a new experiment: our own lightweight, single-user PDS, running on
> sunlight in a small box we could keep, give as a gift, or one day sell.
> Working name: **sunchoke**, the sunflower that grows a tuber.

Open [`plan.html`](plan.html) in a browser for the same plan as a page, with a
battery simulator: pick a board, panel, battery, season and weather, and see
how often the box would nap over four simulated weeks.

Sunchoke's bigger, louder sibling is
[the woke gay data center](woke-gay-data-center.md), a brainstorm for a rainbow
home or community server with a small app store. It uses the same power states
and front door, and sunchoke is its first app.

## the short answer

A solar PDS works. Making it nap cleanly is the real project.

A Raspberry Pi Zero 2 W running a single-user PDS needs roughly 18–23 Wh a day.
A 10–20 W panel and a ~75 Wh LiFePO4 battery keep it awake most of the year in
temperate places, and atproto copes well with a PDS that sleeps through the dark
weeks: your posts stay visible and relays catch up when it wakes. Most of the
work is in the custom PDS (sync and OAuth) and in getting the shutdowns and
wake-ups right.

| number | what it means |
| --- | --- |
| ≈0.6 W | Pi Zero 2 W idle on Wi-Fi, measured at 5 V |
| 18–23 Wh | a day at the battery, with converter losses |
| 10–20 W | panel for most of the year; ~45 W for a northern winter |
| 3+ days | on a ~75 Wh battery with no sun at all |

Sizing rule of thumb: panel watts ≈ daily Wh ÷ (worst-month peak-sun hours ×
0.75), then about 1.5× for grey spells. Look up your own sun hours in
[PVWatts](https://pvwatts.nrel.gov/) or [PVGIS](https://re.jrc.ec.europa.eu/pvg_tools/en/).
The simulator uses the same 75% end-to-end efficiency and 20 mW while asleep.

## the network barely notices a sleeping pds

The AppView, relays and other people's repos hold most of what your followers
see. While the box sleeps, only *you* lose something: you can't write. Relays
drop the connection, and when the box wakes it calls `requestCrawl` so they
reconnect and replay from their cursor. Nothing is lost, because a single-user
PDS can keep its whole event log.

The [account spec](https://atproto.com/specs/account) says services should
leave an account's status unchanged while its PDS is temporarily unreachable,
"at least for some time period". What counts as too long is up to each service,
so a box that sleeps for weeks is the one case to test properly.

| while the box naps | what happens |
| --- | --- |
| your existing posts | **works**: already indexed by the AppView |
| likes, replies and follows from others | **works**: those records live in their repos |
| your handle | **works**, if it's a DNS TXT record or served by the always-on front door |
| images in your posts | **mostly**: served from the AppView's CDN; old, rarely seen images can fail unless the front door caches them |
| relays and the firehose | **waits**: disconnect, may mark the host offline; reconnect after `requestCrawl` |
| posting, liking, editing your profile | **fails**: every write is signed inside the box |
| signing in, DMs | **fails**: sessions and chat are routed through your PDS |

## what goes in the box, and the one thing that can't

A home network won't accept connections from the internet (no port forwarding,
often CGNAT), and the PDS hostname has to keep answering even while the box is
asleep. So the box dials out to a small, always-on front door. The front door
doesn't need to be trusted with anything important: repo data is signed, so it
can serve cached copies, and the signing key never leaves the box.

```
 in the box, on sunlight                 always on, tiny              the network
 ───────────────────────                 ───────────────              ───────────
 solar panel (10–20 W)
   │
 MPPT charger (no charging below 0 °C)
   │
 LiFePO4 battery (~75 Wh)
   │
 supervisor microcontroller              front door                   relays
 (fuel gauge, real-time clock,     ◄──►  HTTPS for the PDS host,  ◄─► Bluesky AppView
  e-ink screen, Pi power switch)  tunnel handle resolution,           PLC directory
   │                               out   cache of signed public       apps (Bluesky,
 Pi Zero 2 W running sunchoke            data, the "napping" reply     anisota, atpota.to)
 (one binary, one SQLite file,
  blobs on disk, tunnel client)
```

- **DIY front door:** Cloudflare Tunnel.
- **Product front door:** our own Worker, which also keeps each box's last
  status reading so it's visible while the box sleeps.

## five power states, with a gap between sleeping and waking

The board must never boot at dawn, run out of battery and crash, then boot
again. Repeated crashes wear out the SD card, and relays treat a host that keeps
dropping as unreliable. A wide gap between the sleep and wake thresholds, plus a
minimum time asleep, stops that.

| state | when | what happens |
| --- | --- | --- |
| awake | above 35% | everything on; nightly off-box backup runs only here |
| thrifty | 35% to 15% | one CPU core at low clock, Wi-Fi power save, backups and big exports deferred, e-ink refreshed hourly |
| winding down | at 15% | new writes get 503 with Retry-After; requests in progress finish, SQLite checkpoints, the front door is told "napping", the Pi halts, power is cut |
| asleep | tens of milliwatts | only the supervisor, the clock and the e-ink screen ("napping at 12%, back when the sun is") stay on |
| waking | 45% and charging, asleep at least 30 min | runs the wake checklist before it accepts a single write |

### wake checklist

1. The supervisor sees the battery above the wake threshold with the panel
   producing, and powers the Pi.
2. Clock check: real-time clock first, then NTP. Writes stay closed until the
   time is trusted, because each commit's revision is a timestamp that must only
   go up.
3. Quick SQLite integrity check and WAL replay.
4. Tunnel up, and reads are served again.
5. `requestCrawl` to every relay we care about (Bluesky's and the community
   ones). They reconnect and replay from their cursors.
6. Writes open, the status endpoint flips to awake, and the e-ink screen redraws.

## writing our own pds

### why custom, honestly

On the same Pi Zero, a leaner server barely changes the watts. With one user it
is idle almost all the time, so the board and Wi-Fi set the power draw, not the
code.

What a custom build does give us:

- small enough memory use for cheaper, lower-power boards
- power awareness built in (closing writes, clean naps, crawl requests on wake,
  a clock guard)
- one static binary and one SQLite file, so backups and updates are simple
- a route to the ESP32 moonshot, where nothing that exists today would fit

Suggested stack: Rust, single-user only, SQLite, existing crates for CBOR, CIDs
and crypto, and Bluesky's interop test vectors for the MST. Run
[Cocoon](https://github.com/haileyok/cocoon) (Go, SQLite) on the same hardware
first as the yardstick.

### what a single-user server has to do

Leaving things out makes this much smaller than the reference PDS. There's no
sign-up flow, invite codes, email, rate limiting or moderation queue, because
the owner is the only user and admin happens over a CLI.

The biggest saving is the proxy. Nearly everything the Bluesky app does
(timelines, notifications, search) is an `app.bsky.*` call that the PDS signs
and forwards to the AppView, so we don't have to build any of it.

The two parts that take real effort: **sync**, because relays now verify every
commit under Sync 1.1 (`prevData`, blocks that let them invert each operation),
and **OAuth**, which is a full authorization server with PAR, PKCE, DPoP,
consent screens, granular scopes and permission sets fetched from lexicons.

| part | what's in it | unlocks | phase | size |
| --- | --- | --- | --- | --- |
| repo core | MST, DRISL-CBOR, CIDs, CAR export, signed commits | everything else | 1 | large |
| records | `repo.createRecord`, `putRecord`, `deleteRecord`, `applyWrites`, `getRecord`, `listRecords`, `uploadBlob` | posting | 1 | medium |
| sync and firehose | `sync.getRepo`, `getBlob`, `getLatestCommit`, `getRepoStatus`, `subscribeRepos` with Sync 1.1 commits, `#identity`, `#account`, `#sync` | relays and the AppView see you | 1 | large; the interop bugs live here |
| sessions | `createSession`, refresh, app passwords, `getServiceAuth` | clients with password login, video upload, feeds | 1 | small |
| proxy and preferences | forward to the service named in `atproto-proxy` with a service-auth token; `actor.getPreferences` / `putPreferences` | the whole Bluesky app | 1 | small, does a lot |
| identity | did:plc operations, handle checks, recommended credentials | owning and moving your identity | 1 | medium |
| migration | `importRepo`, `listMissingBlobs`, `checkAccountStatus`, activate and deactivate | moving a real account onto the box, and off it | 2 | medium |
| solar awareness | write gating, wake checklist, crawl requests, status endpoint, the napping reply | the point of the project | 2 | medium |
| OAuth server | PAR, PKCE, DPoP, client metadata, consent screen, scopes, permission sets | OAuth-only apps, atpota.to included | 3 | largest single piece |

## hardware: a pi zero 2 w for v1, an esp32 for the dare

| board | draw | memory | verdict |
| --- | --- | --- | --- |
| Raspberry Pi Zero 2 W | 0.6 W idle at 5 V (measured); 0.75–0.95 W at the battery (est.) | 512 MB | **v1**: cheap Linux with Wi-Fi, lots of power boards made for it |
| ESP32-S3 with PSRAM and microSD | roughly 0.2–0.4 W with Wi-Fi connected (est.; measure it) | 8 MB PSRAM | **moonshot**: about a third of the energy, so about a third of the panel. Needs the PDS written for it, with HTTPS handled at the front door |
| Milk-V Duo, Luckfox Pico | possibly under 1 W; no trustworthy measurements found | 64–256 MB | **measure**: tiny Linux boards, worth a bench test |
| Raspberry Pi 4 | about 3 W | 1–8 GB | **no**: needs four times the panel. Fine as a dev box on mains power |
| Low-tech Magazine's solar site (Olimex A20) | 1.97 W average including losses, over a year | 1 GB | **precedent**: 95–98% uptime most of the year on a 50 W panel in Barcelona |

### power boards to prototype with

- **LiFePO4wered/Pi+** is built around a LiFePO4 cell, with separate
  programmable boot, shutdown and hard-off voltages. It boots itself after a
  low-voltage shutdown, and its charger holds the input near a 4.65 V set point,
  which suits a small panel.
- **Witty Pi 4 L3V7** adds a real-time clock and scheduled on/off, with
  low-voltage and recovery thresholds. Users report boot loops when the two
  thresholds are set too close together, and one report of it hanging after
  hours in standby, so long naps need a proper test.

### for a product

A custom board: MPPT charger, fuel gauge and a small microcontroller (RP2040 or
ESP32-C3) that owns the clock, the e-ink screen and the Pi's power switch. It
can also run on its own as a status beacon while the Pi sleeps. Storage: a
high-endurance microSD with a read-only root filesystem, so only the data
partition is ever written.

## the things most likely to bite

- **The clock is part of the protocol.** Commit revisions are timestamps that
  must keep going up, and services ignore ones from the future. A Pi Zero has no
  clock battery, so it has to get the time from a real-time clock or NTP before
  it takes any writes.
- **Dawn is the dangerous hour.** A weak morning sun can boot the board and then
  fail to keep it running. Use the wide threshold gap, a minimum time asleep,
  and only wake while the panel is actually charging.
- **Relays forget hosts that go quiet.** One relay operator notes that their
  relay marks a host offline after a few minutes of failed connections and
  waits for `requestCrawl`; another reruns crawl requests every four hours
  because hosts drift away. Send it on every wake, to every relay.
- **SD cards die from sudden power loss.** The battery gives every shutdown time
  to finish cleanly. Add SQLite WAL with full sync, a read-only root and a
  nightly off-box copy of the CAR and blobs, made while the battery is high.
- **Whoever takes the box takes its key.** The box holds only the signing key.
  The owner keeps a PLC rotation key away from the box (in a gift, a printed
  recovery card), so a lost or broken box never means a lost identity.
- **Batteries hate heat and frost.** Lithium cells shouldn't charge below 0 °C,
  and a sealed box on a sunny windowsill gets hot. Keep the battery out of
  direct sun, and leave an air gap under a panel on the lid.
- **Sync 1.1 is strict.** Relays check that each commit's operations invert
  cleanly onto the previous state. One bug in the MST or the blocks we send and
  our events get dropped, so test against the real relay early.
- **OAuth keeps moving.** Granular scopes and permission sets are recent and
  still settling. atproto plans to phase out app passwords over time, so an auth
  server is needed eventually, and a product needs over-the-air updates to keep
  up.

## roadmap: measure first, then build

Effort figures are rough guesses for one experienced developer.

| phase | what | done when | effort |
| --- | --- | --- | --- |
| 0. measure | Pi Zero 2 W, a power board, a USB meter and Cocoon with a throwaway account | a week of real Wh per day logged, and relays pick the box back up after the power is pulled | a weekend or two |
| 1. sunchoke core | repo, sync, firehose, sessions, proxy, preferences, identity | a test account posts from the Bluesky app and the post appears through the relay | about 6–10 focused weeks |
| 2. the solar part | power states, wake checklist, write gating, front door with cache and napping reply, e-ink screen, status endpoint, migration | a week on a windowsill | about 2–4 weeks |
| 3. OAuth | the authorization server | signing in to atpota.to, anisota and other OAuth-only apps | about 4–6 weeks |
| 4. the box | enclosure, custom power board, Wi-Fi setup over a captive portal, recovery card, over-the-air updates, moving an account in and out | a box someone else can set up | open-ended |
| moonshot | port the core to an ESP32-S3 (hardware SHA-256, P-256 signing in mbedTLS, SQLite on microSD), with the front door handling HTTPS | a PDS on a microcontroller | a research project |

## if we sell it, or give it away

- **Certification.** A box with a radio and a lithium battery needs FCC and
  CE/UKCA paperwork, and the battery needs a UN38.3 test summary to ship.
  Building on pre-certified modules helps a lot. Giving a handful away as gifts
  avoids most of this.
- **The front door costs money every month.** DIY owners can bring their own
  Cloudflare account. For a product, it means a small subscription or a bundled
  lifetime fee.
- **We'd be hosting someone's identity.** That means support, plus a clear exit:
  the rotation key is theirs, and moving to another PDS is a standard migration.
- **A gift should work on day one.** Ship it with a handle ready to go (a
  front-door subdomain, or their own domain), Wi-Fi setup from a phone, and a
  screen that shows the sun coming in.
- **It fits atpota.to.** Each box's public status (battery, sun, awake or
  napping) could show up on `/weather` as a small solar fleet, with the front
  door keeping the last reading while a box sleeps.

## sources

- [atproto Sync spec](https://atproto.com/specs/sync) and [Event Stream spec](https://atproto.com/specs/event-stream)
- [Account hosting spec](https://atproto.com/specs/account) (status during PDS outages)
- [Relay updates for Sync v1.1](https://atproto.com/blog/relay-updates-sync-v1-1), [Bluesky relay docs](https://bsky.network/docs/relay)
- [atproto OAuth spec](https://atproto.com/specs/oauth), [permission sets](https://atproto.com/guides/permission-sets), [OAuth roadmap](https://atproto.com/blog/oauth-atproto)
- [Self-hosting guide](https://atproto.com/guides/self-hosting)
- [Cocoon](https://github.com/haileyok/cocoon) (Go, SQLite), [Tranquil PDS](https://tangled.org/tranquil.farm/tranquil-pds) (Rust), [pds.js](https://tangled.org/chadtmiller.com/pds.js) and [Cirrus](https://github.com/ascorbic/cirrus) (single-user, on Workers)
- [relay.waow.tech architecture notes](https://forge.blacksky.community/zzstoatzz.io/relay/tree/main/docs/architecture.md), [zlay offline-host handling](https://forge.blacksky.community/zzstoatzz.io/zlay/commit/5d3a7b54aba8256a900e71421e12b362a47712a8)
- [CNX Software: Pi Zero 2 W power](https://www.cnx-software.com/2021/12/09/raspberry-pi-zero-2-w-power-consumption/), [Jeff Geerling: Zero 2 W cores](https://www.jeffgeerling.com/blog/2021/disabling-cores-reduce-pi-zero-2-ws-power-consumption-half/)
- [Low-tech Magazine: the solar website](https://solar.lowtechmagazine.com/about/the-solar-website/), [how sustainable is it](https://solar.lowtechmagazine.com/2020/01/how-sustainable-is-a-solar-powered-website/)
- [LiFePO4wered/Pi](https://hackaday.io/project/9461-lifepo4weredpi), [Pi+ power design](https://hackaday.io/project/20909/log/76995-power-supplies-final-pcb-design)
- [Witty Pi 4 L3V7 manual](https://www.uugear.com/doc/WittyPi4L3V7_UserManual.pdf), [low-voltage shutdown thread](https://www.uugear.com/forums/technial-support-discussion/witty-pi-4-low-voltage-shutdown/)
- [ESP32-S3 Wi-Fi low-power modes](https://docs.espressif.com/projects/esp-idf/en/v5.5/esp32s3/api-guides/low-power-mode/low-power-mode-wifi.html)
