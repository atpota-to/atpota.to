// rpg-sprite.js
// Poe's rpg.actor sprite: the walking sheet and its faces, as the one
// actor.rpg.sprite record (rkey self) that rpg.actor and the games built on it read.
//
// Nothing is drawn here. branding/poe-sprite/render.mjs draws the sheets into
// website/public/poe-sprite/ with a manifest.json that names them, so the site
// serves them. This reads the manifest and the sheets, from the site or from a
// folder, checks that each sheet is the PNG the manifest says it is, and works
// out the record:
//
//   spriteSheet   the main sheet, 144x192, twelve 48x48 frames
//   emoteSheets   one entry a face. The face named neutral is the main sheet, so
//                 it carries the same blob, as rpg.actor's dev guide asks.
//
// rpg.actor's own site can't write this record for Poe. Its painter saves one
// sheet and no faces, and its expression maker only works on sprites its
// generator made.
//
// The record is written whole. Two things are kept from a record already there:
// its createdAt, and its spriteBackdrop, so a backdrop picked on rpg.actor's site
// stays. Anything else in it that the manifest doesn't give is dropped, the way
// rpg.actor's painter replaces the record when it saves.
//
// The service never runs this. An operator runs src/tools/rpg-sprite.js, which
// shows the record first and writes only when told to. The kill switch stops the
// write.

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { config, killSwitchEngaged } from './config.js';
import * as atproto from './atproto.js';

/** Where the site serves what render.mjs drew. */
export const DEFAULT_SOURCE = 'https://atpota.to/poe-sprite';
/** rpg.actor keeps a copy of each actor. Its painter asks for a fresh one after it saves. */
export const REFRESH_URL = 'https://rpg.actor/api/refresh-actor';
const COLLECTION = atproto.RPG_SPRITE_COLLECTION;
const MAX_SHEET_BYTES = 1_000_000;   // the lexicon allows 10MB; these are a few KB each
const MAX_MANIFEST_BYTES = 100_000;
const MAX_EMOTES = 32;
const FETCH_MS = 15_000;
const EMOTE_NAME = /^[a-z][a-z0-9-]{0,31}$/;
const FILE = /^(?:[a-z0-9-]+\/)?[a-z0-9-]+\.png$/;
const BACKDROP = /^[a-z]{1,32}$/;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// --- the sheets -----------------------------------------------------------------

/** The width and height a PNG says it has. Throws when the bytes aren't a PNG. */
export function pngSize(bytes) {
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE) || bytes.toString('latin1', 12, 16) !== 'IHDR') {
    throw new Error('not a PNG');
  }
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

/**
 * The CID a PDS gives a blob: version 1, raw, sha-256, written in base32. Worked
 * out here so the record can be shown before anything is uploaded, and so each
 * upload can be checked against it.
 */
export function blobCid(bytes) {
  const cid = Buffer.concat([Buffer.from([0x01, 0x55, 0x12, 0x20]), createHash('sha256').update(bytes).digest()]);
  let out = 'b';
  let held = 0;
  let bits = 0;
  for (const byte of cid) {
    held = (held << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32[(held >>> bits) & 31];
    }
    held &= (1 << bits) - 1;
  }
  if (bits) out += BASE32[(held << (5 - bits)) & 31];
  return out;
}

/** The blob reference a record carries for these bytes. */
export function blobRef(bytes) {
  return { $type: 'blob', ref: { $link: blobCid(bytes) }, mimeType: 'image/png', size: bytes.length };
}

const whole = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

