/**
 * rpg.actor sprites, read from the atmosphere: the actor.rpg.sprite record (record key
 * "self") that rpg.actor and the games built on it read, in anyone's own repo.
 *
 * The home page's walk-around tile (rpg-field.ts) uses this for Poe and for any visitor who
 * brings their own sprite. Poe's is at://did:plc:6qw63oash3jfnpykvpbwnq5z/actor.rpg.sprite/self,
 * written by mentions/ (npm run rpg-sprite). When the network can't answer, Poe comes from the
 * site's own copy in public/poe-sprite/ (drawn by branding/poe-sprite/render.mjs), which holds
 * the same bytes as the record's blobs.
 *
 * Who someone is comes from Slingshot's resolveMiniDoc: their DID, the handle checked both
 * ways, and their PDS, in one call. When Slingshot is down, it comes from the public AppView's
 * resolveHandle and their DID document. The record comes straight from their PDS, and each
 * sheet is that PDS's com.atproto.sync.getBlob, shown as an image and never read.
 *
 * From the record: spriteSheet; the grid (columns, rows, frameWidth, frameHeight, width,
 * height), with rpg.actor's baseline of 3 columns by 4 rows for what it leaves out; name;
 * animationSpeed; spriteBackdrop; and the faces, from emoteSheets (one whole sheet a face) or,
 * when a record has none, the older emotes object. A face whose grid isn't the main sheet's is
 * left out. Talk sheets and named animations aren't used.
 *
 * Every string from a record (a name, a face's label) reaches the page through textContent
 * or an attribute only, and every URL is built here from a checked DID, CID and https origin.
 */

export const RPG_SPRITE_NSID = 'actor.rpg.sprite';
export const POE_DID = 'did:plc:6qw63oash3jfnpykvpbwnq5z';
export const POE_HANDLE = 'poe.atpota.to';
/** The site's copy of Poe's sheets and the manifest that names them. */
export const POE_LOCAL = '/poe-sprite';
export const SLINGSHOT = 'https://slingshot.microcosm.blue';
export const APPVIEW = 'https://public.api.bsky.app';
export const PLC = 'https://plc.directory';
export const RPG_ACTOR = 'https://rpg.actor';

/** Per request. */
export const FETCH_TIMEOUT_MS = 6000;
/** For a sheet to load. */
export const IMAGE_TIMEOUT_MS = 8000;
/** The lexicon's default. */
export const DEFAULT_SPEED_MS = 200;
/** Generator sprites carry 18 faces; more than this is a record gone odd. */
export const MAX_FACES = 24;
/** The lexicon allows 10 MB a sheet. A walking sprite is a few KB; this is plenty. */
export const MAX_SHEET_BYTES = 2_000_000;
/** The lexicon's largest sheet. */
export const MAX_SHEET_PX = 4096;
export const MAX_LABEL = 32;

export const BACKDROPS = ['sunrise', 'sunset', 'twilight', 'clear'] as const;
export type Backdrop = (typeof BACKDROPS)[number];

/** What a record says about its grid. Anything it leaves out is worked out from the sheet. */
export interface Layout {
  columns?: number;
  rows?: number;
  frameWidth?: number;
  frameHeight?: number;
  width?: number;
  height?: number;
}

export interface Grid {
  columns: number;
  rows: number;
  frameWidth: number;
  frameHeight: number;
}

export interface Face {
  /** Lowercase, as in the record (neutral, blink, happy, ...). */
  name: string;
  /** The record's label for it, or its name. */
  label: string;
  url: string;
}

/** A sprite as its record (or the site's manifest) describes it, before the sheet has loaded. */
export interface SpriteSource {
  did: string;
  handle: string | null;
  /** The character's name from the record, if it gives one. */
  name: string | null;
  sheet: string;
  layout: Layout;
  /** Milliseconds a frame. */
  speed: number;
  backdrop: Backdrop | null;
  /** Neutral first, always: the main sheet when the record lists no neutral face. */
  faces: Face[];
  /** Read from the person's repo, or the site's own copy of Poe. */
  from: 'network' | 'local';
}

/** A sprite whose sheet has loaded, with the grid worked out. */
export interface Sprite extends SpriteSource {
  grid: Grid;
  /** The sheet's size in pixels. */
  width: number;
  height: number;
}

