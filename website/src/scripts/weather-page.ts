/**
 * The atmosphere weather report (weather/index.html, /weather): the home page's
 * "atmospheric conditions" tile, at full size. One reading from /api/atmosphere
 * (server/atmosphere.ts) fills every tile: how busy Bluesky is, the diversity index (the
 * share of active accounts writing outside Bluesky, scaled by how many apps they're spread
 * across) on a UV-index-style scale, the split of new records as a bar, the busiest apps
 * elsewhere, Bluesky's busiest collections, and the last minute:
 * every kind of event and the accounts active, as counts. When the reading is the weather station's rolling 60 seconds it checks
 * again every 5 seconds (with a sparkline of those 60 seconds, weather-spark.ts), otherwise
 * once a minute, always only while the tab is visible; a failed check keeps the last
 * reading on screen. Coming from another page in the same tab, the reading it last saw
 * (storedReading, under two minutes old) is on screen at once, and rolls on to a fresh one.
 * Numbers roll to each new reading (roll.ts), the bars grow, shrink and trade places
 * rather than being drawn afresh, and the sparkline scrolls along, so nothing on the page
 * jumps while it's live.
 *
 * A window comes from /api/weather-history (server/weather-history.ts): the station's
 * rows for the last hour, 24 hours, 7 days or 30 days, one answer shared by the tiles and
 * the trends (createHistoryFeed). The trends draw it as three charts (weather-chart.ts:
 * records, the diversity index from the station's accounts, apps heard), the last hour's
 * while the lens is on now; the apps elsewhere list the busiest over it, each with an
 * arrow for how it did against the same span a day (or a week, or 30 days) earlier.
 *
 * The lens (weather-lens.ts, floating along the bottom: weather-dock.ts) says what the
 * page shows: a window (now, or the last hour, 24 hours, 7 days or 30 days), new records
 * or active accounts, and what a rate is per. The tiles that follow it (the header's
 * reading, the diversity index, bluesky and everyone else, the apps elsewhere, bluesky,
 * the trends and the stats tile) are drawn from a Sky: the live reading's (skyOfReading) for now, a history's
 * (skyOfHistory) for a window, so each tile is drawn the same way from either. A tile that
 * can't count what the lens asks (bluesky's collections have no accounts; the diversity
 * index is always by accounts) says what it counts instead, in a tag by its title.
 * Active accounts are the different DIDs that wrote anything, so a bot writing a thousand
 * records counts once; the station counts them with HyperLogLog sketches
 * (atmosphere/src/accounts.js), the live reading for its 60 seconds, /api/weather-history
 * for each range.
 *
 * The almanac tiles (today so far, new in the atmosphere, when the sky is busiest) are
 * weather-almanac.ts, and with the forecast they keep their own times, following only the
 * lens's unit; the header's clouds, weather-sky.ts; and the weather alerts Poe
 * pipes up with when something changes between readings, weather-alerts.ts.
 *
 * Collection names and app domains come from other people's records, so they only reach
 * the DOM through textContent (weather.ts has already dropped any that don't look right).
 *
 * The report is also its pages (/weather/<topic>, weather-topics.ts): the same page, showing
 * only one part of it under that part's title. Everything here runs on each of them; the
 * tiles a page doesn't show are filled all the same, out of sight.
 *
 * States live on the report as data-state="loading" | "ready" | "error".
 */

import { renderStation } from './weather-station';
import { alertsFor, createAlertDesk, newAppAlert, recordAlert, REPORT_ARRIVAL_MIN, watchHosts, type AlertDesk, type Watch } from './weather-alerts';
import { clock, initAlmanac, readerTimeZone, recordHigh, type Almanac } from './weather-almanac';
import { initLensDock, unitAloneOn } from './weather-dock';
import { initHostPanel } from './weather-host-panel';
import { initForecast } from './weather-forecast';
import { initHostTrends, toHostHistory, type HostHistory } from './weather-hosts';
import { initSignupHistory } from './weather-signups';
import { bindPageLinks, bindShare } from './weather-share';
import { topicOf } from './weather-topics';
import { beforeWords, chip, initSpan, percentChange, showLive, spanFor, type Change, type ChangeKey, type Span } from './weather-span';
import {
  bindLens,
  createLens,
  formatAmount,
  LENS_DEFAULT,
  nextUnit,
  perUnit,
  rateIn,
  recordsPer,
  UNIT_INFO,
  UNIT_SECONDS,
  WINDOW_INFO,
  type Lens,
  type LensState,
  type Measure,
  type RateUnit,
  type Unit,
  type Window,
  compareOf,
  EARLIER,
  earlierWords,
  type Compare,
} from './weather-lens';
import { motionOK, ROLL_EASE, ROLL_MS, rollText } from './roll';
import { projectLast, renderChart, type ChartPoint } from './weather-chart';
import { accountsExponent, accountsLine, bigAmount, condWords } from './weather-headline';

export { accountsExponent, bigAmount };
import { explain, type PoeExplanation } from '../poe/say';
import { airNow, clearedUp, initHero, RAINBOW_COOLDOWN_MS, renderAir, showRainbow } from './weather-hero';
import { cloudCount, renderClouds } from './weather-sky';
import { renderSpark, renderSparkline } from './weather-spark';
import {
  CONDITION_TEXT,
  DIVERSITY_SCALE,
  ERROR_TEXT,
  LEVEL_TEXT,
  REFRESH_MS,
  appName,
  compactCount,
  countTo,
  coverageWords,
  fetchReading,
  formatCount,
  formatIndex,
  formatRate,
  HOSTING_TEXT,
  hostingLevelOf,
  hostingPosition,
  ratioText,
  recordsPerSecond,
  renderRatio,
  renderShare,
  spinRays,
  storedReading,
  type DiversityLevel,
  type Hosts,
  type Reading,
} from './weather';

export { compactCount, coverageWords, formatCount, formatRate };

export const LIVE_REFRESH_MS = 5_000;
export const HISTORY_ENDPOINT = '/api/weather-history';

/** Where the scale ends: "extreme" starts at 11 and gets two more points of room. */
export const SCALE_MAX = 13;

export type { Measure };

function formatShare(part: number, whole: number): string {
  if (whole <= 0) return '';
  const pct = (part / whole) * 100;
  return `(${pct > 0 && pct < 0.01 ? '<0.01' : pct < 1 || pct > 99 ? pct.toFixed(2) : pct.toFixed(1)}%)`;
}

const $ = <T extends Element = HTMLElement>(root: ParentNode, sel: string) => root.querySelector<T>(sel);

function setText(root: ParentNode, sel: string, text: string): void {
  const el = $(root, sel);
  if (el) el.textContent = text;
}

function count(root: ParentNode, sel: string, value: number | undefined, format: (n: number) => string = formatRate): void {
  const el = $(root, sel);
  if (el && value !== undefined) countTo(el, value, format);
}

/** Like setText, rolling the numbers in it. */
function roll(root: ParentNode, sel: string, text: string): void {
  const el = $(root, sel);
  if (el) rollText(el, text);
}

export interface Bar {
  label: string;
  /** Smaller text under the label: an NSID, or an app's collections. */
  sub?: string;
  perSecond: number;
  count: number;
  /** What to print beside the bar; default its rate a second. */
  value?: string;
  /** A short change beside the value ("↑ 42%"), and what it means in words for screen readers. */
  change?: { text: string; words: string; trend: 'up' | 'down' | 'steady' | 'new' };
}

/** How many rows each list shows: the busiest, and only ones with something to show. */
export const LIST_TOP = 5;

/** The busiest LIST_TOP bars, leaving out any whose number would read 0. */
export function topBars(bars: Bar[]): Bar[] {
  return bars.filter((b) => (b.value ?? formatRate(b.perSecond)) !== '0').slice(0, LIST_TOP);
}

export const APPS_EMPTY = 'nobody but bluesky was writing just then. other apps come and go, so check back in a minute.';
export const APPS_TRICKLE = 'other apps only wrote a record or two just then, too few to make a bar. check back in a minute.';

/**
 * A list of horizontal bars, each as long as its share of the busiest one, its value in
 * words beside it. Rows are kept by label from one reading to the next: the bars grow and
 * shrink, the values roll, and a row that changes place slides there.
 */
export function renderBars(list: HTMLElement, bars: Bar[], seconds: number | undefined): void {
  const max = Math.max(...bars.map((b) => b.perSecond), 0);
  const motion = motionOK();
  const had = new Map<string, HTMLElement>();
  for (const li of list.children) if (li instanceof HTMLElement && li.dataset.key !== undefined) had.set(li.dataset.key, li);
  const tops = motion ? new Map([...had.values()].map((li) => [li, li.getBoundingClientRect().top])) : null;
  const rows = bars.map((b) => {
    const li = had.get(b.label);
    had.delete(b.label); // a second bar with the same label gets its own row
    return li ?? barRow(b.label);
  });
  // in order, moving as few rows as it can; anything left over has gone
  rows.forEach((li, i) => {
    if (list.children[i] !== li) list.insertBefore(li, list.children[i] ?? null);
  });
  while (list.children.length > rows.length) list.lastElementChild!.remove();
  void list.offsetHeight; // a width for moved and new bars to grow from
  rows.forEach((li, i) => fillBar(li, bars[i]!, max, seconds));
  if (!tops) return;
  for (const li of rows) {
    const was = tops.get(li);
    if (was === undefined) li.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: ROLL_MS / 2, easing: ROLL_EASE });
    else {
      const dy = was - li.getBoundingClientRect().top;
      if (Math.abs(dy) > 0.5) li.animate?.([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: ROLL_MS, easing: ROLL_EASE });
    }
  }
}

function barRow(key: string): HTMLElement {
  const li = document.createElement('li');
  li.className = 'weather-bars__row';
  li.dataset.key = key;
  const part = (className: string) => {
    const span = document.createElement('span');
    span.className = className;
    return span;
  };
  const track = part('weather-bars__track');
  track.setAttribute('aria-hidden', 'true');
  const fill = part('weather-bars__fill');
  fill.style.width = '0%';
  track.append(fill);
  li.append(part('weather-bars__label'), part('weather-bars__change'), part('weather-bars__value'), track);
  return li;
}

