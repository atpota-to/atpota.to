# atpotato mentions service

Watches the atproto firehose for people mentioning or replying to
[@atpota.to](https://bsky.app/profile/atpota.to), decides in code whether each
one deserves an answer, asks the eve agent for a draft, decides in code whether
the draft is safe to post, and posts it as a reply.

It holds the only atproto write credential in the system. The agent has none and
has no write tool. **That split is the security model.** The inbound surface is a
public text field; a prompt rule is a request, a conditional in `src/gates/` is a
guarantee. If a prompt injection succeeds completely, the worst outcome should be
a draft the outbound gates reject.

> **Status: built, tested, and running at stage 1 (detect only).**
> Nothing is sent to the agent and nothing is posted. See
> [Milestones](#milestones) for what moving up involves, and
> [Before stage 4](#before-stage-4) for what is still missing.

---

## Where it lives

The code is `mentions/` in [atpota-to/atpota.to](https://github.com/atpota-to/atpota.to).
The droplet runs it from `/root/atpota-live/mentions`, a release of `main` that
[`droplet/deploy.sh`](../droplet/deploy.sh) installs. Secrets and live state
(`.env`, `mentions.db`, `gates.json`, `KILL`, `backups/`) stay in
`/root/atpotato-mentions`, the service's working directory, and are never committed.
`src`, `test`, `scripts` and `package.json` there are links to the live release, so
the commands below still work from that folder.

To deploy, merge to `main`. A GitHub Action has the droplet run the tests on the new
release, wait until no reply is in flight (`npm run in-flight`), restart, and check
`/health`. If the service isn't healthy, it rolls back by itself. See
[`droplet/README.md`](../droplet/README.md).

## Running it

```bash
cd /root/atpotato-mentions
cp .env.template .env && $EDITOR .env      # STAGE=1 to start
npm test                                    # 105 tests, no network
systemctl start atpotato-mentions
journalctl -u atpotato-mentions -f
```

Reading what it has collected:

```bash
npm run stats                # the milestone-1 numbers
npm run stats -- 24          # last 24 hours
npm run review               # matches next to the posts that prompted them
npm run review -- 50 drafted # only drafts, for milestone 3
```

Reading how Poe sounds, across a batch (the tells are in `src/voice-tells.js`):

```bash
npm run measure-voice -- --posted                     # replies and weather posts that went out
npm run measure-voice -- --posted --since 2026-11-10  # only since a UTC date (--until works too)
npm run measure-voice -- --posted --show contrast     # the lines behind one number
npm run measure-voice -- 120 180                      # voice-sample drafts 120 to 180 (src/tools/sample.js)
node src/tools/measure-voice.js --repo poe.atpota.to  # from the public repo: no db, no .env, runs anywhere
```

Each line is a habit that reads as machine-written when it repeats (a thing
explained by what it isn't, a question on the end of every reply, the same
opening word), as a share of the batch. To see whether a change to the voice rules
in `bot/agent/` did anything, compare the same kind of batch before and after it.

### Going quiet

Three levers, and only the first two are safe to reach for during an incident.

```bash
touch /root/atpotato-mentions/KILL      # stop posting      — live, no restart
```

**The kill switch is fully independent of `STAGE`.** `killSwitchEngaged()` is
called at post time and re-reads the env var and the file every call, nothing is
cached, and it is check #1 of the outbound gates — *before* the stage check, and
on the only code path that can reach `createRecord`. So at stage 4 you touch one
file and the next post is refused, without touching a dial that also means
something else. It is checked a second time immediately before the network call,
because the gap between the two spans a dynamic import and, on the first post
after a restart, a `createSession` round trip; a switch thrown in that window is
still honoured.

It **drops rather than pauses**, as the brief specifies: a draft caught by it is
recorded `rejected` with the gate that caught it, and is not posted later when
the switch is cleared. Clearing it affects the next reply, not the backlog.

```jsonc
// gates.json — stop the agent turns (and the bill) — live, no restart
{ "globalPerHour": 0 }
```

The kill switch stops the *poster*; the consumer and the agent keep running, so
at stage 4 a viral thread is still costing model turns while you are quiet.
`globalPerHour: 0` is the lever for that — the global rate gate is an inbound
gate, so nothing reaches the agent at all, and `gates.json` is re-read on mtime
change. Use both together to go completely silent and stop spending.

```bash
# STAGE — read once at startup. Needs a restart. NOT an incident lever.
```

`STAGE` is deliberately not live: it is the milestone dial, and the two levers
above are what an incident wants.

**This needs Node 22** (`node:sqlite`). The default `node` on this droplet is 18,
where the failure is an opaque module error. The unit file and every npm script
use `/opt/node22/bin/node` explicitly, and `src/index.js` refuses to start on
anything older with a clear message.

---

## Milestones

Stage is a runtime dial in `.env`, not four branches. Below stage 4 the poster is
not merely skipped -- it is never reached, and the stage is re-checked at the
post call itself.

| `STAGE` | What runs | What it cannot do |
| --- | --- | --- |
| 1 | consumer, matcher, dedup, cursor, notification sweep | send anything anywhere |
| 2 | + all inbound gates, verdicts recorded | send anything anywhere |
| 3 | + agent dispatch, callback receiver, outbound gates | post |
| 4 | + posting | — |

Move up one at a time. Stage 3 is the last point where mistakes are free.

---

## What was measured, not assumed

Everything in this section was checked against the live network on 2026-09-18
from this droplet. Several of them contradict the obvious guess.

### The brief's Jetstream host was down; its endpoint shape was right

| Host | `/xrpc/network.bsky.jetstream.subscribeEvents` | `/subscribe` (v1) |
| --- | --- | --- |
| `jetstream.us-east.bsky.network` | **503** | **503** |
| `jetstream.us-west.bsky.network` | OK | OK |
| `jetstream2.us-west.bsky.network` | 404 | OK |
| `jetstream1.us-west.bsky.network` | 404 | OK |

So the default host list is **west first, east second**. Both are consumed at
once; duplicates cost nothing because `seen` de-dupes on `(did, rkey)` before
anything else happens. East is still listed so it is used the moment it returns.

### v2's wire format is not v1's, and mixing them fails silently

```jsonc
// v2: everything flat on payload
{"$type":"message","payload":{"did":"…","rkey":"…","cid":"…","collection":"…",
  "operation":"create","record":{…},"seq":26065109699,"time":"2026-09-18T…"}}

// v1: nested under commit, with time_us
{"did":"…","time_us":1789757659959692,"cursor":26065109877,"kind":"commit",
  "commit":{"rkey":"…","record":{…},"cid":"…"}}
```

Code written for v1 matches **nothing at all** against v2. No error, no warning,
just a consumer that never fires. `normaliseCommit()` accepts only v2, and a
test asserts a v1-shaped event does not normalise.

### v2 cursors are `seq`, replay is exact, and a wrong-space cursor does not error

| cursor passed | result |
| --- | --- |
| `seq - 1000` | exactly 997 events back |
| `seq - 100000` | exactly 100000 back, 196s older |
| `seq - 5000000` | exactly 5000000 back, 2.6h older |
| a v1-style `time_us` | **accepted**, resumed from an unrelated point |
| `1` (aged out) | **HTTP 400**, connection refused |

Two traps. Handing v2 a v1 microsecond cursor silently resumes from the wrong
place, so cursors are stored per host and only ever read back as a `seq`. And
unlike v1 -- which silently started from the oldest event it still had -- v2
*refuses* an aged-out cursor. A long outage therefore produces a connection that
can never succeed until the cursor is dropped.

### Node's WebSocket hides the HTTP status, so the consumer self-heals instead

A 400 and a 503 both arrive as `Received network error or non-101 status code`.
Rather than parse that string, four consecutive failures while holding a cursor
drop the cursor and retry from the live tail, logging loudly. That recovers from
both causes, and the notification sweep covers the gap it leaves.

Two bugs were found here while building this, and both presented the same way:
**the service looked healthy and was wrong.**

*A failed HTTP upgrade fires `error` and not `close`* in this runtime. The first
version assumed `close` always followed, so the dead us-east socket never
retried — silently, for the life of the process. Had us-west been the failing
host, the service would have looked fine and consumed nothing. Caught by
watching the log: us-east appeared once and was never mentioned again.

*The settle guard was shared across reconnect attempts.* A superseded socket
firing a late `close` would therefore have started a **second** reconnect chain
for the same host — two live sockets, then four, every event counted twice over.
This one was found by reading the code rather than by observing it misbehave, so
it is a latent bug fixed before it bit, not a diagnosis of anything. Everything
is now guarded on `ws === sock`: a replaced socket settles nothing and its stray
messages are ignored.

Both are pinned by `test/jetstream.test.js`, which drives the consumer through a
fake WebSocket with no network.

### The stats line was lying, and that was its own bug

The first production stats line reported **240 posts/s** while a direct
measurement taken minutes later showed 48. The reported figure divided the
window's event count by the *nominal* 300-second interval, but the timer had
actually run 466 seconds after start — so the rate was inflated by the ratio of
those two numbers. It now divides by real elapsed time and reports the raw
socket count alongside the filtered one.

Worth keeping in mind generally: a derived number in a log line is code like any
other, and this one was wrong in the direction that makes capacity planning
look scarier than it is.

### The cost of filtering the whole post firehose here

You cannot use Jetstream's `dids` filter — you do not know in advance who will
mention you — so this consumes every `app.bsky.feed.post` commit and filters in
process. Measured three ways — two standalone 60s samples, and a full 300s
window from the running service:

| | |
| --- | --- |
| throughput | **46–61 posts/sec** (46.3/s over a full 300s production window) |
| bandwidth | 45–55 KB/s, ≈ **4–5 GB/day** |
| CPU | **1.2%** of one core |
| RSS | **52–76 MB** — see the note below |

Of 14,535 frames in that window, 13,909 were `create` operations — the rest are
edits and deletes, which are not questions and are dropped in `normaliseCommit`.

**Memory over a long run is the one number still unsettled.** Across the only
two comparable 300s windows, `process.memoryUsage().rss` rose 51.7 → 76.3 MB,
while the cgroup's `memory.current` — the figure `MemoryMax=192M` actually
enforces — sat at 40–42 MB and did not trend. That pattern is what V8 growing
its heap toward a steady state looks like, and the cgroup number reclaiming is
the evidence for it, but two points are not a trend in either direction. The
stats line now logs `heapMb` alongside `rssMb`: **if `heapMb` climbs steadily
across many windows the process is retaining objects and something is leaking;
if only `rssMb` climbs and the cgroup stays flat, it is not.** Worth a glance
during the milestone-1 run:

```bash
journalctl -u atpotato-mentions -o cat | grep '"msg":"stats"' \
  | tail -40 | grep -o '"rssMb":[0-9.]*\|"heapMb":[0-9.]*'
```

For comparison, the four existing consumers on this box each see ~1.2 events/s
because they filter server-side to narrow collections. This one is ~50x their
traffic and still cheap. Bandwidth is the real cost, not CPU or memory.

Shape of that traffic, over 1,320 consecutive posts: **2.3%** carry a mention
facet, **50.8%** are replies, and **5.6% declare no `langs` at all** — which is
why the language gate treats a missing `langs` as "not filtered" rather than
"unsupported".

### The lexicon limits are what the brief said

Confirmed from the live `app.bsky.feed.post` lexicon: `maxGraphemes: 300`,
`maxLength: 3000` (bytes), `langs` `maxLength: 3`.

---

## Which account you watch decides the gate settings

This is the single biggest lever in the service, and it has been set wrong twice
by not asking the question first.

| | brand account (`@atpota.to`) | dedicated bot account (`@poe.atpota.to`) |
| --- | --- | --- |
| why it gets mentioned | roundups, thanks, jokes, being namechecked | somebody wants to use it |
| cost of a false positive | high — barging into a showcase | low — answering a compliment |
| cost of a false negative | low | high — it had one job |
| `substanceMinChars` | `null` (length off) | `40` |

Both are live configurations and both are covered by tests. Switching accounts
means switching this too, and `./scripts/switch-account.sh` does not do it for
you — it is a judgement about the population, not about the credential.

## The substance gate deserves your attention

The brief says so, and the first real measurement agrees.

Against 27 real posts addressed to a busy account, the gate as first written
passed **96%** of them — while only **11%** actually contained a question. The
`substanceMinChars` floor of 12 was doing the damage: almost any real post clears
12 characters, so the length signal made the whole conjunction a no-op.

| `substanceMinChars` | would pass |
| --- | --- |
| 12 | 96% |
| 30 | 93% |
| 60 | 63% |
| **80** (current default) | **63%** |
| 120 | 48% |
| length signal off entirely | 44% |

The default is now **80**. Note that even with the length signal removed, 44%
still pass, because the request-word list (`how`, `does`, `is there`, …) catches
ordinary conversational prose.

Short genuine questions do not depend on this floor — `@atpota.to explain
lexicons` passes on the request word, not on length — and a test pins that.

**This sample is a political account's replies, not atpotato's mentions, so the
population is different.** Re-run `npm run stats` at the end of milestone 1; it
prints the same sensitivity table against real traffic so the threshold can be
chosen from data rather than from a guess.

---

## Architecture

```
Jetstream v2 (public, no auth)
        │  app.bsky.feed.post commits, ~50/s
        ▼
  consumer ──► matcher ──► inbound gates ──► queue ──┐
                                                      │
  notification sweep ─────────┘ (safety net)          │
                                                      ▼
                          POST /bluesky/mention   [vercel] eve agent
                          (shared secret)             │
                                                      │
  outbound gates ──► poster ──► createRecord  ◄── POST <callback>
```

One process, one systemd unit. The consumer, the callback server and both sweeps
are all I/O bound, and this droplet has 960 MB of RAM and has swap-locked before,
so three processes would cost three Node heaps for no benefit.

**Zero dependencies.** Node 22 supplies `node:sqlite`, a global `WebSocket`,
`fetch` and `Intl.Segmenter`, which is everything this needs. For the one
component holding the only write credential, on a memory-constrained box, that
is worth more than the convenience of a client library.

| File | Holds |
| --- | --- |
| `src/matcher.js` | what counts as a mention or reply; thread-root computation |
| `src/gates/inbound.js` | every decision about whether to reply |
| `src/gates/outbound.js` | every decision about whether a draft is safe |
| `src/jetstream.js` | v2 consumer, cursor handling, reconnect, self-heal |
| `src/poster.js` | the only path to `createRecord` |
| `src/callback.js` | receives drafts; idempotency by `key` |
| `src/notifications.js` | the safety net |
| `src/reconcile.js` | turns dispatched with no draft coming back |
| `src/richtext.js` | grapheme counting and UTF-8 byte offsets |
| `src/weather-posts.js` | Poe's weather posts: the watcher, the draft callback, the poster |
| `src/gates/weather.js` | every decision about a weather post |
| `src/profile-look.js` | Poe's avatar and banner changing with the sky |
| `src/rpg-sprite.js` | Poe's rpg.actor sprite record, written only by `npm run rpg-sprite` |

---

## Matching

**Mention:** a facet feature of type `app.bsky.richtext.facet#mention` whose
`did` is ours. **Never** the literal string `@atpota.to` — facets are what the
posting client actually resolved; text is just text, and the two can disagree by
accident or on purpose. A test pins both directions.

**Reply:** `record.reply.parent.uri` starts with `at://<our did>/`.

**Quote posts are not answered.** Quoting is usually commentary about us rather
than a question to us, and replying reads as barging in. A post that quotes us
*and* replies to us matches on the reply.

`threadRoot` — the agent's session address, which maps a thread to one durable
conversation so follow-ups keep their context — is `record.reply.root.uri` when
the post is itself a reply, otherwise the post's own URI. The same computation
produces `reply.root` for the post we send, and `authorDid` always comes from the
signed record, never from parsing text.

## Gates

Inbound, in order. Every one exists because a bot without it has embarrassed
somebody:

`self` → `opt_out` → `opt_in` → `denylist` → `bot_loop_backoff` → `staleness` → `language`
→ `substance` (or `operator_in_passing`) → `mention_crowd` → `thread_depth` → `bot_loop`
→ `per_account_rate` → `global_rate`

### How a post speaks to Poe

`substance` and `mention_crowd` both depend on *how* a post names Poe, which
`howAddressed` in `src/gates/inbound.js` works out from the signed record (the
reply ref and where the mention facet sits). It is stored on the queue row
(`address`) and sent to the agent.

| `address` | What it looks like | Substance test |
| --- | --- | --- |
| `reply` | a reply to one of Poe's posts | answered unless only a pleasantry |
| `opening` | `@poe.atpota.to how…`, `hey @poe.atpota.to` | same |
| `vocative` | `happy halloween, @poe.atpota.to! …`, `is this right? @poe.atpota.to` | same |
| `named` | handle in passing, then `Poe can you…` / `poe, what…` | same |
| `address_block` | `@a @b @poe.atpota.to …`, the handles a busy-thread reply opens with | question, identifier, request word, or `substanceMinChars` |
| `passing` | `not sure @poe.atpota.to is up to it`, `issue 2 of @poe.atpota.to's newsletter` | see below |

A **passing** mention is talked *about*, not *to*. From the people who run Poe
(`ADMIN_DIDS`) or an account in `gates.json` `ownAccounts` (default: @atpota.to)
it is never answered (`operator_in_passing`), unless `answerOperatorsInPassing`
is set. From anyone else it needs a question mark or a request word **in the
sentence that names Poe** (request words matched whole, so "however" is not
"how"), or an identifier anywhere other than somebody's handle. Length never
carries it.

Why: between 2026-09-29 and 2026-12-07 Poe answered 16 passing mentions, and all
16 got through on length alone. Ten were announcements from dame or @atpota.to,
three were people talking about Poe to somebody else, and three asked Poe
something. Two of those three were really `vocative`. On 2026-12-07 one of the
ten had Poe pitching itself into a reply dame wrote to somebody else.

Passing these gates means Poe *may* reply, not that it will. The agent is told
the `address` and decides whether a reply is wanted; when it isn't, it calls
`stay_quiet` with a reason. The row settles as `declined` with gate `silence`,
and the reason shows on the admin page, where it can be labelled "good call"
or "should have answered".

`mention_crowd` needs care, because the obvious version of it is wrong. A post
that tags a pile of accounts is usually a roundup rather than a question — but
two people arguing about atproto who tag the potato in to settle it is the whole
point of this bot, and Bluesky's composer prefills every thread participant's
handle at the start of a reply. Counting handles alone drops exactly the case
the bot exists for: a genuine question in a four-person thread arrives carrying
three other handles.

So the gate is not about *how many* accounts a post tags, but about whether we
are **addressed** or merely **referenced**. Our mention's facet offset is
compared against the text before it: if that prefix is only other handles and
punctuation we are part of the address block, however long it is. If it contains
real words — `featuring: @a, @b, … @atpota.to and @c` — we are being named in
passing. Only a crowd *and* a passing reference drops the post.

Self is first on every code path — the matcher refuses it, the pipeline refuses
it, and the gates refuse it. It is the one failure that compounds without limit.

Opt-out is checked **before** the denylist and before every rate limit: somebody
asking to be left alone has to be heard even when they are already rate limited,
or the only way to opt out is to not be talking to us.

An opt-out other than "forget me" gets one fixed reply the first time, so the
person knows it worked and how to undo it: "okay, i'll stay out of your mentions
from now on. if you ever want me back, just say "poe come back"." (`OPT_OUT_ACK`
in `src/poster.js`). "forget me" keeps its farewell turn instead. `opt_in` is how
they come back: a short post from someone on the denylist **for an opt-out**
that is essentially just "poe come back" (or "opt in", "you can reply again",
"i'm back"; `comeBackPhrase` in `gates/inbound.js`) takes them off it and gets one
fixed welcome back. It is their own signed post, so nobody else can lift it. A
manual block (any other `reason` in `denylist`) is lifted only on the admin
page's "won't answer" tab, which also lifts opt-outs for someone who asks another
way. The two fixed replies go out at most once a day per person between them, so
"stop", "come back", "stop" is one reply. Until 2026-11-30 an opt-out was silent
and permanent, with no way back.

Outbound: `kill_switch` → `empty` → `length_graphemes` → `markdown` →
`third_party_mention` → `too_many_links` → `unsourced_link` → `duplicate`.

`markdown` exists because Bluesky renders none of it. A real draft on
2026-09-23 opened `**partly.**` and closed with
`*(285 characters, ready to post as a single reply.)*`, which would have
published both literally. The second is the model narrating the post instead of
writing it, and it is what took that draft from 285 graphemes to 348. Rejecting
rather than stripping keeps it in the rejection log, where a prompt problem
belongs.

`length_graphemes` no longer means "too long" on its own. An over-length answer
is split at sentence boundaries across up to `maxPosts` posts, each measured on
its stored form, and chained so `reply.root` never moves while `reply.parent`
walks down the chain. It rejects only when the answer needs more posts than the
cap, or when a single sentence will not fit alone, because breaking inside a
sentence is the thing the split exists to avoid. Sentence detection is hand
rolled: `Intl.Segmenter` wants a capital after the period and this voice is
lowercase, so it returns a whole answer as one segment.

A thread counts as **one reply** for the rate limits and the thread-depth cap.
Those gates exist to stop the potato answering too often, not to stop it
finishing a sentence.

Every rejection is logged with the draft that caused it, in the `rejections`
table. That is the eval corpus for the agent's prompt, so it keeps the whole
draft rather than a summary. `npm run review -- 50 rejected` reads it.

Thresholds live in `gates.json`, re-read whenever the file's mtime changes, so
they can be moved without a deploy. A malformed edit keeps the last good values
and logs an error rather than silently reverting to something more permissive.

### Two places this is stricter than the brief

**The reply poster builds a mention facet only for the people who run Poe.**
Every other facet is a link. A stray `@handle` in a draft therefore notifies
nobody even if the gate somehow missed it, which closes the mass-tagging hole at
the record level rather than only at the check. The gate still rejects
third-party handles, because they still *read* as tagging. The posts that can
tag anyone are a dispatch announcement, which the operator approves by hand
after seeing who it tags (see [Tagging](#tagging-in-an-announcement)), a
weather post, which can tag only the apps' own accounts the droplet checked
before Poe was asked (see [Tagging an app's account](#tagging-an-apps-account)),
and a reply, which can tag only the operator (below).

**Opt-out phrases are matched as demands, not as words.** A false positive
stops answering somebody who was asking a question until they say "poe come
back" or an admin lifts it — and several stop phrases are
perfectly ordinary things to ask an atproto bot: *"how do I opt out of the
firehose?"*, *"how do I make the PDS forget me?"*, *"does the error go away if I
rebuild?"*. A question mark, a request word, or more than 80 characters means it
is prose, not an opt-out. `go away` was dropped from the phrase list entirely.

#### A reply can tag the operator

So Poe can ask for help in public ("@dame.is, this one's for you!") instead of
saying "a good one for the people who run me", which notifies nobody. At post
time, every `@handle` in a draft other than the asker's and Poe's own goes to
the AppView in one `getProfiles` call (`poster.js` `operatorTagsIn`). A handle
passes `third_party_mention` only when the account it belongs to is one of
`ADMIN_DIDS` (`gates/outbound.js` `operatorMentions`), and only those get a
mention facet, at that DID. The name decides nothing: a handle that moved to
somebody else is a third party like any other. A failed lookup tags nobody, so
the draft is refused and Poe is asked to name them without the @.

Poe's reply skill (`bot/agent/skills/bluesky-reply.md`, "When a thread needs
dame") says when to tag, and the turn prompt names `@dame.is`. A draft with no
`@handle` needs no lookup and reaches the gates without waiting on the network.
`"replyOperatorTags": false` in `gates.json` turns it off without a deploy.

---

## Known gaps

**The link gate enforces the brief's rule exactly — confirmed live.** The rule
is "every link must have appeared in a tool result from that turn", and the
brief's callback contract carries only `{key, threadRoot, text}`. The callback
was written to accept an optional `links: string[]` in case the agent ever sent
one. On 2026-09-23 the first real draft arrived with that array populated, so
the exact rule is in force and the host allowlist is only a fallback. One hole
stayed open until 2026-11-30: an empty array (a turn that called no tools) also
fell back to the allowlist, so an invented `https://aturi.to/…` path could pass.
An empty array is exact now. The agent also keeps the links across the turns of
one post, so a retry that repeats a correct link from the first attempt is not
refused for it.

Its first act was to reject a correct answer, which is worth recording. The
draft ended `…owned by whoever owns bsky.app. …spec: https://atproto.com/specs/nsid`,
and link detection read the bare `bsky.app` in that sentence as a link. It was
not in the tool results, so the whole draft was refused. Explaining atproto means
naming domains in prose constantly, so this would have rejected a large share of
good answers. Detection is now limited to explicit `https://` URLs: when the
agent offers a destination it writes the whole URL, and prose stays prose.

**Two mentions in one thread are matched to their drafts FIFO.** The callback
carries no postUri, so threadRoot alone cannot say which post a draft answers
when two turns are in flight at once. The agent runs a thread's turns in order
within one session, so the oldest turn still waiting gets the next draft. This
is inference from the agent's behaviour rather than a guarantee from the
contract; a postUri in the callback would make it exact.

**`forget me` wipes agent memory in code, but journals are matched by name.**
The droplet denylists the author, deletes the public record and its own copy,
then calls the agent's `/memory/forget`, which empties the person's notes and
removes every journal note (archived ones too) that names their DID or handle,
and finally drops every backup-log version that does. A journal note that
describes someone without naming them is not found; Poe's instructions keep
people out of the journals, and the farewell turn still asks the model to clear
anything left.

**The agent contract is implemented from the brief, not read from the source.**
`bot/agent/channels/bluesky.ts` and `bot/agent/lib/bluesky.ts` are not on this
droplet — the repository here is `dame.is`, and the atpotato repo is not checked
out. Everything in [The contract](#the-contract) below follows the brief exactly,
but it has not been diffed against the code that implements the other side.
**Check it before stage 3.**

**The notification sweep is untested against the live endpoint.** It needs
`ATPROTO_APP_PASSWORD`, which is not set. With no password it disables itself
with a warning and Jetstream becomes the only detection path, with no cover for
gaps. `app.bsky.notification.listNotifications` is called through the PDS, which
proxies `app.bsky.*` to its appview; that proxying is assumed and unverified.

---

## The contract

We call the agent:

```
POST <AGENT_URL>/bluesky/mention
x-atpotato-secret: <shared secret>

{ "threadRoot": "at://…", "postUri": "at://…", "authorDid": "did:plc:…",
  "authorHandle": "…", "text": "verbatim", "reason": "mention" | "reply" }
```

`202` accepted, `401` bad secret, `400` validation failed. The `202` is not a
draft; it means the turn was dispatched.

The agent calls back:

```
POST <DROPLET_CALLBACK_URL>
x-atpotato-secret: <shared secret>

{ "key": "<sessionId>:<turnId>", "threadRoot": "at://…", "postUri": "at://…",
  "attempt": 1, "text": "the draft",
  "links": ["https://…"],         // the URLs the turn's tools returned
  "failed": { "code": "…" } }     // only when the turn failed
```

`key` is an idempotency key under a UNIQUE constraint. The endpoint answers 2xx
only **after** the draft is durable, because the agent drops a draft it cannot
deliver — it logs and moves on rather than failing the turn. A duplicate
delivery still gets a 200 so the agent stops retrying, and does nothing.

Every turn ends in a callback, so silence and failure are told apart:

- **An empty `text`** is Poe choosing to stay quiet (the prompt asks for nothing
  when a post holds no question). It settles as `declined` with gate `silence`
  and nothing is posted. Before 2026-11-30 the agent sent nothing for a silence,
  so the row sat in `sent_to_agent` and was re-run as if lost.
- **`failed`** means the turn failed (a model call, a tool, the runtime). It is
  kept in `rejections` with direction `agent` and gate `turn_failed`, and the row
  is made due at the next reconcile sweep (every `RECONCILE_MS`, 2 minutes)
  instead of after the stuck window. On the last allowed attempt it fails at
  once, with the code, rather than becoming an unexplained `no_draft`.
- **`links`** is exact when present, even empty: a link in the draft that no tool
  returned is refused as `unsourced_link`. Only a callback with no `links` at all
  falls back to the host allowlist.

Because delivery cannot be assumed, `src/reconcile.js` re-dispatches anything
sitting in `sent_to_agent` for more than `RECONCILE_STUCK_MIN` (20 minutes), up
to `RECONCILE_MAX_RETRIES` (2) attempts in all, then fails it loudly.
A turn whose post has aged well past the staleness window is not retried at all —
replying to a two-hour-old question reads as a bot waking up, not as an answer.

The callback listener binds to `127.0.0.1` and needs a TLS terminator in front of
it before Vercel can reach it. That is not set up yet.

---

## Before stage 4

- [ ] Diff [The contract](#the-contract) against `bot/agent/channels/bluesky.ts`.
- [ ] Set `ATPROTO_APP_PASSWORD` and confirm the notification sweep works.
- [ ] Put TLS in front of the callback listener; set `DROPLET_CALLBACK_URL`.
- [ ] Send the agent's tool-result links so the link gate is exact.
- [ ] Get a Vercel spend ceiling and an alert. One thread going viral is a bill.
- [ ] Announce the opt-out phrases in the profile bio.
- [ ] Have somebody **other than you** use the kill switch successfully.
- [ ] Read a few hundred drafts at stage 3. Do not rush this.

## Rate limits

Bluesky documents 5,000 points/hour and 35,000/day per account, a CREATE costing
3 points — 1,666 records/hour. The Bluesky-operated relay separately limits a PDS
to 50 repo stream events/second, 2,600/hour, 21,000/day. For a self-hosted PDS
the per-account write policy is ours, but the relay limits still govern what
federates out, so **2,600/hour is the figure to design against**.

None of this binds for a bot answering questions. `globalPerHour` starts at 10.
The limit that protects you is not the protocol's; it is the one that stops a
runaway loop from posting 400 times before anyone notices.

## This is the fifth consumer on this box

It keeps its own cursor, its own database and its own directory. It does not
touch `jetstream-consumer` (anisota), `mod-consumer`, `tracker-jetstream` or
`turtle-jetstream`, and can be stopped or deleted without affecting any of them.
Capped at `MemoryHigh=150M` / `MemoryMax=192M` / `CPUQuota=50%`, roughly 3x the
measured peak — the box has 960 MB and has swap-locked before.

## Operator DMs (opt-in)

Poe's DM bridge runs on this service, not on Vercel. Set `OPERATOR_DM_ENABLED=true`
only after the bot deployment has `/operator/dm`. The service needs `ADMIN_DIDS`,
`ATPROTO_APP_PASSWORD`, `DROPLET_SHARED_SECRET`, and `STAGE=4`. Restart
`atpotato-mentions.service` after changing the environment. Poll frequency is
`OPERATOR_DM_POLL_MS` (default 60000, minimum 30000 milliseconds). The first
start saves a timestamp in `operator_dm_state`; older inbox messages are not
answered. Messages from non-admin DIDs and group chats are ignored. Only an authenticated admin conversation request is accepted, immediately before sending its reply.

An ordinary operator DM gets a private answer. Poe can selectively save private
notes about the operator and memorable moments from DMs without a command prefix.
These notes are recalled only in operator DMs and never become public person notes
or lessons. Poe can also recall its public-conversation life journal in DMs.

When the poll picks up an operator DM, Poe reacts to it with 👀 (`SEEN_REACTION`,
`chat.bsky.convo.addReaction`) and takes the reaction off once its reply is sent, so
"seen, working on it" shows before the answer does. It is best effort: a reaction
that fails is logged and never holds up the reply, and a message request gets none,
because the convo is only accepted when the reply goes out.

A chat message holds 1000 graphemes and 10000 bytes. A longer reply is sent as up to
`DM_MAX_PARTS` (4) messages in a row, cut at paragraph breaks, then sentences, then words
(`splitDmText`); the first answers the operator's message and the rest follow it, and past
the fourth the reply ends with an ellipsis. `parts_sent` records how far a reply got: a part
that fails leaves the row in `sending` for review, like a single send, and is never resent.

Each DM is its own agent session (the bot addresses it by the message, not the
conversation), so Poe knows what was said before only because the droplet tells it. When
a DM is handed over, the droplet reads the conversation from chat and sends the messages
before it as `history`: `{ you, text, sentAt }`, oldest first, where `you` marks
anything from Poe's account. That includes what never went through the agent: the
proposals and preview links put under its replies, the answers to a yes or no, and the
drafting session's previews. It is the last `DM_HISTORY_MAX_MESSAGES` (30) messages from
the past 7 days, at most `DM_HISTORY_MAX_CHARS` (16000) characters, dropping the oldest
first (`dmHistory`). It is context only: if chat can't be read, the DM goes without it,
and if the bot answers 400 (a bot deployed before it accepted `history`), the DM is sent
again without it, which can't answer twice because a 400 starts no turn.
An operator-confirmed fact about Poe may go into shared self memory only if it
is safe to recall in public conversation. A DM starting `style:`, `dispatch:`,
`weather:`, `website:` or `bluesky:` is saved as standing guidance, in code,
before Poe reads it (see [Poe's memory](#poes-memory-guidance-the-backup-log-the-digest-and-the-admin-page)).
Private memory uses the bot's Vercel Blob store, with a backup of every version
here. Eve also keeps each DM's session, with the conversation history sent
alongside it. The droplet reads that history from chat for each hand-off and
does not store it.
Inbound message text and drafts are held in local SQLite. Anyone with access
to those stores can read them. The DM bridge does not log message text; review
Vercel and Eve telemetry separately before sending sensitive material.

Outgoing sends are claimed in SQLite before calling chat. If a network failure
leaves a row in `sending`, inspect the DM conversation before manually retrying;
a timeout might mean the chat service accepted the message. `dispatched` with no
callback also needs manual review. The kill switch and `STAGE` gate outgoing DMs.

## Weekly dispatch: `announce`

Issues of "poe's atmosphere dispatch" are `site.standard.document` records in
**atpota.to's** repo, in the Leaflet publication
`at://did:plc:qntsxa2i4sb24noi45fx4np2/site.standard.publication/3myar4h4pls2n`.
Poe drafts them and publishes them on the operator's yes (see
[Weekly dispatch: Poe writes it](#weekly-dispatch-poe-writes-it-dispatch_drafts)),
or they are published in Leaflet by hand. Posting the announcement for one
published by hand is the step an operator can't do themselves, so an operator
DMs Poe:

```
announce https://poe.leaflet.pub/<rkey>
optional post text, on the lines after the link
```

The link may also be `https://atpota.to/blog/<rkey>` or the document's at-uri, or
the command can be `announce latest` (also "announce the latest dispatch"): the
newest document in the publication by `publishedAt`, resolved once and stored.
Only an `ADMIN_DIDS` sender is heard, and the command is never forwarded to the
agent. `src/dispatch.js` then:

1. reads the document (public `getRecord`), refuses it unless it is in the
   dispatch publication, and stops with the existing post's link if the
   document already has `bskyPostRef` or `dispatch_document` already has a post;
2. polls the page at `DISPATCH_ANNOUNCE_URL_BASE/<rkey>` (`https://atpota.to/blog` by default) every 20 s for up to
   10 minutes until it answers 200 with
   `<link rel="site.standard.document" href="<at-uri>">`, and gives up without
   posting otherwise;
3. posts from Poe: the operator's text (refused, not cut, over 300 graphemes)
   or the title and description, an `app.bsky.embed.external` card with the
   page's og:image as its thumbnail, `langs: ["en"]`, and no facet but the
   issue link. The card is a standard.site card when its `associatedRefs` pin
   the document and the publication (public `getRecord`) and its uri is the
   publication's `url` joined to the document's `path`: the Bluesky AppView
   enriches nothing else. So the refs go on only when the publication's `url`
   is `DISPATCH_ANNOUNCE_URL_BASE` (`https://atpota.to/blog`); otherwise, or
   when the publication can't be read, the card is a plain one and the reply
   says why.
   The post's TID record key is stored **before** `createRecord`,
   so a retry after a crash or timeout finds the post under that key instead
   of posting twice;
4. puts the document back with `bskyPostRef` and `updatedAt` set, every other
   field unchanged, under `swapRecord` (one re-read and retry on `InvalidSwap`).
   This uses the atpota.to app password (`DISPATCH_PUBLISHER_APP_PASSWORD`), in
   its own session that can write nothing but documents in that publication.
   Without it, the reply carries the manual `publish:dispatch --bsky-post`
   command instead;
5. replies with the post's URL.

Every step is recorded in `dispatch_document`, `dispatch_command` and the
`dispatch_event` audit log, and a command a restart interrupts is finished by
the next DM poll (its `operator_dm` row waits in status `command`). Sending the
same command again is always safe: it resumes, never reposts. The kill switch,
a nap and `STAGE` below 4 all stop it before the page check.

Needs `DISPATCH_ENABLED=true` (off: `announce` DMs go to the agent as before).

Linking waits until the issue has been up for `DISPATCH_LEAFLET_SETTLE_MS`
(5 minutes) after its `publishedAt`. Leaflet emails subscribers from a job that
runs about a minute after the last change it sees to a new document (a 60 s
debounce, at most 3 minutes), and only if that change is the create: putting
`bskyPostRef` on the document inside that window would make the job see an
update, and send nothing. The post itself goes out at once.

### Asking in plain words: Poe proposes, the operator confirms

An operator can also just ask ("issue two is up, can you tell people?"). That
DM goes to Poe like any other. Poe calls the agent tool
`propose_dispatch_announcement`, which posts to `POST /dispatch/announce-proposal`
(shared secret, exposed by nginx):

```
{ "dmId": "<the operator DM Poe is answering>", "operatorDid": "did:...",
  "issue": "latest" | "<link or rkey>", "text": "<the post, optional>" }
```

The droplet accepts it only while that DM is `dispatched` to the agent, from an
`ADMIN_DIDS` sender, at most ten calls per DM. Without `text` it only looks the
issue up and returns its title, description and opening for Poe to write from.
With `text` it checks the post (300 graphemes, no link but the issue's own
page, no markdown, and every @handle a real account, as below) and answers
`accepted: false` with the reason when one fails, so Poe can fix it in the same
turn. An accepted proposal goes in `dispatch_proposal` and replaces any earlier
one.

When Poe's reply arrives on `/dm-draft`, the exact post is added under it with
"reply yes to post it, or no to drop it". The reply is cut to make room; the
proposal never is. A whole-message yes (`yes`, `ok`, `post it`, `👍`, ...) runs the
announce steps above with exactly that text. A `no` drops it. Either counts
only if it answers the message that showed the proposal: the proposal is the
newest, that message was sent, nothing else was said in between, and it is
under six hours old. Otherwise "yes" is ordinary conversation and goes to Poe.

`announce` followed by a link is still the direct command. `announce` followed
by plain words ("announce that one please") goes to Poe instead of getting the
usage.

#### Tagging in an announcement

An announcement can tag the accounts behind what the issue features ("tangled
moved house, hi @tangled.org"). Each `@handle` in Poe's proposed post is looked
up when it is proposed, in one call to the public AppView
(`app.bsky.actor.getProfiles`), and the proposal is refused with the reason if a
handle isn't an account, the lookup fails, or it tags more than six. The DIDs
found are stored with the proposal (`dispatch_proposal.mentions`,
`dispatch_publish.mentions`), and the operator's confirmation names every one,
with its display name: "it tags @tangled.org (Tangled) and @mu.social (mu), so
each gets a notification." The yes posts mention facets for exactly those DIDs,
with no second lookup, so a handle that moved in between can't change who is
tagged. Any other `@handle` in the text stays plain text. The operator's own
`announce <link>` text is looked up the same way when it runs, and a handle that
isn't an account stops the post.

### Any post, in plain words: `propose_post`

The same confirmation works for any post from Poe's account (`src/operator-posts.js`).
An operator DMs Poe ("post about the weather right now", "nudge people to subscribe to
the newsletter", "say good morning"), and Poe writes the post and calls its agent tool
`propose_post` with the text and a card: `weather` (the live weather card for
atpota.to/weather, in the forecast design), `newsletter` (atpota.to/blog, with the
blog's own card) or `none`. The proposal comes on the callback URL, told apart by its
`proposal`, so nginx needs nothing new:

```
{ "dmId": "<the operator DM Poe is answering>", "operatorDid": "did:...",
  "proposal": { "text": "<the post>", "card": "weather" | "newsletter" | "none" } }
```

It is accepted only while that DM is `dispatched` to the agent, from an `ADMIN_DIDS`
sender, at most ten calls per DM, and the text is checked (300 graphemes, no
@handles, no link since the card carries it, no markdown), with the reason back to
Poe when it fails. These posts tag nobody: only a dispatch announcement and a weather post can. The exact post and its card go under Poe's reply, and a whole-message
yes to that message posts it; the rules for what counts as that yes are the dispatch
announcement's above. The card must load, or nothing is posted and the reply says
why: a weather card is fetched by its own address, as weather posts do.

The operator's yes is the approval, so these posts are not held to the weather
posts' caps. A weather one is then recorded in `weather_post` (kind `operator`), so
the automatic weather posts keep their 2-hour gap from it. The kill switch, a nap
and `STAGE` below 4 stop it. Needs `OPERATOR_DM_ENABLED=true`, nothing more.

## Weekly dispatch: Poe writes it (`DISPATCH_DRAFTS`)

Poe researches and drafts each issue itself, the operator reviews and edits it
in DMs, and it is published on their yes (`src/dispatch-drafts.js`, with the
markdown turned into the record by `src/dispatch-markdown.js`).

```
droplet tick ──► POST <AGENT_URL>/dispatch/draft ──► Poe researches the week
                                                     └─ save_dispatch_draft ──► /callback (versions)
Poe's last word ──► /callback ──► DM to the operator: title, preview link, Poe's note
operator: "cut the tokimeki bit" ──► Poe (in the DM) ──► save_dispatch_draft (edits)
operator: "make it live" ──► propose_dispatch_publish ──► the steps under Poe's reply
operator: "yes" ──► create the document in atpota.to's repo ──► announce() ──► "it's live"
```

1. **Asking.** With `DISPATCH_DRAFTS=on`, the five-minute tick asks for a draft
   at `DISPATCH_DRAFT_DAY` and `DISPATCH_DRAFT_HOUR_UTC` (Monday 12:00 UTC by
   default), up to 20 hours late, once per week: the draft's id is
   `dd-<that date>`. It is skipped (kept as `skipped`, with the reason) when a
   draft from the last three days is still in play, or an issue was published in
   the last three days. An operator can also DM `draft dispatch` (or "write this
   week's newsletter", with what to cover on the lines after) at any time, and
   with `DISPATCH_DRAFTS=ask` that is the only way. The issue covers the time
   since the last issue (when that was a day to two weeks ago) or the last seven
   days. A failed ask is retried on the next two ticks, then given up on with a DM.
2. **Drafting.** The agent's drafting session (its own session per draft, the
   `dispatch` channel) researches with Aturi and `read_weather` and saves the
   issue with `save_dispatch_draft`. Each save arrives on the callback URL as
   `{ draftingId, dispatchDraft: { action: "save", title, description, tags,
   markdown | edits } }`, is turned into the exact `site.standard.document` it
   would publish (Leaflet's `pub.leaflet.content` blocks, with link, bold,
   italic, code and strikethrough facets and never a mention facet), and is kept
   as a new version in `dispatch_draft_version`. Link cards are filled in here:
   a page's title and description (public https hosts only), or a Bluesky post's
   cid for an embed. What didn't come out right goes back to Poe as `notes`.
3. **The DM.** When the drafting turn ends, its last message comes back as
   `{ key, dispatchDraftDone: { draftId, text } }` and the droplet DMs the first
   `ADMIN_DIDS` operator: the title, the preview link, Poe's note. This is a DM
   Poe starts, not a reply, so it goes through `dispatch_outbox`
   (`chat.bsky.convo.getConvoForMembers`, then the message): a send that might
   have gone out is never sent again, like any DM here. A drafting turn that
   hasn't reported back in 90 minutes is settled with the last version it saved.
4. **Reviewing.** The preview is `atpota.to/blog/preview/<token>`, the issue as it
   will look, rendered by the website from `GET /dispatch/preview/<token>` here.
   The token is 24 random characters, one per draft, and the only key: the
   endpoint is public, `no-store`, `noindex`. While `DISPATCH_DRAFTS` is on, every
   operator DM handed to Poe carries `dispatchDrafts: true`, and while a draft is
   in play `dispatchDraft: { id, status, version, title }` too, so Poe knows to
   read it (`read_dispatch_draft`) and save the operator's
   changes as `edits`, each a find (found exactly once) and its replacement. A
   save from a DM puts the preview link under Poe's reply. Saves are serialized
   per draft, at most 40 from a drafting turn and 15 calls per DM.
5. **Making it live.** When the operator says so, Poe calls
   `propose_dispatch_publish` with the version it read and an announcement post
   (checked like any post: 300 graphemes, no links, no markdown; its @handles are
   looked up and shown as an announcement's are, under
   [Tagging](#tagging-in-an-announcement)).
   The steps go under its reply: the issue goes up on poe.leaflet.pub and
   atpota.to/blog, Leaflet emails every subscriber, and the exact announcement.
   A whole-message yes to that message, by the same rules as an announcement's,
   publishes exactly that version; anything else keeps it a draft, and so does a
   draft that changed since.
6. **Publishing.** The yes runs beside the poll (its DM waits in `issue`, so a
   restart finishes it). The document's record key (a TID) and `publishedAt` are
   claimed first; the document is looked up under that key and only created if
   it isn't there, with `com.atproto.repo.createRecord`, never a put: Leaflet
   emails subscribers when it sees a new document created in a publication with
   Newsletter Mode on, whoever wrote it. Then `announce()` posts and links it as
   above, with the link held back until Leaflet has seen the create. Asking again
   is always safe: it never makes a second issue or a second post.

**What Poe learns from the edits.** Feedback in a DM on how issues should be
written ("lead the weather with the link", "check the code before framing an
argument") becomes standing guidance for the `dispatch` arena: Poe proposes it
with `save_guidance` when the operator asks it to remember, and it is kept when
the operator answers yes to the rule shown under Poe's reply, or the operator DMs
`dispatch: ...` directly. Every drafting session follows it.

The edits themselves are kept: every save is a version, tagged `drafting` when Poe
wrote it and `dm:<id>` when the operator asked for it. The draft desk's `edits`
action (`draftEdits` in `src/dispatch-drafts.js`, operator DMs only) diffs Poe's
last draft of its own against the newest version, paragraph by paragraph, with
the title and description, and Poe reads it with `read_dispatch_edits`. When an
issue goes live after edits, the "it's live" DM says how many parts changed and
offers to learn from them; asked what it learned, Poe proposes one to three
rules, and the operator keeps or drops each with a yes or no, like any other
proposed rule. When a few pile up,
fold them into `bot/agent/skills/dispatch-issue.md` (or `dispatch-weather.md`)
and retire them on the admin page.

Publishing needs `DISPATCH_PUBLISHER_APP_PASSWORD`. Without it the drafts are
still written and reviewed, and Poe tells the operator it can't publish. The kill
switch, a nap and `STAGE` below 4 stop publishing; a nap also stops the weekly
ask. `npm run drafts` lists the drafts (`npm run drafts -- <id>` shows one with
every version and its log).

Before turning it on: deploy the bot (it adds `POST /dispatch/draft` and the
draft tools), add the nginx block for `/dispatch/preview/` (below), then set
`DISPATCH_DRAFTS=on` (it needs `DISPATCH_ENABLED=true` and
`OPERATOR_DM_ENABLED=true`) and restart. Until `DISPATCH_DRAFTS` is set, DMs are
handed to Poe exactly as before.

### Fixing a typo once it's live (`propose_dispatch_correction`)

An issue Poe published from a draft keeps its markdown on the draft, so a typo
found after it went out is fixed the same way a draft is edited, with one more
yes:

1. The operator says what's wrong, in any words. Poe reads the issue as
   published (`read_dispatch_draft` with `issue: "latest"` or the issue's link),
   then calls `propose_dispatch_correction` with the version it read and
   find/replace edits, and a new title or description if that's what's wrong.
   A correction is small: at most 10 edits and 1,500 characters in all, so every
   change fits in the DM it's approved from.
2. The droplet builds the corrected record the way a save does, except that
   every block the edits left alone is kept exactly as published: a card is
   looked up again only if its own line changed. Under Poe's reply go each
   change, word for word, and what it does: the pages change, nobody is emailed
   again, and a post that already links the issue keeps its old card if the
   title or description changed.
3. A whole-message yes to that reply makes it, by the same rules as a publish
   (`dispatch_correction` holds it; the yes waits in `issue` like a publish, so
   a restart finishes it). The live record is read and checked against what Poe
   published: if someone changed it elsewhere, nothing is written. Otherwise the
   corrected title, description, tags, `textContent` and `content` are put over
   it with `com.atproto.repo.putRecord` and `swapRecord`, keeping `path`,
   `publishedAt`, `bskyPostRef` and anything else on it, and setting
   `updatedAt`. A lost swap (the announcement's link landing at the same time) is
   read again and retried once; a put whose answer was lost is recognised on the
   live record. The draft gets the fix as a new version (`saved_by` is
   `correction:<the yes>`), so a later fix builds on it.

Leaflet emails subscribers only when the first thing its job sees for a new
document is the create; an update never sends anything. So a correction is
refused until `DISPATCH_LEAFLET_SETTLE_MS` after `publishedAt`, when that job has
run, and the email that went out keeps the typo. The blog reads the record
directly, so the fix shows there within its five-minute cache, and Leaflet
re-renders its page when it sees the update. An issue published another way
(issue one was) has no draft here, so Poe says it can't correct it. Corrections
need nothing new on the droplet: no env var and no nginx route (the tools come on
`/callback`).

## Likes Poe proposes (`appreciate_post`)

The agent's `appreciate_post` tool calls `POST /like-proposal { postUri, attempt }`
during a turn about a public post. `src/likes.js` only marks that turn's queue
row (it must be `sent_to_agent` at that attempt, and not our own post). The
poster writes the like after the whole reply has posted, with the subject cid
stored at match time, never one from the agent. It honours the kill switch, a
nap and `STAGE`, skips denylisted people and probe rows, is capped by
`likesPerHour` (10) and `likesPerAuthorPerDay` (3) in `gates.json`, and goes
out at most once per post. A failed like is recorded in `likes` and not retried.

This widened what the credential may write (2026-10-19): `app.bsky.feed.like`
joined posts, notes and lessons. Follows, reposts and blocks are still refused,
and likes are never deleted.

## Weather posts (`WEATHER_POSTS`)

Poe posts the Atmosphere's weather on its own account now and then: the day's
report, and the moments the weather station catches. `src/weather-posts.js` is
the watcher and the poster; every decision is in `src/gates/weather.js`.

Every `WEATHER_POLL_MS` (5 minutes) the watcher reads the station through
atpota.to's public endpoints, the ones `/weather` reads (`/api/atmosphere` and
`/api/weather-almanac?tz=UTC`), and looks for a moment, most newsworthy first:

| kind | when | once per |
| --- | --- | --- |
| `storm` | the station's last minute is stormy (600+ new records a second) | 12 hours |
| `unusual` | the last hour is 1.4x busier or 0.65x as busy as usual for it, when the station heard at least 45 minutes of it | 12 hours |
| `new_app` | an app the station never heard before has written 250+ records in its first day, from 3 or more different accounts | 24 hours, and an app once |
| `mixed` | the diversity index is 6 or more ("high") | 24 hours |
| `daily` | the day's report, from 16:00 UTC | UTC day |

Only the station's own readings count; a website sample is too short to call a
storm on. A new app needs a crowd, not just records (`weatherNewAppMinAccounts`):
one account's batch (an import, a backfill, a bot) can write thousands of records
and still isn't an app blowing in, so it is never asked about, and it's left out of
the new apps shown beside any other moment. An app the station hasn't counted
accounts for yet waits until it has. App names are checked as domains and collections as NSIDs before Poe
sees them. Poe is asked about one moment at a time, and not at all while
3 weather posts went out in the last 24 hours (`weatherPostsPerDay`), one went
out in the last 2 hours (`weatherMinGapMin`), or it has been asked 8 times in
24 hours already, skips included (`weatherAsksPerDay`, the model bill). Every
threshold is a `weather*` key in `gates.json`; `weatherKinds` lists the kinds it
may ask about, so removing one turns it off.

A skip comes with a code (`skip: one_account`), kept in `weather_post.skip_code`
next to the words in `detail`: `no_data`, `not_real`, `one_account`, `name`,
`repeat` or `other` (`SKIP_CODES` in `gates/weather.js`). The first four mean the
moment was a false alarm, and one of those holds up the next of its kind for
`weatherFalseAlarmCooldownHours` (2) instead of the kind's whole cooldown, so one
account's import that looked like a storm doesn't keep a real storm an hour later
from being asked about. Until 2026-11-30 every skip started the full cooldown. A
skip without a code is treated as before.

A moment goes to the agent as `POST /weather/moment` (shared secret) with the
station's numbers and Poe's weather posts: its last eight as `recent`, and the ones
from the six weeks before them as `earlier` (`pastPosts`, up to 60). With only the
last eight (about four days) in view, Poe came back to the music apps every few weeks
with the same lines: on 2026-12-18 it opened "the atmosphere has its headphones on"
for the third time since November. The agent refuses a field it doesn't know, so
`earlier` is sent only when there is some, and an agent older than it refuses the
moment and is asked again 15 minutes later. Poe reads the station and
answers with the post, or `skip: <code>`, on `DROPLET_CALLBACK_URL`, the URL a reply's
draft comes back on; its `momentId` tells it from a reply, so nginx needs nothing
new. When the post is about one part of the report, Poe names that page
(`choose_weather_page`), and the draft carries it as `page`: `diversity`, `trends`,
`today`, `hosts` or `migration` (`WEATHER_PAGES` in `gates/weather.js`, checked
against the website's `weather-topics.ts` by the tests). A page the droplet doesn't
know is ignored, and the card stays on the whole report. The draft goes through
the reply gates as a single post (length, markdown, non-answers, `@handles`), with
no `@handle` allowed but the app accounts it was offered (below), no link but
`https://atpota.to/weather` and its pages (an app's name can still become a link
facet the droplet adds itself, below), and not the same text as the last weather post. With `WEATHER_POSTS=post` at stage 4
it is posted with an `app.bsky.embed.external` card for the page Poe named
(`https://atpota.to/weather/migration`, say) or for the whole report, with that
page's title and description, and the caps are checked again first. The card's image
is always the live weather card,
`https://atpota.to/og/weather.png` (`WEATHER_CARD`), fetched by that address rather
than from the page's og:image, in the design that suits the
post: the named page's own (`WEATHER_PAGES`), or else the kind's (`CARD_FOR`): the
sky for a storm, the barometer and today so far for an hour off usual and for the
daily report, the other apps for a mixed sky or a new one (a new app's card shows
that app on its own, `&app=`). With the `diversity` page Poe may name an app too, and
the draft carries it as `app`; the card shows it on its own only if the post's text
names it as well, as its domain or its @handle (`cardAppOf` in `gates/weather.js`), so
a card can't feature an app the post doesn't talk about, and the website draws it only
if the station heard it in the last 24 hours. On 2026-11-30 a post about standard.site's
2,060 accounts went out over a card topped by mapdok.com, 2.5 million records from 3
accounts; the cards now lead with accounts. Until Poe could name a page, a
daily report about accounts moving house (2026-10-30) went out under the whole
report and the day's chart, and until 2026-11-17 a daily report's "low 99 at 07:47"
went out over the last 24 hours by the hour, whose quietest hour was 232. The card is
drawn when the moment comes, before Poe is asked, and that one goes under the post
unless Poe names a page drawn in another design: a storm at 606 new records a second
(2026-11-04) had fallen back to 597 by the time Poe had written, and went out as
"stormy!" over a card saying gusty. The drawn card is kept in memory, so after a
restart the post fetches its own, fresh to the minute. A redirect
(the website's fallback to the home page's card) counts as no card. Without the card
a post isn't posted bare: the draft waits, and each tick tries again, for up to 30
minutes (`CARD_WAIT_MS`), then it is dropped as `rejected` (`no_card`). The first
weather post, on 2026-10-21, went out under the home page's card because the droplet
deployed a few minutes before the website and read the page's old og:image.
With `WEATHER_POSTS=draft` it stops there as `held`, and counts against the caps
as the post it would have been, so draft mode shows the cadence posting would have.

Each moment is a `weather_post` row: `dispatched`, then `skipped`, `rejected`,
`held`, `posted`, or `expired` (no draft in 15 minutes). The post's TID record
key is stored before `createRecord`, so a post a crash leaves uncertain is looked
up under that key, never posted twice. The kill switch and a nap stop the watcher
asking at all. `npm run weather` lists the rows, newest first, with each draft
and what the gates did with it.

It is on by default (`WEATHER_POSTS=post`), so it starts with the deploy. To stop
it, add `WEATHER_POSTS=off` to `/root/atpotato-mentions/.env` and
`systemctl restart atpotato-mentions`; `WEATHER_POSTS=draft` keeps Poe drafting
but holds every one, for reading with `npm run weather`. The kill switch stops it
at once, without a restart, along with everything else Poe posts. Until the bot's
weather channel is deployed, the agent refuses each moment and the watcher backs
off for 15 minutes and asks again.

### Tagging an app's account

A weather post that names an app can tag the app's own account ("49 accounts
filled @cosmik.network with cards"), so it gets the notification. Who it may tag is
settled in code before Poe is asked (`appAccountsFor` in `src/weather-posts.js`,
every rule in `appAccountProblem` in `src/gates/weather.js`). The candidates are the
apps Poe might name: the moment's own, and the last day's busiest by records and by
accounts (`/api/weather-history?range=day`). An app's account is offered only when:

- enough different accounts wrote its records (`weatherNewAppMinAccounts`, 3): an app
  one person writes is that person's project, whatever it's called;
- the AppView has an account whose handle is exactly the app's domain
  (`app.bsky.actor.getProfiles`, one call), so whoever holds it controls the domain;
- that account's DID is the lexicon authority for the app's namespace: every one of
  the app's collections the station heard whose `_lexicon.<authority>` TXT record
  (DNS, the [lexicon resolution](https://atproto.com/specs/lexicon) method) names a
  DID names this one, and at least one does. A domain anybody can write records
  under, a shared host (`web.app`) or a namespace somebody else claimed fails here.
  One exception: an app that publishes its lexicons from a second account (Germ's
  `_lexicon.germnetwork.com` names lexicon.germnetwork.com) passes when that record
  is `_lexicon.<the app's domain>` itself and the account it names has a handle
  under the domain (the AppView's, so verified both ways; one more `getProfiles`
  call, only when some app needs it). Only whoever holds the domain can write that
  record or hand out that handle. A namespace below the domain (`feed.tangled.org`)
  still counts only the app's own account, because a subdomain's record can be
  somebody else's;
- it has a display name, no pronouns (people set them, apps don't) and no labels;
- it isn't Poe, isn't on the denylist, and no weather post tagged it in the last
  `weatherTagCooldownDays` (7), so a busy app isn't notified every day.

No record says an account is an app rather than a person, and the checks above
narrow it but can't settle it: a person who publishes lexicons for their own site
under their own domain, with a few friends writing records, passes them. So the
last call is Poe's. Poe is shown the accounts as `tagging: { upTo, accounts: [{
handle, displayName }] }` in the moment's facts (handles, never DIDs), and the
weather skill (`bot/agent/skills/weather-post.md`) tells it to read each profile and
tag only one that plainly speaks as the app, never a person's own account. A draft
may tag at most `weatherMaxTags` (2) of the offered accounts (more is
`too_many_tags`); any other `@handle` is still `third_party_mention`. The post tags
the DIDs as they were checked when Poe was asked (`weather_post.tag_accounts`), with
no second lookup, except that an account that opted out in between is dropped.
What it tagged is kept in `weather_post.tagged`, and `npm run weather` shows both.

A lookup that fails (the AppView, DNS, the history) leaves the post with nobody to
tag, and the moment goes to Poe as before. `weatherMaxTags: 0` in `gates.json` turns
tagging off without a deploy.

### Linking an app's name

A post that names an app without the @ ("rocksky.app scrobbles are up") gets a link
facet to `https://<domain>` when the app passed every check above except the week's
cooldown (`appLinkable` in `src/gates/weather.js`) and its site answers (`siteOpens`
in `src/public-web.js`: a public https address, at most three redirects, anything but
not-found or a server error within five seconds; a bot wall counts). Those checks are
what make the name the app's own, so the link goes to the site its people run.
Without them anybody could write records under a real company's namespace and have
Poe link that company's site. The cooldown doesn't apply because a link notifies
nobody.

Which apps may link is settled in the same lookup as the tags, before Poe is asked
(`appsFor` in `src/weather-posts.js`), and kept in `weather_post.link_apps`. Poe isn't
told which, since a name it writes bare links or doesn't whatever it says. An app
whose account opted out in between isn't linked. What a post linked is kept in
`weather_post.linked`, and `npm run weather` shows both. Every other bare name stays
plain text: a new app without a `_lexicon` record, a PDS host, a name Poe found on its
own. `weatherLinkApps: false` in `gates.json` turns the links off without a deploy,
and leaves tagging as it is.

## Free range: Poe's own post ideas (`FREE_RANGE`)

Poe wanders the Atmosphere on its own a few times a day and suggests posts
about whatever it finds worth saying (`src/free-range.js`, the agent's
`channels/free-range.ts` and `skills/free-range.md`). Nothing it suggests is posted
until an operator says yes.

1. At each of the day's wander times (see below), or when an operator DMs `wander`
   or `wander: <a nudge>`, the droplet asks the agent on `POST /free-range/wander`. The
   request carries Poe's recent ideas and what became of each: posted (with its
   likes, reposts, replies and quotes so far), declined (with whatever the operator
   said with the no), or left unanswered. The agent's prompt adds each one's
   length, how many filled the post or ended on a face, and a shape to try for
   the first idea (a line, a question, two short lines...), picked from the
   wander's id, so the ideas don't all come out the same length and shape.
2. Poe reads its interests notebook, looks around (Bluesky search, Aturi's trends
   and lexicon tools, the weather, the web) and suggests up to
   `FREE_RANGE_IDEAS_PER_WANDER` posts with `suggest_post`. Each suggestion comes to
   the callback URL as `{ wanderId, freeRangeIdea }` and is checked here: it fits a
   post, has no links or markdown in its text, tags at most three accounts (each
   looked up), and quotes a post that exists or links a public https page, not both.
   A failed check goes back to Poe with the reason. A site named bare in the text
   (`rpg.actor`) is opened, and if it answers it links to `https://rpg.actor`, the
   way the Bluesky composer links one. A name that doesn't open, like an NSID
   (`app.bsky.feed.post` ends in a real TLD), stays plain text. Replies never link
   bare names; see `src/richtext.js`.
3. Each idea is DMed to the operator on its own, numbered (`idea #12`), with exactly
   what would go out: the text, the quoted post, the link card, who it tags, which
   site names link, and Poe's note on why.
4. The operator answers `yes` or `no` (a bare answer counts only when the idea was
   the last thing Poe said; otherwise `yes 12` / `no 12`). `no, <why>` keeps the why,
   and Poe hears it next time. Anything else goes to Poe as a normal DM: asked to
   change an idea, it calls `suggest_post` with `revises`, and the new version
   appears under its reply.
5. A yes posts it from Poe's account. The kill switch, a nap and stage below 4 stop
   it, as they stop every post.

A wander that comes back with no ideas sends one short DM saying so, with Poe's own
notes on where it looked, and so does one that runs out of time or can't reach the
agent. A quiet wander can be told from no wander at all.

A wander is skipped while `FREE_RANGE_MAX_OPEN` ideas are waiting on an answer, so
ideas never pile up. An idea nobody answers expires after
`FREE_RANGE_IDEA_TTL_HOURS`, and so does one whose DM may or may not have gone out
(left in `sending`, never sent twice), so it can't hold a place for good.

**When Poe goes out.** The first time each day comes up, the droplet picks that day's
wanders at random and keeps them in `free_range_plan`, so a restart can't pick again:
a count from `FREE_RANGE_WANDERS_PER_DAY` (default `1-3`), each inside
`FREE_RANGE_WINDOW` (default `9-22`, local hours) in `FREE_RANGE_TZ` (default
`America/New_York`, so daylight saving is handled), at least
`FREE_RANGE_MIN_GAP_MINUTES` (90) apart. A plan made mid-day only looks ahead. The
log line `free range: wanders planned` shows the day's times. A wander may still
start up to two hours late (a restart, a nap that just ended).

**On, ask or off from a DM.** With `FREE_RANGE` at `ask` or `on`, an operator can DM
`free range on`, `free range ask` or `free range off`, and `free range status` to see
how it's set and how many wanders are left today. The choice is kept in
`free_range_setting` and wins over `.env` until the next one. `FREE_RANGE=off` is the
hard off: free range doesn't run and those DMs go to Poe as words. The version that
added this switched an `ask` droplet to `on` once at its first start (the operator
asked for it), recorded as the `free-range:switch-on` chore.

Poe's interests notebook (`bot/agent/memory/interests.ts`) is its own: it writes it
during wanders and in operator DMs, and nobody else needs to. Because the timeline
shapes it, it is never recalled in a public reply. It is on the admin page, in the
backup log, and in the weekly memory digest, and "forget me" scrubs it too. Standing
guidance for free range is an `ideas:` DM, or the "post ideas" arena on the admin
page; style notes and lessons kept for every public arena apply to it as well.

To try it, set `FREE_RANGE=ask`, restart, and DM Poe `wander`. `free range on` in a
DM (or `FREE_RANGE=on`) adds the daily wanders. `FREE_RANGE_HOURS_UTC`, the fixed
hours this replaced, is ignored, and the log says so if it's still set. Nothing changes in nginx: the agent answers on the callback URL the
weather and the dispatch already use.

## Poe's profile look (`PROFILE_LOOK`)

Poe's avatar and banner change with the sky over New York (`src/profile-look.js`).
The day is cut in four at sunrise and sunset, worked out in code: dawn from half an
hour before sunrise, day from an hour and a half after it, golden hour from an hour
and a half before sunset, night from half an hour after it. Each slot gets one look,
from a roll seeded on the slot, so a restart picks the same one:

- **Avatar:** the season and the time of day, with a face that is usually the time
  of day's own and sometimes another (sleepy on about 7 nights in 10). While Poe
  naps, the face is sleepy.
- **Banner:** the same time of day and season, with the weather station's weather.
  It switches to dispatch day for a day after an announcement, to Halloween week's
  nights or New Year's Eve, or now and then (one slot in forty) to the moon, the
  beach or a cloud.

The pictures come from the website's library (`atpota.to/poe-profile`, named in its
`manifest.json`, made by `website/scripts/poe-profile.ts`), so nothing is drawn
here. A picture is fetched only from there, without following redirects, and must
be a JPEG under 1 MB.

A write changes only `avatar` and `banner` in `app.bsky.actor.profile/self`, and is
swapped against the record as read, so an edit made in between is never written
over. If the avatar or banner isn't the one this service last set, someone changed
it by hand, and the profile is left alone for the rest of that day. A failed write
waits 30 minutes before the same look is tried again. The kill switch stops every
write; a nap doesn't, since a nap is what gives Poe the sleepy face.

It is on by default (`PROFILE_LOOK=on`, stage 4 only), so it starts with the
deploy; the first write replaces whatever avatar and banner the profile has.
`npm run profile-look` shows today's slots, the look each was given, and every
change made. To stop it, add `PROFILE_LOOK=off` to `/root/atpotato-mentions/.env`
and `systemctl restart atpotato-mentions`; `PROFILE_LOOK=dry-run` keeps working
each look out and logging it without writing anything. The kill switch stops it
at once, without a restart.

## Poe's rpg.actor sprite (`npm run rpg-sprite`)

[rpg.actor](https://rpg.actor) and the games built on it read a character's sprite
from one record in the character's own repo, `actor.rpg.sprite/self`. Poe's is a
walking sheet (144x192, twelve 48x48 frames) and eight more sheets the same size,
one for each of Poe's other faces. `branding/poe-sprite/README.md` has the pictures
and how they are drawn.

rpg.actor's site can't write this record for Poe: its painter saves one sheet and
no faces, and its expression maker only works on sprites its generator built. This
service holds the only credential that can, so the record is written from here
(`src/rpg-sprite.js`), by a command an operator runs. The running service never
touches it.

```bash
npm run rpg-sprite                          # show the record and what it would change. writes nothing
npm run rpg-sprite -- --write               # upload the sheets and write the record
npm run rpg-sprite -- --from ./poe-sprite   # read the sheets from a folder, or another https address
```

The first line it prints is the account it will write to, which is whichever one
`ATPOTATO_DID` names. Read it before adding `--write`.

The sheets come from the website (`atpota.to/poe-sprite`, named in its
`manifest.json`, drawn by `branding/poe-sprite/render.mjs`), so nothing is drawn
here. They are fetched only from there, without following redirects. Each must be
a PNG under 1 MB whose own header gives the size the manifest says, and the
manifest is held to the lexicon's limits before anything else happens.

A dry run reads the record that is there, works out the new one, and lists what
would change. It reads without logging in. It can show the exact record because a blob's CID
is a hash of its bytes, worked out here the way the PDS does.

A write then does four things, in order:

1. Stops if the kill switch is engaged. A nap doesn't stop it, since this is not a post.
2. Uploads each sheet once (nine uploads; `neutral` shares the main sheet's blob)
   and stops if the PDS stores one under a CID other than the one worked out.
3. Puts the record, swapped against the record as read, so an edit made in between
   is never written over.
4. Asks rpg.actor to read Poe again (`POST rpg.actor/api/refresh-actor` with the
   DID, as rpg.actor's painter does after a save). If that fails the command says
   so, and the record is still written.

The record is written whole from the manifest. Two things are kept from a record
already there: `createdAt`, and `spriteBackdrop`, so a backdrop picked on
rpg.actor's site stays. Anything else in it is dropped, and the dry run lists what.
When the record already says what the manifest says, nothing is written, even with
`--write`.

`actor.rpg.sprite` is not in the list of collections `putRecord` will write
(`WRITABLE` in `src/atproto.js`). Like the profile, it has its own function, which
writes that one record and nothing else.

It needs no env var, no nginx block and no schema change. The order is: merge, let
the site deploy so `atpota.to/poe-sprite/manifest.json` answers, then run the
command on the droplet. After a change to the art, run it again.

It first ran on 20 December 2026. The write went through, rpg.actor listed Poe
three seconds later, and its profile page shows the main sheet. That page has no
control for faces, so they are for games that read `emoteSheets`.

## Poe's memory: guidance, the backup log, the digest and the admin page

Poe's memory lives in the agent (`bot/agent/memory/`, in Vercel Blob); who may
read and write each slot, in which arena, is one table,
`bot/agent/lib/memory-access.ts`. The droplet keeps four things beside it:

- **Guidance** (`src/guidance.js`, the `guidance` table): standing rules for
  Poe, each naming the arenas it applies to (`bluesky`, `website`, `weather`,
  `dispatch`, `operator-dm`). Lessons from an admin's `remember:` post (public,
  published as `to.atpota.poe.lesson` records, `npm run lessons`), private
  `style:` voice notes, and rules: a DM starting `dispatch:`, `weather:`,
  `website:` or `bluesky:`, one Poe proposed with `save_guidance` when the
  operator asked it to remember, or one added on the admin page. A rule Poe
  proposes is not saved at once: it waits in `guidance_proposal`
  (`src/guidance-proposals.js`), shows under Poe's DM reply exactly as it would
  be saved, and is kept when the operator's next message is a plain yes (several
  from one reply are kept or dropped together; a reply that already asks for a yes
  to something else sets them aside and says so). Before 2026-11-30 Poe's wording
  was saved without the operator seeing it, and guidance wins over Poe's other
  instructions in every turn of its arenas. The agent reads them
  all through `POST /memory` (`{ guidance: "list" }`) and gives every turn the
  ones for its arena, as instructions. Until 2026-11-02 lessons and style notes
  were two tables sent only with Bluesky replies; both were copied in.
- **The backup log** (`src/memory-log.js`, `memory_versions`): every version
  of every private memory, handed over by the agent on each write
  (`POST /memory`, `{ log: ... }`), and of person notes from `storeMemory`.
  Kept 180 days, always keeping each document's newest. Forgetting someone
  drops every version that names them. It was seeded once from the agent's
  `/memory/snapshot`, which also moved the old dispatch-notes slot into guidance.
- **The weekly digest** (`src/memory-digest.js`): at `MEMORY_DIGEST_DAY` and
  `MEMORY_DIGEST_HOUR_UTC` (Sunday 18:00 UTC by default), a DM to the first
  `ADMIN_DIDS` operator saying what Poe remembered and forgot that week, and
  how its week went (`src/outcomes.js`): replies posted and how many were the
  fixed fallback, deliberate silences and failed turns, mentions the inbound
  gates dropped and drafts the outbound gates refused (by gate, with two of
  Poe's refused drafts cut to 90 characters), weather moments asked, posted and
  skipped, posts proposed in DMs and how they were answered, rounds of edits per
  dispatch issue, the voice habits (`src/voice-tells.js`) common in that week's
  replies against the week before, and any arena whose guidance is near or past
  the 40-item cap. None of it is shown to the model.
  `MEMORY_DIGEST=off` stops it. The same tick prunes the log daily and, on the
  first three days of a month, asks the agent's `/memory/rollup` to sum up the
  journals' last month.
- **The admin API** (`src/admin.js`, `/admin/` on the callback server): the
  website's admin page (`website/server/admin.ts`) reads state, guidance,
  people (with the handle each last mentioned Poe with, from the queue) and the
  backup log, changes guidance, naps or wakes Poe, reads and labels what Poe
  didn't say (below), and lists who Poe won't answer (`GET /admin/denylist`,
  the "won't answer" tab) and lifts one (`POST /admin/denylist` with `{ did }`). Every
  request needs `ADMIN_SHARED_SECRET` (never `DROPLET_SHARED_SECRET`; unset, it
  answers 503) and `x-atpotato-admin-did` naming an `ADMIN_DIDS` admin or Poe.
  Memory itself is edited through the agent's `/admin/memory`. Every route rides
  nginx's `location ^~ /admin/` block, so a new one needs nothing in nginx; the
  website's proxy lists each view and target it passes on, so a new one goes there.

### What Poe didn't say, on the admin page

Everything `npm run review` and `npm run weather` show over SSH about what Poe
didn't say is on the admin page's "what poe didn't say" tab, where an admin can
tap whether it was right. Five kinds, each one query in `src/admin.js`
(`OUTCOME_SQL`), with what stopped it as its `gate`:

| kind | rows | gate |
| --- | --- | --- |
| `gated` | mentions an inbound gate dropped (`queue`, `gated_out`) | the gate |
| `refused` | drafts an outbound gate refused (`rejections`, outbound), each draft its own row, with what happened after | the gate |
| `declined` | drafts that chose not to answer (`queue`, `declined`) | `non_answer` |
| `fallback` | the fixed "ask me again" replies (`FALLBACK_REPLIES`) sent after a rewrite was refused too | the gate that refused the rewrite |
| `weather` | weather moments `skipped`, `held`, `rejected` or `expired` (`weather_post`) | the gate, or the status when there wasn't one |

Bench samples (`voice-sample`) are left out. A mention shows its author's
handle, or, when it has none (a Jetstream match a gate dropped before it was
dispatched, which is when a handle is looked up), the handle that account last
mentioned Poe with. Nothing here asks the network.

- `GET /admin/outcomes?days=7&kind=&gate=&limit=100`: the rows in the last
  `days` (1 to 90), newest first, at most `limit` (up to 300), of one kind or
  all, by one gate or any; each with every admin's label on it. `counts` has
  every kind's rows by gate over the whole window, whatever the filters, and
  `total` how many match them.
- `POST /admin/label` `{ kind, refId, verdict, note? }`: an admin's verdict.
  `should_have_answered` or `good_call` for the four mention kinds,
  `should_have_posted` or `good_skip` for weather; `null` takes theirs off.
  One label per admin per row (`review_label`, keyed on `kind`, `ref_id`,
  `by_did`, in `src/db.js`), so tapping another verdict changes it. A row that
  doesn't exist is a 404.

`npm run -s export-labels` turns the labelled rows into eval cases, as JSON on
stdout (`-s` keeps npm's banner off it), or into a file given as
`npm run export-labels -- ~/labels.json`, with `--kind`, `--verdict` and
`--since` to narrow it. **These are people's real posts and the repo is
public.** Every case is marked `needsParaphrase: true` and carries a warning;
rewrite its text in your own words, keeping what made it hard, before it goes
anywhere near a fixture, and drop the marker only then. So the tool writes
nothing by default, refuses a path inside the checkout, and leaves out who said
it (no DID, handle or link: `source` names the row, for `npm run review`).
People on the denylist are left out too, since they asked to be left alone,
unless `--include-denylisted`.

## nginx

`/etc/nginx/sites-available/hook.atpota.to` forwards only exact paths to this
service; anything else is a 404 at nginx. Every agent → droplet endpoint needs
its own `location =` block, or the agent's call fails without reaching here:
`/callback`, `/dm-draft`, `/memory`, `/health`, `/like-proposal`,
`/dispatch/announce-proposal`, `/internal/bluesky-search`,
`/internal/scan-budget/claim`, `/internal/list-records-budget/claim` and
`/internal/scan-approval/request`. The dispatch's draft previews need a prefix
block, since each has its own token: `location ^~ /dispatch/preview/`. So does the
admin page's API (from the website, not the agent): `location ^~ /admin/`. Everything
else the drafts use comes on `/callback`. `/like-proposal` and the four `/internal/`
routes were missing until 2026-10-19, so Poe's Bluesky search, list_records,
collection scans and like proposals all failed in production before then.
