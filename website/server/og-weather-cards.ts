/**
 * The weather report's Open Graph cards (server/og-weather.ts draws them): four ways to show
 * the sky on a 1200x630 card, from the same numbers /weather shows, and a quiet card for when
 * there are no numbers to show.
 *
 *   forecast  the report's header as a card, kept to a glance: active accounts over the last
 *             hour (else new records a second), the condition and how it compares with usual
 *             (by accounts, else records), a sky that clouds over with the diversity index,
 *             and Poe on its hill
 *   trend     the last 24 hours of active accounts hour by hour as a chart (else new records
 *             a second), with the busiest and quietest hours marked
 *   mix       who else is in the sky: the diversity index on its scale, and the apps outside
 *             Bluesky with the most active accounts over the last 24 hours (busiestOf); with
 *             `app`, that app on its own above them (a new one, or one of the day's), so a
 *             post about one app shows it
 *   today     the almanac: the last hour against usual on the barometer (active accounts in
 *             the last whole hour, else records a second), and the last 24 hours' accounts
 *             (else today's records since midnight)
 *
 * Accounts first, records when the station's accounts didn't come: an account is somebody
 * (or some bot) about, where a million records can be one account's import.
 *   hosts     where the atmosphere lives: the share of accounts on independent pds hosts,
 *             the hosting diversity on its scale, and the biggest independent hosts
 *   migration accounts moving house: out of bluesky over the last week, day by day, back in
 *             and host to host, and where the ones out of bluesky went
 *
 * A card is read at the size a feed shows it, so each says one thing big and a few things
 * small: no chips beyond the masthead's, no sentence longer than a line or two.
 *
 * Each card is a satori element tree, built here from plain objects (no React). A card that
 * can't be drawn from what was read (its numbers didn't come) is null, and the caller draws
 * the quiet card. Words follow the page (src/scripts/weather.ts, weather-almanac.ts,
 * weather-hosts.ts); tests/og-weather.test.ts checks the copies against it. App names and
 * hostnames are other people's text: they arrive checked (DOMAIN_RE, HOSTNAME_RE) and only
 * ever become text, which satori draws as paths.
 *
 * Each of the report's pages (/weather/<topic>, src/scripts/weather-topics.ts) names one of
 * these as its og:image.
 */

import { conditionFor, diversityLevel, hostingLevel, type Condition, type DiversityLevel, type HostingLevel, type Reading } from './atmosphere.js';
import { ACCOUNTS_HEARD, NEW_APPS, type NewApps, type Normal, type Today } from './weather-almanac.js';
import type { Accounts } from './weather-accounts.js';
import type { App as HistoryApp, Point } from './weather-history.js';
import { BLUESKY, type HostHistory, type IdentityDay } from './weather-hosts.js';

export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 630;

export const CARDS = ['forecast', 'trend', 'mix', 'today', 'hosts', 'migration'] as const;
export type CardName = (typeof CARDS)[number];
/** The card /og/weather.png draws without ?card=. */
export const DEFAULT_CARD: CardName = 'forecast';

export function isCard(name: string | null): name is CardName {
  return name !== null && (CARDS as readonly string[]).includes(name);
}

// ---------- what a card is drawn from ----------

/** /api/weather-history?range=day, as its handler answers it. */
export interface DayHistory {
  points: Point[];
  apps?: HistoryApp[];
  accounts?: Accounts;
  /** The pds hosts over the day, and the plc directory's last week or so (server/weather-hosts.ts). */
  hosts?: HostHistory | null;
}

/** /api/weather-almanac?tz=UTC, as its handler answers it. */
export interface AlmanacData {
  today?: Today;
  normal?: Normal;
  newApps?: NewApps;
}

export interface CardData {
  /** When the card is drawn (ms). */
  at: number;
  /** The weather station's last 60 seconds. */
  now: Reading | null;
  day: DayHistory | null;
  almanac: AlmanacData | null;
  /** The last hour's accounts (/api/weather-history?range=hour), for the default card's headline, as the page's header has it. */
  hour?: HourHistory | null;
  /**
   * The app a post is about (`?app=`, a domain), for the mix card to show on its own. Drawn
   * only if the station heard it over the last 24 hours (focusOf), so the address can't
   * put a name of its own on an atpota.to card.
   */
  focus?: string | null;
}

export interface HourHistory {
  accounts?: Accounts;
}

/** The faces a card may give Poe. Never the frowning one (scawy): a card is shared, and Poe on it should look glad to see you. */
export type MascotFace = 'happy' | 'sleepy' | 'wow' | 'kawaii' | 'wink';

/** The pictures the cards use, as data: URIs (server/og-weather.ts reads them from src/assets). */
export interface Art {
  /** The atpotato wordmark, in a colour. */
  wordmark(color: string): string;
  mascot(face: MascotFace): string;
}

// ---------- the page's words (src/scripts/weather.ts, weather-almanac.ts) ----------

export const CONDITION_TEXT: Record<Condition, string> = {
  calm: 'calm. a quiet moment in the atmosphere',
  light: 'a light breeze. a quiet spell',
  breezy: 'breezy. a usual day in the atmosphere',
  gusty: 'gusty. lots going on out there',
  stormy: 'stormy. somebody said something',
};

export const LEVEL_TEXT: Record<DiversityLevel, string> = {
  low: 'mostly bluesky out there',
  moderate: 'a good mix of apps in the air',
  high: 'lots of other apps about',
  'very high': 'the atmosphere is really mixing it up',
  extreme: 'bluesky is barely the weather today',
};

/** Where each diversity level starts (weather.ts DIVERSITY_SCALE). */
export const DIVERSITY_SCALE: ReadonlyArray<readonly [DiversityLevel, number]> = [
  ['low', 0],
  ['moderate', 3],
  ['high', 6],
  ['very high', 8],
  ['extreme', 11],
];
/** Where the scale's last band ends on the card. */
const SCALE_TOP = 14;

/** Where each hosting diversity level starts (weather.ts HOSTING_SCALE), and the top of its logarithmic scale. */
export const HOSTING_SCALE: ReadonlyArray<readonly [HostingLevel, number]> = [
  ['early days', 0],
  ['taking root', 10],
  ['spreading', 25],
  ['well spread', 75],
  ['flourishing', 200],
];
export const HOSTING_SCALE_MAX = 500;

export const HOSTING_TEXT: Record<HostingLevel, string> = {
  'early days': "nearly every account still lives on bluesky's own servers",
  'taking root': 'independent hosts are finding their feet',
  spreading: 'a real share of the network lives elsewhere, across many hosts',
  'well spread': 'lots of accounts live off bluesky, spread wide',
  flourishing: 'the network lives all over the place',
};

/** Where an index sits on the hosting scale, 0 to 1 (weather.ts hostingPosition). */
export const hostingPosition = (index: number): number => Math.log1p(Math.min(Math.max(index, 0), HOSTING_SCALE_MAX)) / Math.log1p(HOSTING_SCALE_MAX);

/** Where "much quieter" ... "much busier" than usual meet (weather-almanac.ts USUAL_EDGES). */
export const USUAL_EDGES = [0.8, 0.93, 1.08, 1.25] as const;

/** Clouds in the sky for a diversity index (weather-sky.ts cloudCount). */
export const MAX_CLOUDS = 8;
export function cloudCount(index: number): number {
  if (!(index > 0)) return 0;
  return Math.max(1, Math.round(MAX_CLOUDS * Math.sqrt(Math.min(index, 11) / 11)));
}

