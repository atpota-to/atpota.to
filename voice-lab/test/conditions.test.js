import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { section, loadKit, condition, userMessage, rules, readVoice, MOVES } from '../src/conditions.js';
import { LAB } from '../src/corpus.js';
import { tasks, templated, varied } from './helpers.js';

// A lab folder of the test's own, with one voice and one pool in it.
function tempLab() {
  const lab = mkdtempSync(join(tmpdir(), 'voice-lab-'));
  mkdirSync(join(lab, 'voices'));
  mkdirSync(join(lab, 'pools'));
  writeFileSync(join(lab, 'voices', 'plain.md'), '# How you write\n\nYou write one plain sentence.');
  writeFileSync(join(lab, 'pools', 'mine.txt'), `// a note that is not a post\n${varied(20, 5).join('\n---\n')}`);
  return lab;
}

const kit = loadKit();
const lab = tempLab();
const SINGLE = ['generic', 'traits', 'current', 'no-bans', 'no-examples', 'voice:plain', 'pool:mine', 'voice:plain+pool:mine'];
const recorder = (answer = () => 'a post') => {
  const calls = [];
  const chat = async (system, user) => {
    calls.push({ system, user });
    return { text: typeof answer === 'function' ? answer(calls.length - 1, user) : answer, usage: { usd: 0 } };
  };
  return { calls, chat };
};

test('section takes the text under a heading, up to the next heading of its level', () => {
  const md = '# One\n\nfirst\n\n## Inner\n\ninside\n\n# Two\n\nsecond';
  assert.equal(section(md, '# One'), 'first\n\n## Inner\n\ninside');
  assert.equal(section(md, '## Inner'), 'inside');
  assert.equal(section(md, '# Missing'), null);
});

test('the production prompt still has every section the lab cuts it into', () => {
  // If this fails, a heading in bot/agent was renamed: update loadKit to match.
  assert.match(kit.identity, /^You are Poe/);
  assert.match(kit.bans, /^Never use em dashes/);
  assert.match(kit.habits, /Habits to break/);
  assert.ok(kit.traits.length > 100 && kit.voice.includes(kit.traits));
  assert.ok(!kit.voice.includes('Never use em dashes'));
  for (const group of [kit.weather, kit.wander, kit.reply]) {
    for (const [name, text] of Object.entries(group)) assert.ok(text.length > 200, `${name} is too short to be the real section`);
  }
});

test('every condition builds a prompt for every kind of task', () => {
  for (const kind of ['weather', 'wander', 'reply']) {
    const task = tasks(1, kind)[0];
    for (const spec of [...SINGLE, 'revise:current', 'pick:voice:plain', 'pick6:current']) {
      const system = condition(spec, { kit, lab }).system(task, { sample: 0 });
      assert.ok(system.includes(rules(kind)), `${spec} for ${kind} ends with the channel rules`);
    }
  }
});

test('an unknown condition, voice or pool says so', () => {
  assert.throws(() => condition('nonsense', { kit, lab }), /no condition called/);
  assert.throws(() => condition('voice:nobody', { kit, lab }), /no voice called/);
  assert.throws(() => condition('pool:nobody', { kit, lab }).system(tasks(1)[0], {}), /no pool called/);
});

test('every single-call condition asks the model the same thing: only the system prompt differs', async () => {
  const task = tasks(1)[0];
  const history = ['an earlier post', 'one before\n\nthat'];
  const asked = new Set();
  const systems = new Set();
  for (const spec of SINGLE) {
    const { calls, chat } = recorder();
    await condition(spec, { kit, lab }).run(task, { history, sample: 0, chat });
    assert.equal(calls.length, 1);
    asked.add(calls[0].user);
    systems.add(calls[0].system);
  }
  assert.equal(asked.size, 1);
  assert.equal([...asked][0], userMessage(task, history));
  assert.equal(systems.size, SINGLE.length);
});

test('the user message holds the facts and the recent posts, and none of the production post', () => {
  const task = tasks(1)[0];
  const message = userMessage(task, ['an earlier post']);
  for (const fact of task.facts) assert.ok(message.includes(fact));
  assert.ok(message.includes('an earlier post'));
  assert.ok(!message.includes(task.production));
  assert.ok(userMessage(tasks(1, 'reply')[0]).includes('They wrote:'));
});

