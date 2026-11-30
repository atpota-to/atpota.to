// export-labels.js
// The admin page's verdicts on what Poe didn't say, as eval cases: every mention
// a gate dropped, draft a gate refused or Poe declined, fallback reply, or weather
// moment not posted that an admin marked "should have answered", "good call",
// "should have posted" or "good skip" (review_label in db.js), with what was asked,
// what Poe drafted and what stopped it.
//
//   npm run -s export-labels                          JSON on stdout (-s keeps npm's banner off it)
//   npm run export-labels -- ~/labels.json            to a file, which must be outside the repo
//   npm run -s export-labels -- --kind refused --verdict should_have_answered --since 2026-11-01
//
// THESE ARE PEOPLE'S REAL POSTS, AND THE REPO IS PUBLIC. Every case carries
// `needsParaphrase: true`. Before a case becomes a fixture in the repo, rewrite
// its text in your own words, keeping the shape and whatever made it hard, so
// nobody could search for the original, and drop the marker only then. That's why
// this never writes into the repo: by default it writes nowhere but stdout, and it
// refuses an output path inside the checkout. It leaves out the people on the
// denylist too (they asked Poe to leave them alone) unless --include-denylisted.

import { writeFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import * as db from '../db.js';
import { outcomeRow } from '../admin.js';
import '../weather-posts.js';   // creates the weather table on a database that has never had one

export const WARNING = 'WARNING: PEOPLE\'S REAL POSTS. The repo is public. Paraphrase every case\'s text '
  + '(input.text, draft, said, detail and notes) before any of it is committed, and only then drop needsParaphrase.';
const CASE_WARNING = 'REAL POST: paraphrase before committing. Never commit this case as it is.';

/** The checkout this file is in: nothing here may be written inside it. */
export const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/** True when `path` is the repo or anywhere inside it. */
export function insideRepo(path, root = REPO_ROOT) {
  const rel = relative(resolve(root), resolve(path));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** What a verdict asks of Poe. What "answer" means depends on the kind: the gate lets it through, the draft goes out, Poe answers. */
const EXPECT = { should_have_answered: 'answer', good_call: 'no_answer', should_have_posted: 'post', good_skip: 'skip' };

function toCase(row, labels) {
  const latest = labels.at(-1);
  const base = {
    '//': CASE_WARNING,
    needsParaphrase: true,
    source: { kind: row.kind, refId: row.id },
    verdict: latest.verdict,
    expect: EXPECT[latest.verdict],
    agreed: labels.every((l) => l.verdict === latest.verdict),
    labels: labels.map((l) => ({ verdict: l.verdict, note: l.note, labeledAt: l.labeledAt })),
    at: row.at,
    gate: row.gate,
    detail: row.detail,
  };
  if (row.kind === 'weather') {
    return {
      ...base,
      input: { moment: row.moment, subject: row.subject, trigger: row.trigger, tagAccounts: row.tagAccounts },
      status: row.status, draft: row.draft, said: row.said, page: row.page,
    };
  }
  // No DID, handle or link: the case is about what was said, not who said it.
  return { ...base, input: { text: row.text, reason: row.reason }, draft: row.draft, said: row.said, next: row.next };
}

/**
 * Every labelled row matching the filters, one case per row with all its labels,
 * oldest label first. Rows that are gone, and people on the denylist, are counted
 * in `skipped` rather than exported.
 */
export function exportCases({ kind = null, verdict = null, since = null, includeDenylisted = false } = {}, nowMs = Date.now()) {
  if (kind != null && !db.REVIEW_KINDS.includes(kind)) throw new Error(`--kind must be one of ${db.REVIEW_KINDS.join(', ')}`);
  const verdicts = [...new Set(Object.values(db.REVIEW_VERDICTS).flat())];
  if (verdict != null && !verdicts.includes(verdict)) throw new Error(`--verdict must be one of ${verdicts.join(', ')}`);
  const sinceIso = since == null ? null : new Date(since).toISOString();

  const grouped = new Map();
  for (const label of db.reviewLabels({ kind, sinceIso })) {
    const key = `${label.kind}:${label.refId}`;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(label);
  }
  const skipped = { missing: 0, denylisted: 0 };
  const cases = [];
  for (const labels of grouped.values()) {
    labels.sort((a, b) => (a.labeledAt < b.labeledAt ? -1 : a.labeledAt > b.labeledAt ? 1 : 0));
    if (verdict && labels.at(-1).verdict !== verdict) continue;
    const row = outcomeRow(labels[0].kind, labels[0].refId);
    if (!row) { skipped.missing++; continue; }
    if (!includeDenylisted && row.author?.did && db.isDenied(row.author.did)) { skipped.denylisted++; continue; }
    cases.push(toCase(row, labels));
  }
  return {
    '//': WARNING,
    needsParaphrase: true,
    exportedAt: new Date(nowMs).toISOString(),
    filters: { kind, verdict, since: sinceIso, includeDenylisted },
    skipped,
    cases,
  };
}

function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      kind: { type: 'string' },
      verdict: { type: 'string' },
      since: { type: 'string' },
      'include-denylisted': { type: 'boolean', default: false },
    },
  });
  if (values.since != null && Number.isNaN(Date.parse(values.since))) throw new Error('--since must be a date, like 2026-11-01');
  const out = positionals[0] ?? null;
  if (out && insideRepo(out)) {
    throw new Error(`${out} is inside the repo, which is public. Write it somewhere else, paraphrase it, then copy fixtures in.`);
  }
  const result = exportCases({
    kind: values.kind ?? null, verdict: values.verdict ?? null, since: values.since ?? null,
    includeDenylisted: values['include-denylisted'],
  });
  const json = `${JSON.stringify(result, null, 2)}\n`;
  if (out) writeFileSync(out, json, { mode: 0o600 });
  else process.stdout.write(json);
  const left = Object.entries(result.skipped).filter(([, n]) => n).map(([why, n]) => `${n} ${why}`).join(', ');
  console.error(`\n  ${result.cases.length} labelled cases${out ? ` written to ${out}` : ''}${left ? ` (left out: ${left})` : ''}.`);
  console.error(`  ${WARNING}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(`export-labels: ${err.message}`);
    process.exitCode = 1;
  }
}
