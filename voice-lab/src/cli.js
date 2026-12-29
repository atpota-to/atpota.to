#!/usr/bin/env node
// cli.js
// The lab's commands. README.md says what each is for and in what order.
//
//   npm run lab -- fetch poe.atpota.to <a person>     read accounts' public posts into data/
//   npm run lab -- baseline --people <a person>       how Poe's live posts measure beside people's
//   npm run lab -- contrast poe.atpota.to <a person>  the shapes that set one batch apart from another
//   npm run lab -- tasks --from poe.atpota.to --since 2026-12-01 --model <id> --out fixtures/posts.json
//   npm run lab -- run --name pilot --tasks fixtures/posts.json --conditions production,generic,current --model <id>
//   npm run lab -- report pilot --people <a person>
//   npm run lab -- rate pilot                         a page of blind pairs of posts to read
//   npm run lab -- rate pilot --feed 6                the same, as pairs of feeds six posts long
//   npm run lab -- votes pilot votes.json             add a person's votes to the run
//   npm run lab -- judge pilot --model <id> [--feed]  a model's votes on the same pairs
//
// fetch, baseline, contrast, report, rate and votes are free. tasks, run and
// judge call a model through the Vercel AI Gateway (AI_GATEWAY_API_KEY) and
// print what the gateway says they cost.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { LAB, cacheAccount, cached, usable, isWeather } from './corpus.js';
import { MEASURES, samenessAt } from './sameness.js';
import { separability, distinguishing } from './contrast.js';
import { chatFor } from './model.js';
import { RUNS, run, readTasks, readOutputs, readMeta } from './run.js';
import { score, format, markdown } from './report.js';
import { buildPairs, page, tally, agreement } from './rate.js';
import { judgePairs, deriveTask } from './judge.js';

const argv = process.argv.slice(2);
const command = argv[0];
const VALUE_FLAGS = new Set(['--people', '--size', '--kind', '--top', '--from', '--since', '--until', '--model', '--out', '--max',
  '--name', '--tasks', '--conditions', '--samples', '--history', '--reasoning', '--temperature', '--limit', '--pairs', '--seed', '--baseline']);
