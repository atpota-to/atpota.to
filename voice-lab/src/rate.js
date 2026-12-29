// rate.js
// Reading the posts blind, which is the only real test of a voice.
//
// Every number the lab computes is a stand-in for a person's ear. So a run can
// be turned into a page of pairs: the same task written two ways, side by
// side, with no sign of which condition wrote which. The reader picks the one
// they would rather Poe had posted and can tick either as reading like a
// machine wrote it. The votes come back as a file, and the report then says
// which condition people preferred and whether the automatic numbers agreed.
//
// Pairs are always two answers to the same task, so the choice is about the
// writing and not about which facts were more interesting.
//
// There are two pages, because there are two questions. A pair of single posts
// asks which post is better written. But nobody meets Poe one post at a time:
// they follow it, and what wears on them is the eighth post built like the
// other seven, which no single post shows. So the second page puts two feeds
// side by side, the same run of tasks written two ways, and asks which you
// would rather follow. The two can disagree, and when they do the feed is the
// one a follower lives with.
//
// judge.js fills in the same votes with a model. That is cheaper and worth
// less: check it against a person's votes before believing it.

import { rng, hash, shuffle, wilson } from './stats.js';

/**
 * The pairs to show: [{ id, task, a: { condition, text }, b: { ... } }], with
 * the two sides in random order and the pairs shuffled. `max` caps the page;
 * pairs are taken round-robin so every pairing of conditions gets its share.
 */
export function buildPairs(rows, { conditions = null, max = 40, seed = 1, feed = 0, order = null } = {}) {
  const random = rng(typeof seed === 'number' ? seed : hash(String(seed)));
  const names = conditions ?? [...new Set(rows.map((r) => r.condition))];
  if (feed > 1) return feedPairs(rows, names, { length: feed, max, random, order });
  const byTask = new Map();
  for (const r of rows) {
    if (!names.includes(r.condition) || !String(r.text ?? '').trim()) continue;
    if (!byTask.has(r.task)) byTask.set(r.task, new Map());
    const perCondition = byTask.get(r.task);
    if (!perCondition.has(r.condition)) perCondition.set(r.condition, []);
    perCondition.get(r.condition).push(r.text);
  }
  const buckets = new Map(); // one bucket per pairing of conditions
  for (const [task, perCondition] of byTask) {
    const present = names.filter((n) => perCondition.has(n));
    for (let i = 0; i < present.length; i++) {
      for (let j = i + 1; j < present.length; j++) {
        const textA = shuffle(perCondition.get(present[i]), random)[0];
        const textB = shuffle(perCondition.get(present[j]), random)[0];
        if (textA.trim() === textB.trim()) continue; // nothing to choose between
        const key = `${present[i]}|${present[j]}`;
        if (!buckets.has(key)) buckets.set(key, []);
        const sides = [{ condition: present[i], text: textA }, { condition: present[j], text: textB }];
        const [a, b] = random() < 0.5 ? sides : sides.reverse();
        buckets.get(key).push({ task, a, b });
      }
    }
  }
  const queues = [...buckets.values()].map((list) => shuffle(list, random));
  const picked = [];
  while (picked.length < max && queues.some((q) => q.length)) {
    for (const q of queues) {
      if (picked.length >= max) break;
      if (q.length) picked.push(q.pop());
    }
  }
  return shuffle(picked, random).map((p, i) => ({ id: i + 1, ...p }));
}

export const FEED_BREAK = '\n\n· · ·\n\n';

/**
 * Pairs of feeds: `length` tasks in a row, as one walk of one condition wrote
 * them and as one walk of another did. Each walk saw its own earlier posts, so
 * a feed is what a follower of that condition would have scrolled past. `order`
 * is the tasks' ids, oldest first; without it rows are taken as they come.
 */
