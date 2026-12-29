// run.js
// Write every task under every condition and keep what came back.
//
// A run walks the tasks in date order, once per condition, and hands each
// call the condition's own earlier posts as "your recent posts". That is how
// production works, and it is the only way to see the failure that matters:
// a post is rarely bad alone, it is the twentieth one built like the other
// nineteen. Conditions run side by side; a condition's tasks run one after
// another, because each needs the posts before it.
//
// `samples` repeats the whole walk. Two samples of one condition are the same
// experiment run twice, and the gap between them is the noise floor: a
// difference between two conditions that is no bigger than that gap is chance.
//
// Everything is appended to runs/<name>/outputs.jsonl as it arrives, so a run
// that stops can be started again and picks up where it was.

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { LAB } from './corpus.js';
import { condition, loadKit } from './conditions.js';
import { chatFor } from './model.js';

export const RUNS = join(LAB, 'runs');

/** The tasks in a fixture file, oldest first. */
export function readTasks(file) {
  const tasks = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(tasks) || !tasks.length) throw new Error(`${file} holds no tasks`);
  for (const t of tasks) {
    if (!t.id || !t.kind || !Array.isArray(t.facts)) throw new Error(`a task in ${file} lacks an id, a kind or its facts`);
  }
  return [...tasks].sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? '')));
}

/** Every row a run has written so far. */
export function readOutputs(dir) {
  const file = join(dir, 'outputs.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

/**
 * What a run was asked to do. The path of its tasks is kept relative to the
 * lab, so a run committed on one machine can be scored on another.
 */
export function readMeta(dir, lab = LAB) {
  const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'));
  if (meta.tasksFile && !isAbsolute(meta.tasksFile)) meta.tasksFile = resolve(lab, meta.tasksFile);
  return meta;
}

/**
 * Run an experiment. Returns { dir, rows, usd, calls }.
 *
 * `conditions` are names from conditions.js, plus "production": the post that
 * really went out for each task, which costs nothing and is the baseline.
 * `onRow` is called after each post, for showing progress.
 */
export async function run({
  name, tasks, tasksFile = null, conditions, model, samples = 1, history = 8,
  temperature, reasoning, maxTokens = 4000, dir = join(RUNS, name), lab = LAB, kit = loadKit(),
  chatImpl = chatFor(model), onRow = () => {},
}) {
  mkdirSync(dir, { recursive: true });
  const before = tasks.map((t) => t.at).filter(Boolean).sort()[0] ?? null;
  const done = new Map(readOutputs(dir).map((row) => [`${row.condition}|${row.sample}|${row.task}`, row]));
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({
    name, model, temperature: temperature ?? null, reasoning: reasoning ?? null, samples, history,
    conditions, tasksFile: tasksFile && !relative(lab, tasksFile).startsWith('..') ? relative(lab, tasksFile) : tasksFile,
    tasks: tasks.length, startedAt: new Date().toISOString(),
  }, null, 2));

  let usd = 0;
  let calls = 0;
  const walk = async (spec, sample) => {
    const cond = spec === 'production' ? null : condition(spec, { kit, lab, before });
    const recent = [];
    for (const task of tasks) {
      const key = `${spec}|${sample}|${task.id}`;
      let row = done.get(key);
      if (!row) {
        if (!cond) {
          if (!task.production) continue; // a task nobody posted about has no production row
          row = { condition: spec, sample, task: task.id, kind: task.kind, text: task.production, usd: 0, ms: 0 };
        } else {
          const made = [];
          const chat = async (system, user) => {
            const out = await chatImpl({ model, system, messages: [{ role: 'user', content: user }], maxTokens, temperature, reasoning });
            made.push(out);
            return out;
          };
          const result = await cond.run(task, { history: recent.slice(0, history), sample, chat });
          const cost = made.reduce((sum, c) => sum + (c.usage?.usd ?? 0), 0);
          row = {
            condition: spec, sample, task: task.id, kind: task.kind, text: result.text,
            usd: cost, ms: made.reduce((sum, c) => sum + (c.ms ?? 0), 0), calls: made.length,
            tokens: { in: made.reduce((s, c) => s + (c.usage?.in ?? 0), 0), out: made.reduce((s, c) => s + (c.usage?.out ?? 0), 0) },
            ...(result.candidates ? { candidates: result.candidates } : {}),
          };
          usd += cost;
          calls += made.length;
        }
        appendFileSync(join(dir, 'outputs.jsonl'), `${JSON.stringify(row)}\n`);
        done.set(key, row);
        onRow(row);
      }
      recent.unshift(row.text);
    }
  };

  const jobs = [];
  for (const spec of conditions) for (let s = 0; s < (spec === 'production' ? 1 : samples); s++) jobs.push(walk(spec, s));
  const settled = await Promise.allSettled(jobs);
  const failed = settled.filter((s) => s.status === 'rejected');
  if (failed.length) {
    const first = failed[0].reason;
    throw new Error(`${failed.length} of ${jobs.length} walks stopped: ${first?.message ?? first}. What finished is kept; run again to resume.`);
  }
  return { dir, rows: readOutputs(dir), usd, calls };
}
