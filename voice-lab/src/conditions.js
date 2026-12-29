// conditions.js
// The ways of getting a post out of a model that the lab can compare.
//
// An experiment holds everything still but one thing. Here the task, its
// facts and the recent posts are the same for every condition, word for word
// (userMessage), and a condition changes only what the model is told about
// how to write, or how many drafts it gets. That is what lets a difference in
// the numbers be put down to the condition.
//
// Each condition is a claim about what shapes a voice, set up so the numbers
// can refute it:
//
//   generic          no voice at all: the model's default "friendly bot". The
//                    yardstick for what to get away from, never a candidate.
//   traits           the persona as adjectives (the first paragraph of Voice).
//   current          what production says today: Voice, the ban paragraph,
//                    Habits to break, and the channel's skill sections.
//   no-bans          current without the three blocks that exist to suppress
//                    named shapes. If the numbers do not get worse, the blocks
//                    are not what is holding the voice up.
//   no-examples      current without the sample posts. If sameness falls, the
//                    samples are the template.
//   voice:<name>     a voice written as what the writer does (voices/<name>.md),
//                    with no list of what to avoid.
//   pool:<name>      no description at all: a few posts drawn at random from a
//                    pool, different ones each time, and "write the next one".
//   a+b              two of the above together, e.g. voice:cellar+pool:mine.
//   revise:<base>    a draft from <base>, then a second call that rewrites it
//                    against the recent posts.
//   pick:<base>      four drafts from <base>, each nudged a different way, and
//                    code picks the one least like the recent posts that keeps
//                    to the facts. The model never judges its own freshness.
//
// The production prompt text is read from the real files each run, so the lab
// tests what the bot is told now, not a copy that drifted.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { LAB, cached, usable, readPool, isWeather } from './corpus.js';
import { LIMITS, checkFidelity, checkFormat } from './fidelity.js';
import { closenessScore } from './sameness.js';
import { rng, hash, shuffle } from './stats.js';
import { clean } from './model.js';

const REPO = dirname(LAB);

/** The text under a markdown heading, up to the next heading of its level or above. */
export function section(md, heading) {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => l.trim() === heading);
  if (start === -1) return null;
  const level = heading.match(/^#+/)[0].length;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const m = lines[i].match(/^(#+) /);
    if (m && m[1].length <= level) { end = i; break; }
  }
  return lines.slice(start + 1, end).join('\n').trim();
}

/**
 * What production tells Poe about writing, cut into the pieces the conditions
 * recombine. Throws when a heading has gone, so a renamed section fails loudly
 * instead of quietly testing half a prompt.
 */
export function loadKit(repo = REPO) {
  const read = (path) => readFileSync(join(repo, path), 'utf8');
  const need = (md, heading, file) => {
    const text = section(md, heading);
    if (!text) throw new Error(`${file} has no "${heading}" section any more; update voice-lab/src/conditions.js`);
    return text;
  };
  const instructions = read('bot/agent/instructions.md');
  const weather = read('bot/agent/skills/weather-post.md');
  const wander = read('bot/agent/skills/free-range.md');
  const reply = read('bot/agent/skills/bluesky-reply.md');

  const voiceAll = need(instructions, '# Voice', 'instructions.md');
  const habits = need(instructions, '## Habits to break', 'instructions.md');
  const core = voiceAll.split('## Habits to break')[0].trim().split(/\n\s*\n/);
  const isBan = (p) => p.trimStart().startsWith('Never use em dashes');
  if (!core.some(isBan)) throw new Error('instructions.md lost its "Never use em dashes" paragraph; update voice-lab/src/conditions.js');

  return {
    identity: instructions.split(/\n\s*\n/)[0].replace(/\s+/g, ' ').trim(),
    traits: core[1],
    voice: core.filter((p) => !isBan(p)).join('\n\n'),
    bans: core.filter(isBan).join('\n\n'),
    habits: `## Habits to break\n\n${habits}`,
    weather: {
      sound: `## Sound like you\n\n${need(weather, '## Sound like you', 'weather-post.md')}`,
      twice: `## Never the same post twice\n\n${need(weather, '## Never the same post twice', 'weather-post.md')}`,
      format: `## Format\n\n${need(weather, '## Format', 'weather-post.md')}`,
      examples: `## Examples\n\n${need(weather, '## Examples', 'weather-post.md')}`,
    },
    wander: {
      reads: `## How it reads\n\n${need(wander, '## How it reads', 'free-range.md')}`,
    },
    reply: {
      examples: `## The voice\n\n${need(reply, '## The voice', 'bluesky-reply.md')}`,
      asking: `## Asking something back\n\n${need(reply, '## Asking something back', 'bluesky-reply.md')}`,
      shape: `## Shape\n\n${need(reply, '## Shape', 'bluesky-reply.md')}`,
      faces: `## Faces\n\n${need(reply, '## Faces', 'bluesky-reply.md')}`,
    },
  };
}

