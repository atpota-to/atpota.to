/**
 * The overlay's full-screen scenes (/overlay?streamer=<handle>&scene=<screen>). A streamer
 * can keep as many screens as they like, each saved as to.atpota.poe.scene at its own
 * record key (the screen's id, in its URL) in their repo (lexicons/to/atpota/poe/scene.json),
 * and each one of these kinds:
 *
 *   starting     "starting soon", with a countdown: a timer from when the scene is shown,
 *                or to a time
 *   brb          "be right back"
 *   ending       "thanks for watching", with where to find the streamer
 *   screenshare  a frame with a big window for a screen capture and a small one for a
 *                camera (frameHoles: where to put them in OBS). The screen comes in three
 *                sizes; under it, the stream's title in a bar (or not), and any widgets
 *                the streamer puts there; under the camera, more widgets (the weather
 *                badge to start with). The frame's widgets are the scene's own (frame)
 *   loading      Anisota's loading screen: its brand mark on black, the moon running
 *                through its phases (anisota.ts), and the title under it, or Anisota's
 *                own loading lines in turn when there's no title. No backdrop or ground
 *   clock        a waiting screen: the time ticking as an atproto TID (tid.ts), what it
 *                means to the microsecond, and the title and subtitle over it
 *
 * The screens a streamer starts with have their kind as their id ("starting", "brb",
 * "ending", "screenshare", "loading", "clock"), so ?scene=brb works before anything is saved. Every screen has
 * a backdrop (the sky) and a ground under it: the home page's meadow, the about page's
 * grass, soil with sprouts, or none. The atpotato wordmark on the panel and the screen
 * share's bar can be left off (showMark).
 *
 * Any screen can have a second camera (secondCamera): one more window cut out of it, for
 * a dog cam, a hands cam, a second angle, with a name tag on its rim if it has one. On
 * most screens it goes in a corner of the canvas; on the screen share under the camera,
 * under the screen, or over a corner of the screen (secondHole says where).
 *
 * Every scene sits under the rest of the overlay: Poe (unless showPoe is off), its chat,
 * and the weather widgets when showWidgets is on. Like config.ts, the same shape comes
 * from the record (fromSceneRecord checks every field), from the URL (readSceneParams, for
 * the setup page's preview), or from SCENE_DEFAULTS.
 */

import { clampScale, styleFor, WIDGET_KINDS, type WidgetKind } from './config';

export const SCENE_NSID = 'to.atpota.poe.scene';
export const SCENE_KINDS = ['starting', 'brb', 'ending', 'screenshare', 'loading', 'clock'] as const;
export type SceneKind = (typeof SCENE_KINDS)[number];
export const BACKGROUNDS = ['day', 'night', 'garden', 'butter'] as const;
export type Background = (typeof BACKGROUNDS)[number];
export const GROUNDS = ['meadow', 'grass', 'soil', 'none'] as const;
export type Ground = (typeof GROUNDS)[number];
export type CountdownMode = 'timer' | 'clock' | 'none';
export type CameraSide = 'right' | 'left' | 'none';
export type CameraShape = 'rounded' | 'circle' | 'wide';
/** How big the screen share's screen is: the rest of the canvas is the frame, with room for widgets. */
export const SCREEN_SIZES = ['big', 'medium', 'small'] as const;
export type ScreenSize = (typeof SCREEN_SIZES)[number];
/** Where a widget goes on the screen share's frame: under the screen, or in the column under the camera. */
export const FRAME_PLACES = ['below', 'beside'] as const;
export type FramePlace = (typeof FRAME_PLACES)[number];

/**
 * Where a second camera goes: a corner (of the canvas, or on the screen share of the screen
 * itself, over the screen capture), or on the screen share under the camera (column) or
 * under the screen (below).
 */
export const SECOND_PLACES = ['none', 'top-left', 'top-right', 'bottom-left', 'bottom-right', 'column', 'below'] as const;
export type SecondPlace = (typeof SECOND_PLACES)[number];
export const CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;
export type Corner = (typeof CORNERS)[number];
export const SECOND_SIZES = ['small', 'medium', 'big'] as const;
export type SecondSize = (typeof SECOND_SIZES)[number];

