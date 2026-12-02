/**
 * What's happening on the stream, from Jetstream: messages in the streamer's stream.place
 * chat (place.stream.chat.message records whose `streamer` is them), new follows of the
 * streamer (app.bsky.graph.follow records whose `subject` is them), and the streamer's own
 * place.stream.livestream records: a new one is a stream going live, and one updated with
 * an `endedAt` is that stream over. And the streamer's own overlay settings
 * (to.atpota.poe.overlay) and scenes (to.atpota.poe.scene), so a change saved on the setup
 * page shows on stream at once. All
 * of them are public records in people's own repos, so the overlay needs no sign-in and no
 * stream.place API.
 *
 * Jetstream only filters by collection, so the follows come for the whole network (tens a
 * second, a few KB) and are picked out here. With follows off it asks for chat alone.
 *
 * And for the chat on screen (onscreen.ts): the chat messages' words and record keys, chat
 * messages deleted anywhere (someone taking theirs back), and the streamer's
 * place.stream.chat.gate records, which hide a message in their chat. And for the record
 * widgets (records.ts), any change to the streamer's own flushes, status, vitals or
 * teal.fm plays.
 *
 * And each chatter's place.stream.chat.profile (at "self"), the colour they picked for their
 * name in stream.place chat: read from their PDS the first time they speak, and kept current
 * by Jetstream when they change it. Like the follows, these come for the whole network (a
 * handful a day) and are used only for people already in the chat.
 *
 * Chat text is other people's words: Poe only reacts to it (a greeting, a command) and
 * names people by their handle. It reaches the screen only in the chat widget, when the
 * streamer turns it on, and only ever through textContent.
 */

import { RECORD_COLLECTIONS } from './records';
import { getPublic } from './store';

export const CHAT = 'place.stream.chat.message';
export const FOLLOW = 'app.bsky.graph.follow';
export const LIVESTREAM = 'place.stream.livestream';
/** The streamer's overlay settings (config.ts): a save shows on stream straight away. */
export const OVERLAY = 'to.atpota.poe.overlay';
/** The streamer's scenes (scenes.ts), each at its name. */
export const SCENE = 'to.atpota.poe.scene';
/** The streamer hiding a message in their chat. */
export const GATE = 'place.stream.chat.gate';
/** A chatter's own stream.place chat settings, at CHAT_PROFILE_RKEY: the colour of their name. */
export const CHAT_PROFILE = 'place.stream.chat.profile';
export const CHAT_PROFILE_RKEY = 'self';

/** Bluesky's us-east hosts share one address, so the fallback is in us-west (as server/atmosphere.ts). */
export const JETSTREAMS = ['wss://jetstream2.us-east.bsky.network/subscribe', 'wss://jetstream1.us-west.bsky.network/subscribe'] as const;

/** Reconnects back off from this to RETRY_MAX_MS. */
export const RETRY_MS = 2000;
export const RETRY_MAX_MS = 60_000;
/** Picks up where it left off if it was gone less than this, so nobody's hello is missed. */
const REWIND_MAX_US = 5 * 60 * 1_000_000;

export type Command = 'weather' | 'forecast' | 'apps' | 'pet' | 'poe';

export type StreamEvent =
  /** A chat message: its words are someone else's, unchecked beyond being a string. */
  | { kind: 'chat'; did: string; rkey: string; text: string; command: Command | null }
  /** A chat message deleted by whoever wrote it (for anyone's chat: matched by did and rkey). */
  | { kind: 'unchat'; did: string; rkey: string }
  /** The streamer hid a message in their chat. */
  | { kind: 'hide'; did: string; rkey: string }
  /** Someone (anyone, anywhere) saved their stream.place chat profile: its colour, or null for none. */
  | { kind: 'chatcolor'; did: string; color: Rgb | null }
  /** One of the streamer's own records that a record widget shows changed. */
  | { kind: 'record'; collection: string }
  | { kind: 'follow'; did: string }
  /** The streamer's stream: `rkey` tells one stream from the next; the title is theirs. */
  | { kind: 'live'; rkey: string; title: string | null }
  | { kind: 'ended'; rkey: string }
  /** The streamer saved new overlay settings (unchecked: config.ts fromRecord checks them). */
  | { kind: 'config'; rkey: string; value: unknown }
  /** The streamer saved a scene (unchecked: scenes.ts fromSceneRecord checks it). */
  | { kind: 'scene'; rkey: string; value: unknown };

