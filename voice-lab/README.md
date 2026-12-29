# Voice lab

Experiments on how to give Poe a voice of its own, and tests for telling
whether a change did.

This folder is a workbench. Nothing in it runs in production, nothing here
posts, and merging it deploys nothing. It exists because the way the voice has
been tuned so far has a ceiling: a habit gets noticed, a rule goes into
`bot/agent/instructions.md`, a detector goes into
`mentions/src/voice-tells.js`, the habit goes away, and the shape next to it
takes over. The detectors then read zero while the posts still sound like a
machine wrote them.

The lab changes two things about that loop.

1. **What is measured.** A named habit is a property of one post. What a
   reader hears as a machine is a property of the feed: the twentieth post
   built like the other nineteen. So the measures here are taken over batches,
   and none of them holds a list of phrases. They find a repeated build, a pet
   word or a lifted phrase by counting, including ones nobody has named yet.
2. **How a change is judged.** Each way of prompting is a condition. Every
   condition writes the same tasks from the same facts, each seeing its own
   earlier posts, and the batches are compared at one size with intervals and
   a noise floor. A person then reads the results blind. The numbers are
   stand-ins for that reading and are kept only as far as they agree with it.

## What gets measured

| | what it is | what it cannot see |
|---|---|---|
| **shared shape** | A post is reduced to its build: function words, punctuation and line breaks stay, content words become `_`, numbers `#`, app names `<app>`. This is the share of a post's 4-token runs of that build which another post in the batch also has. | A feed that is built differently each time and still says "shelf" in a third of its posts. |
| **shared phrases** | The same, on three-word phrases with only numbers and names masked. | Builds that repeat with new words. |
| **same opening / same ending** | Share of posts whose first, or last, four build tokens another post also has. | Anything in the middle. A face on the end of every post (trailing faces are set aside so the words can be compared). |
| **redundancy** | How much of the batch a compressor can throw away. | It moves little. Useful as a cross-check, not alone. |
| **length spread** | Standard deviation of post length over its mean. | Whether the lengths suit the thoughts. |
| **pet words** | Content words that a fifth of the batch uses and the facts did not supply. Found by counting. | Pet phrases split across different words. |
| **echo** | Share of a post's three-word phrases that are in the prompt it was written under and not in its facts. | A build copied from a sample post with the words changed (shared shape sees that). |
| **told apart** | A small classifier, trained on builds only, tries to tell two batches apart. 0.50 means it cannot. `contrast` also lists the builds that give a batch away, most telling first. | Whether being told apart is good. A new template is as easy to tell apart as a voice. |
| **facts kept** | Every number and name a post states has to be in the facts it was given. Rounding the way a person would say it is allowed. | A fact used the wrong way round. A figure worked out from two others is flagged the same as an invented one, so read before judging. |
| **format ok** | The channel's own rules: length, plain text, no link, hashtag or em dash. | |
| **blind votes** | A person picks between two posts, or two feeds, without knowing what wrote them. | Nothing. This is the measure the others answer to. |

Three rules for reading any of them:

- **A number means nothing alone.** English repeats itself. Read a batch
  beside a reference batch measured the same way: Poe's live posts, a
  person's posts, the `generic` condition.
- **Same size or no comparison.** Sharing rises with batch size, so every
  batch is measured 24 posts at a time, drawn again and again. The spread of
  those draws is the interval printed beside each number.
- **Know the noise floor.** Run a condition twice (`--samples 2`). The gap
  between the two runs is how much a number moves by chance, and a difference
  between two conditions that is no bigger is not a finding.

## The conditions

Each one is a claim about what shapes a voice, set up so the numbers can
refute it. The task, its facts and the recent posts are sent to the model
word for word the same under every condition. Only the instructions about how
to write change, or the number of drafts.

| condition | what the model is told | the question it answers |
|---|---|---|
| `production` | Nothing. This is the post that really went out for the task. | Where things stand. |
| `generic` | "Be friendly and engaging." | What does the model do by default? This is the yardstick to get away from. |
| `traits` | The first paragraph of Voice: bubbly, kind, extroverted. | Does a persona described by temperament differ from no persona? |
| `current` | Voice, the ban paragraph, Habits to break and the channel's skill sections, read from the real files at run time. | The baseline for every change. |
| `no-bans` | `current` without the three blocks that exist to suppress named shapes. | Are the bans what holds the voice up? |
| `no-examples` | `current` without the sample posts. | Are the samples the template? |
| `voice:<name>` | A voice written as what the writer does (`voices/<name>.md`), with no list of things to avoid. | Does a positive description do better than rules against? |
| `pool:<name>` | No description. A few posts drawn at random from a pool, different ones each call. | Can samples carry a voice if they rotate? |
| `a+b` | Two of the above together. | |
| `revise:<base>` | A draft, then a second call asked to rewrite it against the recent posts. | Can the model hear its own repetition? |
| `pick:<base>` | Four drafts, each nudged toward a different build. Code keeps the one least like the recent posts that keeps to the facts. | Does choosing in code do what asking in the prompt does not? |

