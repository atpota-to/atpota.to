/**
 * The stream's chat on screen: the streamer's stream.place chat as it comes in from
 * Jetstream (chat.ts), in one of three styles (config.ts WIDGET_STYLES, data-style):
 *
 *   corner   a little box of the last CORNER_SHOWN messages, in any slot
 *   side     a strip down the left or right edge, the whole height (or short of Poe on
 *            its side), as many as fit, the newest at the bottom
 *   pop      no box: each message pops up and fades away after POP_MS, a few at a time
 *
 * Chat is other people's words, so it goes in through textContent only, one line each and
 * at most TEXT_MAX characters, links as plain text, avatars only from Bluesky's CDN. What
 * stream.place hides stays hidden here: a message its writer deleted, one the streamer
 * hid (place.stream.chat.gate), and everything from someone the streamer blocks
 * (app.bsky.graph.block in their repo, read every BLOCKS_MS) or told Poe to ignore.
 *
 * Names wear the colour their owner picked in stream.place chat (place.stream.chat.profile,
 * chat.ts) as stream.place itself shows it (streamplaceColor: softened, dark ones lifted),
 * so the overlay matches the chat on stream.place. That's made for a dark background, so
 * on the light theme's paper the few it would all but hide (MIN_LC) are taken just dark
 * enough to read, in the same hue. Without one, a name takes one of the overlay's HUES,
 * the same for that person every time.
 */

import { line } from './records';
import { listPublic } from './store';
import type { Rgb, Who } from './chat';

export const KEEP = 40;
export const CORNER_SHOWN = 6;
export const POP_SHOWN = 4;
export const POP_MS = 20_000;
export const POP_FADE_MS = 900;
export const TEXT_MAX = 300;
export const BLOCKS_MS = 10 * 60_000;
export const BLOCKS_MAX = 2000;
export const DEMO_MS = 3500;
/** How many colours handles take turns in (overlay.css .ov-chat [data-hue]). */
export const HUES = 6;

export const DEMO_CHAT: ReadonlyArray<readonly [string, string]> = [
  ['dame.is', 'hello hello! (◕‿◕)'],
  ['poe.atpota.to', 'the atmosphere is breezy today'],
  ['alice.mosphere.at', 'first time here, love the potato'],
  ['zschamis.com', '!weather'],
  ['xan.lol', 'what are we building today?'],
  ['plumber.flushes.app', 'just flushed. back to the stream'],
];

/** A colour for someone, the same every time. */
export function hueOf(did: string): number {
  let h = 0;
  for (const c of did) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % HUES;
}

type Theme = 'light' | 'dark';
type Triple = readonly [number, number, number];

/** The chat box's paper in each theme (tokens.css --paper), which names sit on in every style. */
export const PAPER: Readonly<Record<Theme, Triple>> = { light: [0xff, 0xfd, 0xf7], dark: [0x27, 0x1f, 0x15] };

/**
 * How readable a name must be on the light theme's paper before it's changed, as APCA
 * lightness contrast (Lc, 0 to about 106): 45 is APCA's floor for large or bold text.
 * stream.place's colours keep a lightness made for its dark chat, so on cream the bright
 * ones (its yellow, lime, amber, light green) fall to Lc 10 to 40 and all but vanish,
 * while the rest read at 50 or more and stay exactly as stream.place shows them.
 */
export const MIN_LC = 45;

/**
 * A colour as stream.place shows it in its chat, from its getRgbColor
 * (js/components/src/components/chat/chat-message.tsx): pulled 45% toward its own grey,
 * then, if its luma is under 110 (of 255), lifted toward white until it isn't.
 */
export function streamplaceColor(c: Rgb): Triple {
  let { red, green, blue } = c;
  const luma = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  red += (luma - red) * 0.45;
  green += (luma - green) * 0.45;
  blue += (luma - blue) * 0.45;
  if (luma < 110) {
    const t = (110 - luma) / (255 - luma || 1);
    red += (255 - red) * t;
    green += (255 - green) * t;
    blue += (255 - blue) * t;
  }
  return [red, green, blue].map((v) => Math.max(0, Math.min(255, Math.round(v)))) as unknown as Triple;
}