/** "1.6 million", "171,986" (weather-almanac.ts bigNumber). */
export function bigNumber(v: number): string {
  if (v >= 1e9) return `${(v / 1e9).toFixed(1)} billion`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)} million`;
  return Math.round(v).toLocaleString('en-US');
}

/** "+18%", "−7%", "±0%" (weather-almanac.ts changeText). */
export function changeText(ratio: number): string {
  const pct = Math.round((ratio - 1) * 100);
  return pct > 0 ? `+${pct}%` : pct < 0 ? `−${-pct}%` : '±0%';
}

/** The diversity index as the page writes it (weather.ts formatIndex). */
export function formatIndex(index: number): string {
  return index < 1 ? index.toFixed(2) : index < 10 ? index.toFixed(1) : String(Math.round(index));
}

const int = (n: number) => Math.round(n).toLocaleString('en-US');

// ---------- what the numbers say ----------

export interface Usual {
  /** The last hour's records a second over usual's. */
  ratio: number;
  /** "busier than usual" */
  how: string;
  /** "for this time of the week" */
  when: string;
  rate: number;
  usual: number;
}

/** How a ratio to usual reads (weather-almanac.ts usualText): "much busier than usual" ... "much quieter than usual". */
export function howUsual(ratio: number): string {
  const [muchQuieter, quieter, busier, muchBusier] = USUAL_EDGES;
  return ratio >= muchBusier
    ? 'much busier than usual'
    : ratio >= busier
      ? 'busier than usual'
      : ratio <= muchQuieter
        ? 'much quieter than usual'
        : ratio <= quieter
          ? 'quieter than usual'
          : 'about as busy as usual';
}

/**
 * The last hour against usual (weather-almanac.ts usualText), without a time zone: a card is
 * for everyone, so "for this time of the week" rather than "for a tuesday afternoon". Null
 * while the station is still learning what usual looks like.
 */
export function usualOf(normal: Normal | undefined): Usual | null {
  if (!normal) return null;
  const basis = normal.weeks.windows > 0 ? 'weeks' : normal.days.windows > 0 ? 'days' : null;
  if (!basis || normal.now.seconds < 1800) return null;
  const base = normal[basis];
  if (!(base.seconds > 0)) return null;
  const rate = normal.now.creates / normal.now.seconds;
  const usual = base.creates / base.seconds;
  const ratio = usual > 0 ? rate / usual : 1;
  return { ratio, how: howUsual(ratio), when: basis === 'weeks' ? 'for this time of the week' : 'for this time of day', rate, usual };
}

export interface UsualAccounts {
  /** The last whole hour's active accounts over usual's. */
  ratio: number;
  how: string;
  when: string;
  /** The start of that hour. */
  hour: string;
  active: number;
  usual: number;
}

/**
 * The last whole hour's active accounts against the same hour on the days or weeks before
 * (weather-almanac.ts readDiversity), the same way usualOf goes by records: the weeks when
 * there are any, else the days. Only hours the station heard nearly whole stand on either
 * side (ACCOUNTS_HEARD); null when there's nothing to stand it against.
 */
export function usualAccountsOf(normal: Normal | undefined): UsualAccounts | null {
  const d = normal?.diversity;
  const a = d?.accounts;
  if (!d || !a || !(a.now > 0)) return null;
  const basis = a.weeks.windows > 0 ? 'weeks' : a.days.windows > 0 ? 'days' : null;
  if (!basis || !(a[basis].active > 0)) return null;
  const ratio = a.now / a[basis].active;
  return { ratio, how: howUsual(ratio), when: basis === 'weeks' ? 'for this time of the week' : 'for this time of day', hour: d.hour, active: a.now, usual: a[basis].active };
}

export interface Hour {
  t: number;
  /** New records a second over the hour (all apps). */
  rate: number;
}

/** The last 24 hours, an hour a point, as rates; hours the station barely heard are left out. */
export function hoursOf(day: DayHistory | null): Hour[] {
  return (day?.points ?? []).filter((p) => p.seconds >= 120).map((p) => ({ t: Date.parse(p.t), rate: p.creates / p.seconds }));
}

export interface AccountHour {
  t: number;
  /** Different accounts that wrote anything that hour. */
  active: number;
}

/**
 * The last 24 hours' active accounts, an hour a point. Only hours heard nearly whole
 * (ACCOUNTS_HEARD): a rate scales up to a whole hour, a count of accounts doesn't, so an
 * hour the station half missed would read as a quiet one.
 */
export function accountHoursOf(day: DayHistory | null): AccountHour[] {
  return (day?.accounts?.points ?? []).filter((p) => p.seconds >= ACCOUNTS_HEARD && p.active > 0).map((p) => ({ t: Date.parse(p.t), active: p.active }));
}

/** "224k": active accounts as the page's header writes them (weather-headline.ts bigAmount). */
export function compactAccounts(v: number): string {
  if (v < 100_000) return int(v);
  return new Intl.NumberFormat('en-US', { notation: 'compact', maximumSignificantDigits: 3 }).format(v).toLowerCase();
}

/**
 * Active accounts over the last hour, as the page's header leads with them. Null without the
 * hour's accounts, and the card leads with records a second instead.
 */
export function accountsLastHour(d: CardData): number | null {
  const a = d.hour?.accounts;
  return a && a.seconds > 0 && a.total.active > 0 ? a.total.active : null;
}

/** New records a second right now: the station's 60 seconds, else the newest hour. */
function recordsNow(d: CardData): { rate: number; live: boolean } | null {
  if (d.now) return { rate: d.now.records.perSecond, live: true };
  const last = hoursOf(d.day).at(-1);
  return last && d.at - last.t < 2 * 3600_000 ? { rate: last.rate, live: false } : null;
}

interface Mix {
  index: number;
  level: DiversityLevel;
  share: number;
  /** When it isn't the station's minute: "in an average hour of the last 24", "over the last 24 hours". */
  span: string | null;
}

/** The diversity index: the station's minute, else the last 24 hours' accounts. */
function mixOf(d: CardData): Mix | null {
  const div = d.now?.diversity;
  if (div && div.share !== undefined && div.spread !== undefined) {
    return { index: div.index, level: div.level, share: div.share, span: null };
  }
  // the day's average reading, as the page shows it (the whole day's own index climbs with its length)
  const a = d.day?.accounts;
  const reading = a?.typical ?? a?.total;
  if (a && reading) return { index: reading.index, level: diversityLevel(reading.index), share: reading.share, span: a.typical ? 'in an average hour of the last 24' : 'over the last 24 hours' };
  return null;
}

/** Poe's face for each condition: dozing when it's calm, delighted when it's wild out. */
export const CONDITION_FACE: Record<Condition, MascotFace> = { calm: 'sleepy', light: 'happy', breezy: 'happy', gusty: 'kawaii', stormy: 'wow' };

/** "wed 21 oct, 12:11 utc" */
export function stamp(ms: number): string {
  const d = new Date(ms);
  const day = d.toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).replace(',', '').toLowerCase();
  const time = d.toLocaleString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC' });
  return `${day}, ${time} utc`;
}

// ---------- drawing ----------

export type Style = Record<string, string | number>;
export interface El {
  type: string;
  props: { style?: Style; children?: Kid | Kid[]; src?: string; width?: number; height?: number };
}
export type Kid = El | string;

export const C = {
  bg: '#F4EEDF',
  paper: '#FFFDF7',
  card: '#FFFFFF',
  ink: '#3D2F1B',
  soft: '#5E4D33',
  muted: '#6B5A3E',
  brown: '#725B36',
  brownOnSky: '#5A4527',
  skin: '#A58650',
  line: '#EFE4C8',
  lineStrong: '#E6D9B6',
  sky: '#B3DDF0',
  skyText: '#2C3A3E',
  skyMono: '#34505B',
  cloud: 'rgba(255, 255, 255, 0.72)',
  sun: '#FFD978',
  sunRing: '#F2AE3A',
  sunShine: 'rgba(255, 253, 247, 0.85)',
  leaf: '#006837',
  vine: '#39B54A',
  sage: '#C5E3B0',
  leafTint: '#E2F0D6',
  bsky: '#1A73C9',
} as const;

export function h(style: Style, ...kids: Array<Kid | null | false | undefined>): El {
  const children = kids.filter((k): k is Kid => k !== null && k !== false && k !== undefined && k !== '');
  return { type: 'div', props: { style: { display: 'flex', ...style }, children } };
}

export function img(src: string, width: number, height: number, style: Style = {}): El {
  return { type: 'img', props: { src, width, height, style } };
}

/** An SVG of our own (shapes and numbers only, never text) as a picture. */
export function svgImage(svg: string, width: number, height: number, style: Style = {}): El {
  return img(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`, width, height, style);
}

/** The page's margin around the tiles, and the gap between them. */
export const PAGE_PAD = 28;
export const PAGE_GAP = 16;

/** The card itself: the site's paper-coloured page with the tiles on it. */
export function page(...kids: Array<El | null | false>): El {
  return h({ width: CARD_WIDTH, height: CARD_HEIGHT, padding: PAGE_PAD, gap: PAGE_GAP, background: C.bg, fontFamily: 'signika', color: C.ink }, ...kids);
}

export function tile(style: Style, ...kids: Array<Kid | null | false | undefined>): El {
  return h({ position: 'relative', flexDirection: 'column', borderRadius: 40, overflow: 'hidden', ...style }, ...kids);
}

export function wordmark(art: Art, color: string = C.brown, height = 38): El {
  return img(art.wordmark(color), Math.round((height * 874) / 218), height);
}

