// contrast.js
// Telling two batches of posts apart by how they are written, and showing what
// gives one of them away.
//
// This is the lab's answer to the list of named habits. Nobody decides ahead of
// time what a machine sounds like. A small classifier learns it from two piles:
// posts by people, and posts a model wrote when asked for a friendly bot post
// and told nothing else (the default register). A new batch is then scored on
// how far toward the second pile it sits. When the model's habits change, the
// piles change with them and nothing here needs rewriting.
//
// The features are shapes (shape.js): function words, punctuation, line
// breaks, where a number or a name falls. Subject matter is blanked, so the
// classifier cannot win by noticing that one pile talks about the weather.
//
// With a few hundred short posts the classifier is deliberately simple: naive
// Bayes over which shapes a post contains. It is a measuring instrument, not a
// detector to trust on a single post.
//
// Pure, and seeded.

import { shape, ngrams, opening, closing, excerpt } from './shape.js';
import { rng, shuffle, auc, mean, interval } from './stats.js';

/**
 * The shapes a post contains: every run of 1 to 3 shape tokens, plus how it
 * opens and how it ends. Faces and emoji are dropped first: they are part of
 * Poe's costume, and a classifier allowed to see them learns the costume.
 */
export function features(text) {
  const tokens = shape(text).filter((t) => t !== '<face>' && t !== '<e>');
  const out = new Set();
  for (const n of [1, 2, 3]) for (const g of ngrams(tokens, n)) out.add(g);
  out.add(`opens: ${opening(text, 3)}`);
  out.add(`ends: ${closing(text, 3)}`);
  return out;
}

/**
 * Train on two piles of posts. Returns score(text): above zero leans toward
 * `pos`, below toward `neg`. The score is averaged over the post's shapes, so
 * a long post does not score higher for being long.
 */
export function train(pos, neg, { smoothing = 1 } = {}) {
  const tally = (docs) => {
    const count = new Map();
    let total = 0;
    for (const doc of docs) for (const f of features(doc)) { count.set(f, (count.get(f) ?? 0) + 1); total++; }
    return { count, total };
  };
  const p = tally(pos);
  const n = tally(neg);
  const vocab = new Set([...p.count.keys(), ...n.count.keys()]).size || 1;
  const weight = (f) =>
    Math.log(((p.count.get(f) ?? 0) + smoothing) / (p.total + smoothing * vocab)) -
    Math.log(((n.count.get(f) ?? 0) + smoothing) / (n.total + smoothing * vocab));
  return (text) => {
    const fs = [...features(text)];
    return fs.length ? mean(fs.map(weight)) : 0;
  };
}

function folds(items, k, random) {
  const shuffled = shuffle(items, random);
  return Array.from({ length: k }, (_, i) => shuffled.filter((_, j) => j % k === i));
}

/**
 * How well the two piles can be told apart, from posts the classifier never
 * saw: an AUC with its spread over repeated cross-validation. 0.5 means they
 * are written alike; near 1 means anyone could sort them.
 */
export function separability(a, b, { k = 5, repeats = 5, seed = 1 } = {}) {
  const random = rng(seed);
  const size = Math.min(a.length, b.length);
  if (size < k) return { mean: NaN, lo: NaN, hi: NaN, n: size };
  const values = [];
  for (let r = 0; r < repeats; r++) {
    // Equal piles each time, so the bigger one cannot win by being common.
    const fa = folds(shuffle(a, random).slice(0, size), k, random);
    const fb = folds(shuffle(b, random).slice(0, size), k, random);
    const posScores = [];
    const negScores = [];
    for (let i = 0; i < k; i++) {
      const score = train(fa.filter((_, j) => j !== i).flat(), fb.filter((_, j) => j !== i).flat());
      posScores.push(...fa[i].map(score));
      negScores.push(...fb[i].map(score));
    }
    values.push(auc(posScores, negScores));
  }
  return { ...interval(values), n: size };
}

