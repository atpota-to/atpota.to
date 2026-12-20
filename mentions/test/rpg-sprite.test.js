import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { config } from '../src/config.js';
import { putOwnRpgSprite } from '../src/atproto.js';
import {
  DEFAULT_SOURCE, REFRESH_URL, blobCid, blobRef, buildRecord, describeChanges, loadSheets, pngSize, publishSprite,
  readManifest,
} from '../src/rpg-sprite.js';

// --- a sheet folder made up for the tests -------------------------------------

/** The start of a PNG that says it is w by h, with a tail to tell one from another. */
function png(w, h, tail = '') {
  const head = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0);
  head.writeUInt32BE(13, 8);
  head.write('IHDR', 12, 'latin1');
  head.writeUInt32BE(w, 16);
  head.writeUInt32BE(h, 20);
  return Buffer.concat([head, Buffer.from(tail)]);
}

const MANIFEST = {
  name: 'Poe',
  sheet: 'poe-sprite.png',
  width: 144,
  height: 192,
  columns: 3,
  rows: 4,
  frames: 12,
  frameWidth: 48,
  frameHeight: 48,
  animationSpeed: 200,
  backdrop: 'sunrise',
  emotes: [
    { name: 'neutral', label: 'Normal', file: 'poe-sprite.png' },
    { name: 'blink', label: 'Blink', file: 'emotes/blink.png' },
    { name: 'shock', label: 'Wow', file: 'emotes/shock.png' },
  ],
};

function folder(overrides = {}) {
  return {
    'manifest.json': Buffer.from(JSON.stringify(MANIFEST)),
    'poe-sprite.png': png(144, 192, 'main'),
    'emotes/blink.png': png(144, 192, 'blink'),
    'emotes/shock.png': png(144, 192, 'shock'),
    ...overrides,
  };
}