export interface SecondCamera {
  place: SecondPlace;
  shape: CameraShape;
  size: SecondSize;
  /** Its name tag ("dog cam"), or none. */
  label: string;
}

export const LABEL_MAX = 24;
/** No second camera; when one is turned on, a small 16:9 window, as most webcams are. */
export const SECOND_OFF: SecondCamera = { place: 'none', shape: 'wide', size: 'small', label: '' };

export function isCorner(v: unknown): v is Corner {
  return typeof v === 'string' && (CORNERS as readonly string[]).includes(v);
}

export interface FrameWidget {
  kind: WidgetKind;
  place: FramePlace;
  /** Percent of its tile it fills (FRAME_SIZE_MIN to 100): 100 fills it. */
  scale: number;
  style?: string;
}

export interface Frame {
  size: ScreenSize;
  /** The bar with the title and the line under it, under the screen. */
  words: boolean;
  widgets: FrameWidget[];
}

export interface Scene {
  kind: SceneKind;
  /** What the streamer calls it, on the setup page only. */
  name: string;
  title: string;
  subtitle: string;
  background: Background;
  ground: Ground;
  showPoe: boolean;
  showWidgets: boolean;
  /** The starting screen's. */
  countdown: { mode: CountdownMode; minutes: number; at: string | null };
  /** The end screen's "find me" lines. */
  links: string[];
  /** The screen share's camera window. */
  camera: { side: CameraSide; shape: CameraShape };
  /** The atpotato wordmark, on the panel and the screen share's bar. */
  showMark: boolean;
  /** The rest of the screen share's frame. */
  frame: Frame;
  /** One more window: a dog cam, say. */
  secondCamera: SecondCamera;
}

export const SCENE_NAMES: Record<SceneKind, string> = {
  starting: 'starting soon',
  brb: 'be right back',
  ending: 'the end',
  screenshare: 'screen share',
  loading: 'anisota loading',
  clock: 'TID clock',
};

export const NAME_MAX = 40;
export const TITLE_MAX = 80;
export const SUBTITLE_MAX = 200;
export const LINK_MAX = 60;
export const MAX_LINKS = 4;

/** The screen share's frame as it always was: a big screen, the title bar, the weather badge under the camera. */
export const FRAME_DEFAULT: Frame = { size: 'big', words: true, widgets: [{ kind: 'badge', place: 'beside', scale: 100 }] };

const base = {
  ground: 'meadow' as Ground,
  subtitle: '',
  showPoe: true,
  showWidgets: false,
  countdown: { mode: 'none' as CountdownMode, minutes: 5, at: null },
  links: [],
  camera: { side: 'right' as CameraSide, shape: 'rounded' as CameraShape },
  showMark: true,
  frame: FRAME_DEFAULT,
  secondCamera: SECOND_OFF,
};

export const SCENE_DEFAULTS: Record<SceneKind, Scene> = {
  starting: { ...base, kind: 'starting', name: SCENE_NAMES.starting, title: 'starting soon', subtitle: 'grab a snack, poe is warming up the atmosphere', background: 'day', countdown: { mode: 'timer', minutes: 5, at: null } },
  brb: { ...base, kind: 'brb', name: SCENE_NAMES.brb, title: 'be right back', subtitle: "poe's keeping your seat warm", background: 'butter' },
  ending: { ...base, kind: 'ending', name: SCENE_NAMES.ending, title: 'thanks for watching', subtitle: 'see you next time (◕‿◕)', background: 'night' },
  screenshare: { ...base, kind: 'screenshare', name: SCENE_NAMES.screenshare, title: '', subtitle: '', background: 'day' },
  loading: { ...base, kind: 'loading', name: SCENE_NAMES.loading, title: '', subtitle: '', background: 'night', ground: 'none', showPoe: false },
  clock: { ...base, kind: 'clock', name: SCENE_NAMES.clock, title: 'starting soon', subtitle: 'counting the microseconds, one record key at a time', background: 'night', ground: 'soil' },
};

export function isSceneKind(v: unknown): v is SceneKind {
  return typeof v === 'string' && (SCENE_KINDS as readonly string[]).includes(v);
}

/** A screen's id: its record key and its name in the URL ("brb", "coding-brb"). */
const SCREEN_ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;
export const MAX_SCREENS = 24;

