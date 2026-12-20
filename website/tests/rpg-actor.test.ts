import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  APPVIEW,
  DEFAULT_SPEED_MS,
  MAX_FACES,
  PLC,
  POE_DID,
  POE_HANDLE,
  RPG_SPRITE_NSID,
  SLINGSHOT,
  blobCid,
  blobUrl,
  displayName,
  faceUrl,
  fetchSprite,
  gridFor,
  loadPoe,
  normalizeIdentifier,
  pdsFromDidDoc,
  pdsOrigin,
  recordUrl,
  resolveActor,
  spriteFromManifest,
  spriteFromRecord,
  type Actor,
  type Deps,
} from '../src/scripts/rpg-actor.js';

// --- fixtures --------------------------------------------------------------------

const GRID = { rows: 4, columns: 3, frames: 12, width: 144, height: 192, frameWidth: 48, frameHeight: 48 };
const cid = (c: string) => `bafkrei${c.repeat(52).slice(0, 52)}`;
const blob = (link: string, size = 2811) => ({ $type: 'blob', ref: { $link: link }, mimeType: 'image/png', size });

/** Poe's record as written on 20 December 2026 (mentions/src/rpg-sprite.js), cut to four faces. */
const POE_RECORD = {
  $type: RPG_SPRITE_NSID,
  name: 'Poe',
  isCustom: true,
  spriteBackdrop: 'sunrise',
  animationSpeed: 200,
  ...GRID,
  spriteSheet: blob(cid('a')),
  emoteSheets: [
    { name: 'neutral', label: 'Normal', emoteSheet: blob(cid('a')), ...GRID },
    { name: 'blink', label: 'Blink', emoteSheet: blob(cid('b')), ...GRID },
    { name: 'happy', label: 'Happy', emoteSheet: blob(cid('c')), ...GRID },
    { name: 'kawaii', label: 'Kawaii', emoteSheet: blob(cid('d')), ...GRID },
  ],
  createdAt: '2026-12-20T17:35:13.300Z',
};

/** The shape rpg.actor's generator writes: the older emotes object, keyed by face, beside a version. */
const GENERATOR_RECORD = {
  $type: RPG_SPRITE_NSID,
  ...GRID,
  spriteSheet: blob(cid('e'), 11966),
  spriteBackdrop: 'twilight',
  source: 'at://did:plc:svs6ldbwyqns7sj4u4rz7urg/actor.rpg.generator/self',
  emotes: {
    angry: { label: 'Angry', emoteSheet: blob(cid('f')), talkSheet: blob(cid('g')) },
    blink: { label: 'Blink', emoteSheet: blob(cid('h')) },
    generatedAt: '2026-12-20T19:01:47.837Z',
    neutral: { label: 'Neutral', emoteSheet: blob(cid('e')) },
    version: 'rpg.actor.emote.010',
  },
  createdAt: '2026-12-20T19:01:36.211Z',
};

const POE_PDS = 'https://pds.atpota.to';
const POE: Actor = { did: POE_DID, handle: POE_HANDLE, pds: POE_PDS };
const FRIEND_DID = 'did:plc:svs6ldbwyqns7sj4u4rz7urg';
const FRIEND_PDS = 'https://pds-e09a0bfc.us-east.host.bsky.network';
const MANIFEST = JSON.parse(readFileSync(new URL('../public/poe-sprite/manifest.json', import.meta.url), 'utf8'));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

type Route = [match: (u: URL) => boolean, answer: (u: URL) => Response];

/** A fetch that answers the routes given and fails like a blocked network for anything else. */
function net(routes: Route[]): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const u = new URL(String(input), 'https://atpota.to');
    for (const [match, answer] of routes) if (match(u)) return answer(u);
    throw new TypeError('fetch failed');
  }) as typeof fetch;
}