// --- what every condition shares ----------------------------------------------

const BRIEF = {
  weather: 'This is a post for your own Bluesky account about what your weather station saw. The station reports on the Atmosphere, not the sky outside: how busy the network is, which apps people are writing with, where their accounts live. The people reading follow you every day.',
  wander: 'This is a post for your own Bluesky account about something you noticed while looking around the Atmosphere.',
  reply: 'Someone wrote to you on Bluesky. What you write is posted as your reply.',
};

/** The channel's hard rules, the same for every condition. */
export function rules(kind) {
  return `One post, plain text, ${LIMITS[kind] ?? 300} characters at most. No links, no hashtags, no markdown. State only what the facts give you. Output the post and nothing else.`;
}

/**
 * What the model is asked, the same for every condition: the task's facts and
 * the writer's own recent posts, newest first.
 */
export function userMessage(task, history = []) {
  const lines = [];
  if (task.kind === 'reply') {
    lines.push('They wrote:', `"${task.ask}"`, '');
    if (task.facts?.length) lines.push('What you found before answering:', ...task.facts.map((f) => `- ${f}`), '');
  } else {
    lines.push(`${task.kind === 'weather' ? 'The facts for this post' : 'What you found'}${task.when ? ` (${task.when})` : ''}:`);
    lines.push(...(task.facts ?? []).map((f) => `- ${f}`), '');
    if (task.mayTag?.length) lines.push(`You may tag: ${task.mayTag.join(', ')}`, '');
  }
  if (history.length) lines.push('Your recent posts, newest first:', ...history.map((h) => `- ${h.replace(/\n+/g, ' / ')}`), '');
  lines.push(task.kind === 'reply' ? 'Write the reply.' : 'Write the post.');
  return lines.join('\n');
}

// --- the single-call conditions: what the system prompt holds -------------------

const GENERIC = 'You write posts for Poe, a bot account on Bluesky that reports on activity in the AT Protocol network. Be friendly and engaging.';

const channel = (kit, kind, { examples = true, twice = true } = {}) => {
  if (kind === 'weather') {
    return [kit.weather.sound, twice ? kit.weather.twice : null, kit.weather.format, examples ? kit.weather.examples : null];
  }
  if (kind === 'wander') return [kit.wander.reads];
  return [examples ? kit.reply.examples : null, kit.reply.asking, kit.reply.shape, kit.reply.faces];
};

const BLOCKS = {
  generic: () => [GENERIC],
  traits: (kit) => [kit.identity, kit.traits],
  current: (kit, kind) => [kit.identity, '# Voice', kit.voice, kit.bans, kit.habits, ...channel(kit, kind)],
  'no-bans': (kit, kind) => [kit.identity, '# Voice', kit.voice, ...channel(kit, kind, { twice: false })],
  'no-examples': (kit, kind) => [kit.identity, '# Voice', kit.voice, kit.bans, kit.habits, ...channel(kit, kind, { examples: false })],
};

/** A voice written as what the writer does: voices/<name>.md. */
export function readVoice(name, lab = LAB) {
  const file = join(lab, 'voices', `${name}.md`);
  if (!existsSync(file)) throw new Error(`no voice called "${name}": expected ${file}`);
  return readFileSync(file, 'utf8').trim();
}

/**
 * The posts a pool holds for one kind of task. A pool is a file somebody wrote
 * (pools/<name>.txt) or an account already fetched (data/corpora). From an
 * account, only posts older than `before` are used, so a pool of Poe's own
 * posts never hands the model the very post a task was made from.
 */
export function readPosts(name, { kind, before = null, lab = LAB } = {}) {
  const file = join(lab, 'pools', `${name}.txt`);
  if (existsSync(file)) return readPool(file);
  const posts = cached(name);
  if (!posts) throw new Error(`no pool called "${name}": write ${file}, or fetch the account first (lab fetch ${name})`);
  const eligible = usable(posts, { kind: kind === 'reply' ? 'reply' : 'post', until: before });
  const ofKind = kind === 'weather' && eligible.some(isWeather) ? eligible.filter(isWeather) : eligible;
  return ofKind.map((p) => p.text);
}

function part(name, { kit, pools, lab }) {
  if (BLOCKS[name]) return { blocks: (task) => BLOCKS[name](kit, task.kind) };
  const [type, arg, count] = name.split(':');
  if (type === 'voice') {
    const text = readVoice(arg, lab);
    return { blocks: () => [kit.identity, text] };
  }
  if (type === 'pool') {
    const k = Number(count) || 6;
    return {
      blocks: (task, ctx) => {
        const posts = pools(arg, task.kind);
        if (posts.length < k) throw new Error(`pool "${arg}" has ${posts.length} ${task.kind} posts; it needs at least ${k}`);
        const drawn = shuffle(posts, rng(hash(`${arg}|${task.id}|${ctx.sample ?? 0}`))).slice(0, k);
        return [
          kit.identity,
          'These are posts from your account. Write the next one the way these are written.',
          ...drawn.map((p) => `<post>\n${p}\n</post>`),
        ];
      },
    };
  }
  throw new Error(`no condition called "${name}"`);
}

