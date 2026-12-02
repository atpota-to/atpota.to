// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { eventFor, jetstreamUrl, SCENE } from '../src/overlay/chat.js';
import { mountScene, DONE_TEXT } from '../src/overlay/scene-view.js';
import {
  CANVAS,
  countdownText,
  cutoutPath,
  frameHoles,
  framePath,
  fromSceneRecord,
  isScreenId,
  newScreenId,
  readSceneParams,
  SCENE_DEFAULTS,
  SCENE_KINDS,
  SCENE_NSID,
  sceneSearch,
  toSceneRecord,
  withSceneOverrides,
  type Scene,
} from '../src/overlay/scenes.js';
import { cornerWords, fillSceneForm, holeLines, localInput, sceneFrom } from '../src/overlay/setup-scenes.js';
import { DEFAULT_CONFIG } from '../src/overlay/config.js';
import { columnZoom, createLayout, FILL_MAX, squeezeStack, tileRow } from '../src/overlay/layout.js';
import { clearOf, FRAME_GAP, readFrameWidgets, RIM, SCREEN_SIZES, SCREENS, SECOND_OFF, secondHole, writeFrameWidgets, type Rect, type SecondCamera } from '../src/overlay/scenes.js';

const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url).href), 'utf8');
const STREAMER = 'did:plc:gq4fo3u6tqzzdkjlwzpb23tj';
const bodyOf = (file: string) => read(file).split('<body')[1]!.replace(/^[^>]*>/, '');

