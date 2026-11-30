import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as api from '../api/og-weather.js';
import { applyRewrites, readApiRewrites } from '../build/api-middleware.js';
import { fromStation, type Reading } from '../server/atmosphere.js';
import {
  CACHE_OK,
  CACHE_QUIET,
  cardArt,
  cardFor,
  createOgWeatherHandlers,
  FALLBACK_IMAGE,
  readCardData,
  renderPng,
  renderSvg,
} from '../server/og-weather.js';
import {
  accountHoursOf,
  accountsTop,
  bigNumber,
  busiestOf,
  CARDS,
  changeText,
  chartTop,
  cloudCount,
  CONDITION_FACE,
  CONDITION_TEXT,
  DEFAULT_CARD,
  outOfBlueskyTo,
  DIVERSITY_SCALE,
  drawCard,
  labelTop,
  drawQuiet,
  formatIndex,
  gaugeAt,
  hillSvg,
  HOSTING_SCALE,
  HOSTING_SCALE_MAX,
  HOSTING_TEXT,
  hostingPosition,
  isCard,
  LEVEL_TEXT,
  livingOf,
  MAX_CLOUDS,
  seasonOf,
  stamp,
  usualChip,
  usualOf,
  USUAL_EDGES,
  compactAccounts,
  focusOf,
  usualAccountsOf,
  type CardData,
  type DayHistory,
} from '../server/og-weather-cards.js';
import type { HostHistory, IdentityDay } from '../server/weather-hosts.js';
import type { Normal } from '../server/weather-almanac.js';
import * as almanacPage from '../src/scripts/weather-almanac.js';
import * as sky from '../src/scripts/weather-sky.js';
import * as weatherPage from '../src/scripts/weather.js';

// The weather report's Open Graph card (/og/weather.png): drawn from the weather right now,
// always a PNG, in the page's own words.

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (file: string) => readFileSync(`${root}${file}`, 'utf8');

const NOW = Date.parse('2026-10-21T12:11:25.000Z');
const HOUR = 3600_000;

const STATION = {
  measuredAt: '2026-10-21T12:11:25.000Z',
  seconds: 60,
  perSecond: { posts: 47.7, likes: 241, reposts: 41, follows: 21.6 },
  records: { perSecond: 362, bluesky: 359.3, elsewhere: 2.7 },
  diversity: { index: 1.87, share: 0.53, spread: 12.42, apps: 12, collections: 35 },
  apps: [
    { domain: 'grain.social', perSecond: 0.9, count: 56, collections: ['social.grain.photo'] },
    { domain: 'sprk.so', perSecond: 0.3, count: 16, collections: ['so.sprk.feed.post'] },
  ],
  bluesky: [{ nsid: 'app.bsky.feed.like', perSecond: 241, count: 14459 }],
  events: { creates: 362, updates: 2.3, deletes: 14, identity: 0.3, account: 0.4 },
  accounts: { active: 10648, bluesky: 10619, elsewhere: 56, index: 0.53, apps: [] },
};

function points(hours = 24) {
  return Array.from({ length: hours }, (_, i) => {
    const t = new Date(NOW - (hours - i) * HOUR).toISOString();
    const rate = 300 + 150 * Math.sin(i / 4);
    const seconds = 3600;
    return { t, seconds, creates: Math.round(rate * seconds), bluesky: 0, elsewhere: 0, posts: 0, likes: 0, reposts: 0, follows: 0, updates: 0, deletes: 0, identity: 0, account: 0 };
  });
}

/** The station's census of pds hosts, as a reading carries it. */
const HOSTS = {
  measuredAt: '2026-10-21T12:05:00Z',
  listed: 6442,
  active: 1888,
  bluesky: 89,
  independent: 1799,
  writing: null,
  accounts: { bluesky: 23_790_404, independent: 363_931 },
  diversity: { share: 1.51, spread: 24.22 },
  top: [
    { hostname: 'pds.wsocial.network', accounts: 50662 },
    { hostname: 'eurosky.social', accounts: 38177 },
    { hostname: 'blacksky.app', accounts: 31220 },
  ],
};

const day = (d: string, over: Partial<IdentityDay> = {}): IdentityDay => ({
  day: d, ops: 266_000, createdBluesky: 17_000, createdIndependent: 1000, createdUnlisted: 245_000, createdCustomHandle: 300,
  createdBulk: 0, bulk: [], createdUnnamed: 0, createdScripted: 0, scripted: [], movedOut: 30, movedIn: 1, movedBetween: 6, deleted: 2, destinations: [], moves: [], ...over,
});

/** The day's hosts, as /api/weather-history?range=day has them: two censuses, and the plc directory's last eight days. */
function hostHistory(): HostHistory {
  const point = (t: string, accountsIndependent: number) => ({ t, active: 1888, bluesky: 89, independent: 1799, writing: 234, accountsBluesky: 23_790_404, accountsIndependent, share: 1.51, spread: 24.22, index: 7.43 });
  return {
    bucket: 'hour',
    since: '2026-10-01',
    points: [point('2026-10-20T13:00:00.000Z', 363_205), point('2026-10-21T12:00:00.000Z', 363_931)],
    newHosts: 3,
    new: [],
    // goodmkt.id's accounts were made in bulk: nobody arrived there, so it isn't growing
    growing: [{ hostname: 'eurosky.social', accounts: 38177, prevAccounts: 38074, people: 98 }, { hostname: 'goodmkt.id', accounts: 4165, prevAccounts: 2880, people: 0 }],
    daily: [],
    identities: [
      day('2026-10-14', { movedOut: 999 }), // more than a week ago: not on the card
      day('2026-10-15'), day('2026-10-16'), day('2026-10-17'), day('2026-10-18'),
      day('2026-10-19', { destinations: [{ hostname: 'blacksky.app', accounts: 4 }] }),
      day('2026-10-20', { movedOut: 32, movedIn: 1, destinations: [{ hostname: 'eurosky.social', accounts: 21 }, { hostname: 'blacksky.app', accounts: 2 }] }),
      day('2026-10-21', { movedOut: 65, movedIn: 0, movedBetween: 2, destinations: [{ hostname: 'eurosky.social', accounts: 52 }] }),
    ],
    activeDaily: [],
    liveliest: null,
  };
}