const slingshot = (answers: Record<string, Response | (() => Response)>): Route => [
  (u) => u.origin === SLINGSHOT,
  (u) => {
    const a = answers[u.searchParams.get('identifier') ?? ''];
    return typeof a === 'function' ? a() : (a ?? json({ error: 'InvalidRequest' }, 400));
  },
];
const pds = (origin: string, records: Record<string, unknown>): Route => [
  (u) => u.origin === origin && u.pathname.endsWith('/com.atproto.repo.getRecord'),
  (u) => {
    const value = records[u.searchParams.get('repo') ?? ''];
    return value ? json({ uri: 'at://x', cid: 'x', value }) : json({ error: 'RecordNotFound', message: 'Could not locate record' }, 400);
  },
];
const sheet: Deps['measure'] = async () => ({ width: 144, height: 192 });
const deps = (fetchImpl: typeof fetch, measure: Deps['measure'] = sheet): Deps => ({ fetch: fetchImpl, measure });

// --- identities ------------------------------------------------------------------

describe('what someone types', () => {
  it('takes handles, DIDs and profile links, and nothing else', () => {
    expect(normalizeIdentifier('  @Dame.IS ')).toBe('dame.is');
    expect(normalizeIdentifier('https://rpg.actor/@poe.atpota.to')).toBe('poe.atpota.to');
    expect(normalizeIdentifier('bsky.app/profile/atpota.to/post/3abc')).toBe('atpota.to');
    expect(normalizeIdentifier(`https://bsky.app/profile/${POE_DID}`)).toBe(POE_DID);
    expect(normalizeIdentifier('did:web:example.com')).toBe('did:web:example.com');
    for (const bad of ['', 'not a handle', 'localhost', 'did:plc:short', 'did:key:z6Mk', 'a..b', '@']) expect(normalizeIdentifier(bad)).toBeNull();
  });

  it('only trusts https PDS addresses with a name', () => {
    expect(pdsOrigin('https://pds.atpota.to/some/path')).toBe('https://pds.atpota.to');
    for (const bad of ['http://pds.atpota.to', 'https://user:pw@pds.atpota.to', 'https://127.0.0.1', 'https://[::1]', 'https://localhost', 'javascript:alert(1)', 42]) {
      expect(pdsOrigin(bad)).toBeNull();
    }
  });

  it('finds the PDS in a DID document, and only for that DID', () => {
    const doc = { id: POE_DID, service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: POE_PDS }] };
    expect(pdsFromDidDoc(doc, POE_DID)).toBe(POE_PDS);
    expect(pdsFromDidDoc(doc, FRIEND_DID)).toBeNull();
    expect(pdsFromDidDoc({ ...doc, service: [{ ...doc.service[0], serviceEndpoint: 'http://pds.atpota.to' }] }, POE_DID)).toBeNull();
  });

  it('asks Slingshot first, and takes its answer only when the handle checks out', async () => {
    const fetchImpl = net([
      slingshot({
        'poe.atpota.to': json({ did: POE_DID, handle: 'poe.atpota.to', pds: POE_PDS }),
        'liar.example': json({ did: POE_DID, handle: 'someone.else', pds: POE_PDS }),
        [POE_DID]: json({ did: POE_DID, handle: 'handle.invalid', pds: POE_PDS }),
      }),
    ]);
    expect(await resolveActor('poe.atpota.to', fetchImpl)).toEqual(POE);
    expect(await resolveActor('liar.example', fetchImpl)).toBeNull();
    expect(await resolveActor('nobody.example', fetchImpl)).toBeNull();
    expect(await resolveActor(POE_DID, fetchImpl)).toEqual({ did: POE_DID, handle: null, pds: POE_PDS });
  });

  it('falls back to the AppView and the DID document when Slingshot is down', async () => {
    const doc = { id: POE_DID, service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: POE_PDS }] };
    const fetchImpl = net([
      [(u) => u.origin === SLINGSHOT, () => json({}, 502)],
      [(u) => u.origin === APPVIEW && u.searchParams.get('handle') === 'poe.atpota.to', () => json({ did: POE_DID })],
      [(u) => u.origin === APPVIEW, () => json({ error: 'InvalidRequest' }, 400)],
      [(u) => u.href === `${PLC}/${POE_DID}`, () => json(doc)],
    ]);
    expect(await resolveActor('poe.atpota.to', fetchImpl)).toEqual(POE);
    expect(await resolveActor('nobody.example', fetchImpl)).toBeNull();
    expect(await resolveActor(POE_DID, fetchImpl)).toEqual({ did: POE_DID, handle: null, pds: POE_PDS });
    await expect(resolveActor('poe.atpota.to', net([]))).rejects.toThrow();
  });
});

