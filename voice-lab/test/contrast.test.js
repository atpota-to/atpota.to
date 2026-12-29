import { test } from 'node:test';
import assert from 'node:assert/strict';
import { features, train, separability, likeness, distinguishing } from '../src/contrast.js';
import { templated, varied } from './helpers.js';

test('features are shapes, so they carry no topic', () => {
  assert.deepEqual(features('41,513 accounts wrote records today'), features('9 people shared recipes today'));
});

test('two batches written differently can be told apart', () => {
  const result = separability(templated(60), varied(60));
  assert.ok(result.mean > 0.9, `got ${result.mean}`);
});

test('two halves of one batch cannot', () => {
  const posts = varied(160, 7);
  const result = separability(posts.slice(0, 80), posts.slice(80));
  assert.ok(result.mean > 0.35 && result.mean < 0.65, `got ${result.mean}`);
});

test('a trained scorer puts unseen posts on the right side', () => {
  const score = train(templated(40, 1), varied(40, 1));
  assert.ok(score(templated(1, 50)[0]) > score(varied(1, 50)[0]));
});

test('likeness places a batch between the default register and people', () => {
  const machine = templated(60, 1);
  const people = varied(60, 1);
  const stillMachine = likeness(templated(30, 9), { toward: machine, away: people });
  const likePeople = likeness(varied(30, 9), { toward: machine, away: people });
  assert.ok(stillMachine.mean > 0.9, `a batch in the default register reads as it: ${stillMachine.mean}`);
  assert.ok(likePeople.mean < 0.65, `a batch written like the people does not: ${likePeople.mean}`);
  assert.ok(stillMachine.ceiling > 0.9);
});

test('the tells are found, not listed: the planted shape comes out on top', () => {
  const found = distinguishing(templated(60), varied(60), { top: 8 });
  assert.ok(found.length > 0);
  assert.ok(found.every((f) => f.z > 0 && f.inA >= 3));
  // The template opens "a _ in the _ : # _ wrote". Nothing told the code to look for that.
  assert.ok(found.some((f) => f.shape.includes(':') || f.shape.includes('in the')), JSON.stringify(found.map((f) => f.shape)));
  assert.ok(found.some((f) => typeof f.example === 'string' && f.example.length > 0));
});

test('nothing sets a batch apart from itself', () => {
  const posts = varied(60, 3);
  assert.deepEqual(distinguishing(posts, posts, { top: 5 }).filter((f) => f.z > 2), []);
});
