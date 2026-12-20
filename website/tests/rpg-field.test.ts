// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { READER_KEY } from '../src/scripts/reader.js';
import { POE_DID, POE_HANDLE, SLINGSHOT, type Deps } from '../src/scripts/rpg-actor.js';
import {
  COPY,
  GUEST_KEY,
  IDLE_MS,
  MAX_SPRITE_PX,
  WANDER_MIN_MS,
  WANDER_SPREAD_MS,
  boundsFor,
  clampTo,
  columnFor,
  dirFor,
  followSpot,
  initRpgField,
  keyDir,
  keyVector,
  rowFor,
  scaleFor,
  stepToward,
  wanderSpot,
  type Dir,
  type RpgField,
} from '../src/scripts/rpg-field.js';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const INDEX = read('../index.html');
const HOME_CSS = read('../src/styles/home.css');
const MANIFEST = JSON.parse(read('../public/poe-sprite/manifest.json'));
/** The tile's markup, as index.html has it. */
const TILE = /<section class="tile home-rpg"[\s\S]*?<\/section>/.exec(INDEX)![0];

// --- the rules ---------------------------------------------------------------------

describe('walking rules', () => {
  it("uses rpg.actor's rows (down, left, right, up) and walk cycle (0, 1, 2, 1)", () => {
    expect((['down', 'left', 'right', 'up'] as Dir[]).map((d) => rowFor(d, 4))).toEqual([0, 1, 2, 3]);
    expect(rowFor('up', 1)).toBe(0);
    expect([0, 200, 400, 600, 800].map((t) => columnFor(true, t, 200, 3))).toEqual([0, 1, 2, 1, 0]);
    expect(columnFor(false, 400, 200, 3)).toBe(1);
    expect([0, 150, 300, 450].map((t) => columnFor(true, t, 150, 4))).toEqual([0, 1, 2, 3]);
    expect(columnFor(true, 999, 200, 1)).toBe(0);
  });

  it('faces the way it moves, and keeps facing when it stops or goes dead diagonal', () => {
    expect(dirFor(5, 1, 'down')).toBe('right');
    expect(dirFor(-5, 1, 'down')).toBe('left');
    expect(dirFor(1, -5, 'down')).toBe('up');
    expect(dirFor(0, 0, 'left')).toBe('left');
    expect(dirFor(3, 3, 'down')).toBe('down');
    expect(dirFor(3, 3, 'up')).toBe('right');
  });

  it('walks with the arrow keys and WASD, diagonals no faster', () => {
    expect(['ArrowUp', 'w', 'W', 'ArrowLeft', 'a', 's', 'd'].map(keyDir)).toEqual(['up', 'up', 'up', 'left', 'left', 'down', 'right']);
    expect(keyDir('Enter')).toBeNull();
    const diagonal = keyVector(new Set<Dir>(['up', 'right']));
    expect(Math.hypot(diagonal.x, diagonal.y)).toBeCloseTo(1);
    expect(diagonal.x).toBeGreaterThan(0);
    expect(diagonal.y).toBeLessThan(0);
    expect(keyVector(new Set<Dir>(['left', 'right']))).toEqual({ x: 0, y: 0 });
  });

  it('steps toward a spot and arrives exactly', () => {
    expect(stepToward({ x: 0, y: 0 }, { x: 10, y: 0 }, 4)).toEqual({ x: 4, y: 0, arrived: false });
    expect(stepToward({ x: 0, y: 0 }, { x: 3, y: 4 }, 5)).toEqual({ x: 3, y: 4, arrived: true });
  });

  it('shows 48px frames at 3x, on the scenery grid, however tall the field', () => {
    expect(scaleFor(48, 300)).toBe(3);
    expect(scaleFor(48, 488)).toBe(3);
    expect(scaleFor(48, 220)).toBe(2);
    expect(scaleFor(16, 300)).toBe(9);
    expect(scaleFor(512, 300)).toBeCloseTo(MAX_SPRITE_PX / 512);
    for (const h of [16, 24, 32, 48, 64]) expect(scaleFor(h, 600) * h).toBeLessThanOrEqual(MAX_SPRITE_PX + h / 2);
  });

  it('keeps feet in the field, below the hills and above the bottom edge', () => {
    const b = boundsFor({ width: 600, height: 300 }, { width: 144, height: 144 });
    expect(b.minX).toBe(78);
    expect(b.maxX).toBe(522);
    expect(b.minY).toBeGreaterThan(300 * 0.42);
    expect(b.maxY).toBeLessThan(300);
    expect(clampTo(b, { x: -50, y: 9999 })).toEqual({ x: b.minX, y: b.maxY });
    const narrow = boundsFor({ width: 100, height: 300 }, { width: 144, height: 144 });
    expect(narrow.minX).toBe(50);
    expect(narrow.maxX).toBe(50);
  });

  it('follows a step behind the leader, and beside them where the edge is in the way', () => {
    const b = boundsFor({ width: 800, height: 300 }, { width: 144, height: 144 });
    const leader = { x: 400, y: 240 };
    expect(followSpot(leader, 'right', 100, b)).toEqual({ x: 300, y: 240 });
    expect(followSpot(leader, 'left', 100, b)).toEqual({ x: 500, y: 240 });
    expect(followSpot(leader, 'down', 100, b).y).toBeLessThan(240);
    const atLeftEdge = { x: b.minX, y: 240 };
    const spot = followSpot(atLeftEdge, 'right', 100, b);
    expect(Math.abs(spot.x - atLeftEdge.x)).toBeGreaterThanOrEqual(60);
  });

  it('wanders somewhere in the field', () => {
    const b = boundsFor({ width: 600, height: 300 }, { width: 144, height: 144 });
    for (const r of [0, 0.25, 0.5, 0.99]) {
      const p = wanderSpot({ x: 300, y: 250 }, b, 180, () => r);
      expect(p.x).toBeGreaterThanOrEqual(b.minX);
      expect(p.x).toBeLessThanOrEqual(b.maxX);
      expect(p.y).toBeGreaterThanOrEqual(b.minY);
      expect(p.y).toBeLessThanOrEqual(b.maxY);
    }
  });
});

