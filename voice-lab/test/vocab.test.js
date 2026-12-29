import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contentWords, petWords, echo, echoes } from '../src/vocab.js';
import { varied } from './helpers.js';

test('content words leave out function words, numbers and names', () => {
  assert.deepEqual([...contentWords('the 41,513 accounts on tangled.org wrote a shelf of records')].sort(), ['accounts', 'records', 'shelf', 'wrote']);
});

test('a word the writer keeps reaching for is found by counting, with no list to find it in', () => {
  const posts = [
    'counted the photos. a shelf of them, filling.',
    'nothing moved overnight, and the shelf is as it was',
    'tangled.org again: forty repos, one shelf',
    'a quiet tuesday for recipes',
    'the same shelf, a different jar',
    'somebody imported nine years of bookmarks',
    'three new apps and no shelf to put them on',
    'kettle on. counting later.',
    'the long archive finished at noon',
    'an ordinary hour',
  ];
  const found = petWords(posts);
  assert.deepEqual(found.top.map((p) => p.word), ['shelf']);
  assert.equal(found.top[0].share, 0.5);
  assert.equal(found.perPost, 0.5);
});

test('a word the facts handed over is nobody\'s pet', () => {
  const posts = Array.from({ length: 10 }, (_, i) => `the shelf held ${i + 3} jars and one lantern`);
  const givens = posts.map(() => 'things on the shelf, counted today: jars');
  const found = petWords(posts, givens);
  assert.deepEqual(found.top.map((p) => p.word).sort(), ['held', 'lantern']);
});

test('posts with nothing in common have no pet words', () => {
  assert.equal(petWords(varied(40, 2), [], { share: 0.5 }).top.length, 0);
});

test('echo finds the phrases a post took from its prompt, and forgives the ones its facts gave it', () => {
  const prompt = 'You are wary of anything that arrives all at once. You like the light under the door.';
  const given = 'accounts that moved today: 42';
  const lifted = echo('42 accounts moved today. i am wary of anything that arrives all at once', prompt, given);
  assert.ok(lifted.phrases.includes('arrives all at'));
  assert.ok(lifted.phrases.includes('wary of anything'));
  assert.ok(!lifted.phrases.some((p) => p.includes('moved')));
  assert.ok(lifted.share > 0.3 && lifted.share < 0.8);
  assert.equal(echo('42 accounts moved today, quietly', prompt, given).share, 0);
  assert.equal(echo('', prompt).share, 0);
});

test('echo matches whatever the number, since numbers are masked', () => {
  const prompt = 'A sample: 12 accounts wrote records today';
  assert.ok(echo('41,513 accounts wrote poems', prompt).phrases.includes('# accounts wrote'));
});

test('echoes over a batch gives the mean and the phrases lifted more than once', () => {
  const prompt = 'You keep things on the top shelf of the cellar.';
  const texts = ['it sits on the top shelf now', 'filed on the top shelf again', 'nothing to report'];
  const result = echoes(texts, texts.map(() => prompt));
  assert.ok(result.share > 0 && result.share < 1);
  assert.equal(result.top[0].phrase, 'on the top');
  assert.ok(Math.abs(result.top[0].share - 2 / 3) < 1e-9);
});
