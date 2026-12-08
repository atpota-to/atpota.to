import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

execFileSync("node", ["node_modules/typescript/bin/tsc", "--ignoreConfig", "agent/lib/bluesky.ts",
  "--outDir", ".eve/bluesky-test", "--module", "esnext", "--moduleResolution", "bundler",
  "--target", "es2022", "--skipLibCheck", "--types", "node"],
  { cwd: new URL("..", import.meta.url) });
const { MentionEvent, buildPrompt } = await import("../.eve/bluesky-test/bluesky.js");

const currentDid = "did:plc:bailey";
const thread = [{
  author: "brookie.blog",
  authorDid: "did:plc:brookie",
  you: false,
  text: "how many voted for me?",
}];
const event = {
  threadRoot: "at://did:plc:root/app.bsky.feed.post/root",
  postUri: "at://did:plc:bailey/app.bsky.feed.post/reply",
  authorDid: currentDid,
  authorHandle: "pds.dad",
  text: "how many votes do I have?",
  reason: "reply",
  attempt: 1,
  thread,
};

test("thread context can carry stable author DIDs while remaining backward compatible", () => {
  assert.equal(MentionEvent.safeParse(event).success, true);
  const legacy = { ...event, thread: [{ author: "brookie.blog", you: false, text: "hi" }] };
  assert.equal(MentionEvent.safeParse(legacy).success, true);
  assert.equal(MentionEvent.safeParse({ ...event, thread: [{ ...thread[0], authorDid: "brookie.blog" }] }).success, false);
});

test("the prompt binds this turn to its author and forbids transferring another participant's facts", () => {
  const prompt = buildPrompt(event);
  assert.match(prompt, /@pds\.dad \(did:plc:bailey\)/);
  assert.match(prompt, /@brookie\.blog \(did:plc:brookie\)/);
  assert.match(prompt, /Never transfer them to the/);
  assert.match(prompt, /look it up again using their DID above/);
});

test("the Bluesky workflow requires cursor exhaustion and honest partial results", () => {
  const skill = readFileSync(new URL("../agent/skills/bluesky-reply.md", import.meta.url), "utf8");
  assert.match(skill, /until there is no cursor left/);
  assert.match(skill, /label any count as partial/);
  assert.match(skill, /promise to continue later/);
  assert.match(skill, /post status updates instead of the answer/);
});

test("a reply may tag @dame.is, and the skill says when", () => {
  const prompt = buildPrompt(event);
  assert.match(prompt, /Name anyone else without the @\. The one exception is @dame\.is/);
  const skill = readFileSync(new URL("../agent/skills/bluesky-reply.md", import.meta.url), "utf8");
  assert.match(skill, /## When a thread needs dame/);
  assert.match(skill, /Any\nother @handle still gets the whole reply refused/);
});

const poe = { handle: "poe.atpota.to", did: "did:plc:poe" };

test("a post that names Poe in passing is described that way, and Poe may stay quiet", () => {
  const passing = { ...event, reason: "mention", address: "passing", account: poe };
  assert.equal(MentionEvent.safeParse(passing).success, true);
  const prompt = buildPrompt(passing);
  assert.match(prompt, /named you in the middle of their post, in passing/);
  assert.match(prompt, /reply only if the post asks you something or clearly invites you in/);
  assert.match(prompt, /call stay_quiet\nwith a short reason/);
  // The line that made every mention sound addressed is gone.
  assert.doesNotMatch(prompt, /is talking to you/);
  assert.match(prompt, /@poe\.atpota\.to in a post means you/);
  assert.match(prompt, /This post is by @pds\.dad \(did:plc:bailey\)/);
});

test("the people who run Poe are not taken as asking it something when they name it in passing", () => {
  const prompt = buildPrompt({ ...event, reason: "mention", address: "passing", operator: true });
  assert.match(prompt, /says to you as direction/);
  assert.match(prompt, /That is not them asking you anything/);
  assert.match(prompt, /stay_quiet/);
  // Speaking to Poe directly, they get the choice but not the passing caveat.
  const direct = buildPrompt({ ...event, reason: "mention", address: "opening", operator: true });
  assert.match(direct, /stay_quiet/);
  assert.doesNotMatch(direct, /That is not them asking you anything/);
});

test("a post that just saved a lesson or a voice note is never offered silence", () => {
  for (const extra of [{ lessonSaved: "say PDS, not server" }, { styleSaved: "fewer faces" }]) {
    const prompt = buildPrompt({ ...event, operator: true, ...extra });
    assert.doesNotMatch(prompt, /stay_quiet/);
  }
});

test("each address is described, and an unknown one falls back to the plain reason", () => {
  const said = (address, reason = "mention") => buildPrompt({ ...event, reason, address });
  assert.match(said("reply", "reply"), /They replied to one of your posts\./);
  assert.match(said("opening"), /at the start of their post, speaking to you/);
  assert.match(said("vocative"), /set off the way you'd call someone by name/);
  assert.match(said("named"), /then spoke to you by name/);
  assert.match(said("address_block"), /opens with several handles, yours among them/);
  assert.equal(MentionEvent.safeParse({ ...event, address: "something-new" }).success, true,
    "a kind the droplet adds first must not 400 every turn");
  assert.match(said("something-new"), /They mentioned you in a post\./);
  assert.match(buildPrompt(event), /They replied to one of your posts\./);
  assert.match(buildPrompt(event), /The person speaking to you now is @pds\.dad/);
});