// --- the tile ----------------------------------------------------------------------

const POE_PDS = 'https://pds.atpota.to';
const FRIEND_DID = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
const FRIEND_PDS = 'https://pds.example.com';
const GRID = { rows: 4, columns: 3, width: 144, height: 192, frameWidth: 48, frameHeight: 48 };
const cid = (c: string) => `bafkrei${c.repeat(52).slice(0, 52)}`;
const blob = (link: string) => ({ $type: 'blob', ref: { $link: link }, mimeType: 'image/png', size: 2811 });
const POE_FACES = ['neutral', 'blink', 'happy', 'kawaii', 'wink', 'shock', 'tired', 'angry', 'dead'];
const POE_RECORD = {
  $type: 'actor.rpg.sprite',
  name: 'Poe',
  spriteBackdrop: 'sunset',
  animationSpeed: 200,
  ...GRID,
  spriteSheet: blob(cid('a')),
  emoteSheets: POE_FACES.map((name, i) => ({ name, label: name === 'neutral' ? 'Normal' : name, emoteSheet: blob(i ? cid(String.fromCharCode(98 + i)) : cid('a')), ...GRID })),
  createdAt: '2026-12-20T17:35:13.300Z',
};
const FRIEND_RECORD = {
  $type: 'actor.rpg.sprite',
  ...GRID,
  spriteSheet: blob(cid('x')),
  emotes: { neutral: { label: 'Neutral', emoteSheet: blob(cid('x')) }, happy: { label: 'Happy', emoteSheet: blob(cid('y')) }, version: 'rpg.actor.emote.010' },
  createdAt: '2026-12-20T17:35:13.300Z',
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface NetOptions {
  poe?: boolean;
  manifest?: boolean;
}

function network({ poe = true, manifest = true }: NetOptions = {}): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const u = new URL(String(input), 'https://atpota.to');
    if (u.origin === SLINGSHOT) {
      const id = u.searchParams.get('identifier');
      if (id === POE_DID && poe) return json({ did: POE_DID, handle: POE_HANDLE, pds: POE_PDS });
      if (id === 'pixel.friend') return json({ did: FRIEND_DID, handle: 'pixel.friend', pds: FRIEND_PDS });
      if (id === 'nosprite.example') return json({ did: 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb', handle: 'nosprite.example', pds: FRIEND_PDS });
      if (id === 'flaky.example') throw new TypeError('fetch failed');
      if (id === POE_DID) throw new TypeError('fetch failed');
      return json({ error: 'InvalidRequest' }, 400);
    }
    if (u.origin === POE_PDS && poe) return json({ uri: 'at://poe', cid: 'c', value: POE_RECORD });
    if (u.origin === FRIEND_PDS) {
      return u.searchParams.get('repo') === FRIEND_DID ? json({ uri: 'at://f', cid: 'c', value: FRIEND_RECORD }) : json({ error: 'RecordNotFound' }, 400);
    }
    if (u.pathname === '/poe-sprite/manifest.json' && manifest) return json(MANIFEST);
    throw new TypeError('fetch failed');
  }) as typeof fetch;
}