/** The manifest, checked against what the actor.rpg.sprite lexicon allows. Throws on the first thing wrong. */
export function readManifest(body) {
  const fail = (what) => { throw new Error(`the manifest ${what}`); };
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail('is not an object');
  const { name, sheet, width, height, columns, rows, frames, frameWidth, frameHeight, animationSpeed, backdrop, emotes } = body;
  if (typeof name !== 'string' || !name.trim() || [...name].length > 50) fail('needs a name of 50 characters or fewer');
  if (typeof sheet !== 'string' || !FILE.test(sheet)) fail(`names a main sheet that isn't a plain .png path: ${sheet}`);
  if (!whole(columns, 1, 16) || !whole(rows, 1, 16)) fail('needs 1 to 16 columns and rows');
  if (!whole(frameWidth, 1, 512) || !whole(frameHeight, 1, 512)) fail('needs frames of 1 to 512 pixels');
  if (!whole(width, 1, 4096) || !whole(height, 1, 4096)) fail('needs a sheet of 1 to 4096 pixels');
  if (width !== columns * frameWidth || height !== rows * frameHeight) {
    fail(`says ${width}x${height}, which isn't ${columns}x${rows} frames of ${frameWidth}x${frameHeight}`);
  }
  if (!whole(frames, 1, 64) || frames > columns * rows) fail(`says ${frames} frames, which a ${columns}x${rows} grid can't hold`);
  if (!whole(animationSpeed, 50, 2000)) fail('needs an animationSpeed of 50 to 2000 milliseconds');
  if (typeof backdrop !== 'string' || !BACKDROP.test(backdrop)) fail(`needs a backdrop word: ${backdrop}`);
  if (!Array.isArray(emotes) || emotes.length > MAX_EMOTES) fail(`needs a list of ${MAX_EMOTES} emotes or fewer`);
  const seen = new Set();
  const faces = emotes.map((e) => {
    if (typeof e?.name !== 'string' || !EMOTE_NAME.test(e.name)) fail(`has an emote name that isn't a lowercase word: ${e?.name}`);
    if (seen.has(e.name)) fail(`names ${e.name} twice`);
    seen.add(e.name);
    if (typeof e.label !== 'string' || !e.label.trim() || e.label.length > 100) fail(`needs a label for ${e.name}`);
    if (typeof e.file !== 'string' || !FILE.test(e.file)) fail(`names a sheet for ${e.name} that isn't a plain .png path: ${e.file}`);
    return { name: e.name, label: e.label, file: e.file };
  });
  return { name, sheet, width, height, columns, rows, frames, frameWidth, frameHeight, animationSpeed, backdrop, emotes: faces };
}

async function fetchFile(url, type, max, fetcher) {
  const res = await fetcher(url, { headers: { accept: type }, redirect: 'error', signal: AbortSignal.timeout(FETCH_MS) });
  const got = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (res.status !== 200 || got !== type) {
    await res.body?.cancel?.().catch(() => undefined);
    throw new Error(`${url} answered ${res.status} ${got || 'untyped'}`);
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  if (!bytes.length || bytes.length > max) throw new Error(`${url} is ${bytes.length} bytes`);
  return bytes;
}

/**
 * The manifest and every sheet it names, from an https base or a folder.
 * Returns { manifest, sheets }, sheets being a Map of file name to bytes.
 */
export async function loadSheets(source, deps = defaultDeps) {
  const remote = /^https:\/\//i.test(source);
  if (!remote && /^[a-z][a-z0-9+.-]*:\/\//i.test(source)) throw new Error(`${source} is neither an https address nor a folder`);
  const base = source.replace(/\/+$/, '');
  const read = async (file, type, max) => {
    if (remote) return fetchFile(`${base}/${file}`, type, max, deps.fetcher);
    const bytes = await deps.readFile(join(base, file));
    if (!bytes.length || bytes.length > max) throw new Error(`${file} is ${bytes.length} bytes`);
    return bytes;
  };
  const manifest = readManifest(JSON.parse((await read('manifest.json', 'application/json', MAX_MANIFEST_BYTES)).toString('utf8')));
  const sheets = new Map();
  for (const file of new Set([manifest.sheet, ...manifest.emotes.map((e) => e.file)])) {
    const bytes = await read(file, 'image/png', MAX_SHEET_BYTES);
    let size;
    try { size = pngSize(bytes); } catch { throw new Error(`${file} is not a PNG`); }
    if (size.width !== manifest.width || size.height !== manifest.height) {
      throw new Error(`${file} is ${size.width}x${size.height}, and the manifest says ${manifest.width}x${manifest.height}`);
    }
    sheets.set(file, bytes);
  }
  return { manifest, sheets };
}

// --- the record -----------------------------------------------------------------

const isDate = (value) => typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) && !Number.isNaN(Date.parse(value));

/**
 * The actor.rpg.sprite record for a manifest. `blobOf` gives the blob for a file
 * name, `existing` is the value of the record already there (or null), `now` an
 * ISO time.
 */
export function buildRecord(manifest, blobOf, existing, now) {
  const grid = {
    rows: manifest.rows,
    columns: manifest.columns,
    frames: manifest.frames,
    width: manifest.width,
    height: manifest.height,
    frameWidth: manifest.frameWidth,
    frameHeight: manifest.frameHeight,
  };
  return {
    $type: COLLECTION,
    name: manifest.name,
    spriteSheet: blobOf(manifest.sheet),
    isCustom: true,   // drawn by hand, so rpg.actor's tools don't rebuild it from generator layers
    spriteBackdrop: typeof existing?.spriteBackdrop === 'string' && existing.spriteBackdrop ? existing.spriteBackdrop : manifest.backdrop,
    ...grid,
    animationSpeed: manifest.animationSpeed,
    emoteSheets: manifest.emotes.map((e) => ({ name: e.name, label: e.label, emoteSheet: blobOf(e.file), ...grid })),
    createdAt: isDate(existing?.createdAt) ? existing.createdAt : now,
    updatedAt: now,
  };
}

/** JSON with every object's keys in order, so two records can be compared. */
function ordered(value) {
  if (Array.isArray(value)) return value.map(ordered);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((k) => [k, ordered(value[k])]));
  return value;
}
const same = (a, b) => JSON.stringify(ordered(a)) === JSON.stringify(ordered(b));