/** Deps that read from a made-up folder and record every write. */
function fakes({ files = folder(), existing = null, kill = false, storeAs = (bytes) => blobRef(bytes) } = {}) {
  const calls = { uploads: [], puts: [], fetches: [] };
  const deps = {
    readFile: async (path) => {
      const name = path.replace(/^sheets\//, '');
      if (!(name in files)) throw new Error(`no such file: ${path}`);
      return files[name];
    },
    fetcher: async (url, init) => {
      calls.fetches.push({ url, init });
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    },
    getOwnRpgSprite: async () => existing,
    uploadBlob: async (bytes, mimeType) => { calls.uploads.push({ bytes, mimeType }); return storeAs(bytes); },
    putOwnRpgSprite: async (record, swapRecord) => { calls.puts.push({ record, swapRecord }); return { uri: 'at://did/actor.rpg.sprite/self', cid: 'bafynew' }; },
    killSwitchEngaged: () => kill,
    now: () => '2026-12-20T12:00:00.000Z',
  };
  return { deps, calls };
}

// --- the sheets ---------------------------------------------------------------

test('a blob cid is the one a PDS gives the same bytes', () => {
  // The raw sha-256 CID of no bytes at all, which IPFS tools print for an empty file.
  assert.equal(blobCid(Buffer.alloc(0)), 'bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku');
  const bytes = png(144, 192, 'main');
  assert.deepEqual(blobRef(bytes), { $type: 'blob', ref: { $link: blobCid(bytes) }, mimeType: 'image/png', size: bytes.length });
  assert.match(blobCid(bytes), /^bafkrei[a-z2-7]{52}$/);
});

test('pngSize reads the size from a PNG and refuses anything else', () => {
  assert.deepEqual(pngSize(png(144, 192)), { width: 144, height: 192 });
  assert.throws(() => pngSize(Buffer.from('<html>not found</html>')), /not a PNG/);
  assert.throws(() => pngSize(Buffer.alloc(8)), /not a PNG/);
});

test('the manifest is held to what the lexicon allows', () => {
  assert.deepEqual(readManifest(MANIFEST), MANIFEST);
  const bad = (change, pattern) => assert.throws(() => readManifest({ ...MANIFEST, ...change }), pattern);
  bad({ name: '' }, /name/);
  bad({ sheet: '../secrets.png' }, /main sheet/);
  bad({ sheet: 'https://example.com/a.png' }, /main sheet/);
  bad({ width: 150 }, /isn't 3x4 frames of 48x48/);
  bad({ frames: 13 }, /13 frames/);
  bad({ animationSpeed: 20 }, /animationSpeed/);
  bad({ backdrop: 'Sun Rise' }, /backdrop/);
  bad({ emotes: [{ name: 'Wow!', label: 'Wow', file: 'emotes/wow.png' }] }, /lowercase word/);
  bad({ emotes: [...MANIFEST.emotes, { name: 'blink', label: 'Again', file: 'emotes/blink.png' }] }, /blink twice/);
  bad({ emotes: [{ name: 'wink', label: 'Wink', file: '/etc/passwd' }] }, /plain \.png path/);
  assert.throws(() => readManifest(null), /not an object/);
});

test('sheets load from a folder, each one once, and a wrong one stops it', async () => {
  const { deps } = fakes();
  const { manifest, sheets } = await loadSheets('sheets', deps);
  assert.equal(manifest.name, 'Poe');
  assert.deepEqual([...sheets.keys()], ['poe-sprite.png', 'emotes/blink.png', 'emotes/shock.png']);

  await assert.rejects(loadSheets('sheets', fakes({ files: folder({ 'emotes/blink.png': png(48, 48) }) }).deps),
    /blink\.png is 48x48, and the manifest says 144x192/);
  await assert.rejects(loadSheets('sheets', fakes({ files: folder({ 'emotes/shock.png': Buffer.from('oops') }) }).deps),
    /shock\.png is not a PNG/);
  await assert.rejects(loadSheets('http://example.com/poe-sprite', fakes().deps), /neither an https address nor a folder/);
});

test('sheets load from the site, and only as the types they should be', async () => {
  const files = folder();
  const seen = [];
  const site = (types = {}) => ({
    ...fakes().deps,
    fetcher: async (url, init) => {
      seen.push(url);
      assert.equal(init.redirect, 'error');
      const name = url.replace('https://atpota.to/poe-sprite/', '');
      if (!(name in files)) return new Response('nope', { status: 404, headers: { 'content-type': 'text/html' } });
      const type = types[name] ?? (name.endsWith('.json') ? 'application/json; charset=utf-8' : 'image/png');
      return new Response(files[name], { status: 200, headers: { 'content-type': type } });
    },
  });
  const { sheets } = await loadSheets(`${DEFAULT_SOURCE}/`, site());
  assert.equal(sheets.size, 3);
  assert.deepEqual(seen, ['manifest.json', 'poe-sprite.png', 'emotes/blink.png', 'emotes/shock.png'].map((f) => `https://atpota.to/poe-sprite/${f}`));
  await assert.rejects(loadSheets(DEFAULT_SOURCE, site({ 'emotes/blink.png': 'text/html' })), /blink\.png answered 200 text\/html/);
});

test('the sheets the site folder holds make a record, when the folder is here', {
  // The droplet's copy of the repo has no website/public, and its deploy runs these tests.
  skip: !existsSync(fileURLToPath(new URL('../../website/public/poe-sprite/manifest.json', import.meta.url))),
}, async () => {
  const dir = fileURLToPath(new URL('../../website/public/poe-sprite', import.meta.url));
  const { manifest, sheets } = await loadSheets(dir, { readFile: (path) => readFile(path) });
  assert.equal(manifest.sheet, 'poe-sprite.png');
  assert.equal(manifest.emotes[0].name, 'neutral');
  assert.equal(manifest.emotes[0].file, manifest.sheet, 'neutral is the main sheet');
  assert.equal(sheets.size, manifest.emotes.length, 'every face has a sheet of its own');
  assert.equal(new Set([...sheets.values()].map((b) => blobCid(b))).size, sheets.size, 'no two faces are the same picture');
});

// --- the record ---------------------------------------------------------------

test('the record names the main sheet, every face, and the grid they share', () => {
  const files = folder();
  const record = buildRecord(MANIFEST, (file) => blobRef(files[file]), null, '2026-12-20T12:00:00.000Z');
  assert.equal(record.$type, 'actor.rpg.sprite');
  assert.equal(record.name, 'Poe');
  assert.equal(record.isCustom, true);
  assert.equal(record.spriteBackdrop, 'sunrise');
  assert.equal(record.animationSpeed, 200);
  assert.equal(record.createdAt, '2026-12-20T12:00:00.000Z');
  assert.equal(record.updatedAt, '2026-12-20T12:00:00.000Z');
  assert.deepEqual(record.emoteSheets.map((e) => e.name), ['neutral', 'blink', 'shock']);
  assert.deepEqual(record.emoteSheets[0].emoteSheet, record.spriteSheet, 'neutral carries the main sheet\'s blob');
  assert.notDeepEqual(record.emoteSheets[1].emoteSheet, record.spriteSheet);
  for (const sheet of [record, ...record.emoteSheets]) {
    // The fields the lexicon requires of an emoteSheet, and the baseline grid.
    assert.deepEqual(
      [sheet.rows, sheet.columns, sheet.frames, sheet.width, sheet.height, sheet.frameWidth, sheet.frameHeight],
      [4, 3, 12, 144, 192, 48, 48],
    );
  }
  assert.equal(record.emoteSheets[2].label, 'Wow');
  assert.equal('emotes' in record, false, 'the legacy emote set is left out');
});

test('a record already there keeps its createdAt and its backdrop, and nothing else', () => {
  const files = folder();
  const existing = { $type: 'actor.rpg.sprite', createdAt: '2026-11-01T00:00:00.000Z', spriteBackdrop: 'twilight', origin: 'minecraft', name: 'Old' };
  const record = buildRecord(MANIFEST, (file) => blobRef(files[file]), existing, '2026-12-20T12:00:00.000Z');
  assert.equal(record.createdAt, '2026-11-01T00:00:00.000Z');
  assert.equal(record.spriteBackdrop, 'twilight');
  assert.equal(record.name, 'Poe');
  assert.equal('origin' in record, false);
  assert.equal(buildRecord(MANIFEST, (file) => blobRef(files[file]), { createdAt: 'yesterday' }, '2026-12-20T12:00:00.000Z').createdAt,
    '2026-12-20T12:00:00.000Z', 'a createdAt that is not a date is not kept');
});

test('the changes read as what would happen to the record', () => {
  const files = folder();
  const blobOf = (file) => blobRef(files[file]);
  const record = buildRecord(MANIFEST, blobOf, null, '2026-12-20T12:00:00.000Z');
  assert.deepEqual(describeChanges(null, record), ['there is no record yet, so this would be the first']);
  assert.deepEqual(describeChanges({ ...record, updatedAt: '2026-01-01T00:00:00.000Z' }, record), [], 'updatedAt alone is no change');

  const painted = {   // what rpg.actor's painter saves: one sheet, no name, no faces
    $type: 'actor.rpg.sprite', spriteSheet: blobRef(png(144, 192, 'painted')), isCustom: true, spriteBackdrop: 'clear',
    rows: 4, columns: 3, frames: 12, width: 144, height: 192, frameWidth: 48, frameHeight: 48, animationSpeed: 200,
    createdAt: '2026-12-19T00:00:00.000Z', updatedAt: '2026-12-19T00:00:00.000Z',
  };
  const next = buildRecord(MANIFEST, blobOf, painted, '2026-12-20T12:00:00.000Z');
  assert.deepEqual(describeChanges(painted, next),
    ['adds name', 'changes spriteSheet', 'adds the neutral face', 'adds the blink face', 'adds the shock face']);

  const older = { ...record, emoteSheets: [record.emoteSheets[0], { ...record.emoteSheets[1], label: 'Blinky' }, { ...record.emoteSheets[2], name: 'sad' }], origin: 'minecraft' };
  assert.deepEqual(describeChanges(older, record),
    ['changes the blink face', 'adds the shock face', 'removes the sad face', 'removes origin, which the manifest doesn\'t give']);
  assert.deepEqual(describeChanges({ ...record, emoteSheets: [...record.emoteSheets].reverse() }, record), ['puts the faces in another order']);
});

// --- publishing ---------------------------------------------------------------

test('a dry run works the record out and writes nothing', async () => {
  const { deps, calls } = fakes();
  const result = await publishSprite({ source: 'sheets' }, deps);
  assert.equal(result.status, 'dry_run');
  assert.equal(result.record.emoteSheets.length, 3);
  assert.deepEqual(result.sheets.map((s) => s.file), ['poe-sprite.png', 'emotes/blink.png', 'emotes/shock.png']);
  assert.equal(result.sheets[0].cid, result.record.spriteSheet.ref.$link);
  assert.deepEqual(calls, { uploads: [], puts: [], fetches: [] });
});

test('writing uploads each sheet once, creates the record and asks rpg.actor to refresh', async () => {
  const { deps, calls } = fakes();
  const result = await publishSprite({ source: 'sheets', write: true }, deps);
  assert.equal(result.status, 'set');
  assert.equal(calls.uploads.length, 3, 'neutral shares the main sheet, so three uploads cover four blobs');
  assert.ok(calls.uploads.every((u) => u.mimeType === 'image/png'));
  assert.equal(calls.puts.length, 1);
  assert.equal(calls.puts[0].swapRecord, undefined, 'a first record has nothing to swap against');
  assert.deepEqual(calls.puts[0].record, result.record);
  assert.deepEqual(calls.puts[0].record.emoteSheets[0].emoteSheet, calls.puts[0].record.spriteSheet);
  assert.equal(calls.fetches.length, 1);
  assert.equal(calls.fetches[0].url, REFRESH_URL);
  assert.equal(calls.fetches[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls.fetches[0].init.body), { did: config.botDid });
  assert.equal(result.refresh, 'asked');
  assert.equal(result.cid, 'bafynew');
});

test('replacing a record swaps against the one that was read', async () => {
  const existing = { uri: 'at://did/actor.rpg.sprite/self', cid: 'bafyold', value: { $type: 'actor.rpg.sprite', createdAt: '2026-11-01T00:00:00.000Z', spriteBackdrop: 'night' } };
  const { deps, calls } = fakes({ existing });
  const result = await publishSprite({ source: 'sheets', write: true }, deps);
  assert.equal(result.status, 'set');
  assert.equal(calls.puts[0].swapRecord, 'bafyold');
  assert.equal(calls.puts[0].record.createdAt, '2026-11-01T00:00:00.000Z');
  assert.equal(calls.puts[0].record.spriteBackdrop, 'night');
});

test('a record that already says the same thing is left alone, even with write', async () => {
  const first = fakes();
  const { record } = await publishSprite({ source: 'sheets' }, first.deps);
  // A PDS hands keys back in its own order, and the last write was at another time.
  const stored = Object.fromEntries(Object.entries({ ...record, updatedAt: '2026-12-01T00:00:00.000Z' }).reverse());
  const { deps, calls } = fakes({ existing: { uri: 'at://did/actor.rpg.sprite/self', cid: 'bafyold', value: stored } });
  const result = await publishSprite({ source: 'sheets', write: true }, deps);
  assert.equal(result.status, 'unchanged');
  assert.deepEqual(calls, { uploads: [], puts: [], fetches: [] });
});

test('the kill switch stops a write before anything is uploaded', async () => {
  const { deps, calls } = fakes({ kill: true });
  await assert.rejects(publishSprite({ source: 'sheets', write: true }, deps), /kill switch/);
  assert.deepEqual(calls, { uploads: [], puts: [], fetches: [] });
  assert.equal((await publishSprite({ source: 'sheets' }, deps)).status, 'dry_run', 'a dry run still reads');
});

test('a sheet the PDS stores under another cid stops the write', async () => {
  const { deps, calls } = fakes({ storeAs: (bytes) => ({ ...blobRef(bytes), ref: { $link: 'bafkreisomethingelse' } }) });
  await assert.rejects(publishSprite({ source: 'sheets', write: true }, deps), /was stored as bafkreisomethingelse/);
  assert.equal(calls.puts.length, 0);
});

test('a refresh that fails is reported and does not undo the write', async () => {
  const { deps, calls } = fakes();
  deps.fetcher = async () => { throw new Error('offline'); };
  const result = await publishSprite({ source: 'sheets', write: true }, deps);
  assert.equal(result.status, 'set');
  assert.equal(result.refresh, 'failed: offline');
  assert.equal(calls.puts.length, 1);
});

test('the write helper refuses a swap that is not a cid', async () => {
  await assert.rejects(putOwnRpgSprite({ $type: 'actor.rpg.sprite' }, ''), /needs the cid it read/);
  await assert.rejects(putOwnRpgSprite({ $type: 'actor.rpg.sprite' }, null), /needs the cid it read/);
});