const obj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** A colour as place.stream.chat.profile has it: each channel a whole number from 0 to 255. */
export interface Rgb {
  red: number;
  green: number;
  blue: number;
}

const channel = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 255;

/** The colour in a place.stream.chat.profile record's `color`, or null when it isn't a proper one. */
export function chatColor(color: unknown): Rgb | null {
  if (!obj(color)) return null;
  const { red, green, blue } = color;
  return channel(red) && channel(green) && channel(blue) ? { red, green, blue } : null;
}

/** The colours stream.place gives names in chat before their owners pick one, in its order (pkg/model/chat_message_default_colors.go). */
export const STREAMPLACE_DEFAULT_COLORS: readonly Rgb[] = Object.freeze(
  (
    [
      [244, 67, 54],
      [233, 30, 99],
      [156, 39, 176],
      [103, 58, 183],
      [63, 81, 181],
      [33, 150, 243],
      [3, 169, 244],
      [0, 188, 212],
      [0, 150, 136],
      [76, 175, 80],
      [139, 195, 74],
      [205, 220, 57],
      [255, 235, 59],
      [255, 193, 7],
      [255, 152, 0],
      [255, 87, 34],
      [121, 85, 72],
      [158, 158, 158],
      [96, 125, 139],
    ] as const
  ).map(([red, green, blue]) => Object.freeze({ red, green, blue })),
);

/**
 * The colour stream.place gives someone who has no chat profile record: one of its defaults,
 * picked by the 32-bit FNV-1a hash of their DID (pkg/model/chat_message.go, hashString).
 */
export function defaultColorOf(did: string): Rgb {
  let h = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(did)) h = Math.imul(h ^ byte, 0x01000193) >>> 0;
  return STREAMPLACE_DEFAULT_COLORS[h % STREAMPLACE_DEFAULT_COLORS.length]!;
}

/** "!weather", "!forecast", "!apps", "!pet", "!poe" at the start of a message (any case); anything else is chat. */
export function commandOf(text: string): Command | null {
  const m = /^\s*!(weather|forecast|apps|pet|poe)\b/i.exec(text);
  return m ? (m[1]!.toLowerCase() as Command) : null;
}

/** A Jetstream message as a stream event for `streamer`, or null when it's about someone else. */
export function eventFor(message: unknown, streamer: string): StreamEvent | null {
  if (!obj(message) || message.kind !== 'commit' || typeof message.did !== 'string') return null;
  const commit = message.commit;
  if (!obj(commit) || typeof commit.collection !== 'string') return null;
  if (commit.collection === CHAT_PROFILE) {
    // stream.place doesn't index a deleted chat profile, and keeps showing the last colour; so does the overlay
    if (commit.rkey !== CHAT_PROFILE_RKEY || commit.operation === 'delete') return null;
    return obj(commit.record) ? { kind: 'chatcolor', did: message.did, color: chatColor(commit.record.color) } : null;
  }
  const own = message.did === streamer && (RECORD_COLLECTIONS as readonly string[]).includes(commit.collection);
  if (commit.operation === 'delete') {
    if (commit.collection === CHAT && typeof commit.rkey === 'string') return { kind: 'unchat', did: message.did, rkey: commit.rkey };
    return own ? { kind: 'record', collection: commit.collection } : null;
  }
  if (!obj(commit.record)) return null;
  const record = commit.record;
  if (own) return { kind: 'record', collection: commit.collection };
  if (commit.collection === GATE) {
    const hidden = message.did === streamer && commit.operation === 'create' && typeof record.hiddenMessage === 'string' ? /^at:\/\/(did:[a-z]+:[a-zA-Z0-9._:%-]+)\/place\.stream\.chat\.message\/([a-zA-Z0-9._~:-]{1,512})$/.exec(record.hiddenMessage) : null;
    return hidden ? { kind: 'hide', did: hidden[1]!, rkey: hidden[2]! } : null;
  }
  if (commit.collection === OVERLAY) {
    return message.did === streamer && typeof commit.rkey === 'string' && (commit.operation === 'create' || commit.operation === 'update') ? { kind: 'config', rkey: commit.rkey, value: record } : null;
  }
  if (commit.collection === SCENE) {
    return message.did === streamer && typeof commit.rkey === 'string' && (commit.operation === 'create' || commit.operation === 'update') ? { kind: 'scene', rkey: commit.rkey, value: record } : null;
  }
  if (commit.collection === LIVESTREAM && message.did === streamer && typeof commit.rkey === 'string') {
    if (commit.operation === 'create' && record.endedAt === undefined) return { kind: 'live', rkey: commit.rkey, title: typeof record.title === 'string' && record.title.trim() ? record.title.trim().slice(0, 140) : null };
    if (commit.operation === 'update' && typeof record.endedAt === 'string') return { kind: 'ended', rkey: commit.rkey };
    return null;
  }
  if (commit.operation !== 'create') return null;
  if (commit.collection === CHAT && record.streamer === streamer && typeof record.text === 'string' && typeof commit.rkey === 'string') {
    return { kind: 'chat', did: message.did, rkey: commit.rkey, text: record.text, command: commandOf(record.text) };
  }
  if (commit.collection === FOLLOW && record.subject === streamer && message.did !== streamer) {
    return { kind: 'follow', did: message.did };
  }
  return null;
}