The three files in `voices/` are trial material for the experiment, written to
be as different from each other as possible. They are not proposals for how
Poe should sound. That call is yours.

## Running an experiment

Node 22 or later, no dependencies. `fetch`, `baseline`, `contrast`, `report`,
`rate` and `votes` are free. `tasks`, `run` and `judge` call a model through
the Vercel AI Gateway with `AI_GATEWAY_API_KEY`, the same key and the same
model ids the bot uses, and print what the gateway says they cost.

```sh
cd voice-lab
npm test                                             # no network, no key

# 1. Reference batches. Other people's posts stay in data/, which git ignores.
npm run lab -- fetch poe.atpota.to someone.example
npm run lab -- baseline --people someone.example

# 2. Tasks. fixtures/ already holds 47 made from December's posts and 30 replies.
npm run lab -- tasks --from poe.atpota.to --since 2027-01-01 \
  --model anthropic/claude-haiku-5.5 --out fixtures/january.json

# 3. Write every task under every condition, twice.
npm run lab -- run --name trial --tasks fixtures/posts.json --samples 2 \
  --conditions production,generic,current,pick:current \
  --model anthropic/claude-opus-5 --reasoning high

# 4. Score it. --people takes fetched accounts or files in pools/.
npm run lab -- report trial --people someone.example --baseline current

# 5. Read it blind: single posts, then feeds. Each page hands back a votes file.
npm run lab -- rate trial --conditions production,current,pick:current
npm run lab -- rate trial --conditions production,current,pick:current --feed 6
npm run lab -- votes trial ~/Downloads/votes.json

# 6. Optional: a model's votes on the same pairs, to compare with yours.
npm run lab -- judge trial --model google/gemini-3-flash --feed
```

A run is resumable: if it stops, the same command picks up where it was. Use
the model production runs on. Voice does not carry between models, and a
result on one says little about another.

The two rating pages ask different questions. A pair of single posts asks
which post is better written. A pair of feeds, the same six tasks in a row
written two ways, asks which you would rather follow. Repetition only shows in
the second, and the pilot below has a case where the two disagree.

## Deciding

Written down before looking, so the result cannot choose its own bar. A
change is worth taking to production when all four hold:

1. Against `current` on the same tasks, the interval on shared shape or
   shared phrases leaves out zero, and the difference is more than twice the
   noise floor.
2. Facts kept and format ok are no lower than `current`.
3. No new pet word shows up in more than a fifth of posts.
4. In blind feed pairs, a person prefers it to `current`, with at least 30
   pairs read. If the votes and the numbers disagree, the votes win and the
   number that disagreed goes on the list of things not to trust.

Then confirm it where the lab cannot reach: in the real agent with
`bot/evals`, and after it ships with
`node mentions/src/tools/measure-voice.js --repo poe.atpota.to --since <date>`
beside `npm run lab -- baseline`.

## What the first pilot showed

Two runs on 29 December 2026: 47 tasks made from Poe's posts of 8 to 29
December (37 weather, 10 free-range), 13 conditions, each condition seeing its
own last 8 posts. One run on `deepseek/deepseek-v4.1-flash`, the default in
`bot/agent/lib/model.ts`, with two samples. One on
`anthropic/claude-haiku-5.5` with one. Reasoning high on both. Cost by the
gateway's figures: $0.94 and $0.78, plus $0.37 for the model judge and $0.02
to make the tasks. The outputs are in `runs/`, so `report` and `rate` work on
them without spending anything.

Lower is better in the first three columns of each group.

