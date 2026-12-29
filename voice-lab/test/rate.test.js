import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPairs, tally, agreement, page, FEED_BREAK } from '../src/rate.js';
import { judgePairs, deriveTask } from '../src/judge.js';
import { chat, costOf, clean, parseJson, fakeChat, chatFor } from '../src/model.js';
import { tasks } from './helpers.js';

const CONDITIONS = ['production', 'current', 'voice:a', 'voice:b'];
const rows = tasks(12).flatMap((task) => CONDITIONS.map((condition) => ({
  condition, sample: 0, task: task.id, kind: 'weather', text: `${condition} wrote about ${task.id}`,
})));

test('a pair is always the same task written under two different conditions', () => {
  const pairs = buildPairs(rows, { max: 36, seed: 1 });
  assert.equal(pairs.length, 36);
  for (const p of pairs) {
    assert.notEqual(p.a.condition, p.b.condition);
    assert.ok(p.a.text.endsWith(p.task) && p.b.text.endsWith(p.task));
  }
  assert.deepEqual(pairs.map((p) => p.id), Array.from({ length: 36 }, (_, i) => i + 1));
});

test('every pairing of conditions gets its share, and no condition always sits on one side', () => {
  const pairs = buildPairs(rows, { max: 36, seed: 2 });
  const perPairing = new Map();
  const left = new Map();
  for (const p of pairs) {
    const key = [p.a.condition, p.b.condition].sort().join('|');
    perPairing.set(key, (perPairing.get(key) ?? 0) + 1);
    left.set(p.a.condition, (left.get(p.a.condition) ?? 0) + 1);
  }
  assert.equal(perPairing.size, 6);
  assert.deepEqual([...new Set(perPairing.values())], [6]);
  for (const name of CONDITIONS) assert.ok(left.get(name) > 2 && left.get(name) < 16, `${name} was on the left ${left.get(name)} times of 18`);
});

test('the same seed gives the same page, and a list of conditions narrows it', () => {
  assert.deepEqual(buildPairs(rows, { seed: 'pilot' }), buildPairs(rows, { seed: 'pilot' }));
  assert.notDeepEqual(buildPairs(rows, { seed: 'pilot' }), buildPairs(rows, { seed: 'other' }));
  const two = buildPairs(rows, { conditions: ['production', 'current'], max: 100 });
  assert.equal(two.length, 12);
  assert.ok(two.every((p) => ['production', 'current'].includes(p.a.condition)));
});

test('two identical posts are not a choice, so they are not a pair', () => {
  const same = [
    { condition: 'a', task: 't1', text: 'the same post' },
    { condition: 'b', task: 't1', text: 'the same post' },
  ];
  assert.equal(buildPairs(same).length, 0);
});

test('a pair of feeds is the same run of tasks, in order, as two conditions wrote them', () => {
  const order = tasks(12).map((t) => t.id);
  const pairs = buildPairs(rows, { feed: 4, max: 100, seed: 4, order });
  assert.equal(pairs.length, 18, 'three runs of four tasks for each of six pairings');
  for (const p of pairs) {
    assert.notEqual(p.a.condition, p.b.condition);
    assert.equal(p.tasks.length, 4);
    assert.deepEqual(p.tasks, order.slice(order.indexOf(p.tasks[0]), order.indexOf(p.tasks[0]) + 4), 'consecutive, oldest first');
    assert.deepEqual(p.a.posts, p.tasks.map((id) => `${p.a.condition} wrote about ${id}`));
    assert.deepEqual(p.b.posts, p.tasks.map((id) => `${p.b.condition} wrote about ${id}`));
    assert.equal(p.a.text, p.a.posts.join(FEED_BREAK));
  }
  assert.equal(buildPairs(rows, { feed: 4, max: 5, seed: 4, order }).length, 5);
  const html = page(pairs.slice(0, 2), tasks(12), { name: 'demo' });
  assert.ok(html.includes('Which feed would you rather follow?'));
});

test('a feed keeps one walk together: posts from two samples are never mixed', () => {
  const two = tasks(8).flatMap((task) => [0, 1].flatMap((sample) => ['x', 'y'].map((condition) => ({
    condition, sample, task: task.id, text: `${condition}${sample} on ${task.id}`,
  }))));
  for (const p of buildPairs(two, { feed: 4, max: 10, seed: 9 })) {
    for (const side of [p.a, p.b]) assert.equal(new Set(side.posts.map((t) => t.slice(0, 2))).size, 1);
  }
});

