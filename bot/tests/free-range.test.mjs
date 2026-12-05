import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import test from "node:test";

// lib/free-range.ts and suggest_post, compiled as the other contract tests do, with the
// extensionless imports made loadable by Node and eve's import swapped for a stub.
const stub = (source) => `data:text/javascript,${encodeURIComponent(source)}`;
execFileSync("node", ["node_modules/typescript/bin/tsc", "--ignoreConfig", "agent/lib/free-range.ts",
  "agent/tools/suggest_post.ts", "--outDir", ".eve/free-range-test", "--rootDir", "agent",
  "--module", "esnext", "--moduleResolution", "bundler", "--target", "es2022", "--skipLibCheck", "--types", "node"],
  { cwd: new URL("..", import.meta.url) });
const out = new URL("../.eve/free-range-test/", import.meta.url);
function load(path, replacements) {
  let source = readFileSync(new URL(`${path}.js`, out), "utf8");
  for (const [from, to] of replacements) source = source.replace(from, to);
  writeFileSync(new URL(`${path}.mjs`, out), source);
  return import(new URL(`${path}.mjs`, out));
}
const lib = await load("lib/free-range", []);
const tool = (await load("tools/suggest_post", [
  ['from "eve/tools"', `from "${stub("export const defineTool = (v) => v;")}"`],
  ['from "../lib/free-range"', 'from "../lib/free-range.mjs"'],
])).default;

const operator = "did:plc:operator1";
const wanderCaller = { authenticator: "atpotato-droplet-free-range", principalType: "service", principalId: "atpotato-free-range",
  attributes: { wanderId: "fr-2026-12-04T15" } };
const dmCaller = { authenticator: "atpotato-droplet-dm", principalType: "user", principalId: operator,
  attributes: { dmId: "dm-42", operatorDid: operator } };
const ctx = (current) => ({ session: { id: "s1", auth: { initiator: current, current } } });

function withFetch(respond) {
  process.env.DROPLET_CALLBACK_URL = "https://droplet.example/callback";
  process.env.DROPLET_SHARED_SECRET = "shared";
  const original = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, init) => { requests.push({ url: String(url), init }); return respond(init); };
  return { requests, restore: () => { globalThis.fetch = original; } };
}

const request = {
  wanderId: "fr-2026-12-04T15", at: "2026-12-04T15:00:10Z", ideasAllowed: 2, waiting: 1,
  recent: [
    { id: 3, topic: "timeline", text: "a quote about lexicons", outcome: "declined", operatorSaid: "felt like a dunk",
      suggestedAt: "2026-12-03T21:00:00Z" },
    { id: 2, text: "the garden loves a storm", outcome: "posted", postedAt: "2026-12-03T15:20:00Z",
      engagement: { likes: 7, reposts: 1, replies: 2, quotes: 0 }, suggestedAt: "2026-12-03T15:05:00Z" },
  ],
};

test("a wander request is the droplet's exact shape, and nothing else", () => {
  assert.equal(lib.WanderRequest.safeParse(request).success, true);
  assert.equal(lib.WanderRequest.safeParse({ ...request, wanderId: "wx-1" }).success, false);
  assert.equal(lib.WanderRequest.safeParse({ ...request, extra: true }).success, false);
  assert.equal(lib.WanderRequest.safeParse({ ...request, recent: [{ ...request.recent[0], outcome: "loved" }] }).success, false);
});