| | shared shape | same opening | pet words a post | facts kept | format ok | shared shape | same opening | pet words a post | facts kept | format ok |
|---|---|---|---|---|---|---|---|---|---|---|
| | **deepseek flash** | | | | | **claude haiku** | | | | |
| a person's posts | 0.04 | 0.00 | 0.00 | | | | | | | |
| `production` | 0.24 | 0.09 | 0.00 | 100% | 79% | | | | | |
| `generic` | 0.35 | 0.49 | 1.78 | 100% | 83% | 0.35 | 0.60 | 1.09 | 98% | 100% |
| `traits` | 0.38 | 0.68 | 2.54 | 100% | 73% | 0.41 | 0.89 | 2.40 | 98% | 89% |
| `current` | 0.20 | 0.06 | 0.00 | 88% | 97% | 0.24 | 0.07 | 0.00 | 100% | 98% |
| `no-bans` | 0.25 | 0.14 | 0.00 | 91% | 83% | 0.25 | 0.10 | 0.00 | 100% | 96% |
| `no-examples` | 0.19 | 0.06 | 0.00 | 93% | 96% | 0.26 | 0.15 | 0.00 | 100% | 91% |
| `voice:cellar` | 0.29 | 0.15 | 0.82 | 99% | 100% | 0.38 | 0.68 | 1.36 | 91% | 100% |
| `voice:fieldnotes` | 0.39 | 0.32 | 0.00 | 98% | 100% | 0.47 | 0.87 | 2.11 | 91% | 96% |
| `voice:bubbly` | 0.22 | 0.26 | 0.36 | 89% | 50% | 0.26 | 0.17 | 1.30 | 89% | 91% |
| `pool:poe.atpota.to` | 0.27 | 0.13 | 0.00 | 100% | 98% | 0.31 | 0.38 | 0.00 | 96% | 100% |
| `revise:current` | 0.20 | 0.05 | 0.00 | 91% | 97% | 0.24 | 0.05 | 0.00 | 100% | 94% |
| `pick:current` | 0.15 | 0.03 | 0.00 | 100% | 100% | 0.13 | 0.02 | 0.00 | 100% | 100% |
| `pick:voice:cellar` | 0.18 | 0.08 | 0.36 | 100% | 100% | 0.18 | 0.11 | 0.28 | 100% | 100% |

Each number comes with an interval of roughly ±0.05 on shared shape. The noise
floor on deepseek, from two samples of every condition, was 0.02 on shared
shape and 0.05 on same opening. Haiku had one sample, so it has no noise floor
of its own.

What can be said, with how sure:

- **A persona made of adjectives is the default register.** `traits` scored
  like `generic` on both models, and both locked onto a template within a few
  posts once they could see their own history: on haiku 89% of `traits` posts
  opened the same way. The classifier could tell `traits` from `generic` least
  of any condition (0.78 on deepseek, where the others were 0.94 to 1.00).
  This held on both models and is well outside the noise.
- **A stronger voice description made the posts more alike.** All three trial
  voices shared as much shape as `current` or more. `fieldnotes` turned into a
  ledger entry on both models. The descriptions also became a supply of words:
  under `cellar`, "shelf" was in 32% of deepseek's posts and "count" in 51% of
  haiku's; under `bubbly`, "potato" in 68% of haiku's. A voice that is easy to
  recognise and a feed that does not repeat itself are two different goals,
  and writing the first down did not buy the second. This held on both
  models. It is three voices written in one sitting, so it says that voice
  descriptions carry this risk, not that none can work.
- **Asking the model to fix its own repetition did nothing.**
  `revise:current` matched `current` on every measure on both models.
- **Drafting several and choosing in code was the only thing that lowered
  sameness.** `pick:current` against `current`, same tasks: shared shape down
  0.06 on deepseek and 0.10 on haiku, both intervals clear of zero, with facts
  kept and format at 100% because a draft that fails either is not chosen.
  Laid over a voice it cut that voice's sameness too (`cellar` 0.29 to 0.18,
  and 0.38 to 0.18). One caution matters here: the code picks using the same
  kind of count that shared shape reports, so part of this is the measure
  being optimised. Two things the picker never looks at moved with it: on
  haiku, shared phrases fell 0.08 and length spread rose 0.14, both clear of
  zero (on deepseek neither moved beyond noise), and laid over `cellar` it
  cut pet words a post from 0.82 to 0.36 and from 1.36 to 0.28. That is
  partial reassurance. The real check is the blind feed page.
