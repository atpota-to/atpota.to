// vocab.js
// The words a writer keeps coming back to, and where they came from.
//
// shape.js blanks out content words on purpose, so it cannot see a writer who
// builds every post differently and still puts "shelf" in seven of ten. Two
// measures cover that, and like the others neither holds a list of words:
//
//   pet words   content words that a fifth of the batch uses and that the
//               post's facts did not hand over. Found by counting.
//   echo        how much of a post's phrasing is lifted from the prompt that
//               asked for it: the voice description's own images, a sample
//               post's turn of phrase. A voice written down in words is a
//               supply of words, and a model spends them.
//
// Both need to know what the task gave the writer, so that "accounts" and
// "records" in a post about accounts and records count against nobody.
//
// Pure.

import { FUNCTION_WORDS, words, ngrams } from './shape.js';
import { mean } from './stats.js';

const isContent = (w) => /^[a-z][a-z'-]{2,}$/.test(w) && !FUNCTION_WORDS.has(w);

/** The distinct content words of a text: no function words, numbers or names. */
export function contentWords(text) {
  return new Set(words(text).filter(isContent));
}

/**
 * Pet words in a batch: { perPost, top }.
 *
 * `givens[i]` is the text post i was written from (its facts), or nothing. A
 * word is a pet word when at least `share` of the posts use it without having
 * been given it, and at least three do. `perPost` is the mean number of pet
 * words in a post, and `top` lists them with the share of posts that use each.
 */
export function petWords(texts, givens = [], { share = 0.2, top = 8 } = {}) {
  const own = texts.map((text, i) => {
    const given = contentWords(givens[i] ?? '');
    return new Set([...contentWords(text)].filter((w) => !given.has(w)));
  });
  const uses = new Map();
  for (const set of own) for (const w of set) uses.set(w, (uses.get(w) ?? 0) + 1);
  const floor = Math.max(3, Math.ceil(share * texts.length));
  const pets = new Map([...uses].filter(([, n]) => n >= floor));
  return {
    perPost: own.length ? mean(own.map((set) => [...set].filter((w) => pets.has(w)).length)) : 0,
    top: [...pets].sort((a, b) => b[1] - a[1]).slice(0, top).map(([word, n]) => ({ word, share: n / texts.length })),
  };
}

const phrases = (text) => ngrams(words(text), 3).filter((g) => g.split(' ').some(isContent));

/**
 * The share of a post's three-word phrases that are in its prompt and were
 * not in its facts, with the phrases themselves: { share, phrases }. Numbers
 * and names are masked, so "# accounts wrote" matches whatever the count.
 */
export function echo(text, prompt, given = '') {
  const mine = new Set(phrases(text));
  if (!mine.size) return { share: 0, phrases: [] };
  const source = new Set(phrases(prompt));
  const handed = new Set(phrases(given));
  const lifted = [...mine].filter((g) => source.has(g) && !handed.has(g));
  return { share: lifted.length / mine.size, phrases: lifted };
}

/**
 * Echo over a batch: { share, top }, the mean share and the phrases lifted
 * most often, each with the share of posts that lifted it.
 */
export function echoes(texts, prompts, givens = [], { top = 8 } = {}) {
  const each = texts.map((text, i) => echo(text, prompts[i] ?? '', givens[i] ?? ''));
  const uses = new Map();
  for (const e of each) for (const g of e.phrases) uses.set(g, (uses.get(g) ?? 0) + 1);
  return {
    share: each.length ? mean(each.map((e) => e.share)) : 0,
    top: [...uses].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).slice(0, top).map(([phrase, n]) => ({ phrase, share: n / texts.length })),
  };
}