function fillBar(li: HTMLElement, b: Bar, max: number, seconds: number | undefined): void {
  if (seconds) li.title = `${b.count.toLocaleString('en-US')} in ${seconds} seconds`;
  else li.removeAttribute('title');
  const label = $(li, '.weather-bars__label')!;
  if (label.textContent !== b.label) label.textContent = b.label;
  const change = $(li, '.weather-bars__change')!;
  if (b.change) {
    change.dataset.trend = b.change.trend;
    const shown = document.createElement('span');
    shown.setAttribute('aria-hidden', 'true');
    shown.textContent = b.change.text;
    const said = document.createElement('span');
    said.className = 'visually-hidden';
    said.textContent = b.change.words;
    change.replaceChildren(shown, said);
  } else {
    delete change.dataset.trend;
    change.replaceChildren();
  }
  rollText($(li, '.weather-bars__value')!, b.value ?? formatRate(b.perSecond));
  $(li, '.weather-bars__fill')!.style.width = `${max > 0 ? Math.max(1.5, (b.perSecond / max) * 100) : 0}%`;
  let sub = $(li, '.weather-bars__sub');
  if (b.sub) {
    if (!sub) {
      sub = document.createElement('span');
      sub.className = 'weather-bars__sub';
      li.append(sub);
    }
    sub.textContent = b.sub;
    sub.title = b.sub;
  } else sub?.remove();
}

// ---------- the sky: what the tiles that follow the lens show ----------

/** An app outside Bluesky, by its records (a second, and counted) and, when the sky has them, its accounts. */
export interface SkyApp {
  domain: string;
  collections: string[];
  perSecond: number;
  count: number;
  change?: Bar['change'];
}

export interface Sky {
  window: Window;
  /** The seconds the counts are over, as the station heard them. */
  seconds: number;
  /** New records a second: every app's, Bluesky's and everyone else's. */
  records: { perSecond: number; bluesky: number; elsewhere: number } | null;
  /** Different accounts over the window. */
  accounts: { active: number; bluesky: number; elsewhere: number } | null;
  /** The diversity index: the live minute's, or for a window its average `per` minute, hour or day. */
  diversity: { index: number; level: DiversityLevel; share?: number; spread?: number; per?: Bucket; change?: Change } | null;
  /** Apps outside Bluesky heard, and collections written to, when the sky knows. */
  appsHeard: number | null;
  collections: number | null;
  apps: SkyApp[];
  /** The apps by active accounts (perSecond and count are both accounts), or null when there are no account counts. */
  appsByAccounts: SkyApp[] | null;
  bluesky: Array<{ nsid: string; perSecond: number; count: number }>;
  /** What the apps' arrows compare with, for a window. */
  earlier: string | null;
  /** The live reading itself, for now. */
  reading?: Reading;
  /** A window's line for the header, oldest first: records a second and active accounts in each bucket, the last of those an estimate while its bucket fills up (accountsProjected). */
  line?: { records: Array<number | null>; accounts: Array<number | null> | null; accountsProjected?: boolean };
  /** " (from 3 hours of readings so far)" while the station hasn't heard most of the window. */
  coverage: string;
}

/** A diversity index's level, by where it starts on the scale (weather.ts DIVERSITY_SCALE). */
export function levelOf(index: number): DiversityLevel {
  let level: DiversityLevel = 'low';
  for (const [name, from] of DIVERSITY_SCALE) if (index >= from) level = name;
  return level;
}

/** The live reading as a sky: its 60 seconds (or a few, sampled). */
export function skyOfReading(r: Reading): Sky {
  const a = r.accounts;
  return {
    window: 'now',
    seconds: r.seconds ?? 60,
    records: r.records ?? null,
    accounts: a ? { active: a.active, bluesky: a.bluesky, elsewhere: a.elsewhere } : null,
    diversity: r.diversity ?? null,
    appsHeard: r.diversity?.apps ?? r.apps?.length ?? null,
    collections: r.diversity?.collections ?? null,
    apps: (r.apps ?? []).map((x) => ({ domain: x.domain, collections: x.collections, perSecond: x.perSecond, count: x.count })),
    appsByAccounts: a ? a.apps.map((x) => ({ domain: x.domain, collections: x.collections, perSecond: x.accounts, count: x.accounts })) : null,
    bluesky: r.bluesky ?? [],
    earlier: null,
    reading: r,
    coverage: '',
  };
}

/** Bluesky's four big kinds of record, from a history's counts (it has no others). */
const HISTORY_BLUESKY = [
  ['posts', 'app.bsky.feed.post'],
  ['likes', 'app.bsky.feed.like'],
  ['reposts', 'app.bsky.feed.repost'],
  ['follows', 'app.bsky.graph.follow'],
] as const;

/** A history as a sky: the whole window, as rates over the seconds the station heard of it. */
export function skyOfHistory(h: History, now: number = Date.now()): Sky {
  // what its arrows compare with: the stretch before, or a cycle ago, as it was asked for
  const info = { ...RANGE_INFO[h.range], earlier: earlierWords(h.range, h.vs ?? 'before') };
  const t = h.total;
  const secs = t.seconds;
  const a = h.accounts && h.accounts.seconds > 0 && h.accounts.total.active > 0 ? h.accounts : null;
  const share = a ? (a.total.elsewhere / a.total.active) * 100 : undefined;
  const n = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;
  return {
    window: h.range,
    seconds: secs,
    records: secs > 0 ? { perSecond: t.creates / secs, bluesky: t.bluesky / secs, elsewhere: t.elsewhere / secs } : null,
    accounts: a ? { active: a.total.active, bluesky: a.total.bluesky, elsewhere: a.total.elsewhere } : null,
    // the window's average reading, on the live reading's scale; the whole window's share goes to the mix tile
    diversity: a?.typical
      ? { index: a.typical.index, level: levelOf(a.typical.index), share: a.typical.share, spread: a.typical.spread, per: BUCKET_OF[h.range], change: indexChange(a, info.earlier) ?? undefined }
      : a && a.total.index !== undefined
        ? { index: a.total.index, level: levelOf(a.total.index), share, change: indexChange(a, info.earlier) ?? undefined }
        : null,
    appsHeard: null,
    collections: null,
    apps:
      secs > 0
        ? (h.apps ?? []).map((x) => ({ domain: x.domain, collections: x.collections, perSecond: x.creates / secs, count: x.creates, change: appChange(x, h.compare, info.earlier) ?? undefined }))
        : [],
    appsByAccounts: a ? a.apps.map((x) => ({ domain: x.domain, collections: x.collections, perSecond: x.active, count: x.active, change: accountChange(x, a, info.earlier) ?? undefined })) : null,
    bluesky:
      secs > 0
        ? HISTORY_BLUESKY.flatMap(([key, nsid]) => {
            const c = (t as unknown as Record<string, unknown>)[key];
            return n(c) ? [{ nsid, perSecond: c / secs, count: c }] : [];
          }).sort((x, y) => y.count - x.count)
        : [],
    earlier: info.earlier,
    line: { records: h.points.map((p) => ratesOf(p).records), ...accountsLine(a, h.range, now) },
    coverage: secs > 0 && secs < (info.spanMs / 1000) * 0.9 ? `${coverageWords(secs)} heard so far` : '',
  };
}

/** A rate a second as the lens shows it: per its unit, or for "total" the count over `seconds`. */
export function amountIn(perSecond: number, unit: Unit, seconds: number): number {
  return unit === 'total' ? perSecond * seconds : perUnit(perSecond, unit);
}

/** What a rate is per, in words after a number: "a second", "in all". */
const perWords = (unit: Unit) => UNIT_INFO[unit].words;

/** A tile's tag by its title, saying what it counts when that isn't what the lens asks for ("by accounts"). */
function tag(tile: Element | null, counts: Measure, lens: LensState): void {
  const el = tile ? $(tile, '[data-tag]') : null;
  if (!el) return;
  el.hidden = counts === lens.measure;
  el.textContent = `by ${counts}`;
}

/** The header's reading: how busy it is (or how many accounts), what that is per, and the line under it. */
function renderHeadline(report: HTMLElement, sky: Sky, lens: LensState): void {
  const words = WINDOW_INFO[sky.window].words;
  const byAcct = lens.measure === 'accounts' && sky.accounts !== null;
  report.dataset.headline = byAcct ? 'active' : 'creates';
  renderHeadlineChange(report);
  const value = byAcct ? sky.accounts!.active : sky.records ? amountIn(sky.records.perSecond, lens.unit, sky.seconds) : sky.reading ? amountIn(recordsPerSecond(sky.reading), lens.unit, sky.seconds) : undefined;
  if (value === undefined) setText(report, '[data-r-records]', '–');
  else count(report, '[data-r-records]', value, bigAmount);
  // the first number lands: no more bar in its place (weather.css)
  $(report, '[data-r-records]')?.removeAttribute('data-waiting');
  const unit = $<HTMLButtonElement>(report, '[data-r-unit]');
  if (unit) {
    // accounts are counted once over the window, so they have no rate to tap through; the
    // words for it are in [data-r-unit-words], so it's only for the eye
    unit.disabled = byAcct;
    unit.textContent = byAcct ? 'accounts' : lens.unit === 'total' ? 'records' : `rec/${UNIT_INFO[lens.unit].short}`;
    if (byAcct) {
      unit.removeAttribute('aria-label');
      unit.setAttribute('aria-hidden', 'true');
    } else {
      unit.removeAttribute('aria-hidden');
      unit.setAttribute('aria-label', `${perWords(lens.unit)}. change to ${perWords(nextUnit(lens.unit))}`);
    }
  }
  setText(report, '[data-r-unit-words]', byAcct ? `active accounts in ${words}` : lens.unit === 'total' ? `new records in ${words}` : recordsPer(lens.unit));
  // the period and the unit already say what the number is: only a rate's "on average", and how much was heard, need words
  const cond = sky.reading ? CONDITION_TEXT[sky.reading.condition] : condWords(!byAcct && lens.unit !== 'total', sky.coverage);
  setText(report, '[data-r-cond]', cond);
  const condEl = $(report, '[data-r-cond]');
  if (condEl) condEl.hidden = !cond;
  const spark = $(report, '[data-r-spark]');
  if (!spark) return;
  spark.removeAttribute('data-waiting');
  if (sky.reading) {
    if (byAcct) spark.hidden = true;
    else renderSpark(spark, sky.reading);
    return;
  }
  // a window's line: its own shape, so it doesn't scroll on from the live one
  const values = (byAcct ? sky.line?.accounts : sky.line?.records) ?? [];
  delete spark.dataset.end;
  spark.hidden = values.filter((v) => v !== null).length < 2;
  if (!spark.hidden) renderSparkline(spark, values, undefined, byAcct && sky.line?.accountsProjected);
}

/** The last chips the "last hour" tile drew, for the header's (initSpan's onChanges). */
const headlineChanges = new WeakMap<HTMLElement, Record<ChangeKey, Change | null> | null>();

