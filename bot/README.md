# bot

This is an [eve](https://eve.dev) agent bootstrapped with [`eve init`](https://eve.dev/docs/reference/cli#eve-init).

## Getting started

First, run the development server:

```bash
eve dev
```

The development TUI opens an interactive session where you can send messages to your agent.

Start by editing `agent/instructions.md` to define the agent's identity, purpose, tone, and response guidelines. Configure its model and runtime behavior in `agent/agent.ts`.

Add capabilities under `agent/`, including tools, connections, channels, skills, subagents, and schedules. eve reloads your changes as you work.

## Testing Poe's voice locally

Poe's personality lives in `agent/instructions.md` (the Voice section) and its
Bluesky format and sample replies in `agent/skills/bluesky-reply.md`.

### Setup, once

eve needs Node 24 or newer.

```bash
npm install
npx eve link        # pick the Poe project; pulls model credentials into .env.local
```

To hear the voice production hears, copy `AGENT_MODEL` and `AGENT_REASONING`
from the Vercel project's environment variables into `.env.development.local`.
eve reads that file after `.env.local`, so its values win, and every `.env*`
file is gitignored. Without them the model falls back to the default in
`agent/lib/model.ts`.

If production has `ANTHROPIC_API_KEY` set, Claude models (`anthropic/...`) skip
the AI Gateway and call Anthropic directly with that key. Copy it into the same
file to match production; leave it out to keep local calls on the gateway.

### Chat with it

```bash
npx eve dev
```

Running locally, the chat previews Bluesky mode: each message is treated as a
post that mentions Poe, with the same reply rules, faces and length target as
Bluesky (see `agent/lib/preview.ts`). Nothing is posted; only the bluesky
channel ever hands a draft to the droplet. Use `/reset` between unrelated tests.

- `POE_PREVIEW=off npx eve dev` gives the plain chat without Bluesky rules.
- `npx eve dev https://<deployment>` talks to a deployment, which never
  previews, so it is always the plain chat.

A preview reply is the raw draft. The droplet still strips faces from anything
over 200 characters and splits long drafts into posts before they go out.

### Measure the habits

One reply can't show a tic; a batch can. `agent/instructions.md` lists the habits
Poe is to break ("Habits to break"), and the droplet's `measure-voice` tool counts
them across everything Poe has posted, straight from its public repo:

```bash
cd ../mentions
node src/tools/measure-voice.js --repo poe.atpota.to --since 2026-11-10
node src/tools/measure-voice.js --repo poe.atpota.to --since 2026-11-10 --show contrast
```

Run it before and after a change to the voice (`--until` the day it deployed,
then `--since` that day) and compare the rates. It needs Node 22 and nothing
else. On the day the habits were written down, 2026-11-10, the replies since
October stood at: a thing explained by what it isn't in 14%, a question on the
end in 17%, "honestly" or "promise" in 7%.

The sample replies in the skills are held to the same rules, because Poe copies
their sentence shapes: `tests/voice-samples.test.mjs` fails when a sample carries
a habit. Run it after editing a sample.

### Run the evals

```bash
npx eve eval bluesky          # the Bluesky voice evals
npx eve eval --tag voice      # every voice eval
npx eve eval                  # everything
```

Each eval is a real model turn plus judge calls, so each run costs a little.
The judge model is set in `evals/evals.config.ts`. Results print per check;
the full record of a run lands in `.eve/evals/<timestamp>/`. Judge checks are
soft by default: a low score shows as `scored` rather than failed unless you
pass `--strict`.

The Bluesky evals build their input with the same `buildPrompt()` the bluesky
channel uses and send it through the local chat, so they never call the
droplet. They cannot see the droplet's post-processing or anything gated on the
bluesky channel itself, such as person memory.

`evals/bluesky/judgment.eval.ts` checks whether Poe replies at all. Each post in
`judgment-cases.ts` is labelled `reply` (staying quiet would be too reluctant),
`quiet` (replying would be the mistake) or `either` (recorded, not graded). Each
case also notes whether the droplet's gates let it through today. The model is
not deterministic, so run each case more than once to get a rate:

```bash
JUDGMENT_RUNS=3 npx eve eval --tag judgment
npx eve eval --tag should-reply      # only the reluctance side
npx eve eval --tag should-quiet      # only the judgment side
```

A turn counts as quiet when Poe calls `stay_quiet` or writes nothing. Models
often write a line such as "(staying quiet)" after the call. The channel drops
that text, so the evals don't count it.

In CI the evals run only by hand, from the Actions tab ("Evals", `.github/workflows/evals.yml`),
with `--strict` so a low judge score fails the run. They need the `AI_GATEWAY_API_KEY`
repository secret. The unit tests and typecheck run on every pull request (`test.yml`).

### Changing the model

`AGENT_MODEL` is set in the Vercel dashboard and goes live on the next deploy, with
nothing in between to check it. Voice is not portable between models, and neither is
tool calling. Before switching:

1. Run the Evals workflow with the candidate in its `model` input. Every eval should pass
   under `--strict`.
2. Draft real replies with the candidate through the real outbound gates, with nothing
   posted: on the droplet, `node --env-file=.env src/tools/sample.js questions.json` in
   `mentions/`, with `AGENT_URL` pointing at a deployment that runs the candidate
   (`src/tools/sample.js` says what it costs).
3. Count the habits in those drafts with `measure-voice` (above), and compare them with
   the current model's rates.
4. Check that the gateway tags the candidate `vision` if Poe should keep seeing images
   (`agent/lib/model.ts`).

### Test the real Bluesky route (optional)

To send a fake mention through `POST /bluesky/mention` exactly as the droplet
does, first make sure nothing can reach the real droplet or memory store. Add
to `.env.development.local`:

```
DROPLET_CALLBACK_URL=http://localhost:8787/draft
DROPLET_SHARED_SECRET=local-test-secret
BLOB_READ_WRITE_TOKEN=
BLOB_STORE_ID=
EVE_MEMORY_BLOB_READ_WRITE_TOKEN=
EVE_MEMORY_BLOB_STORE_ID=
VERCEL=
```

Then, in three terminals:

```bash
# 1. print whatever Poe would hand the droplet
node -e 'require("http").createServer((q,s)=>{let b="";q.on("data",c=>b+=c);q.on("end",()=>{try{const j=JSON.parse(b);console.log("\n"+q.url+"\n"+(j.text??JSON.stringify(j)))}catch{console.log(q.url,b)}s.writeHead(200,{"content-type":"application/json"});s.end("{}")})}).listen(8787,()=>console.log("catching drafts on :8787"))'

# 2. the agent
npx eve dev --logs all

# 3. send a mention (needs jq); expect 202, then the draft in terminal 1
uri="at://did:plc:localtester/app.bsky.feed.post/t$(date +%s)"
curl -s -o /dev/null -w "%{http_code}\n" -X POST http://localhost:2000/bluesky/mention \
  -H 'content-type: application/json' -H 'x-atpotato-secret: local-test-secret' \
  -d "$(jq -n --arg uri "$uri" --arg text "@poe.atpota.to what's your favorite atmosphere app" '{
    threadRoot:$uri, postUri:$uri, authorDid:"did:plc:localtester",
    authorHandle:"tester.example", text:$text, reason:"mention", attempt:1,
    account:{handle:"poe.atpota.to", did:"did:plc:6qw63oash3jfnpykvpbwnq5z"}}')"
```

A 401 means the secret does not match (restart `eve dev` after editing env
files). Tools that depend on the droplet, like Bluesky search, come back empty
against the catcher.

## Learn more

To learn more about eve, explore these resources:

- [eve documentation](https://eve.dev/docs) — learn about eve's features and authoring APIs.
- [Build an Agent tutorial](https://eve.dev/docs/tutorial/first-agent) — build and deploy an agent step by step.
- [eve on GitHub](https://github.com/vercel/eve) — view the source and contribute.

## Deploy on Vercel

Deploy your agent to [Vercel](https://vercel.com) from the project root:

```bash
eve deploy
```

`eve deploy` links a Vercel project if needed and deploys the agent to production. See the [eve deployment documentation](https://eve.dev/docs/guides/deployment/vercel) for authentication, environment variables, and deployment options.