// --- records ---------------------------------------------------------------------

describe('the record', () => {
  it('reads a blob in either form, and only a PNG of sprite size', () => {
    expect(blobCid(blob(cid('a')))).toBe(cid('a'));
    expect(blobCid({ cid: cid('a'), mimeType: 'image/png' })).toBe(cid('a'));
    expect(blobCid({ ...blob(cid('a')), mimeType: 'image/gif' })).toBeNull();
    expect(blobCid(blob(cid('a'), 50_000_000))).toBeNull();
    expect(blobCid(blob('bafy"><script>'))).toBeNull();
    expect(blobCid(null)).toBeNull();
  });

  it('builds addresses from the DID and CID, encoded', () => {
    expect(blobUrl(POE_PDS, POE_DID, cid('a'))).toBe(`${POE_PDS}/xrpc/com.atproto.sync.getBlob?did=did%3Aplc%3A6qw63oash3jfnpykvpbwnq5z&cid=${cid('a')}`);
    expect(recordUrl(POE_PDS, POE_DID)).toBe(`${POE_PDS}/xrpc/com.atproto.repo.getRecord?repo=did%3Aplc%3A6qw63oash3jfnpykvpbwnq5z&collection=actor.rpg.sprite&rkey=self`);
  });

  it("reads Poe's record: the sheet, the grid, the speed, the backdrop and the faces in order", () => {
    const sprite = spriteFromRecord(POE_RECORD, POE)!;
    expect(sprite).toMatchObject({ did: POE_DID, handle: POE_HANDLE, name: 'Poe', speed: 200, backdrop: 'sunrise', from: 'network' });
    expect(sprite.sheet).toBe(blobUrl(POE_PDS, POE_DID, cid('a')));
    expect(sprite.layout).toEqual({ columns: 3, rows: 4, frameWidth: 48, frameHeight: 48, width: 144, height: 192 });
    expect(sprite.faces.map((f) => [f.name, f.label])).toEqual([['neutral', 'Normal'], ['blink', 'Blink'], ['happy', 'Happy'], ['kawaii', 'Kawaii']]);
    expect(sprite.faces[0]!.url).toBe(sprite.sheet);
    expect(faceUrl(sprite, 'kawaii')).toBe(blobUrl(POE_PDS, POE_DID, cid('d')));
    expect(faceUrl(sprite, 'bruh')).toBe(sprite.sheet);
    expect(displayName(sprite)).toBe('@poe.atpota.to');
  });

  it("reads a generator sprite's older emotes object, neutral first, and skips what isn't a face", () => {
    const sprite = spriteFromRecord(GENERATOR_RECORD, { did: FRIEND_DID, handle: null, pds: FRIEND_PDS })!;
    expect(sprite.faces.map((f) => f.name)).toEqual(['neutral', 'angry', 'blink']);
    expect(sprite).toMatchObject({ name: null, speed: DEFAULT_SPEED_MS, backdrop: 'twilight' });
    expect(displayName(sprite)).toBe('someone');
  });

  it('prefers emoteSheets to the emotes object when a record has both', () => {
    const sprite = spriteFromRecord({ ...GENERATOR_RECORD, emoteSheets: POE_RECORD.emoteSheets }, POE)!;
    expect(sprite.faces.map((f) => f.name)).toEqual(['neutral', 'blink', 'happy', 'kawaii']);
  });

  it('leaves out faces with another grid, odd names, repeats and broken blobs, and keeps labels short', () => {
    const sprite = spriteFromRecord(
      {
        ...POE_RECORD,
        emoteSheets: [
          { name: 'happy', label: `  very   ${'happy '.repeat(20)}`, emoteSheet: blob(cid('c')), ...GRID },
          { name: 'happy', label: 'again', emoteSheet: blob(cid('d')), ...GRID },
          { name: 'Shout', label: 'caps', emoteSheet: blob(cid('d')), ...GRID },
          { name: 'big', label: 'big', emoteSheet: blob(cid('d')), ...GRID, frameWidth: 64, width: 192 },
          { name: 'gif', label: 'gif', emoteSheet: { ...blob(cid('d')), mimeType: 'image/gif' }, ...GRID },
          { name: 'nolabel', emoteSheet: blob(cid('d')) },
        ],
      },
      POE,
    )!;
    expect(sprite.faces.map((f) => f.name)).toEqual(['neutral', 'happy', 'nolabel']);
    // no neutral in the list: the main sheet stands in for it
    expect(sprite.faces[0]).toEqual({ name: 'neutral', label: 'normal', url: sprite.sheet });
    expect([...sprite.faces[1]!.label].length).toBe(32);
    expect(sprite.faces[1]!.label.startsWith('very happy')).toBe(true);
    expect(sprite.faces[2]!.label).toBe('nolabel');
  });

  it(`keeps at most ${MAX_FACES} faces`, () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ name: `face-${i}`, emoteSheet: blob(cid('c')), ...GRID }));
    expect(spriteFromRecord({ ...POE_RECORD, emoteSheets: many }, POE)!.faces).toHaveLength(MAX_FACES + 1);
  });

  it('has nothing to show without a usable sheet', () => {
    expect(spriteFromRecord({ ...POE_RECORD, spriteSheet: undefined }, POE)).toBeNull();
    expect(spriteFromRecord({ ...POE_RECORD, spriteSheet: { ...blob(cid('a')), mimeType: 'image/jpeg' } }, POE)).toBeNull();
    expect(spriteFromRecord('nope', POE)).toBeNull();
  });

  it("reads the site's own manifest the way mentions/ builds the record from it", () => {
    const sprite = spriteFromManifest(MANIFEST)!;
    expect(sprite).toMatchObject({ did: POE_DID, handle: POE_HANDLE, name: 'Poe', sheet: '/poe-sprite/poe-sprite.png', speed: 200, backdrop: 'sunrise', from: 'local' });
    expect(sprite.faces.map((f) => f.name)).toEqual(['neutral', 'blink', 'happy', 'kawaii', 'wink', 'shock', 'tired', 'angry', 'dead']);
    expect(sprite.faces[0]!.url).toBe('/poe-sprite/poe-sprite.png');
    expect(faceUrl(sprite, 'dead')).toBe('/poe-sprite/emotes/dead.png');
    expect(spriteFromManifest({ ...MANIFEST, sheet: '../secret.png' })).toBeNull();
    const sneaky = spriteFromManifest({ ...MANIFEST, emotes: [{ name: 'happy', label: 'Happy', file: '../../x.png' }] })!;
    expect(sneaky.faces.map((f) => f.name)).toEqual(['neutral']);
  });

  it("works out the grid from the sheet when the record doesn't say, and refuses frames that don't fit", () => {
    expect(gridFor({}, { width: 144, height: 192 })).toEqual({ columns: 3, rows: 4, frameWidth: 48, frameHeight: 48 });
    expect(gridFor({ columns: 4, rows: 4 }, { width: 128, height: 128 })).toEqual({ columns: 4, rows: 4, frameWidth: 32, frameHeight: 32 });
    expect(gridFor({ frameWidth: 64 }, { width: 144, height: 192 })).toBeNull();
    expect(gridFor({}, { width: 2, height: 192 })).toBeNull();
    expect(gridFor({}, { width: 8192, height: 192 })).toBeNull();
  });
});