/** The header's chip: its number against the span before, as the "last hour" tile has it. */
export function renderHeadlineChange(report: HTMLElement, changes?: Record<ChangeKey, Change | null> | null): void {
  if (changes !== undefined) headlineChanges.set(report, changes);
  const el = $(report, '[data-r-headline-change]');
  if (!el) return;
  // its pill stays until the "last hour" tile has its answer, or gives up on it (weather.css)
  if (changes !== undefined && $(report, '[data-s-tile]')?.dataset.state !== 'loading') el.removeAttribute('data-waiting');
  const key = report.dataset.headline === 'active' ? 'active' : 'creates';
  const c = headlineChanges.get(report)?.[key] ?? null;
  chip(el, c);
  // and what it's against, in words, since the page's arrows all compare with the same stretch
  const vs = $(report, '[data-r-headline-vs]');
  const tile = $(report, '[data-s-tile]');
  const span = tile?.dataset.span as Span | undefined;
  if (vs) {
    vs.hidden = !c || !span;
    vs.textContent = !vs.hidden && span ? `vs ${beforeWords(span, tile?.dataset.vs === 'cycle' ? 'cycle' : 'before')}` : '';
  }
}

function renderDiversity(report: HTMLElement, sky: Sky, lens: LensState): void {
  const tile = $(report, '.weather-diversity');
  tag(tile, 'accounts', lens);
  const d = sky.diversity;
  const marker = $(report, '[data-r-marker]');
  if (d) {
    count(report, '[data-r-index]', d.index, formatIndex);
    setText(report, '[data-r-level]', d.level);
    setText(report, '[data-r-level-text]', LEVEL_TEXT[d.level]);
    const change = $(report, '[data-r-index-change]');
    if (change) chip(change, d.change ?? null);
    const note = $(report, '[data-r-index-note]');
    if (note) {
      note.hidden = !d.change || !sky.earlier;
      note.textContent = sky.earlier ? `the arrow compares with ${sky.earlier}.` : '';
    }
    if (marker) {
      marker.hidden = false;
      marker.style.left = `${(Math.min(d.index, SCALE_MAX) / SCALE_MAX) * 100}%`;
    }
  } else if (sky.window !== 'now') {
    const el = $(report, '[data-r-index]');
    if (el) {
      delete el.dataset.value;
      rollText(el, '–');
    }
    setText(report, '[data-r-level]', '');
    setText(report, '[data-r-level-text]', `no account counts for ${WINDOW_INFO[sky.window].words} yet.`);
    const change = $(report, '[data-r-index-change]');
    if (change) chip(change, null);
    const note = $(report, '[data-r-index-note]');
    if (note) note.hidden = true;
    if (marker) marker.hidden = true;
  }
  const parts = $(report, '[data-r-acct-index]');
  if (!parts) return;
  if (sky.window === 'now') {
    parts.hidden = d?.share === undefined || d.spread === undefined;
    if (d?.share !== undefined && d.spread !== undefined) rollText(parts, diversityParts(d.share, d.spread, sky.accounts?.active));
  } else if (d?.per && d.share !== undefined && d.spread !== undefined) {
    // an average reading: say so, and what it's made of, in the same words as the live one
    parts.hidden = false;
    rollText(parts, `an average ${BUCKET_WORDS[d.per]} over ${WINDOW_INFO[sky.window].words}: ${diversityParts(d.share, d.spread, undefined, 'of active accounts')}`);
  } else {
    parts.hidden = d?.share === undefined || !sky.accounts;
    if (d?.share !== undefined && sky.accounts) rollText(parts, `${formatIndex(d.share)}% of ${formatCount(sky.accounts.active)} active accounts over ${WINDOW_INFO[sky.window].words} wrote with apps other than bluesky.`);
  }
}

/** Bluesky and everyone else: new records, or active accounts. */
function renderMix(report: HTMLElement, sky: Sky, lens: LensState): void {
  const tile = $(report, '.weather-mix');
  const a = lens.measure === 'accounts' ? sky.accounts : null;
  tag(tile, a ? 'accounts' : 'records', lens);
  const units = tile ? [...tile.querySelectorAll<HTMLElement>('[data-r-mix-unit]')] : [];
  const collections = $(report, '[data-r-collections-wrap]');
  if (a) {
    // the whole window's crowd, said with its window: the diversity tile beside it has an average minute's share
    const over = sky.window === 'now' ? '' : `over ${WINDOW_INFO[sky.window].words}, `;
    roll(report, '[data-r-ratio]', a.elsewhere <= 0 ? `${over}nobody active wrote with an app other than bluesky` : a.elsewhere * 2 > a.active ? `${over}most active accounts wrote with apps other than bluesky` : `${over}1 in ${Math.round(a.active / a.elsewhere).toLocaleString('en-US')} active accounts wrote with an app other than bluesky`);
    renderShare($(report, '[data-r-bar-bsky]'), $(report, '[data-r-bar-else]'), a.active > 0 ? (a.elsewhere / a.active) * 100 : 0);
    // someone can write to both, so the two sides are "only bluesky" and "other apps", which add up to everyone
    const only = Math.max(0, a.active - a.elsewhere);
    const both = Math.max(0, a.bluesky - only);
    setText(report, '[data-r-bsky-label]', 'only the bluesky app');
    setText(report, '[data-r-else-label]', 'other apps');
    count(report, '[data-r-bsky]', only, formatCount);
    count(report, '[data-r-else]', a.elsewhere, formatCount);
    count(report, '[data-r-total]', a.active, formatCount);
    roll(report, '[data-r-bsky-share]', formatShare(only, a.active));
    roll(report, '[data-r-else-share]', formatShare(a.elsewhere, a.active));
    for (const u of units) u.textContent = 'accounts';
    setText(report, '[data-r-total-words]', both > 0 ? `different accounts wrote something in all. ${formatCount(both)} of those on other apps wrote on bluesky too` : 'different accounts wrote something in all');
    if (collections) collections.hidden = true;
    return;
  }
  const r = sky.records;
  if (!r) return;
  const v = (x: number) => amountIn(x, lens.unit, sky.seconds);
  setText(report, '[data-r-bsky-label]', 'the bluesky app');
  setText(report, '[data-r-else-label]', 'other apps');
  roll(report, '[data-r-ratio]', ratioText(r));
  renderRatio($(report, '[data-r-bar-bsky]'), $(report, '[data-r-bar-else]'), r);
  count(report, '[data-r-bsky]', v(r.bluesky), formatAmount);
  count(report, '[data-r-else]', v(r.elsewhere), formatAmount);
  count(report, '[data-r-total]', v(r.perSecond), formatAmount);
  roll(report, '[data-r-bsky-share]', formatShare(r.bluesky, r.perSecond));
  roll(report, '[data-r-else-share]', formatShare(r.elsewhere, r.perSecond));
  for (const u of units) u.textContent = perWords(lens.unit);
  setText(report, '[data-r-total-words]', lens.unit === 'total' ? 'new records in all' : `${recordsPer(lens.unit)} in all`);
  if (collections) collections.hidden = sky.collections === null;
  if (sky.collections !== null) roll(report, '[data-r-collections]', sky.collections.toLocaleString('en-US'));
}

/** Elsewhere in the atmosphere: the busiest apps outside Bluesky, by records or by accounts. */
function renderElsewhere(report: HTMLElement, sky: Sky, lens: LensState): void {
  const tile = $(report, '.weather-apps');
  const byAcct = lens.measure === 'accounts' && sky.appsByAccounts !== null;
  tag(tile, byAcct ? 'accounts' : 'records', lens);
  const bars = topBars(
    byAcct
      ? sky.appsByAccounts!.map((x) => ({ label: appName(x.domain, x.collections), sub: x.collections.join(', '), perSecond: x.perSecond, count: x.count, value: formatCount(x.count), change: x.change }))
      : sky.apps.map((x) => ({ label: appName(x.domain, x.collections), sub: x.collections.join(', '), perSecond: x.perSecond, count: x.count, value: formatAmount(lens.unit === 'total' ? x.count : perUnit(x.perSecond, lens.unit)), change: x.change })),
  );
  // one style down a list: once any is past 100k, the thousands go compact too ("124.7k" over "94.4k", not "94,364")
  const shownOf = (b: Bar) => (byAcct || lens.unit === 'total' ? b.count : perUnit(b.perSecond, lens.unit));
  if (bars.some((b) => shownOf(b) >= 100_000)) for (const b of bars) if (shownOf(b) >= 1000) b.value = compactCount(shownOf(b));
  const list = $(report, '[data-r-apps]');
  if (list) renderBars(list, bars, sky.window === 'now' && !byAcct ? sky.seconds : undefined);
  const shown = bars.length;
  const empty = $(report, '[data-r-apps-empty]');
  const n = sky.appsHeard;
  if (empty) {
    empty.hidden = shown > 0;
    empty.textContent = sky.window !== 'now' ? `the station hasn't heard any other apps over ${WINDOW_INFO[sky.window].words} yet.` : (n ?? 0) > 0 ? APPS_TRICKLE : APPS_EMPTY;
  }
  roll(report, '[data-r-apps-count]', n === null ? (shown ? `top ${shown}` : '') : n === 0 ? '' : `${n} app${n === 1 ? '' : 's'} heard${n > shown ? `, top ${shown}` : ''}`);
  const what = byAcct ? 'active accounts' : lens.unit === 'total' ? 'new records in all' : recordsPer(lens.unit);
  const arrows = !shown || !sky.earlier ? '' : bars.some((b) => b.change) ? ` arrows compare with ${sky.earlier}.` : ` once the station has heard ${sky.earlier}, arrows show who's rising and falling.`;
  setText(report, '[data-r-apps-note]', shown ? `${what}.${arrows}` : '');
}

/** The tiles that always count records ("patterns and outlook") say so while the lens counts accounts. */
export function tagRecordsOnly(report: ParentNode, lens: LensState): void {
  for (const el of Array.from(report.querySelectorAll<HTMLElement>('[data-tag-records]'))) el.hidden = lens.measure !== 'accounts';
}

/** Every tile that follows the lens, from one sky. */
export function renderSky(report: HTMLElement, sky: Sky, lens: LensState = LENS_DEFAULT): void {
  tagRecordsOnly(report, lens);
  renderHeadline(report, sky, lens);
  renderDiversity(report, sky, lens);
  // screen readers hear the window's own index when the lens moves to one, not the live minute's from the first load
  // (the live one ticks every few seconds, so it's said once, by renderReport)
  if (sky.window !== 'now' && sky.diversity) setText(report, '[data-r-status]', `${WINDOW_INFO[sky.window].words}: diversity index ${formatIndex(sky.diversity.index)}, ${sky.diversity.level}.`);
  renderMix(report, sky, lens);
  renderElsewhere(report, sky, lens);
}

/**
 * A live reading: the weather you can see (the sky, the wind, the sun's rays) always, and
 * the tiles that follow the lens when it's on now. The stats tile keeps it for its minute.
 */