export interface Actor {
  did: string;
  handle: string | null;
  pds: string;
}

export type SpriteResult =
  | { kind: 'found'; sprite: Sprite }
  /** They exist, and have no sprite record. */
  | { kind: 'none'; actor: Actor }
  /** Nobody by that handle or DID. */
  | { kind: 'unknown' }
  /** network: a lookup failed. invalid: the record has no usable sheet. sheet: the sheet wouldn't load or doesn't fit its grid. */
  | { kind: 'error'; reason: 'network' | 'invalid' | 'sheet'; actor?: Actor };

export interface Deps {
  fetch: typeof fetch;
  /** The natural size of the image at `url`. Rejects when it won't load. */
  measure: (url: string) => Promise<{ width: number; height: number }>;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const whole = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

// --- identities -------------------------------------------------------------------

export const DID_RE = /^did:(?:plc:[a-z2-7]{24}|web:[a-z0-9-]+(?:\.[a-z0-9-]+)+)$/;
const HANDLE_RE = /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export const isDid = (value: string): boolean => DID_RE.test(value);
export const isHandle = (value: string): boolean => HANDLE_RE.test(value);

/**
 * A handle or DID out of what someone typed: "@dame.is", "dame.is", a DID, or a link to their
 * rpg.actor or Bluesky profile. Null when it's none of those.
 */
export function normalizeIdentifier(input: string): string | null {
  let value = input.trim();
  const link = /^(?:https?:\/\/)?(?:www\.)?(?:rpg\.actor\/@?|bsky\.app\/profile\/)([^/?#\s]+)/i.exec(value);
  if (link) value = decodeURIComponent(link[1]!);
  value = value.replace(/^@/, '');
  if (value.startsWith('did:')) return isDid(value) ? value : null;
  value = value.toLowerCase();
  return isHandle(value) ? value : null;
}

/** An https origin someone's PDS can be at: no credentials, a dotted name, not an IP address. */
export function pdsOrigin(value: unknown): string | null {
  try {
    const url = new URL(String(value));
    const host = url.hostname;
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    if (!host.includes('.') || /^[\d.]+$/.test(host) || host.startsWith('[')) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** Where a DID's document lives. */
export function didDocumentUrl(did: string): string | null {
  if (did.startsWith('did:plc:')) return `${PLC}/${did}`;
  const web = /^did:web:(.+)$/.exec(did);
  return web ? `https://${web[1]}/.well-known/did.json` : null;
}

/** The PDS a DID document names. */
export function pdsFromDidDoc(doc: unknown, did: string): string | null {
  if (!obj(doc) || doc.id !== did || !Array.isArray(doc.service)) return null;
  for (const s of doc.service) {
    if (!obj(s) || s.type !== 'AtprotoPersonalDataServer') continue;
    if (s.id !== '#atproto_pds' && s.id !== `${did}#atproto_pds`) continue;
    return pdsOrigin(s.serviceEndpoint);
  }
  return null;
}

class Unreachable extends Error {}

async function getJson(fetchImpl: typeof fetch, url: string): Promise<{ status: number; body: unknown }> {
  let res: Response;
  try {
    res = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout?.(FETCH_TIMEOUT_MS) });
  } catch {
    throw new Unreachable(url);
  }
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function viaSlingshot(id: string, fetchImpl: typeof fetch): Promise<Actor | null> {
  const { status, body } = await getJson(fetchImpl, `${SLINGSHOT}/xrpc/com.bad-example.identity.resolveMiniDoc?${new URLSearchParams({ identifier: id })}`);
  if (status === 400 || status === 404) return null;
  if (status !== 200 || !obj(body) || typeof body.did !== 'string' || !isDid(body.did)) throw new Unreachable('slingshot');
  const pds = pdsOrigin(body.pds);
  if (!pds) throw new Unreachable('slingshot: no pds');
  const said = typeof body.handle === 'string' ? body.handle.toLowerCase() : '';
  // handle.invalid is what a resolver says when the handle doesn't check out
  const handle = isHandle(said) && said !== 'handle.invalid' ? said : null;
  // Asked by handle, the handle has to be the one that came back (checked both ways); by DID, the DID.
  if (isDid(id) ? body.did !== id : handle !== id) return null;
  return { did: body.did, handle, pds };
}

async function viaDirectory(id: string, fetchImpl: typeof fetch): Promise<Actor | null> {
  let did = id;
  if (!isDid(id)) {
    const { status, body } = await getJson(fetchImpl, `${APPVIEW}/xrpc/com.atproto.identity.resolveHandle?${new URLSearchParams({ handle: id })}`);
    if (status === 400) return null;
    if (status !== 200 || !obj(body) || typeof body.did !== 'string' || !isDid(body.did)) throw new Unreachable('appview');
    did = body.did;
  }
  const docUrl = didDocumentUrl(did);
  if (!docUrl) return null;
  const { status, body } = await getJson(fetchImpl, docUrl);
  if (status === 404 || status === 410) return null;
  const pds = status === 200 ? pdsFromDidDoc(body, did) : null;
  if (!pds) throw new Unreachable('did document');
  return { did, handle: isDid(id) ? null : id, pds };
}

/**
 * Who a handle or DID is. Null when nobody is; throws when nothing could be reached to ask.
 * Slingshot first, and the AppView with the DID document when Slingshot is down.
 */
export async function resolveActor(id: string, fetchImpl: typeof fetch = fetch): Promise<Actor | null> {
  try {
    return await viaSlingshot(id, fetchImpl);
  } catch {
    return viaDirectory(id, fetchImpl);
  }
}

// --- the record -------------------------------------------------------------------

const CID_RE = /^b[a-z2-7]{50,100}$/;

/** A blob's CID, when it's a PNG the size of a sprite sheet. Takes the current form and the older { cid, mimeType }. */
export function blobCid(blob: unknown): string | null {
  if (!obj(blob)) return null;
  if (blob.mimeType !== undefined && blob.mimeType !== 'image/png') return null;
  if (typeof blob.size === 'number' && (blob.size <= 0 || blob.size > MAX_SHEET_BYTES)) return null;
  const ref = obj(blob.ref) ? blob.ref.$link : blob.cid;
  return typeof ref === 'string' && CID_RE.test(ref) ? ref : null;
}

export function blobUrl(pds: string, did: string, cid: string): string {
  return `${pds}/xrpc/com.atproto.sync.getBlob?${new URLSearchParams({ did, cid })}`;
}

export function recordUrl(pds: string, did: string): string {
  return `${pds}/xrpc/com.atproto.repo.getRecord?${new URLSearchParams({ repo: did, collection: RPG_SPRITE_NSID, rkey: 'self' })}`;
}

/** The grid fields a record (or one of its faces) gives, each only when it's in the lexicon's range. */
export function layoutOf(value: Json): Layout {
  const out: Layout = {};
  if (whole(value.columns, 1, 16)) out.columns = value.columns;
  if (whole(value.rows, 1, 16)) out.rows = value.rows;
  if (whole(value.frameWidth, 1, 512)) out.frameWidth = value.frameWidth;
  if (whole(value.frameHeight, 1, 512)) out.frameHeight = value.frameHeight;
  if (whole(value.width, 1, MAX_SHEET_PX)) out.width = value.width;
  if (whole(value.height, 1, MAX_SHEET_PX)) out.height = value.height;
  return out;
}

/** False when a face says its grid is something the main sheet's isn't. */
function sameGrid(face: Layout, main: Layout): boolean {
  return (Object.keys(face) as (keyof Layout)[]).every((k) => main[k] === undefined || face[k] === main[k]);
}

const FACE_NAME = /^[a-z][a-z0-9-]{0,31}$/;

function labelOf(value: unknown, name: string): string {
  if (typeof value !== 'string') return name;
  const label = value.replace(/\s+/g, ' ').trim();
  const chars = [...label];
  return chars.length ? chars.slice(0, MAX_LABEL).join('') : name;
}

/**
 * The faces a record lists, neutral first. `urlOf` turns a blob into a sheet's address (null
 * when it can't). emoteSheets wins; the emotes object is read only when there's no list.
 */
export function facesOf(value: Json, main: Layout, sheet: string, urlOf: (blob: unknown) => string | null): Face[] {
  const found: { name: string; label: unknown; blob: unknown; layout: Layout }[] = [];
  if (Array.isArray(value.emoteSheets) && value.emoteSheets.length) {
    for (const e of value.emoteSheets) {
      if (obj(e) && typeof e.name === 'string') found.push({ name: e.name, label: e.label, blob: e.emoteSheet, layout: layoutOf(e) });
    }
  } else if (obj(value.emotes)) {
    for (const [name, e] of Object.entries(value.emotes)) {
      if (obj(e)) found.push({ name, label: e.label, blob: e.emoteSheet, layout: layoutOf(e) });
    }
  }
  const faces: Face[] = [];
  const seen = new Set<string>();
  for (const f of found) {
    if (faces.length >= MAX_FACES) break;
    if (!FACE_NAME.test(f.name) || seen.has(f.name) || !sameGrid(f.layout, main)) continue;
    const url = urlOf(f.blob);
    if (!url) continue;
    seen.add(f.name);
    faces.push({ name: f.name, label: labelOf(f.label, f.name), url });
  }
  const neutral = faces.findIndex((f) => f.name === 'neutral');
  if (neutral > 0) faces.unshift(...faces.splice(neutral, 1));
  if (neutral < 0) faces.unshift({ name: 'neutral', label: 'normal', url: sheet });
  return faces;
}

const backdropOf = (v: unknown): Backdrop | null => ((BACKDROPS as readonly unknown[]).includes(v) ? (v as Backdrop) : null);
const speedOf = (v: unknown): number => (whole(v, 50, 2000) ? v : DEFAULT_SPEED_MS);
const nameOf = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? labelOf(v, '') || null : null);

/** What an actor.rpg.sprite record describes, or null when it has no usable sheet. */
export function spriteFromRecord(value: unknown, actor: Actor): SpriteSource | null {
  if (!obj(value)) return null;
  const cid = blobCid(value.spriteSheet);
  if (!cid) return null;
  const sheet = blobUrl(actor.pds, actor.did, cid);
  const layout = layoutOf(value);
  const urlOf = (blob: unknown) => {
    const c = blobCid(blob);
    return c ? blobUrl(actor.pds, actor.did, c) : null;
  };
  return {
    did: actor.did,
    handle: actor.handle,
    name: nameOf(value.name),
    sheet,
    layout,
    speed: speedOf(value.animationSpeed),
    backdrop: backdropOf(value.spriteBackdrop),
    faces: facesOf(value, layout, sheet, urlOf),
    from: 'network',
  };
}

const LOCAL_FILE = /^(?:[a-z0-9-]+\/)?[a-z0-9-]+\.png$/;

/**
 * Poe from the site's own manifest (public/poe-sprite/manifest.json, the one
 * mentions/src/rpg-sprite.js builds the record from). Null when it isn't one.
 */
export function spriteFromManifest(value: unknown, base = POE_LOCAL): SpriteSource | null {
  if (!obj(value) || typeof value.sheet !== 'string' || !LOCAL_FILE.test(value.sheet)) return null;
  const sheet = `${base}/${value.sheet}`;
  const layout = layoutOf(value);
  const emoteSheets = Array.isArray(value.emotes)
    ? value.emotes.filter(obj).map((e) => ({ name: e.name, label: e.label, emoteSheet: typeof e.file === 'string' && LOCAL_FILE.test(e.file) ? e.file : null }))
    : [];
  const urlOf = (file: unknown) => (typeof file === 'string' ? `${base}/${file}` : null);
  return {
    did: POE_DID,
    handle: POE_HANDLE,
    name: nameOf(value.name),
    sheet,
    layout,
    speed: speedOf(value.animationSpeed),
    backdrop: backdropOf(value.backdrop),
    faces: facesOf({ emoteSheets }, layout, sheet, urlOf),
    from: 'local',
  };
}

/**
 * The grid, from what the record says and the sheet's real size: rpg.actor's 3 columns by 4
 * rows unless it says otherwise, and frames that fill the sheet unless it gives their size.
 * Null when the frames don't fit on the sheet.
 */
export function gridFor(layout: Layout, natural: { width: number; height: number }): Grid | null {
  const { width, height } = natural;
  if (!whole(width, 1, MAX_SHEET_PX) || !whole(height, 1, MAX_SHEET_PX)) return null;
  const columns = layout.columns ?? 3;
  const rows = layout.rows ?? 4;
  const frameWidth = layout.frameWidth ?? Math.floor(width / columns);
  const frameHeight = layout.frameHeight ?? Math.floor(height / rows);
  if (frameWidth < 1 || frameHeight < 1 || frameWidth * columns > width || frameHeight * rows > height) return null;
  return { columns, rows, frameWidth, frameHeight };
}

/** The sheet for a face: its own, or the main one when the sprite hasn't got it. */
export function faceUrl(sprite: SpriteSource, name: string): string {
  return sprite.faces.find((f) => f.name === name)?.url ?? sprite.sheet;
}

/** What the page calls someone: their handle, else their sprite's name, else "someone". */
export function displayName(sprite: SpriteSource): string {
  return sprite.handle ? `@${sprite.handle}` : (sprite.name ?? 'someone');
}

// --- loading ----------------------------------------------------------------------

/** Loads an image and answers with its natural size. */
export function measureImage(url: string, timeoutMs = IMAGE_TIMEOUT_MS): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const timer = setTimeout(() => {
      img.src = '';
      reject(new Error('timed out'));
    }, timeoutMs);
    img.onload = () => {
      clearTimeout(timer);
      if (img.naturalWidth && img.naturalHeight) resolve({ width: img.naturalWidth, height: img.naturalHeight });
      else reject(new Error('empty image'));
    };
    img.onerror = () => {
      clearTimeout(timer);
      reject(new Error('did not load'));
    };
    img.decoding = 'async';
    img.src = url;
  });
}

