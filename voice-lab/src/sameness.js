// sameness.js
// How much a batch of posts is one post written over and over.
//
// Uniformity is what a reader hears as a machine, and it lives in the batch,
// not in any one post: each of twenty posts opening "<a scene>: <a count>
// accounts wrote..." is a fine post. So every number here is a property of a
// batch, and none of them knows a single phrase to look for.
//
// A batch's numbers mean nothing alone. English repeats itself: "in the" is in
// half of everything. Read them beside a batch of posts by people (corpus.js)
// measured the same way at the same size (stats.js, atSize).
//
// Pure.

import { gzipSync } from 'node:zlib';
import { shape, words, ngrams, opening, closing, graphemes } from './shape.js';
import { mean, atSize, pairedDiff } from './stats.js';

// A batch is measured hundreds of times over when it is subsampled, so what is
// read out of a post is kept and read once.
const kept = (read) => {
  const seen = new Map();
  return (text) => {
    if (!seen.has(text)) seen.set(text, read(text));
    return seen.get(text);
  };
};
const shapeGrams = kept((t) => new Set(ngrams(shape(t), 4)));
const wordGrams = kept((t) => new Set(ngrams(words(t), 3)));
const opens = kept((t) => opening(t, 4));
const closes = kept((t) => closing(t, 4));
const masked = kept((t) => words(t).join(' '));
const lengthOf = kept(graphemes);

/**
 * For each post, the share of its n-grams that another post in the batch also
 * has; then the mean over posts. `gramsOf` gives a post's set of n-grams.
 */
function sharedRate(texts, gramsOf) {
  const sets = texts.map(gramsOf);
  const seenIn = new Map();
  for (const set of sets) for (const g of set) seenIn.set(g, (seenIn.get(g) ?? 0) + 1);
  const rates = sets.filter((set) => set.size).map((set) => {
    let shared = 0;
    for (const g of set) if (seenIn.get(g) > 1) shared++;
    return shared / set.size;
  });
  return rates.length ? mean(rates) : 0;
}

/** The share of posts whose key (an opening, a closing) another post has too. */
function repeatRate(texts, key) {
  const keys = texts.map(key);
  const count = new Map();
  for (const k of keys) if (k) count.set(k, (count.get(k) ?? 0) + 1);
  return keys.length ? keys.filter((k) => k && count.get(k) > 1).length / keys.length : 0;
}

/**
 * The measures, each a function of a batch. All but `lengthSpread` rise as the
 * batch gets more alike; `better` says which way is good.
 */
export const MEASURES = [
  {
    key: 'sharedShape',
    label: 'shared shape',
    about: 'share of a post\'s 4-token shapes that another post in the batch also has',
    better: 'lower',
    of: (texts) => sharedRate(texts, shapeGrams),
  },
  {
    key: 'sharedWords',
    label: 'shared phrases',
    about: 'share of a post\'s 3-word phrases (numbers and names masked) that another post also has',
    better: 'lower',
    of: (texts) => sharedRate(texts, wordGrams),
  },
  {
    key: 'openingRepeat',
    label: 'same opening',
    about: 'share of posts whose first 4 shape tokens open another post too',
    better: 'lower',
    of: (texts) => repeatRate(texts, opens),
  },
  {
    key: 'closingRepeat',
    label: 'same ending',
    about: 'share of posts whose last 4 shape tokens end another post too',
    better: 'lower',
    of: (texts) => repeatRate(texts, closes),
  },
  {
    key: 'redundancy',
    label: 'redundancy',
    about: 'how much of the batch a compressor can throw away: 1 - gzip size / raw size',
    better: 'lower',
    of: (texts) => {
      const raw = Buffer.from(texts.map(masked).join('\n'));
      return raw.length ? 1 - gzipSync(raw, { level: 9 }).length / raw.length : 0;
    },
  },
  {
    key: 'lengthSpread',
    label: 'length spread',
    about: 'how much post lengths vary: standard deviation / mean',
    better: 'higher',
    of: (texts) => {
      const lens = texts.map(lengthOf);
      const m = mean(lens);
      return m ? Math.sqrt(mean(lens.map((x) => (x - m) ** 2))) / m : 0;
    },
  },
];

const measure = (key) => {
  const found = MEASURES.find((m) => m.key === key);
  if (!found) throw new Error(`no measure called "${key}"`);
  return found;
};

/** Every measure of one batch, as plain numbers, at whatever size it is. */
export function sameness(texts) {
  const batch = texts.map((t) => String(t ?? '').trim()).filter(Boolean);
  return Object.fromEntries(MEASURES.map((m) => [m.key, m.of(batch)]));
}

/**
 * Every measure of one batch at a fixed size, each { mean, lo, hi }. This is
 * the form to compare batches in: see stats.js, atSize.
 */
export function samenessAt(texts, options = {}) {
  const batch = texts.map((t) => String(t ?? '').trim()).filter(Boolean);
  return Object.fromEntries(MEASURES.map((m) => [m.key, atSize(batch, m.of, options)]));
}

/**
 * One measure's difference between two batches that answer the same tasks in
 * the same order: a - b, { mean, lo, hi }. See stats.js, pairedDiff.
 */
export function samenessDiff(a, b, key, options = {}) {
  return pairedDiff(a, b, measure(key).of, options);
}

/**
 * How close a new post is to a set of earlier ones: the largest share of its
 * 4-token shapes that any one earlier post holds, plus whether it opens or ends
 * like one. 0 is nothing in common. This is what a pipeline can check a draft
 * against before posting it, with no list of habits involved.
 */
export function closeness(text, earlier) {
  const mine = new Set(ngrams(shape(text), 4));
  let overlap = 0;
  for (const other of earlier) {
    const theirs = new Set(ngrams(shape(other), 4));
    let shared = 0;
    for (const g of mine) if (theirs.has(g)) shared++;
    if (mine.size) overlap = Math.max(overlap, shared / mine.size);
  }
  const open = opening(text, 4);
  const close = closing(text, 4);
  return {
    overlap,
    sameOpening: earlier.some((o) => opening(o, 4) === open),
    sameEnding: earlier.some((o) => closing(o, 4) === close),
  };
}

/** One number for ranking drafts by closeness: lower is fresher. */
export function closenessScore(text, earlier) {
  const c = closeness(text, earlier);
  return c.overlap + (c.sameOpening ? 0.5 : 0) + (c.sameEnding ? 0.25 : 0);
}