function feedPairs(rows, names, { length, max, random, order }) {
  const place = order ? new Map(order.map((id, i) => [id, i])) : null;
  const walks = new Map(); // condition -> its samples, each a list of rows in task order
  for (const name of names) {
    const samples = new Map();
    for (const r of rows) {
      if (r.condition !== name || !String(r.text ?? '').trim()) continue;
      const key = r.sample ?? 0;
      if (!samples.has(key)) samples.set(key, []);
      samples.get(key).push(r);
    }
    const lists = [...samples.values()];
    if (place) for (const list of lists) list.sort((x, y) => (place.get(x.task) ?? 0) - (place.get(y.task) ?? 0));
    if (lists.length) walks.set(name, lists);
  }
  const present = names.filter((n) => walks.has(n));
  const queues = [];
  for (let i = 0; i < present.length; i++) {
    for (let j = i + 1; j < present.length; j++) {
      const one = shuffle(walks.get(present[i]), random)[0];
      const other = new Map(shuffle(walks.get(present[j]), random)[0].map((r) => [r.task, r.text]));
      const shared = one.filter((r) => other.has(r.task));
      const windows = [];
      for (let start = 0; start + length <= shared.length; start += length) {
        const slice = shared.slice(start, start + length);
        const sides = [
          { condition: present[i], posts: slice.map((r) => r.text) },
          { condition: present[j], posts: slice.map((r) => other.get(r.task)) },
        ].map((side) => ({ ...side, text: side.posts.join(FEED_BREAK) }));
        const [a, b] = random() < 0.5 ? sides : sides.reverse();
        windows.push({ task: slice[0].task, tasks: slice.map((r) => r.task), a, b });
      }
      queues.push(shuffle(windows, random));
    }
  }
  const picked = [];
  while (picked.length < max && queues.some((q) => q.length)) {
    for (const q of queues) {
      if (picked.length >= max) break;
      if (q.length) picked.push(q.pop());
    }
  }
  return shuffle(picked, random).map((p, i) => ({ id: i + 1, ...p }));
}

/**
 * Add up votes: who was preferred, and who read as a machine.
 *
 * `votes` is [{ pair, pick: "a" | "b" | "tie", machineA, machineB }]. A tie
 * counts as half a win for each side. Returns the conditions, most preferred
 * first, each with its rate and that rate's 95% interval, and `versus`: for
 * each pairing, how often the first beat the second.
 */
export function tally(pairs, votes) {
  const byId = new Map(pairs.map((p) => [p.id, p]));
  const stats = new Map();
  const versus = new Map();
  const get = (name) => {
    if (!stats.has(name)) stats.set(name, { name, wins: 0, n: 0, flagged: 0 });
    return stats.get(name);
  };
  let counted = 0;
  for (const v of votes) {
    const pair = byId.get(v.pair);
    if (!pair || !['a', 'b', 'tie'].includes(v.pick)) continue;
    counted++;
    const a = get(pair.a.condition);
    const b = get(pair.b.condition);
    a.n++;
    b.n++;
    a.wins += v.pick === 'a' ? 1 : v.pick === 'tie' ? 0.5 : 0;
    b.wins += v.pick === 'b' ? 1 : v.pick === 'tie' ? 0.5 : 0;
    if (v.machineA) a.flagged++;
    if (v.machineB) b.flagged++;
    const [first, second] = [pair.a.condition, pair.b.condition].sort();
    const key = `${first}|${second}`;
    if (!versus.has(key)) versus.set(key, { first, second, firstWins: 0, n: 0 });
    const h = versus.get(key);
    h.n++;
    const firstPicked = (v.pick === 'a' && pair.a.condition === first) || (v.pick === 'b' && pair.b.condition === first);
    h.firstWins += firstPicked ? 1 : v.pick === 'tie' ? 0.5 : 0;
  }
  const conditions = [...stats.values()]
    .map((s) => ({ name: s.name, n: s.n, wins: s.wins, rate: wilson(s.wins, s.n), flagged: s.n ? s.flagged / s.n : NaN }))
    .sort((x, y) => y.rate.mean - x.rate.mean);
  return { votes: counted, conditions, versus: [...versus.values()] };
}

/** How often two sets of votes on the same pairs made the same pick. */
export function agreement(votesA, votesB) {
  const b = new Map(votesB.map((v) => [v.pair, v.pick]));
  const both = votesA.filter((v) => b.has(v.pair));
  return { n: both.length, same: both.length ? both.filter((v) => v.pick === b.get(v.pair)).length / both.length : NaN };
}

const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/**
 * The rating page: one file, no network, nothing to install. `tasks` supplies
 * the facts shown under each pair. Votes are kept in the browser as they are
 * made and handed back as JSON at the end.
 */