/** What writing `record` over `existing` would change, as lines to read. Empty when nothing would. */
export function describeChanges(existing, record) {
  if (!existing) return ['there is no record yet, so this would be the first'];
  const lines = [];
  for (const key of Object.keys(record)) {
    if (key === 'updatedAt' || key === 'emoteSheets') continue;
    if (!(key in existing)) lines.push(`adds ${key}`);
    else if (!same(existing[key], record[key])) lines.push(`changes ${key}`);
  }
  const before = new Map((Array.isArray(existing.emoteSheets) ? existing.emoteSheets : []).map((e) => [e?.name, e]));
  const faces = [];
  for (const face of record.emoteSheets) {
    if (!before.has(face.name)) faces.push(`adds the ${face.name} face`);
    else if (!same(before.get(face.name), face)) faces.push(`changes the ${face.name} face`);
    before.delete(face.name);
  }
  for (const name of before.keys()) faces.push(`removes the ${name} face`);
  if (!faces.length && !same(existing.emoteSheets, record.emoteSheets)) faces.push('puts the faces in another order');
  lines.push(...faces);
  for (const key of Object.keys(existing)) {
    if (!(key in record)) lines.push(`removes ${key}, which the manifest doesn't give`);
  }
  return lines;
}

// --- publishing -----------------------------------------------------------------

async function askForRefresh(did, fetcher) {
  try {
    const res = await fetcher(REFRESH_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ did }),
      signal: AbortSignal.timeout(FETCH_MS),
    });
    await res.body?.cancel?.().catch(() => undefined);
    return res.ok ? 'asked' : `answered ${res.status}`;
  } catch (err) {
    return `failed: ${err.message}`;
  }
}

export const defaultDeps = {
  fetcher: (...args) => fetch(...args),
  readFile: (path) => readFile(path),
  getOwnRpgSprite: () => atproto.getOwnRpgSprite(),
  putOwnRpgSprite: (record, swapRecord) => atproto.putOwnRpgSprite(record, swapRecord),
  uploadBlob: (bytes, mimeType) => atproto.uploadBlob(bytes, mimeType),
  killSwitchEngaged,
  now: () => new Date().toISOString(),
};

/**
 * Work out Poe's sprite record and, when `write` is set, publish it.
 *
 * Returns { status, record, changes, existing, sheets, ... }. status is one of:
 *   dry_run     the record was worked out and nothing was written
 *   unchanged   the record already there says the same thing, so nothing was written
 *   set         the sheets were uploaded and the record written (uri, cid, refresh)
 * A kill switch, a sheet the PDS stores under another CID, or a failed write throws.
 */
export async function publishSprite({ source = DEFAULT_SOURCE, write = false } = {}, deps = defaultDeps) {
  const { manifest, sheets } = await loadSheets(source, deps);
  const found = await deps.getOwnRpgSprite();
  const existing = found?.value ?? null;
  const refs = new Map([...sheets].map(([file, bytes]) => [file, blobRef(bytes)]));
  const record = buildRecord(manifest, (file) => refs.get(file), existing, deps.now());
  const changes = describeChanges(existing, record);
  const result = { record, changes, existing, sheets: [...sheets].map(([file, bytes]) => ({ file, bytes: bytes.length, cid: refs.get(file).ref.$link })) };

  if (existing && !changes.length) return { status: 'unchanged', ...result };
  if (!write) return { status: 'dry_run', ...result };
  if (deps.killSwitchEngaged()) throw new Error('the kill switch is engaged, so nothing was written');

  // Upload each sheet once, and put the blob the PDS answers with into the record.
  const stored = new Map();
  for (const [file, bytes] of sheets) {
    const blob = await deps.uploadBlob(bytes, 'image/png');
    const cid = blob?.ref?.$link;
    if (cid !== refs.get(file).ref.$link) throw new Error(`${file} was stored as ${cid}, not the ${refs.get(file).ref.$link} worked out here`);
    stored.set(file, blob);
  }
  const final = buildRecord(manifest, (file) => stored.get(file), existing, record.updatedAt);
  const put = await deps.putOwnRpgSprite(final, found?.cid);
  const refresh = await askForRefresh(config.botDid, deps.fetcher);
  return { status: 'set', ...result, record: final, uri: put?.uri, cid: put?.cid, refresh };
}