export function renderReport(report: HTMLElement, r: Reading, lens: LensState = LENS_DEFAULT): void {
  spinRays(report, recordsPerSecond(r));
  const sky = $(report, '[data-weather-sky]');
  if (sky && r.diversity) renderClouds(sky, cloudCount(r.diversity.index));
  // the weather you can see: wind, rain or snow (weather-hero.ts)
  const hero = $(report, '[data-weather-hero]');
  if (hero) hero.dataset.condition = r.condition;
  const air = $(report, '[data-weather-air]');
  if (air) renderAir(air, airNow(r.condition));
  if (lens.window === 'now') renderSky(report, skyOfReading(r), lens);
  renderHosts(report, r.hosts);

  // the last minute, unless the lens has moved its tile on to a longer window (weather-span.ts)
  const minute = $(report, '[data-s-tile]');
  if (minute) showLive(minute, r);

  if (report.dataset.state !== 'ready') setText(report, '[data-r-status]', `${CONDITION_TEXT[r.condition]}. diversity index ${r.diversity ? `${formatIndex(r.diversity.index)}, ${r.diversity.level}` : 'unknown'}.`);
  report.dataset.state = 'ready';
}

/** "1,797 independent, 90 bluesky's own": the active hosts, split. */
export function hostsSplit(h: Hosts): string {
  return `${formatCount(h.independent)} independent, ${formatCount(h.bluesky)} run by bluesky, of ${formatCount(h.listed)} the relay knows.`;
}

/** What the hosting diversity is made of, in a line: the share of accounts on independent hosts, and how spread out they are. */
export function hostsShare(h: Hosts): string {
  const total = h.accounts.bluesky + h.accounts.independent;
  if (h.accounts.independent <= 0) return `all ${formatCount(total)} accounts live on bluesky's hosts.`;
  const hosts = Math.max(1, Math.round(h.diversity.spread));
  return `${formatIndex(h.diversity.share)}% of ${compactCount(total)} accounts live on independent hosts, ${hosts === 1 ? 'nearly all on one' : `as spread out as ${hosts} hosts the same size`}.`;
}

/** How long ago the station counted them: "counted just now", "counted 7 minutes ago". */
export function hostsAge(measuredAt: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(measuredAt)) / 60_000));
  return minutes < 1 ? 'counted just now' : `counted ${minutes} minute${minutes === 1 ? '' : 's'} ago`;
}

/**
 * Where accounts live: the PDS hosts on the network, from the station's census of the
 * relay's list (every 10 minutes). It's a census, not a window, so it stays the latest
 * whatever the lens says, and the tile stays hidden until a reading carries one.
 */
export function renderHosts(report: HTMLElement, h: Hosts | undefined, now = Date.now()): void {
  const tile = $(report, '[data-r-hosts]');
  if (!tile || !h) return;
  tile.hidden = false;
  count(tile, '[data-h-active]', h.active, formatCount);
  roll(tile, '[data-h-split]', hostsSplit(h));
  setText(tile, '[data-h-age]', hostsAge(h.measuredAt, now));
  count(tile, '[data-h-index]', h.diversity.index, formatIndex);
  // and where that sits on its own scale, with words for it
  const level = hostingLevelOf(h.diversity.index);
  setText(tile, '[data-h-level]', level);
  setText(tile, '[data-h-level-text]', `${HOSTING_TEXT[level]}.`);
  const marker = $(tile, '[data-h-marker]');
  if (marker) {
    marker.hidden = false;
    marker.style.left = `${hostingPosition(h.diversity.index) * 100}%`;
  }
  const writing = $(tile, '[data-h-writing-wrap]');
  if (writing) writing.hidden = h.writing === null;
  if (h.writing) {
    count(tile, '[data-h-writing]', h.writing.bluesky + h.writing.independent, formatCount);
    setText(tile, '[data-h-writing-words]', h.writing.minutes >= 60 ? 'hosts that wrote in the last hour' : `hosts that wrote in the last ${h.writing.minutes} minutes`);
  }
  renderShare($(tile, '[data-h-bar-bsky]'), $(tile, '[data-h-bar-else]'), h.diversity.share);
  roll(tile, '[data-h-share]', hostsShare(h));
  const list = $(tile, '[data-h-top]');
  if (list) renderBars(list, h.top.slice(0, LIST_TOP).map((x) => ({ label: x.hostname, perSecond: x.accounts, count: x.accounts, value: compactCount(x.accounts) })), undefined);
  const quiet = $(tile, '[data-h-quiet]');
  if (quiet) {
    const words = quietWords(h);
    quiet.hidden = !words;
    quiet.textContent = words;
  }
  renderHostCensus(report, h);
}

/**
 * The hosts left out of the biggest, in words, or '' with none: big enough to rank, but
 * hardly anyone on them writes anything the network sees (server/atmosphere.ts Hosts.quiet).
 * By name, the ones that would have been among the ten with the most accounts; the rest, how many.
 */
export function quietWords(h: Hosts): string {
  const quiet = h.quiet ?? [];
  if (!quiet.length) return '';
  const ten = new Set(biggestByAccounts(h).map((x) => x.hostname));
  // always at least one: the first host passed over comes before the list is full
  const named = quiet.filter((x) => ten.has(x.hostname));
  const shown = named.length ? named : quiet.slice(0, 1);
  const rest = Math.max(h.quietCount ?? quiet.length, quiet.length) - shown.length;
  const parts = [...shown.map((x) => `${x.hostname} (${compactCount(x.accounts)})`), ...(rest > 0 ? [`${formatCount(rest)} smaller ${rest === 1 ? 'host' : 'hosts'}`] : [])];
  const listed = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)!}`;
  const one = shown.length + rest === 1;
  return `left out: ${listed}. ${one ? 'it holds' : 'they hold'} plenty of accounts, but on an average day this past week fewer than 1 in 1,000 of them wrote anything the network saw.`;
}

/** The TOP_HOSTS independent hosts with the most accounts, whoever's on them: the biggest and the quiet ones left out of them. */
export function biggestByAccounts(h: Hosts): Array<{ hostname: string; accounts: number }> {
  return [...h.top, ...(h.quiet ?? [])].sort((a, b) => b.accounts - a.accounts).slice(0, 10);
}

/** The size buckets' names, smallest first (server/atmosphere.ts HOST_SIZE_BOUNDS: 0, 1, ≤10, ≤100, ≤1,000, ≤10,000, more). */
export const HOST_SIZE_NAMES = ['empty', 'just one person', 'a household (2 to 10)', 'a village (11 to 100)', 'a town (101 to 1,000)', 'a city (1,001 to 10,000)', 'a metropolis (10,000+)'] as const;
const STATUS_NAMES: Record<string, string> = { active: 'online', idle: 'idle', offline: 'offline', throttled: 'throttled', banned: 'banned', other: 'something else' };

/**
 * The ten biggest independent hosts' share of the accounts on independent hosts (null without
 * any). By accounts alone: the quiet ones left out of the list hold their accounts all the same.
 */
export function topTenShare(h: Hosts): number | null {
  const ten = biggestByAccounts(h);
  if (h.accounts.independent <= 0 || ten.length === 0) return null;
  return (ten.reduce((t, x) => t + x.accounts, 0) / h.accounts.independent) * 100;
}

/**
 * The census tiles in where the atmosphere lives: the accounts by the size of host they
 * live on (or the hosts, from a station that doesn't send accounts yet), and the census
 * strip: hosts by top-level domain, and the relay's roll call. Each stays hidden without its part.
 */
export function renderHostCensus(report: HTMLElement, h: Hosts): void {
  const bar = (label: string, v: number, value = formatCount(v)): Bar => ({ label, perSecond: v, count: v, value });
  const sizes = $(report, '[data-p-sizes]');
  if (sizes) sizes.hidden = !h.sizes;
  if (h.sizes) {
    const list = $(report, '[data-p-size-list]');
    const by = h.sizeAccounts;
    // empty hosts hold nobody and aren't much to look at; the rest, smallest first
    if (list) {
      renderBars(
        list,
        h.sizes.slice(1).map((hosts, i) => {
          const label = HOST_SIZE_NAMES[i + 1]!;
          if (!by) return bar(label, hosts, `${formatCount(hosts)} hosts`);
          const accounts = by[i + 1] ?? 0;
          return { ...bar(label, accounts, `${compactCount(accounts)} accounts`), sub: `${formatCount(hosts)} host${hosts === 1 ? '' : 's'}` };
        }),
        undefined,
      );
    }
    setText(report, '[data-p-size-note]', by ? "the accounts on independent hosts, by how big a host they live on. bluesky's own hosts hold hundreds of thousands each." : "independent hosts by how many accounts live on them. bluesky's own hosts hold hundreds of thousands each.");
    const top = topTenShare(h);
    const ten = biggestByAccounts(h).length;
    setText(report, '[data-p-top10]', top === null ? '' : `the ${ten} biggest independent hosts hold ${formatIndex(top)}% of the accounts on independent hosts; the other ${formatCount(Math.max(0, h.independent - ten))} share the rest.`);
    const solo = h.sizes[1] ?? 0;
    setText(report, '[data-p-solo]', `${formatCount(solo)} independent host${solo === 1 ? ' holds' : 's hold'} just one account: someone running their own.`);
  }
  const tlds = $(report, '[data-p-tlds]');
  if (tlds) tlds.hidden = !h.tlds?.length;
  if (h.tlds?.length) {
    const list = $(report, '[data-p-tld-list]');
    if (list) renderBars(list, h.tlds.map((t) => ({ ...bar(`.${t.tld}`, t.hosts, `${formatCount(t.hosts)} hosts`), sub: `${compactCount(t.accounts)} accounts` })), undefined);
    const top = h.tlds[0]!;
    setText(report, '[data-p-tld-lede]', `.${top.tld} is the most popular ending, on ${formatCount(top.hosts)} of ${formatCount(h.independent)} independent hosts.`);
  }
  const roll = $(report, '[data-p-rollcall]');
  if (roll) roll.hidden = !h.statuses;
  if (h.statuses) {
    const list = $(report, '[data-p-roll-list]');
    const entries = Object.entries(h.statuses).filter(([, v]) => v > 0);
    if (list) renderBars(list, entries.map(([k, v]) => bar(STATUS_NAMES[k] ?? k, v)), undefined);
    // tangled's knots are left out of every count (atmosphere/src/knots.js)
    const knots = h.knots ? ` that's leaving out ${formatCount(h.knots)} tangled knot${h.knots === 1 ? '' : 's'}: git servers, whose "accounts" are repositories.` : '';
    setText(report, '[data-p-roll-lede]', `the relay has heard of ${formatCount(h.listed)} hosts. ${formatCount(h.statuses.active)} are up and about right now.${knots}`);
  }
  const census = $(report, '[data-p-census]');
  if (census) census.hidden = !h.tlds?.length && !h.statuses;
}