test('votes add up to who was preferred and who read as a machine', () => {
  const pairs = [
    { id: 1, task: 't1', a: { condition: 'x', text: '' }, b: { condition: 'y', text: '' } },
    { id: 2, task: 't2', a: { condition: 'y', text: '' }, b: { condition: 'x', text: '' } },
    { id: 3, task: 't3', a: { condition: 'x', text: '' }, b: { condition: 'y', text: '' } },
    { id: 4, task: 't4', a: { condition: 'x', text: '' }, b: { condition: 'y', text: '' } },
  ];
  const votes = [
    { pair: 1, pick: 'a', machineA: false, machineB: true },
    { pair: 2, pick: 'b', machineA: true, machineB: false },
    { pair: 3, pick: 'tie', machineA: false, machineB: false },
    { pair: 4, pick: 'b', machineA: false, machineB: false },
    { pair: 99, pick: 'a' }, // not a pair on this page
    { pair: 1, pick: 'maybe' }, // not a vote
  ];
  const result = tally(pairs, votes);
  assert.equal(result.votes, 4);
  const [first, second] = result.conditions;
  assert.equal(first.name, 'x');
  assert.equal(first.wins, 2.5);
  assert.equal(first.rate.mean, 0.625);
  assert.ok(first.rate.lo < 0.625 && first.rate.hi > 0.625);
  assert.equal(first.flagged, 0);
  assert.equal(second.name, 'y');
  assert.equal(second.flagged, 0.5);
  assert.deepEqual(result.versus, [{ first: 'x', second: 'y', firstWins: 2.5, n: 4 }]);
});

test('agreement counts the pairs two readers both read', () => {
  const person = [{ pair: 1, pick: 'a' }, { pair: 2, pick: 'b' }, { pair: 3, pick: 'tie' }];
  const judge = [{ pair: 1, pick: 'a' }, { pair: 2, pick: 'a' }, { pair: 4, pick: 'b' }];
  assert.deepEqual(agreement(person, judge), { n: 2, same: 0.5 });
});