export function chip(text: string, style: Style = {}): El {
  return h(
    { alignItems: 'center', height: 44, padding: '0 20px', borderRadius: 999, background: C.card, color: C.soft, fontSize: 22, fontWeight: 600, ...style },
    text,
  );
}

/** The top of every card: the wordmark and what the card is. */
function masthead(art: Art, label: string, color: string = C.brown, chipStyle: Style = {}): El {
  return h({ alignItems: 'center', gap: 18 }, wordmark(art, color), chip(label, chipStyle));
}

/**
 * The bottom line: where to look (the card's own page, for the ones only a page of the report
 * uses), and when the numbers are from. The two are told apart by colour, not a dot between
 * them, so when a long address and a long date won't share a half-width tile, the date wraps
 * to a line of its own instead of running off the edge.
 */
function footer(d: CardData, color: string = C.muted, where = 'atpota.to/weather'): El {
  return h(
    { alignItems: 'center', flexWrap: 'wrap', columnGap: 16, fontSize: 22, color },
    h({ fontWeight: 700, color: C.leaf }, where),
    h({}, stamp(d.at)),
  );
}

function big(text: string, size: number, style: Style = {}): El {
  return h({ fontSize: size, fontWeight: 700, lineHeight: 0.9, letterSpacing: '-0.03em', ...style }, text);
}

/** A labelled number in a little box. */
function stat(label: string, value: string, sub: string | null, style: Style = {}): El {
  return h(
    { flexDirection: 'column', padding: '16px 22px', borderRadius: 24, background: C.paper, minWidth: 0, ...style },
    h({ fontSize: 20, color: C.muted }, label),
    h({ fontSize: 40, fontWeight: 700, marginTop: 4, letterSpacing: '-0.02em' }, value),
    sub ? h({ fontSize: 20, color: C.muted, marginTop: 2 }, sub) : null,
  );
}

// ---------- the sky: sun, clouds, Poe on its hill ----------

const SUN_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">' +
  `<g fill="none" stroke="${C.sunRing}" stroke-linecap="round"><path stroke-width="7" d="M50 6 V15 M50 85 V94 M6 50 H15 M85 50 H94"/>` +
  '<path stroke-width="6" d="M21.7 21.7 L25.3 25.3 M74.7 74.7 L78.3 78.3 M78.3 21.7 L74.7 25.3 M21.7 78.3 L25.3 74.7"/></g>' +
  `<path fill="${C.sun}" stroke="${C.sunRing}" stroke-width="5" stroke-linejoin="round" d="M51 26.5 C64.5 27 74 37 73.5 50.5 C73 64 63.5 73.5 49.5 73.5 C36 73 26.5 63.5 26.5 49.5 C27 36 37.5 26 51 26.5 Z"/>` +
  `<path fill="none" stroke="${C.sunShine}" stroke-width="4" stroke-linecap="round" d="M36 47 C37 41 41 37 46.5 35.5"/>` +
  `<circle fill="${C.sunShine}" cx="35.5" cy="53" r="2.2"/></svg>`;

function sun(size: number, style: Style = {}): El {
  return svgImage(SUN_SVG, size, size, style);
}

/**
 * Where the clouds sit (the middle of each, as fractions of the sky, and their size), filled
 * in this order. Like the page's slots (weather-sky.ts), but all in the right half and the top
 * corner, off the words on the left, so nothing is drawn over the text.
 */
const CLOUD_SLOTS: ReadonlyArray<{ x: number; y: number; s: number }> = [
  { x: 0.88, y: 0.05, s: 0.9 },
  { x: 0.57, y: 0.3, s: 0.7 },
  { x: 0.87, y: 0.4, s: 0.65 },
  { x: 0.63, y: 0.6, s: 0.6 },
  { x: 0.66, y: 0.04, s: 0.5 },
  { x: 0.99, y: 0.58, s: 0.6 },
  { x: 0.99, y: 0.25, s: 0.5 },
  { x: 0.7, y: 0.45, s: 0.45 },
];

/** `count` clouds over a sky of width x height, like the page's (a pill with two puffs on top). */
export function cloudsSvg(count: number, width: number, height: number, scale = 1.6): string {
  const clouds = CLOUD_SLOTS.slice(0, Math.max(0, Math.min(MAX_CLOUDS, count)))
    .map(({ x, y, s }) => {
      const k = s * scale;
      const w = 110 * k;
      const cx = x * width - w / 2;
      const cy = y * height + 22 * k;
      return (
        `<g transform="translate(${cx.toFixed(1)} ${cy.toFixed(1)}) scale(${k.toFixed(3)})">` +
        '<rect x="0" y="0" width="110" height="32" rx="16"/><circle cx="41" cy="1" r="23"/><circle cx="71" cy="3" r="17"/></g>'
      );
    })
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}"><g fill="${C.cloud}">${clouds}</g></svg>`;
}

/** Poe on a dirt hill in the corner of a tile, with something to say. */
export type Season = 'spring' | 'summer' | 'autumn' | 'winter';

/** Meteorological seasons, north of the equator, by UTC month (src/scripts/scene.ts seasonOf). */
const MONTH_SEASONS: readonly Season[] = ['winter', 'winter', 'spring', 'spring', 'spring', 'summer', 'summer', 'summer', 'autumn', 'autumn', 'autumn', 'winter'];

export function seasonOf(ms: number): Season {
  return MONTH_SEASONS[new Date(ms).getUTCMonth()]!;
}

/**
 * The home page's meadow (src/styles/home.css: --ground by season, its shade and the tufts'
 * colour mixed from it), so Poe stands out from the ground it stands on. Winter is snow.
 */
const MEADOW: Record<Season, { ground: string; shade: string; tuft: string | null }> = (() => {
  const meadow = (ground: string) => ({ ground, shade: mixColor('#4C7A33', ground, 0.26), tuft: mixColor('#2F5A22', ground, 0.5) });
  return {
    spring: meadow('#C3E6A0'),
    summer: meadow('#ADD884'),
    autumn: meadow('#D2C67C'),
    winter: { ground: '#F3F7FA', shade: '#DCE6EE', tuft: null },
  };
})();

const HILL = { w: 760, h: 190 };

/** One of the season's bits on the meadow (src/assets/scene/flowers, buttercups, leaves). */
function scatterBit(season: Season, x: number, y: number, i: number): string {
  if (season === 'spring') {
    const petal = i % 2 ? '#F7C6D3' : '#FFFFFF';
    const petals = [0, 1, 2, 3, 4].map((k) => {
      const a = (k * 2 * Math.PI) / 5 - Math.PI / 2;
      return `<circle cx="${(x + 4.3 * Math.cos(a)).toFixed(1)}" cy="${(y + 4.3 * Math.sin(a)).toFixed(1)}" r="4.2" fill="${petal}"/>`;
    });
    return `${petals.join('')}<circle cx="${x}" cy="${y}" r="3.2" fill="#F2B33D"/>`;
  }
  if (season === 'summer') return `<circle cx="${x}" cy="${y}" r="4.6" fill="#F7D34A"/><circle cx="${x}" cy="${y}" r="1.8" fill="#E0A93A"/>`;
  if (season === 'autumn') {
    const fill = ['#E07B39', '#C9542E', '#F2B33D', '#B5652A'][i % 4];
    return `<path transform="translate(${x} ${y}) rotate(${(i * 67) % 360}) scale(1.6)" d="M0,-7 C5,-5 6,3 0,8 C-6,3 -5,-5 0,-7Z" fill="${fill}"/>`;
  }
  return '';
}

/**
 * The hill Poe stands on, as the home page draws it: the season's meadow with a darker band
 * low down, grass tufts along the crest, the season's flowers or leaves, and a soft shadow
 * under Poe's feet at (feetX, feetY). Shapes only.
 */