export function isScreenId(v: unknown): v is string {
  return typeof v === 'string' && SCREEN_ID_RE.test(v);
}

/** A new screen's id from its name ("Coding BRB" is "coding-brb"), not one of `taken`. */
export function newScreenId(name: string, kind: SceneKind, taken: Iterable<string>): string {
  const used = new Set(taken);
  const slug =
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/, '') || kind;
  if (!used.has(slug)) return slug;
  for (let n = 2; ; n++) if (!used.has(`${slug}-${n}`)) return `${slug}-${n}`;
}

export function copyFrame(f: Frame): Frame {
  return { ...f, widgets: f.widgets.map((w) => ({ ...w })) };
}

export function copyScene(s: Scene): Scene {
  return { ...s, countdown: { ...s.countdown }, links: [...s.links], camera: { ...s.camera }, frame: copyFrame(s.frame), secondCamera: { ...s.secondCamera } };
}

const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Words for the screen: one line, no control characters, at most `max` characters. */
export function cleanText(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  return [...v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, max).join('');
}
const date = (v: unknown): string | null => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : null);

function cleanCountdown(v: unknown, d: Scene['countdown']): Scene['countdown'] {
  if (!obj(v)) return { ...d };
  const mode: CountdownMode = v.mode === 'timer' || v.mode === 'clock' || v.mode === 'none' ? v.mode : d.mode;
  const minutes = typeof v.minutes === 'number' && Number.isInteger(v.minutes) && v.minutes >= 1 && v.minutes <= 120 ? v.minutes : d.minutes;
  return { mode, minutes, at: date(v.at) };
}

function cleanLinks(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((x) => cleanText(x, LINK_MAX))
    .filter((x): x is string => Boolean(x))
    .slice(0, MAX_LINKS);
}

const isWidgetKind = (v: unknown): v is WidgetKind => typeof v === 'string' && (WIDGET_KINDS as readonly string[]).includes(v);

/** The frame's widgets as the overlay draws them: known kinds, each once (the first wins), in a known place. */
export function cleanFrameWidgets(list: unknown): FrameWidget[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<WidgetKind>();
  const out: FrameWidget[] = [];
  for (const w of list.slice(0, WIDGET_KINDS.length)) {
    if (!obj(w) || !isWidgetKind(w.kind) || seen.has(w.kind)) continue;
    seen.add(w.kind);
    const style = styleFor(w.kind, w.style);
    out.push({ kind: w.kind, place: w.place === 'below' ? 'below' : 'beside', scale: Math.min(100, clampScale(w.scale)), ...(style ? { style } : {}) });
  }
  return out;
}

function cleanFrame(v: unknown, d: Frame): Frame {
  if (!obj(v)) return copyFrame(d);
  return {
    size: (SCREEN_SIZES as readonly string[]).includes(v.size as string) ? (v.size as ScreenSize) : d.size,
    words: typeof v.words === 'boolean' ? v.words : d.words,
    widgets: Array.isArray(v.widgets) ? cleanFrameWidgets(v.widgets) : copyFrame(d).widgets,
  };
}

function cleanSecond(v: unknown): SecondCamera {
  if (!obj(v)) return { ...SECOND_OFF };
  return {
    place: (SECOND_PLACES as readonly string[]).includes(v.place as string) ? (v.place as SecondPlace) : SECOND_OFF.place,
    shape: v.shape === 'rounded' || v.shape === 'circle' || v.shape === 'wide' ? v.shape : SECOND_OFF.shape,
    size: (SECOND_SIZES as readonly string[]).includes(v.size as string) ? (v.size as SecondSize) : SECOND_OFF.size,
    label: cleanText(v.label, LABEL_MAX) ?? '',
  };
}

