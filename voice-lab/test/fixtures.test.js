import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { LAB } from '../src/corpus.js';
import { readTasks, readMeta, readOutputs } from '../src/run.js';
import { checkFidelity } from '../src/fidelity.js';
import { userMessage } from '../src/conditions.js';
import { words, ngrams } from '../src/shape.js';
import { mean } from '../src/stats.js';

const posts = readTasks(join(LAB, 'fixtures', 'posts.json'));
const replies = readTasks(join(LAB, 'fixtures', 'replies.json'));

test('there are enough tasks to measure a batch of 24 with some left out of each draw', () => {
  assert.ok(posts.length >= 30, `${posts.length} post tasks`);
  assert.ok(replies.length >= 30, `${replies.length} reply tasks`);
});

test('every task has an id of its own, a kind, and facts written as plain lines', () => {
  const all = [...posts, ...replies];
  assert.equal(new Set(all.map((t) => t.id)).size, all.length);
  for (const t of all) {
    assert.ok(['weather', 'wander', 'reply'].includes(t.kind), t.id);
    assert.ok(t.facts.every((f) => typeof f === 'string' && f.trim() && !f.includes('\n')), t.id);
    assert.ok(!JSON.stringify(t).includes('\u2014'), `${t.id} holds an em dash`);
  }
  for (const t of posts) assert.ok(t.facts.length >= 2 && t.at && t.when && t.production, t.id);
  for (const t of replies) assert.ok(t.ask && !t.production, t.id);
});

test('a writer is never asked to do with less than production had', () => {
  // Every number and name in the post that went out is in the facts made from it.
  for (const t of posts) {
    const result = checkFidelity(t.production, t);
    assert.ok(result.ok, `${t.id}: the facts lack ${[...result.numbers, ...result.names].join(', ')}`);
  }
});

test('the facts do not hand the writer production\'s own wording', () => {
  // Share of the production post's four-word runs that the fact sheet repeats.
  const rate = (t) => {
    const mine = new Set(ngrams(words(t.production), 4));
    const given = new Set(ngrams(words(t.facts.join(' . ')), 4));
    return mine.size ? [...mine].filter((g) => given.has(g)).length / mine.size : 0;
  };
  const rates = posts.map(rate);
  assert.ok(mean(rates) < 0.1, `mean ${mean(rates).toFixed(3)}`);
  assert.ok(Math.max(...rates) < 0.5, `worst ${Math.max(...rates).toFixed(2)}`);
});

test('every task turns into a message a model can be asked', () => {
  for (const t of [...posts, ...replies]) {
    const message = userMessage(t, ['an earlier post']);
    assert.ok(message.length > 40 && !message.includes('undefined'), t.id);
    if (t.production) assert.ok(!message.includes(t.production.slice(0, 40)), `${t.id} shows the writer the post it is being compared with`);
  }
});

test('the pilot runs kept in runs/ can still be scored: every post belongs to a task that exists', () => {
  const known = new Set(posts.map((t) => t.id));
  for (const name of readdirSync(join(LAB, 'runs'))) {
    const dir = join(LAB, 'runs', name);
    if (!existsSync(join(dir, 'meta.json'))) continue;
    const meta = readMeta(dir);
    assert.ok(existsSync(meta.tasksFile), `${name} points at tasks that are gone: ${meta.tasksFile}`);
    const rows = readOutputs(dir);
    assert.ok(rows.length > 0, `${name} holds no posts`);
    if (meta.tasksFile.endsWith(join('fixtures', 'posts.json'))) {
      const stray = rows.filter((r) => !known.has(r.task));
      assert.equal(stray.length, 0, `${name} has posts for tasks no longer in fixtures/posts.json`);
    }
  }
});
