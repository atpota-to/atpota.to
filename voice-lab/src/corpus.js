// corpus.js
// Batches of real posts to measure against: Poe's own, and people's.
//
// A voice number means nothing alone (sameness.js), so the lab keeps reference
// batches. Posts are read from an account's public repo on its own PDS, the
// way mentions/src/tools/measure-voice.js --repo does: no key, no database.
//
// Other people's posts are read to be measured and are never committed. They
// are cached under data/, which .gitignore covers, and nothing the lab prints
// quotes them except `contrast`, which shows short excerpts on your screen.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LAB = dirname(dirname(fileURLToPath(import.meta.url)));
export const DATA = join(LAB, 'data');

async function getJson(url, fetchImpl) {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`${res.status} from ${new URL(url).host}`);
  return res.json();
}

/** The account's DID and the PDS its repo is on. */
export async function locate(name, fetchImpl = fetch) {
  let did = String(name).replace(/^@/, '');
  if (!did.startsWith('did:')) {
    did = (await getJson(`https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(did)}`, fetchImpl)).did;
  }
  const doc = await getJson(did.startsWith('did:web:')
    ? `https://${decodeURIComponent(did.slice('did:web:'.length))}/.well-known/did.json`
    : `https://plc.directory/${did}`, fetchImpl);
  const pds = doc.service?.find((s) => s.id === '#atproto_pds')?.serviceEndpoint;
  if (!pds) throw new Error(`no PDS in the DID document of ${did}`);
  return { did, pds: pds.replace(/\/+$/, '') };
}

/**
 * An account's posts, newest first: [{ uri, at, text, kind, card }]. `kind` is
 * "reply" or "post", and `card` is the link under a post, which is how one of
 * Poe's weather posts is told from the rest. `max` stops the paging.
 */
export async function fetchPosts(name, { max = 600, fetchImpl = fetch } = {}) {
  const { did, pds } = await locate(name, fetchImpl);
  const out = [];
  let cursor = null;
  do {
    const query = new URLSearchParams({ repo: did, collection: 'app.bsky.feed.post', limit: '100' });
    if (cursor) query.set('cursor', cursor);
    const page = await getJson(`${pds}/xrpc/com.atproto.repo.listRecords?${query}`, fetchImpl);
    for (const r of page.records ?? []) {
      const v = r.value ?? {};
      if (typeof v.text !== 'string') continue;
      out.push({
        uri: r.uri,
        at: String(v.createdAt ?? ''),
        text: v.text,
        kind: v.reply ? 'reply' : 'post',
        card: v.embed?.external?.uri ?? null,
        langs: v.langs ?? null,
      });
    }
    cursor = page.records?.length ? page.cursor : null;
  } while (cursor && out.length < max);
  return out.sort((a, b) => b.at.localeCompare(a.at)).slice(0, max);
}

/**
 * The posts worth measuring: English where the post says, long enough to have
 * a shape, and not just a link. `kind`, `since` and `until` narrow it.
 */
export function usable(posts, { kind = null, since = null, until = null, minLength = 40 } = {}) {
  return posts.filter((p) => {
    if (kind && p.kind !== kind) return false;
    if (since && p.at < since) return false;
    if (until && p.at >= until) return false;
    if (p.langs?.length && !p.langs.some((l) => String(l).startsWith('en'))) return false;
    const words = p.text.replace(/https?:\/\/\S+/g, '').trim();
    return words.length >= minLength;
  });
}

const cacheFile = (name) => join(DATA, 'corpora', `${String(name).replace(/^@/, '').replace(/[^a-z0-9.-]/gi, '_')}.json`);

/** Read an account's posts and keep them under data/corpora. */
export async function cacheAccount(name, options = {}) {
  const posts = await fetchPosts(name, options);
  const file = cacheFile(name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ name, fetchedAt: new Date().toISOString(), posts }, null, 1));
  return { file, posts };
}

/** A cached account's posts, or null when it has not been fetched. */
export function cached(name) {
  const file = cacheFile(name);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).posts : null;
}

/**
 * Posts from a file somebody wrote by hand: a pool of samples in a voice, one
 * post after another with a line of three dashes between them. Lines that
 * start with "//" are notes and are left out.
 */
export function readPool(file) {
  return readFileSync(file, 'utf8')
    .split(/^---\s*$/m)
    .map((block) => block.split('\n').filter((line) => !line.startsWith('//')).join('\n').trim())
    .filter(Boolean);
}

/** One of Poe's posts is a weather post when the card under it is the weather report. */
export function isWeather(post) {
  return post.kind === 'post' && /^https:\/\/[^/]+\/weather(?:[/?#]|$)/.test(post.card ?? '');
}