describe('scenes', () => {
  it('each start from defaults that read well', () => {
    expect(SCENE_DEFAULTS.starting).toMatchObject({ title: 'starting soon', countdown: { mode: 'timer', minutes: 5 } });
    expect(SCENE_DEFAULTS.brb.title).toBe('be right back');
    expect(SCENE_DEFAULTS.ending.title).toBe('thanks for watching');
    expect(SCENE_DEFAULTS.screenshare.camera).toEqual({ side: 'right', shape: 'rounded' });
  });

  it('keep what checks out of a record, as one line of words at most so long', () => {
    const s = fromSceneRecord('ending', { title: '  see\nya  ', subtitle: 'x'.repeat(500), background: 'lava', showPoe: false, links: ['bsky.app/profile/dame.is', 7, '', 'a', 'b', 'c', 'd'] });
    expect(s.title).toBe('see ya');
    expect(s.subtitle).toHaveLength(200);
    expect(s.background).toBe(SCENE_DEFAULTS.ending.background);
    expect(s.showPoe).toBe(false);
    expect(s.links).toEqual(['bsky.app/profile/dame.is', 'a', 'b', 'c']);
    expect(fromSceneRecord('brb', 'junk')).toEqual(SCENE_DEFAULTS.brb);
    expect(fromSceneRecord('starting', { countdown: { mode: 'clock', at: 'not a date', minutes: 999 } }).countdown).toEqual({ mode: 'clock', minutes: 5, at: null });
  });

  it("save a record with the lexicon's required fields, that reads back the same", () => {
    const lexicon = JSON.parse(read('../lexicons/to/atpota/poe/scene.json'));
    expect(lexicon.id).toBe(SCENE_NSID);
    expect(lexicon.defs.main.key).toBe('any');
    for (const kind of SCENE_KINDS) {
      const record = toSceneRecord(SCENE_DEFAULTS[kind], '2026-10-21T00:00:00.000Z', new Date('2026-10-22T00:00:00Z'));
      for (const field of lexicon.defs.main.record.required) expect(record).toHaveProperty(field);
      expect(fromSceneRecord(kind, record)).toEqual(SCENE_DEFAULTS[kind]);
    }
    expect(lexicon.defs.main.record.properties.background.knownValues).toEqual(['day', 'night', 'garden', 'butter']);
    // every ref has its def, and the record's fields are the scene's
    const refs = JSON.stringify(lexicon).match(/"ref":"#[A-Za-z]+"/g)!.map((r) => r.slice(8, -1));
    for (const ref of refs) expect(lexicon.defs).toHaveProperty(ref);
    expect(Object.keys(lexicon.defs.main.record.properties).sort()).toEqual([...Object.keys(SCENE_DEFAULTS.brb), 'createdAt', 'updatedAt'].sort());
    expect(lexicon.defs.secondCamera.properties.place.knownValues).toEqual(['none', 'top-left', 'top-right', 'bottom-left', 'bottom-right', 'column', 'below']);
  });

  it('go in the URL and come back the same, for the preview', () => {
    const s: Scene = { ...SCENE_DEFAULTS.starting, title: 'soon & soon', subtitle: 'a|b', background: 'night', showPoe: false, showWidgets: true, countdown: { mode: 'clock', minutes: 5, at: '2026-10-22T18:00:00.000Z' } };
    const back = readSceneParams(`?${sceneSearch(s)}`);
    expect(back.kind).toBe('starting');
    expect(withSceneOverrides(SCENE_DEFAULTS.starting, back.overrides)).toEqual(s);
    const e: Scene = { ...SCENE_DEFAULTS.ending, links: ['bsky.app/profile/dame.is', 'atpota.to'] };
    expect(withSceneOverrides(SCENE_DEFAULTS.ending, readSceneParams(`?${sceneSearch(e)}`).overrides)).toEqual(e);
    const sh: Scene = { ...SCENE_DEFAULTS.screenshare, camera: { side: 'left', shape: 'circle' } };
    expect(withSceneOverrides(SCENE_DEFAULTS.screenshare, readSceneParams(`?${sceneSearch(sh)}`).overrides)).toEqual(sh);
    expect(readSceneParams('?scene=party').kind).toBeNull();
  });

  it("put the screen share's windows on the canvas, beside each other, inside it", () => {
    for (const size of SCREEN_SIZES)
    for (const side of ['right', 'left', 'none'] as const) {
      for (const shape of ['rounded', 'circle', 'wide'] as const) {
        const h = frameHoles({ side, shape }, size);
        expect(h.screen).toMatchObject(SCREENS[size]);
        expect(h.screen.w / h.screen.h).toBeCloseTo(16 / 9);
        for (const r of [h.screen, h.camera, h.below, h.column].filter(Boolean)) {
          expect(r!.x).toBeGreaterThanOrEqual(0);
          expect(r!.y).toBeGreaterThanOrEqual(0);
          expect(r!.x + r!.w).toBeLessThanOrEqual(CANVAS.w);
          expect(r!.y + r!.h).toBeLessThanOrEqual(CANVAS.h);
        }
        if (h.camera) {
          const apart = h.camera.x >= h.screen.x + h.screen.w || h.camera.x + h.camera.w <= h.screen.x;
          expect(apart).toBe(true);
          expect(h.column.y).toBeGreaterThan(h.camera.y + h.camera.h);
          expect(h.camera.w / h.camera.h).toBeCloseTo(shape === 'wide' ? 16 / 9 : 1, 1);
        } else expect(side).toBe('none');
      }
    }
    expect(frameHoles({ side: 'right', shape: 'rounded' })).toMatchObject({ screen: { x: 40, y: 40, w: 1440, h: 810 }, camera: { x: 1520, y: 40, w: 360, h: 360 }, below: { x: 30, y: 880, w: 1460, h: 170 }, column: { x: 1510, y: 430, w: 380, h: 620 } });
    // a smaller screen leaves a wider column; the camera stays a sensible size in the middle of it
    expect(frameHoles({ side: 'right', shape: 'rounded' }, 'small')).toMatchObject({ screen: { w: 1120, h: 630 }, camera: { x: 1320, w: 440, h: 440 }, column: { x: 1310, w: 460 } });
    // without a camera the column is the whole room beside the screen
    expect(frameHoles({ side: 'none', shape: 'rounded' }, 'small').column).toMatchObject({ x: 1190, y: 30, w: 700 });
    // the tiles stand edge to edge with the rims, with the same gap everywhere (a square
    // camera beside a smaller screen stands in the middle of its column instead)
    for (const [size, shape] of [['big', 'rounded'], ['big', 'circle'], ...SCREEN_SIZES.map((z) => [z, 'wide'] as const)] as const) {
      const h = frameHoles({ side: 'right', shape }, size);
      expect(h.below.x).toBe(h.screen.x - RIM);
      expect(h.below.x + h.below.w).toBe(h.screen.x + h.screen.w + RIM);
      expect(h.below.y - (h.screen.y + h.screen.h + RIM)).toBe(FRAME_GAP);
      expect(h.camera!.x - RIM - (h.screen.x + h.screen.w + RIM)).toBe(FRAME_GAP);
      expect(h.column.x + h.column.w).toBe(h.camera!.x + h.camera!.w + RIM);
      expect(CANVAS.h - (h.below.y + h.below.h)).toBe(h.screen.y - RIM);
    }
    expect(frameHoles({ side: 'left', shape: 'rounded' }).camera!.x).toBe(40);
    const path = framePath(frameHoles({ side: 'right', shape: 'circle' }), 'circle');
    expect(path.startsWith('M0,0H1920V1080H0Z')).toBe(true);
    expect(path.match(/Z/g)).toHaveLength(3);
    expect(path).toContain('A180,180');
  });

  it("keep the screen share's frame: its size, its bar, the wordmark, and its own widgets", () => {
    // a record from before the frame was a choice looks as it always did
    const old = fromSceneRecord('screenshare', { kind: 'screenshare', title: 'hi', camera: { side: 'left', shape: 'circle' } });
    expect(old.showMark).toBe(true);
    expect(old.frame).toEqual({ size: 'big', words: true, widgets: [{ kind: 'badge', place: 'beside', scale: 100 }] });
    const s: Scene = {
      ...SCENE_DEFAULTS.screenshare,
      showMark: false,
      frame: { size: 'medium', words: false, widgets: [{ kind: 'strip', place: 'below', scale: 100 }, { kind: 'music', place: 'beside', scale: 80, style: 'history' }] },
    };
    const rec = toSceneRecord(s, '2026-10-01T00:00:00.000Z', new Date());
    expect(rec).toMatchObject({ showMark: false, frame: { size: 'medium', words: false } });
    expect(fromSceneRecord('screenshare', rec)).toEqual(s);
    expect(withSceneOverrides(SCENE_DEFAULTS.screenshare, readSceneParams(`?${sceneSearch(s)}`).overrides)).toEqual(s);
    // what doesn't check out: unknown kinds, twice the same, a place that isn't one, sizes out of bounds
    const messy = fromSceneRecord('screenshare', { frame: { size: 'huge', words: 'yes', widgets: [{ kind: 'nope' }, { kind: 'pulse', place: 'up', scale: 900 }, { kind: 'pulse', place: 'below' }, { kind: 'music', place: 'below', style: 'loud' }] } });
    expect(messy.frame).toEqual({ size: 'big', words: true, widgets: [{ kind: 'pulse', place: 'beside', scale: 100 }, { kind: 'music', place: 'below', scale: 100, style: 'now' }] });
    expect(fromSceneRecord('screenshare', { frame: { widgets: [] } }).frame.widgets).toEqual([]);
    expect(readFrameWidgets('none')).toEqual([]);
    expect(readFrameWidgets(writeFrameWidgets(s.frame.widgets))).toEqual(s.frame.widgets);
    // the wordmark goes on the other screens too
    const brb = withSceneOverrides(SCENE_DEFAULTS.brb, readSceneParams(`?${sceneSearch({ ...SCENE_DEFAULTS.brb, showMark: false })}`).overrides);
    expect(brb.showMark).toBe(false);
  });

  it('lay widgets on the frame out as tiles their content fills, never wider than the room', () => {
    // no bar: each fills the room's height (a 60-tall badge grows, but no more than FILL_MAX),
    // and they share the width left over by their own, so the row meets the screen's edges
    const row = tileRow([{ w: 400, h: 400, size: 1 }, { w: 300, h: 60, size: 1 }], { w: 1458, h: 160 });
    expect(row.map((t) => t.zoom)).toEqual([0.4, FILL_MAX]);
    expect(row.every((t) => t.h === 160)).toBe(true);
    expect(row[0]!.w + row[1]!.w + 20).toBe(1458);
    expect(row[1]!.w / row[0]!.w).toBeCloseTo(600 / 160, 1);
    // a smaller size leaves it some air
    expect(tileRow([{ w: 300, h: 80, size: 0.5 }], { w: 1440, h: 160 }, 480)[0]).toEqual({ zoom: 1, w: 300, h: 160 });
    // too wide all together: they shrink alike
    const tight = tileRow([{ w: 600, h: 160, size: 1 }, { w: 600, h: 160, size: 1 }], { w: 620, h: 160 });
    expect(tight[0]!.zoom).toBeCloseTo(0.5);
    expect(tight[0]!.w).toBe(300);
    // the strip takes what's left: all of it on its own, half beside the bar, its content fitting
    expect(tileRow([{ w: 900, h: 64, size: 1, flex: true }], { w: 1800, h: 160 })).toEqual([{ zoom: 2, w: 1800, h: 160 }]);
    expect(tileRow([{ w: 1400, h: 64, size: 1, flex: true }], { w: 1440, h: 160 }, 480)[0]).toEqual({ zoom: 0.336, w: 470, h: 160 });
    // whole pixels that add up to the room exactly, however they round
    const thirds = tileRow([1, 2, 3].map(() => ({ w: 100, h: 160, size: 1 })), { w: 1000, h: 160 });
    expect(thirds.reduce((a, t) => a + t.w, 0) + 2 * 20).toBe(1000);
    expect(tileRow([], { w: 0, h: 0 })).toEqual([]);
    // in the column, content as wide as the column
    expect(columnZoom({ w: 400, size: 1 }, 360)).toBe(0.9);
    expect(columnZoom({ w: 100, size: 0.5 }, 360)).toBe(1);
    // a stack under the camera shrinks only when it's too tall for the room
    expect(squeezeStack([100, 100], 300)).toBe(1);
    expect(squeezeStack([300, 300], 320)).toBe(0.5);
  });

  it("cut a second camera out of any screen: in a corner, or round the screen share's screen", () => {
    const cam = (o: Partial<SecondCamera>): SecondCamera => ({ ...SECOND_OFF, ...o });
    for (const kind of SCENE_KINDS) expect(secondHole(SCENE_DEFAULTS[kind])).toBeNull();
    // in a corner of the canvas, as far in as the screen share's windows are
    expect(secondHole({ ...SCENE_DEFAULTS.brb, secondCamera: cam({ place: 'bottom-right' }) })).toEqual({ r: { x: 1560, y: 860, w: 320, h: 180 }, over: false });
    expect(secondHole({ ...SCENE_DEFAULTS.ending, secondCamera: cam({ place: 'top-left', shape: 'circle', size: 'big' }) })!.r).toEqual({ x: 40, y: 40, w: 320, h: 320 });
    expect(secondHole({ ...SCENE_DEFAULTS.loading, secondCamera: cam({ place: 'bottom-left', size: 'medium' }) })!.r).toEqual({ x: 40, y: 815, w: 400, h: 225 });
    // the screen share's own places, on another screen, are the corner nearest them
    expect(secondHole({ ...SCENE_DEFAULTS.clock, secondCamera: cam({ place: 'column' }) })!.r).toMatchObject({ x: 1560, y: 40 });
    expect(secondHole({ ...SCENE_DEFAULTS.clock, secondCamera: cam({ place: 'below' }) })!.r).toMatchObject({ x: 1560, y: 860 });

    // under the camera: the top of the column, no wider than it, and the column starts under it
    const column = frameHoles({ side: 'right', shape: 'rounded' }, 'big', cam({ place: 'column', size: 'big' }));
    expect(column.second).toEqual({ x: 1520, y: 440, w: 360, h: 203 });
    expect(column.column).toEqual({ x: 1510, y: 673, w: 380, h: 377 });
    // under the screen: at the camera's end, as tall as the room at most, and the room stops short of it
    const below = frameHoles({ side: 'right', shape: 'rounded' }, 'big', cam({ place: 'below' }));
    expect(below.second).toEqual({ x: 1214, y: 890, w: 266, h: 150 });
    expect(below.below).toEqual({ x: 30, y: 880, w: 1154, h: 170 });
    const belowLeft = frameHoles({ side: 'left', shape: 'rounded' }, 'medium', cam({ place: 'below', shape: 'rounded' }));
    expect(belowLeft.second!.x).toBe(belowLeft.screen.x);
    expect(belowLeft.below.x).toBe(belowLeft.second!.x + belowLeft.second!.w + RIM + FRAME_GAP);
    expect(belowLeft.below.x + belowLeft.below.w).toBe(belowLeft.screen.x + belowLeft.screen.w + RIM);
    // over a corner of the screen: inside it, its rim clear of the screen's edge
    const over = secondHole({ ...SCENE_DEFAULTS.screenshare, secondCamera: cam({ place: 'bottom-right' }) })!;
    expect(over).toEqual({ r: { x: 40 + 1440 - 30 - 320, y: 40 + 810 - 30 - 180, w: 320, h: 180 }, over: true });

    // every way round: on the canvas, clear of the other windows (or inside the screen), the rooms left whole
    const apart = (a: Rect, b: Rect) => a.x + a.w + RIM <= b.x - RIM || b.x + b.w + RIM <= a.x - RIM || a.y + a.h + RIM <= b.y - RIM || b.y + b.h + RIM <= a.y - RIM;
    const inside = (a: Rect, b: Rect) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;
    for (const size of SCREEN_SIZES)
      for (const side of ['right', 'left', 'none'] as const)
        for (const place of ['column', 'below', 'top-left', 'bottom-right'] as const)
          for (const shape of ['wide', 'rounded', 'circle'] as const)
            for (const big of ['small', 'big'] as const) {
              const h = frameHoles({ side, shape: 'rounded' }, size, cam({ place, shape, size: big }));
              const r = h.second!;
              expect(r.w / r.h).toBeCloseTo(shape === 'wide' ? 16 / 9 : 1, 1);
              expect(inside({ x: r.x - RIM, y: r.y - RIM, w: r.w + 2 * RIM, h: r.h + 2 * RIM }, { x: 0, y: 0, ...CANVAS })).toBe(true);
              if (place === 'top-left' || place === 'bottom-right') expect(inside(r, h.screen)).toBe(true);
              else {
                expect(apart(r, h.screen)).toBe(true);
                if (h.camera) expect(apart(r, h.camera)).toBe(true);
                expect(h.below.w).toBeGreaterThan(0);
                expect(h.column.h).toBeGreaterThan(0);
              }
            }
    // a second window in the path, as a circle when it is one
    expect(cutoutPath([{ r: { x: 40, y: 40, w: 200, h: 200 }, circle: true }])).toContain('A100,100');
  });

  it('keep the second camera in the record and the URL, and an old record has none', () => {
    const s: Scene = { ...SCENE_DEFAULTS.brb, secondCamera: { place: 'bottom-left', shape: 'circle', size: 'medium', label: 'dog cam & co' } };
    const rec = toSceneRecord(s, '2026-10-01T00:00:00.000Z', new Date());
    expect(rec.secondCamera).toEqual({ place: 'bottom-left', shape: 'circle', size: 'medium', label: 'dog cam & co' });
    expect(fromSceneRecord('brb', rec)).toEqual(s);
    expect(withSceneOverrides(SCENE_DEFAULTS.brb, readSceneParams(`?${sceneSearch(s)}`).overrides)).toEqual(s);
    const sh: Scene = { ...SCENE_DEFAULTS.screenshare, secondCamera: { place: 'column', shape: 'wide', size: 'big', label: '' } };
    expect(withSceneOverrides(SCENE_DEFAULTS.screenshare, readSceneParams(`?${sceneSearch(sh)}`).overrides)).toEqual(sh);
    expect(fromSceneRecord('brb', { title: 'brb' }).secondCamera).toEqual(SECOND_OFF);
    expect(fromSceneRecord('brb', { secondCamera: { place: 'ceiling', shape: 'star', size: 9, label: 'a\nvery long name for a little dog' } }).secondCamera).toEqual({ ...SECOND_OFF, label: 'a very long name for a l' });
  });

  it('count down as people read clocks', () => {
    expect(countdownText(299_001)).toBe('5:00');
    expect(countdownText(65_000)).toBe('1:05');
    expect(countdownText(3_723_000)).toBe('1:02:03');
    expect(countdownText(0)).toBe('');
    expect(countdownText(-5)).toBe('');
  });

  it("arrive on Jetstream from the streamer's repo", () => {
    const value = { title: 'brb' };
    const commit = (did: string, op: string, rkey: string) => ({ kind: 'commit', did, time_us: 1, commit: { operation: op, collection: SCENE, rkey, record: value } });
    expect(eventFor(commit(STREAMER, 'update', 'brb'), STREAMER)).toEqual({ kind: 'scene', rkey: 'brb', value });
    expect(eventFor(commit('did:plc:other', 'update', 'brb'), STREAMER)).toBeNull();
    expect(new URL(jetstreamUrl('wss://j.example/subscribe', false)).searchParams.getAll('wantedCollections')).toContain(SCENE);
  });
});

