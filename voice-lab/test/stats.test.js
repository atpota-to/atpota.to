import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rng, hash, shuffle, sample, mean, median, quantile, interval, auc, atSize, pairedDiff, wilson, spearman } from '../src/stats.js';

test('the random source repeats for a seed and differs between seeds', () => {
  const a = rng(5);
  const b = rng(5);
  const c = rng(6);
  const first = [a(), a(), a()];
  assert.deepEqual(first, [b(), b(), b()]);
  assert.notDeepEqual(first, [c(), c(), c()]);
  assert.ok(first.every((v) => v >= 0 && v < 1));
  assert.equal(hash('poe'), hash('poe'));
  assert.notEqual(hash('poe'), hash('pod'));
});

test('shuffle keeps every item and sample takes without replacement', () => {
  const items = Array.from({ length: 20 }, (_, i) => i);
  assert.deepEqual([...shuffle(items, rng(1))].sort((x, y) => x - y), items);
  const drawn = sample(items, 8, rng(2));
  assert.equal(drawn.length, 8);
  assert.equal(new Set(drawn).size, 8);
});

test('mean, median, quantile and interval', () => {
  assert.equal(mean([1, 2, 3, 6]), 3);
  assert.equal(median([5, 1, 3]), 3);
  assert.equal(quantile([0, 10], 0.5), 5);
  const span = interval([1, 2, 3, 4, 5]);
  assert.ok(span.lo <= span.mean && span.mean <= span.hi);
});

test('auc is 1 when every positive outscores every negative, 0 the other way, and a half for ties', () => {
  assert.equal(auc([3, 4], [1, 2]), 1);
  assert.equal(auc([1, 2], [3, 4]), 0);
  assert.equal(auc([1, 1], [1, 1]), 0.5);
  assert.equal(auc([2, 0], [1, 1]), 0.5);
});

test('atSize measures at one batch size and says how much the answer moves', () => {
  const items = Array.from({ length: 100 }, (_, i) => i);
  const size = (batch) => batch.length;
  assert.equal(atSize(items, size, { size: 24 }).mean, 24);
  const spread = atSize(items, (batch) => mean(batch), { size: 24, seed: 3 });
  assert.ok(spread.lo < spread.mean && spread.mean < spread.hi);
  assert.deepEqual(spread, atSize(items, (batch) => mean(batch), { size: 24, seed: 3 }));
  // A batch no bigger than the size is measured once, whole.
  assert.equal(atSize([1, 2, 3], size, { size: 24 }).draws, 1);
});

test('pairedDiff draws the same tasks from both sides', () => {
  const a = Array.from({ length: 60 }, (_, i) => i + 5);
  const b = Array.from({ length: 60 }, (_, i) => i);
  // Every draw differs by exactly 5, so the interval has no width: the task-to-task spread cancelled.
  const diff = pairedDiff(a, b, (batch) => mean(batch), { size: 24 });
  assert.ok(Math.abs(diff.mean - 5) < 1e-9 && Math.abs(diff.hi - diff.lo) < 1e-9);
  const same = pairedDiff(a, a, (batch) => mean(batch), { size: 24 });
  assert.equal(same.mean, 0);
});

test('wilson gives a proportion with an honest interval', () => {
  const half = wilson(5, 10);
  assert.equal(half.mean, 0.5);
  assert.ok(half.lo > 0.2 && half.lo < 0.3 && half.hi > 0.7 && half.hi < 0.8);
  const all = wilson(10, 10);
  assert.ok(all.lo < 1 && all.hi === 1);
  assert.ok(Number.isNaN(wilson(0, 0).mean));
});

test('spearman is 1 for the same order, -1 for the reverse, and needs three points', () => {
  assert.equal(spearman([1, 2, 3, 4], [10, 20, 30, 40]), 1);
  assert.equal(spearman([1, 2, 3, 4], [40, 30, 20, 10]), -1);
  assert.ok(Number.isNaN(spearman([1, 2], [2, 1])));
});
