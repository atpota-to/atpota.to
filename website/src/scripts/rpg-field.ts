/**
 * The home page's walk-around tile ([data-rpg], index.html): Poe as its rpg.actor sprite, in
 * a little pixel field, read from Poe's own repo (rpg-actor.ts).
 *
 * - Walking: with the field focused, the arrow keys or WASD walk whoever you're walking, and
 *   a click or tap anywhere in the field walks them there. The sheet's rows are down, left,
 *   right and up, and a step plays columns 0, 1, 2, 1 at the record's animationSpeed, as
 *   rpg.actor's dev guide lays it out. Standing still shows column 1.
 * - Poe on its own: left alone for IDLE_MS, Poe wanders about the field, a few steps at a
 *   time, and blinks now and then with its blink sheet.
 * - Faces: a button for each face the record lists (emoteSheets), each showing that sheet's
 *   front-facing frame. rpg.actor's own profile page has no control for faces, so this is
 *   the one place Poe's nine show up so far.
 * - Bringing your own: type a handle and that person's actor.rpg.sprite comes along. Then
 *   you walk your sprite, Poe tags along behind, and the faces are yours. The handle is kept
 *   in this browser (GUEST_KEY) so they're back next visit, until "send home". A reader
 *   signed in on the blog gets their handle filled in (reader.ts), never looked up unasked.
 *
 * Under reduced motion nothing moves unless you move it: Poe doesn't wander or blink, and a
 * sprite you bring pops in instead of walking in. Off screen, or in a hidden tab, Poe doesn't
 * wander either, and the loop only runs while someone is walking.
 *
 * The sprites are decoration ([aria-hidden]); the field is a focusable game region with a
 * label that says how to play, the faces are toggle buttons with the record's labels, and the
 * lookups report in a status line. Strings from records reach the page through textContent
 * and attributes only. Until Poe's sheet loads (or without JavaScript) the field shows a still
 * Poe drawn by CSS from the site's copy of the sheet.
 */

import { readReader } from './reader';
import {
  defaultDeps,
  displayName,
  faceUrl,
  fetchSprite,
  isDid,
  loadPoe,
  normalizeIdentifier,
  POE_DID,
  POE_HANDLE,
  type Deps,
  type Sprite,
  type SpriteResult,
} from './rpg-actor';

export type Dir = 'down' | 'left' | 'right' | 'up';
/** The rows of a sheet, top to bottom. */
export const DIRS: readonly Dir[] = ['down', 'left', 'right', 'up'];
/** The columns a step plays on a three-column sheet. */
export const WALK_CYCLE = [0, 1, 2, 1] as const;

/** How fast a sprite walks, in its own pixels a second (times its scale on screen). */
export const WALK_PX_S = 46;
/** Poe catching up with you walks a little faster. */
export const FOLLOW_BOOST = 1.15;
/** How long after you last walked before Poe wanders off on its own. */
export const IDLE_MS = 6000;
export const WANDER_MIN_MS = 2500;
export const WANDER_SPREAD_MS = 4500;
export const BLINK_MIN_MS = 2600;
export const BLINK_SPREAD_MS = 3800;
export const BLINK_MS = 150;
export const SAY_MS = 2800;
/** How much of the field's height is sky. Feet stay below it. */
export const HORIZON = 0.42;
/** Where Poe stands to start, as a share of the field's height (the CSS still stands there too). */
export const START_Y = 0.84;
/** The size of the field when it can't be measured. */
const FALLBACK_BOX = { width: 640, height: 280 };
const EDGE = 6;
/** Below the lowest feet: room for a name tag under them. */
const FOOT_ROOM = 26;

export const GUEST_KEY = 'atpotato:rpg-guest';