/** A window's tiles, from its history. */
export function renderWindow(report: HTMLElement, h: History, lens: LensState, now: number = Date.now()): void {
  renderSky(report, skyOfHistory(h, now), lens);
}

/** What a diversity index is made of, in a line: its share of accounts, and how spread out they are (Poe has the rest, EXPLAINERS). */
export function diversityParts(share: number, spread: number, active?: number, who = active ? `of ${formatCount(active)} active accounts` : 'of the accounts heard just now'): string {
  if (share <= 0) return `none ${who} wrote with apps other than bluesky.`;
  // spread is an effective number: as spread out as this many apps of the same size
  const apps = Math.max(1, Math.round(spread));
  return `${formatIndex(share)}% ${who} wrote with apps other than bluesky, ${apps === 1 ? 'nearly all in one app' : `as spread out as ${apps} apps the same size`}.`;
}

/**
 * What the tiles' "what's this?" buttons ask Poe ([data-poe-explain]), and its answers,
 * written ahead of time in its voice: the chat opens on them (src/poe/say.ts explain).
 * They're Poe's own words, so they follow its copy rules (src/poe/copy.ts): lowercase, no
 * em dashes, no emoji; a kaomoji only at the very end.
 */
export const EXPLAINERS: Record<string, Pick<PoeExplanation, 'question' | 'answer'>> = {
  diversity: {
    question: "what's the diversity index?",
    answer: [
      "it's how much of the atmosphere isn't bluesky, going by who's writing rather than how much. one account dumping a thousand records still only counts once.",
      '',
      'i multiply two things:',
      '- the percent of accounts active in a minute that wrote with lexicons outside `app.bsky.*` and `chat.bsky.*`',
      '- the square root of how many apps they\'re spread across. ten apps with the same number of people each count as ten, and one app with nearly everyone counts as about one',
      '',
      'so a crowd spread over lots of apps scores higher than the same crowd piled into one.',
      '',
      "for the last hour, day, week or month i show the average reading: each minute's, hour's or day's index, averaged. a whole week's crowd has tried more apps than any one minute's, so its own index would read high just for being long, and an average stays on the same scale as right now.",
      '',
      "it reads like the uv index: under 3 is low, 3 to 6 moderate, 6 to 8 high, 8 to 11 very high, and 11 and up extreme. a usual minute sits around 2 right now, so it's mostly bluesky out there. for now (◕‿◕)",
    ].join('\n'),
  },
  hosts: {
    question: 'what are pds hosts?',
    answer: [
      "a pds (personal data server) is where an account's records actually live. bluesky runs about ninety of them, and anyone else can run one too: a community, a company, or one person with a little server in a cupboard.",
      '',
      "every ten minutes i read the relay's list of every host it knows about:",
      '- online hosts are the ones the relay is happily listening to right now (the relay calls them active)',
      "- wrote lately means a host sent the relay anything since i last looked, within the hour",
      "- the accounts next to each host are every account it holds, active or not: the relay's count. quiet and deactivated accounts count too, so it's how big a host is, not how busy",
      "- the biggest hosts leave out any where fewer than 1 in 1,000 of their accounts wrote anything on an average day this past week. some hosts hold tens of thousands of accounts the relay counts but throttles, so nothing they write reaches anyone, and some hold accounts nobody uses any more. they're named under the list instead",
      "- tangled's knots don't count. they're git servers the relay lists alongside the hosts, and their \"accounts\" are git repositories, not people. i ask each host what it is once a week",
      "- liveliest counts the accounts on each host that actually wrote something that day. i keep a list of which independent host each account lives on (from each host's own list, kept up to date from the plc directory), so i can tell where everyone writing lives without keeping who they are",
      "- growing fastest counts people arriving: signing up, or moving their account in, from the plc directory. not the relay's count, which also goes up when a script makes thousands of accounts at once, or when a git server makes an identity for each of its repositories",
      "- new hosts are ones i hadn't seen before, as long as most of their accounts are new too. a server that's been running for years and only just turned up on the relay isn't new",
      "- hosting diversity works like the diversity index: the percent of accounts living outside bluesky's hosts, times the square root of how many hosts they're spread across. bluesky's own hosts count as one place. it has its own scale, and a long way to grow: early days below 10, taking root from 10, spreading from 25, well spread from 75, flourishing from 200. 10% of accounts across 100 hosts' worth would be 100",
      '',
      "it goes by where accounts live, not who's writing this minute, so it's its own number and moves slowly. a bigger number means more of the network lives somewhere other than bluesky (◕‿◕)",
    ].join('\n'),
  },
  arrivals: {
    question: 'where do new accounts come from?',
    answer: [
      "every account in the atmosphere gets an identity in the plc directory, a public log that says which pds it lives on. i read that log as it goes, so i can count new accounts as they arrive.",
      '',
      "- on bluesky's hosts: people signing up through the bluesky app",
      "- on independent hosts: people signing up anywhere else the relay listens to, like a community's own server or one somebody runs for themselves",
      "- own domain: new accounts that start out with a handle like yourname.com instead of one their host hands out",
      "- made in bulk: new accounts that arrive the way only a script makes them. people signing up, even a huge rush for a new app, build up and trail off: they see a post, take a minute or two to sign up, and keep coming for hours. a script switches on at full speed, keeps a machine's steady pace, stops dead and goes quiet, or fires off floods of ten in a few seconds, again and again. only runs like that count. i still count them, but apart, so a batch doesn't look like a crowd leaving bluesky",
      "- no handle: new identities that never had a handle, so nobody signs in to them. a git server makes one for each repository, say. i count those apart too",
      "- scripts i didn't catch in the act: once a host has made accounts in bulk, the rest of its sign-ups that month count as a script's too, and so does a day of a hundred or more on one host when nobody signs up there for the three days after. a crowd keeps coming; a script stops dead",
      '',
      "the numbers follow the window you pick, by utc day: today so far for the last minute, hour or 24 hours, or the last 7 or 30 days.",
      '',
      "sign-ups to hosts the relay doesn't carry don't count here. they go in the air quality instead (◕‿◕)",
    ].join('\n'),
  },
  signups: {
    question: 'how are sign-ups doing over time?',
    answer: [
      "it's every day of new accounts i've counted from the plc directory, the same way as new arrivals: on hosts the relay carries, less the ones a script made and identities with no handle.",
      '',
      "- the numbers are whole utc days, so today isn't in them yet. yesterday is set against the day before, the last 7 days against the 7 before, and the last 30 against the 30 before, once i've kept that long",
      "- the charts go day by day, with today as a dashed line out to where it's on pace to end up. once i've kept more than four months, they go week by week",
      '- the table goes back 7 days at a time from yesterday, each set against the 7 before',
      "- independent means people signing up on hosts outside bluesky's own servers",
      "- a shaded stretch, and anything starred, takes in accounts a script made on bluesky's own servers that my rules didn't catch. i found them reading the plc directory's log, and the line under the charts says what they were",
      '',
      "it doesn't follow the window you pick: it's always the whole history i've kept, up to a year (◕‿◕)",
    ].join('\n'),
  },
  winds: {
    question: 'what are migration winds?',
    answer: [
      "in the atmosphere you can pack up your account and move it to a different pds, and keep your handle, your posts and everyone who follows you. the plc directory notes every move, so i count them:",
      '',
      "- out of bluesky: an account moving from bluesky's hosts to an independent one",
      '- back in: the other way round',
      '- host to host: moving between two independent hosts',
      '',
      "when more blow out than back in, the wind is blowing out of bluesky. where they moved to takes in all of them, out of bluesky and host to host, and when a host takes nearly all its movers on one day i say so: that's usually someone moving a whole server, not a crowd. i note which host each mover left and which one they went to, so you can tap a host and see who's arriving and who's leaving. i only count moves between hosts the relay listens to (◕‿◕)",
    ].join('\n'),
  },
  smog: {
    question: "what's the air quality?",
    answer: [
      "anyone can make an identity in the plc directory pointing at any server at all, so lots of new identities land on hosts no relay carries: test servers, typos, and scripts making them by the hundred thousand.",
      '',
      "air quality is the share of each day's new identities that went somewhere like that. under 10% is clear, then hazy, smoggy from half, and thick smog from 90%. lately nearly all of it is one script, and when it pauses the sky clears.",
      '',
      "i don't count them as sign-ups: nobody can see what's on those hosts, so they're not people arriving. it's not the network's real weather, more like dust in the air. none of it reaches your feed (◕‿◕)",
    ].join('\n'),
  },
  readouts: {
    question: 'what do feels like, gusts, humidity and visibility mean?',
    answer: [
      "they're my take on a weather app's details, from the last minute, or whichever window the bar up top is on: the last hour, day, week or month:",
      '',
      "- feels like: new posts a second. likes and follows are most of the records, but posts are what you actually feel when you scroll",
      '- gusts: the busiest single second of the minute, or the busiest minute of the hour, or hour of the day or week. when a bot dumps a pile of records at once, it shows up here first',
      '- humidity: edits and deletions as a share of everything written. a muggy minute is one where people are second-guessing themselves',
      "- visibility: how many apps outside bluesky wrote anything. on a clear day you can see a long way past bluesky",
      '',
      "the little arrows say how each number did against the minute, hour, day, week or month before. none of these are official anything. i made them up, but the numbers are real (◕‿◕)",
    ].join('\n'),
  },
  forecast: {
    question: 'how does the forecast work?',
    answer: [
      "it's a real forecast, not just what's usual. three things go into it:",
      '',
      "- usual: what each hour of the day has looked like over the last two weeks, nudged toward that hour of the week once i've heard a few of them. i take the middle value, so one bot's burst doesn't become normal",
      "- running: how far the last day has run from usual. if the whole network is having a busy day, the forecast stays busy too",
      "- memory: how long a busy or quiet spell tends to last. right now's difference from usual fades out hour by hour, as fast as it has in the past",
      '',
      "then i play the next 12 hours forward a few hundred times, each hour wobbling by as much as my own past misses did. the shaded band is where 8 runs in 10 land, and the chance of a storm is how many runs went past 600 new records a second.",
      '',
      "network sunrise is when the usual day climbs past halfway between its quietest and busiest hours, and sunset is when it falls back. underneath, i keep score: how far off my forecasts for the next hour have been, against just going by usual (◕‿◕)",
    ].join('\n'),
  },
};

/** The tiles' "what's this?" buttons: Poe opens its chat on the answer. A button with no answer here stays hidden. */
export function bindExplainers(root: ParentNode): void {
  for (const button of Array.from(root.querySelectorAll<HTMLElement>('[data-poe-explain]'))) {
    const answer = EXPLAINERS[button.dataset.poeExplain ?? ''];
    button.hidden = !answer;
    if (!answer) continue;
    button.addEventListener('click', (event) => {
      explain({ ...answer, opener: button, via: event.detail === 0 ? 'keyboard' : 'pointer' });
    });
  }
}

