// Made-up posts for the tests. Nothing here is a real person's post.

import { rng } from '../src/stats.js';

const pick = (list, random) => list[Math.floor(random() * list.length)];

const THINGS = ['recipes', 'photos', 'bookmarks', 'chess moves', 'playlists', 'book reviews', 'git repos', 'events', 'poems', 'maps', 'checklists', 'sketches'];
const APPS = ['tangled.org', 'leaflet.pub', 'smokesignal.events', 'bookhive.buzz', 'frontpage.fyi', 'recipe.exchange'];

/** One post written to the same template every time; only the nouns and numbers change. */
export function templated(count, seed = 1) {
  const random = rng(seed);
  return Array.from({ length: count }, () => {
    const n = 1000 + Math.floor(random() * 90000);
    return `a busy day in the atmosphere: ${n.toLocaleString('en-US')} accounts wrote ${pick(THINGS, random)} in the last 24 hours, up on the day before. ${pick(THINGS, random)}, ${pick(THINGS, random)} and ${pick(THINGS, random)}`;
  });
}

const FUNCTION = 'the a of in on to and but so if when i you it they we is was are not with for from at by this that there here then than my your its all some no just still again too very how why what who'.split(' ');
const CONTENT = 'potato shelf window river ladder button kettle tuesday winter gravel lantern signal archive basket engine meadow pocket thunder velvet whistle carried borrowed opened forgot painted counted dropped mended folded planted quiet crooked orange sudden narrow gentle'.split(' ');
const ENDS = ['.', '.', '?', '', '!', '...'];
const JOINS = [' ', ' ', '\n', '\n\n'];

function sentence(random) {
  const out = [pick(CONTENT, random)];
  const length = 1 + Math.floor(random() * 11);
  for (let i = 0; i < length; i++) {
    const roll = random();
    if (roll < 0.45) out.push(pick(FUNCTION, random));
    else if (roll < 0.88) out.push(pick(CONTENT, random));
    else if (roll < 0.93) out.push(String(Math.floor(random() * 5000) + 11));
    else if (roll < 0.96) out.push(pick(APPS, random));
    else out.push(`${out.pop()}${pick([',', ';', ':'], random)}`);
  }
  return out.join(' ') + pick(ENDS, random);
}

/**
 * Posts with nothing in common but the language: one to three sentences, each
 * a random run of words, so no two are built alike. They read as nonsense,
 * which is the point: any shape two of them share is there by chance.
 */
export function varied(count, seed = 1) {
  const random = rng(seed);
  return Array.from({ length: count }, () => {
    const sentences = 1 + Math.floor(random() * 3);
    let text = '';
    for (let s = 0; s < sentences; s++) text += (s ? pick(JOINS, random) : '') + sentence(random);
    return text;
  });
}

/** Weather tasks with made-up facts, oldest first. */
export function tasks(count, kind = 'weather') {
  return Array.from({ length: count }, (_, i) => ({
    id: `t${String(i + 1).padStart(2, '0')}`,
    kind,
    at: `2026-12-${String(i + 1).padStart(2, '0')}T16:00:00.000Z`,
    when: `day ${i + 1}, 16:00 utc`,
    ...(kind === 'reply' ? { ask: `how many people use tangled.org? (asked on day ${i + 1})` } : {}),
    facts: [`accounts that wrote a record, last 24 hours: ${40000 + i * 137}`, `tangled.org active accounts: ${700 + i}`],
    mayTag: [],
    production: varied(count, 99)[i],
  }));
}