/** A scene record's value: what checks out, and its kind's defaults for the rest (`hint`'s, when it names no kind). */
export function fromSceneRecord(hint: SceneKind, value: unknown): Scene {
  const kind = obj(value) && isSceneKind(value.kind) ? value.kind : hint;
  const d = SCENE_DEFAULTS[kind];
  if (!obj(value)) return copyScene(d);
  const camera = obj(value.camera) ? value.camera : {};
  return {
    kind,
    name: cleanText(value.name, NAME_MAX) || d.name,
    title: cleanText(value.title, TITLE_MAX) ?? d.title,
    subtitle: cleanText(value.subtitle, SUBTITLE_MAX) ?? d.subtitle,
    background: (BACKGROUNDS as readonly string[]).includes(value.background as string) ? (value.background as Background) : d.background,
    ground: (GROUNDS as readonly string[]).includes(value.ground as string) ? (value.ground as Ground) : d.ground,
    showPoe: typeof value.showPoe === 'boolean' ? value.showPoe : d.showPoe,
    showWidgets: typeof value.showWidgets === 'boolean' ? value.showWidgets : d.showWidgets,
    countdown: cleanCountdown(value.countdown, d.countdown),
    links: Array.isArray(value.links) ? cleanLinks(value.links) : [...d.links],
    camera: {
      side: camera.side === 'left' || camera.side === 'right' || camera.side === 'none' ? camera.side : d.camera.side,
      shape: camera.shape === 'rounded' || camera.shape === 'circle' || camera.shape === 'wide' ? camera.shape : d.camera.shape,
    },
    showMark: typeof value.showMark === 'boolean' ? value.showMark : d.showMark,
    frame: cleanFrame(value.frame, d.frame),
    secondCamera: cleanSecond(value.secondCamera),
  };
}

/** The record to save at the screen's id. */
export function toSceneRecord(s: Scene, createdAt: string, now: Date): Record<string, unknown> {
  const countdown: Record<string, unknown> = { mode: s.countdown.mode, minutes: s.countdown.minutes };
  if (s.countdown.at) countdown.at = s.countdown.at;
  return {
    $type: SCENE_NSID,
    kind: s.kind,
    name: cleanText(s.name, NAME_MAX) || SCENE_NAMES[s.kind],
    title: cleanText(s.title, TITLE_MAX) ?? '',
    subtitle: cleanText(s.subtitle, SUBTITLE_MAX) ?? '',
    background: s.background,
    ground: s.ground,
    showPoe: s.showPoe,
    showWidgets: s.showWidgets,
    countdown,
    links: cleanLinks(s.links),
    camera: { ...s.camera },
    showMark: s.showMark,
    frame: { size: s.frame.size, words: s.frame.words, widgets: cleanFrameWidgets(s.frame.widgets) },
    secondCamera: cleanSecond(s.secondCamera),
    createdAt,
    updatedAt: now.toISOString(),
  };
}

// ---------- in the URL (the setup page's preview) ----------

const off = (v: string | null) => v !== null && /^(off|no|false|0)$/i.test(v);
const on = (v: string | null) => v !== null && /^(on|yes|true|1)$/i.test(v);

/**
 * The screen the URL asks for (its id), its kind when the URL says (sk=, or an id that is
 * a kind), and any of its settings the URL overrides.
 */