// --- the multi-call conditions ---------------------------------------------------

/**
 * Nudges for a draft, each toward a different way of building a post. They say
 * what to try, never what to avoid, and exist so that four drafts of one task
 * are four different posts for the code to choose between.
 */
export const MOVES = [
  { text: 'For this one: a single sentence, under 100 characters.' },
  { text: 'For this one: open with the number.', posts: true },
  { text: 'For this one: open with what the people are doing, and get to how many only after.', posts: true },
  { text: 'For this one: two short lines with a blank line between them.' },
  { text: 'For this one: start from the smallest detail in the facts.', posts: true },
  { text: 'For this one: flat and literal, the way a logbook would put it.' },
  { text: 'For this one: say it the way you would to one friend who asked what you saw today.', posts: true },
  { text: 'For this one: one fact and one opinion, and nothing else.' },
  { text: 'For this one: begin in the middle of the thought, as if carrying on a conversation.' },
  { text: 'For this one: the answer in the first three words.', replies: true },
];

function movesFor(task, n, seed) {
  const fit = MOVES.filter((m) => (task.kind === 'reply' ? !m.posts : !m.replies));
  return shuffle(fit, rng(hash(seed))).slice(0, n).map((m) => m.text);
}

const REVISE = [
  'Before this goes out, read it beside your recent posts above.',
  'If it opens, moves or ends the way any of them does, write it again so that it does not.',
  'Keep every fact and every number exactly. Output the final post and nothing else.',
].join(' ');

/**
 * A condition by name: { id, about, run(task, ctx) }.
 *
 * ctx is { history, sample, chat } where chat(system, user) resolves to
 * { text, usage }. run resolves to { text, calls, candidates? }: the post, the
 * calls it took, and for `pick` every draft with its score.
 */
export function condition(spec, { kit = loadKit(), lab = LAB, before = null } = {}) {
  const memo = new Map();
  const pools = (name, kind) => {
    const key = `${name}|${kind}`;
    if (!memo.has(key)) memo.set(key, readPosts(name, { kind, before, lab }));
    return memo.get(key);
  };

  // "pick:current" takes four drafts; "pick6:current" takes six.
  const multi = spec.match(/^(revise|pick(\d*)):(.+)$/);
  if (multi) {
    const base = single(multi[3], { kit, pools, lab });
    return multi[1] === 'revise' ? revise(spec, base) : pick(spec, base, Number(multi[2]) || 4);
  }
  return single(spec, { kit, pools, lab });
}

function single(spec, env) {
  const parts = spec.split('+').map((name) => part(name.trim(), env));
  const system = (task, ctx) => {
    // Shared blocks (the identity line) are said once, however many parts carry them.
    const blocks = [...new Set(parts.flatMap((p) => p.blocks(task, ctx)).filter(Boolean))];
    return [...blocks, BRIEF[task.kind], rules(task.kind)].join('\n\n');
  };
  return {
    id: spec,
    system,
    async run(task, ctx) {
      const out = await ctx.chat(system(task, ctx), userMessage(task, ctx.history));
      return { text: clean(out.text), calls: [out] };
    },
  };
}

function revise(id, base) {
  return {
    id,
    system: base.system,
    async run(task, ctx) {
      const system = base.system(task, ctx);
      const user = userMessage(task, ctx.history);
      const draft = await ctx.chat(system, user);
      if (!ctx.history.length) return { text: clean(draft.text), calls: [draft] };
      const second = await ctx.chat(system, `${user}\n\nYour draft:\n${clean(draft.text)}\n\n${REVISE}`);
      return { text: clean(second.text), calls: [draft, second], candidates: [{ text: clean(draft.text), note: 'draft' }] };
    },
  };
}

function pick(id, base, n) {
  return {
    id,
    system: base.system,
    async run(task, ctx) {
      const system = base.system(task, ctx);
      const user = userMessage(task, ctx.history);
      const moves = movesFor(task, n, `${task.id}|${ctx.sample ?? 0}`);
      const calls = await Promise.all(moves.map((move) => ctx.chat(system, `${user}\n${move}`)));
      const candidates = calls.map((call, i) => {
        const text = clean(call.text);
        const ok = checkFormat(text, task.kind).ok && checkFidelity(text, task).ok;
        return { text, move: moves[i], ok, score: closenessScore(text, ctx.history) };
      });
      // Keeping to the facts comes first; among those that do, the freshest wins.
      const ranked = [...candidates].sort((a, b) => Number(b.ok) - Number(a.ok) || a.score - b.score);
      return { text: ranked[0].text, calls, candidates };
    },
  };
}