describe('the scene on the overlay', () => {
  afterEach(() => vi.useRealTimers());
  const page = () => {
    document.body.innerHTML = bodyOf('../overlay/index.html');
    return document.querySelector<HTMLElement>('[data-ov-scene]')!;
  };

  it('shows the panel, counts down, and says so when the time comes', () => {
    vi.useFakeTimers();
    const root = page();
    let t = 0;
    const onDone = vi.fn();
    const view = mountScene(root, { now: () => t, onDone });
    view.show({ ...SCENE_DEFAULTS.starting, title: '<b>soon</b>', countdown: { mode: 'timer', minutes: 1, at: null } });
    expect(root.hidden).toBe(false);
    expect(document.body.dataset.scene).toBe('starting');
    expect(root.querySelector('[data-ovsc-title]')!.textContent).toBe('<b>soon</b>');
    expect(root.querySelector('b')).toBeNull();
    const count = root.querySelector<HTMLElement>('[data-ovsc-count]')!;
    expect(count.textContent).toBe('1:00');
    t = 30_000;
    vi.advanceTimersByTime(500);
    expect(count.textContent).toBe('0:30');
    // saving a new title doesn't restart the timer
    view.show({ ...SCENE_DEFAULTS.starting, title: 'still soon', countdown: { mode: 'timer', minutes: 1, at: null } });
    expect(count.textContent).toBe('0:30');
    t = 61_000;
    vi.advanceTimersByTime(500);
    expect(count.textContent).toBe(DONE_TEXT);
    expect(onDone).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5000);
    expect(onDone).toHaveBeenCalledTimes(1);
    view.show(null);
    expect(root.hidden).toBe(true);
  });

  it("lists the end screen's links, and cuts the screen share's windows out of its frame", () => {
    const root = page();
    const view = mountScene(root);
    view.show({ ...SCENE_DEFAULTS.ending, links: ['atpota.to', 'bsky.app/profile/dame.is'] });
    expect([...root.querySelectorAll('[data-ovsc-links] li')].map((li) => li.textContent)).toEqual(['atpota.to', 'bsky.app/profile/dame.is']);
    expect(root.querySelector<HTMLElement>('[data-ovsc-count]')!.hidden).toBe(true);
    expect(root.dataset).toMatchObject({ background: 'night', ground: 'meadow' });
    expect(root.querySelectorAll('.ovsc__meadow .ovsc__tuft').length).toBeGreaterThan(0);
    view.show({ ...SCENE_DEFAULTS.screenshare, ground: 'grass' } as Scene);
    expect(root.dataset.ground).toBe('grass');
    view.show({ ...SCENE_DEFAULTS.screenshare, title: 'building things', camera: { side: 'left', shape: 'circle' } });
    expect(root.querySelector<HTMLElement>('[data-ovsc-panel]')!.hidden).toBe(true);
    expect(root.querySelector<HTMLElement>('[data-ovsc-bar]')!.hidden).toBe(false);
    expect(root.querySelector('[data-ovsc-bar-title]')!.textContent).toBe('building things');
    const camera = root.querySelector<HTMLElement>('[data-ovsc-hole="camera"]')!;
    expect(camera.style.left).toBe('40px');
    expect(camera.classList.contains('is-circle')).toBe(true);
    expect(root.dataset.mark).toBe('on');
    // the bar can go, the wordmark too; with no words left there's no bar
    view.show({ ...SCENE_DEFAULTS.screenshare, title: 'hi', frame: { ...SCENE_DEFAULTS.screenshare.frame, words: false } });
    expect(root.querySelector<HTMLElement>('[data-ovsc-bar]')!.hidden).toBe(true);
    view.show({ ...SCENE_DEFAULTS.screenshare, title: '', subtitle: '', showMark: false });
    expect(root.dataset.mark).toBe('off');
    expect(root.querySelector<HTMLElement>('[data-ovsc-bar]')!.hidden).toBe(true);
    view.show({ ...SCENE_DEFAULTS.screenshare, title: 'hi', showMark: false });
    expect(root.querySelector<HTMLElement>('[data-ovsc-bar]')!.hidden).toBe(false);
    // the column and the room under the screen follow the screen's size
    view.show({ ...SCENE_DEFAULTS.screenshare, frame: { ...SCENE_DEFAULTS.screenshare.frame, size: 'small' } });
    expect(root.querySelector<HTMLElement>('[data-ovsc-below]')!.style.height).toBe('350px');
    expect(root.querySelector<HTMLElement>('[data-ov-frame-slot="beside"]')!.style.width).toBe('460px');
  });

  it('cuts a second camera out of any screen, with its name tag, and Poe stands beside it', () => {
    const root = page();
    const view = mountScene(root);
    const second = root.querySelector<HTMLElement>('[data-ovsc-hole="second"]')!;
    const tag = root.querySelector<HTMLElement>('[data-ovsc-tag]')!;
    view.show(SCENE_DEFAULTS.brb);
    expect(root.querySelector<HTMLElement>('[data-ovsc-holes]')!.hidden).toBe(true);
    expect(second.hidden).toBe(true);
    view.show({ ...SCENE_DEFAULTS.brb, secondCamera: { place: 'bottom-right', shape: 'wide', size: 'small', label: '<i>dog cam</i>' } });
    expect(root.querySelector<HTMLElement>('[data-ovsc-holes]')!.hidden).toBe(false);
    expect(root.querySelector<HTMLElement>('[data-ovsc-hole="screen"]')!.hidden).toBe(true);
    expect(root.querySelector<HTMLElement>('[data-ovsc-hole="camera"]')!.hidden).toBe(true);
    expect(second.hidden).toBe(false);
    expect([second.style.left, second.style.top, second.style.width, second.style.height]).toEqual(['1560px', '860px', '320px', '180px']);
    expect(tag.textContent).toBe('<i>dog cam</i>');
    expect(tag.hidden).toBe(false);
    expect(root.querySelector('i')).toBeNull();
    expect(document.body.dataset.second).toBe('bottom-right');
    expect(document.body.style.getPropertyValue('--ovsc-second-room')).toBe(`${clearOf(320)}px`);
    expect(document.body.style.getPropertyValue('--ovsc-second-down')).toBe(`${clearOf(180)}px`);
    // on the screen share Poe has its column: nothing to step aside for
    view.show({ ...SCENE_DEFAULTS.screenshare, secondCamera: { place: 'column', shape: 'circle', size: 'small', label: '' } });
    expect(document.body.dataset.second).toBeUndefined();
    expect(second.classList.contains('is-circle')).toBe(true);
    expect(tag.hidden).toBe(true);
    expect(root.querySelector<HTMLElement>('[data-ov-frame-slot="beside"]')!.style.top).toBe(`${440 + 200 + RIM + FRAME_GAP}px`);
    view.show(SCENE_DEFAULTS.ending);
    expect(second.hidden).toBe(true);
    expect(document.body.dataset.second).toBeUndefined();
    view.show(null);
  });

  it("puts the screen share's own widgets on its frame, over the layout's", () => {
    const root = page();
    const view = mountScene(root);
    const layout = createLayout(document);
    const scene: Scene = { ...SCENE_DEFAULTS.screenshare, frame: { size: 'big', words: true, widgets: [{ kind: 'strip', place: 'below', scale: 100 }, { kind: 'card', place: 'beside', scale: 100 }] } };
    view.show(scene);
    const shown = layout.apply({ ...DEFAULT_CONFIG, widgets: [{ kind: 'card', slot: 'top-left', scale: 100 }, { kind: 'apps', slot: 'top-right', scale: 100 }] }, scene.frame.widgets);
    expect([...shown].sort()).toEqual(['apps', 'card', 'strip']);
    const below = root.querySelector<HTMLElement>('[data-ov-frame-slot="below"]')!;
    const beside = root.querySelector<HTMLElement>('[data-ov-frame-slot="beside"]')!;
    expect(below.querySelector('[data-ov-widget="strip"]')).not.toBeNull();
    expect(beside.querySelector('[data-ov-widget="card"]')).not.toBeNull();
    expect(below.hidden || beside.hidden).toBe(false);
    expect(document.querySelector('[data-ov-slot="top-left"] [data-ov-widget="card"]')).toBeNull();
    expect(document.querySelector('[data-ov-slot="top-right"] [data-ov-widget="apps"]')).not.toBeNull();
    // off the screen share, the frame is empty and the layout has its card back
    view.show(SCENE_DEFAULTS.brb);
    layout.apply({ ...DEFAULT_CONFIG, widgets: [{ kind: 'card', slot: 'top-left', scale: 100 }] }, []);
    expect(document.querySelector('[data-ov-slot="top-left"] [data-ov-widget="card"]')).not.toBeNull();
    expect(below.hidden && beside.hidden).toBe(true);
  });
});