const measure: Deps['measure'] = async () => ({ width: 144, height: 192 });

function memoryStorage(seed: Record<string, string> = {}): Storage {
  const data = new Map(Object.entries(seed));
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k: string) => data.get(k) ?? null,
    key: (i: number) => [...data.keys()][i] ?? null,
    removeItem: (k: string) => void data.delete(k),
    setItem: (k: string, v: string) => void data.set(k, String(v)),
  };
}

const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const faces = () => [...document.querySelectorAll<HTMLButtonElement>('[data-face]')];
const pressed = () => faces().filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.face);
const key = (type: 'keydown' | 'keyup', k: string) => $('[data-rpg-field]').dispatchEvent(new KeyboardEvent(type, { key: k, bubbles: true, cancelable: true }));
const settle = () => new Promise((r) => setTimeout(r, 0));

let clock = 0;
async function mount(opts: { net?: NetOptions; storage?: Storage; reducedMotion?: boolean; random?: () => number } = {}): Promise<RpgField | null> {
  document.body.innerHTML = TILE;
  return initRpgField(document, { fetch: network(opts.net), measure }, {
    reducedMotion: opts.reducedMotion ?? true,
    random: opts.random ?? (() => 0.5),
    now: () => clock,
    storage: opts.storage ?? memoryStorage(),
  });
}

