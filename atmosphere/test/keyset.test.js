// A set of 53-bit keys in a typed array (the identities plc-watch.js only needs to have seen).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { didKey } from '../src/host-activity.js';
import { KeySet, MAX_SLOTS } from '../src/keyset.js';

test('KeySet: holds what it was given, and nothing else, as it grows', () => {
  const set = new KeySet({ slots: 8 });
  const keys = Array.from({ length: 5000 }, (_, i) => didKey(`did:plc:in${i}`));
  for (const k of keys) assert.equal(set.add(k), true);
  assert.equal(set.size, 5000);
  assert.ok(set.keys.length >= 8192, 'it doubled its way up');
  for (const k of keys) assert.equal(set.has(k), true);
  for (let i = 0; i < 5000; i++) assert.equal(set.has(didKey(`did:plc:out${i}`)), false);
  // adding one again changes nothing
  assert.equal(set.add(keys[0]), true);
  assert.equal(set.size, 5000);
});

test('KeySet: keys that share a slot sit side by side, and 0 is a key like any other', () => {
  const set = new KeySet({ slots: 8, maxSlots: 8 });
  // 3, 11 and 19 all start at slot 3; 7 and 15 at the last slot, so 15 wraps round to the first
  for (const k of [3, 11, 19, 7, 15]) assert.equal(set.add(k), true);
  for (const k of [3, 11, 19, 7, 15]) assert.equal(set.has(k), true);
  for (const k of [27, 23, 8, 0]) assert.equal(set.has(k), false);
  assert.equal(set.add(0), true);
  assert.equal(set.has(0), true);
  assert.equal(set.size, 6);
});

test('KeySet: full at three quarters of its most slots, and says so rather than grow', () => {
  const set = new KeySet({ slots: 4, maxSlots: 8 });
  for (let k = 1; k <= 6; k++) assert.equal(set.add(k * 1000 + 1), true);
  assert.equal(set.add(7001), false);
  assert.equal(set.has(7001), false);
  assert.equal(set.size, 6);
  assert.equal(set.keys.length, 8);
  // what's in it already is still in it
  assert.equal(set.add(1001), true);
  assert.throws(() => new KeySet({ slots: 6 }), /powers of two/);
  // the default holds a day of the directory rewriting accounts in bulk in under 17 MB
  assert.equal(MAX_SLOTS * 8, 16_777_216);
});