export const defaultDeps: Deps = { fetch: (...args) => fetch(...args), measure: (url) => measureImage(url) };

/** Loads the sheet and works out the grid. Null when it won't load or doesn't fit. */
export async function finishSprite(source: SpriteSource, deps: Deps = defaultDeps): Promise<Sprite | null> {
  try {
    const natural = await deps.measure(source.sheet);
    const grid = gridFor(source.layout, natural);
    return grid ? { ...source, grid, width: natural.width, height: natural.height } : null;
  } catch {
    return null;
  }
}

/** Someone's sprite, by handle or DID. */
export async function fetchSprite(id: string, deps: Deps = defaultDeps): Promise<SpriteResult> {
  let actor: Actor | null;
  try {
    actor = await resolveActor(id, deps.fetch);
  } catch {
    return { kind: 'error', reason: 'network' };
  }
  if (!actor) return { kind: 'unknown' };
  let res: { status: number; body: unknown };
  try {
    res = await getJson(deps.fetch, recordUrl(actor.pds, actor.did));
  } catch {
    return { kind: 'error', reason: 'network', actor };
  }
  if (res.status === 404 || (res.status === 400 && obj(res.body) && res.body.error === 'RecordNotFound')) return { kind: 'none', actor };
  if (res.status !== 200 || !obj(res.body)) return { kind: 'error', reason: 'network', actor };
  const source = spriteFromRecord(res.body.value, actor);
  if (!source) return { kind: 'error', reason: 'invalid', actor };
  const sprite = await finishSprite(source, deps);
  return sprite ? { kind: 'found', sprite } : { kind: 'error', reason: 'sheet', actor };
}

/** Poe from the site's own copy. Null when even that won't load. */
export async function localPoe(deps: Deps = defaultDeps): Promise<Sprite | null> {
  try {
    const { status, body } = await getJson(deps.fetch, `${POE_LOCAL}/manifest.json`);
    const source = status === 200 ? spriteFromManifest(body) : null;
    return source ? await finishSprite(source, deps) : null;
  } catch {
    return null;
  }
}

/** Poe as its record says, from its own repo; the site's copy when that can't be read. */
export async function loadPoe(deps: Deps = defaultDeps): Promise<Sprite | null> {
  const result = await fetchSprite(POE_DID, deps).catch(() => null);
  if (result?.kind === 'found') return { ...result.sprite, handle: POE_HANDLE };
  return localPoe(deps);
}