export function readSceneParams(search: string): { id: string | null; kind: SceneKind | null; overrides: Partial<Scene> } {
  const q = new URLSearchParams(search);
  const id = q.get('scene');
  if (!isScreenId(id)) return { id: null, kind: null, overrides: {} };
  const sk = q.get('sk');
  const named = isSceneKind(sk) ? sk : isSceneKind(id) ? id : null;
  const kind = named ?? 'starting';
  const o: Partial<Scene> = {};
  if (isSceneKind(sk)) o.kind = sk;
  const title = q.get('st');
  if (title !== null) o.title = cleanText(title, TITLE_MAX) ?? '';
  const sub = q.get('ss');
  if (sub !== null) o.subtitle = cleanText(sub, SUBTITLE_MAX) ?? '';
  const bg = q.get('bg');
  if ((BACKGROUNDS as readonly string[]).includes(bg ?? '')) o.background = bg as Background;
  const gr = q.get('gr');
  if ((GROUNDS as readonly string[]).includes(gr ?? '')) o.ground = gr as Ground;
  if (off(q.get('sp'))) o.showPoe = false;
  else if (on(q.get('sp'))) o.showPoe = true;
  if (on(q.get('sw'))) o.showWidgets = true;
  else if (off(q.get('sw'))) o.showWidgets = false;
  const cd = q.get('cd');
  if (cd !== null) {
    const [mode, rest] = [cd.split(':')[0], cd.slice(cd.indexOf(':') + 1)];
    if (mode === 'timer') o.countdown = cleanCountdown({ mode, minutes: Number(rest) }, SCENE_DEFAULTS[kind].countdown);
    else if (mode === 'clock') o.countdown = cleanCountdown({ mode, at: rest }, SCENE_DEFAULTS[kind].countdown);
    else if (mode === 'none') o.countdown = { ...SCENE_DEFAULTS[kind].countdown, mode: 'none' };
  }
  const links = q.get('sl');
  if (links !== null) o.links = cleanLinks(links.split('|'));
  const cam = q.get('cam');
  if (cam !== null) {
    const [side, shape] = cam.split(':');
    o.camera = fromSceneRecord(kind, { camera: { side, shape } }).camera;
  }
  if (off(q.get('mk'))) o.showMark = false;
  else if (on(q.get('mk'))) o.showMark = true;
  const c2 = q.get('c2');
  if (c2 !== null) {
    const [place, shape, size] = c2.split(':');
    o.secondCamera = cleanSecond({ place, shape, size, label: q.get('c2t') ?? '' });
  }
  const [fz, fb, fw] = [q.get('fz'), q.get('fb'), q.get('fw')];
  if (fz !== null || fb !== null || fw !== null) {
    const d = SCENE_DEFAULTS[kind].frame;
    o.frame = cleanFrame({ size: fz ?? d.size, words: on(fb) ? true : off(fb) ? false : d.words, widgets: fw === null ? d.widgets : readFrameWidgets(fw) }, d);
  }
  return { id, kind: named, overrides: o };
}

/** A whole screen as URL settings, for the preview ("&scene=brb&sk=brb&st=..."). */
export function sceneSearch(s: Scene, id: string = s.kind): string {
  const q = new URLSearchParams({ scene: id, sk: s.kind, st: s.title, ss: s.subtitle, bg: s.background, gr: s.ground, sp: s.showPoe ? 'on' : 'off', sw: s.showWidgets ? 'on' : 'off' });
  if (s.kind === 'starting') q.set('cd', s.countdown.mode === 'timer' ? `timer:${s.countdown.minutes}` : s.countdown.mode === 'clock' && s.countdown.at ? `clock:${s.countdown.at}` : 'none');
  if (s.kind === 'ending') q.set('sl', s.links.join('|'));
  if (s.kind !== 'loading') q.set('mk', s.showMark ? 'on' : 'off');
  q.set('c2', `${s.secondCamera.place}:${s.secondCamera.shape}:${s.secondCamera.size}`);
  if (s.secondCamera.label) q.set('c2t', s.secondCamera.label);
  if (s.kind === 'screenshare') {
    q.set('cam', `${s.camera.side}:${s.camera.shape}`);
    q.set('fz', s.frame.size);
    q.set('fb', s.frame.words ? 'on' : 'off');
    q.set('fw', writeFrameWidgets(s.frame.widgets));
  }
  return q.toString();
}

/** "badge:beside:100,strip:below:80" as the frame's widgets ("none" for none). */
export function readFrameWidgets(raw: string): FrameWidget[] {
  if (/^\s*none\s*$/i.test(raw)) return [];
  return cleanFrameWidgets(
    raw
      .split(',')
      .map((part) => part.trim().toLowerCase().split(':'))
      .map(([kind, place, scale, style]) => ({ kind, place, scale: scale ? Number(scale) : 100, style })),
  );
}

export function writeFrameWidgets(widgets: FrameWidget[]): string {
  return widgets.length ? widgets.map((w) => `${w.kind}:${w.place}:${w.scale}${w.style ? `:${w.style}` : ''}`).join(',') : 'none';
}

export function withSceneOverrides(s: Scene, o: Partial<Scene>): Scene {
  return copyScene({ ...s, ...o, kind: o.kind ?? s.kind });
}