// APCA-W3 0.0.98G-4g, for text on a background: the sign says which is lighter.
const apcaY = (rgb: Triple) => {
  const [r, g, b] = rgb.map((v) => (v / 255) ** 2.4) as [number, number, number];
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  return y < 0.022 ? y + (0.022 - y) ** 1.414 : y;
};

/** APCA lightness contrast (Lc) of text on a background: about 106 for black on white, -108 for white on black. */
export function apca(text: Triple, bg: Triple): number {
  const yt = apcaY(text);
  const yb = apcaY(bg);
  if (Math.abs(yb - yt) < 0.0005) return 0;
  if (yb > yt) {
    const s = (yb ** 0.56 - yt ** 0.57) * 1.14;
    return s < 0.1 ? 0 : (s - 0.027) * 100;
  }
  const s = (yb ** 0.65 - yt ** 0.62) * 1.14;
  return s > -0.1 ? 0 : (s + 0.027) * 100;
}

// OKLCH (Björn Ottosson's OKLab, as lightness, chroma, hue): changing only L keeps a hue looking like itself.
const toLinear = (v: number) => {
  const s = v / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const fromLinear = (x: number) => Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055));

function toOklch(rgb: Triple): [number, number, number] {
  const [r, g, b] = rgb.map(toLinear) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, Math.hypot(a, bb), Math.atan2(bb, a)];
}

function linearOf(L: number, C: number, h: number): Triple {
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}

const inGamut = (rgb: Triple) => rgb.every((x) => x >= -1e-6 && x <= 1 + 1e-6);

/** An OKLCH colour in sRGB, giving up chroma (never lightness or hue) only as far as it must to fit. */
function fromOklch(L: number, C: number, h: number): Triple {
  let rgb = linearOf(L, C, h);
  if (!inGamut(rgb)) {
    let lo = 0;
    let hi = C;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(linearOf(L, mid, h))) lo = mid;
      else hi = mid;
    }
    rgb = linearOf(L, lo, h);
  }
  return rgb.map((x) => fromLinear(Math.min(1, Math.max(0, x)))) as unknown as Triple;
}

/**
 * Someone's picked colour as CSS for a theme: exactly as stream.place shows it, except on
 * the light paper where that wouldn't read (MIN_LC): then the same hue, only as much
 * darker as it takes.
 */
export function readable(c: Rgb, theme: Theme): string {
  const shown = streamplaceColor(c);
  const paper = PAPER[theme];
  const ok = (rgb: Triple) => Math.abs(apca(rgb, paper)) >= MIN_LC;
  let rgb = shown;
  if (theme === 'light' && !ok(shown)) {
    const [L, C, h] = toOklch(shown);
    // between its lightness and black, which always reads; `far` always does
    let near = L;
    let far = 0;
    for (let i = 0; i < 24; i++) {
      const mid = (near + far) / 2;
      if (ok(fromOklch(mid, C, h))) far = mid;
      else near = mid;
    }
    rgb = fromOklch(far, C, h);
  }
  return `rgb(${rgb.join(', ')})`;
}

const hex = (c: Rgb) => [c.red, c.green, c.blue].map((v) => v.toString(16).padStart(2, '0')).join('');

/** A message's name in its writer's chat colour, or back in their hue without one. */
function paint(li: HTMLElement, color: Rgb | null): void {
  if (color) {
    li.style.setProperty('--ov-who-light', readable(color, 'light'));
    li.style.setProperty('--ov-who-dark', readable(color, 'dark'));
    li.dataset.color = hex(color);
    delete li.dataset.hue;
  } else {
    li.style.removeProperty('--ov-who-light');
    li.style.removeProperty('--ov-who-dark');
    delete li.dataset.color;
    li.dataset.hue = String(hueOf(li.dataset.did ?? ''));
  }
}

export interface OnscreenChat {
  add(m: { did: string; rkey: string; text: string }, who: Who): void;
  /** Its writer deleted it, or the streamer hid it. */
  remove(did: string, rkey: string, forGood?: boolean): void;
  /** Someone changed their chat colour: their messages on screen take the new one. */
  recolor(did: string, color: Rgb | null): void;
  /** Accounts whose messages never show (the streamer's ignore list, as DIDs). */
  setSkip(dids: Set<string>): void;
  /** Starts reading the streamer's blocks, and keeps them current. */
  watchBlocks(streamer: string): void;
  demo(on: boolean): void;
}