export const COPY = {
  looking: (who: string) => `looking for ${who}'s sprite…`,
  here: (name: string) => `${name} is here! you're walking now, and i'll tag along.`,
  back: (name: string) => `${name} is back. you're walking, and i'm following.`,
  none: (who: string) => `${who} hasn't made an rpg.actor sprite yet.`,
  unknown: (who: string) => `couldn't find ${who}. is that the right handle?`,
  network: "couldn't reach the atmosphere just now. try again in a bit?",
  sheet: (who: string) => `found ${who}'s sprite, but its sheet wouldn't load.`,
  invalid: (who: string) => `${who}'s sprite record has no sheet i can use.`,
  bad: "that doesn't look like a handle. something like alice.bsky.social?",
  poe: "that's me! bring your own sprite and we'll go for a walk.",
  home: 'back to just me. bring someone along any time.',
  itsMe: "that's me!",
  hi: (name: string) => `hi ${name}!`,
  hiAgain: (name: string) => `hi again ${name}!`,
};

// --- the rules, kept pure so they can be tested ------------------------------------

export interface Point {
  x: number;
  y: number;
}

export interface Bounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/** The sheet's row for a direction; the first row when the sheet hasn't got that many. */
export function rowFor(dir: Dir, rows: number): number {
  const row = DIRS.indexOf(dir);
  return row < rows ? row : 0;
}

/** The column to show: standing still is column 1 of three, and a step runs the walk cycle. */
export function columnFor(moving: boolean, walkedMs: number, speedMs: number, columns: number): number {
  const standing = columns === 3 ? 1 : 0;
  if (!moving || columns < 2) return standing;
  const tick = Math.floor(walkedMs / Math.max(1, speedMs));
  return columns === 3 ? WALK_CYCLE[tick % WALK_CYCLE.length]! : tick % columns;
}

/** Which way something moving by (dx, dy) faces. Standing still, or a dead-even diagonal, keeps `previous` where it can. */
export function dirFor(dx: number, dy: number, previous: Dir): Dir {
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ax < 1e-6 && ay < 1e-6) return previous;
  const horizontal: Dir = dx < 0 ? 'left' : 'right';
  const vertical: Dir = dy < 0 ? 'up' : 'down';
  if (Math.abs(ax - ay) < 1e-6) return previous === vertical ? vertical : horizontal;
  return ax > ay ? horizontal : vertical;
}

const KEY_DIRS: Readonly<Record<string, Dir>> = {
  arrowup: 'up',
  w: 'up',
  arrowdown: 'down',
  s: 'down',
  arrowleft: 'left',
  a: 'left',
  arrowright: 'right',
  d: 'right',
};

/** The direction a key walks, or null. */
export function keyDir(key: string): Dir | null {
  return KEY_DIRS[key.toLowerCase()] ?? null;
}

/** Where the held keys point, one unit long (diagonals too); zero when nothing is held or they cancel out. */
export function keyVector(held: ReadonlySet<Dir>): Point {
  const x = (held.has('right') ? 1 : 0) - (held.has('left') ? 1 : 0);
  const y = (held.has('down') ? 1 : 0) - (held.has('up') ? 1 : 0);
  const length = Math.hypot(x, y);
  return length ? { x: x / length, y: y / length } : { x: 0, y: 0 };
}

/** One step of at most `max` from `from` toward `to`. */
export function stepToward(from: Point, to: Point, max: number): Point & { arrived: boolean } {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.hypot(dx, dy);
  if (distance <= max) return { x: to.x, y: to.y, arrived: true };
  return { x: from.x + (dx / distance) * max, y: from.y + (dy / distance) * max, arrived: false };
}

/** The tallest a sprite shows, so a 48px frame is 3x, on the scenery's 3px grid, however tall the field grows. */
export const MAX_SPRITE_PX = 150;

/** How big a frame shows: whole pixels (a 48px frame is 3x), shrunk only when a frame is bigger than the room. */
export function scaleFor(frameHeight: number, fieldHeight: number): number {
  const target = Math.min(MAX_SPRITE_PX, fieldHeight * 0.52);
  if (frameHeight >= target) return Math.max(0.25, target / frameHeight);
  const whole = Math.max(1, Math.round(target / frameHeight));
  return whole * frameHeight > fieldHeight * 0.62 ? Math.max(1, whole - 1) : whole;
}