export function page(pairs, tasks, { name = 'run', question = null } = {}) {
  const feeds = pairs.some((p) => Array.isArray(p.a.posts));
  question ??= feeds ? 'Which feed would you rather follow?' : 'Which would you rather Poe had posted?';
  const facts = Object.fromEntries(tasks.map((t) => [t.id, { when: t.when ?? '', ask: t.ask ?? '', facts: t.facts ?? [] }]));
  const data = JSON.stringify({ name, feeds, pairs, facts }).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Blind read: ${escapeHtml(name)}</title>
<style>
  :root { color-scheme: light dark; --bg: #f6f5f1; --card: #fff; --ink: #1c1b19; --soft: #6b6862; --line: #dedbd3; --pick: #2f6f4f; --flag: #a4502a; }
  @media (prefers-color-scheme: dark) { :root { --bg: #171614; --card: #211f1c; --ink: #ece9e2; --soft: #a29e95; --line: #37342f; --pick: #7fc8a0; --flag: #e39a72; } }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--ink); font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 980px; margin: 0 auto; padding: 24px 16px 64px; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .soft { color: var(--soft); font-size: 14px; }
  .bar { height: 4px; background: var(--line); border-radius: 2px; margin: 16px 0 20px; overflow: hidden; }
  .bar i { display: block; height: 100%; background: var(--pick); width: 0; transition: width .2s; }
  details { margin: 0 0 16px; font-size: 14px; color: var(--soft); }
  details ul { margin: 6px 0 0; padding-left: 18px; }
  .pair { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
  @media (max-width: 720px) { .pair { grid-template-columns: 1fr; } }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 16px; display: flex; flex-direction: column; gap: 14px; }
  .post { white-space: pre-wrap; overflow-wrap: anywhere; min-height: 7em; }
  .post .one { padding: 10px 0; border-bottom: 1px solid var(--line); }
  .post .one:first-child { padding-top: 0; }
  .post .one:last-child { border-bottom: 0; padding-bottom: 0; }
  button { font: inherit; color: var(--ink); background: transparent; border: 1px solid var(--line); border-radius: 8px; padding: 9px 14px; cursor: pointer; }
  button:hover, button:focus-visible { border-color: var(--pick); outline: none; }
  button.choose { border-color: var(--pick); color: var(--pick); font-weight: 600; }
  label.flag { font-size: 14px; color: var(--soft); display: flex; gap: 8px; align-items: center; cursor: pointer; }
  label.flag input { accent-color: var(--flag); width: 16px; height: 16px; }
  .row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; margin-top: 16px; }
  kbd { font: 12px ui-monospace, monospace; border: 1px solid var(--line); border-radius: 4px; padding: 0 5px; color: var(--soft); }
  table { border-collapse: collapse; width: 100%; margin: 12px 0; font-variant-numeric: tabular-nums; }
  th, td { text-align: left; padding: 6px 10px; border-bottom: 1px solid var(--line); }
  td.n, th.n { text-align: right; }
  textarea { width: 100%; height: 150px; font: 12px ui-monospace, monospace; background: var(--card); color: var(--ink); border: 1px solid var(--line); border-radius: 8px; padding: 10px; }
  [hidden] { display: none !important; }
</style>
</head>
<body>
<main>
  <h1>${escapeHtml(question)}</h1>
  <div class="soft">${feeds ? 'The same run of posts, oldest first, written two ways from the same facts.' : 'Two posts written from the same facts.'} You are not told what wrote either. <span id="count"></span></div>
  <div class="bar"><i id="progress"></i></div>

  <section id="reading">
    <details><summary>The facts both were given</summary><div id="facts"></div></details>
    <div class="pair">
      <div class="card"><div class="post" id="postA"></div>
        <button class="choose" id="pickA">This one <kbd>←</kbd></button>
        <label class="flag"><input type="checkbox" id="flagA"> reads like a machine wrote it <kbd>1</kbd></label></div>
      <div class="card"><div class="post" id="postB"></div>
        <button class="choose" id="pickB">This one <kbd>→</kbd></button>
        <label class="flag"><input type="checkbox" id="flagB"> reads like a machine wrote it <kbd>2</kbd></label></div>
    </div>
    <div class="row">
      <button id="tie">No preference <kbd>↓</kbd></button>
      <button id="back">Back <kbd>↑</kbd></button>
      <button id="finish">Stop here and see results</button>
    </div>
  </section>

  <section id="done" hidden>
    <h1>What you preferred</h1>
    <div class="soft">Now unblinded. A rate from a handful of pairs moves a lot by chance: read 30 or more before trusting a gap.</div>
    <table id="results"></table>
    <p class="soft">To add these votes to the run's report, save this as a file and run <code>npm run lab -- votes ${escapeHtml(name)} &lt;the file&gt;</code>.</p>
    <div class="row"><button id="download">Download votes.json</button><button id="copy">Copy</button><button id="resume">Keep reading</button><button id="reset">Start over</button></div>
    <p><textarea id="json" readonly></textarea></p>
  </section>
</main>
<script>
const DATA = ${data};
const KEY = 'voice-lab:' + DATA.name + ':' + (DATA.feeds ? 'feeds:' : '') + DATA.pairs.length;
const $ = (id) => document.getElementById(id);
let votes = {};
try { votes = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { votes = {}; }
let at = DATA.pairs.findIndex((p) => !votes[p.id]);
if (at === -1) at = DATA.pairs.length;

function save() { try { localStorage.setItem(KEY, JSON.stringify(votes)); } catch (e) {} }

function show() {
  const total = DATA.pairs.length;
  const done = Object.keys(votes).length;
  $('progress').style.width = (100 * done / total) + '%';
  $('count').textContent = done + ' of ' + total + ' read.';
  if (at >= total) return finish();
  $('reading').hidden = false; $('done').hidden = true;
  const p = DATA.pairs[at];
  fill($('postA'), p.a);
  fill($('postB'), p.b);
  const v = votes[p.id] || {};
  $('flagA').checked = !!v.machineA; $('flagB').checked = !!v.machineB;
  const box = $('facts'); box.textContent = '';
  for (const id of (p.tasks || [p.task])) {
    const f = DATA.facts[id] || { facts: [] };
    if (f.ask) { const q = document.createElement('p'); q.textContent = 'They wrote: "' + f.ask + '"'; box.appendChild(q); }
    if (f.when) { const w = document.createElement('p'); w.textContent = f.when; box.appendChild(w); }
    const ul = document.createElement('ul');
    for (const line of f.facts) { const li = document.createElement('li'); li.textContent = line; ul.appendChild(li); }
    box.appendChild(ul);
  }
  window.scrollTo(0, 0);
}

function fill(el, side) {
  el.textContent = '';
  if (!side.posts) { el.textContent = side.text; return; }
  for (const post of side.posts) { const d = document.createElement('div'); d.className = 'one'; d.textContent = post; el.appendChild(d); }
}

function vote(pick) {
  const p = DATA.pairs[at];
  if (!p) return;
  votes[p.id] = { pair: p.id, pick, machineA: $('flagA').checked, machineB: $('flagB').checked };
  save(); at++; show();
}

function finish() {
  $('reading').hidden = true; $('done').hidden = false;
  const stats = {};
  const get = (n) => stats[n] || (stats[n] = { wins: 0, n: 0, flagged: 0 });
  for (const p of DATA.pairs) {
    const v = votes[p.id]; if (!v) continue;
    const a = get(p.a.condition), b = get(p.b.condition);
    a.n++; b.n++;
    a.wins += v.pick === 'a' ? 1 : v.pick === 'tie' ? 0.5 : 0;
    b.wins += v.pick === 'b' ? 1 : v.pick === 'tie' ? 0.5 : 0;
    if (v.machineA) a.flagged++; if (v.machineB) b.flagged++;
  }
  const rows = Object.entries(stats).sort((x, y) => y[1].wins / y[1].n - x[1].wins / x[1].n);
  const table = $('results'); table.textContent = '';
  const head = table.insertRow();
  for (const [text, cls] of [['condition', ''], ['preferred', 'n'], ['of pairs', 'n'], ['read as a machine', 'n']]) {
    const th = document.createElement('th'); th.textContent = text; th.className = cls; head.appendChild(th);
  }
  for (const [name, s] of rows) {
    const tr = table.insertRow();
    const cells = [name, Math.round(100 * s.wins / s.n) + '%', String(s.n), Math.round(100 * s.flagged / s.n) + '%'];
    cells.forEach((text, i) => { const td = tr.insertCell(); td.textContent = text; if (i) td.className = 'n'; });
  }
  $('json').value = JSON.stringify({ name: DATA.name, pairs: DATA.pairs, votes: Object.values(votes) }, null, 1);
}

$('pickA').onclick = () => vote('a');
$('pickB').onclick = () => vote('b');
$('tie').onclick = () => vote('tie');
$('back').onclick = () => { if (at > 0) { at--; show(); } };
$('finish').onclick = finish;
$('resume').onclick = () => { at = DATA.pairs.findIndex((p) => !votes[p.id]); if (at === -1) at = DATA.pairs.length - 1; show(); };
$('reset').onclick = () => { if (confirm('Throw away these votes?')) { votes = {}; save(); at = 0; show(); } };
$('copy').onclick = () => { $('json').select(); try { navigator.clipboard.writeText($('json').value); } catch (e) { document.execCommand('copy'); } };
$('download').onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([$('json').value], { type: 'application/json' }));
  a.download = 'votes.json'; a.click();
};
document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'TEXTAREA' || $('reading').hidden) return;
  if (e.key === 'ArrowLeft') vote('a');
  else if (e.key === 'ArrowRight') vote('b');
  else if (e.key === 'ArrowDown') { e.preventDefault(); vote('tie'); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); $('back').click(); }
  else if (e.key === '1') $('flagA').checked = !$('flagA').checked;
  else if (e.key === '2') $('flagB').checked = !$('flagB').checked;
});
show();
</script>
</body>
</html>
`;
}