test('the page shows the posts, not who wrote them, and a post cannot break out of it', () => {
  const pairs = [{ id: 1, task: 't01', a: { condition: 'voice:secret', text: 'one </script><script>alert(1)</script>' }, b: { condition: 'production', text: 'two' } }];
  const html = page(pairs, tasks(1), { name: 'demo' });
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.equal((html.match(/<script>/g) ?? []).length, 1);
  assert.equal((html.match(/<\/script>/g) ?? []).length, 1);
  // The names are in the page's data, for the tally at the end, and nowhere a reader sees before then.
  const visible = html.replace(/<script>[\s\S]*<\/script>/, '');
  assert.ok(!visible.includes('voice:secret'));
  assert.ok(html.includes('accounts that wrote a record'));
  assert.ok(!/https?:\/\//.test(html), 'the page loads nothing from the network');
});

test('a judge that only ever picks the first post is seen through', async () => {
  const pairs = buildPairs(rows, { max: 6, seed: 3 });
  const positional = async () => ({ text: '{"pick": "A", "machineA": false, "machineB": true, "why": "first"}', usage: { usd: 0.001 } });
  const { votes, usd } = await judgePairs(pairs, { model: 'fake:judge', chat: positional });
  assert.equal(votes.length, 6);
  assert.ok(votes.every((v) => v.pick === 'tie' && v.steady === false));
  assert.ok(votes.every((v) => !v.machineA && !v.machineB), 'a flag has to survive the swap too');
  assert.ok(Math.abs(usd - 0.012) < 1e-9);
});

test('a judge shown feeds is asked about feeds', async () => {
  const pairs = buildPairs(rows, { feed: 4, max: 2, seed: 4 });
  const seen = [];
  const chat = async ({ system, messages }) => { seen.push({ system, user: messages[0].content }); return { text: '{"pick": "tie"}', usage: { usd: 0 } }; };
  await judgePairs(pairs, { model: 'fake:judge', chat });
  assert.ok(seen.every((c) => c.system.includes('which feed you would rather follow') && c.user.startsWith('Feed A:')));
});

test('a judge that picks on the writing keeps its pick when the posts swap places', async () => {
  const pairs = buildPairs(rows, { conditions: ['production', 'current'], max: 6, seed: 3 });
  const prefersProduction = async ({ messages }) => {
    const [, a] = messages[0].content.match(/Post A:\n([\s\S]*?)\n\nPost B:/);
    return { text: `Sure: {"pick": "${a.startsWith('production') ? 'A' : 'B'}", "machineA": false, "machineB": false, "why": "x"}`, usage: { usd: 0 } };
  };
  const { votes } = await judgePairs(pairs, { model: 'fake:judge', chat: prefersProduction });
  assert.ok(votes.every((v) => v.steady));
  const result = tally(pairs, votes);
  assert.equal(result.conditions[0].name, 'production');
  assert.equal(result.conditions[0].rate.mean, 1);
});

test('a task made from a post keeps the post, and is refused if its facts leave a number out', async () => {
  const post = { at: '2026-12-20T16:00:10.000Z', text: 'a loud one: 41,513 accounts wrote records, 730 of them on tangled.org' };
  const good = async () => ({ text: '```json\n{"when": "Sunday 20 December, 16:00 UTC", "facts": ["accounts that wrote a record: 41,513", "tangled.org accounts: 730"], "mayTag": []}\n```', usage: { usd: 0.002 } });
  const made = await deriveTask(post, { model: 'fake:x', chat: good, kind: 'weather' });
  assert.equal(made.task.production, post.text);
  assert.equal(made.task.kind, 'weather');
  assert.equal(made.task.id, 'weather-2026-12-20-16-00');
  assert.equal(made.task.when, 'sunday 20 december, 16:00 utc');
  assert.equal(made.task.facts.length, 2);
  let calls = 0;
  const lossy = async () => { calls++; return { text: '{"when": "sunday", "facts": ["accounts that wrote a record: 41,513", "the forge was busy"], "mayTag": []}', usage: { usd: 0 } }; };
  assert.equal(await deriveTask(post, { model: 'fake:x', chat: lossy, kind: 'weather' }), null);
  assert.equal(calls, 2);
});

test('the model client sends what it was given, adds up the cost, and retries a busy gateway', async () => {
  const sent = [];
  const answers = [
    { status: 429, ok: false, json: async () => ({}) },
    { status: 200, ok: true, json: async () => ({ choices: [{ message: { content: ' hello ' } }], usage: { prompt_tokens: 12, completion_tokens: 3, cost: 0, market_cost: 0.004, surcharge_cost: 0.0001 } }) },
  ];
  const fetchImpl = async (url, init) => { sent.push({ url, init }); return answers[sent.length - 1]; };
  const out = await chat({ model: 'a/b', system: 'be brief', messages: [{ role: 'user', content: 'hi' }], reasoning: 'low', fetchImpl, key: 'test-key', retryMs: 1 });
  assert.equal(out.text, ' hello ');
  assert.deepEqual(out.usage, { in: 12, out: 3, usd: 0.0041 });
  assert.equal(sent.length, 2);
  const body = JSON.parse(sent[1].init.body);
  assert.deepEqual(body.messages, [{ role: 'system', content: 'be brief' }, { role: 'user', content: 'hi' }]);
  assert.equal(body.reasoning_effort, 'low');
  assert.ok(!('temperature' in body), 'a setting nobody chose is not sent');
  assert.equal(sent[1].init.headers.Authorization, 'Bearer test-key');
  assert.match(sent[1].url, /^https:\/\/ai-gateway\.vercel\.sh\//);
});

test('the model client fails plainly: no key, a refused request, an empty answer', async () => {
  await assert.rejects(chat({ model: 'a/b', messages: [], key: '' }), /AI_GATEWAY_API_KEY is not set/);
  const refused = async () => ({ status: 400, ok: false, json: async () => ({ error: { message: 'no such model' } }) });
  await assert.rejects(chat({ model: 'a/b', messages: [], key: 'k', fetchImpl: refused }), /400 .*no such model/);
  const empty = async () => ({ status: 200, ok: true, json: async () => ({ choices: [{ message: {}, finish_reason: 'length' }] }) });
  await assert.rejects(chat({ model: 'a/b', messages: [], key: 'k', fetchImpl: empty }), /returned no text \(finish: length\)/);
});

test('cost, cleaning and JSON reading', () => {
  assert.equal(costOf({ cost: 0.5 }), 0.5);
  assert.equal(costOf({ cost: 0, market_cost: 0.25, surcharge_cost: 0.05 }), 0.3);
  assert.equal(costOf(null), 0);
  assert.equal(clean('"a post"'), 'a post');
  assert.equal(clean('```\na post\n```'), 'a post');
  assert.equal(clean('Post: a post'), 'a post');
  assert.equal(clean('she said "hi" and "bye"'), 'she said "hi" and "bye"');
  assert.deepEqual(parseJson('here you go: {"a": [1, 2]} hope that helps'), { a: [1, 2] });
  assert.equal(parseJson('no json here'), null);
});

test('the stand-in model needs no network and writes to one template', async () => {
  assert.equal(chatFor('fake:template'), fakeChat);
  assert.equal(chatFor('anthropic/claude-opus-5'), chat);
  const a = await fakeChat({ model: 'fake:template', messages: [{ role: 'user', content: 'facts: 41,513 accounts' }] });
  const b = await fakeChat({ model: 'fake:template', messages: [{ role: 'user', content: 'facts: 9 accounts' }] });
  assert.ok(a.text.includes('41,513') && b.text.includes('9 accounts'));
  assert.equal(a.text.replace('41,513', '9'), b.text);
  assert.equal(a.usage.usd, 0);
});