describe('the scenes on the setup page', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const page = () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} });
    document.body.innerHTML = bodyOf('../overlay/setup.html');
    return document.querySelector<HTMLElement>('[data-ovs-scenes]')!;
  };

  it('puts a scene in the form and reads the same one back, showing only its own parts', () => {
    page();
    const form = document.querySelector<HTMLFormElement>('[data-ovs-scene-form]')!;
    const s: Scene = { ...SCENE_DEFAULTS.starting, title: 'going live', subtitle: 'potato talk', background: 'garden', showWidgets: true, countdown: { mode: 'clock', minutes: 10, at: new Date(2026, 9, 22, 18, 30).toISOString() } };
    fillSceneForm(form, s);
    expect(sceneFrom(form, s)).toEqual(s);
    expect(document.querySelector<HTMLElement>('[data-ovs-scenes] [data-ovs-for="starting"]')!.hidden).toBe(false);
    expect(document.querySelector<HTMLElement>('[data-ovs-scenes] [data-ovs-for="screenshare"]')!.hidden).toBe(true);
    const sh: Scene = { ...SCENE_DEFAULTS.screenshare, camera: { side: 'none', shape: 'wide' } };
    fillSceneForm(form, sh);
    expect(sceneFrom(form, sh)).toEqual(sh);
    const framed: Scene = {
      ...SCENE_DEFAULTS.screenshare,
      showMark: false,
      frame: { size: 'small', words: false, widgets: [{ kind: 'strip', place: 'below', scale: 90 }, { kind: 'tid', place: 'beside', scale: 100, style: 'mini' }] },
    };
    fillSceneForm(form, framed);
    expect(sceneFrom(form, framed)).toEqual(framed);
    expect(document.querySelector('[data-ovs-frame-count]')!.textContent).toBe('2 on');
    // the bar's switch is the screen share's; the wordmark's is every screen's but the loading screen's
    fillSceneForm(form, SCENE_DEFAULTS.brb);
    expect(form.querySelector<HTMLInputElement>('input[name="frameWords"]')!.closest<HTMLElement>('[data-ovs-for]')!.hidden).toBe(true);
    expect(form.querySelector<HTMLInputElement>('input[name="showMark"]')!.closest<HTMLElement>('[data-ovs-for]')!.hidden).toBe(false);
    fillSceneForm(form, SCENE_DEFAULTS.loading);
    expect(form.querySelector<HTMLInputElement>('input[name="showMark"]')!.closest<HTMLElement>('[data-ovs-for]')!.hidden).toBe(true);
    expect(localInput(null)).toBe('');
  });

  it("puts a second camera in the form on any screen, its corners as that screen has them", () => {
    page();
    const form = document.querySelector<HTMLFormElement>('[data-ovs-scene-form]')!;
    const place = form.querySelector<HTMLSelectElement>('select[name="secondPlace"]')!;
    const on = document.querySelector('[data-ovs-second-on]')!;
    const brb: Scene = { ...SCENE_DEFAULTS.brb, secondCamera: { place: 'top-right', shape: 'rounded', size: 'big', label: 'dog cam' } };
    fillSceneForm(form, brb);
    expect(sceneFrom(form, brb)).toEqual(brb);
    expect(on.textContent).toBe('on');
    expect(place.querySelector<HTMLOptionElement>('option[value="top-right"]')!.textContent).toBe('top right corner');
    // under the camera and under the screen are the screen share's
    expect(place.querySelector<HTMLOptionElement>('option[value="column"]')!.disabled).toBe(true);
    const sh: Scene = { ...SCENE_DEFAULTS.screenshare, secondCamera: { place: 'below', shape: 'wide', size: 'medium', label: '' } };
    fillSceneForm(form, sh);
    expect(sceneFrom(form, sh)).toEqual(sh);
    expect(place.querySelector<HTMLOptionElement>('option[value="column"]')!.disabled).toBe(false);
    expect(place.querySelector<HTMLOptionElement>('option[value="top-right"]')!.textContent).toBe(cornerWords('screenshare', 'top-right'));
    fillSceneForm(form, SCENE_DEFAULTS.ending);
    expect(sceneFrom(form, SCENE_DEFAULTS.ending).secondCamera).toEqual(SECOND_OFF);
    expect(on.textContent).toBe('');
  });

  it("says where the screen share's windows are", () => {
    expect(holeLines({ ...SCENE_DEFAULTS.screenshare })).toEqual(['screen capture: x 40, y 40, 1440 × 810', 'camera: x 1520, y 40, 360 × 360']);
    expect(holeLines({ ...SCENE_DEFAULTS.screenshare, frame: { ...SCENE_DEFAULTS.screenshare.frame, size: 'medium' } })[0]).toBe('screen capture: x 40, y 40, 1280 × 720');
    expect(holeLines({ ...SCENE_DEFAULTS.screenshare, camera: { side: 'none', shape: 'rounded' } })).toHaveLength(1);
    // and a second camera's, on any screen, by its name tag
    expect(holeLines(SCENE_DEFAULTS.brb)).toEqual([]);
    expect(holeLines({ ...SCENE_DEFAULTS.brb, secondCamera: { place: 'bottom-right', shape: 'wide', size: 'small', label: 'dog cam' } })).toEqual(['dog cam: x 1560, y 860, 320 × 180']);
    expect(holeLines({ ...SCENE_DEFAULTS.screenshare, secondCamera: { place: 'top-left', shape: 'circle', size: 'small', label: '' } })[2]).toBe('second camera (above your screen capture, it shows as a circle): x 70, y 70, 200 × 200');
  });

  it('makes ids from names that fit a record key and the URL', () => {
    expect(newScreenId('Coding BRB', 'brb', [])).toBe('coding-brb');
    expect(newScreenId('brb', 'brb', ['brb'])).toBe('brb-2');
    expect(newScreenId('(◕‿◕)', 'ending', [])).toBe('ending');
    expect(newScreenId('café time', 'brb', [])).toBe('cafe-time');
    expect(isScreenId('coding-brb')).toBe(true);
    expect(isScreenId('../x')).toBe(false);
  });

  it('screens remember their kind, name and ground in the record, and in the URL', () => {
    const s: Scene = { ...SCENE_DEFAULTS.ending, name: 'late night end', ground: 'soil' };
    const rec = toSceneRecord(s, '2026-10-01T00:00:00.000Z', new Date());
    expect(rec).toMatchObject({ kind: 'ending', name: 'late night end', ground: 'soil' });
    expect(fromSceneRecord('starting', rec)).toEqual(s);
    const url = readSceneParams(`?${sceneSearch(s, 'late-end')}`);
    expect(url.id).toBe('late-end');
    expect(url.kind).toBe('ending');
    expect(withSceneOverrides(SCENE_DEFAULTS.starting, url.overrides)).toMatchObject({ kind: 'ending', ground: 'soil' });
    expect(SCENE_DEFAULTS.brb.ground).toBe('meadow');
  });
});
