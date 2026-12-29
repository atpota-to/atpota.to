// model.js
// One call to a model, through the Vercel AI Gateway.
//
// Poe runs on whatever AGENT_MODEL names (bot/agent/lib/model.ts), reached
// through the gateway by ids like anthropic/claude-opus-5 or
// deepseek/deepseek-v4.1-flash. The lab uses the same ids and the same key
// (AI_GATEWAY_API_KEY), so a condition can be tried on the model production
// runs and on any other one in the catalog. Voice is not portable between
// models: a result on one says little about another.
//
// This is the gateway's chat endpoint with plain fetch, not the eve runtime
// the bot runs in. The lab tests the writing step by itself; a winner still
// has to be confirmed in the real agent (bot/evals).
//
// What a model accepts differs. Anthropic's current models ignore or reject
// `temperature`, so on those the only dial is reasoning effort; the gateway
// drops what a model does not take. Every call records what it was asked for.
//
// Each call costs money. The runner adds up what the gateway reports.

const ENDPOINT = 'https://ai-gateway.vercel.sh/v1/chat/completions';

/** What the gateway says a call cost, in US dollars. An estimate, not a bill. */
export function costOf(usage) {
  if (!usage) return 0;
  return Number(usage.market_cost ?? usage.cost ?? 0) + Number(usage.surcharge_cost ?? 0);
}

/**
 * Ask a model once: { text, usage: { in, out, usd }, ms }.
 *
 * `reasoning` is "off", "low", "medium" or "high"; `temperature` is left out
 * unless given. Retries a rate limit or a server error twice, then throws.
 */
export async function chat({ model, system, messages, maxTokens = 4000, temperature, reasoning, fetchImpl = fetch, key = process.env.AI_GATEWAY_API_KEY, retryMs = 1500 }) {
  if (!key) throw new Error('AI_GATEWAY_API_KEY is not set, so the lab cannot call a model');
  const body = {
    model,
    max_tokens: maxTokens,
    messages: [...(system ? [{ role: 'system', content: system }] : []), ...messages],
  };
  if (temperature != null) body.temperature = temperature;
  if (reasoning && reasoning !== 'off') body.reasoning_effort = reasoning;

  const started = Date.now();
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, retryMs * 2 ** attempt));
    let res;
    try {
      res = await fetchImpl(ENDPOINT, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(180000),
      });
    } catch (err) {
      lastError = err;
      continue;
    }
    if (res.status === 429 || res.status >= 500) {
      lastError = new Error(`${res.status} from the gateway for ${model}`);
      continue;
    }
    const json = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`${res.status} from the gateway for ${model}: ${json?.error?.message ?? 'no detail'}`);
    const text = json?.choices?.[0]?.message?.content;
    if (typeof text !== 'string') throw new Error(`${model} returned no text (finish: ${json?.choices?.[0]?.finish_reason ?? 'unknown'})`);
    const usage = json.usage ?? {};
    return {
      text,
      usage: { in: usage.prompt_tokens ?? 0, out: usage.completion_tokens ?? 0, usd: costOf(usage) },
      ms: Date.now() - started,
    };
  }
  throw lastError ?? new Error(`no answer from ${model}`);
}

/**
 * A stand-in model for tests and dry runs: no network, no cost. It writes the
 * same sentence around the task's first number every time, which makes it a
 * perfectly templated writer, and so a known worst case for the measures.
 * Model ids that start "fake:" use it.
 */
export async function fakeChat({ model, messages }) {
  const last = String(messages.at(-1)?.content ?? '');
  const number = last.match(/\d[\d,]*/)?.[0] ?? '7';
  const flavour = model.split(':')[1] ?? 'template';
  const text = flavour === 'template'
    ? `a busy day in the atmosphere: ${number} accounts wrote records in the last 24 hours, up on the day before. posts, likes and follows`
    : `${number}. that is the number today (${flavour}, ${last.length % 97})`;
  return { text, usage: { in: 0, out: 0, usd: 0 }, ms: 0 };
}

/** The chat function for a model id. */
export function chatFor(model) {
  return model.startsWith('fake:') ? fakeChat : chat;
}

/** A model's answer with wrapping quotes, code fences and a "post:" label removed. */
export function clean(text) {
  let t = String(text ?? '').trim();
  t = t.replace(/^```[a-z]*\n([\s\S]*?)\n```$/i, '$1').trim();
  t = t.replace(/^(?:post|here(?:'s| is) the post)\s*:\s*/i, '').trim();
  if (/^".*"$/s.test(t) && !t.slice(1, -1).includes('"')) t = t.slice(1, -1).trim();
  return t;
}

/** The first JSON value in a model's answer, or null. */
export function parseJson(text) {
  const t = String(text ?? '');
  const start = t.search(/[[{]/);
  if (start === -1) return null;
  for (let end = t.length; end > start; end--) {
    if (t[end - 1] !== '}' && t[end - 1] !== ']') continue;
    try { return JSON.parse(t.slice(start, end)); } catch { /* try a shorter stretch */ }
  }
  return null;
}