const SUMS = { seconds: 3600, posts: 150_000, creates: 1_250_000, elsewhere: 7000 };
const NORMAL: Normal = { historyStart: '2026-10-06T14:00:00.000Z', now: SUMS, days: { ...SUMS, windows: 6 }, weeks: { ...SUMS, creates: 1_000_000, windows: 2 } };

function data(over: Partial<CardData> = {}): CardData {
  return {
    at: NOW,
    now: fromStation(STATION),
    day: {
      points: points(),
      apps: [
        { domain: 'rocksky.app', creates: 16836, prevCreates: 0, collections: [] },
        { domain: 'teal.fm', creates: 15527, prevCreates: 0, collections: [] },
        { domain: 'standard.site', creates: 13070, prevCreates: 0, collections: [] },
      ],
      hosts: hostHistory(),
    },
    almanac: {
      normal: NORMAL,
      today: { start: '2026-10-21T00:00:00.000Z', seconds: 39480, posts: 1_336_626, creates: 11_428_979, elsewhere: 85_926, high: { minute: '2026-10-21T01:00:00.000Z', perSecond: 445.5 }, low: { minute: '2026-10-21T07:44:00.000Z', perSecond: 212.3 } },
      newApps: { historyStart: '2026-10-06T14:00:00.000Z', readyAt: '2026-10-13T14:00:00.000Z', warmingUp: false, heard: 228, apps: [] },
    },
    ...over,
  };
}

const EMPTY: CardData = { at: NOW, now: null, day: null, almanac: null, hour: null };