// ---------- trends ----------

export type Range = 'hour' | 'day' | 'week' | 'month';

export interface HistoryPoint {
  t: string;
  seconds: number;
  creates: number;
  bluesky: number;
  elsewhere: number;
  posts: number;
  /** Bluesky's other big kinds of record, when the server sent them. */
  likes?: number;
  reposts?: number;
  follows?: number;
}

export interface HistoryApp {
  domain: string;
  creates: number;
  /** Its records in the earlier window (compare), when the server had them. */
  prevCreates?: number;
  collections: string[];
}

export interface History {
  range: Range;
  /** What its earlier window is: the stretch right before, or the same stretch a cycle ago (asked as ?vs=cycle). */
  vs?: Compare;
  points: HistoryPoint[];
  total: HistoryPoint;
  /** The busiest apps outside Bluesky over the range, when the server could get them. */
  apps?: HistoryApp[];
  /** How much of the range, and of the earlier window the apps are compared with, the station heard. */
  compare?: { seconds: number; prevSeconds: number; lagMs: number };
  /** Apps outside Bluesky heard each minute, hour, day or month. */
  appsOverTime?: { bucket: Bucket; points: Array<{ t: string; apps: number }> };
  /** Active accounts over the range and each bucket (server/weather-accounts.ts). */
  accounts?: HistoryAccounts;
  /** The PDS hosts over the range, from the station's censuses (server/weather-hosts.ts). */
  hosts?: HostHistory;
}

export interface AccountCounts {
  active: number;
  bluesky: number;
  elsewhere: number;
  /** The diversity index these accounts make (server/weather-accounts.ts), when the server sent it. */
  index?: number;
}

/** A range's average diversity reading and its parts. */
export interface TypicalDiversity {
  index: number;
  share: number;
  spread: number;
}

export interface HistoryAccounts {
  /** How much of the range, and of the earlier window, the station heard counting accounts. */
  seconds: number;
  prevSeconds: number;
  /** Everyone active over the whole range: fewer than the buckets add up to. */
  total: AccountCounts;
  /**
   * The range's diversity index as its average reading, bucket by bucket (server/weather-accounts.ts
   * typicalOf): what the tile and the trends say, since the whole range's index climbs with its length.
   */
  typical?: TypicalDiversity;
  /** Everyone active in the earlier window, and the seconds the station heard of it, when it kept their sketches. */
  prev?: AccountCounts & { seconds: number; typical?: TypicalDiversity };
  points: Array<AccountCounts & { t: string; seconds: number }>;
  apps: Array<{ domain: string; active: number; prevActive: number; collections: string[] }>;
}

export type Bucket = 'minute' | 'hour' | 'day' | 'month';
const BUCKET_MS: Record<Bucket, number> = { minute: 60_000, hour: 3600_000, day: 86_400_000, month: 32 * 86_400_000 };

export const RANGE_INFO: Record<Range, { spanMs: number; stepMs: number; words: string; earlier: string; time: Intl.DateTimeFormatOptions }> = {
  hour: { spanMs: 3600_000, stepMs: 60_000, words: 'the last hour', earlier: 'the hour before', time: { hour: 'numeric', minute: '2-digit' } },
  day: { spanMs: 24 * 3600_000, stepMs: 3600_000, words: 'the last 24 hours', earlier: 'the 24 hours before', time: { weekday: 'short', hour: 'numeric', minute: '2-digit' } },
  week: { spanMs: 7 * 86_400_000, stepMs: 3600_000, words: 'the last 7 days', earlier: 'the week before', time: { weekday: 'short', hour: 'numeric' } },
  month: { spanMs: 30 * 86_400_000, stepMs: 86_400_000, words: 'the last 30 days', earlier: 'the 30 days before', time: { month: 'short', day: 'numeric' } },
};

const BUCKET_WORDS: Record<Bucket, string> = { minute: 'minute', hour: 'hour', day: 'day', month: 'month' };
const BUCKET_OF: Record<Range, Bucket> = { hour: 'minute', day: 'hour', week: 'hour', month: 'day' };

const RANGES = Object.keys(RANGE_INFO) as Range[];

function isPoint(p: unknown): p is HistoryPoint {
  const r = p as Record<string, unknown>;
  const n = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x >= 0;
  return typeof r === 'object' && r !== null && typeof r.t === 'string' && Number.isFinite(Date.parse(r.t)) && n(r.seconds) && n(r.creates) && n(r.bluesky) && n(r.elsewhere) && n(r.posts);
}

const APP_NAME_RE = /^[a-z0-9][a-z0-9.-]{0,252}$/i;

function isApp(a: unknown): a is HistoryApp {
  const r = a as Record<string, unknown>;
  const n = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x >= 0;
  return (
    typeof r === 'object' &&
    r !== null &&
    typeof r.domain === 'string' &&
    APP_NAME_RE.test(r.domain) &&
    n(r.creates) &&
    (r.prevCreates === undefined || n(r.prevCreates)) &&
    Array.isArray(r.collections) &&
    r.collections.every((c) => typeof c === 'string' && APP_NAME_RE.test(c))
  );
}

export async function fetchHistory(range: Range, fetchImpl: typeof fetch = fetch, vs: Compare = 'before'): Promise<History | null> {
  try {
    const res = await fetchImpl(`${HISTORY_ENDPOINT}?range=${range}${vs === 'cycle' ? '&vs=cycle' : ''}`, { headers: { accept: 'application/json' } });
    if (!res.ok) return null;
    const body = (await res.json()) as { range?: unknown; points?: unknown; total?: unknown; apps?: unknown; compare?: unknown; appsOverTime?: unknown; accounts?: unknown; hosts?: unknown };
    if (body.range !== range || !Array.isArray(body.points) || !isPoint(body.total)) return null;
    const history: History = { range, ...(vs === 'cycle' ? { vs } : {}), points: body.points.filter(isPoint), total: body.total };
    if (Array.isArray(body.apps)) history.apps = body.apps.filter(isApp);
    const n = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;
    const c = body.compare as Record<string, unknown> | undefined;
    if (c && n(c.seconds) && n(c.prevSeconds) && n(c.lagMs)) history.compare = { seconds: c.seconds, prevSeconds: c.prevSeconds, lagMs: c.lagMs };
    const o = body.appsOverTime as Record<string, unknown> | undefined;
    if (o && typeof o.bucket === 'string' && Object.hasOwn(BUCKET_MS, o.bucket) && Array.isArray(o.points)) {
      history.appsOverTime = {
        bucket: o.bucket as Bucket,
        points: o.points.filter((p): p is { t: string; apps: number } => typeof p === 'object' && p !== null && typeof p.t === 'string' && Number.isFinite(Date.parse(p.t)) && n(p.apps)),
      };
    }
    const accounts = toAccounts(body.accounts);
    if (accounts) history.accounts = accounts;
    const hosts = toHostHistory(body.hosts);
    if (hosts) history.hosts = hosts;
    return history;
  } catch {
    return null;
  }
}

/** The accounts part of a history answer, checked field by field, or null. */
function toAccounts(x: unknown): HistoryAccounts | null {
  const n = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  const r = x as Record<string, unknown> | undefined;
  const isCounts = (c: unknown): c is AccountCounts => typeof c === 'object' && c !== null && n((c as AccountCounts).active) && n((c as AccountCounts).bluesky) && n((c as AccountCounts).elsewhere);
  if (typeof r !== 'object' || r === null || !n(r.seconds) || !n(r.prevSeconds) || !isCounts(r.total) || !Array.isArray(r.points) || !Array.isArray(r.apps)) return null;
  const withIndex = (c: AccountCounts): AccountCounts => ({ active: c.active, bluesky: c.bluesky, elsewhere: c.elsewhere, ...(n(c.index) ? { index: c.index } : {}) });
  const typicalOf = (v: unknown): TypicalDiversity | null => {
    const t = v as Record<string, unknown> | undefined;
    return typeof t === 'object' && t !== null && n(t.index) && n(t.share) && n(t.spread) ? { index: t.index, share: t.share, spread: t.spread } : null;
  };
  const prevRaw = typeof r.prev === 'object' && r.prev !== null ? (r.prev as Record<string, unknown>) : undefined;
  const prevTypical = typicalOf(prevRaw?.typical);
  const prev = isCounts(r.prev) && n(prevRaw?.seconds) ? { seconds: prevRaw.seconds, ...withIndex(r.prev), ...(prevTypical ? { typical: prevTypical } : {}) } : null;
  const typical = typicalOf(r.typical);
  return {
    seconds: r.seconds,
    prevSeconds: r.prevSeconds,
    total: withIndex(r.total),
    ...(typical ? { typical } : {}),
    ...(prev ? { prev } : {}),
    points: r.points
      .filter((p): p is HistoryAccounts['points'][number] => {
        const v = p as Record<string, unknown>;
        return isCounts(p) && typeof v.t === 'string' && Number.isFinite(Date.parse(v.t)) && n(v.seconds);
      })
      .map((p) => ({ t: p.t, seconds: p.seconds, ...withIndex(p) })),
    apps: r.apps
      .filter((a): a is HistoryAccounts['apps'][number] => {
        const v = a as Record<string, unknown>;
        return typeof v === 'object' && v !== null && typeof v.domain === 'string' && APP_NAME_RE.test(v.domain) && n(v.active) && n(v.prevActive) && Array.isArray(v.collections);
      })
      .map((a) => ({ ...a, collections: a.collections.filter((c) => typeof c === 'string' && APP_NAME_RE.test(c)) })),
  };
}

/**
 * How an app's accounts did against the earlier window. Accounts don't scale with time
 * (two hours hold far fewer than twice an hour's), so only when the station heard both
 * windows about as well; null otherwise.
 */
/** A rise: in percent, or past tripling in times ("↑ 12×"), which a reader takes in at a glance where "↑ 999+%" says nothing. */
export function rise(pct: number, earlier: string): NonNullable<Bar['change']> {
  if (pct < 200) return { text: `↑ ${pct}%`, words: `up ${pct}% on ${earlier}`, trend: 'up' };
  const times = Math.round(pct / 100 + 1);
  return { text: `↑ ${times > 999 ? '999+' : times}×`, words: `up ${times} times on ${earlier}`, trend: 'up' };
}

