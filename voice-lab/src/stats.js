// stats.js
// The small amount of statistics the lab needs, with no dependency.
//
// Voice numbers from a few dozen short posts move a lot by chance. Everything
// the lab reports therefore comes with an interval, and every comparison is
// made on the same tasks. A difference smaller than the gap between two runs
// of the same condition is not a difference.
//
// Pure, and seeded: the same inputs give the same numbers.

/** A seeded random number generator (mulberry32): () => a number in [0, 1). */
export function rng(seed = 1) {
  let a = (typeof seed === 'number' ? seed : hash(String(seed))) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A string as a 32-bit number, for seeding from a name. */
export function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** A shuffled copy. */
export function shuffle(items, random) {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** m of the items, without repeats. */
export function sample(items, m, random) {
  return shuffle(items, random).slice(0, m);
}

export function mean(values) {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : NaN;
}

export function median(values) {
  return quantile(values, 0.5);
}

export function quantile(values, q) {
  if (!values.length) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

/** The mean of a set of estimates with the middle 95% of them. */
export function interval(values) {
  return { mean: mean(values), lo: quantile(values, 0.025), hi: quantile(values, 0.975) };
}

/**
 * How well scores tell two groups apart: the chance a random member of `pos`
 * scores above a random member of `neg`, ties counting half. 0.5 is a coin
 * toss, 1 is perfect.
 */
export function auc(pos, neg) {
  if (!pos.length || !neg.length) return NaN;
  const all = [...pos.map((v) => [v, 1]), ...neg.map((v) => [v, 0])].sort((a, b) => a[0] - b[0]);
  let rankSum = 0;
  for (let i = 0; i < all.length;) {
    let j = i;
    while (j < all.length && all[j][0] === all[i][0]) j++;
    const rank = (i + 1 + j) / 2; // the average rank of a tie
    for (let k = i; k < j; k++) if (all[k][1]) rankSum += rank;
    i = j;
  }
  return (rankSum - (pos.length * (pos.length + 1)) / 2) / (pos.length * neg.length);
}

/**
 * A statistic of a batch, at a fixed batch size.
 *
 * Sameness grows with the number of posts read: more posts, more chances for
 * two to match. So a batch of 49 and a batch of 24 are only comparable when
 * both are measured `size` posts at a time. Draws are without repeats, since a
 * post drawn twice would match itself.
 *
 * Returns { mean, lo, hi, size, draws }. With no more posts than `size` there
 * is one draw and no interval.
 */
export function atSize(items, stat, { size = 24, draws = 200, seed = 1 } = {}) {
  const m = Math.min(size, items.length);
  if (items.length <= m) {
    const value = stat(items);
    return { mean: value, lo: value, hi: value, size: m, draws: 1 };
  }
  const random = rng(seed);
  const values = [];
  for (let d = 0; d < draws; d++) values.push(stat(sample(items, m, random)));
  return { ...interval(values), size: m, draws };
}

/**
 * The same, for the difference between two batches written from the same
 * tasks: a[i] and b[i] answer task i. Each draw takes the same tasks from
 * both, which removes the part of the difference that is only which tasks were
 * drawn. An interval that excludes zero is a difference worth believing.
 */
export function pairedDiff(a, b, stat, { size = 24, draws = 200, seed = 1 } = {}) {
  const n = Math.min(a.length, b.length);
  const m = Math.min(size, n);
  const index = Array.from({ length: n }, (_, i) => i);
  if (n <= m) {
    const value = stat(a.slice(0, n)) - stat(b.slice(0, n));
    return { mean: value, lo: value, hi: value, size: m, draws: 1 };
  }
  const random = rng(seed);
  const values = [];
  for (let d = 0; d < draws; d++) {
    const pick = sample(index, m, random);
    values.push(stat(pick.map((i) => a[i])) - stat(pick.map((i) => b[i])));
  }
  return { ...interval(values), size: m, draws };
}

/** A proportion with its 95% Wilson interval: wins out of n. */
export function wilson(wins, n) {
  if (!n) return { mean: NaN, lo: NaN, hi: NaN };
  const z = 1.96;
  const p = wins / n;
  const centre = (p + (z * z) / (2 * n)) / (1 + (z * z) / n);
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / (1 + (z * z) / n);
  return { mean: p, lo: Math.max(0, centre - half), hi: Math.min(1, centre + half) };
}

/** Spearman's rank correlation, for asking whether a metric agrees with the votes. */
export function spearman(xs, ys) {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return NaN;
  const rank = (values) => {
    const order = values.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
    const out = new Array(values.length);
    for (let i = 0; i < order.length;) {
      let j = i;
      while (j < order.length && order[j][0] === order[i][0]) j++;
      for (let k = i; k < j; k++) out[order[k][1]] = (i + j + 1) / 2;
      i = j;
    }
    return out;
  };
  const rx = rank(xs.slice(0, n));
  const ry = rank(ys.slice(0, n));
  const mx = mean(rx);
  const my = mean(ry);
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i++) {
    num += (rx[i] - mx) * (ry[i] - my);
    dx += (rx[i] - mx) ** 2;
    dy += (ry[i] - my) ** 2;
  }
  return dx && dy ? num / Math.sqrt(dx * dy) : NaN;
}