/** A PNG's width and height, from its IHDR chunk. */
function pngSize(bytes: Uint8Array): { width: number; height: number } {
  expect([...bytes.slice(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/** Every string anywhere in an element tree. */
function texts(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  if (Array.isArray(node)) return node.flatMap(texts);
  if (node && typeof node === 'object' && 'props' in node) return texts((node as { props: { children?: unknown } }).props.children);
  return [];
}

describe('og weather: the page\'s words', () => {
  it('copies the conditions, levels, scale and clouds from the page', () => {
    expect(CONDITION_TEXT).toEqual(weatherPage.CONDITION_TEXT);
    expect(LEVEL_TEXT).toEqual(weatherPage.LEVEL_TEXT);
    expect(DIVERSITY_SCALE).toEqual(weatherPage.DIVERSITY_SCALE);
    expect(MAX_CLOUDS).toBe(sky.MAX_CLOUDS);
    for (const index of [0, 0.3, 1.87, 3, 6.5, 11, 40]) {
      expect(cloudCount(index), String(index)).toBe(sky.cloudCount(index));
      expect(formatIndex(index), String(index)).toBe(weatherPage.formatIndex(index));
    }
  });

  it('copies the hosting scale from the page', () => {
    expect(HOSTING_SCALE).toEqual(weatherPage.HOSTING_SCALE);
    expect(HOSTING_SCALE_MAX).toBe(weatherPage.HOSTING_SCALE_MAX);
    expect(HOSTING_TEXT).toEqual(weatherPage.HOSTING_TEXT);
    for (const index of [0, 7.43, 10, 60, 499, 900]) expect(hostingPosition(index), String(index)).toBe(weatherPage.hostingPosition(index));
  });

  it('lists where the movers out of bluesky went, not the ones moving host to host', () => {
    // nov 14 2026: atchan.net renamed itself pds.atchan.net and took its 214 accounts along, as moves host to host
    const week = [
      day('2026-11-14', {
        movedOut: 29, movedBetween: 215,
        destinations: [{ hostname: 'pds.atchan.net', accounts: 214 }, { hostname: 'blacksky.app', accounts: 17 }, { hostname: 'eurosky.social', accounts: 13 }],
        moves: [
          { from: 'atchan.net', to: 'pds.atchan.net', accounts: 214 },
          { from: 'bluesky', to: 'blacksky.app', accounts: 17 },
          { from: 'bluesky', to: 'eurosky.social', accounts: 12 },
          { from: 'blacksky.app', to: 'eurosky.social', accounts: 1 },
          { from: 'eurosky.social', to: 'bluesky', accounts: 1 },
        ],
      }),
      // a day from before the station kept the pairs goes by its destinations
      day('2026-11-15', { destinations: [{ hostname: 'eurosky.social', accounts: 6 }] }),
    ];
    expect(outOfBlueskyTo(week)).toEqual([{ hostname: 'eurosky.social', accounts: 18 }, { hostname: 'blacksky.app', accounts: 17 }]);
    // what's listed never adds up to more than moved out
    const listed = outOfBlueskyTo(week).reduce((n, x) => n + x.accounts, 0);
    expect(listed).toBeLessThanOrEqual(week.reduce((n, x) => n + x.movedOut, 0));
  });

  it('says usual the way the almanac does', () => {
    expect(USUAL_EDGES).toEqual(almanacPage.USUAL_EDGES);
    for (const v of [0, 999, 1_400_000, 11_428_979, 2.3e9]) expect(bigNumber(v)).toBe(almanacPage.bigNumber(v));
    for (const r of [0.5, 0.97, 1, 1.2, 2.4]) {
      expect(changeText(r)).toBe(almanacPage.changeText(r));
      expect(gaugeAt(r)).toBe(almanacPage.gaugeAt(r));
    }
    for (const creates of [700_000, 950_000, 1_000_000, 1_100_000, 1_300_000]) {
      const normal = { ...NORMAL, now: { ...SUMS, creates } };
      const page = almanacPage.usualText(normal, NOW, 'UTC');
      const card = usualOf(normal)!;
      expect(card.ratio).toBe(page.ratio);
      expect(page.headline.startsWith(card.how), page.headline).toBe(true);
    }
  });

  it('waits for usual like the page does', () => {
    expect(usualOf(undefined)).toBeNull();
    expect(usualOf({ ...NORMAL, days: { ...SUMS, windows: 0 }, weeks: { ...SUMS, windows: 0 } })).toBeNull();
    expect(usualOf({ ...NORMAL, now: { ...SUMS, seconds: 600 } })).toBeNull();
    expect(usualOf({ ...NORMAL, weeks: { ...SUMS, windows: 0 } })!.when).toBe('for this time of day');
    expect(usualOf(NORMAL)!.when).toBe('for this time of the week');
  });

  it('puts the number first on the usual chip, unless there is nothing to say', () => {
    const at = (creates: number) => usualChip(usualOf({ ...NORMAL, now: { ...SUMS, creates } })!);
    expect(at(1_250_000)).toBe('+25% busier than usual');
    expect(at(2_000_000)).toBe('+100% busier than usual');
    expect(at(700_000)).toBe('−30% quieter than usual');
    expect(at(1_010_000)).toBe('about as busy as usual');
  });

  it('dates the card in utc', () => {
    expect(stamp(NOW)).toBe('wed 21 oct, 12:11 utc');
  });

  it('gives the trend chart a round top above the busiest hour', () => {
    expect(chartTop(465)).toBe(600);
    expect(chartTop(80)).toBe(100);
    expect(chartTop(1250)).toBe(1500);
  });
});

describe('og weather: the cards', () => {
  it('knows its cards, and the default is one of them', () => {
    expect(CARDS).toEqual(['forecast', 'trend', 'mix', 'today', 'hosts', 'migration']);
    expect(isCard(DEFAULT_CARD)).toBe(true);
    expect(isCard('nope')).toBe(false);
    expect(isCard(null)).toBe(false);
    expect(isCard('toString')).toBe(false);
  });

  it.each(CARDS)('%s draws a 1200x630 png from the weather', async (name) => {
    const { card, quiet } = await cardFor(name, data());
    expect(quiet).toBe(false);
    const png = await renderPng(card);
    expect(pngSize(png)).toEqual({ width: 1200, height: 630 });
    expect(png.length).toBeLessThan(900_000);
  });

  it('shows the numbers it was given', async () => {
    const art = await cardArt();
    // the measured comparison, not the condition's stock "a quiet spell" beside a busier-than-usual hour
    const forecast = texts(drawCard('forecast', data(), art));
    expect(forecast).toEqual(expect.arrayContaining(['362', 'rec/sec', 'new records a second, right now', 'a light breeze.', '+25% busier than usual', 'atpota.to/weather']));
    expect(forecast.join(' ')).not.toContain('a quiet spell');
    // without a usual yet, the condition's own words
    expect(texts(drawCard('forecast', data({ almanac: null }), art))).toEqual(expect.arrayContaining(['a light breeze.', 'a quiet spell']));
    expect(texts(drawCard('mix', data(), art))).toEqual(expect.arrayContaining(['1.9', 'low', '0.53% of active accounts wrote with other apps', 'rocksky.app', '16,836']));
    expect(texts(drawCard('today', data(), art))).toEqual(expect.arrayContaining([
      'the last hour', 'much busier than usual', '+25%', 'today in numbers', '212', '446', 'new records', '11.4 million', 'from other apps',
    ]));
    expect(texts(drawCard('trend', data(), art))).toEqual(expect.arrayContaining(['busiest hour 450', '362']));
  });

  it("leads the default card with the last hour's active accounts, as the page's header does, and records a second without them", async () => {
    const art = await cardArt();
    const crowd = (active: number, seconds: number) => ({ seconds, active, bluesky: active - 900, elsewhere: 1000, index: 2, share: 0.45, spread: 18 });
    const hour = { accounts: { seconds: 3540, prevSeconds: 3600, total: crowd(224_186, 3540), prev: crowd(221_696, 3600), points: [], apps: [] } } as unknown as NonNullable<CardData['hour']>;
    const words = texts(drawCard('forecast', data({ hour }), art));
    expect(words).toEqual(expect.arrayContaining(['224k', 'accounts', 'active in the last hour', 'a light breeze.', '+25% busier than usual']));
    expect(words).not.toContain('rec/sec');
    // and without the hour's accounts, records a second as before
    expect(texts(drawCard('forecast', data({ hour: null }), art))).toEqual(expect.arrayContaining(['362', 'rec/sec']));
  });

  /** The last 24 hours' accounts, as /api/weather-history?range=day has them, and the last whole hour's against usual. */
  function withAccounts(over: { prevSeconds?: number; usualWindows?: number } = {}): CardData {
    const crowd = (active: number, seconds: number) => ({ seconds, active, bluesky: active - 7000, elsewhere: 7132, index: 2.25, share: 0.51, spread: 19.5 });
    const actives = Array.from({ length: 24 }, (_, i) => Math.round(175_000 + 45_000 * Math.sin(i / 4)));
    const accountPoints = actives.map((active, i) => ({
      t: new Date(NOW - (24 - i) * HOUR).toISOString(),
      // hour 3 was barely heard: its few accounts aren't a quiet hour
      seconds: i === 3 ? 1800 : 3600,
      active: i === 3 ? 40_000 : active,
      bluesky: 0,
      elsewhere: 0,
      index: 2,
      share: 0.5,
      spread: 19,
    }));
    const accounts = {
      seconds: 86_400,
      prevSeconds: over.prevSeconds ?? 86_400,
      total: crowd(1_385_197, 86_400),
      prev: crowd(1_240_125, over.prevSeconds ?? 86_400),
      points: accountPoints,
      apps: [],
    } as unknown as NonNullable<DayHistory['accounts']>;
    const windows = over.usualWindows ?? 2;
    const diversity = {
      hour: '2026-10-21T11:00:00.000Z',
      now: { index: 2, share: 0.5, spread: 19, elsewhere: 1000 },
      days: { windows: 6, index: 2 },
      weeks: { windows: 2, index: 2 },
      accounts: { now: 230_000, days: { windows: 6, active: 190_000 }, weeks: { windows, active: windows ? 200_000 : 0 } },
    };
    const hour = { accounts: { seconds: 3600, prevSeconds: 3600, total: crowd(224_186, 3600), points: [], apps: [] } } as unknown as NonNullable<CardData['hour']>;
    return data({ day: { ...data().day!, accounts }, almanac: { ...data().almanac!, normal: { ...NORMAL, diversity } }, hour });
  }

  it('draws the trend, the almanac and the comparison with usual by accounts when the station counted them', async () => {
    const art = await cardArt();
    const d = withAccounts();
    const busiest = Math.max(...d.day!.accounts!.points.filter((p) => p.seconds === 3600).map((p) => p.active));
    const quietest = Math.min(...d.day!.accounts!.points.filter((p) => p.seconds === 3600).map((p) => p.active));
    expect(accountHoursOf(d.day)).toHaveLength(23);

    const trend = texts(drawCard('trend', d, art));
    expect(trend).toEqual(expect.arrayContaining(['active accounts, hour by hour', '224k', 'accounts', 'active in the last hour', `busiest hour ${compactAccounts(busiest)}`, `quietest ${compactAccounts(quietest)}`, '250k', '125k']));
    expect(trend).not.toContain('quietest 40,000');
    expect(trend).not.toContain('rec/sec');

    const today = texts(drawCard('today', d, art));
    expect(today).toEqual(expect.arrayContaining([
      "today's weather", '11:00 to 12:00 utc', 'busier than usual', '+15%', '230,000 active accounts, against about 200,000 at this time of the week.',
      'the last 24 hours', 'quietest to busiest hour, active accounts', 'active accounts', '1.4 million', 'wrote with other apps', '7,132', 'against the day before', '+12%',
    ]));
    expect(today).not.toContain('new records');
    // the day before heard much less of itself: no comparison, accounts don't scale with time
    expect(texts(drawCard('today', withAccounts({ prevSeconds: 60_000 }), art))).not.toContain('against the day before');
    // no weeks yet: the days before
    expect(usualAccountsOf(withAccounts({ usualWindows: 0 }).almanac!.normal)).toMatchObject({ active: 230_000, usual: 190_000, when: 'for this time of day' });

    // the default card's comparison goes by accounts under its accounts, not by records (+25%)
    expect(texts(drawCard('forecast', d, art))).toEqual(expect.arrayContaining(['224k', 'active in the last hour', '+15% busier than usual']));
    for (const name of ['trend', 'today', 'forecast'] as const) expect(pngSize(await renderPng(drawCard(name, d, art)!)), name).toEqual({ width: 1200, height: 630 });
  });

  it("keeps a point's label inside the chart, so the busiest hour's never runs up into the header", async () => {
    // over its dot when there's room, under it when there isn't; the quietest the other way round
    expect(labelTop(120, 300, true)).toBe(56);
    expect(labelTop(40, 300, true)).toBe(62);
    expect(labelTop(120, 300, false)).toBe(142);
    expect(labelTop(280, 300, false)).toBe(216);
    for (let y = 0; y <= 300; y += 5) for (const above of [true, false]) expect(labelTop(y, 300, above)).toBeGreaterThanOrEqual(0);

    // the day it happened: the latest hour the busiest, at 214k under a top of 250k
    const art = await cardArt();
    const d = withAccounts();
    const whole = d.day!.accounts!.points.filter((p) => p.seconds === 3600);
    const latest = whole.at(-1)!;
    const points = d.day!.accounts!.points.map((p) => (p === latest ? { ...p, active: 214_000 } : { ...p, active: Math.min(p.active, 200_000) }));
    const card = drawCard('trend', { ...d, day: { ...d.day!, accounts: { ...d.day!.accounts!, points } } }, art);
    /** The style of the element whose only child is this text. */
    const styleOf = (node: unknown, text: string): Record<string, unknown> | null => {
      if (Array.isArray(node)) return node.map((n) => styleOf(n, text)).find(Boolean) ?? null;
      if (!node || typeof node !== 'object' || !('props' in node)) return null;
      const { style, children } = (node as { props: { style?: Record<string, unknown>; children?: unknown } }).props;
      const only = Array.isArray(children) && children.length === 1 ? children[0] : children;
      return only === text ? (style ?? null) : styleOf(children, text);
    };
    expect(texts(card)).toContain('busiest hour 214k');
    const style = styleOf(card, 'busiest hour 214k');
    expect(style).not.toBeNull();
    // its dot is 51px down a 300px chart: over it would be 13px above the chart's top, where the header is
    expect(style!.top as number).toBeGreaterThanOrEqual(0);
  });

  it('gives the accounts chart a round top above the busiest hour', () => {
    expect(accountsTop(219_921)).toBe(250_000);
    expect(accountsTop(9_000)).toBe(10_000);
    expect(accountsTop(0)).toBeGreaterThan(0);
  });

  it('keeps the default card to a glance: one number, the condition, how it compares, where to look', async () => {
    const art = await cardArt();
    const crowd = (active: number) => ({ seconds: 3600, active, bluesky: active - 900, elsewhere: 1000, index: 2, share: 0.45, spread: 18 });
    const hour = { accounts: { seconds: 3600, prevSeconds: 3600, total: crowd(224_186), prev: crowd(200_000), points: [], apps: [] } } as unknown as NonNullable<CardData['hour']>;
    const withHosts = data({ hour, now: fromStation({ ...STATION, hosts: HOSTS }) });
    const words = texts(drawCard('forecast', withHosts, art));
    expect(words).toEqual(['the atmosphere weather report', '224k', 'accounts', 'active in the last hour', 'a light breeze.', '+25% busier than usual', 'atpota.to/weather', stamp(NOW)]);
  });

  it('never gives Poe the frowning face, on any card or in any weather', async () => {
    expect(Object.values(CONDITION_FACE)).not.toContain('scawy');
    expect(CONDITION_FACE.stormy).toBe('wow');
    const frown = readFileSync(`${root}src/assets/mascot/potato-scawy.svg`, 'utf8');
    const frownUri = `data:image/svg+xml;base64,${Buffer.from(frown).toString('base64')}`;
    const art = await cardArt();
    expect(() => art.mascot('scawy' as never)).not.toThrow();
    expect(art.mascot('scawy' as never)).toBeUndefined();
    /** Every picture's src in an element tree. */
    const srcs = (node: unknown): string[] =>
      Array.isArray(node) ? node.flatMap(srcs) : node && typeof node === 'object' && 'props' in node ? [(node as { props: { src?: string } }).props.src ?? '', ...srcs((node as { props: { children?: unknown } }).props.children)] : [];
    for (const perSecond of [10, 320, 420, 520, 12345]) {
      const d = data({ now: fromStation({ ...STATION, records: { ...STATION.records, perSecond } }) });
      for (const name of CARDS) expect(srcs(drawCard(name, d, art)), `${name} at ${perSecond}`).not.toContain(frownUri);
    }
  });

  it('shows where the atmosphere lives, from the station\'s census', async () => {
    const art = await cardArt();
    const withHosts = data({ now: fromStation({ ...STATION, hosts: HOSTS }) });
    const words = texts(drawCard('hosts', withHosts, art));
    expect(words).toEqual(expect.arrayContaining([
      "accounts living off bluesky's servers", '1.51%', 'on 1,799 independent pds hosts, of 1,888 active',
      'the biggest independent hosts', 'pds.wsocial.network', '50,662', 'atpota.to/weather/hosts',
    ]));
    expect(words.join(' ')).toMatch(/hosting diversity 7\.4 · early days/);
    expect(livingOf(withHosts)!.level).toBe('early days');
  });

  it("shows the hosts from the day's last census, and who grew, when the station's isn't in", async () => {
    const art = await cardArt();
    const words = texts(drawCard('hosts', data({ now: null }), art));
    expect(words).toEqual(expect.arrayContaining(['1.51%', 'growing fastest', 'people signing up or moving in, the last 24 hours', 'eurosky.social', '+98']));
    expect(words).not.toContain('goodmkt.id');
    // nobody grew: the share has the card to itself
    const still = data({ now: null });
    still.day!.hosts!.growing = [];
    expect(texts(drawCard('hosts', still, art))).not.toContain('growing fastest');
    // no census at all
    expect(drawCard('hosts', data({ now: null, day: { points: points() } }), art)).toBeNull();
  });

  it('shows the migration winds over the last week, day by day, and where they went', async () => {
    const art = await cardArt();
    const words = texts(drawCard('migration', data(), art));
    // the last seven days: 30 a day for five, then 32 and today's 65 so far, each day's number on its bar
    expect(words).toEqual(expect.arrayContaining([
      '247', 'moved out of bluesky', 'the last 7 days', '6 moved back in · 38 host to host', '30', '32', '65',
      'where they moved to', 'out of bluesky, the last 7 days', 'eurosky.social', '73 movers', 'blacksky.app', '6 movers', 'today', 'thu', 'atpota.to/weather/migration',
    ]));
    // sign-ups are the page's business, not the movers' card
    expect(words.join(' ')).not.toContain('started on an independent host');
    expect(words.join(' ')).not.toContain('999');
    // just today, so far: no week to chart
    const one = data();
    one.day!.hosts!.identities = one.day!.hosts!.identities.slice(-1);
    expect(texts(drawCard('migration', one, art))).toEqual(expect.arrayContaining(['65', 'today so far']));
    // nobody went anywhere we know of: the moves have the card to themselves
    const nowhere = data();
    nowhere.day!.hosts!.identities = nowhere.day!.hosts!.identities.map((x) => ({ ...x, destinations: [] }));
    expect(texts(drawCard('migration', nowhere, art))).not.toContain('where they moved to');
    expect(drawCard('migration', data({ day: { points: points() } }), art)).toBeNull();
  });

  it("stands Poe on the home page's meadow for the season, never on its own colour", () => {
    expect(['2026-01-05', '2026-04-05', '2026-07-05', '2026-10-21', '2026-12-31'].map((d) => seasonOf(Date.parse(`${d}T12:00:00Z`))))
      .toEqual(['winter', 'spring', 'summer', 'autumn', 'winter']);
    expect(hillSvg('autumn', 386, 70)).toContain('fill="#D2C67C"');
    expect(hillSvg('spring', 386, 70)).toContain('fill="#C3E6A0"');
    expect(hillSvg('summer', 386, 70)).toContain('fill="#ADD884"');
    expect(hillSvg('winter', 386, 70)).toContain('fill="#F3F7FA"');
    expect(hillSvg('winter', 386, 70)).not.toContain('stroke-linecap'); // no grass in the snow
    for (const season of ['spring', 'summer', 'autumn', 'winter'] as const) {
      expect(hillSvg(season, 386, 70)).not.toMatch(/#A58650/i); // Poe's own outline brown
    }
  });

  it('counts new apps no further than the almanac lists them', async () => {
    const art = await cardArt();
    const listing = (n: number) => data({ almanac: { ...data().almanac!, newApps: { ...data().almanac!.newApps!, apps: Array.from({ length: n }, (_, i) => ({
      domain: `app${i}.example`, firstSeen: '2026-10-21T11:50:00.000Z', creates: 10, collections: [],
    })) } } });
    expect(texts(drawCard('today', listing(3), art))).toEqual(expect.arrayContaining(['new apps, last 24 hours', '3']));
    // the almanac stops at 20, so 20 means "at least 20"
    expect(texts(drawCard('today', listing(20), art))).toEqual(expect.arrayContaining(['20+']));
  });

  it('gives way to the quiet card when its numbers are missing', async () => {
    expect((await cardFor('hosts', data({ now: null, day: null }))).quiet).toBe(true);
    for (const name of CARDS) expect((await cardFor(name, EMPTY)).quiet, name).toBe(true);
    const quiet = await renderPng((await cardFor('forecast', EMPTY)).card);
    expect(pngSize(quiet)).toEqual({ width: 1200, height: 630 });
    expect(texts(drawQuiet(EMPTY, await cardArt())).join(' ')).not.toMatch(/\d/);
  });

  it('draws what it can from what came', async () => {
    const art = await cardArt();
    // no station: the forecast reads the newest hour, and says so
    const noStation = data({ now: null });
    expect(texts(drawCard('forecast', noStation, art))).toEqual(expect.arrayContaining(['new records a second, the last hour', '+25% busier than usual']));
    expect(texts(drawCard('forecast', data({ now: null, almanac: null }), art))).toEqual(expect.arrayContaining(['new records a second, the last hour']));
    // an hour too old to be "now" is no forecast
    expect(drawCard('forecast', data({ now: null, at: NOW + 3 * HOUR }), art)).toBeNull();
    // too few hours for a chart
    expect(drawCard('trend', data({ day: { points: points(4) } }), art)).toBeNull();
    // no usual yet: today's range still stands
    expect(texts(drawCard('today', data({ almanac: { ...data().almanac, normal: undefined } }), art))).toEqual(
      expect.arrayContaining(['still learning what usual looks like', '212']),
    );
    // nothing for the right-hand panel: the last hour has the card to itself
    expect(texts(drawCard('today', data({ almanac: { ...data().almanac, today: undefined, newApps: undefined } }), art))).not.toContain('today in numbers');
    // the apps of the last minute when the day's aren't in
    expect(texts(drawCard('mix', data({ day: null }), art))).toEqual(expect.arrayContaining(['grain.social', 'new records, the last minute']));
  });

  it("lists the apps by the accounts that wrote them, so one account's bulk import doesn't top it", async () => {
    const art = await cardArt();
    // nov 30 2026: mapdok.com wrote 2.5 million records (a places dataset, imported) from 3 accounts
    const byRecords = [
      { domain: 'mapdok.com', creates: 2_465_589, prevCreates: 0, collections: [], accounts: 3 },
      { domain: 'teal.fm', creates: 208_659, prevCreates: 0, collections: [], accounts: 252 },
      { domain: 'standard.site', creates: 22_724, prevCreates: 0, collections: [], accounts: 2060 },
    ];
    const app = (domain: string, active: number) => ({ domain, active, prevActive: 0, collections: [] });
    const accounts = { apps: [app('sprk.so', 2242), app('standard.site', 2060), app('puzzmo.com', 479), app('teal.fm', 252), app('mapdok.com', 3)] } as unknown as NonNullable<DayHistory['accounts']>;
    const d = data({ day: { ...data().day!, apps: byRecords, accounts } });
    expect(busiestOf(d)?.what).toBe('active accounts, the last 24 hours');
    const words = texts(drawCard('mix', d, art));
    expect(words).toEqual(expect.arrayContaining(['busiest elsewhere', 'active accounts, the last 24 hours', 'sprk.so', '2,242', 'standard.site', '2,060', 'puzzmo.com']));
    expect(words).not.toContain('new records, the last 24 hours');
    expect(words).not.toContain('2.5 million');
    // fifth of five: on the list, but at the bottom with a bar the size of its 3 accounts
    expect(words.indexOf('mapdok.com')).toBeGreaterThan(words.indexOf('teal.fm'));

    // an app the post is about leads with its accounts, and one the day's records missed is still found by them
    expect(texts(drawCard('mix', { ...d, focus: 'standard.site' }, art))).toEqual(expect.arrayContaining(['standard.site', '2,060 accounts · 22,724 new records']));
    expect(texts(drawCard('mix', { ...d, focus: 'puzzmo.com' }, art))).toEqual(expect.arrayContaining(['puzzmo.com', '479 accounts']));
    expect(focusOf({ ...d, focus: 'puzzmo.com' })).toEqual({ domain: 'puzzmo.com', accounts: 479, records: null, firstSeen: null });

    // no day's accounts: the last minute's, then records, and the card says which
    const minute = fromStation({ ...STATION, accounts: { ...STATION.accounts, apps: [{ domain: 'sprk.so', accounts: 9, collections: [] }] } }) as Reading;
    expect(busiestOf(data({ now: minute }))).toEqual({ apps: [{ domain: 'sprk.so', n: 9 }], what: 'active accounts, the last minute' });
    expect(busiestOf(data())?.what).toBe('new records, the last 24 hours');
    expect(busiestOf(EMPTY)).toBeNull();
  });

  it("draws other people's names as shapes, never markup, and long ones don't break it", async () => {
    const hostile = '</svg><script>alert(1)</script>&amp;"';
    const long = `${'a'.repeat(63)}.${'b'.repeat(63)}`;
    const d = data();
    d.day!.apps = [{ domain: hostile, creates: 99, prevCreates: 0, collections: [] }, { domain: long, creates: 98, prevCreates: 0, collections: [] }, ...d.day!.apps!];
    const card = drawCard('mix', d, await cardArt())!;
    const svg = await renderSvg(card);
    expect(svg).not.toContain('<script');
    expect(svg).not.toContain('alert(1)');
    expect(pngSize(await renderPng(card))).toEqual({ width: 1200, height: 630 });
  });

  it('a stormy, very mixed sky still fits', async () => {
    const stormy = data({ now: fromStation({ ...STATION, records: { perSecond: 12345.6, bluesky: 12000, elsewhere: 345.6 }, diversity: { ...STATION.diversity, share: 30, spread: 80 } }) as Reading });
    for (const name of CARDS) expect(pngSize(await renderPng((await cardFor(name, stormy)).card)), name).toEqual({ width: 1200, height: 630 });
  });
});

describe('og weather: reading the weather', () => {
  /** The station and a scripted Supabase. */
  function network(opts: { station?: unknown; supabase?: Record<string, unknown>; hang?: boolean } = {}) {
    const asked: string[] = [];
    const fetch = (async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      asked.push(url);
      if (opts.hang) return new Promise<Response>(() => {});
      if (url.startsWith('https://hook.atpota.to/')) return opts.station ? Response.json(opts.station) : new Response('down', { status: 503 });
      const name = /\/rpc\/([a-z_]+)$/.exec(url)?.[1] ?? /\/rest\/v1\/([a-z_]+)\?/.exec(url)?.[1] ?? '';
      const answer = opts.supabase?.[name];
      return answer !== undefined ? Response.json(answer) : new Response('nope', { status: 500 });
    }) as typeof globalThis.fetch;
    return { fetch, asked };
  }

  const quiet = () => undefined;

  it('reads the station only with its secret, and never samples Jetstream', async () => {
    const net = network({ station: STATION });
    const without = await readCardData({ fetch: net.fetch, env: () => ({}), now: () => NOW, log: quiet });
    expect(without.now).toBeNull();
    expect(net.asked.some((u) => u.startsWith('https://hook.atpota.to/'))).toBe(false);
    const withSecret = await readCardData({ fetch: net.fetch, env: () => ({ ATMOSPHERE_STATION_SECRET: 's' }), now: () => NOW, log: quiet });
    expect(withSecret.now?.records.perSecond).toBe(362);
    expect(withSecret.at).toBe(NOW);
  });

  it('reads the day and the almanac through their own handlers', async () => {
    const hour = { hour: '2026-10-21T11:00:00+00:00', seconds_covered: 3600, creates: 1_300_000, bluesky: 1_290_000, elsewhere: 10_000, posts: 1, likes: 1, reposts: 1, follows: 1, updates: 1, deletes: 1, identity: 1, account: 1 };
    const net = network({ supabase: { atmosphere_hour: [hour, { ...hour, hour: 'garbage' }], atmosphere_normal: { historyStart: null, now: SUMS, days: { ...SUMS, windows: 1 }, weeks: { ...SUMS, windows: 0 } } } });
    const d = await readCardData({ fetch: net.fetch, env: () => ({}), now: () => NOW, log: quiet });
    expect(d.day?.points).toHaveLength(1);
    expect(d.almanac?.normal?.days.windows).toBe(1);
    expect(d.almanac?.today).toBeUndefined();
    expect(net.asked.some((u) => u.includes('/rpc/atmosphere_today') )).toBe(true);
  });

  it('gives up on what takes too long', async () => {
    const started = Date.now();
    const d = await readCardData({ fetch: network({ hang: true }).fetch, env: () => ({ ATMOSPHERE_STATION_SECRET: 's' }), now: () => NOW, log: quiet, readMs: 50 });
    expect(d).toEqual(EMPTY);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe('og weather: the function', () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const get = (h: ReturnType<typeof createOgWeatherHandlers>, q = '', method = 'GET') => h.GET(new Request(`https://atpota.to/api/og-weather${q}`, { method }));

  it('answers a png of the card asked for, cached five minutes', async () => {
    const drawn: string[] = [];
    const h = createOgWeatherHandlers({ read: async () => data(), render: async (card) => (drawn.push(texts(card).join(' ')), PNG), log: () => undefined });
    const res = await get(h, '?card=mix');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('cache-control')).toBe(CACHE_OK);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
    expect(drawn[0]).toContain('who else is in the sky');
  });

  it("puts the app a post is about on the mix card, only when the station heard it", async () => {
    // a new app's moment, as the droplet asks for it (mentions/src/weather-posts.js freshCardUrl)
    const fresh = { domain: 'songnario.app', firstSeen: '2026-10-21T11:50:00.000Z', creates: 1500, collections: ['app.songnario.pack'], accounts: 60 };
    const withNew = () => data({ almanac: { ...data().almanac!, newApps: { ...data().almanac!.newApps!, apps: [fresh] } } });
    const drawn: string[][] = [];
    const h = createOgWeatherHandlers({ read: async () => withNew(), render: async (card) => (drawn.push(texts(card)), PNG), log: () => undefined });
    await get(h, '?card=mix&app=songnario.app');
    expect(drawn[0]).toEqual(expect.arrayContaining(['songnario.app', 'new · first heard 11:50 utc', '60 accounts · 1,500 new records', 'busiest elsewhere']));
    // one of the day's apps, with three of the busiest under it and never itself again
    await get(h, '?card=mix&app=teal.fm');
    expect(drawn[1]).toEqual(expect.arrayContaining(['teal.fm', 'the last 24 hours', '15,527 new records', 'new records, the last 24 hours', 'rocksky.app', 'standard.site']));
    expect(drawn[1].filter((x) => x === 'teal.fm')).toHaveLength(1);
    // an app the station didn't hear, or no domain at all, draws the card as it always is
    await get(h, '?card=mix&app=never-heard.example');
    await get(h, `?card=mix&app=${encodeURIComponent('<b>hi</b>')}`);
    await get(h, '?card=mix');
    expect(drawn[2]).toEqual(drawn[4]);
    expect(drawn[3]).toEqual(drawn[4]);
    expect(drawn[4]).not.toContain('never-heard.example');
    // an app new since yesterday says so
    const late = { ...fresh, firstSeen: '2026-10-20T18:04:00.000Z' };
    const card = drawCard('mix', { ...withNew(), almanac: { ...withNew().almanac!, newApps: { ...withNew().almanac!.newApps!, apps: [late] } }, focus: 'songnario.app' }, await cardArt());
    expect(texts(card)).toContain('new · first heard 18:04 utc yesterday');
  });

  it('draws the default card for no card or one it does not know', async () => {
    const drawn: string[] = [];
    const h = createOgWeatherHandlers({ read: async () => data(), render: async (card) => (drawn.push(texts(card).join(' ')), PNG), log: () => undefined });
    await get(h);
    await get(h, '?card=__proto__');
    expect(drawn).toHaveLength(2);
    expect(drawn[0]).toBe(drawn[1]);
    expect(drawn[0]).toContain('the atmosphere weather report');
  });

  it('answers the quiet card, cached a minute, when the weather cannot be read', async () => {
    const h = createOgWeatherHandlers({ read: async () => { throw new Error('down'); }, render: async () => PNG, log: () => undefined });
    const res = await get(h, '?card=trend');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe(CACHE_QUIET);
  });

  it('falls back to the quiet card when a card fails to draw, and to the site card when that fails too', async () => {
    let calls = 0;
    const once = createOgWeatherHandlers({ read: async () => data(), render: async () => { if (calls++ === 0) throw new Error('boom'); return PNG; }, log: () => undefined });
    const res = await get(once);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe(CACHE_QUIET);
    const never = createOgWeatherHandlers({ read: async () => data(), render: async () => { throw new Error('boom'); }, log: () => undefined });
    const broken = await get(never);
    expect(broken.status).toBe(302);
    expect(broken.headers.get('location')).toBe(FALLBACK_IMAGE);
  });

  it('answers HEAD without drawing, and 405 to everything else', async () => {
    let drew = false;
    const h = createOgWeatherHandlers({ read: async () => data(), render: async () => ((drew = true), PNG), log: () => undefined });
    const head = await h.HEAD(new Request('https://atpota.to/api/og-weather', { method: 'HEAD' }));
    expect(head.status).toBe(200);
    expect(head.headers.get('content-type')).toBe('image/png');
    expect(head.headers.get('cache-control')).toBe('no-store');
    expect(await head.text()).toBe('');
    expect(drew).toBe(false);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const) {
      const res = await api[method](new Request('https://atpota.to/api/og-weather', { method }));
      expect(res.status, method).toBe(405);
      expect(res.headers.get('allow')).toBe('GET, HEAD');
    }
  });
});

describe('og weather: wiring', () => {
  const vercel = JSON.parse(read('vercel.json')) as {
    functions: Record<string, { includeFiles?: string }>;
    rewrites: Array<{ source: string; destination: string }>;
  };

  it('serves /og/weather.png from the function, in dev too, with nothing static in its way', () => {
    expect(vercel.rewrites).toContainEqual({ source: '/og/weather.png', destination: '/api/og-weather' });
    expect(applyRewrites(readApiRewrites(`${root}vercel.json`), '/og/weather.png', '?card=trend')).toBe('/api/og-weather?card=trend');
    expect(existsSync(`${root}public/og/weather.png`)).toBe(false);
    expect(read('scripts/og-cards.ts')).not.toMatch(/name: 'weather'/);
  });

  it("ships the function's files with it, and its own settings come before api/*.ts", () => {
    const keys = Object.keys(vercel.functions);
    expect(keys.indexOf('api/og-weather.ts')).toBeLessThan(keys.indexOf('api/*.ts'));
    const include = vercel.functions['api/og-weather.ts']!.includeFiles!;
    for (const file of [
      'server/og-fonts/signika-latin-700-normal.woff',
      'src/assets/wordmark.svg',
      'src/assets/mascot/potato-sleepy.svg',
      'node_modules/@resvg/resvg-wasm/index_bg.wasm',
    ]) {
      expect(existsSync(`${root}${file}`), file).toBe(true);
      const dir = file.slice(0, file.lastIndexOf('/'));
      expect(include.includes(file) || include.includes(`${dir}/**`) || include.includes(`${dir}/*.${file.split('.').pop()}`), file).toBe(true);
    }
    expect(existsSync(`${root}server/og-fonts/OFL.txt`)).toBe(true);
  });

  it('is the og:image of /weather', () => {
    const html = read('weather/index.html');
    const og = (name: string) => html.match(new RegExp(`<meta property="og:${name}" content="([^"]*)">`))?.[1];
    expect(og('image')).toBe('https://atpota.to/og/weather.png');
    expect([og('image:width'), og('image:height'), og('image:type')]).toEqual(['1200', '630', 'image/png']);
    expect(og('image:alt')).toBeTruthy();
  });
});