export function accountChange(app: HistoryAccounts['apps'][number], a: HistoryAccounts, earlier: string): Bar['change'] | null {
  if (a.seconds <= 0 || a.prevSeconds < a.seconds * 0.9 || a.prevSeconds > a.seconds * 1.1) return null;
  if (app.prevActive === 0) return { text: 'new', words: `nobody at all in ${earlier}`, trend: 'new' };
  const pct = Math.round((app.active / app.prevActive - 1) * 100);
  if (pct >= 15) return rise(pct, earlier);
  if (pct <= -15) return { text: `↓ ${-pct}%`, words: `down ${-pct}% on ${earlier}`, trend: 'down' };
  return { text: '→', words: `about the same as ${earlier}`, trend: 'steady' };
}

/** A diversity index within this of the earlier one reads as about the same. */
export const INDEX_STEADY = 0.05;

/**
 * The diversity index against the earlier window's, in percent. Like accounts, only when
 * the station heard both windows about as well; null otherwise.
 */
export function indexChange(a: HistoryAccounts, earlier: string): Change | null {
  const p = a.prev;
  // the average readings when both sides have them, as the tile shows; else the whole windows'
  const [now, was] = a.typical && p?.typical ? [a.typical.index, p.typical.index] : [a.total.index, p?.index];
  if (!p || now === undefined || was === undefined) return null;
  if (a.seconds <= 0 || p.seconds < a.seconds * 0.9 || p.seconds > a.seconds * 1.1) return null;
  const c = percentChange(now, was, earlier);
  // the index wanders a few percent on its own, so that much is the same sky
  return c && Math.abs(now / was - 1) < INDEX_STEADY ? { text: '→', words: `about the same as ${earlier}`, trend: 'steady' } : c;
}

/**
 * How an app did against the earlier window, by rate (the station may have heard more of
 * one window than the other). null when the earlier window is too thin to say.
 */
export function appChange(app: HistoryApp, compare: History['compare'], earlier: string): Bar['change'] | null {
  if (!compare || app.prevCreates === undefined || compare.seconds <= 0 || compare.prevSeconds < compare.seconds * 0.5) return null;
  if (app.prevCreates === 0) return { text: 'new', words: `none at all in ${earlier}`, trend: 'new' };
  const ratio = app.creates / compare.seconds / (app.prevCreates / compare.prevSeconds);
  const pct = Math.round((ratio - 1) * 100);
  if (pct >= 15) return rise(pct, earlier);
  if (pct <= -15) return { text: `↓ ${-pct}%`, words: `down ${-pct}% on ${earlier}`, trend: 'down' };
  return { text: '→', words: `about the same as ${earlier}`, trend: 'steady' };
}

/** Records and posts a second of a point (null when it covers nothing). */
export function ratesOf(p: HistoryPoint): { records: number | null; posts: number | null } {
  if (p.seconds <= 0) return { records: null, posts: null };
  return { records: p.creates / p.seconds, posts: p.posts / p.seconds };
}

export function trendSummary(h: History, unit: Unit = 'second'): string {
  const info = RANGE_INFO[h.range];
  const { records } = ratesOf(h.total);
  if (records === null) return `no readings yet for ${info.words}. the station fills this in as it goes.`;
  const covered = h.total.seconds < (info.spanMs / 1000) * 0.9 ? ` (from ${coverageWords(h.total.seconds)} of readings so far)` : '';
  const index = h.accounts && h.accounts.seconds > 0 ? (h.accounts.typical?.index ?? h.accounts.total.index) : undefined;
  const idx = index === undefined ? '' : `, diversity index ${formatIndex(index)}${h.accounts?.typical ? ` in an average ${BUCKET_WORDS[BUCKET_OF[h.range]]}` : ''}`;
  const amount = unit === 'total' ? `${formatAmount(h.total.creates)} new records` : `${rateIn(records, unit)} ${recordsPer(unit)}`;
  return `${info.words}${covered}: ${amount}${idx}.`;
}

export function accountSummary(h: History): string {
  const info = RANGE_INFO[h.range];
  const a = h.accounts;
  if (!a) return 'the account counts are hard to read right now. the records are still here.';
  if (a.seconds <= 0 || a.total.active <= 0) return `no account counts yet for ${info.words}. the station only just started counting accounts, and fills this in as it goes.`;
  const covered = a.seconds < (info.spanMs / 1000) * 0.9 ? ` (from ${coverageWords(a.seconds)} of counting so far)` : '';
  const share = (a.total.elsewhere / a.total.active) * 100;
  return `${info.words}${covered}: ${formatCount(a.total.active)} different accounts wrote something, ${formatIndex(share)}% of them with apps other than bluesky.`;
}

type TimeFormat = (t: number) => string;

function setChartTitle(section: HTMLElement, chart: string, title: string): void {
  setText(section, `[data-t-chart-title="${chart}"]`, title);
}

/** Starts the axis where the range starts, so a station that's new shows as a gap, not a short range. */
function lead(h: History, firstT: number | undefined, now: number, stepMs: number): ChartPoint[] {
  const start = now - RANGE_INFO[h.range].spanMs;
  return (firstT ?? now) - start > stepMs ? [{ t: start, v: null }] : [];
}

/** The range the trends draw for the lens's window: now has no history of its own, so it's the last hour. */
export const trendsRange = (window: Window): Range => (window === 'now' ? 'hour' : window);

/** A chart's step as a unit, for "total": each point's own count. */
const BUCKET_UNIT: Record<Bucket, RateUnit> = { minute: 'minute', hour: 'hour', day: 'day', month: 'day' };

/** The trends, by records or by accounts: the summary (for screen readers), two charts and apps heard. */
export function renderTrends(section: HTMLElement, h: History, now = Date.now(), measure: Measure = 'records', unit: Unit = 'second'): void {
  const info = RANGE_INFO[h.range];
  const fmt = new Intl.DateTimeFormat(undefined, info.time);
  const formatTime = (t: number) => fmt.format(new Date(t)).toLowerCase();
  section.dataset.measure = measure;
  setText(section, '[data-t-range]', info.words);
  if (measure === 'accounts') renderAccountTrends(section, h, now, formatTime);
  else renderRecordTrends(section, h, now, formatTime, unit);
  renderAppsOverTime(section, h, now, formatTime);
  // The charts say it all on screen; the sentence stays for screen readers, read out when the range changes.
  $(section, '[data-t-summary]')?.classList.add('visually-hidden');
  section.dataset.state = 'ready';
}

function renderRecordTrends(section: HTMLElement, h: History, now: number, formatTime: TimeFormat, unit: Unit): void {
  const info = RANGE_INFO[h.range];
  setText(section, '[data-t-summary]', trendSummary(h, unit));
  // "total" is each point's own count: new records each minute, hour or day
  const each = unit === 'total' ? BUCKET_UNIT[BUCKET_OF[h.range]] : null;
  const title = each ? `new records each ${each}` : recordsPer(unit as RateUnit);
  setChartTitle(section, 'records', title);
  setChartTitle(section, 'index', `diversity index each ${BUCKET_WORDS[BUCKET_OF[h.range]]}`);
  const per = each ? null : UNIT_SECONDS[unit as RateUnit];
  const rows = h.points.map((p) => ({ t: Date.parse(p.t), v: per === null ? (p.seconds > 0 ? p.creates : null) : ratesOf(p).records === null ? null : ratesOf(p).records! * per }));
  // the index goes by accounts, which come in buckets of their own
  const step = BUCKET_MS[BUCKET_OF[h.range]];
  const indexes = (h.accounts?.points ?? []).map((p) => ({ t: Date.parse(p.t), v: p.index ?? null }));
  const records = $(section, '[data-t-chart="records"]');
  const index = $(section, '[data-t-chart="index"]');
  // each step's own count dips while the newest step fills up, so that one is an estimate; a rate doesn't
  const recordPoints = [...lead(h, rows[0]?.t, now, info.stepMs), ...rows];
  const heardMs = (h.points[h.points.length - 1]?.seconds ?? 0) * 1000;
  if (records) renderChart(records, each ? projectLast(recordPoints, now, info.stepMs, { heardMs }) : recordPoints, { label: title, color: 'var(--weather-bsky)', format: formatAmount, formatTick: (v) => (v >= 10_000 ? compactCount(v) : formatRate(v)), formatTime, stepMs: info.stepMs });
  if (index) renderChart(index, [...lead(h, indexes[0]?.t, now, step), ...indexes], { label: 'diversity index', color: 'var(--weather-else)', format: formatIndex, formatTick: (v) => String(Number(v.toFixed(2))), formatTime, stepMs: step });
}

function renderAccountTrends(section: HTMLElement, h: History, now: number, formatTime: TimeFormat): void {
  const a = h.accounts;
  const bucket = BUCKET_OF[h.range];
  const step = BUCKET_MS[bucket];
  const each = `each ${BUCKET_WORDS[bucket]}`;
  setText(section, '[data-t-summary]', accountSummary(h));
  setChartTitle(section, 'records', `active accounts ${each}`);
  setChartTitle(section, 'index', 'share of accounts using other apps');
  const rows = (a?.points ?? []).map((p) => ({ ...p, t: Date.parse(p.t), share: p.active > 0 ? (p.elsewhere / p.active) * 100 : null }));
  // the newest bucket is still filling up: an estimate for its accounts, its share as it is so far
  const heardMs = (rows[rows.length - 1]?.seconds ?? 0) * 1000;
  const pts = (v: (r: (typeof rows)[number]) => number | null, scale: boolean): ChartPoint[] =>
    projectLast([...lead(h, rows[0]?.t, now, step), ...rows.map((r) => ({ t: r.t, v: v(r) }))], now, step, { scale, heardMs, exponent: a ? accountsExponent(a) : 1 });
  const active = $(section, '[data-t-chart="records"]');
  const share = $(section, '[data-t-chart="index"]');
  const percent = (v: number) => `${formatIndex(v)}%`;
  if (active) renderChart(active, pts((r) => r.active, true), { label: `active accounts ${each}`, color: 'var(--weather-bsky)', format: formatCount, formatTick: compactCount, formatTime, stepMs: step });
  if (share) renderChart(share, pts((r) => r.share, false), { label: 'share of accounts using other apps', color: 'var(--weather-else)', format: percent, formatTick: (v) => `${Number(v.toFixed(2))}%`, formatTime, stepMs: step });
}