export function mountOnscreenChat(el: HTMLElement, opts: { win?: Window; fetchImpl?: typeof fetch; now?: () => number } = {}): OnscreenChat {
  const win = opts.win ?? window;
  const fetchImpl = opts.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => win.fetch(input, init));
  const doc = el.ownerDocument;
  const list = el.querySelector<HTMLElement>('[data-ov-chat-list]')!;
  const empty = el.querySelector<HTMLElement>('[data-ov-chat-empty]');
  let skip = new Set<string>();
  let blocked = new Set<string>();
  const hidden = new Set<string>();
  let demoTimer: number | undefined;

  const key = (did: string, rkey: string) => `${did}/${rkey}`;
  const refresh = () => {
    if (empty) empty.hidden = list.childElementCount > 0;
    el.dataset.state = list.childElementCount > 0 ? 'ready' : 'empty';
  };
  const drop = (pred: (li: HTMLElement) => boolean) => {
    for (const li of [...list.children] as HTMLElement[]) if (pred(li)) li.remove();
    refresh();
  };

  const chat: OnscreenChat = {
    add(m, who) {
      const text = line(m.text, TEXT_MAX);
      const k = key(m.did, m.rkey);
      if (!text || skip.has(m.did) || blocked.has(m.did) || hidden.has(k) || [...list.children].some((li) => (li as HTMLElement).dataset.key === k)) return;
      const li = doc.createElement('li');
      li.className = 'ov-chat__msg';
      li.dataset.key = k;
      li.dataset.did = m.did;
      paint(li, who.color);
      if (who.avatar) {
        const img = doc.createElement('img');
        img.className = 'ov-chat__avatar';
        img.alt = '';
        img.src = who.avatar;
        img.referrerPolicy = 'no-referrer';
        li.append(img);
      } else {
        const blank = doc.createElement('span');
        blank.className = 'ov-chat__avatar ov-chat__avatar--blank';
        li.append(blank);
      }
      const words = doc.createElement('p');
      words.className = 'ov-chat__words';
      const name = doc.createElement('strong');
      name.className = 'ov-chat__who';
      name.textContent = who.handle ?? 'someone';
      const said = doc.createElement('span');
      said.className = 'ov-chat__text';
      said.textContent = text;
      words.append(name, ' ', said);
      li.append(words);
      list.append(li);
      while (list.childElementCount > KEEP) list.firstElementChild!.remove();
      // a popped-up message fades (is-old), then gives up its place (is-gone)
      win.setTimeout(() => li.classList.add('is-old'), POP_MS);
      win.setTimeout(() => li.classList.add('is-gone'), POP_MS + POP_FADE_MS);
      refresh();
    },
    remove(did, rkey, forGood = false) {
      const k = key(did, rkey);
      if (forGood) hidden.add(k);
      drop((li) => li.dataset.key === k);
    },
    recolor(did, color) {
      for (const li of list.children as HTMLCollectionOf<HTMLElement>) if (li.dataset.did === did) paint(li, color);
    },
    setSkip(dids) {
      skip = dids;
      drop((li) => skip.has(li.dataset.did ?? ''));
    },
    watchBlocks(streamer) {
      const read = async () => {
        const recs = await listPublic(streamer, 'app.bsky.graph.block', BLOCKS_MAX, fetchImpl);
        if (recs) {
          blocked = new Set(recs.map((r) => r.value.subject).filter((s): s is string => typeof s === 'string' && s.startsWith('did:')));
          drop((li) => blocked.has(li.dataset.did ?? ''));
        }
        win.setTimeout(() => void read(), BLOCKS_MS);
      };
      void read();
    },
    demo(on) {
      win.clearInterval(demoTimer);
      if (!on) return;
      let i = 0;
      const next = () => {
        const [handle, text] = DEMO_CHAT[i % DEMO_CHAT.length]!;
        chat.add({ did: `did:example:${handle}`, rkey: String(i++), text }, { handle: `@${handle}`, avatar: null, color: null });
      };
      next();
      next();
      demoTimer = win.setInterval(next, DEMO_MS);
    },
  };
  refresh();
  return chat;
}