- **One draft in ten stated a number its facts did not hold, on deepseek.**
  `current` kept to its facts in 88% of posts there (100% on haiku). Most of
  the misses were averages worked out from two given figures ("about 142
  each"). A few were not: one post restated a morning count from a post three
  days back in its own history as if it were today's. The check cannot tell
  those apart, which is why it lists what it flagged. Under `pick` it reads
  100% because a flagged draft is passed over.
- **The bans do a little, on one model.** Without them deepseek shared more
  shape (+0.08, interval clear of zero) and used an em dash in 13 of 94
  posts against none with them. On haiku removing them changed nothing
  measurable, and haiku wrote no em dashes either way. So they help against
  surface habits a given model has, which is also the kind of thing code can
  check after the fact.
- **The sample posts in the weather skill are not the template.**
  `no-examples` matched `current` on both models. This is weather and
  free-range posts only. The reply skill carries many more samples and was
  not run.
- **Samples drawn from Poe's own earlier posts made things worse**, on both
  models (+0.09 and +0.07 shared shape against `current`). A pool teaches what
  is in it.
- **Nothing came near a person.** The best batch shared three to four times
  the shape of the reference account. That gap is overstated by an unknown
  amount: the person was not writing 47 reports about record counts, and
  anyone doing that would repeat themselves more than they do in ordinary
  posts. The fair yardstick is posts written by a person from these same
  facts, which does not exist yet.

A model judge (`google/gemini-3-flash`, a different family from both writers)
read 40 single-post pairs and 20 feed pairs from the deepseek run. It has not
been checked against a person, 40% of its picks flipped when the two sides
swapped places, and each condition got 8 or 16 comparisons, so its rates have
intervals 40 to 50 points wide. It is here to show the method working and for one
observation: on single posts it preferred `voice:cellar` most (69%) and called
it machine-written 6% of the time; on feeds `voice:cellar` fell to 44% and was
called machine-written 38% of the time, while `pick:voice:cellar` rose to 75%
and 0%. That is the difference between the two pages, and the reason the feed
page exists.

## What this does not show

- **The lab tests the writing step by itself.** It hands the model a short
  list of facts. In production Poe calls tools, chooses what to look at and
  what to report, and carries a much longer prompt. `current` here is that
  prompt's voice sections, not the whole agent. The lab's `current` was also
  more varied than `production` on length (0.23 against 0.08 on deepseek),
  so the two are not the same thing and the gap between them is unexplained.
- **The model in production is set in the Vercel dashboard and is not known
  here.** If it is neither of the two tried, rerun before believing any of
  the above.
- **The tasks carry production's choices.** Each fact sheet holds what one
  real post chose to say, so a writer cannot pick a better angle than Poe
  did. A model read the facts out of each post; every sheet is checked in
  `test/fixtures.test.js` to cover its post's numbers and names, and one that
  had a comparison backwards was fixed by hand. There may be others.
- **The comparison against people is weak.** One reference account, and the
  "like the default, against people" column in the report is useless with it:
  it reads near 1.00 for every condition, production included, because it is
  telling subjects apart. The report says so when that happens.
- **Weather and free-range posts only.** `fixtures/replies.json` has 30 reply
  tasks with made-up asks and has not been run. Replies are where Poe's live
  numbers are closest to a person's, so the gains there may be smaller.
- **No person has voted.** Everything above is counts and one unchecked model
  judge.

## What it needs from you

1. **Read the two pages** for the pilot (`runs/pilot-deepseek/rate-post.html`
   and `rate-feed.html`, made by step 5 above) and load the votes. About 30
   feed pairs is where the intervals start to be useful. This settles whether
   the counts track what you hear.
2. **Write 30 or so posts by hand from the fact sheets** in
   `fixtures/posts.json`, in the voice you want, into `pools/<name>.txt`. That
   one file is three things: the fair yardstick the pilot lacks
   (`report --people <name>`), a pool that is not a model's own output
   (`pool:<name>`), and the clearest statement of the target there can be.
3. **Say which model is live**, and run the ladder on it.

## Layout

```
src/shape.js        a post reduced to its build
src/sameness.js     how much a batch is one post written over and over
src/vocab.js        pet words, and phrases lifted from the prompt
src/contrast.js     telling two batches apart, and what gives one away
src/fidelity.js     facts kept, format ok
src/stats.js        seeded sampling, intervals, paired differences
src/corpus.js       reading accounts' public posts; pools
src/conditions.js   the conditions, built from the real prompt files
src/model.js        one call through the AI Gateway; a stand-in for tests
src/run.js          every task under every condition, resumable
src/report.js       the scoring
src/rate.js         the blind pages and the vote count
src/judge.js        a model as reader; posts turned into tasks
src/cli.js          the commands
fixtures/           tasks: posts.json (from real posts), replies.json (made up)
voices/             trial voice descriptions
pools/              posts to draw samples from; yours go here
runs/               what each run wrote
data/               fetched posts; never committed
test/               node --test
```
