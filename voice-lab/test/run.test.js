import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run, readOutputs, readMeta, readTasks } from '../src/run.js';
import { score, format, markdown } from '../src/report.js';
import { loadKit } from '../src/conditions.js';
import { fakeChat } from '../src/model.js';
import { buildPairs } from '../src/rate.js';
import { tasks, varied } from './helpers.js';

const kit = loadKit();
const temp = () => mkdtempSync(join(tmpdir(), 'voice-lab-run-'));

// A model that answers with a numbered post and keeps a record of what it was asked.
function recording({ failOn = null, usd = 0.01 } = {}) {
  const calls = [];
  const chatImpl = async ({ system, messages }) => {
    calls.push({ system, user: messages[0].content });
    if (failOn != null && calls.length === failOn) throw new Error('the model fell over');
    const generic = system.startsWith('You write posts for Poe');
    return { text: `${generic ? 'generic' : 'voiced'} post number ${calls.length}`, usage: { in: 10, out: 5, usd }, ms: 1 };
  };
  return { calls, chatImpl };
}

test('a run writes every task under every condition, and production is the post that went out', async () => {
  const dir = temp();
  const list = tasks(5);
  const { calls, chatImpl } = recording();
  const result = await run({ name: 't', tasks: list, conditions: ['production', 'generic', 'traits'], model: 'fake:x', dir, kit, chatImpl });
  assert.equal(result.rows.length, 15);
  assert.equal(calls.length, 10);
  assert.equal(result.calls, 10);
  assert.ok(Math.abs(result.usd - 0.1) < 1e-9);
  const production = result.rows.filter((r) => r.condition === 'production');
  assert.deepEqual(production.map((r) => r.text), list.map((t) => t.production));
  assert.ok(production.every((r) => r.usd === 0));
  assert.equal(readMeta(dir).model, 'fake:x');
});

test('each condition is shown its own earlier posts, newest first, and nobody else\'s', async () => {
  const dir = temp();
  const { calls, chatImpl } = recording();
  await run({ name: 't', tasks: tasks(4), conditions: ['generic', 'traits'], model: 'fake:x', dir, kit, chatImpl, history: 2 });
  const rows = readOutputs(dir);
  const mine = rows.filter((r) => r.condition === 'traits').map((r) => r.text);
  const theirs = rows.filter((r) => r.condition === 'generic').map((r) => r.text);
  const last = calls.filter((c) => !c.system.startsWith('You write posts for Poe')).at(-1).user;
  assert.ok(last.indexOf(mine[2]) !== -1 && last.indexOf(mine[2]) < last.indexOf(mine[1]), 'newest first');
  assert.ok(!last.includes(mine[0]), 'only as many as `history` allows');
  assert.ok(theirs.every((t) => !last.includes(t)));
  const first = calls.find((c) => !c.system.startsWith('You write posts for Poe')).user;
  assert.ok(!first.includes('Your recent posts'));
});

test('samples repeat the whole walk, each with its own history', async () => {
  const dir = temp();
  const { chatImpl } = recording();
  const result = await run({ name: 't', tasks: tasks(3), conditions: ['production', 'generic'], model: 'fake:x', dir, kit, chatImpl, samples: 2 });
  assert.equal(result.rows.filter((r) => r.condition === 'generic').length, 6);
  assert.equal(result.rows.filter((r) => r.condition === 'production').length, 3, 'production is what it is, once');
  assert.deepEqual([...new Set(result.rows.filter((r) => r.condition === 'generic').map((r) => r.sample))].sort(), [0, 1]);
});

test('a run that stopped picks up where it was, and a finished run costs nothing to run again', async () => {
  const dir = temp();
  const list = tasks(5);
  const broken = recording({ failOn: 3 });
  await assert.rejects(run({ name: 't', tasks: list, conditions: ['generic'], model: 'fake:x', dir, kit, chatImpl: broken.chatImpl }), /run again to resume/);
  assert.equal(readOutputs(dir).length, 2);
  const mended = recording();
  const result = await run({ name: 't', tasks: list, conditions: ['generic'], model: 'fake:x', dir, kit, chatImpl: mended.chatImpl });
  assert.equal(mended.calls.length, 3);
  assert.equal(result.rows.length, 5);
  // The third post was written with the first two, from before the stop, in front of it.
  assert.ok(mended.calls[0].user.includes('generic post number 2'));
  const again = recording();
  await run({ name: 't', tasks: list, conditions: ['generic'], model: 'fake:x', dir, kit, chatImpl: again.chatImpl });
  assert.equal(again.calls.length, 0);
});

