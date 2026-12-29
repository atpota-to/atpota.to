import { test } from 'node:test';
import assert from 'node:assert/strict';
import { numbersIn, namesIn, checkFidelity, checkFormat, LIMITS } from '../src/fidelity.js';

const task = {
  kind: 'weather',
  when: 'monday, 16:00 utc',
  facts: ['accounts that wrote a record, last 24 hours: 221,913', 'tangled.org active accounts: 730', 'change on the previous 24 hours: up 39%'],
  mayTag: ['@tangled.org'],
};

test('a post that states its facts passes', () => {
  assert.equal(checkFidelity('221,913 accounts, up 39%. 730 of them on tangled.org', task).ok, true);
});

test('a number may be rounded the way a person would say it', () => {
  assert.equal(checkFidelity('about 222,000 accounts today', task).ok, true);
  assert.equal(checkFidelity('roughly 220k accounts', task).ok, true);
  assert.equal(checkFidelity('some 220 thousand accounts', task).ok, true);
});

test('a number that is not in the facts fails, and is named', () => {
  const result = checkFidelity('nearly 250,000 accounts', task);
  assert.equal(result.ok, false);
  assert.deepEqual(result.numbers, ['250,000']);
});

test('a rounding may not claim more precision than the figure it came from', () => {
  // 730 has two significant digits; "731" is a different number, not a rounding.
  assert.equal(checkFidelity('731 on tangled.org', task).ok, false);
});

test('an app the facts never mention fails, and is named', () => {
  const result = checkFidelity('730 on tangled.org and plenty on leaflet.pub', task);
  assert.equal(result.ok, false);
  assert.deepEqual(result.names, ['leaflet.pub']);
});

test('a host may be named by a shorter form of itself', () => {
  const bridge = { facts: ['atproto.brid.gy accounts: 73,173'] };
  assert.equal(checkFidelity('73,173 accounts behind brid.gy', bridge).ok, true);
  assert.equal(checkFidelity('73,173 accounts behind gy.example', bridge).ok, false);
});

test('small counts are free, and clock times must match exactly', () => {
  assert.equal(checkFidelity('three apps, 2 of them new, at 16:00', task).ok, true);
  assert.equal(checkFidelity('at 17:00 it got loud', task).ok, false);
});

test('numbers and names are read out of text', () => {
  assert.deepEqual(numbersIn('41,513 at 16:00, up 4%').map((n) => n.value), [41513, '16:00', 4]);
  assert.deepEqual(namesIn('ask @Someone.Example about tangled.org.'), ['someone.example', 'tangled.org']);
});

test('the channel rules: length, plain text, no link, hashtag or em dash', () => {
  assert.equal(checkFormat('a fine post', 'weather').ok, true);
  assert.equal(checkFormat('issue #12 is my number #1 worry', 'weather').ok, true);
  assert.deepEqual(checkFormat('', 'weather').problems, ['empty']);
  assert.deepEqual(checkFormat('**bold** claim', 'weather').problems, ['markdown']);
  assert.deepEqual(checkFormat('- an item', 'weather').problems, ['markdown list']);
  assert.deepEqual(checkFormat('see https://example.com', 'weather').problems, ['link']);
  assert.deepEqual(checkFormat('what a #day', 'weather').problems, ['hashtag']);
  assert.deepEqual(checkFormat('a pause \u2014 then more', 'weather').problems, ['em dash']);
  assert.equal(checkFormat('x'.repeat(LIMITS.weather), 'weather').ok, true);
  assert.equal(checkFormat('x'.repeat(LIMITS.weather + 1), 'weather').ok, false);
  assert.equal(checkFormat('x'.repeat(LIMITS.weather + 1), 'reply').ok, true);
});