// --- fetching --------------------------------------------------------------------

describe('fetching a sprite', () => {
  const routes = (): Route[] => [
    slingshot({
      'pixel.friend': json({ did: FRIEND_DID, handle: 'pixel.friend', pds: FRIEND_PDS }),
      'nosprite.example': json({ did: 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb', handle: 'nosprite.example', pds: FRIEND_PDS }),
      'broken.example': json({ did: 'did:plc:cccccccccccccccccccccccc', handle: 'broken.example', pds: FRIEND_PDS }),
      [POE_DID]: json({ did: POE_DID, handle: POE_HANDLE, pds: POE_PDS }),
    }),
    pds(FRIEND_PDS, { [FRIEND_DID]: GENERATOR_RECORD, 'did:plc:cccccccccccccccccccccccc': { ...GENERATOR_RECORD, spriteSheet: null } }),
    pds(POE_PDS, { [POE_DID]: POE_RECORD }),
    [(u) => u.pathname === '/poe-sprite/manifest.json', () => json(MANIFEST)],
  ];

  it('finds a sprite and loads its sheet', async () => {
    const result = await fetchSprite('pixel.friend', deps(net(routes())));
    expect(result.kind).toBe('found');
    if (result.kind !== 'found') return;
    expect(result.sprite).toMatchObject({ handle: 'pixel.friend', grid: { columns: 3, rows: 4, frameWidth: 48, frameHeight: 48 }, width: 144, height: 192 });
    expect(result.sprite.sheet.startsWith(`${FRIEND_PDS}/xrpc/com.atproto.sync.getBlob?`)).toBe(true);
  });

  it('says who has no sprite, who there is no one by, and what went wrong', async () => {
    expect(await fetchSprite('nosprite.example', deps(net(routes())))).toMatchObject({ kind: 'none', actor: { handle: 'nosprite.example' } });
    expect(await fetchSprite('nobody.example', deps(net(routes())))).toEqual({ kind: 'unknown' });
    expect(await fetchSprite('broken.example', deps(net(routes())))).toMatchObject({ kind: 'error', reason: 'invalid' });
    expect(await fetchSprite('pixel.friend', deps(net([])))).toEqual({ kind: 'error', reason: 'network' });
    expect(await fetchSprite('pixel.friend', deps(net(routes()), async () => Promise.reject(new Error('404'))))).toMatchObject({ kind: 'error', reason: 'sheet' });
    expect(await fetchSprite('pixel.friend', deps(net(routes()), async () => ({ width: 10, height: 10 })))).toMatchObject({ kind: 'error', reason: 'sheet' });
    const pdsDown = net([routes()[0]!]);
    expect(await fetchSprite('pixel.friend', deps(pdsDown))).toMatchObject({ kind: 'error', reason: 'network' });
  });

  it("loads Poe from its repo, and from the site's copy when the network can't answer", async () => {
    const live = await loadPoe(deps(net(routes())));
    expect(live).toMatchObject({ from: 'network', handle: POE_HANDLE, sheet: blobUrl(POE_PDS, POE_DID, cid('a')) });
    const offline = await loadPoe(deps(net([routes()[3]!])));
    expect(offline).toMatchObject({ from: 'local', sheet: '/poe-sprite/poe-sprite.png' });
    expect(offline!.faces).toHaveLength(9);
    // the record's sheet won't load: the site's copy
    const blocked = await loadPoe(deps(net(routes()), async (url) => (url.startsWith('/') ? { width: 144, height: 192 } : Promise.reject(new Error('blocked')))));
    expect(blocked?.from).toBe('local');
    expect(await loadPoe(deps(net([])))).toBeNull();
  });
});