export function hillSvg(season: Season, feetX: number, feetY: number): string {
  const { w, h } = HILL;
  const m = MEADOW[season];
  const crest = (x: number) => h / 2 - (h / 2) * Math.sqrt(Math.max(0, 1 - ((x - w / 2) / (w / 2)) ** 2));
  const tufts = m.tuft
    ? [70, 150, 235, 545]
        .map((x) => `<path transform="translate(${x - 17} ${(crest(x) - 30).toFixed(1)}) scale(1.4)" d="M12,23 q-2,-8 -8,-12 M12,23 q0,-11 1,-20 M12,23 q3,-7 9,-10" fill="none" stroke="${m.tuft}" stroke-width="3" stroke-linecap="round"/>`)
        .join('')
    : '';
  const bits = [[40, 44], [118, 70], [190, 34], [262, 82], [330, 50], [470, 92], [560, 58], [640, 88]]
    .map(([x, dy], i) => scatterBit(season, x!, Math.round(crest(x!) + dy!), i))
    .join('');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}">` +
    `<defs><clipPath id="hill"><ellipse cx="${w / 2}" cy="${h / 2}" rx="${w / 2}" ry="${h / 2}"/></clipPath>` +
    `<radialGradient id="shadow"><stop offset="0" stop-color="#2A1E10" stop-opacity="0.22"/><stop offset="1" stop-color="#2A1E10" stop-opacity="0"/></radialGradient></defs>` +
    `<ellipse cx="${w / 2}" cy="${h / 2}" rx="${w / 2}" ry="${h / 2}" fill="${m.ground}"/>` +
    `<ellipse clip-path="url(#hill)" cx="${w / 2}" cy="${h * 0.92}" rx="${w * 0.42}" ry="${h * 0.46}" fill="${m.shade}"/>` +
    `${tufts}${bits}` +
    `<ellipse cx="${feetX}" cy="${feetY}" rx="120" ry="16" fill="url(#shadow)"/>` +
    '</svg>'
  );
}

function poeOnHill(art: Art, face: MascotFace, says: string | null, width: number, season: Season): Array<El | null> {
  const potato = 320;
  const potatoH = Math.round((potato * 419) / 515);
  const tileH = CARD_HEIGHT - 56;
  const hill = { left: width - 560, top: tileH + 70 - HILL.h };
  // Poe's feet, in the hill's own coordinates: the middle of its picture, its bottom edge.
  const feet = { x: width - 14 - potato / 2 - hill.left, y: tileH - 46 - hill.top - 4 };
  return [
    svgImage(hillSvg(season, feet.x, feet.y), HILL.w, HILL.h, { position: 'absolute', left: hill.left, top: hill.top }),
    img(art.mascot(face), potato, potatoH, { position: 'absolute', right: 14, bottom: 46 }),
    says
      ? h(
          {
            position: 'absolute',
            right: 214,
            bottom: 262,
            maxWidth: 360,
            padding: '14px 20px',
            borderRadius: '22px 22px 6px 22px',
            background: C.card,
            color: C.soft,
            fontSize: 23,
            fontWeight: 700,
            lineHeight: 1.25,
          },
          says,
        )
      : null,
  ];
}

// ---------- the cards ----------

function forecast(d: CardData, art: Art): El | null {
  const now = recordsNow(d);
  if (!now) return null;
  const condition = d.now?.condition ?? conditionFor(now.rate);
  const mix = mixOf(d);
  const sky = { w: CARD_WIDTH - 56, h: CARD_HEIGHT - 56 };
  const [word, rest] = CONDITION_TEXT[condition].split('. ');
  // the page leads with active accounts over the last hour, so the card does too; records a second when it has no accounts
  const active = accountsLastHour(d);
  // and says how that compares with usual by accounts too (the last whole hour's), else by records
  const usual = (active !== null ? usualAccountsOf(d.almanac?.normal) : null) ?? usualOf(d.almanac?.normal);
  const number = active !== null ? compactAccounts(active) : int(now.rate);
  return page(
    tile(
      { width: sky.w, height: sky.h, background: C.sky, color: C.skyText, padding: '46px 54px' },
      svgImage(cloudsSvg(cloudCount(mix?.index ?? 0), sky.w, sky.h), sky.w, sky.h, { position: 'absolute', left: 0, top: 0 }),
      sun(190, { position: 'absolute', right: 330, top: 26 }),
      ...poeOnHill(art, CONDITION_FACE[condition], null, sky.w, seasonOf(d.at)),
      h(
        { alignItems: 'center', gap: 18 },
        wordmark(art, C.brownOnSky),
        h({ fontSize: 26, fontWeight: 600, color: C.skyText, paddingTop: 4 }, 'the atmosphere weather report'),
      ),
      h(
        { flexDirection: 'column', marginTop: 'auto', width: 600 },
        h(
          { alignItems: 'flex-end', gap: 14 },
          big(number, number.length <= 3 ? 176 : number.length <= 5 ? 150 : 112, { color: C.ink }),
          h({ fontSize: 42, fontWeight: 700, color: C.ink, paddingBottom: 14 }, active !== null ? 'accounts' : 'rec/sec'),
        ),
        h({ fontSize: 30, marginTop: 10 }, active !== null ? 'active in the last hour' : now.live ? 'new records a second, right now' : 'new records a second, the last hour'),
        h({ fontSize: 52, fontWeight: 700, marginTop: 30, color: C.ink, letterSpacing: '-0.01em' }, `${word}.`),
        // The measured comparison when there is one: the condition's stock phrase ("a quiet
        // spell") can read against it, a light breeze that is still busier than usual.
        h({ fontSize: 30, marginTop: 2 }, usual ? usualChip(usual) : rest!),
        h({ marginTop: 30 }, footer(d, C.skyMono)),
      ),
    ),
  );
}

/** "+20% busier than usual", "−9% quieter than usual", "about as busy as usual": the number says how much. */
export function usualChip(usual: Pick<Usual, 'ratio' | 'how'>): string {
  if (usual.how.startsWith('about')) return usual.how;
  return `${changeText(usual.ratio)} ${usual.how.replace('much ', '')}`;
}

