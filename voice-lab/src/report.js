// report.js
// Read a run and say what each condition did, beside what people do.
//
// Three questions, kept apart because a condition can win one and lose another:
//
//   Does it keep to the facts and fit the channel?   (fidelity.js)
//   Is the batch one post written over and over?     (sameness.js)
//   Does it sit in the model's default register?     (contrast.js)
//
// None of them says whether the voice is good. That is a person's call, made
// blind (rate.js), and the numbers here are worth exactly as much as they
// agree with it. When votes exist the report says how well each number does.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LAB, cached, usable, readPool } from './corpus.js';
import { MEASURES, samenessAt, samenessDiff } from './sameness.js';
import { likeness, separability, distinguishing } from './contrast.js';
import { checkFidelity, checkFormat, givenText } from './fidelity.js';
import { petWords, echoes } from './vocab.js';
import { condition, loadKit } from './conditions.js';
import { graphemes } from './shape.js';
import { mean, median, spearman } from './stats.js';
import { readOutputs, readMeta, readTasks } from './run.js';
import { tally } from './rate.js';

/**
 * A reference batch by name: posts somebody wrote by hand (pools/<name>.txt),
 * or an account already fetched. The first is the better yardstick when its
 * posts are about the same things the run's are.
 */
function reference(name, kind, lab) {
  const file = join(lab, 'pools', `${name}.txt`);
  if (existsSync(file)) return readPool(file);
  const posts = cached(name);
  if (!posts) throw new Error(`"${name}" is neither a pool in pools/ nor a fetched account: run lab fetch ${name}`);
  return usable(posts, { kind }).map((p) => p.text);
}

const count = (items) => {
  const out = new Map();
  for (const item of items) out.set(item, (out.get(item) ?? 0) + 1);
  return [...out].sort((x, y) => y[1] - x[1]);
};

/**
 * Score a run: every condition on every measure, at one batch size, with the
 * reference batches measured the same way. `people` names accounts already
 * fetched (lab fetch); without any, the default-register column is left out.
 */