beforeEach(() => {
  clock = 0;
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('the tile in index.html', () => {
  it('is a labelled game region with a still Poe, and the controls wait for the script', () => {
    document.body.innerHTML = TILE;
    const field = $('[data-rpg-field]');
    expect(field.getAttribute('tabindex')).toBe('0');
    expect(field.getAttribute('role')).toBe('application');
    expect(field.getAttribute('aria-label')).toMatch(/arrow keys/);
    expect($('[data-rpg-still]').getAttribute('aria-hidden')).toBe('true');
    expect($<HTMLFormElement>('[data-rpg-bring]').hidden).toBe(true);
    expect($('[data-rpg-faces]').hidden).toBe(true);
    expect($('[data-rpg-status]').getAttribute('role')).toBe('status');
    expect($<HTMLAnchorElement>('.home-rpg__lede a').href).toBe('https://rpg.actor/@poe.atpota.to');
    expect($<HTMLLabelElement>('.home-rpg__bring-label').htmlFor).toBe($('[data-rpg-handle]').id);
  });

  it("draws the still from the site's copy of the sheet, which exists", () => {
    expect(HOME_CSS).toContain('url("/poe-sprite/poe-sprite.png")');
    expect(MANIFEST.sheet).toBe('poe-sprite.png');
    expect(read('../src/scripts/home.ts')).toMatch(/initRpgWhenNear\(\);/);
  });

  it('only pops the bubble and lifts the faces with motion allowed', () => {
    const pop = HOME_CSS.indexOf('animation: home-rpg-pop');
    expect(HOME_CSS.lastIndexOf('@media (prefers-reduced-motion: no-preference)', pop)).toBeGreaterThan(HOME_CSS.lastIndexOf('}\n\n', pop - 200));
    expect(HOME_CSS).toMatch(/prefers-reduced-motion: no-preference\) \{\s*\.home-rpg__face:hover/);
  });
});

describe('walking poe', () => {
  it("loads Poe from its record, with the record's backdrop and every face", async () => {
    const rpg = await mount();
    expect(rpg).not.toBeNull();
    expect($('[data-rpg]').dataset.state).toBe('ready');
    expect($('[data-rpg-field]').dataset.spriteSource).toBe('network');
    expect($('[data-rpg-field]').dataset.backdrop).toBe('sunset');
    expect(document.querySelector('[data-rpg-still]')).toBeNull();
    expect(document.querySelectorAll('.home-rpg__actor')).toHaveLength(1);
    expect(faces().map((b) => b.dataset.face)).toEqual(POE_FACES);
    expect(faces()[0]!.getAttribute('aria-label')).toBe('Normal');
    expect(pressed()).toEqual(['neutral']);
    expect($<HTMLFormElement>('[data-rpg-bring]').hidden).toBe(false);
    expect($('.home-rpg__sprite').style.backgroundImage).toContain(`${POE_PDS}/xrpc/com.atproto.sync.getBlob`);
  });

  it("falls back to the site's copy, and to a still picture when nothing loads", async () => {
    await mount({ net: { poe: false } });
    expect($('[data-rpg-field]').dataset.spriteSource).toBe('local');
    expect($('.home-rpg__sprite').style.backgroundImage).toContain('/poe-sprite/poe-sprite.png');

    const none = await mount({ net: { poe: false, manifest: false } });
    expect(none).toBeNull();
    expect($('[data-rpg]').dataset.state).toBe('error');
    expect(document.querySelector('[data-rpg-still]')).not.toBeNull();
    expect($('[data-rpg-field]').getAttribute('role')).toBe('img');
    expect($('[data-rpg-field]').hasAttribute('tabindex')).toBe(false);
  });

  it('walks with the keys while they are held, facing the way it goes', async () => {
    const rpg = (await mount())!;
    const start = rpg.poe.x;
    key('keydown', 'ArrowRight');
    rpg.advance(500);
    expect(rpg.poe.x).toBeGreaterThan(start + 40);
    expect(rpg.poe).toMatchObject({ dir: 'right', moving: true });
    expect($('.home-rpg__actor').dataset.dir).toBe('right');
    key('keyup', 'ArrowRight');
    rpg.advance(50);
    expect(rpg.poe.moving).toBe(false);
    const ignored = new KeyboardEvent('keydown', { key: 'ArrowLeft', ctrlKey: true, cancelable: true });
    $('[data-rpg-field]').dispatchEvent(ignored);
    expect(ignored.defaultPrevented).toBe(false);
    const walked = new KeyboardEvent('keydown', { key: 'a', cancelable: true });
    $('[data-rpg-field]').dispatchEvent(walked);
    expect(walked.defaultPrevented).toBe(true);
  });

  it('walks to where the field is clicked, and stops at the edge', async () => {
    const rpg = (await mount())!;
    $('[data-rpg-field]').dispatchEvent(new MouseEvent('click', { clientX: 9999, clientY: 9999, bubbles: true }));
    expect(rpg.poe.target).not.toBeNull();
    rpg.advance(10_000);
    expect(rpg.poe.moving).toBe(false);
    expect(rpg.poe.target).toBeNull();
    expect(rpg.poe.x).toBeLessThan(640);
    expect(rpg.poe.y).toBeLessThan(280);
  });

  it('changes face, and turns round to show it', async () => {
    const rpg = (await mount())!;
    key('keydown', 'w');
    rpg.advance(100);
    key('keyup', 'w');
    rpg.advance(20);
    expect(rpg.poe.dir).toBe('up');
    faces().find((b) => b.dataset.face === 'kawaii')!.click();
    expect(rpg.poe).toMatchObject({ face: 'kawaii', dir: 'down' });
    expect(pressed()).toEqual(['kawaii']);
    expect($('[data-rpg-face-name]').textContent).toBe('kawaii');
    expect($('.home-rpg__sprite').style.backgroundImage).toContain(cid('e'));
  });

  it('wanders on its own when left alone, and not under reduced motion', async () => {
    vi.useFakeTimers();
    // a page someone can see: Poe doesn't wander in a hidden tab
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const rpg = (await mount({ reducedMotion: false }))!;
    const start = rpg.poe.x;
    vi.advanceTimersByTime(WANDER_MIN_MS + WANDER_SPREAD_MS);
    rpg.advance(5000);
    expect(rpg.poe.x).not.toBe(start);

    hidden.mockReturnValue(true);
    const away = (await mount({ reducedMotion: false }))!;
    const there = away.poe.x;
    vi.advanceTimersByTime((WANDER_MIN_MS + WANDER_SPREAD_MS) * 3);
    away.advance(5000);
    expect(away.poe.x).toBe(there);
    hidden.mockReturnValue(false);

    const still = (await mount({ reducedMotion: true }))!;
    const here = still.poe.x;
    vi.advanceTimersByTime((WANDER_MIN_MS + WANDER_SPREAD_MS) * 3);
    still.advance(5000);
    expect(still.poe.x).toBe(here);
    expect(still.poe.dir).toBe('down');
    expect(IDLE_MS).toBeGreaterThan(WANDER_MIN_MS);
  });
});

describe('bringing your own sprite', () => {
  it('brings them along: you walk them, the faces are theirs, and Poe says hi', async () => {
    const storage = memoryStorage();
    const rpg = (await mount({ storage }))!;
    $<HTMLInputElement>('[data-rpg-handle]').value = '@Pixel.Friend';
    $<HTMLFormElement>('[data-rpg-bring]').dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(rpg.guest).not.toBeNull());
    expect($('[data-rpg-status]').textContent).toBe(COPY.here('@pixel.friend'));
    expect(storage.getItem(GUEST_KEY)).toBe('pixel.friend');
    expect(faces().map((b) => b.dataset.face)).toEqual(['neutral', 'happy']);
    expect($('.home-rpg__actor--guest .home-rpg__tag').textContent).toBe('@pixel.friend');
    expect($('.home-rpg__actor--poe .home-rpg__bubble').textContent).toBe(COPY.hi('@pixel.friend'));
    expect($('[data-rpg-field]').classList.contains('has-guest')).toBe(true);
    expect($<HTMLButtonElement>('[data-rpg-home]').hidden).toBe(false);
    expect($('[data-rpg-guest-name]').textContent).toBe('@pixel.friend');

    // the keys walk the guest now, and Poe catches up behind them
    const poeStart = rpg.poe.x;
    key('keydown', 'ArrowRight');
    rpg.advance(2500);
    key('keyup', 'ArrowRight');
    rpg.advance(3000);
    expect(rpg.guest!.x).toBeGreaterThan(poeStart);
    expect(rpg.poe.x).toBeLessThan(rpg.guest!.x);
    expect(rpg.poe.x).toBeGreaterThan(poeStart);
    expect(rpg.poe.moving).toBe(false);

    rpg.pickFace('happy');
    expect(rpg.guest!.face).toBe('happy');
    expect(rpg.poe.face).toBe('neutral');
  });

  it('Poe steps out of the way of someone who stopped on it', async () => {
    const rpg = (await mount())!;
    await rpg.bring('pixel.friend');
    rpg.advance(3000);
    // walk the guest right through Poe and stop on top of it
    key('keydown', 'd');
    while (rpg.guest!.x < rpg.poe.x) rpg.advance(16);
    key('keyup', 'd');
    rpg.advance(3000);
    expect(Math.abs(rpg.guest!.x - rpg.poe.x)).toBeGreaterThan(60);
  });

  it('sends them home, and forgets them', async () => {
    const storage = memoryStorage();
    const rpg = (await mount({ storage }))!;
    await rpg.bring('pixel.friend');
    $<HTMLButtonElement>('[data-rpg-home]').click();
    expect(rpg.guest).toBeNull();
    expect(storage.getItem(GUEST_KEY)).toBeNull();
    expect($('[data-rpg-status]').textContent).toBe(COPY.home);
    expect(faces()).toHaveLength(9);
    expect(document.querySelectorAll('.home-rpg__actor')).toHaveLength(1);
    expect($<HTMLButtonElement>('[data-rpg-home]').hidden).toBe(true);
  });

  it('says what happened when they can not come', async () => {
    const rpg = (await mount())!;
    await rpg.bring('not a handle!');
    expect($('[data-rpg-status]').textContent).toBe(COPY.bad);
    await rpg.bring('poe.atpota.to');
    expect($('[data-rpg-status]').textContent).toBe(COPY.poe);
    expect($('.home-rpg__actor--poe .home-rpg__bubble').textContent).toBe(COPY.itsMe);
    await rpg.bring('nosprite.example');
    expect($('[data-rpg-status]').textContent).toBe(COPY.none('@nosprite.example'));
    expect($('[data-rpg-make]').hidden).toBe(false);
    await rpg.bring('nobody.example');
    expect($('[data-rpg-status]').textContent).toBe(COPY.unknown('@nobody.example'));
    expect($('[data-rpg-make]').hidden).toBe(true);
    await rpg.bring('flaky.example');
    expect($('[data-rpg-status]').textContent).toBe(COPY.network);
    expect(rpg.guest).toBeNull();
  });

  it('brings back someone from an earlier visit, and quietly forgets one who has no sprite now', async () => {
    const back = memoryStorage({ [GUEST_KEY]: 'pixel.friend' });
    const rpg = (await mount({ storage: back }))!;
    await vi.waitFor(() => expect(rpg.guest).not.toBeNull());
    expect($('[data-rpg-status]').textContent).toBe(COPY.back('@pixel.friend'));
    expect($('.home-rpg__actor--poe .home-rpg__bubble').textContent).toBe(COPY.hiAgain('@pixel.friend'));
    expect($<HTMLInputElement>('[data-rpg-handle]').value).toBe('pixel.friend');

    const gone = memoryStorage({ [GUEST_KEY]: 'nosprite.example' });
    const rpg2 = (await mount({ storage: gone }))!;
    await vi.waitFor(() => expect(gone.getItem(GUEST_KEY)).toBeNull());
    expect(rpg2.guest).toBeNull();
    expect($('[data-rpg-status]').textContent).toBe('');
    await settle();
  });

  it("fills in a signed-in reader's handle without looking it up", async () => {
    localStorage.setItem(READER_KEY, 'dame.is');
    try {
      const rpg = (await mount())!;
      expect($<HTMLInputElement>('[data-rpg-handle]').value).toBe('dame.is');
      expect(rpg.guest).toBeNull();
      expect($('[data-rpg-status]').textContent).toBe('');
    } finally {
      localStorage.removeItem(READER_KEY);
    }
  });

  it('pops a guest in where they stand under reduced motion, rather than walking them in', async () => {
    const rpg = (await mount({ reducedMotion: true }))!;
    await rpg.bring('pixel.friend');
    expect(rpg.guest!.target).toBeNull();
    const moving = (await mount({ reducedMotion: false }))!;
    await moving.bring('pixel.friend');
    expect(moving.guest!.target).not.toBeNull();
  });
});