/** A 24-hour area chart of `hours` in a box of width x height, and where each hour landed. */
export function trendChart(hours: Hour[], from: number, to: number, width: number, height: number, top: number) {
  const pad = { l: 4, r: 4, t: 10, b: 4 };
  const x = (t: number) => pad.l + ((t - from) / (to - from)) * (width - pad.l - pad.r);
  const y = (v: number) => pad.t + (1 - v / top) * (height - pad.t - pad.b);
  const pts = hours.map((p) => ({ x: x(p.t), y: y(p.rate), p }));
  const line = pts.map((q, i) => `${i ? 'L' : 'M'}${q.x.toFixed(1)} ${q.y.toFixed(1)}`).join(' ');
  const base = y(0).toFixed(1);
  const area = pts.length ? `${line} L${pts.at(-1)!.x.toFixed(1)} ${base} L${pts[0]!.x.toFixed(1)} ${base} Z` : '';
  const grid = [0, 0.5, 1]
    .map((f) => `<line x1="0" x2="${width}" y1="${y(top * f).toFixed(1)}" y2="${y(top * f).toFixed(1)}" stroke="${C.lineStrong}" stroke-width="2" stroke-dasharray="${f ? '6 8' : ''}"/>`)
    .join('');
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">${grid}` +
    `<path d="${area}" fill="${C.bsky}" fill-opacity="0.14"/>` +
    `<path d="${line}" fill="none" stroke="${C.bsky}" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
  return { svg, pts, y };
}

/** A round number at or above the busiest hour, for the chart's top. */
export function chartTop(max: number): number {
  const step = max > 1000 ? 250 : 100;
  return Math.max(step, Math.ceil((max * 1.08) / step) * step);
}

/** The same for accounts, which run to hundreds of thousands an hour: half a power of ten at a time (250k over 220k). */
export function accountsTop(max: number): number {
  const step = Math.max(1, 10 ** Math.floor(Math.log10(Math.max(1, max))) / 2);
  return Math.max(step, Math.ceil((max * 1.08) / step) * step);
}

/**
 * Where a point's label goes in a chart `height` tall: over its dot or under it, as asked,
 * unless that would put it outside the chart, when it takes the other side. Over a point
 * near the top it used to run up into the header: with the busiest hour the latest one,
 * "busiest hour 214k" sat on top of "active in the last hour" (2026-11-30).
 */
export function labelTop(y: number, height: number, above: boolean): number {
  const over = y - 64;
  const under = y + 22;
  if (above) return over >= 0 ? over : under;
  return y < height - 70 ? under : over;
}

function dot(cx: number, cy: number, color: string, size = 22): El {
  return h({ position: 'absolute', left: cx - size / 2, top: cy - size / 2, width: size, height: size, borderRadius: 999, background: C.card, border: `6px solid ${color}` });
}

/**
 * The last 24 hours hour by hour: active accounts each hour (who was about), else new records
 * a second (how hard they wrote) when the station's accounts didn't come.
 */
function trend(d: CardData, art: Art): El | null {
  const accountHours = accountHoursOf(d.day);
  const byAccounts = accountHours.length >= 6;
  // the chart draws either as values over time: accounts in an hour, or records a second
  const hours: Hour[] = byAccounts ? accountHours.map((p) => ({ t: p.t, rate: p.active })) : hoursOf(d.day);
  if (hours.length < 6) return null;
  const fmt = byAccounts ? compactAccounts : int;
  const now = recordsNow(d);
  const lastHour = accountsLastHour(d);
  const busiest = hours.reduce((a, b) => (b.rate > a.rate ? b : a));
  const quietest = hours.reduce((a, b) => (b.rate < a.rate ? b : a));
  const W = 1144 - 100;
  const H = 300;
  const top = byAccounts ? accountsTop(busiest.rate) : chartTop(busiest.rate);
  const chart = trendChart(hours, d.at - 24 * 3600_000, d.at, W, H, top);
  const at = (p: Hour) => chart.pts.find((q) => q.p === p)!;
  const hi = at(busiest);
  const lo = at(quietest);
  const last = chart.pts.at(-1)!;
  const label = (q: { x: number; y: number }, text: string, above: boolean, color: string) =>
    h(
      {
        position: 'absolute',
        left: Math.min(W - 230, Math.max(0, q.x - 115)),
        top: labelTop(q.y, H, above),
        width: 230,
        justifyContent: 'center',
        fontSize: 24,
        fontWeight: 700,
        color,
      },
      text,
    );
  return page(
    tile(
      { width: 1144, height: 574, background: C.paper, padding: '42px 50px 36px' },
      h(
        { justifyContent: 'space-between', alignItems: 'flex-start' },
        h(
          { flexDirection: 'column' },
          masthead(art, 'the last 24 hours', C.brown, { background: C.bg }),
          h({ fontSize: 46, fontWeight: 700, marginTop: 22, letterSpacing: '-0.02em' }, byAccounts ? 'active accounts, hour by hour' : 'new records a second, every app'),
        ),
        byAccounts
          ? lastHour !== null
            ? h(
                { flexDirection: 'column', alignItems: 'flex-end' },
                h({ alignItems: 'flex-end', gap: 10 }, big(compactAccounts(lastHour), 104, { color: C.bsky }), h({ fontSize: 30, fontWeight: 700, color: C.bsky, paddingBottom: 8 }, 'accounts')),
                h({ fontSize: 26, color: C.soft, marginTop: 8 }, 'active in the last hour'),
              )
            : null
          : now
          ? h(
              { flexDirection: 'column', alignItems: 'flex-end' },
              h({ alignItems: 'flex-end', gap: 10 }, big(int(now.rate), 104, { color: C.bsky }), h({ fontSize: 30, fontWeight: 700, color: C.bsky, paddingBottom: 8 }, 'rec/sec')),
              h({ fontSize: 26, color: C.soft, marginTop: 8 }, `${now.live ? 'right now' : 'the last hour'}: ${CONDITION_TEXT[d.now?.condition ?? conditionFor(now.rate)].split('.')[0]}`),
            )
          : null,
      ),
      h(
        { position: 'relative', width: W, height: H, marginTop: 'auto' },
        svgImage(chart.svg, W, H, { position: 'absolute', left: 0, top: 0 }),
        h({ position: 'absolute', left: 8, top: chart.y(top) + 4, fontSize: 20, color: C.muted }, fmt(top)),
        h({ position: 'absolute', left: 8, top: chart.y(top / 2) + 4, fontSize: 20, color: C.muted }, fmt(top / 2)),
        dot(hi.x, hi.y, C.bsky),
        label(hi, `busiest hour ${fmt(busiest.rate)}`, true, C.bsky),
        quietest !== busiest ? dot(lo.x, lo.y, C.skin) : null,
        quietest !== busiest ? label(lo, `quietest ${fmt(quietest.rate)}`, false, C.brown) : null,
        busiest !== hours.at(-1) && quietest !== hours.at(-1) ? dot(last.x, last.y, C.ink, 18) : null,
      ),
      h(
        { justifyContent: 'space-between', marginTop: 14, fontSize: 21, color: C.muted },
        h({}, '24 hours ago'),
        h({}, '12 hours ago'),
        h({}, 'now'),
      ),
      h({ marginTop: 16 }, footer(d)),
    ),
  );
}

/** The diversity scale's five bands, with a marker at `index`. */
function scale(index: number, width: number): El {
  const bands = DIVERSITY_SCALE.map(([name, from], i) => {
    const to = DIVERSITY_SCALE[i + 1]?.[1] ?? SCALE_TOP;
    return { name, w: ((to - from) / SCALE_TOP) * width, o: [0.25, 0.45, 0.65, 0.85, 1][i]! };
  });
  const at = Math.min(1, Math.max(0, index / SCALE_TOP)) * width;
  return h(
    { flexDirection: 'column', width },
    h(
      { position: 'relative', height: 30, gap: 4, alignItems: 'center' },
      ...bands.map((b) => h({ width: b.w - 4, height: 18, borderRadius: 9, background: C.leaf, opacity: b.o })),
      h({ position: 'absolute', left: Math.min(width - 10, Math.max(0, at - 5)), top: 0, width: 10, height: 30, borderRadius: 5, background: C.ink, border: `2px solid ${C.card}` }),
    ),
    h({ marginTop: 8, fontSize: 18, color: C.muted }, ...bands.map((b) => h({ width: b.w }, b.name))),
  );
}

export interface Focus {
  domain: string;
  /** Different accounts that wrote it over the last 24 hours, or since it was first heard, when the station counted them. */
  accounts: number | null;
  /** New records over the same stretch, when it was one of the busiest by records. */
  records: number | null;
  /** When the station first heard it, for an app new in the last 24 hours. */
  firstSeen: string | null;
}

/**
 * The app `?app=` names, as the station heard it over the last 24 hours: one of the almanac's
 * new apps, else one of the day's busiest by accounts or by records. Null for an app it didn't
 * hear, whatever the address says.
 */
export function focusOf(d: CardData): Focus | null {
  if (!d.focus) return null;
  const fresh = d.almanac?.newApps?.apps.find((a) => a.domain === d.focus && a.creates > 0);
  if (fresh) return { domain: fresh.domain, accounts: fresh.accounts ?? null, records: fresh.creates, firstSeen: fresh.firstSeen };
  const byRecords = d.day?.apps?.find((a) => a.domain === d.focus && a.creates > 0);
  const byAccounts = d.day?.accounts?.apps.find((a) => a.domain === d.focus && a.active > 0);
  if (!byRecords && !byAccounts) return null;
  return { domain: d.focus, accounts: byAccounts?.active ?? byRecords?.accounts ?? null, records: byRecords?.creates ?? null, firstSeen: null };
}

/** The list beside the diversity index: who's writing outside Bluesky, and what the numbers count. */
export interface Busiest {
  apps: Array<{ domain: string; n: number }>;
  /** "active accounts, the last 24 hours" */
  what: string;
}

/**
 * The busiest apps outside Bluesky, by the different accounts that wrote them: the last 24
 * hours' (the station's sketches), else the last minute's. By records, an app writing millions
 * of them from a handful of accounts (a dataset imported in bulk, a sensor's feed) tops the list
 * and says nothing about who is using what; by accounts it's one of the crowd. Only when the
 * station counted no accounts does it go by records, and says so.
 */
export function busiestOf(d: CardData): Busiest | null {
  const day = (d.day?.accounts?.apps ?? []).filter((a) => a.active > 0);
  if (day.length >= 3) return { apps: day.map((a) => ({ domain: a.domain, n: a.active })), what: 'active accounts, the last 24 hours' };
  const minute = (d.now?.accounts?.apps ?? []).filter((a) => a.accounts > 0);
  if (minute.length) return { apps: minute.map((a) => ({ domain: a.domain, n: a.accounts })), what: 'active accounts, the last minute' };
  const daily = (d.day?.apps ?? []).filter((a) => a.creates > 0);
  if (daily.length >= 3) return { apps: daily.map((a) => ({ domain: a.domain, n: a.creates })), what: 'new records, the last 24 hours' };
  const live = (d.now?.apps ?? []).filter((a) => a.count > 0);
  if (live.length) return { apps: live.map((a) => ({ domain: a.domain, n: a.count })), what: 'new records, the last minute' };
  return null;
}

/** "first heard 13:22 utc", "first heard 18:04 utc yesterday". */
function firstHeard(iso: string, at: number): string {
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return `first heard ${utcClock(iso)} utc${day(Date.parse(iso)) === day(at) ? '' : ' yesterday'}`;
}

/** The app a post is about, on its own above the busiest: its name, and who the station heard writing it (then how much). */
function focusBlock(f: Focus, at: number): El {
  const what = [
    f.accounts ? `${int(f.accounts)} ${f.accounts === 1 ? 'account' : 'accounts'}` : null,
    f.records ? `${int(f.records)} new ${f.records === 1 ? 'record' : 'records'}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return h(
    { flexDirection: 'column', padding: '22px 26px', borderRadius: 24, background: C.paper },
    h({ fontSize: 20, fontWeight: 700, color: C.leaf }, f.firstSeen ? `new · ${firstHeard(f.firstSeen, at)}` : 'the last 24 hours'),
    h({ fontSize: 34, fontWeight: 700, marginTop: 6, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', maxWidth: 400 }, f.domain),
    h({ fontSize: 22, color: C.soft, marginTop: 6 }, what),
  );
}

function mixCard(d: CardData, art: Art): El | null {
  const mix = mixOf(d);
  if (!mix) return null;
  const focus = focusOf(d);
  const busiest = busiestOf(d);
  // with an app on its own above them, room for three of the busiest, and never that app again
  const apps = (busiest?.apps ?? []).filter((a) => a.domain !== focus?.domain).slice(0, focus ? 3 : 5);
  const top = Math.max(1, ...apps.map((a) => a.n));
  // the footer's time says when for the station's minute; an older reading says which stretch
  const who = `${mix.share.toFixed(2)}% of active accounts wrote with other apps${mix.span ? ` ${mix.span}` : ''}`;
  const left = apps.length || focus ? 600 : 1144;
  return page(
    tile(
      { width: left, height: 574, background: C.paper, padding: '42px 50px 36px' },
      masthead(art, 'who else is in the sky', C.brown, { background: C.bg }),
      h({ fontSize: 30, fontWeight: 700, marginTop: 'auto' }, 'diversity index'),
      h(
        { alignItems: 'center', gap: 22, marginTop: 4 },
        big(formatIndex(mix.index), 150, { color: C.leaf }),
        h({ flexDirection: 'column' }, h({ fontSize: 40, fontWeight: 700 }, mix.level), h({ fontSize: 24, color: C.soft, marginTop: 4, maxWidth: 260 }, LEVEL_TEXT[mix.level])),
      ),
      h({ marginTop: 20 }, scale(mix.index, left - 100)),
      h({ fontSize: 22, color: C.soft, marginTop: 18 }, who),
      h({ marginTop: 18 }, footer(d)),
    ),
    apps.length || focus
      ? tile(
          { width: 1144 - left - 16, height: 574, background: C.leafTint, padding: '40px 40px 36px' },
          focus ? focusBlock(focus, d.at) : null,
          apps.length ? h({ fontSize: 30, fontWeight: 700, color: C.leaf, marginTop: focus ? 'auto' : 0 }, 'busiest elsewhere') : null,
          apps.length && busiest ? h({ fontSize: 22, color: C.soft, marginTop: 4 }, busiest.what) : null,
          h(
            { flexDirection: 'column', gap: 18, marginTop: focus ? 18 : 'auto' },
            ...apps.map((a) =>
              h(
                { flexDirection: 'column' },
                h(
                  { justifyContent: 'space-between', alignItems: 'baseline', gap: 12 },
                  h({ fontSize: 27, fontWeight: 700, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', maxWidth: 330 }, a.domain),
                  h({ fontSize: 23, color: C.soft }, bigNumber(a.n)),
                ),
                h(
                  { height: 14, marginTop: 6, borderRadius: 7, background: 'rgba(0, 104, 55, 0.14)' },
                  h({ width: `${Math.max(3, (a.n / top) * 100).toFixed(1)}%`, height: 14, borderRadius: 7, background: C.leaf }),
                ),
              ),
            ),
          ),
        )
      : null,
  );
}

/** The barometer (weather-almanac.ts renderGauge): five zones and a needle at `ratio`. */
export function gaugeSvg(ratio: number | null): string {
  const cx = 60;
  const cy = 58;
  const r = 46;
  const at = (t: number) => {
    const a = Math.PI * (1 - t);
    return `${(cx + r * Math.cos(a)).toFixed(2)} ${(cy - r * Math.sin(a)).toFixed(2)}`;
  };
  const edges = [0, ...USUAL_EDGES.map(gaugeAt), 1];
  const zones = [0.16, 0.34, 0.54, 0.76, 1]
    .map((mixIn, i) => {
      const color = mixColor(C.bsky, C.card, mixIn);
      return `<path d="M${at(edges[i]! + 0.012)}A${r} ${r} 0 0 1 ${at(edges[i + 1]! - 0.012)}" fill="none" stroke="${color}" stroke-width="12"/>`;
    })
    .join('');
  const needle =
    ratio === null
      ? ''
      : (() => {
          const t = gaugeAt(ratio);
          const a = Math.PI * (1 - t);
          const tip = `${(cx + (r - 4) * Math.cos(a)).toFixed(2)} ${(cy - (r - 4) * Math.sin(a)).toFixed(2)}`;
          return `<path d="M${cx} ${cy} L${tip}" stroke="${C.ink}" stroke-width="3.5" stroke-linecap="round"/><circle cx="${cx}" cy="${cy}" r="5" fill="${C.ink}"/>`;
        })();
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 66">${zones}${needle}</svg>`;
}

/** Where a ratio to usual sits on the barometer, 0 to 1 (weather-almanac.ts gaugeAt). */
export function gaugeAt(ratio: number): number {
  return ratio > 0 ? Math.min(1, Math.max(0, Math.log2(ratio) + 0.5)) : 0;
}

/** CSS color-mix(in srgb, a p, b) for two #rrggbb colours. */
export function mixColor(a: string, b: string, p: number): string {
  const ch = (hex: string, i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  return `rgb(${[0, 1, 2].map((i) => Math.round(ch(a, i) * p + ch(b, i) * (1 - p))).join(', ')})`;
}

/** "07:44", a minute's time of day in UTC. */
function utcClock(iso: string): string {
  return new Date(iso).toISOString().slice(11, 16);
}

/** One line of "today in numbers": what it is on the left, the number on the right. */
function todayRow(label: string, value: string, first = false): El {
  return h(
    { justifyContent: 'space-between', alignItems: 'baseline', padding: '13px 0', borderTop: first ? 'none' : `2px solid ${TODAY_RULE}` },
    h({ fontSize: 24, color: C.soft }, label),
    h({ fontSize: 34, fontWeight: 700, letterSpacing: '-0.02em' }, value),
  );
}

const TODAY_TINT = mixColor(C.bsky, C.card, 0.1);
const TODAY_RULE = 'rgba(26, 115, 201, 0.16)';

/** The last 24 hours' accounts, for the almanac's right-hand panel (the station's sketches, /api/weather-history?range=day). */
export interface DayAccounts {
  active: number;
  /** Accounts that wrote with other apps. */
  elsewhere: number;
  /** Against the 24 hours before, when the station heard both about as well (as the page compares accounts); else null. */
  change: number | null;
}

export function dayAccountsOf(d: CardData): DayAccounts | null {
  const a = d.day?.accounts;
  if (!a || !(a.seconds > 0) || !(a.total.active > 0)) return null;
  const p = a.prev;
  const even = !!p && p.active > 0 && p.seconds >= a.seconds * 0.9 && p.seconds <= a.seconds * 1.1;
  return { active: a.total.active, elsewhere: a.total.elsewhere, change: even ? a.total.active / p!.active : null };
}

/** "15:00 to 16:00 utc": the clock hour that starts at `iso`. */
function hourSpan(iso: string): string {
  return `${utcClock(iso)} to ${utcClock(new Date(Date.parse(iso) + 3600_000).toISOString())} utc`;
}

/** The quietest and busiest of the hours, with a bar between them and when each was. */
function rangeBlock(caption: string, low: { value: string; when: string }, high: { value: string; when: string }, marginTop: number | string): El {
  return h(
    { flexDirection: 'column', marginTop },
    h({ fontSize: 22, color: C.soft }, caption),
    h(
      { alignItems: 'center', gap: 14, marginTop: 10 },
      h({ fontSize: 30, fontWeight: 700 }, low.value),
      h({ flex: 1, height: 16, borderRadius: 8, backgroundImage: `linear-gradient(90deg, ${mixColor(C.bsky, C.card, 0.2)}, ${C.bsky})` }),
      h({ fontSize: 30, fontWeight: 700 }, high.value),
    ),
    h({ justifyContent: 'space-between', fontSize: 20, color: C.muted, marginTop: 6 }, h({}, low.when), h({}, high.when)),
  );
}

/**
 * The almanac, in two panels like the mix card. On the left, the last hour against usual:
 * by active accounts (the last whole hour, against the same hour on the days or weeks
 * before), else by records a second. On the right, the last 24 hours by accounts (how many
 * were about, its quietest and busiest hour, how many wrote with other apps, against the day
 * before), else today in records since midnight; and how many apps were new.
 */
function today(d: CardData, art: Art): El | null {
  const people = usualAccountsOf(d.almanac?.normal);
  const usual = usualOf(d.almanac?.normal);
  const t = d.almanac?.today;
  const day = dayAccountsOf(d);
  if (!people && !usual && !t && !day) return null;
  const fresh = d.almanac?.newApps && !d.almanac.newApps.warmingUp ? d.almanac.newApps.apps.length : null;
  // The almanac lists at most NEW_APPS, from the last 24 hours: a full list is "20+".
  const newApps: Array<[string, string]> = fresh ? [['new apps, last 24 hours', fresh >= NEW_APPS ? `${NEW_APPS}+` : String(fresh)]] : [];

  const right = (() => {
    if (day) {
      const hours = accountHoursOf(d.day);
      const busiest = hours.length >= 2 ? hours.reduce((a, b) => (b.active > a.active ? b : a)) : null;
      const quietest = hours.length >= 2 ? hours.reduce((a, b) => (b.active < a.active ? b : a)) : null;
      const at = (p: AccountHour) => utcClock(new Date(p.t).toISOString());
      return {
        title: 'the last 24 hours',
        sub: 'who was about',
        range: busiest && quietest && busiest !== quietest
          ? rangeBlock('quietest to busiest hour, active accounts', { value: compactAccounts(quietest.active), when: at(quietest) }, { value: compactAccounts(busiest.active), when: at(busiest) }, 'auto')
          : null,
        rows: [
          ['active accounts', bigNumber(day.active)],
          ['wrote with other apps', int(day.elsewhere)],
          ...(day.change !== null ? [['against the day before', changeText(day.change)]] : []),
          ...newApps,
        ] as Array<[string, string]>,
      };
    }
    const rows: Array<[string, string]> = [];
    if (t) rows.push(['new records', bigNumber(t.creates)]);
    if (t && t.creates > 0) rows.push(['from other apps', `${((100 * t.elsewhere) / t.creates).toFixed(2)}%`]);
    rows.push(...newApps);
    const range = t?.high && t.low ? { low: t.low, high: t.high } : null;
    return {
      title: 'today in numbers',
      sub: 'since midnight utc',
      range: range
        ? rangeBlock('quietest to busiest minute, rec/sec', { value: int(range.low.perSecond), when: utcClock(range.low.minute) }, { value: int(range.high.perSecond), when: utcClock(range.high.minute) }, 'auto')
        : null,
      rows,
    };
  })();
  const hasRight = right.range || right.rows.length;
  const left = hasRight ? 600 : 1144;

  const lastHour = people
    ? {
        when: hourSpan(people.hour),
        how: people.how,
        ratio: people.ratio,
        // usual is an average of a few hours, so "about 207,000", not "about 206,966"
        line: `${int(people.active)} active accounts, against about ${int(Number(people.usual.toPrecision(3)))} ${people.when.replace('for ', 'at ')}.`,
      }
    : usual
      ? {
          when: 'the last hour',
          how: usual.how,
          ratio: usual.ratio,
          line: `${int(usual.rate)} new records a second, against about ${int(usual.usual)} ${usual.when.replace('for ', 'at ')}.`,
        }
      : null;

  return page(
    tile(
      { width: left, height: 574, background: C.paper, padding: '42px 50px 36px' },
      masthead(art, "today's weather", C.brown, { background: C.bg }),
      h({ fontSize: 24, color: C.muted, marginTop: 'auto' }, lastHour?.when ?? 'the last hour'),
      h(
        { fontSize: lastHour ? 56 : 40, fontWeight: 700, lineHeight: 1.02, letterSpacing: '-0.02em', marginTop: 4 },
        lastHour ? lastHour.how : 'still learning what usual looks like',
      ),
      h(
        { alignItems: 'center', gap: 26, marginTop: 22 },
        svgImage(gaugeSvg(lastHour?.ratio ?? null), 220, 121),
        lastHour ? big(changeText(lastHour.ratio), 76, { color: C.bsky }) : null,
      ),
      lastHour ? h({ fontSize: 24, color: C.soft, marginTop: 18, lineHeight: 1.35 }, lastHour.line) : null,
      h({ marginTop: 20 }, footer(d)),
    ),
    hasRight
      ? tile(
          { width: 1144 - left - 16, height: 574, background: TODAY_TINT, padding: '40px 40px 30px' },
          h({ fontSize: 30, fontWeight: 700, color: C.bsky }, right.title),
          h({ fontSize: 22, color: C.soft, marginTop: 4 }, right.sub),
          right.range,
          right.rows.length
            ? h({ flexDirection: 'column', marginTop: right.range ? 22 : 'auto' }, ...right.rows.map(([label, value], i) => todayRow(label, value, i === 0)))
            : null,
        )
      : null,
  );
}

// ---------- where the atmosphere lives ----------

/** A share of accounts: "1.51%", or "12.3%" once there's room for fewer decimals. */
export function shareText(v: number): string {
  return `${v < 10 ? v.toFixed(2) : v.toFixed(1)}%`;
}

/** "+726", "−12", "0" (weather-hosts.ts signed). */
export function signed(v: number): string {
  return v > 0 ? `+${int(v)}` : v < 0 ? `−${int(-v)}` : '0';
}

export interface Living {
  /** Percent of accounts on independent hosts. */
  share: number;
  index: number;
  level: HostingLevel;
  independent: number;
  active: number;
  /** The biggest independent hosts, when the station's census came. */
  top: Array<{ hostname: string; accounts: number }>;
}

/** Where accounts live: the station's census, else the day's last one. */
export function livingOf(d: CardData): Living | null {
  const last = d.day?.hosts?.points.at(-1);
  const h = d.now?.hosts;
  if (h) return { share: h.diversity.share, index: h.diversity.index, level: hostingLevel(h.diversity.index), independent: h.independent, active: h.active, top: h.top };
  if (last) return { share: last.share, index: last.index, level: hostingLevel(last.index), independent: last.independent, active: last.active, top: [] };
  return null;
}

/** The hosting scale's five bands, each as wide as its stretch of the logarithmic scale, with a marker at `index`. */
function hostingScale(index: number, width: number): El {
  const bands = HOSTING_SCALE.map(([name, from], i) => {
    const to = HOSTING_SCALE[i + 1]?.[1] ?? HOSTING_SCALE_MAX;
    return { name, w: (hostingPosition(to) - hostingPosition(from)) * width, o: [0.25, 0.45, 0.65, 0.85, 1][i]! };
  });
  const at = hostingPosition(index) * width;
  return h(
    { flexDirection: 'column', width },
    h(
      { position: 'relative', height: 30, gap: 4, alignItems: 'center' },
      ...bands.map((b) => h({ width: b.w - 4, height: 18, borderRadius: 9, background: C.leaf, opacity: b.o })),
      h({ position: 'absolute', left: Math.min(width - 10, Math.max(0, at - 5)), top: 0, width: 10, height: 30, borderRadius: 5, background: C.ink, border: `2px solid ${C.card}` }),
    ),
    // most bands are too narrow for their names at this size: the ends say which way is which
    h({ justifyContent: 'space-between', marginTop: 8, fontSize: 18, color: C.muted }, h({}, bands[0]!.name), h({}, bands[bands.length - 1]!.name)),
  );
}

/** A list of names with bars, as long as their share of the first (the mix card's apps). */
function barList(rows: Array<{ name: string; n: number; value: string }>, width: number): El {
  const top = Math.max(1, ...rows.map((r) => r.n));
  return h(
    { flexDirection: 'column', gap: 18, marginTop: 'auto' },
    ...rows.map((r) =>
      h(
        { flexDirection: 'column' },
        h(
          { justifyContent: 'space-between', alignItems: 'baseline', gap: 12 },
          h({ fontSize: 27, fontWeight: 700, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', maxWidth: width - 120 }, r.name),
          h({ fontSize: 23, color: C.soft, whiteSpace: 'nowrap' }, r.value),
        ),
        h(
          { height: 14, marginTop: 6, borderRadius: 7, background: 'rgba(0, 104, 55, 0.14)' },
          h({ width: `${Math.max(3, (r.n / top) * 100).toFixed(1)}%`, height: 14, borderRadius: 7, background: C.leaf }),
        ),
      ),
    ),
  );
}

function hostsCard(d: CardData, art: Art): El | null {
  const l = livingOf(d);
  if (!l) return null;
  // the people who arrived (signed up, not in bulk, or moved in), not the relay's count, which goes up for scripts too
  const growing = (d.day?.hosts?.growing ?? []).filter((x) => x.people > 0);
  const side = l.top.length
    ? { title: 'the biggest independent hosts', sub: 'by the accounts they hold', rows: l.top.slice(0, 5).map((x) => ({ name: x.hostname, n: x.accounts, value: int(x.accounts) })) }
    : growing.length
      ? { title: 'growing fastest', sub: 'people signing up or moving in, the last 24 hours', rows: growing.slice(0, 5).map((x) => ({ name: x.hostname, n: x.people, value: signed(x.people) })) }
      : null;
  const left = side ? 600 : 1144;
  return page(
    tile(
      { width: left, height: 574, background: C.paper, padding: '42px 50px 36px' },
      masthead(art, 'where the atmosphere lives', C.brown, { background: C.bg }),
      h({ fontSize: 30, fontWeight: 700, marginTop: 'auto' }, "accounts living off bluesky's servers"),
      big(shareText(l.share), 128, { color: C.leaf, marginTop: 10 }),
      h({ fontSize: 24, color: C.soft, marginTop: 14 }, `on ${int(l.independent)} independent pds hosts, of ${int(l.active)} active`),
      h({ fontSize: 24, fontWeight: 700, marginTop: 22 }, `hosting diversity ${formatIndex(l.index)} · ${l.level}`),
      h({ marginTop: 10 }, hostingScale(l.index, left - 100)),
      h({ marginTop: 16 }, footer(d, C.muted, 'atpota.to/weather/hosts')),
    ),
    side
      ? tile(
          { width: 1144 - left - 16, height: 574, background: C.leafTint, padding: '40px 40px 36px' },
          h({ fontSize: 30, fontWeight: 700, color: C.leaf }, side.title),
          h({ fontSize: 22, color: C.soft, marginTop: 4 }, side.sub),
          barList(side.rows, 1144 - left - 16 - 80),
        )
      : null,
  );
}

// ---------- migration winds ----------

/** The last week of the plc directory's days (weather-hosts.ts renderIdentities: the last is usually today, so far). */
export function weekOf(d: CardData): IdentityDay[] {
  return (d.day?.hosts?.identities ?? []).slice(-7);
}

/**
 * Where the week's movers out of Bluesky went, busiest first. The card's big number counts only
 * them, so the list beside it does too: the page's list (weather-hosts.ts destinationsOf) takes
 * in moves host to host as well, and one host renaming itself can move hundreds at once, which
 * set against "moved out of bluesky" reads as hundreds leaving Bluesky. Each day's pairs from
 * Bluesky (`moves`); a day with no pairs kept goes by its destinations, host to host and all.
 */
export function outOfBlueskyTo(week: IdentityDay[]): Array<{ hostname: string; accounts: number }> {
  const by = new Map<string, number>();
  for (const x of week) {
    const went = x.moves.length ? x.moves.filter((m) => m.from === BLUESKY).map((m) => ({ hostname: m.to, accounts: m.accounts })) : x.destinations;
    for (const h of went) by.set(h.hostname, (by.get(h.hostname) ?? 0) + h.accounts);
  }
  return [...by]
    .map(([hostname, accounts]) => ({ hostname, accounts }))
    .sort((a, b) => b.accounts - a.accounts || (a.hostname < b.hostname ? -1 : 1))
    .slice(0, 5);
}

/** "mon", or "today" for the day the card is drawn. */
function weekday(day: string, at: number): string {
  if (day === new Date(at).toISOString().slice(0, 10)) return 'today';
  return new Date(`${day}T12:00:00Z`).toLocaleString('en-GB', { weekday: 'short', timeZone: 'UTC' }).toLowerCase();
}

function migration(d: CardData, art: Art): El | null {
  const week = weekOf(d);
  if (!week.length) return null;
  const sum = (k: 'movedOut' | 'movedIn' | 'movedBetween') => week.reduce((t, x) => t + x[k], 0);
  const span = week.length > 1 ? `the last ${week.length} days` : 'today so far';
  const went = outOfBlueskyTo(week);
  const left = went.length ? 600 : 1144;
  const most = Math.max(1, ...week.map((x) => x.movedOut));
  const today = new Date(d.at).toISOString().slice(0, 10);
  return page(
    tile(
      { width: left, height: 574, background: C.paper, padding: '42px 50px 36px' },
      masthead(art, 'migration winds', C.brown, { background: C.bg }),
      h(
        { alignItems: 'flex-end', gap: 20, marginTop: 'auto' },
        big(int(sum('movedOut')), 132, { color: C.leaf }),
        h({ flexDirection: 'column', paddingBottom: 10 }, h({ fontSize: 30, fontWeight: 700 }, 'moved out of bluesky'), h({ fontSize: 22, color: C.soft, marginTop: 2 }, span)),
      ),
      h({ fontSize: 24, color: C.soft, marginTop: 12 }, `${int(sum('movedIn'))} moved back in · ${int(sum('movedBetween'))} host to host`),
      // each day's moves out, with its number, so a post about one day finds it here; today's (still counting) fainter
      week.length > 1
        ? h(
            { alignItems: 'flex-end', gap: 10, height: 128, marginTop: 16 },
            ...week.map((x) =>
              h(
                { flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', flex: 1, height: 128 },
                h({ fontSize: 18, fontWeight: 700, color: x.day === today ? C.muted : C.soft, marginBottom: 6 }, int(x.movedOut)),
                h({ width: '100%', height: Math.max(4, Math.round((x.movedOut / most) * 72)), borderRadius: 8, background: C.leaf, opacity: x.day === today ? 0.45 : 1 }),
                h({ fontSize: 18, color: C.muted, marginTop: 8 }, weekday(x.day, d.at)),
              ),
            ),
          )
        : null,
      h({ marginTop: 20 }, footer(d, C.muted, 'atpota.to/weather/migration')),
    ),
    went.length
      ? tile(
          { width: 1144 - left - 16, height: 574, background: C.leafTint, padding: '40px 40px 36px' },
          h({ fontSize: 30, fontWeight: 700, color: C.leaf }, 'where they moved to'),
          h({ fontSize: 22, color: C.soft, marginTop: 4 }, `out of bluesky, ${span}`),
          barList(went.map((x) => ({ name: x.hostname, n: x.accounts, value: `${int(x.accounts)} ${x.accounts === 1 ? 'mover' : 'movers'}` })), 1144 - left - 16 - 80),
        )
      : null,
  );
}

/** No numbers: what the report is, Poe dozing on its hill. */
export function drawQuiet(d: CardData, art: Art): El {
  const sky = { w: CARD_WIDTH - 56, h: CARD_HEIGHT - 56 };
  return page(
    tile(
      { width: sky.w, height: sky.h, background: C.sky, color: C.skyText, padding: '46px 54px' },
      svgImage(cloudsSvg(2, sky.w, sky.h), sky.w, sky.h, { position: 'absolute', left: 0, top: 0 }),
      sun(190, { position: 'absolute', right: 330, top: 26 }),
      ...poeOnHill(art, 'sleepy', 'come see how the sky is doing', sky.w, seasonOf(d.at)),
      wordmark(art, C.brownOnSky),
      h(
        { flexDirection: 'column', marginTop: 'auto', width: 600 },
        h({ fontSize: 78, fontWeight: 700, lineHeight: 0.98, letterSpacing: '-0.03em', color: C.ink }, 'the atmosphere weather report'),
        h({ fontSize: 30, marginTop: 22, lineHeight: 1.3 }, 'how busy bluesky is, how much of the sky belongs to other apps, and who they are. live from the firehose.'),
        h({ marginTop: 26, fontSize: 24, fontWeight: 700, color: C.leaf }, 'atpota.to/weather'),
      ),
    ),
  );
}

const DRAW: Record<CardName, (d: CardData, art: Art) => El | null> = { forecast, trend, mix: mixCard, today, hosts: hostsCard, migration };

/** The card, or null when what it shows didn't come. */
export function drawCard(name: CardName, d: CardData, art: Art): El | null {
  return DRAW[name](d, art);
}