/**
 * How far a batch sits toward one pile and away from another.
 *
 * `toward` is the pile to be unlike (the default register), `away` the pile to
 * be like (people). Half of `away` trains the classifier and the other half is
 * held back; the result is the AUC of the batch against that held-back half.
 * 0.5: the classifier, which knows what the default register looks like, finds
 * the batch no more machine-like than people it has never read. Near 1: every
 * post in the batch looks more like the default than any person's does.
 *
 * `ceiling` is the same number for held-back posts of `toward` itself: what a
 * batch scores when it simply is the default register.
 */
export function likeness(batch, { toward, away }, { repeats = 20, seed = 1 } = {}) {
  const random = rng(seed);
  const values = [];
  const ceilings = [];
  for (let r = 0; r < repeats; r++) {
    const people = shuffle(away, random);
    const half = Math.floor(people.length / 2);
    const model = shuffle(toward, random);
    const keep = Math.floor(model.length / 2);
    const score = train(model.slice(0, keep), people.slice(0, half));
    const held = people.slice(half).map(score);
    values.push(auc(batch.map(score), held));
    ceilings.push(auc(model.slice(keep).map(score), held));
  }
  return { ...interval(values), ceiling: mean(ceilings), n: batch.length };
}

/**
 * The shapes that most set pile `a` apart from pile `b`, most telling first:
 * [{ shape, z, inA, inB, example }]. `inA` and `inB` are how many posts of each
 * hold it, and `example` is a stretch of a real post from `a` with that shape.
 *
 * The weighting is the log-odds ratio with an informative Dirichlet prior
 * (Monroe, Colaresi and Quinn, "Fightin' Words", 2008): a shape seen twice does
 * not outrank one seen forty times just because the other pile never has it.
 *
 * This is for reading, not for writing rules from. A shape listed here is a
 * symptom; banning it moves the habit to the shape next door.
 */
export function distinguishing(a, b, { top = 12, minPosts = 3 } = {}) {
  const count = (docs) => {
    const c = new Map();
    for (const doc of docs) for (const f of features(doc)) c.set(f, (c.get(f) ?? 0) + 1);
    return c;
  };
  const ca = count(a);
  const cb = count(b);
  const na = [...ca.values()].reduce((x, y) => x + y, 0) || 1;
  const nb = [...cb.values()].reduce((x, y) => x + y, 0) || 1;
  const prior = 0.05 * Math.min(na, nb); // the weight of the pooled evidence
  const rows = [];
  for (const f of new Set([...ca.keys(), ...cb.keys()])) {
    const ya = ca.get(f) ?? 0;
    const yb = cb.get(f) ?? 0;
    if (ya < minPosts) continue;
    const alpha = (prior * (ya + yb)) / (na + nb);
    const delta = Math.log((ya + alpha) / (na + prior - ya - alpha)) - Math.log((yb + alpha) / (nb + prior - yb - alpha));
    const z = delta / Math.sqrt(1 / (ya + alpha) + 1 / (yb + alpha));
    rows.push({ shape: f, z, inA: ya, inB: yb });
  }
  rows.sort((x, y) => y.z - x.z);
  // A longer shape that says the same as a shorter one above it adds nothing.
  const kept = [];
  for (const row of rows) {
    if (kept.length >= top) break;
    if (kept.some((k) => (k.shape.includes(row.shape) || row.shape.includes(k.shape)) && Math.abs(k.inA - row.inA) <= 1)) continue;
    kept.push(row);
  }
  return kept.map((row) => ({ ...row, example: exampleOf(a, row.shape) }));
}

function exampleOf(docs, feature) {
  const edge = feature.match(/^(opens|ends): (.*)$/);
  for (const doc of docs) {
    if (edge) {
      const k = edge[2].split(' ').length;
      if ((edge[1] === 'opens' ? opening(doc, k) : closing(doc, k)) !== edge[2]) continue;
      const flat = String(doc).trim().replace(/\s+/g, ' ');
      return edge[1] === 'opens' ? flat.slice(0, 70) : flat.slice(-70);
    }
    const found = excerpt(doc, feature);
    if (found) return found.length > 90 ? `${found.slice(0, 90)}…` : found;
  }
  return null;
}