export function jetstreamUrl(host: string, follows: boolean, cursor?: number): string {
  const url = new URL(host);
  url.searchParams.append('wantedCollections', CHAT);
  url.searchParams.append('wantedCollections', LIVESTREAM);
  url.searchParams.append('wantedCollections', OVERLAY);
  url.searchParams.append('wantedCollections', SCENE);
  url.searchParams.append('wantedCollections', GATE);
  url.searchParams.append('wantedCollections', CHAT_PROFILE);
  for (const c of RECORD_COLLECTIONS) url.searchParams.append('wantedCollections', c);
  if (follows) url.searchParams.append('wantedCollections', FOLLOW);
  if (cursor !== undefined) url.searchParams.set('cursor', String(cursor));
  return url.toString();
}

export interface Listener {
  stop(): void;
}

type SocketCtor = new (url: string) => WebSocket;

/** Listens until stopped, reconnecting (and switching hosts) whenever the connection drops. */
export function listen(streamer: string, follows: boolean, onEvent: (e: StreamEvent) => void, Socket: SocketCtor = WebSocket, win: Window = window): Listener {
  let socket: WebSocket | null = null;
  let stopped = false;
  let tries = 0;
  let host = 0;
  let lastUs: number | undefined;
  let lastAt = 0;
  let timer: number | undefined;

  const connect = () => {
    if (stopped) return;
    const rewind = lastUs !== undefined && Date.now() - lastAt < REWIND_MAX_US / 1000 ? lastUs : undefined;
    const ws = new Socket(jetstreamUrl(JETSTREAMS[host % JETSTREAMS.length]!, follows, rewind));
    socket = ws;
    ws.onopen = () => {
      tries = 0;
    };
    ws.onmessage = (msg) => {
      if (typeof msg.data !== 'string') return;
      let data: unknown;
      try {
        data = JSON.parse(msg.data);
      } catch {
        return;
      }
      if (obj(data) && typeof data.time_us === 'number') {
        lastUs = data.time_us;
        lastAt = Date.now();
      }
      const event = eventFor(data, streamer);
      if (event) onEvent(event);
    };
    ws.onclose = () => {
      if (stopped || socket !== ws) return;
      socket = null;
      host += 1;
      const wait = Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** tries);
      tries += 1;
      timer = win.setTimeout(connect, wait);
    };
    ws.onerror = () => ws.close();
  };

  connect();
  return {
    stop() {
      stopped = true;
      win.clearTimeout(timer);
      socket?.close();
    },
  };
}

// ---------- who's who ----------

const APPVIEW = 'https://public.api.bsky.app/xrpc';
const HANDLE_RE = /^[a-z0-9][a-z0-9.-]{0,252}$/i;
/** Long handles are cut short on screen. */
export const HANDLE_MAX = 32;