// ---------- the screen share's windows ----------

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const CANVAS = { w: 1920, h: 1080 } as const;
const MARGIN = 40;
/** The paper rim round each window (overlay.css .ovsc__hole), outside it. */
export const RIM = 10;
/** Between everything on the frame: rim and rim, rim and tile, tile and tile. */
export const FRAME_GAP = 20;
/** From the canvas's edge to the frame's outermost edges (the rims, the tiles). */
const EDGE = MARGIN - RIM;
/** The screen at each size, 16:9. */
export const SCREENS: Record<ScreenSize, { w: number; h: number }> = {
  big: { w: 1440, h: 810 },
  medium: { w: 1280, h: 720 },
  small: { w: 1120, h: 630 },
};
/** A square or round camera's widest, so a smaller screen doesn't make it huge. */
const CAMERA_MAX = 440;
/** A second camera's width at each size: 16:9 when it's wide, else square. */
export const SECOND_WIDTHS: Record<SecondSize, { wide: number; square: number }> = {
  small: { wide: 320, square: 200 },
  medium: { wide: 400, square: 260 },
  big: { wide: 480, square: 320 },
};
/** From the screen's edge to a second camera over its corner: its rim, and the gap. */
const OVER_INSET = RIM + FRAME_GAP;

/** A second camera's box at its size, as big as it fits in `maxW` × `maxH`. */
function secondBox(c: SecondCamera, maxW = Infinity, maxH = Infinity): { w: number; h: number } {
  const ratio = c.shape === 'wide' ? 9 / 16 : 1;
  const w = Math.min(c.shape === 'wide' ? SECOND_WIDTHS[c.size].wide : SECOND_WIDTHS[c.size].square, Math.floor(maxW), Math.floor(maxH / ratio));
  return { w, h: Math.round(w * ratio) };
}

/** A box in `corner` of `area`, `inset` in from its edges. */
function inCorner(corner: Corner, box: { w: number; h: number }, area: Rect, inset: number): Rect {
  return {
    x: corner.endsWith('left') ? area.x + inset : area.x + area.w - inset - box.w,
    y: corner.startsWith('top') ? area.y + inset : area.y + area.h - inset - box.h,
    ...box,
  };
}

/**
 * Where the screen share's windows are on the 1920x1080 canvas, so the screen capture and
 * the camera can be put exactly under them in OBS. The screen takes the top left (or right)
 * at 16:9, its size from SCREENS; the camera sits at the top of the column beside it,
 * square (a rounded square or a circle) or 16:9 (wide). A wide one fills the column; a
 * square or a circle stops at CAMERA_MAX and stands in the middle of a wider column. `below` is the room under the screen (the bar and its widgets),
 * edge to edge with the screen's rim; `column` the room under the camera (the widgets
 * there, and Poe), edge to edge with the camera's rim. Rims, tiles and the canvas's edge
 * all stand FRAME_GAP (or EDGE) apart.
 *
 * A second camera (`second`) under the camera stands at the top of the column, in the
 * middle of it and no wider than it, and the column starts under it; under the screen it
 * stands at the end of the room on the camera's side, as tall as the room at most, and the
 * room ends short of it; in a corner it sits over the screen itself, OVER_INSET in.
 */
export function frameHoles(
  camera: Scene['camera'],
  size: ScreenSize = 'big',
  second: SecondCamera = SECOND_OFF,
): { screen: Rect; camera: Rect | null; below: Rect; column: Rect; second: Rect | null } {
  const left = camera.side === 'left';
  const s = SCREENS[size];
  const screen = { x: left ? CANVAS.w - MARGIN - s.w : MARGIN, y: MARGIN, ...s };
  const columnX = left ? MARGIN : MARGIN + s.w + MARGIN;
  const columnW = CANVAS.w - s.w - 3 * MARGIN;
  // a wide camera fills the column; a square or a circle that big would tower over the screen
  const camW = camera.shape === 'wide' ? columnW : Math.min(columnW, CAMERA_MAX);
  const cam = camera.side === 'none' ? null : { x: columnX + Math.round((columnW - camW) / 2), y: MARGIN, w: camW, h: camera.shape === 'wide' ? Math.round((camW * 9) / 16) : camW };
  // the tiles line up with the rims' outer edges, FRAME_GAP under them
  const belowY = screen.y + screen.h + RIM + FRAME_GAP;
  const columnY = cam ? cam.y + cam.h + RIM + FRAME_GAP : EDGE;
  let below = { x: screen.x - RIM, y: belowY, w: screen.w + 2 * RIM, h: CANVAS.h - belowY - EDGE };
  let column = { x: (cam ? cam.x : columnX) - RIM, y: columnY, w: (cam ? cam.w : columnW) + 2 * RIM, h: CANVAS.h - columnY - EDGE };
  let extra: Rect | null = null;
  if (second.place === 'column') {
    const room = column.w - 2 * RIM;
    const box = secondBox(second, room);
    extra = { x: column.x + RIM + Math.round((room - box.w) / 2), y: column.y + RIM, ...box };
    const top = extra.y + extra.h + RIM + FRAME_GAP;
    column = { ...column, y: top, h: CANVAS.h - top - EDGE };
  } else if (second.place === 'below') {
    // at the end beside the column, so the cameras are together
    const box = secondBox(second, below.w - 2 * RIM, below.h - 2 * RIM);
    extra = { x: left ? below.x + RIM : below.x + below.w - RIM - box.w, y: below.y + Math.round((below.h - box.h) / 2), ...box };
    const taken = box.w + 2 * RIM + FRAME_GAP;
    below = { ...below, x: left ? below.x + taken : below.x, w: below.w - taken };
  } else if (isCorner(second.place)) extra = inCorner(second.place, secondBox(second), screen, OVER_INSET);
  return { screen, camera: cam, below, column, second: extra };
}