test('tasks are read oldest first, and a file without tasks is refused', () => {
  const dir = temp();
  const file = join(dir, 'tasks.json');
  writeFileSync(file, JSON.stringify([...tasks(3)].reverse()));
  assert.deepEqual(readTasks(file).map((t) => t.id), ['t01', 't02', 't03']);
  writeFileSync(file, '[]');
  assert.throws(() => readTasks(file), /holds no tasks/);
  writeFileSync(file, JSON.stringify([{ id: 'x' }]));
  assert.throws(() => readTasks(file), /lacks/);
});

test('the report tells a template from variety, flags the difference, and shows the noise floor', async () => {
  const dir = temp();
  const list = tasks(30);
  const tasksFile = join(dir, 'tasks.json');
  writeFileSync(tasksFile, JSON.stringify(list));
  // "fake:template" writes the same sentence around each task's first number.
  const pool = varied(200, 11);
  let n = 0;
  const chatImpl = async (args) => (args.system.startsWith('You write posts for Poe')
    ? fakeChat({ model: 'fake:template', messages: args.messages })
    : { text: pool[n++ % pool.length], usage: { in: 0, out: 0, usd: 0.001 }, ms: 0 });
  await run({ name: 'demo', tasks: list, tasksFile, conditions: ['production', 'generic', 'traits'], model: 'fake:template', dir, kit, chatImpl, samples: 2 });

  const scored = score(dir, { size: 24, kit });
  assert.equal(scored.batch, 24);
  assert.equal(scored.baseline, 'production');
  const by = Object.fromEntries(scored.conditions.map((c) => [c.name, c]));
  assert.ok(by.generic.measures.sharedShape.mean > by.production.measures.sharedShape.mean + 0.3);
  assert.ok(by.generic.measures.openingRepeat.mean > 0.9);
  assert.equal(by.generic.samples, 2);
  assert.ok(by.generic.measures.sharedShape.gap != null, 'two samples give a noise floor');
  assert.equal(by.production.measures.sharedShape.gap, null);
  assert.equal(by.generic.facts, 1, 'the template only ever states the task\'s own number');
  assert.equal(by.generic.format, 1);
  assert.ok(Math.abs(scored.usd - 0.06) < 1e-9);

  const generic = scored.diffs.find((d) => d.name === 'generic').measures.sharedShape;
  assert.ok(generic.lo > 0, 'the template shares more shape than production on the same tasks, beyond chance');
  const traits = scored.diffs.find((d) => d.name === 'traits').measures.sharedShape;
  assert.ok(traits.lo <= 0 && traits.hi >= 0, 'two varied batches differ by no more than chance');

  // The template's own words are found as pet words; a prompt it never quoted is not echoed.
  assert.ok(by.generic.vocab.pets.some((p) => p.word === 'busy' && p.share === 1));
  assert.ok(by.generic.vocab.petsPerPost > by.production.vocab.petsPerPost);
  assert.equal(typeof by.traits.vocab.echo, 'number');
  assert.deepEqual(scored.conditions.map((c) => c.name), ['production', 'generic', 'traits'], 'rows come in the order the run asked for');
  assert.ok(by.production.notGiven.length > 0, 'the made-up production posts state numbers their facts never held');

  const text = format(scored).join('\n');
  for (const name of ['production', 'generic', 'traits', 'noise floor', 'no person has read these yet', 'pet words']) assert.ok(text.includes(name), name);
  const md = markdown(scored);
  assert.ok(md.includes('## The same tasks, side by side') && md.includes(list[0].production.split('\n')[0]));
  assert.ok(!existsSync(join(dir, 'votes-post.json')));

  // Votes change what the report says: who was preferred, and whether the numbers agreed.
  const pairs = buildPairs(readOutputs(dir), { feed: 6, max: 9, seed: 1, order: list.map((t) => t.id) });
  const votes = pairs.map((p) => ({ pair: p.id, pick: p.a.condition === 'generic' ? 'b' : p.b.condition === 'generic' ? 'a' : 'tie', machineA: p.a.condition === 'generic', machineB: p.b.condition === 'generic' }));
  writeFileSync(join(dir, 'votes-feed.json'), JSON.stringify({ name: 'demo', pairs, votes }));
  const voted = score(dir, { size: 24, kit });
  assert.equal(voted.standings.length, 1);
  assert.equal(voted.standings[0].what, 'feeds, read by a person');
  assert.equal(voted.standings[0].conditions.at(-1).name, 'generic');
  assert.equal(voted.standings[0].conditions.at(-1).flagged, 1);
  assert.ok(!format(voted).join('\n').includes('no person has read these yet'));
});