/** "@dame.is", cut to HANDLE_MAX, or null for an account without a working handle. */
export function atHandle(handle: unknown): string | null {
  if (typeof handle !== 'string' || !HANDLE_RE.test(handle) || handle === 'handle.invalid') return null;
  return `@${handle.length > HANDLE_MAX ? `${handle.slice(0, HANDLE_MAX - 1)}…` : handle}`;
}

/** A DID for a handle or DID, or null if it can't be found. */
export async function resolveActor(actor: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  if (actor.startsWith('did:')) return actor;
  try {
    const res = await fetchImpl(`${APPVIEW}/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(actor)}`);
    if (!res.ok) return null;
    const body: unknown = await res.json();
    return obj(body) && typeof body.did === 'string' && body.did.startsWith('did:') ? body.did : null;
  } catch {
    return null;
  }
}

/** An avatar from Bluesky's image CDN, or null: nothing else is put on stream. */
export function avatarUrl(url: unknown): string | null {
  if (typeof url !== 'string' || url.length > 1000) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === 'cdn.bsky.app' ? u.toString() : null;
  } catch {
    return null;
  }
}

export interface Who {
  /** "@handle", or null for an account without a working one. */
  handle: string | null;
  avatar: string | null;
  /** Their name's colour in stream.place chat (the one they picked, or stream.place's default), or null when unknown. */
  color: Rgb | null;
}

export const NOBODY: Who = Object.freeze({ handle: null, avatar: null, color: null });

/**
 * How long someone's first message waits for their chat colour (two lookups: their DID
 * document, then their PDS) before it shows in the overlay's own colour for them. A slow
 * PDS's answer still arrives, for their next message.
 */
export const COLOR_WAIT_MS = 2000;

/** How many chat colours heard on Jetstream, from people not yet seen in this chat, are kept. */
export const HEARD_MAX = 2000;

export interface Names {
  (did: string): Promise<Who>;
  /**
   * They saved a new chat colour (from Jetstream): their next message has it. As in
   * stream.place's live chat, a message keeps the colour it came with, which is what
   * lets a colour that changes after every message (streamplace-pride) show as a rainbow.
   */
  recolor(did: string, color: Rgb | null): void;
}

/** Looks up handles, avatars and chat colours, remembering each one for the visit. */
export function createNames(fetchImpl: typeof fetch = fetch, waitMs: number = COLOR_WAIT_MS): Names {
  const known = new Map<string, Promise<Who>>();
  // colours from Jetstream for people not looked up yet: their first message needn't race their PDS
  const heard = new Map<string, Rgb | null>();
  const profile = (did: string): Promise<Who> =>
    fetchImpl(`${APPVIEW}/app.bsky.actor.getProfile?actor=${encodeURIComponent(did)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body: unknown) => (obj(body) ? { handle: atHandle(body.handle), avatar: avatarUrl(body.avatar), color: null } : NOBODY))
      .catch(() => NOBODY);
  const names = (did: string) => {
    const was = known.get(did);
    if (was) return was;
    if (heard.has(did)) {
      const c = heard.get(did)!;
      heard.delete(did);
      const who = profile(did).then((w) => ({ ...w, color: c }));
      known.set(did, who);
      return who;
    }
    // no record: the default stream.place gives them; a record it couldn't read: unknown
    const color = getPublic(did, CHAT_PROFILE, CHAT_PROFILE_RKEY, fetchImpl).then(
      (r) => (r === null ? defaultColorOf(did) : chatColor(r?.color)),
      () => null,
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>((resolve) => {
      timer = setTimeout(resolve, waitMs, undefined);
    });
    const who: Promise<Who> = Promise.all([profile(did), Promise.race([color, late])]).then(([w, c]) => {
      clearTimeout(timer);
      if (c !== undefined) return { ...w, color: c };
      // too slow for this message: the next one gets it, unless Jetstream has said since
      void color.then((slow) => {
        if (known.get(did) === who) known.set(did, Promise.resolve({ ...w, color: slow }));
      });
      return w;
    });
    known.set(did, who);
    return who;
  };
  return Object.assign(names, {
    recolor(did: string, color: Rgb | null) {
      const who = known.get(did);
      if (who) return void known.set(did, who.then((w) => ({ ...w, color })));
      heard.delete(did);
      heard.set(did, color);
      if (heard.size > HEARD_MAX) heard.delete(heard.keys().next().value!);
    },
  });
}