export function score(dir, { people = [], size = 24, baseline = null, tasks = null, lab = LAB, kit = null } = {}) {
  const meta = readMeta(dir);
  const rows = readOutputs(dir);
  const taskList = tasks ?? (meta.tasksFile && existsSync(meta.tasksFile) ? readTasks(meta.tasksFile) : []);
  const taskById = new Map(taskList.map((t) => [t.id, t]));
  const order = new Map(taskList.map((t, i) => [t.id, i]));
  const kindOfPost = rows.every((r) => r.kind === 'reply') ? 'reply' : 'post';

  // In the order the run was asked for, not the order the posts happened to arrive in.
  const present = new Set(rows.map((r) => r.condition));
  const names = [...(meta.conditions ?? []).filter((n) => present.has(n)), ...[...present].filter((n) => !(meta.conditions ?? []).includes(n))];
  const bySample = (name) => {
    const samples = new Map();
    for (const r of rows.filter((x) => x.condition === name)) {
      if (!samples.has(r.sample)) samples.set(r.sample, []);
      samples.get(r.sample).push(r);
    }
    return [...samples.values()].map((list) => list.sort((a, b) => (order.get(a.task) ?? 0) - (order.get(b.task) ?? 0)));
  };

  const smallest = Math.min(...names.map((n) => Math.min(...bySample(n).map((s) => s.length))));
  // Leave some posts out of each draw, or there is nothing to draw an interval from.
  const batch = Math.max(4, Math.min(size, Math.floor(smallest * 0.8)));
  const options = { size: batch, draws: 200, seed: 7 };

  const peopleTexts = people.flatMap((name) => reference(name, kindOfPost, lab));
  const genericTexts = rows.filter((r) => r.condition === 'generic').map((r) => r.text);

  // The prompt each post was written under, rebuilt, to see what was lifted
  // from it. Production's is taken to be the prompt as it stands today.
  const before = taskList.map((t) => t.at).filter(Boolean).sort()[0] ?? null;
  let prompts = null;
  const promptFor = (name) => {
    try {
      prompts ??= kit ?? loadKit();
      const cond = condition(name === 'production' ? 'current' : name, { kit: prompts, lab, before });
      return (row) => cond.system(taskById.get(row.task), { sample: row.sample });
    } catch {
      return null; // a voice or pool that is no longer there
    }
  };
  const vocabulary = (name, samples) => {
    const known = samples.map((s) => s.filter((r) => taskById.has(r.task))).filter((s) => s.length);
    if (!known.length) return null;
    const system = promptFor(name);
    const each = known.map((s) => {
      const texts = s.map((r) => r.text);
      const givens = s.map((r) => givenText(taskById.get(r.task)));
      let lifted = null;
      try { lifted = system ? echoes(texts, s.map(system), givens) : null; } catch { lifted = null; }
      return { pets: petWords(texts, givens), lifted };
    });
    return {
      petsPerPost: mean(each.map((e) => e.pets.perPost)),
      pets: each[0].pets.top,
      echo: each[0].lifted ? mean(each.filter((e) => e.lifted).map((e) => e.lifted.share)) : null,
      echoed: each[0].lifted?.top ?? [],
    };
  };

  const conditions = names.map((name) => {
    const samples = bySample(name);
    const texts = samples.flat().map((r) => r.text);
    const perSample = samples.map((s) => samenessAt(s.map((r) => r.text), options));
    const measures = Object.fromEntries(MEASURES.map((m) => [m.key, {
      mean: mean(perSample.map((s) => s[m.key].mean)),
      lo: mean(perSample.map((s) => s[m.key].lo)),
      hi: mean(perSample.map((s) => s[m.key].hi)),
      // The gap between two walks of the same condition: the noise floor.
      gap: perSample.length > 1 ? Math.max(...perSample.map((s) => s[m.key].mean)) - Math.min(...perSample.map((s) => s[m.key].mean)) : null,
    }]));
    const withTask = samples.flat().filter((r) => taskById.has(r.task));
    const checked = withTask.map((r) => checkFidelity(r.text, taskById.get(r.task)));
    const formats = samples.flat().map((r) => checkFormat(r.text, r.kind));
    return {
      name,
      n: texts.length,
      samples: samples.length,
      facts: withTask.length ? mean(checked.map((c) => Number(c.ok))) : null,
      notGiven: count(checked.flatMap((c) => [...c.numbers, ...c.names])).slice(0, 8),
      format: mean(formats.map((f) => Number(f.ok))),
      formatProblems: count(formats.flatMap((f) => f.problems)),
      vocab: vocabulary(name, samples),
      length: median(texts.map(graphemes)),
      usd: samples.flat().reduce((sum, r) => sum + (r.usd ?? 0), 0),
      measures,
      defaultLike: peopleTexts.length >= 20 && genericTexts.length >= 10 && name !== 'generic'
        ? likeness(texts, { toward: genericTexts, away: peopleTexts }, { seed: 7 })
        : null,
      apart: genericTexts.length >= 10 && name !== 'generic' ? separability(texts, genericTexts, { seed: 7 }) : null,
      tells: peopleTexts.length >= 20 ? distinguishing(texts, peopleTexts, { top: 6 }) : [],
      first: samples[0],
    };
  });

  const references = [];
  if (peopleTexts.length >= batch) {
    references.push({
      name: `people (${people.join(', ')})`,
      n: peopleTexts.length,
      measures: samenessAt(peopleTexts, options),
      petsPerPost: petWords(peopleTexts.slice(0, smallest)).perPost,
    });
  }

  // Each condition against the baseline, on the same tasks.
  const base = baseline ?? (names.includes('production') ? 'production' : names.includes('current') ? 'current' : names[0]);
  const baseRows = bySample(base)[0] ?? [];
  const diffs = conditions.filter((c) => c.name !== base).map((c) => {
    const mine = new Map(c.first.map((r) => [r.task, r.text]));
    const shared = baseRows.filter((r) => mine.has(r.task));
    const a = shared.map((r) => mine.get(r.task));
    const b = shared.map((r) => r.text);
    return {
      name: c.name,
      n: shared.length,
      measures: Object.fromEntries(MEASURES.map((m) => [m.key, samenessDiff(a, b, m.key, { ...options, size: Math.min(batch, Math.floor(shared.length * 0.8)) })])),
    };
  });

  // Votes, where there are any: a person's first, a model's marked as a model's.
  const readVotes = (file) => (existsSync(join(dir, file)) ? JSON.parse(readFileSync(join(dir, file), 'utf8')) : null);
  const standings = [
    ['feeds, read by a person', readVotes('votes-feed.json')],
    ['single posts, read by a person', readVotes('votes-post.json')],
    ['feeds, read by a model', readVotes('judge-feed.json')],
    ['single posts, read by a model', readVotes('judge-post.json')],
  ].filter(([, v]) => v).map(([what, v]) => ({ what, model: v.model ?? null, ...tally(v.pairs, v.votes) }));

  // Whether the numbers rank the conditions the way the first set of votes does.
  const standing = standings[0] ?? null;
  let agreement = null;
  if (standing && standing.conditions.length >= 4) {
    const rate = new Map(standing.conditions.map((c) => [c.name, c.rate.mean]));
    const judged = conditions.filter((c) => rate.has(c.name));
    const against = (value) => spearman(judged.map(value), judged.map((c) => rate.get(c.name)));
    agreement = {
      what: standing.what,
      n: judged.length,
      measures: Object.fromEntries([
        ...MEASURES.map((m) => [m.label, against((c) => c.measures[m.key].mean)]),
        ['pet words', against((c) => c.vocab?.petsPerPost ?? NaN)],
      ]),
    };
  }

  return { meta, batch, baseline: base, conditions, references, diffs, standings, agreement, usd: conditions.reduce((s, c) => s + c.usd, 0) };
}

