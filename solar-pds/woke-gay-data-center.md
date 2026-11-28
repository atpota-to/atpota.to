# the woke gay data center

> **Brainstorm only.** Nothing here is built yet. This is a first pass at an art
> project that sits next to [sunchoke](README.md): a tiny, rainbow,
> sometimes-solar data center you keep at home or share with your community, with
> a little app store of small things it can do.

## the bit, and the idea under it

Data centers are a fight right now. Towns turn up to meetings about power bills,
water, noise, land and AI, and anything with a rainbow on it gets called woke.
The Woke Gay Data Center takes both arguments and builds the smallest, friendliest
version possible. It's owned by the people it serves, it runs on its own sun if
you want it to, it uses no water, makes no noise, and it's very obviously gay.

It's a joke you can plug in. The sincere point under the joke: compute doesn't
have to be a warehouse three states away. A little of it can live on a shelf in
your kitchen or behind the bar at your local, owned by you, doing small useful
things for the people nearby.

## how it fits with sunchoke

Sunchoke is one PDS on a Pi Zero 2 W, sized for a windowsill. The data center
is its bigger sibling: a box that runs many small apps, with sunchoke as the
first one.

| | sunchoke | the woke gay data center |
| --- | --- | --- |
| what it is | your Bluesky account in a box | a small home or community server with an app store |
| computer | Pi Zero 2 W | Pi 5, or a few of them in a mini rack |
| power | windowsill panel, ~75 Wh battery | wall power, or a real 100 W+ panel |
| tone | a gift, quietly clever | an art project, loudly rainbow |

They share most of the hard parts, so building one helps build the other:

- **the front door**: the same always-on tunnel and cache, so public apps answer
  while the box naps
- **the power states**: sunchoke's awake / thrifty / winding down / asleep /
  waking, plus one new state, golden hour (below)
- **the supervisor**: the microcontroller that owns the clock, the e-ink screen
  and the power switch
- **one status record** for both, so a sunchoke and a data center show up side
  by side on `/weather` as one solar fleet

## three sizes

| size | what it is | computer | where it lives |
| --- | --- | --- | --- |
| **sunchoke** | one PDS, nothing else | Pi Zero 2 W | a windowsill |
| **home** | a rainbow box that runs a handful of apps for one household | Pi 5 (8 GB) with an NVMe SSD | a shelf, on the wall socket or a balcony panel |
| **community center** | a 10-inch mini rack with 3–4 nodes, public Wi-Fi and a front panel | 3–4 Pi 5s, a small switch, a Wi-Fi access point | a library, community garden, queer bar, mutual-aid space |

The community center is the one that looks like a real data center, so it's the
one in the photos.

### power, roughly

Same sizing rule as sunchoke: panel watts ≈ daily Wh ÷ (worst-month peak-sun
hours × 0.75), then about 1.5× for grey spells. These are estimates until phase 0
measures them.

| size | draw at the board (est.) | a day at the battery | panel, most of the year | panel, northern winter | battery for ~3 sunless days |
| --- | --- | --- | --- | --- | --- |
| sunchoke | ≈0.6 W idle (measured) | 18–23 Wh | 10–20 W | ~45 W | ~75 Wh |
| home | 4–6 W | 110–170 Wh | ~100 W | 150–230 W | 12 V, 40–50 Ah LiFePO4 (≈500–640 Wh) |
| community center | 15–25 W | 420–700 Wh | 300–500 W | more than a roof wants | 1.3–2 kWh |

- On mains, any of these costs pocket change a year to run.
- An N100 mini PC idles at roughly 6–10 W, so it's a fine mains choice for the
  home size, but not the solar one.
- The community center on full solar is a real installation, with a proper
  charge controller, fusing and a battery with its own BMS. That makes it a
  partner-venue project, not a kit.

## the app store

### compute follows the sun

Every app declares an **appetite**, and the box runs what the sun can afford.

| appetite | examples | runs when |
| --- | --- | --- |
| **sip** | the PDS, Pi-hole, the status record | always, down to thrifty |
| **snack** | the offline library, file drop, a feed generator | awake |
| **feast** | the tiny AI, backups, thumbnails, big syncs | golden hour |

**Golden hour** is the new power state: the battery is full and the panel is
still producing. That's sun that would otherwise go to waste, so the box spends
it on the heavy things. On wall power, every hour is golden hour.

### the store is a lexicon

No central store to run. A developer publishes an app as a record in their own
repo, and boxes read those records from the network, the same way the garden
reads its records off Jetstream.

```json
{
  "$type": "to.atpota.wgdc.app",
  "name": "pi-hole",
  "tagline": "blocks ads for the whole house",
  "compose": { "$type": "blob", "mimeType": "application/yaml", "...": "..." },
  "arch": ["arm64", "amd64"],
  "appetite": "sip",
  "memoryMb": 128,
  "reach": "home",
  "createdAt": "2026-11-28T00:00:00.000Z"
}
```

- `compose` is a Docker Compose file, with images pinned by digest so an app
  can't change under you.