/** Where a second camera really goes on a screen of `kind`: the places round the screen are the screen share's, so elsewhere they're the corner they're nearest. */
export function secondPlace(kind: SceneKind, place: SecondPlace): SecondPlace {
  if (kind === 'screenshare' || place === 'none' || isCorner(place)) return place;
  return place === 'column' ? 'top-right' : 'bottom-right';
}

/**
 * A scene's second camera on the canvas, or null when it has none: on the screen share
 * where frameHoles puts it (`over` when that's over the screen, so it goes above the
 * screen capture in OBS and isn't cut out of the frame again); on any other screen in its
 * corner, MARGIN in from the canvas's edges.
 */
export function secondHole(s: Scene): { r: Rect; over: boolean } | null {
  const place = secondPlace(s.kind, s.secondCamera.place);
  if (place === 'none') return null;
  if (s.kind === 'screenshare') {
    const r = frameHoles(s.camera, s.frame.size, s.secondCamera).second;
    return r && { r, over: isCorner(place) };
  }
  return isCorner(place) ? { r: inCorner(place, secondBox(s.secondCamera), { x: 0, y: 0, ...CANVAS }, MARGIN), over: false } : null;
}

/** From the canvas's side (or top or bottom) edge to the first pixel clear of a window `length` long in its corner: Poe and the corner's widgets stand there. */
export function clearOf(length: number): number {
  return MARGIN + length + RIM + FRAME_GAP;
}

export interface Cutout {
  r: Rect;
  circle?: boolean;
}

/** The canvas with `cuts` cut out of it, as an even-odd SVG path for clip-path. */
export function cutoutPath(cuts: readonly Cutout[], radius = 28): string {
  const rounded = (r: Rect, rr: number) =>
    `M${r.x + rr},${r.y}H${r.x + r.w - rr}A${rr},${rr} 0 0 1 ${r.x + r.w},${r.y + rr}V${r.y + r.h - rr}A${rr},${rr} 0 0 1 ${r.x + r.w - rr},${r.y + r.h}H${r.x + rr}A${rr},${rr} 0 0 1 ${r.x},${r.y + r.h - rr}V${r.y + rr}A${rr},${rr} 0 0 1 ${r.x + rr},${r.y}Z`;
  return `M0,0H${CANVAS.w}V${CANVAS.h}H0Z${cuts.map((c) => rounded(c.r, c.circle ? c.r.w / 2 : radius)).join('')}`;
}

/** The frame with its windows cut out, as an even-odd SVG path for clip-path. */
export function framePath(holes: { screen: Rect; camera: Rect | null }, shape: CameraShape, radius = 28): string {
  return cutoutPath([{ r: holes.screen }, ...(holes.camera ? [{ r: holes.camera, circle: shape === 'circle' }] : [])], radius);
}

/** The countdown's words: "4:59", "1:02:03", or "" once it's done. */
export function countdownText(msLeft: number): string {
  if (!(msLeft > 0)) return '';
  const total = Math.ceil(msLeft / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const two = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}