const flag = (name) => argv.includes(name);
const option = (name, fallback = null) => {
  const i = argv.indexOf(name);
  return i === -1 || argv[i + 1] == null ? fallback : argv[i + 1];
};
const list = (name) => (option(name) ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const positional = argv.slice(1).filter((a, i, all) => !a.startsWith('--') && !VALUE_FLAGS.has(all[i - 1]));

const say = (...lines) => console.log(lines.join('\n'));
const fail = (message) => { console.error(`  ${message}`); process.exit(64); };
const runDir = (name) => {
  if (!name) fail('which run? give its name');
  const dir = join(RUNS, name);
  if (!existsSync(join(dir, 'meta.json'))) fail(`no run called "${name}" under ${RUNS}`);
  return dir;
};
const corpus = (name) => cached(name) ?? fail(`"${name}" has not been fetched: npm run lab -- fetch ${name}`);
const row = (label, m) => `  ${label.padEnd(30)} ${MEASURES.map((x) => `${m[x.key].mean.toFixed(2)} [${m[x.key].lo.toFixed(2)},${m[x.key].hi.toFixed(2)}]`.padEnd(19)).join(' ')}`;
const header = () => [
  `  ${''.padEnd(30)} ${MEASURES.map((x) => x.label.padEnd(19)).join(' ')}`,
  `  ${''.padEnd(30)} ${MEASURES.map((x) => `(${x.better} is better)`.padEnd(19)).join(' ')}`,
];

async function main() {
  if (command === 'fetch') {
    if (!positional.length) fail('fetch which accounts? e.g. fetch poe.atpota.to someone.example');
    for (const name of positional) {
      const { posts } = await cacheAccount(name, { max: Number(option('--max', 600)) });
      const top = usable(posts, { kind: 'post' }).length;
      const replies = usable(posts, { kind: 'reply' }).length;
      say(`  ${name}: ${posts.length} posts read, ${top} posts and ${replies} replies usable, ${posts.at(-1)?.at.slice(0, 10)} to ${posts[0]?.at.slice(0, 10)}`);
    }
    return;
  }

  if (command === 'baseline') {
    const poe = positional[0] ?? 'poe.atpota.to';
    const people = list('--people');
    const size = Number(option('--size', 24));
    const since = option('--since');
    const posts = corpus(poe);
    const options = { size, draws: 300, seed: 7 };
    const batches = [
      [`${poe} weather posts`, usable(posts, { kind: 'post', since }).filter(isWeather)],
      [`${poe} other posts`, usable(posts, { kind: 'post', since }).filter((p) => !isWeather(p))],
      [`${poe} replies`, usable(posts, { kind: 'reply', since })],
      ...people.flatMap((name) => [
        [`${name} posts`, usable(corpus(name), { kind: 'post' })],
        [`${name} replies`, usable(corpus(name), { kind: 'reply' })],
      ]),
    ].filter(([, batch]) => batch.length >= size);
    say('', `  sameness, ${size} posts at a time${since ? `, ${poe} since ${since}` : ''}`, '', ...header());
    for (const [label, batch] of batches) say(row(`${label} (${batch.length})`, samenessAt(batch.map((p) => p.text), options)));
    if (people.length) {
      for (const kind of ['post', 'reply']) {
        const mine = usable(posts, { kind, since }).map((p) => p.text);
        const theirs = people.flatMap((name) => usable(corpus(name), { kind }).map((p) => p.text));
        if (mine.length < 20 || theirs.length < 20) continue;
        const sep = separability(mine, theirs, { seed: 7 });
        say('', `  ${poe} ${kind === 'post' ? 'posts' : 'replies'} against people's: told apart ${sep.mean.toFixed(2)} [${sep.lo.toFixed(2)},${sep.hi.toFixed(2)}] of the time (0.50 = written alike), on shape alone`);
        say(`  what gives ${poe} away (shape, posts holding it, people's posts holding it, an example):`);
        for (const t of distinguishing(mine, theirs, { top: 10 })) say(`    ${t.shape.padEnd(22)} ${String(t.inA).padStart(3)} of ${mine.length}  people ${String(t.inB).padStart(3)} of ${theirs.length}   ${t.example ?? ''}`);
      }
    } else {
      say('', '  no people to compare with: add --people <account,account> after fetching them');
    }
    say('');
    return;
  }

  if (command === 'contrast') {
    const [a, b] = positional;
    if (!a || !b) fail('contrast which two? e.g. contrast poe.atpota.to someone.example --kind reply');
    const kind = option('--kind', 'post');
    const texts = (name) => {
      const fromRun = name.match(/^run:([^:]+):(.+)$/);
      if (fromRun) return readOutputs(runDir(fromRun[1])).filter((r) => r.condition === fromRun[2]).map((r) => r.text);
      return usable(corpus(name), { kind }).map((p) => p.text);
    };
    const ta = texts(a);
    const tb = texts(b);
    const sep = separability(ta, tb, { seed: 7 });
    say('', `  ${a} (${ta.length}) against ${b} (${tb.length}): told apart ${sep.mean.toFixed(2)} [${sep.lo.toFixed(2)},${sep.hi.toFixed(2)}] of the time on shape alone`, '');
    for (const [x, y, tx, ty] of [[a, b, ta, tb], [b, a, tb, ta]]) {
      say(`  what sets ${x} apart from ${y}:`);
      for (const t of distinguishing(tx, ty, { top: Number(option('--top', 12)) })) say(`    ${t.shape.padEnd(22)} ${String(t.inA).padStart(3)} of ${tx.length}  other ${String(t.inB).padStart(3)} of ${ty.length}   ${t.example ?? ''}`);
      say('');
    }
    return;
  }

  if (command === 'tasks') {
    const from = option('--from') ?? fail('tasks --from <account>');
    const model = option('--model') ?? fail('tasks needs --model, to read the facts out of each post');
    const out = resolve(option('--out') ?? join(LAB, 'fixtures', 'posts.json'));
    const kind = option('--kind', 'post');
    const picked = usable(cached(from) ?? (await cacheAccount(from)).posts, { kind, since: option('--since'), until: option('--until') })
      .filter((p) => !/^a new issue of my weekly/.test(p.text))
      .slice(0, Number(option('--max', 40)));
    const chat = chatFor(model);
    let usd = 0;
    const tasks = [];
    const queue = [...picked];
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (let post = queue.shift(); post; post = queue.shift()) {
        const made = await deriveTask(post, { model, chat, kind: kind === 'reply' ? 'reply' : isWeather(post) ? 'weather' : 'wander' });
        if (made) { tasks.push(made.task); usd += made.usd; }
        else say(`  left out, facts did not cover the post: ${post.text.slice(0, 60).replace(/\n/g, ' ')}…`);
      }
    }));
    tasks.sort((a, b) => a.at.localeCompare(b.at));
    writeFileSync(out, `${JSON.stringify(tasks, null, 2)}\n`);
    say(`  ${tasks.length} tasks from ${picked.length} posts written to ${out}, about $${usd.toFixed(2)}`);
    return;
  }

  if (command === 'run') {
    const name = option('--name') ?? fail('run --name <a name for this run>');
    const tasksFile = resolve(option('--tasks') ?? join(LAB, 'fixtures', 'posts.json'));
    const model = option('--model') ?? fail('run --model <an AI Gateway id, e.g. anthropic/claude-opus-5>');
    const conditions = list('--conditions');
    if (!conditions.length) fail('run --conditions production,generic,current,...');
    const limit = Number(option('--limit', 0));
    const tasks = limit ? readTasks(tasksFile).slice(0, limit) : readTasks(tasksFile);
    let count = 0;
    const result = await run({
      name, tasks, tasksFile, conditions, model,
      samples: Number(option('--samples', 1)),
      history: Number(option('--history', 8)),
      reasoning: option('--reasoning') ?? undefined,
      temperature: option('--temperature') != null ? Number(option('--temperature')) : undefined,
      onRow: () => { if (++count % 10 === 0) process.stderr.write(`  ${count} posts written\n`); },
    });
    say(`  ${result.rows.length} posts in ${result.dir}, ${result.calls} model calls, about $${result.usd.toFixed(2)}`, `  next: npm run lab -- report ${name}`);
    return;
  }

  if (command === 'report') {
    const dir = runDir(positional[0]);
    const scored = score(dir, { people: list('--people'), size: Number(option('--size', 24)), baseline: option('--baseline') });
    say('', ...format(scored), '');
    writeFileSync(join(dir, 'report.md'), markdown(scored));
    const slim = { ...scored, conditions: scored.conditions.map(({ first, ...rest }) => rest) };
    writeFileSync(join(dir, 'report.json'), JSON.stringify(slim, null, 1));
    say(`  posts to read and the shapes behind the numbers: ${join(dir, 'report.md')}`);
    return;
  }

  if (command === 'rate') {
    const dir = runDir(positional[0]);
    const meta = readMeta(dir);
    const tasks = meta.tasksFile && existsSync(meta.tasksFile) ? readTasks(meta.tasksFile) : [];
    const feed = flag('--feed') ? Number(option('--feed')) || 6 : 0;
    const pairs = buildPairs(readOutputs(dir), {
      conditions: list('--conditions').length ? list('--conditions') : null,
      max: Number(option('--pairs', feed ? 12 : 40)),
      seed: option('--seed', meta.name),
      feed,
      order: tasks.map((t) => t.id),
    });
    const stem = feed ? 'feed' : 'post';
    writeFileSync(join(dir, `pairs-${stem}.json`), JSON.stringify(pairs, null, 1));
    writeFileSync(join(dir, `rate-${stem}.html`), page(pairs, tasks, { name: meta.name }));
    say(`  ${pairs.length} blind pairs of ${feed ? `feeds, ${feed} posts each` : 'posts'}: open ${join(dir, `rate-${stem}.html`)} in a browser`);
    return;
  }

  if (command === 'votes') {
    const dir = runDir(positional[0]);
    const file = positional[1] ?? fail('votes <run> <the votes.json the page gave you>');
    const given = JSON.parse(readFileSync(resolve(file), 'utf8'));
    if (!Array.isArray(given.pairs) || !Array.isArray(given.votes)) fail(`${file} is not a votes file from the rating page`);
    const stem = given.pairs.some((p) => Array.isArray(p.a?.posts)) ? 'feed' : 'post';
    writeFileSync(join(dir, `votes-${stem}.json`), JSON.stringify(given, null, 1));
    printTally(`a person, ${stem === 'feed' ? 'feeds' : 'single posts'}`, tally(given.pairs, given.votes));
    const judged = join(dir, `judge-${stem}.json`);
    if (existsSync(judged)) {
      const agree = agreement(given.votes, JSON.parse(readFileSync(judged, 'utf8')).votes);
      say(`  the model judge made the same pick on ${Math.round(agree.same * 100)}% of the ${agree.n} pairs you both read (a coin choosing between left, right and no preference manages about a third)`);
    }
    return;
  }

  if (command === 'judge') {
    const dir = runDir(positional[0]);
    const model = option('--model') ?? fail('judge --model <an AI Gateway id, from a different family than the writer>');
    const stem = flag('--feed') ? 'feed' : 'post';
    const pairsFile = join(dir, `pairs-${stem}.json`);
    if (!existsSync(pairsFile)) fail(`make the pairs first: npm run lab -- rate ${positional[0]}${stem === 'feed' ? ' --feed 6' : ''}`);
    const pairs = JSON.parse(readFileSync(pairsFile, 'utf8'));
    const { votes, usd } = await judgePairs(pairs, { model, chat: chatFor(model) });
    writeFileSync(join(dir, `judge-${stem}.json`), JSON.stringify({ model, pairs, votes }, null, 1));
    printTally(`${model}, ${stem === 'feed' ? 'feeds' : 'single posts'}, about $${usd.toFixed(2)}`, tally(pairs, votes));
    say(`  ${votes.filter((v) => !v.steady).length} of ${votes.length} picks flipped when the two swapped places and count as ties`);
    const human = join(dir, `votes-${stem}.json`);
    if (existsSync(human)) {
      const agree = agreement(JSON.parse(readFileSync(human, 'utf8')).votes, votes);
      say(`  same pick as the person on ${Math.round(agree.same * 100)}% of ${agree.n} pairs`);
    } else {
      say('  no person has read these pairs yet, so there is nothing to check the judge against');
    }
    return;
  }

  say(readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 18).map((l) => l.replace(/^\/\/ ?/, '  ')).join('\n'));
  process.exit(command ? 64 : 0);
}

function printTally(who, t) {
  say('', `  ${t.votes} pairs read by ${who}`);
  for (const c of t.conditions) {
    say(`  ${c.name.padEnd(28)} preferred ${String(Math.round(c.rate.mean * 100)).padStart(3)}% [${Math.round(c.rate.lo * 100)}, ${Math.round(c.rate.hi * 100)}] of ${c.n}   read as machine-written ${Math.round(c.flagged * 100)}%`);
  }
  say('');
}

mkdirSync(RUNS, { recursive: true });
main().catch((err) => { console.error(`  ${err.message}`); process.exit(1); });