test('the ablations remove what they say they remove', () => {
  const weather = tasks(1)[0];
  const reply = tasks(1, 'reply')[0];
  const system = (spec, task) => condition(spec, { kit, lab }).system(task, {});
  assert.ok(system('current', weather).includes('Habits to break'));
  assert.ok(system('current', weather).includes('Never use em dashes'));
  assert.ok(system('current', weather).includes('## Examples'));
  assert.ok(!system('no-bans', weather).includes('Habits to break'));
  assert.ok(!system('no-bans', weather).includes('Never use em dashes'));
  assert.ok(!system('no-bans', weather).includes('Never the same post twice'));
  assert.ok(system('no-bans', weather).includes('## Examples'));
  assert.ok(!system('no-examples', weather).includes('## Examples'));
  assert.ok(system('no-examples', weather).includes('Habits to break'));
  assert.ok(system('current', reply).includes('## The voice'));
  assert.ok(!system('no-examples', reply).includes('## The voice'));
  assert.ok(!system('generic', weather).includes('potato'));
});

test('a voice condition holds the voice and none of the production voice text', () => {
  const system = condition('voice:plain', { kit, lab }).system(tasks(1)[0], {});
  assert.ok(system.includes('You write one plain sentence.'));
  assert.ok(!system.includes(kit.traits));
  assert.ok(!system.includes('Habits to break'));
});

test('a pool hands over different posts each time, and the same ones for the same call', () => {
  const [first, second] = tasks(2);
  const pool = condition('pool:mine:5', { kit, lab });
  const drawn = (task, sample) => pool.system(task, { sample }).match(/<post>[\s\S]*?<\/post>/g);
  assert.equal(drawn(first, 0).length, 5);
  assert.deepEqual(drawn(first, 0), drawn(first, 0));
  assert.notDeepEqual(drawn(first, 0), drawn(second, 0));
  assert.notDeepEqual(drawn(first, 0), drawn(first, 1));
  assert.ok(!pool.system(first, { sample: 0 }).includes('a note that is not a post'));
});

test('a pool too small to draw from says so', () => {
  assert.throws(() => condition('pool:mine:50', { kit, lab }).system(tasks(1)[0], {}), /needs at least 50/);
});

test('revise drafts, then rewrites with the draft in front of it; with no history it only drafts', async () => {
  const task = tasks(1)[0];
  const withHistory = recorder((i) => (i === 0 ? 'the draft' : 'the rewrite'));
  const result = await condition('revise:current', { kit, lab }).run(task, { history: ['an earlier post'], sample: 0, chat: withHistory.chat });
  assert.equal(withHistory.calls.length, 2);
  assert.ok(withHistory.calls[1].user.includes('the draft'));
  assert.equal(result.text, 'the rewrite');
  const alone = recorder('the draft');
  const first = await condition('revise:current', { kit, lab }).run(task, { history: [], sample: 0, chat: alone.chat });
  assert.equal(alone.calls.length, 1);
  assert.equal(first.text, 'the draft');
});

test('pick asks for several drafts and code takes the freshest one that keeps to the facts', async () => {
  const task = tasks(1)[0];
  const history = templated(6, 3);
  const drafts = [
    templated(1, 8)[0].replace(/\d[\d,]*/, '40,000'), // built like every recent post
    'nobody had written a recipe by noon. then one person wrote eleven of them. 99,999 accounts', // fresh, with a number nobody gave it
    'quiet until noon, and then tangled.org filled up with new repos', // fresh and true to the facts
    history[0], // a recent post again
  ];
  const { calls, chat } = recorder((i) => drafts[i]);
  const result = await condition('pick:voice:plain', { kit, lab }).run(task, { history, sample: 0, chat });
  assert.equal(calls.length, 4);
  assert.equal(result.text, drafts[2]);
  assert.equal(result.candidates.length, 4);
  assert.equal(result.candidates.find((c) => c.text === drafts[1]).ok, false);
  // Each draft was nudged a different way.
  assert.equal(new Set(calls.map((c) => c.user)).size, 4);
  assert.equal(new Set(calls.map((c) => c.system)).size, 1);
});

test('the nudges and the trial voices say what to do, never what to avoid', () => {
  const banning = /\b(never|avoid|don't|do not use|do not write|no more)\b/i;
  for (const move of MOVES) assert.ok(!banning.test(move.text), move.text);
  const voices = readdirSync(join(LAB, 'voices')).filter((f) => f.endsWith('.md'));
  assert.ok(voices.length >= 2);
  for (const file of voices) {
    const text = readVoice(file.replace(/\.md$/, ''));
    assert.ok(text.length > 300, `${file} is too short to describe a voice`);
    assert.ok(!banning.test(text), `${file} lists something to avoid; a voice here is written as what the writer does`);
    assert.ok(!text.includes('\u2014'), `${file} holds an em dash`);
  }
  assert.ok(readFileSync(join(LAB, 'voices', voices[0]), 'utf8').startsWith('# How you write'));
});