/** Where feet can go in a field this size, for a sprite this size on screen. */
export function boundsFor(field: { width: number; height: number }, sprite: { width: number; height: number }): Bounds {
  let minX = sprite.width / 2 + EDGE;
  let maxX = field.width - sprite.width / 2 - EDGE;
  if (minX > maxX) minX = maxX = field.width / 2;
  const minY = Math.min(field.height - FOOT_ROOM, field.height * HORIZON + sprite.height * 0.3);
  const maxY = Math.max(minY, field.height - FOOT_ROOM);
  return { minX, maxX, minY, maxY };
}

export function clampTo(bounds: Bounds, p: Point): Point {
  return { x: Math.min(bounds.maxX, Math.max(bounds.minX, p.x)), y: Math.min(bounds.maxY, Math.max(bounds.minY, p.y)) };
}

/** Where a follower stands: a step behind the leader, the way the leader is facing; beside them when the field's edge is in the way. */
export function followSpot(leader: Point, dir: Dir, gap: number, bounds: Bounds): Point {
  const behind: Record<Dir, Point> = {
    down: { x: leader.x, y: leader.y - gap * 0.45 },
    up: { x: leader.x, y: leader.y + gap * 0.45 },
    left: { x: leader.x + gap, y: leader.y },
    right: { x: leader.x - gap, y: leader.y },
  };
  const spot = clampTo(bounds, behind[dir]);
  if (Math.hypot(spot.x - leader.x, spot.y - leader.y) >= gap * 0.4) return spot;
  const left = clampTo(bounds, { x: leader.x - gap, y: leader.y });
  return Math.abs(left.x - leader.x) >= gap * 0.6 ? left : clampTo(bounds, { x: leader.x + gap, y: leader.y });
}

/** A spot for Poe to wander to: a few steps from where it is, somewhere in the field. */
export function wanderSpot(from: Point, bounds: Bounds, reach: number, random: () => number): Point {
  const angle = random() * Math.PI * 2;
  const distance = reach * (0.4 + random() * 0.6);
  return clampTo(bounds, { x: from.x + Math.cos(angle) * distance, y: from.y + Math.sin(angle) * distance * 0.5 });
}

// --- the tile -----------------------------------------------------------------------

interface Walker {
  sprite: Sprite;
  role: 'poe' | 'guest';
  x: number;
  y: number;
  dir: Dir;
  moving: boolean;
  /** Following: walks to wherever the leader's spot is now. */
  following: boolean;
  target: Point | null;
  walkedMs: number;
  /** The face picked for it. */
  face: string;
  /** A face for a moment: a blink, a hello. */
  flash: { face: string; until: number } | null;
  scale: number;
  el: HTMLElement;
  body: HTMLElement;
  bubble: HTMLElement;
  tag: HTMLElement;
  sayTimer?: number;
  blinkTimer?: number;
  /** Half the speech bubble's width, measured when it's shown. */
  bubbleHalf: number;
}

export interface RpgOptions {
  random?: () => number;
  now?: () => number;
  reducedMotion?: boolean;
  storage?: Storage | null;
}

/** What initRpgField hands back, so tests can drive it without a frame clock. */
export interface RpgField {
  readonly poe: Readonly<Pick<Walker, 'x' | 'y' | 'dir' | 'moving' | 'face' | 'target'>>;
  readonly guest: Readonly<Pick<Walker, 'x' | 'y' | 'dir' | 'moving' | 'face' | 'target'>> | null;
  /** Moves everything on by `ms`. */
  advance(ms: number): void;
  pickFace(name: string): void;
  bring(input: string): Promise<SpriteResult | null>;
  sendHome(): void;
}

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, className: string): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  node.className = className;
  return node;
}

/** "@handle" for a handle, the DID as it is. */
const who = (id: string) => (isDid(id) ? id : `@${id}`);

/**
 * Sets up the tile once. Resolves with the field's controls once Poe's sprite has loaded, or
 * null when there's no tile or no sprite to show (the still Poe stays).
 */
