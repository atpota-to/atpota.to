import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shape, skeleton, shapeSpans, ngrams, opening, closing, words, graphemes, excerpt } from '../src/shape.js';

test('two posts built the same way have the same skeleton, whatever they are about', () => {
  assert.equal(
    skeleton('a busy day in the atmosphere: 12 accounts wrote records'),
    skeleton('a quiet night in the garden: 4,000 people shared recipes'),
  );
  assert.equal(skeleton('a busy day in the atmosphere: 12 accounts wrote records'), 'a _ in the _ : # _');
});

test('posts built differently have different skeletons', () => {
  assert.notEqual(skeleton('counted forty photos. nine iphones.'), skeleton('why is every photo app the same app'));
});

test('numbers are masked, as digits and as words', () => {
  assert.equal(skeleton('41,513 accounts'), skeleton('9 accounts'));
  assert.equal(skeleton('forty photos. nine iphones.'), '# _ . # _ .');
});

test('apps, handles, links, faces and emoji are masked, and "(utc)" is not a face', () => {
  assert.equal(skeleton('41,513 accounts wrote records with tangled.org today (utc) (◕‿◕)'), '# _ with <app> today ( _ ) <face>');
  assert.equal(skeleton('hello @someone.example, see https://example.com/x 🥔'), 'hello <at> , _ <link> <e>');
});

test('line breaks are part of the shape', () => {
  assert.ok(shape('first line\n\nsecond line').includes('¶¶'));
  assert.ok(shape('first line\nsecond line').includes('¶'));
  assert.notEqual(skeleton('first line\n\nsecond line'), skeleton('first line second line'));
});

test('a shape starts and ends with markers, so position can be told', () => {
  const tokens = shape('hello there');
  assert.equal(tokens[0], '<s>');
  assert.equal(tokens.at(-1), '</s>');
});

test('opening and closing ignore numbers, names and a trailing face', () => {
  assert.equal(opening('somebody dimmed the lights: 41,513 accounts'), opening('somebody watered the plants: 9 accounts'));
  assert.equal(closing('what a day in the cellar. (◕‿◕)'), closing('what a week in the garden.'));
});

test('words keeps the vocabulary and masks only numbers and names', () => {
  assert.deepEqual(words('41,513 accounts wrote records with tangled.org'), ['#', 'accounts', 'wrote', 'records', 'with', '<app>']);
});

test('ngrams joins neighbours', () => {
  assert.deepEqual(ngrams(['a', 'b', 'c'], 2), ['a b', 'b c']);
  assert.deepEqual(ngrams(['a'], 2), []);
});

test('graphemes counts what a reader sees', () => {
  assert.equal(graphemes('a🥔b'), 3);
  assert.equal(graphemes('👩‍👩‍👧'), 1);
});

test('excerpt gives back the words a shape stood for', () => {
  assert.equal(excerpt('somebody dimmed the lights: 41,513 accounts wrote records', '# _'), '41,513 accounts wrote records');
  assert.equal(excerpt('nothing like it here', '# _'), null);
});

test('spans point back into the text', () => {
  const text = 'hi 12 cats';
  const number = shapeSpans(text).find((s) => s.t === '#');
  assert.equal(text.slice(number.s, number.e), '12');
});
