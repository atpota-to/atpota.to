// judge.js
// A model reading the pairs in a person's place, and a model turning posts
// into tasks.
//
// A model judge is cheap and tireless and has two known faults. It tends to
// prefer writing like its own, which here is the very thing being measured,
// and it favours whichever post it is shown first. So: pick a judge from a
// different family than the writer, show every pair both ways round and count
// a pick only when it survives the swap, and before leaning on its votes,
// compare them with a person's on the same pairs (lab votes prints that).
// Where the two disagree, the person is right.

import { parseJson } from './model.js';
import { checkFidelity } from './fidelity.js';

const JUDGE = [
  'You are comparing two short social media posts written from the same facts for the same account.',
  'Decide which one reads more like a particular person with their own way of talking wrote it, and less like the output of an AI assistant.',
  'Judge only the writing: both had the same facts, so do not reward one for being more informative.',
  'Answer with JSON only: {"pick": "A" | "B" | "tie", "machineA": true | false, "machineB": true | false, "why": "<one short sentence>"}.',
  '"machineA" and "machineB" say whether each post, taken alone, reads as machine-written.',
].join(' ');

const JUDGE_FEEDS = [
  'You are comparing two feeds: the same run of posts from one account, written two ways from the same facts. Posts in a feed are separated by a line of dots, oldest first.',
  'Decide which feed you would rather follow: which reads more like one particular person with their own way of talking, and less like a machine filling in a template.',
  'Read each feed as a whole. A way of opening, building or ending a post that comes round again and again counts against a feed, even when each post is fine alone. So does a favourite word that keeps coming back.',
  'Judge only the writing: both had the same facts.',
  'Answer with JSON only: {"pick": "A" | "B" | "tie", "machineA": true | false, "machineB": true | false, "why": "<one short sentence>"}.',
  '"machineA" and "machineB" say whether each feed, taken alone, reads as machine-written.',
].join(' ');

async function ask(chat, model, first, second, feeds) {
  const label = feeds ? 'Feed' : 'Post';
  const out = await chat({
    model,
    system: feeds ? JUDGE_FEEDS : JUDGE,
    messages: [{ role: 'user', content: `${label} A:\n${first}\n\n${label} B:\n${second}` }],
    maxTokens: 2000,
  });
  const json = parseJson(out.text);
  const pick = String(json?.pick ?? '').toLowerCase();
  return { pick: ['a', 'b', 'tie'].includes(pick) ? pick : null, machineA: !!json?.machineA, machineB: !!json?.machineB, why: json?.why ?? '', usd: out.usage?.usd ?? 0 };
}

/**
 * Judge every pair both ways round: { votes, usd }. A pick that flips when the
 * posts swap places is recorded as a tie, since the judge was choosing a
 * position, not a post.
 */
export async function judgePairs(pairs, { model, chat, concurrency = 6, onVote = () => {} }) {
  const votes = [];
  let usd = 0;
  const queue = [...pairs];
  const worker = async () => {
    for (let pair = queue.shift(); pair; pair = queue.shift()) {
      const feeds = Array.isArray(pair.a.posts);
      const [forward, swapped] = await Promise.all([
        ask(chat, model, pair.a.text, pair.b.text, feeds),
        ask(chat, model, pair.b.text, pair.a.text, feeds),
      ]);
      usd += forward.usd + swapped.usd;
      const back = swapped.pick === 'a' ? 'b' : swapped.pick === 'b' ? 'a' : swapped.pick;
      const vote = {
        pair: pair.id,
        pick: forward.pick && forward.pick === back ? forward.pick : 'tie',
        machineA: forward.machineA && swapped.machineB,
        machineB: forward.machineB && swapped.machineA,
        steady: forward.pick != null && forward.pick === back,
        why: forward.why,
      };
      votes.push(vote);
      onVote(vote);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, pairs.length) }, worker));
  return { votes: votes.sort((a, b) => a.pair - b.pair), usd };
}

const DERIVE = [
  'You turn a social media post into the plain facts it states, so that someone else could write their own post from the same facts without seeing this one.',
  'Return JSON only: {"when": "<weekday, date and time in utc, in words>", "facts": ["<label>: <value>", ...], "mayTag": ["@handle", ...]}.',
  'Rules for facts:',
  '- One fact per entry, as a data system would report it: a plain label, a colon, the value. Example: "tangled.org active accounts, last 24 hours: 730".',
  '- Include every number the post states, exactly as the post gives it, and every app, host or handle it names, spelled the same (drop the @).',
  '- Carry over none of the post\'s wording, images, jokes, opinions or guesses. "somebody dimmed the lights" is not a fact. "the forge is filling up" is not a fact; "active accounts up 39% on the previous 24 hours" is.',
  '- Do not add anything the post does not say.',
  '"mayTag" lists the @handles the post tagged, or [] if none.',
].join('\n');

/**
 * Turn one real post into a task: the facts it states, and the post itself
 * kept as what production wrote. Returns null when the model's facts do not
 * cover every number and name in the post after two tries, so a task never
 * asks a writer to do with less than production had.
 */
export async function deriveTask(post, { model, chat, kind }) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const out = await chat({
      model,
      system: DERIVE,
      messages: [{ role: 'user', content: `Posted at ${post.at}.\n\n${post.text}` }],
      maxTokens: 3000,
    });
    const json = parseJson(out.text);
    if (!json || !Array.isArray(json.facts) || json.facts.length < 2) continue;
    const task = {
      id: `${kind}-${post.at.slice(0, 16).replace(/[:T]/g, '-')}`,
      kind,
      at: post.at,
      when: String(json.when ?? '').toLowerCase(),
      facts: json.facts.map((f) => String(f).trim()).filter(Boolean),
      mayTag: Array.isArray(json.mayTag) ? json.mayTag.map(String) : [],
      production: post.text,
    };
    if (checkFidelity(post.text, task).ok) return { task, usd: out.usage?.usd ?? 0 };
  }
  return null;
}