/** The third chart: apps outside Bluesky heard each minute, hour, day or month. */
function renderAppsOverTime(section: HTMLElement, h: History, now: number, formatTime: (t: number) => string): void {
  const host = $(section, '[data-t-chart="apps"]');
  const card = host?.closest<HTMLElement>('.weather-chart-card');
  const o = h.appsOverTime;
  if (!host || !card) return;
  card.hidden = !o;
  if (!o) return;
  const step = BUCKET_MS[o.bucket];
  setText(card, '[data-t-apps-chart-title]', `apps heard each ${BUCKET_WORDS[o.bucket]}`);
  const start = now - RANGE_INFO[h.range].spanMs;
  // only buckets that start inside the range, as the records' rows do, so its axis starts with theirs (it began a day early)
  const points: ChartPoint[] = o.points.map((p) => ({ t: Date.parse(p.t), v: p.apps })).filter((p) => p.t >= start || o.bucket === 'minute');
  if ((points[0]?.t ?? now) - start > step) points.unshift({ t: start, v: null });
  // The newest bucket is still filling up; most apps turn up early in one, so it's not scaled, only marked so far.
  renderChart(host, projectLast(points, now, step, { scale: false }), { label: `apps heard each ${BUCKET_WORDS[o.bucket]}`, color: 'var(--weather-else)', format: (v) => String(Math.round(v)), formatTime, stepMs: step });
}

/** Histories by range, shared by the trends and the window's tiles: one request each, however many ask. */
export interface HistoryFeed {
  /** The range's history, from the last one if it's under `maxAgeMs` old, its arrows against the stretch before or (`vs`) a cycle ago. */
  get(range: Range, maxAgeMs?: number, vs?: Compare): Promise<History | null>;
}

export function createHistoryFeed(fetchImpl: typeof fetch = fetch): HistoryFeed {
  const kept = new Map<string, { at: number; history: History }>();
  const asking = new Map<string, Promise<History | null>>();
  return {
    get(range, maxAgeMs = 30_000, vs = 'before') {
      // a range with no cycle of its own is always against the stretch before, so it's one answer either way
      const v: Compare = vs === 'cycle' && EARLIER[range].cycle ? 'cycle' : 'before';
      const key = `${range}:${v}`;
      const had = kept.get(key);
      if (had && Date.now() - had.at < maxAgeMs) return Promise.resolve(had.history);
      const already = asking.get(key);
      if (already) return already;
      const asked = fetchHistory(range, fetchImpl, v).then((h) => {
        asking.delete(key);
        if (h) kept.set(key, { at: Date.now(), history: h });
        return h;
      });
      asking.set(key, asked);
      return asked;
    },
  };
}

/** How often a window's history is asked for again: every minute for the last hour, else every 5. */
export const historyRefreshMs = (range: Range) => (range === 'hour' ? 60_000 : 300_000);

/**
 * The first load, the lens's window and measure, and a refresh while the tab is visible
 * (historyRefreshMs). Switching records and accounts, or the unit, redraws what's
 * loaded: one answer has both. A refresh is quiet: the charts don't dim while it's out,
 * and if it fails the charts already drawn stay.
 */
export function initTrends(section: HTMLElement, feed: HistoryFeed, lens?: Lens): void {
  const view = () => lens?.get() ?? LENS_DEFAULT;
  let asked = 0;
  let shown: History | null = null;
  const draw = (h: History) => renderTrends(section, h, Date.now(), view().measure, view().unit);
  const load = async (quietly = false) => {
    const range = trendsRange(view().window);
    const mine = ++asked;
    const ready = section.dataset.state === 'ready';
    if (!(quietly && ready)) section.dataset.state = ready ? 'refreshing' : 'loading';
    const history = await feed.get(range, quietly ? historyRefreshMs(range) - 5_000 : 30_000, compareOf(view()));
    if (mine !== asked) return; // a newer range took over
    if (!history && quietly && ready && shown?.range === range) return;
    shown = history;
    if (history) draw(history);
    else {
      section.dataset.state = 'error';
      const summary = $(section, '[data-t-summary]');
      if (summary) {
        summary.textContent = 'the records are hard to read right now. try again in a bit.';
        summary.classList.remove('visually-hidden');
      }
    }
  };
  lens?.onChange((l, was) => {
    // the comparison doesn't change the charts, but the window's tiles ask for that answer, so the trends take the same one
    if (trendsRange(l.window) !== trendsRange(was.window) || compareOf(l) !== compareOf(was)) void load();
    else if (shown) draw(shown);
  });
  void load();
  const tick = () =>
    window.setTimeout(
      () => {
        if (document.visibilityState !== 'hidden') void load(true);
        tick();
      },
      historyRefreshMs(trendsRange(view().window)),
    );
  tick();
}

export function renderReportError(report: HTMLElement): void {
  if (report.dataset.state === 'ready') return;
  setText(report, '[data-r-cond]', ERROR_TEXT);
  $(report, '[data-r-cond]')?.removeAttribute('hidden');
  setText(report, '[data-r-status]', ERROR_TEXT);
  report.dataset.state = 'error';
}

export function init(root: ParentNode = document, fetchImpl: typeof fetch = fetch): void {
  const report = $(root, '[data-weather-report]');
  if (!report || report.dataset.weatherBound === 'true') return;
  report.dataset.weatherBound = 'true';
  let every = REFRESH_MS;
  const desk = createAlertDesk();
  bindHush(root, desk);
  bindExplainers(root);
  const lens = createLens();
  initLensDock(report, lens);
  initHostPanel(report, fetchImpl);
  bindLens(report, lens, { unitAlone: unitAloneOn(topicOf(report.ownerDocument)) });
  // the report's pages (/weather/<topic>), and sharing the one that's showing
  bindPageLinks(report, lens);
  bindShare(report);
  const feed = createHistoryFeed(fetchImpl);
  let watch: Watch | null = null;
  const hero = $(report, '[data-weather-hero]');
  if (hero) initHero(hero);
  let rainbowAt = -Infinity;
  // the busiest minute on record, from the almanac, raised by any live minute that beats it
  let record: number | null = null;
  let shown: Reading | null = null;
  // the last page's reading, until this one's comes (alerts only ever compare fresh ones)
  const stored = storedReading();
  if (stored) {
    shown = stored;
    renderReport(report, stored, lens.get());
  }
  const load = async () => {
    const reading = await fetchReading(fetchImpl);
    // the live reading's own say on how the station is doing; never a stored one's
    renderStation(report, reading);
    if (reading) {
      shown = reading;
      renderReport(report, reading, lens.get());
      // a storm that clears leaves a rainbow, now and then
      if (hero && clearedUp(watch?.condition, reading.condition) && Date.now() - rainbowAt >= RAINBOW_COOLDOWN_MS) {
        rainbowAt = Date.now();
        showRainbow(hero);
      }
      const next = alertsFor(watch, reading, REPORT_ARRIVAL_MIN);
      watch = next.watch;
      for (const a of next.alerts) desk.push(a);
      const beaten = recordAlert(record, reading);
      if (beaten) {
        desk.push(beaten);
        record = recordsPerSecond(reading);
      }
    } else if (lens.get().window === 'now') renderReportError(report);
    every = reading?.source === 'station' ? LIVE_REFRESH_MS : REFRESH_MS;
  };
  const tick = () =>
    window.setTimeout(async () => {
      if (document.visibilityState !== 'hidden') await load();
      tick();
    }, every);
  void load().then(tick);

  // a window: its history, shared with the trends, while the live reading keeps the sky turning
  let windowShown: History | null = null;
  let windowAsked = 0;
  const showWindow = async (quietly = false) => {
    const { window: w } = lens.get();
    const mine = ++windowAsked;
    if (w === 'now') {
      report.dataset.lensState = 'ready';
      if (shown) renderSky(report, skyOfReading(shown), lens.get());
      return;
    }
    if (!quietly) report.dataset.lensState = 'loading';
    const history = await feed.get(w, quietly ? historyRefreshMs(w) - 5_000 : 30_000, compareOf(lens.get()));
    if (mine !== windowAsked) return; // the lens moved on
    if (history) {
      windowShown = history;
      renderWindow(report, history, lens.get());
      report.dataset.lensState = 'ready';
    } else if (!quietly || windowShown?.range !== w) {
      report.dataset.lensState = 'error';
      setText(report, '[data-r-cond]', `${WINDOW_INFO[w].words} is hard to read right now. try again in a bit.`);
      $(report, '[data-r-cond]')?.removeAttribute('hidden');
    }
  };
  const minute = $(report, '[data-s-tile]');
  const span = minute ? initSpan(minute, fetchImpl, { span: spanFor(lens.get().window), unit: lens.get().unit, vs: compareOf(lens.get()), onChanges: (c) => renderHeadlineChange(report, c) }) : null;
  lens.onChange((l, was) => {
    span?.setSpan(spanFor(l.window));
    span?.setUnit(l.unit);
    span?.setVersus(compareOf(l));
    if (l.window !== was.window || compareOf(l) !== compareOf(was)) void showWindow();
    else if (l.window === 'now') {
      if (shown) renderSky(report, skyOfReading(shown), l);
    } else if (windowShown?.range === l.window) renderWindow(report, windowShown, l);
  });
  if (lens.get().window !== 'now') void showWindow();
  const windowTick = () =>
    window.setTimeout(
      async () => {
        if (document.visibilityState !== 'hidden' && lens.get().window !== 'now') await showWindow(true);
        windowTick();
      },
      historyRefreshMs(trendsRange(lens.get().window)),
    );
  windowTick();

  const trends = $(report, '[data-r-trends]');
  if (trends) initTrends(trends, feed, lens);
  initHostTrends(report, feed, lens, (list, bars) => renderBars(list, bars, undefined), watchHosts(desk));
  initSignupHistory(report, fetchImpl);
  const newApps = watchNewApps(desk);
  initAlmanac(
    report,
    fetchImpl,
    (a) => {
      newApps(a);
      const best = recordHigh(a)?.perSecond;
      if (best !== undefined) record = Math.max(record ?? 0, best);
    },
    lens,
  );
  initForecast(report, fetchImpl, readerTimeZone(), lens);
}

/** Alerts for apps the almanac lists as new that it didn't list last time (the first load only sets the scene). */
export function watchNewApps(desk: AlertDesk, tz = readerTimeZone()): (a: Almanac) => void {
  let known: Set<string> | null = null;
  return (a) => {
    const apps = a.newApps && !a.newApps.warmingUp ? a.newApps.apps : null;
    if (!apps) return;
    if (known) for (const app of apps) if (!known.has(app.domain)) desk.push(newAppAlert(app.domain, clock(app.firstSeen, tz)));
    known = new Set([...(known ?? []), ...apps.map((app) => app.domain)]);
  };
}

/** The "hush weather alerts" button in "how i measure it", kept in step with the desk. */
function bindHush(root: ParentNode, desk: AlertDesk): void {
  const button = $<HTMLButtonElement>(root, '[data-alerts-toggle]');
  if (!button) return;
  const show = (hushed: boolean) => {
    button.textContent = hushed ? 'turn weather alerts back on' : 'hush weather alerts';
  };
  show(desk.hushed);
  desk.onHushChange(show);
  button.addEventListener('click', () => (desk.hushed ? desk.unhush() : desk.hush()));
}