const pct = (v) => (v == null || Number.isNaN(v) ? '  -' : `${Math.round(v * 100)}%`.padStart(4));
const num = (v) => (v == null || Number.isNaN(v) ? '  - ' : v.toFixed(2));
const span = (m) => `${num(m.mean)} [${num(m.lo)},${num(m.hi)}]`;
const signed = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}`;

/** The report as lines of text for a terminal. */
export function format(s) {
  const out = [];
  const m = s.meta;
  out.push(`  ${m.name}: ${m.model}${m.reasoning ? `, reasoning ${m.reasoning}` : ''}${m.temperature != null ? `, temperature ${m.temperature}` : ''}`);
  out.push(`  ${m.tasks} tasks, ${m.samples} sample${m.samples === 1 ? '' : 's'}, measured ${s.batch} posts at a time, about $${s.usd.toFixed(2)} spent`, '');

  const w = Math.max(18, ...s.conditions.map((c) => c.name.length), ...s.references.map((r) => r.name.length)) + 2;
  out.push(`  ${''.padEnd(w)}   n  facts format length  ${MEASURES.map((x) => x.label.padEnd(19)).join(' ')}`);
  out.push(`  ${''.padEnd(w)}                           ${MEASURES.map((x) => `(${x.better} is better)`.padEnd(19)).join(' ')}`);
  for (const r of s.references) {
    out.push(`  ${r.name.padEnd(w)} ${String(r.n).padStart(3)}     -      -      -  ${MEASURES.map((x) => span(r.measures[x.key]).padEnd(19)).join(' ')}`);
  }
  for (const c of s.conditions) {
    out.push(`  ${c.name.padEnd(w)} ${String(c.n).padStart(3)}  ${pct(c.facts)}   ${pct(c.format)}    ${String(Math.round(c.length)).padStart(3)}  ${MEASURES.map((x) => span(c.measures[x.key]).padEnd(19)).join(' ')}`);
  }

  const gaps = MEASURES.map((x) => {
    const g = s.conditions.map((c) => c.measures[x.key].gap).filter((v) => v != null);
    return g.length ? `${x.label} ${mean(g).toFixed(2)}` : null;
  }).filter(Boolean);
  out.push('');
  out.push(gaps.length
    ? `  noise floor (mean gap between two walks of one condition): ${gaps.join(', ')}`
    : '  no noise floor: run with --samples 2 to see how much these move by chance');

  if (s.conditions.some((c) => c.defaultLike || c.apart)) {
    out.push('', '  default register');
    out.push(`  ${''.padEnd(w)} like the default, against people   apart from the default`);
    out.push(`  ${''.padEnd(w)} (0.50 = as unlike it as people)    (0.50 = same as it, 1 = nothing alike)`);
    for (const c of s.conditions) {
      if (!c.defaultLike && !c.apart) continue;
      const like = c.defaultLike ? `${span(c.defaultLike)}  ceiling ${num(c.defaultLike.ceiling)}` : '-';
      out.push(`  ${c.name.padEnd(w)} ${like.padEnd(34)} ${c.apart ? span(c.apart) : '-'}`);
    }
  }

  const likes = s.conditions.filter((c) => c.defaultLike).map((c) => c.defaultLike.mean);
  if (likes.length && Math.min(...likes) > 0.9) {
    out.push('  every row of the first column is near 1, production included: these people are not writing about what the run');
    out.push('  writes about, so that column is telling subjects apart, not voices. It needs posts by people from the same facts (pools/).');
  }

  if (s.conditions.some((c) => c.vocab)) {
    out.push('', '  vocabulary');
    out.push(`  ${''.padEnd(w)} pet words  the words (share of posts)                      lifted from  the phrases (share of posts)`);
    out.push(`  ${''.padEnd(w)} per post                                                    the prompt`);
    for (const r of s.references) {
      if (r.petsPerPost != null) out.push(`  ${r.name.padEnd(w)} ${r.petsPerPost.toFixed(2).padStart(8)}`);
    }
    for (const c of s.conditions) {
      if (!c.vocab) continue;
      const pets = c.vocab.pets.slice(0, 4).map((p) => `${p.word} ${Math.round(p.share * 100)}%`).join(', ');
      const lifted = c.vocab.echoed.slice(0, 3).map((p) => `"${p.phrase}" ${Math.round(p.share * 100)}%`).join(', ');
      out.push(`  ${c.name.padEnd(w)} ${c.vocab.petsPerPost.toFixed(2).padStart(8)}  ${pets.padEnd(46)} ${(c.vocab.echo == null ? '-' : pct(c.vocab.echo).trim()).padStart(10)}  ${lifted}`);
    }
  }

  if (s.diffs.length) {
    out.push('', `  against ${s.baseline}, same tasks (* = the interval leaves out zero)`);
    for (const d of s.diffs) {
      const cells = MEASURES.map((x) => {
        const v = d.measures[x.key];
        const star = v.lo > 0 || v.hi < 0 ? '*' : ' ';
        return `${x.label} ${signed(v.mean)}${star}`;
      });
      out.push(`  ${d.name.padEnd(w)} ${cells.join('  ')}`);
    }
  }

  for (const standing of s.standings) {
    out.push('', `  blind votes: ${standing.what}${standing.model ? ` (${standing.model})` : ''}, ${standing.votes} pairs`);
    for (const c of standing.conditions) {
      out.push(`  ${c.name.padEnd(w)} preferred ${pct(c.rate.mean)} [${pct(c.rate.lo).trim()}, ${pct(c.rate.hi).trim()}] of ${c.n}   read as machine-written ${pct(c.flagged)}`);
    }
  }
  if (s.agreement) {
    out.push('', `  do the numbers rank the ${s.agreement.n} conditions the way the votes do? (${s.agreement.what}; rank correlation with being preferred,`);
    out.push('  where -1 means a lower-is-better number agrees perfectly; with this few conditions, only a value near -1 or +1 says anything)');
    out.push(`  ${Object.entries(s.agreement.measures).map(([k, v]) => `${k} ${Number.isNaN(v) ? '-' : signed(v)}`).join('   ')}`);
  }
  if (!s.standings.some((x) => x.what.endsWith('a person'))) {
    out.push('', '  no person has read these yet: lab rate <run> and lab rate <run> --feed 6 make the pages. Until then the numbers are proxies.');
  }
  return out;
}

/** The report as markdown, with posts to read and the shapes behind the numbers. */
export function markdown(s, { show = 4 } = {}) {
  const out = [`# ${s.meta.name}`, '', '```', ...format(s), '```', ''];
  const taskIds = [...new Set(s.conditions.flatMap((c) => c.first.map((r) => r.task)))].slice(0, show);
  out.push('## The same tasks, side by side', '');
  for (const id of taskIds) {
    out.push(`### ${id}`, '');
    for (const c of s.conditions) {
      const row = c.first.find((r) => r.task === id);
      if (row) out.push(`**${c.name}**`, '', ...row.text.split('\n').map((l) => `> ${l}`), '');
    }
  }
  if (s.conditions.some((c) => c.formatProblems.length || c.notGiven.length)) {
    out.push('## What the checks caught', '');
    out.push('Format is the channel\'s own rules. "Not given" lists numbers and names a post stated that its facts did not hold: a figure worked out from two others lands here beside one that was made up, so read the posts before calling either.', '');
    for (const c of s.conditions) {
      if (!c.formatProblems.length && !c.notGiven.length) continue;
      const format = c.formatProblems.map(([what, n]) => `${what} (${n})`).join(', ') || 'none';
      const given = c.notGiven.map(([what, n]) => `${what} (${n})`).join(', ') || 'none';
      out.push(`- **${c.name}** format: ${format}. not given: ${given}`);
    }
    out.push('');
  }
  if (s.conditions.some((c) => c.tells.length)) {
    out.push('## What sets each condition apart from people', '');
    out.push('Shapes that turn up in a condition far more than in the reference posts, most telling first. `_` is any content word, `#` a number, `<app>` a name. These are for reading. A rule against one moves the habit to the shape next door.', '');
    for (const c of s.conditions) {
      if (!c.tells.length) continue;
      out.push(`**${c.name}**`, '');
      for (const t of c.tells) out.push(`- \`${t.shape}\` in ${t.inA} of ${c.n} posts (people: ${t.inB})${t.example ? `: "${t.example}"` : ''}`);
      out.push('');
    }
  }
  return out.join('\n');
}
