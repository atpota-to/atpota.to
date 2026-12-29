import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MEASURES, sameness, samenessAt, samenessDiff, closeness, closenessScore } from '../src/sameness.js';
import { templated, varied } from './helpers.js';

test('a batch written to one template scores as more of the same than a varied batch, on every measure', () => {
  const same = sameness(templated(24));
  const mixed = sameness(varied(24));
  for (const m of MEASURES) {
    if (m.better === 'lower') assert.ok(same[m.key] > mixed[m.key], `${m.key}: ${same[m.key]} should be above ${mixed[m.key]}`);
    else assert.ok(same[m.key] < mixed[m.key], `${m.key}: ${same[m.key]} should be below ${mixed[m.key]}`);
  }
  assert.equal(same.openingRepeat, 1);
});

test('no measure holds a list of phrases: a template nobody has seen before is caught the same way', () => {
  const novel = Array.from({ length: 24 }, (_, i) => `zorp the ${['glim', 'vant', 'quoll', 'mirk'][i % 4]} under ${i + 3} wexes; zorp again, and then the ${['fen', 'holt', 'brae'][i % 3]}`);
  const scores = sameness(novel);
  assert.ok(scores.sharedShape > 0.8);
  assert.equal(scores.openingRepeat, 1);
});

test('changing only the numbers changes nothing but the lengths', () => {
  const a = ['41,513 accounts wrote records today', 'i counted 12 photos and went home'];
  const b = ['9 accounts wrote records today', 'i counted 4,000 photos and went home'];
  const { lengthSpread: lengthsA, ...restA } = sameness(a);
  const { lengthSpread: lengthsB, ...restB } = sameness(b);
  assert.deepEqual(restA, restB);
  assert.notEqual(lengthsA, lengthsB);
});

test('every measure describes itself, for the report', () => {
  for (const m of MEASURES) {
    assert.ok(m.key && m.label && m.about);
    assert.ok(['lower', 'higher'].includes(m.better));
  }
});

test('batches of different sizes are compared at one size', () => {
  const small = samenessAt(templated(30, 1), { size: 24, seed: 1 });
  const large = samenessAt(templated(120, 2), { size: 24, seed: 1 });
  assert.equal(small.sharedShape.size, 24);
  assert.equal(large.sharedShape.size, 24);
  // Same writer, so the same answer whatever the batch it was drawn from.
  assert.ok(Math.abs(small.sharedShape.mean - large.sharedShape.mean) < 0.1);
  assert.ok(large.sharedShape.lo <= large.sharedShape.mean && large.sharedShape.mean <= large.sharedShape.hi);
});

test('a paired difference is clear between a template and variety, and zero against itself', () => {
  const a = templated(40);
  const b = varied(40);
  const diff = samenessDiff(a, b, 'sharedShape', { size: 24 });
  assert.ok(diff.lo > 0, 'the whole interval sits above zero');
  assert.equal(samenessDiff(a, a, 'sharedShape', { size: 24 }).mean, 0);
});

test('closeness says how much of a draft the earlier posts already hold', () => {
  const earlier = templated(8, 3);
  const copy = templated(1, 4)[0];
  const fresh = 'nobody wrote a recipe before noon. then one person wrote eleven.';
  assert.ok(closeness(copy, earlier).overlap > 0.8);
  assert.equal(closeness(copy, earlier).sameOpening, true);
  assert.ok(closeness(fresh, earlier).overlap < 0.3);
  assert.ok(closenessScore(copy, earlier) > closenessScore(fresh, earlier));
  assert.equal(closenessScore(fresh, []), 0);
});