export async function initRpgField(root: ParentNode = document, deps: Deps = defaultDeps, opts: RpgOptions = {}): Promise<RpgField | null> {
  const tile = root.querySelector<HTMLElement>('[data-rpg]');
  const field = tile?.querySelector<HTMLElement>('[data-rpg-field]');
  if (!tile || !field || tile.dataset.rpgBound === 'true') return null;
  tile.dataset.rpgBound = 'true';
  const doc = tile.ownerDocument;
  const win = doc.defaultView ?? window;
  const random = opts.random ?? Math.random;
  const now = opts.now ?? (() => win.performance.now());
  const storage = opts.storage === undefined ? safeStorage() : opts.storage;
  const still = opts.reducedMotion ?? win.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

  const poeSprite = await loadPoe(deps);
  if (!poeSprite) {
    // nothing to walk: the still Poe stays, as a picture
    tile.dataset.state = 'error';
    field.removeAttribute('tabindex');
    field.removeAttribute('aria-roledescription');
    field.setAttribute('role', 'img');
    field.setAttribute('aria-label', 'poe standing in a field');
    return null;
  }

  const facesBox = tile.querySelector<HTMLElement>('[data-rpg-faces]');
  const faceList = tile.querySelector<HTMLElement>('[data-rpg-face-list]');
  const faceName = tile.querySelector<HTMLElement>('[data-rpg-face-name]');
  const form = tile.querySelector<HTMLFormElement>('[data-rpg-bring]');
  const input = tile.querySelector<HTMLInputElement>('[data-rpg-handle]');
  const join = tile.querySelector<HTMLButtonElement>('[data-rpg-join]');
  const status = tile.querySelector<HTMLElement>('[data-rpg-status]');
  const make = tile.querySelector<HTMLElement>('[data-rpg-make]');
  const homeButton = tile.querySelector<HTMLButtonElement>('[data-rpg-home]');
  const guestName = tile.querySelector<HTMLElement>('[data-rpg-guest-name]');

  let box = measure();
  const walkers: Walker[] = [];
  const held = new Set<Dir>();
  let driven: Walker;
  let lastInput = -Infinity;
  let visible = true;
  let raf = 0;
  let lastFrame = 0;
  let wanderTimer: number | undefined;
  let lookup = 0;
  /** Poe stays put while a guest walks in, and follows once you've walked them somewhere. */
  let guestMoved = false;

  function measure() {
    const width = field!.clientWidth || FALLBACK_BOX.width;
    const height = field!.clientHeight || FALLBACK_BOX.height;
    return { width, height };
  }

  const dims = (sprite: Sprite, scale: number) => ({ width: sprite.grid.frameWidth * scale, height: sprite.grid.frameHeight * scale });
  const shown = (w: Walker) => dims(w.sprite, w.scale);
  const boundsOf = (w: Walker) => boundsFor(box, shown(w));
  /** How far apart two sprites stand: frames have room around the character, so a little less than their widths. */
  const gapBetween = (a: { width: number }, b: { width: number }) => ((a.width + b.width) / 2) * 0.8;

  function size(w: Walker) {
    w.scale = scaleFor(w.sprite.grid.frameHeight, box.height);
    const { width, height } = shown(w);
    w.body.style.width = `${width}px`;
    w.body.style.height = `${height}px`;
    w.body.style.backgroundSize = `${w.sprite.width * w.scale}px ${w.sprite.height * w.scale}px`;
    const p = clampTo(boundsOf(w), w);
    w.x = p.x;
    w.y = p.y;
  }

  function paint(w: Walker) {
    const t = now();
    const face = w.flash && w.flash.until > t ? w.flash.face : w.face;
    const url = faceUrl(w.sprite, face);
    if (w.body.dataset.sheet !== url) {
      w.body.style.backgroundImage = `url("${url}")`;
      w.body.dataset.sheet = url;
    }
    const { grid, speed } = w.sprite;
    const { width, height } = shown(w);
    const column = columnFor(w.moving, w.walkedMs, speed, grid.columns);
    const row = rowFor(w.dir, grid.rows);
    w.body.style.backgroundPosition = `${-column * grid.frameWidth * w.scale}px ${-row * grid.frameHeight * w.scale}px`;
    w.el.style.transform = `translate(${Math.round(w.x - width / 2)}px, ${Math.round(w.y - height)}px)`;
    w.el.style.zIndex = String(Math.round(w.y));
    w.el.dataset.dir = w.dir;
    w.el.toggleAttribute('data-moving', w.moving);
    if (!w.bubble.hidden) keepBubbleIn(w);
  }

  function makeWalker(sprite: Sprite, role: Walker['role'], at: Point): Walker {
    const node = el(doc, 'div', `home-rpg__actor home-rpg__actor--${role}`);
    node.setAttribute('aria-hidden', 'true');
    const bubble = el(doc, 'p', 'home-rpg__bubble');
    bubble.hidden = true;
    const body = el(doc, 'div', 'home-rpg__sprite');
    const tag = el(doc, 'span', 'home-rpg__tag');
    tag.textContent = role === 'poe' ? 'poe' : displayName(sprite);
    node.append(bubble, body, tag);
    const w: Walker = { sprite, role, x: at.x, y: at.y, dir: 'down', moving: false, following: false, target: null, walkedMs: 0, face: 'neutral', flash: null, scale: 1, el: node, body, bubble, tag, bubbleHalf: 0 };
    field!.append(node);
    size(w);
    paint(w);
    preload(faceUrl(sprite, 'blink'));
    scheduleBlink(w);
    return w;
  }

  function preload(url: string) {
    try {
      const img = new win.Image();
      img.decoding = 'async';
      img.src = url;
    } catch {
      // no Image here: the face loads when it's first shown
    }
  }

  // --- the clock ---

  const frame = (cb: (t: number) => void): number =>
    typeof win.requestAnimationFrame === 'function' ? win.requestAnimationFrame(cb) : win.setTimeout(() => cb(now()), 16);

  function wake() {
    if (raf) return;
    lastFrame = now();
    raf = frame(tick);
  }

  function tick(t: number) {
    raf = 0;
    const dt = Math.min(64, Math.max(0, t - lastFrame));
    lastFrame = t;
    if (advance(dt)) raf = frame(tick);
  }

  /** Moves everyone on by `dt` ms. True while anyone is still walking. */
  function advance(dt: number): boolean {
    let busy = false;
    // whoever you're walking first, so Poe follows where they are now
    for (const w of [driven, ...walkers.filter((x) => x !== driven)]) busy = update(w, dt) || busy;
    for (const w of walkers) paint(w);
    return busy;
  }

  function update(w: Walker, dt: number): boolean {
    const speed = WALK_PX_S * w.scale * (w.following ? FOLLOW_BOOST : 1);
    const bounds = boundsOf(w);
    const before = { x: w.x, y: w.y };
    let moving = false;

    if (w === driven && held.size) {
      const v = keyVector(held);
      if (v.x || v.y) {
        const p = clampTo(bounds, { x: w.x + v.x * speed * (dt / 1000), y: w.y + v.y * speed * (dt / 1000) });
        w.x = p.x;
        w.y = p.y;
        w.dir = dirFor(v.x, v.y, w.dir);
        w.target = null;
        moving = true;
      }
    } else {
      const leader = w.role === 'poe' && driven !== w && guestMoved ? driven : null;
      if (leader) {
        const gap = gapBetween(shown(w), shown(leader));
        const apart = Math.hypot(leader.x - w.x, leader.y - w.y);
        // too far behind, or stood on: catch up, or step out of the way once they've stopped
        if (!w.following && (apart > gap * 1.3 || (apart < gap * 0.55 && !leader.moving))) w.following = true;
        if (w.following) w.target = followSpot(leader, leader.dir, gap, bounds);
      }
      if (w.target) {
        const step = stepToward(w, w.target, speed * (dt / 1000));
        w.dir = dirFor(step.x - w.x, step.y - w.y, w.dir);
        w.x = step.x;
        w.y = step.y;
        moving = !step.arrived;
        if (step.arrived) {
          w.target = null;
          w.following = false;
          if (leader) w.dir = dirFor(leader.x - w.x, leader.y - w.y, w.dir);
        }
      }
    }
    // stuck against the edge of the field: stand rather than walk on the spot
    if (moving && Math.hypot(w.x - before.x, w.y - before.y) < 0.01) {
      moving = false;
      w.target = null;
      w.following = false;
    }
    w.walkedMs = moving ? w.walkedMs + dt : 0;
    w.moving = moving;
    return moving;
  }

  // --- Poe on its own ---

  const active = () => visible && !doc.hidden;

  function scheduleWander() {
    if (still) return;
    win.clearTimeout(wanderTimer);
    wanderTimer = win.setTimeout(() => {
      const poe = walkers[0]!;
      if (active() && driven === poe && !poe.target && !held.size && now() - lastInput >= IDLE_MS) {
        // sometimes just turn and look about
        if (random() < 0.25) poe.dir = DIRS[Math.floor(random() * DIRS.length)]!;
        else poe.target = wanderSpot(poe, boundsOf(poe), box.width * 0.3, random);
        paint(poe);
        wake();
      }
      scheduleWander();
    }, WANDER_MIN_MS + random() * WANDER_SPREAD_MS);
  }

  function scheduleBlink(w: Walker) {
    if (still || !w.sprite.faces.some((f) => f.name === 'blink')) return;
    w.blinkTimer = win.setTimeout(() => {
      if (!walkers.includes(w)) return;
      if (active() && w.face === 'neutral' && !(w.flash && w.flash.until > now())) {
        w.flash = { face: 'blink', until: now() + BLINK_MS };
        paint(w);
        win.setTimeout(() => {
          if (w.flash?.face === 'blink') w.flash = null;
          paint(w);
        }, BLINK_MS);
      }
      scheduleBlink(w);
    }, BLINK_MIN_MS + random() * BLINK_SPREAD_MS);
  }

  /** Slides a speech bubble sideways so it stays over the field; its tail still points at the head. */
  function keepBubbleIn(w: Walker) {
    const left = w.x - w.bubbleHalf;
    const right = w.x + w.bubbleHalf;
    const shift = left < EDGE ? EDGE - left : right > box.width - EDGE ? box.width - EDGE - right : 0;
    w.bubble.style.setProperty('--shift', `${Math.round(shift)}px`);
  }

  function say(w: Walker, text: string, face?: string) {
    w.bubble.textContent = text;
    w.bubble.hidden = false;
    w.bubbleHalf = (w.bubble.offsetWidth || 0) / 2;
    if (face && w.sprite.faces.some((f) => f.name === face)) w.flash = { face, until: now() + SAY_MS };
    paint(w);
    win.clearTimeout(w.sayTimer);
    w.sayTimer = win.setTimeout(() => {
      w.bubble.hidden = true;
      if (face && w.flash?.face === face) w.flash = null;
      paint(w);
    }, SAY_MS);
  }

  // --- faces ---

  function renderFaces() {
    if (!faceList || !facesBox) return;
    const w = driven;
    const { grid } = w.sprite;
    // a frame at whole pixels where it fits in a 48px button, shrunk where it doesn't
    const s = grid.frameHeight <= 48 ? Math.floor(48 / grid.frameHeight) : 48 / grid.frameHeight;
    const column = columnFor(false, 0, w.sprite.speed, grid.columns);
    faceList.replaceChildren(
      ...w.sprite.faces.map((face) => {
        const button = el(doc, 'button', 'home-rpg__face');
        button.type = 'button';
        button.dataset.face = face.name;
        button.setAttribute('aria-label', face.label);
        button.title = face.label;
        button.setAttribute('aria-pressed', String(face.name === w.face));
        const thumb = el(doc, 'span', 'home-rpg__thumb');
        thumb.setAttribute('aria-hidden', 'true');
        thumb.style.width = `${grid.frameWidth * s}px`;
        thumb.style.height = `${grid.frameHeight * s}px`;
        thumb.style.backgroundImage = `url("${face.url}")`;
        thumb.style.backgroundSize = `${w.sprite.width * s}px ${w.sprite.height * s}px`;
        thumb.style.backgroundPosition = `${-column * grid.frameWidth * s}px 0px`;
        button.append(thumb);
        button.addEventListener('click', () => pickFace(face.name));
        return button;
      }),
    );
    facesBox.hidden = w.sprite.faces.length < 2;
    labelFace();
  }

  function labelFace() {
    const face = driven.sprite.faces.find((f) => f.name === driven.face);
    if (faceName) faceName.textContent = face ? face.label : '';
    for (const button of faceList?.querySelectorAll<HTMLButtonElement>('[data-face]') ?? []) {
      button.setAttribute('aria-pressed', String(button.dataset.face === driven.face));
    }
  }

  function pickFace(name: string) {
    if (!driven.sprite.faces.some((f) => f.name === name)) return;
    driven.face = name;
    driven.flash = null;
    // faces are drawn on the front and sides; from behind there's nothing to see
    if (driven.dir === 'up' && !driven.moving) driven.dir = 'down';
    labelFace();
    paint(driven);
  }

  // --- bringing someone along ---

  function setStatus(text: string, showMake = false) {
    if (status) status.textContent = text;
    if (make) make.hidden = !showMake;
  }

  function addGuest(sprite: Sprite, again: boolean) {
    removeGuest();
    const poe = walkers[0]!;
    const room = dims(sprite, scaleFor(sprite.grid.frameHeight, box.height));
    const bounds = boundsFor(box, room);
    // to Poe's left, or its right when Poe is too near the left edge
    let spot = clampTo(bounds, { x: poe.x - gapBetween(room, shown(poe)) * 1.1, y: poe.y });
    if (poe.x - spot.x < gapBetween(room, shown(poe)) * 0.6) spot = clampTo(bounds, { x: poe.x + gapBetween(room, shown(poe)) * 1.1, y: poe.y });
    // walking in from the edge on their side
    const fromRight = spot.x > poe.x;
    const start = still ? spot : { x: fromRight ? bounds.maxX : bounds.minX, y: spot.y };
    const guest = makeWalker(sprite, 'guest', start);
    guest.dir = still ? dirFor(poe.x - spot.x, 0, 'down') : fromRight ? 'left' : 'right';
    if (!still) guest.target = spot;
    walkers.push(guest);
    driven = guest;
    guestMoved = false;
    field!.classList.add('has-guest');
    poe.dir = dirFor(guest.x - poe.x, guest.y - poe.y, poe.dir);
    say(poe, again ? COPY.hiAgain(displayName(sprite)) : COPY.hi(displayName(sprite)), 'happy');
    renderFaces();
    if (guestName) guestName.textContent = displayName(sprite);
    if (homeButton) homeButton.hidden = false;
    paint(guest);
    wake();
  }

  function removeGuest() {
    const guest = walkers.find((w) => w.role === 'guest');
    if (!guest) return;
    walkers.splice(walkers.indexOf(guest), 1);
    win.clearTimeout(guest.sayTimer);
    win.clearTimeout(guest.blinkTimer);
    guest.el.remove();
    const poe = walkers[0]!;
    driven = poe;
    poe.following = false;
    poe.target = null;
    field!.classList.remove('has-guest');
    if (homeButton) homeButton.hidden = true;
    renderFaces();
  }

  function remember(id: string | null) {
    try {
      if (id) storage?.setItem(GUEST_KEY, id);
      else storage?.removeItem(GUEST_KEY);
    } catch {
      // storage blocked or full: they won't be back next visit, which is fine
    }
  }

  async function bring(raw: string, again = false): Promise<SpriteResult | null> {
    const id = normalizeIdentifier(raw);
    if (!id) {
      setStatus(COPY.bad);
      return null;
    }
    if (id === POE_HANDLE || id === POE_DID) {
      setStatus(COPY.poe);
      say(walkers[0]!, COPY.itsMe, 'kawaii');
      return null;
    }
    const mine = ++lookup;
    setStatus(COPY.looking(who(id)));
    form?.setAttribute('aria-busy', 'true');
    if (join) join.disabled = true;
    const result = await fetchSprite(id, deps).catch((): SpriteResult => ({ kind: 'error', reason: 'network' }));
    if (mine !== lookup) return result;
    form?.removeAttribute('aria-busy');
    if (join) join.disabled = false;
    // someone kept from an earlier visit who can't come now: quietly, and forget them unless it was the network
    if (again && result.kind !== 'found') {
      if (result.kind !== 'error' || result.reason !== 'network') remember(null);
      setStatus('');
      return result;
    }
    const name = result.kind === 'found' ? displayName(result.sprite) : who(result.kind !== 'unknown' && result.actor?.handle ? result.actor.handle : id);
    switch (result.kind) {
      case 'found':
        addGuest(result.sprite, again);
        remember(id);
        setStatus(again ? COPY.back(name) : COPY.here(name));
        break;
      case 'none':
        setStatus(COPY.none(name), true);
        break;
      case 'unknown':
        setStatus(COPY.unknown(name));
        break;
      default:
        setStatus(result.reason === 'network' ? COPY.network : result.reason === 'sheet' ? COPY.sheet(name) : COPY.invalid(name));
    }
    return result;
  }

  function sendHome() {
    if (!walkers.some((w) => w.role === 'guest')) return;
    removeGuest();
    remember(null);
    setStatus(COPY.home);
    lastInput = now();
  }

  // --- input ---

  field.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const dir = keyDir(event.key);
    if (!dir) return;
    event.preventDefault();
    held.add(dir);
    lastInput = now();
    driven.target = null;
    if (driven.role === 'guest') guestMoved = true;
    wake();
  });
  field.addEventListener('keyup', (event) => {
    const dir = keyDir(event.key);
    if (!dir) return;
    held.delete(dir);
    // one more tick: Poe may need to step out of the way of someone who just stopped
    wake();
  });
  field.addEventListener('blur', () => held.clear());
  doc.addEventListener('visibilitychange', () => held.clear());

  field.addEventListener('click', (event) => {
    const rect = field.getBoundingClientRect();
    driven.target = clampTo(boundsOf(driven), { x: event.clientX - rect.left, y: event.clientY - rect.top });
    lastInput = now();
    if (driven.role === 'guest') guestMoved = true;
    field.focus({ preventScroll: true });
    wake();
  });

  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    void bring(input?.value ?? '');
  });
  homeButton?.addEventListener('click', () => {
    sendHome();
    input?.focus();
  });

  const resize = () => {
    box = measure();
    for (const w of walkers) size(w);
    for (const w of walkers) paint(w);
  };
  if (typeof win.ResizeObserver === 'function') new win.ResizeObserver(resize).observe(field);
  else win.addEventListener('resize', resize);
  if (typeof win.IntersectionObserver === 'function') {
    new win.IntersectionObserver((entries) => {
      visible = entries.some((entry) => entry.isIntersecting);
    }).observe(tile);
  }

  // --- start ---

  if (poeSprite.backdrop) field.dataset.backdrop = poeSprite.backdrop;
  field.dataset.spriteSource = poeSprite.from;
  const poe = makeWalker(poeSprite, 'poe', { x: box.width / 2, y: box.height * START_Y });
  walkers.push(poe);
  driven = poe;
  tile.querySelector('[data-rpg-still]')?.remove();
  tile.dataset.state = 'ready';
  if (form) form.hidden = false;
  renderFaces();
  scheduleWander();

  let saved: string | null = null;
  try {
    saved = storage?.getItem(GUEST_KEY) ?? null;
  } catch {
    saved = null;
  }
  const savedId = saved ? normalizeIdentifier(saved) : null;
  if (input) input.value = savedId ?? readReader() ?? '';
  if (savedId) void bring(savedId, true);

  const view = (w: Walker) => ({ x: w.x, y: w.y, dir: w.dir, moving: w.moving, face: w.face, target: w.target });
  return {
    get poe() {
      return view(walkers[0]!);
    },
    get guest() {
      const guest = walkers.find((w) => w.role === 'guest');
      return guest ? view(guest) : null;
    },
    advance: (ms: number) => {
      // in steps no longer than a frame, as the real clock would
      for (let left = ms; left > 0; left -= 16) advance(Math.min(16, left));
    },
    pickFace,
    bring: (value: string) => bring(value),
    sendHome,
  };
}