- `reach` says who can use the app: `home` (the house network), `neighborhood`
  (the box's own Wi-Fi), or `internet` (through the front door).
- A box that installs an app publishes a `to.atpota.wgdc.install` record. Install
  counts come free, along with "3 data centers near you run this".
- Each box publishes a status record (sun in today, battery, awake or napping,
  apps running). Sunchoke publishes the same one, so it may belong in a shared
  namespace like `to.atpota.solar.status`.
- **Curated first.** Installing an app means running someone else's code, so v1
  only installs from publishers we trust. Opening it up later can use a
  labeler: we label the apps we've checked, and a box can choose to trust other
  labelers too. That's moderation the atproto way.

Before building our own store, we can prototype on CasaOS or Umbrel, which
already install apps from Compose files. Our own layer gets us the lexicon, the
appetites and the look.

### starter apps

| app | what it does | appetite | reach |
| --- | --- | --- | --- |
| sunchoke (Cocoon until then) | your Bluesky account, in the box | sip | internet |
| status | the box's sun, battery and uptime, as a public record | sip | internet |
| Pi-hole | blocks ads for everyone in the house | sip | home |
| neighbor sites | static websites for people nearby | sip | internet |
| Kiwix | offline Wikipedia and a small library | snack | neighborhood |
| file drop | share photos and files with whoever's on the Wi-Fi | snack | neighborhood |
| mutual-aid board | offers and asks, posted as atproto records | snack | neighborhood |
| feed generator | a Bluesky feed for your block, bar or group chat | snack | internet |
| a very small, very gay AI | a 1–3B model, a few words a second. Useless next to a hyperscaler, which is the joke | feast | home |
| backups | a nightly copy of everything, off the box | feast | — |

## the art

- **The look.** Rainbow everything. The home size is a little painted or
  3D-printed building with stripes, and the community center is a mini rack in a
  rainbow shell. Pride-stripe LEDs on the front pulse with each node's load.
- **The ESG panel.** An e-ink screen on the front with a live sustainability
  report: *Water consumed: 0 gal · Power from sun today: 84 Wh · Noise: none ·
  Jobs created: 1 (you).* It's the same screen sunchoke uses for "napping, back
  when the sun is".
- **The spec sheet.** A straight-faced data sheet: *Capacity: 0.000006 MW ·
  Cooling: a window · Land use: one shelf · Uptime: when it's sunny.* Put it next
  to a chart against "a typical hyperscale campus". Compare against the category,
  never a named company.
- **The permit.** A mock public notice taped to the front door: *A data center
  has been proposed for this kitchen. Comments may be directed to the cat.*
- **The town hall, flipped.** For the community size, the neighbors come to ask
  for one. A real one-page community benefits agreement goes with it: free
  Wi-Fi, no ads, no tracking, and the venue owns the box.
- **The ribbon cutting.** Oversized scissors at every community install, and a
  post from Poe.
- **The Grid.** A live map on atpota.to of every Woke Gay Data Center online,
  showing sun, battery and what each one serves. It sits next to the sunchoke
  fleet on `/weather`, and the front door keeps the last reading while a box
  sleeps.

### names and lines to play with

- **WGDC** on the box, for when the whole name doesn't fit (or a venue wants it
  quieter)
- "hyperscale? no. hyper-gay."
- "the only data center your town will vote for"
- "uses less water than your houseplants"
- "compute, but make it community"
- "locally owned. solar powered. extremely gay."

## the things most likely to bite

- **An app store runs strangers' code.** Curate first, pin images by digest,
  keep each app in its own container with only the ports its `reach` allows, and
  don't let an app touch the PDS's keys or data.
- **Boxes in homes don't get patched.** Updates have to happen on their own
  (during golden hour, with a rollback), or the boxes turn into a botnet with a
  rainbow on it.
- **Home internet doesn't want you hosting.** Use the front door for anything
  public, so there's no port forwarding. Some ISPs' terms still frown on running
  servers, so local-only apps are the safe default.
- **Heat.** A Pi 5 throttles in the 80s °C and wants a fan under load, and a
  painted box in the sun gets hot. Keep the computer and the battery shaded, with
  real airflow. Sunchoke's frost and heat notes apply here too.
- **Bigger batteries are a real safety question.** At 500 Wh and up, use
  LiFePO4 with a BMS, fuses, no charging below 0 °C, and a proper install for
  the community size.
- **A visibly queer box in public can be a target.** Community units go indoors,
  at venues that want them, with the venue's say over what the screen and the
  name show.
- **Public Wi-Fi brings liability and abuse.** It needs a captive portal with
  plain terms, bandwidth limits, and the venue's agreement on who's responsible.
- **The joke has to keep working.** If the apps are flaky, it stops being funny.
  A few apps that work every time beat a store full of half-working ones.

## roadmap: the bit first, then the store, then the sun

Rough guesses, not commitments.

| phase | what | done when |
| --- | --- | --- |
| 0. the bit | the name, a landing page with the spec sheet and the permit, one rainbow home box on wall power running Cocoon, Pi-hole and a status page. Measure its real Wh a day | a photo of the box, the page is up, a week of watts logged |
| 1. the store | the app record, install and status lexicons; a dashboard that installs from records; the starter apps; a curated publisher list | someone other than us installs an app from a record |
| 2. on sunlight | the solar kit for the home size; appetites and golden hour; the shared supervisor and power states from sunchoke; the e-ink ESG panel | a week on a balcony, with the feasts only running in the sun |
| 3. the community center | the mini rack, public Wi-Fi with a captive portal, the benefits agreement, a partner venue | a ribbon cutting |
| 4. the grid | status records on the map and in the `/weather` fleet; the store opened to other publishers behind a labeler | ten boxes on the map that we didn't build |

## open questions

- Does each box get its own account for status and install records, separate
  from the owner's PDS? (Probably yes: `kitchen.wgdc.atpota.to`, say.)
- Our own store layer from the start, or prototype on CasaOS or Umbrel and
  replace it later?
- Do we sell kits, give boxes away, or publish a build guide and let people make
  their own? The art probably wants all three.
- Who pays for the front door for public apps? (Same question as sunchoke.)
- Is "woke" on every box, or does the community size get to choose how loud it
  is?
- Which venue gets the first community center?