test("the prompt says how many ideas, what is waiting, and what became of the recent ones", () => {
  const prompt = lib.buildWanderPrompt(request);
  assert.match(prompt, /^<wander id="fr-2026-12-04T15" at="2026-12-04T15:00:10Z">/);
  assert.match(prompt, /up to 2 posts, or none/);
  assert.match(prompt, /1 of your earlier ideas is still waiting/);
  assert.match(prompt, /#3 \(2026-12-03, timeline\): "a quote about lexicons"\n  the operator said no; they said: "felt like a dunk"/);
  assert.match(prompt, /#2 \(2026-12-03\): "the garden loves a storm"\n  the operator said yes and it was posted; 7 likes, 1 reposts, 2 replies, 0 quotes so far/);
  assert.doesNotMatch(prompt, /asked for this wander/);
  assert.match(lib.buildWanderPrompt({ ...request, guidance: "look at games" }), /The operator asked for this wander, and said:\nlook at games/);
  assert.match(lib.buildWanderPrompt({ ...request, recent: [] }), /first wander/);
});

test("suggests for the wander the droplet started, on the callback URL", async () => {
  const f = withFetch(() => Response.json({ accepted: true, id: 12, note: "suggested as idea #12, not posted." }));
  try {
    const result = await tool.execute({ text: "a thought", topic: "a thought", wanderId: "fr-forged" }, ctx(wanderCaller));
    assert.equal(f.requests[0].url, "https://droplet.example/callback");
    assert.equal(f.requests[0].init.headers["x-atpotato-secret"], "shared");
    assert.deepEqual(JSON.parse(f.requests[0].init.body),
      { wanderId: "fr-2026-12-04T15", freeRangeIdea: { text: "a thought", topic: "a thought" } },
      "the wander comes from the session, whatever the model passes");
    assert.deepEqual(result, { suggested: true, id: 12, note: "suggested as idea #12, not posted." });
  } finally { f.restore(); }
});

test("in an operator DM it can change an idea; in a wander it can't", async () => {
  const f = withFetch(() => Response.json({ accepted: true, id: 13 }));
  try {
    assert.deepEqual(await tool.execute({ text: "shorter", revises: 12 }, ctx(dmCaller)), { suggested: true, id: 13 });
    assert.deepEqual(JSON.parse(f.requests[0].init.body),
      { dmId: "dm-42", operatorDid: operator, freeRangeIdea: { text: "shorter", revises: 12 } });
    const inWander = await tool.execute({ text: "shorter", revises: 12 }, ctx(wanderCaller));
    assert.equal(inWander.suggested, false);
    assert.equal(f.requests.length, 1);
  } finally { f.restore(); }
});

test("refuses everywhere else without calling the service", async () => {
  const f = withFetch(() => { throw new Error("must not be called"); });
  try {
    const bluesky = { authenticator: "atpotato-droplet", principalType: "user", principalId: "did:plc:someone",
      attributes: { did: "did:plc:someone", postUri: "at://did:plc:someone/app.bsky.feed.post/1" } };
    const weather = { authenticator: "atpotato-droplet-weather", principalType: "service", principalId: "atpotato-weather-watch",
      attributes: { momentId: "wx-1", kind: "daily" } };
    const badWander = { ...wanderCaller, attributes: { wanderId: "dd-2026-12-04" } };
    const spoofed = { ...dmCaller, principalId: "did:plc:someoneelse" };
    for (const caller of [bluesky, weather, badWander, spoofed, undefined]) {
      assert.equal((await tool.execute({ text: "hi" }, ctx(caller))).suggested, false);
    }
    assert.equal(f.requests.length, 0);
  } finally { f.restore(); }
});

test("a refusal comes back as its reason; errors are reported, not thrown", async () => {
  for (const [respond, reason] of [
    [() => Response.json({ accepted: false, reason: "a post can quote a post or carry a link card, not both" }),
      "a post can quote a post or carry a link card, not both"],
    [() => new Response(null, { status: 503 }), "free range is switched off"],
    [() => new Response(null, { status: 409 }), "this session can't suggest posts any more"],
    [() => new Response(null, { status: 429 }), "too many tries in this session; stop suggesting for now"],
    [() => { throw new Error("network down"); }, "service unavailable"],
  ]) {
    const f = withFetch(respond);
    try {
      assert.deepEqual(await tool.execute({ text: "hi" }, ctx(wanderCaller)), { suggested: false, reason });
    } finally { f.restore(); }
  }
});

test("the wander's last word goes to the droplet's log, keyed so a repeat does nothing", async () => {
  const f = withFetch(() => Response.json({ ok: true }));
  try {
    await lib.postWanderDone({ key: "s1:t1", wanderId: "fr-2026-12-04T15", text: "looked at lexicons, nothing grabbed me" });
    assert.deepEqual(JSON.parse(f.requests[0].init.body),
      { key: "s1:t1", freeRangeDone: { wanderId: "fr-2026-12-04T15", text: "looked at lexicons, nothing grabbed me" } });
  } finally { f.restore(); }
});
