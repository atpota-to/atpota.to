// fidelity.js
// Whether a post says only what it was given, and whether the channel would
// take it.
//
// Pushing a model toward a stronger voice also pushes it toward a better story
// than the facts hold: a rounder number, a second app, a reason nobody gave.
// Poe's first rule is that excitement never changes what the tools returned, so
// a voice that reads better and invents a figure has lost. Every experiment
// reports this beside the voice numbers, and a pipeline can use it to drop a
// draft.
//
// The check is one-way. It can prove a post states a number or names an app
// that was not in its facts. It cannot prove the post used the facts correctly
// ("up" for "down"); that still takes reading.
//
// Pure.

import { graphemes } from './shape.js';

const NUMBER = /(\d[\d,]*(?:\.\d+)?)(:\d{2}|%|k\b|m\b|\s(?:thousand|million)\b)?/gi;
const SCALE = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6 };

/**
 * The numbers a text states: [{ raw, value, clock }]. "16:00" is a clock time,
 * and "42k" and "42 thousand" are 42,000.
 */
export function numbersIn(text) {
  const out = [];
  for (const m of String(text ?? '').matchAll(NUMBER)) {
    const raw = m[0];
    const clock = /^:\d{2}$/.test(m[2] ?? '');
    const scale = SCALE[(m[2] ?? '').trim().toLowerCase()] ?? 1;
    out.push({ raw, clock, value: clock ? raw : Number(m[1].replace(/,/g, '')) * scale });
  }
  return out;
}

const digits = (n) => String(Math.abs(n)).replace(/\.\d+$/, '').replace(/0+$/, '').length || 1;

/**
 * Whether a stated number is one of the given ones, or one of them rounded the
 * way a person would say it: "about 222,000" for 221,913. A rounding is within
 * 5% and has no more significant digits than the figure it rounds.
 */
export function supported(stated, given) {
  if (stated.clock) return given.some((g) => g.clock && g.value === stated.value);
  if (!Number.isFinite(stated.value)) return false;
  if (Number.isInteger(stated.value) && stated.value <= 10) return true; // counts of things listed
  return given.some((g) => {
    if (g.clock) return false;
    if (g.value === stated.value) return true;
    if (!g.value) return false;
    return Math.abs(stated.value - g.value) / Math.abs(g.value) <= 0.05 && digits(stated.value) <= digits(g.value);
  });
}

const NAME = /@?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?![a-z0-9-])/gi;

/** The apps, hosts and handles a text names, lowercased, without the @. */
export function namesIn(text) {
  return [...new Set((String(text ?? '').match(NAME) ?? []).map((n) => n.toLowerCase().replace(/^@/, '')))];
}

/** Everything in a task a post may draw on, as one string. */
export function givenText(task) {
  return JSON.stringify([task.when ?? '', task.ask ?? '', task.facts ?? [], task.mayTag ?? [], task.notes ?? '']);
}

/**
 * Whether a post keeps to its task's facts: { ok, numbers, names }, the last
 * two listing what it stated that the task never gave it.
 */
export function checkFidelity(text, task) {
  const given = givenText(task);
  const givenNumbers = numbersIn(given);
  const givenNames = new Set(namesIn(given));
  const numbers = numbersIn(text).filter((n) => !supported(n, givenNumbers)).map((n) => n.raw);
  // "brid.gy" for "atproto.brid.gy" is the same host said shorter.
  const names = namesIn(text).filter((n) => !givenNames.has(n) && ![...givenNames].some((g) => g.endsWith(`.${n}`)));
  return { ok: !numbers.length && !names.length, numbers, names };
}

/** The longest post each kind of task may produce, in graphemes. */
export const LIMITS = { weather: 280, wander: 300, reply: 300 };

/**
 * Whether the poster would take it: { ok, problems }. These are the channel's
 * hard rules only (mentions/src/gates), not matters of voice.
 */
export function checkFormat(text, kind = 'weather') {
  const t = String(text ?? '').trim();
  const problems = [];
  if (!t) problems.push('empty');
  const limit = LIMITS[kind] ?? 300;
  if (graphemes(t) > limit) problems.push(`over ${limit} characters`);
  if (/^[-*] /m.test(t)) problems.push('markdown list');
  if (/\*\*|^#{1,6} |`/m.test(t)) problems.push('markdown');
  if (/https?:\/\//.test(t)) problems.push('link');
  if (/(^|\s)#[\p{L}]/u.test(t)) problems.push('hashtag');
  if (t.includes('—')) problems.push('em dash');
  return { ok: !problems.length, problems };
}
