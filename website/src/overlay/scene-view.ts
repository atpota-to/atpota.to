/**
 * Draws a scene (scenes.ts) under the rest of the overlay: the backdrop, and either the
 * centre panel (starting, brb, ending) or the screen share's frame.
 *
 *   backdrops   day: the sky blue with drifting clouds and the sun; night: deep blue with
 *               stars and tonight's moon; garden: a butter sky with the sun and a cloud or
 *               two; butter: sunburst rays turning slowly
 *   grounds     meadow: the home page's hill with buttercups and grass tufts; grass: the
 *               about page's scalloped strip; soil with sprouts; or none (dimmed at night)
 *   panel       the wordmark, the title and subtitle, and on the starting screen the
 *               countdown (a timer from when the scene is shown, or to a time; when it
 *               runs out it says so, and onDone lets Poe cheer), on the end screen the
 *               streamer's links
 *   frame       the backdrop with frameHoles cut out (clip-path), a soft rim round each
 *               window, and the room left over: under the screen the bar with the title
 *               (unless frame.words is off, or it would be empty) and a slot for widgets;
 *               under the camera a column slot. layout.ts puts the scene's frame widgets
 *               in those two slots (data-ov-frame-slot) and shrinks them to fit
 *   second      a second camera (secondHole): its window cut out too, with the same rim,
 *               and its name tag on the rim. On the screen share over a corner of the
 *               screen it isn't cut out again (the screen is already), only rimmed. In a
 *               corner of any other screen, Poe and that corner's widgets stand clear of
 *               it (body[data-second], overlay.css) and the panel stays narrower than the
 *               room between the corners
 *   mark        the atpotato wordmark on the panel and the bar, unless showMark is off
 *   clock       the panel with the TID clock (tid.ts ticks it) in place of a countdown, and
 *               a "waiting" line with dots that keep on going
 *   splash      Anisota's loading screen in place of the backdrop and panel: its mark
 *               (anisota.ts draws it), the title under it, or with no title one of
 *               SPLASH_LINES every SPLASH_LINE_MS
 *
 * Every word is the streamer's and goes in through textContent.
 */

import { renderClouds } from '../scripts/weather-sky';
import { clearOf, countdownText, cutoutPath, frameHoles, secondHole, secondPlace, type Cutout, type Scene } from './scenes';

/** How often the countdown ticks. */
export const TICK_MS = 250;
export const DONE_TEXT = 'any second now…';
/** Anisota's own loading lines (its splashMessages.js), for a loading screen without a title. */
export const SPLASH_LINES = ['Powering on', 'Wiring the lights', 'Striking a match', 'Lighting the lamp', 'Turning on the lights', 'Checking conditions', 'Preparing your space', 'Adjusting the space'] as const;
export const SPLASH_LINE_MS = 3000;

export interface SceneView {
  /** Shows a scene, or none. A timer starts again only when its length changes. */
  show(scene: Scene | null): void;
}

export interface SceneViewOptions {
  /** The countdown ran out (once per countdown). */
  onDone?: () => void;
  win?: Window;
  now?: () => number;
}

export function mountScene(root: HTMLElement, opts: SceneViewOptions = {}): SceneView {
  const win = opts.win ?? window;
  const now = opts.now ?? (() => Date.now());
  const q = <T extends HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
  const back = q('[data-ovsc-back]');
  const panel = q('[data-ovsc-panel]');
  const title = q('[data-ovsc-title]');
  const sub = q('[data-ovsc-sub]');
  const count = q('[data-ovsc-count]');
  const links = q('[data-ovsc-links]');
  const below = q('[data-ovsc-below]');
  const bar = q('[data-ovsc-bar]');
  const barTitle = q('[data-ovsc-bar-title]');
  const barSub = q('[data-ovsc-bar-sub]');
  const column = q('[data-ov-frame-slot="beside"]');
  const holes = q('[data-ovsc-holes]');
  const screenHole = q('[data-ovsc-hole="screen"]');
  const cameraHole = q('[data-ovsc-hole="camera"]');
  const secondEl = q('[data-ovsc-hole="second"]');
  const tag = q('[data-ovsc-tag]');
  const clouds = root.querySelector<HTMLElement>('[data-ovsc-clouds]');
  const splash = q('[data-ovsc-splash]');
  const splashLine = q('[data-ovsc-splash-line]');
  const splashSub = q('[data-ovsc-splash-sub]');
  const tid = root.querySelector<HTMLElement>('[data-ovsc-tid]');
  const doc = root.ownerDocument;

  let timer: number | undefined;
  let lineTimer: number | undefined;
  let line = 0;
  let endsAt: number | null = null;
  let countdownKey = '';
  let done = false;

  const tick = () => {
    if (endsAt === null) return;
    const left = endsAt - now();
    const text = countdownText(left);
    count.textContent = text || DONE_TEXT;
    count.classList.toggle('is-done', !text);
    if (!text && !done) {
      done = true;
      opts.onDone?.();
    }
  };

  const place = (el: HTMLElement, r: { x: number; y: number; w: number; h: number }) => {
    el.style.left = `${r.x}px`;
    el.style.top = `${r.y}px`;
    el.style.width = `${r.w}px`;
    el.style.height = `${r.h}px`;
  };

  /** Poe and the corner's widgets step back in: no second camera in a corner. */
  const clearCorner = () => {
    doc.body.removeAttribute('data-second');
    for (const v of ['--ovsc-second-room', '--ovsc-second-down']) doc.body.style.removeProperty(v);
    root.style.removeProperty('--ovsc-side-room');
  };

  return {
    show(scene) {
      root.hidden = !scene;
      win.clearInterval(timer);
      win.clearInterval(lineTimer);
      if (!scene) {
        doc.body.removeAttribute('data-scene');
        clearCorner();
        return;
      }
      doc.body.dataset.scene = scene.kind;
      root.dataset.background = scene.background;
      root.dataset.ground = scene.ground;
      root.dataset.kind = scene.kind;
      root.dataset.mark = scene.showMark ? 'on' : 'off';

      const splashing = scene.kind === 'loading';
      splash.hidden = !splashing;
      if (splashing) {
        splashSub.textContent = scene.subtitle;
        splashSub.hidden = !scene.subtitle;
        const say = () => (splashLine.textContent = scene.title || SPLASH_LINES[line++ % SPLASH_LINES.length]!);
        say();
        if (!scene.title) lineTimer = win.setInterval(say, SPLASH_LINE_MS);
      }
      if (clouds) renderClouds(clouds, scene.background === 'day' ? 6 : scene.background === 'garden' ? 3 : 0, win);

      if (tid) tid.hidden = scene.kind !== 'clock';
      const framed = scene.kind === 'screenshare';
      panel.hidden = framed || splashing;
      below.hidden = !framed;
      if (!framed) column.hidden = true;

      // the second camera: its window, its rim and its name tag
      const second = secondHole(scene);
      const circle = scene.secondCamera.shape === 'circle';
      secondEl.hidden = !second;
      if (second) place(secondEl, second.r);
      secondEl.classList.toggle('is-circle', circle);
      tag.textContent = scene.secondCamera.label;
      tag.hidden = !scene.secondCamera.label;
      const cuts: Cutout[] = second && !second.over ? [{ r: second.r, circle }] : [];
      holes.hidden = !framed && !second;
      screenHole.hidden = !framed;
      cameraHole.hidden = true;
      clearCorner();

      if (framed) {
        const h = frameHoles(scene.camera, scene.frame.size, scene.secondCamera);
        back.style.clipPath = `path(evenodd, '${cutoutPath([{ r: h.screen }, ...(h.camera ? [{ r: h.camera, circle: scene.camera.shape === 'circle' }] : []), ...cuts])}')`;
        place(screenHole, h.screen);
        cameraHole.hidden = !h.camera;
        if (h.camera) place(cameraHole, h.camera);
        cameraHole.classList.toggle('is-circle', scene.camera.shape === 'circle');
        place(below, h.below);
        place(column, h.column);
        // Poe stands under the column, in the middle of it (overlay.css)
        doc.body.style.setProperty('--ovsc-column-mid', `${h.column.x + h.column.w / 2}px`);
        barTitle.textContent = scene.title;
        barSub.textContent = scene.subtitle;
        barSub.hidden = !scene.subtitle;
        bar.hidden = !scene.frame.words || (!scene.showMark && !scene.title && !scene.subtitle);
        root.dataset.camera = scene.camera.side;
        root.dataset.size = scene.frame.size;
      } else {
        back.style.clipPath = cuts.length ? `path(evenodd, '${cutoutPath(cuts)}')` : '';
        if (second) {
          // in a corner: Poe and the widgets there stand beside it or under it, and the
          // panel in the middle keeps clear of it
          doc.body.dataset.second = secondPlace(scene.kind, scene.secondCamera.place);
          doc.body.style.setProperty('--ovsc-second-room', `${clearOf(second.r.w)}px`);
          doc.body.style.setProperty('--ovsc-second-down', `${clearOf(second.r.h)}px`);
          root.style.setProperty('--ovsc-side-room', `${clearOf(second.r.w)}px`);
        }
        title.textContent = scene.title;
        sub.textContent = scene.subtitle;
        sub.hidden = !scene.subtitle;
        links.replaceChildren(
          ...(scene.kind === 'ending' ? scene.links : []).map((text) => {
            const li = doc.createElement('li');
            li.textContent = text;
            return li;
          }),
        );
        links.hidden = links.childElementCount === 0;
      }

      // the starting screen's countdown
      const cd = scene.kind === 'starting' ? scene.countdown : null;
      const key = cd && cd.mode === 'timer' ? `timer:${cd.minutes}` : cd && cd.mode === 'clock' && cd.at ? `clock:${cd.at}` : '';
      if (key !== countdownKey) {
        countdownKey = key;
        done = false;
        endsAt = !cd || !key ? null : cd.mode === 'timer' ? now() + cd.minutes * 60_000 : Date.parse(cd.at!);
      }
      count.hidden = endsAt === null;
      if (endsAt !== null) {
        tick();
        timer = win.setInterval(tick, TICK_MS);
      }
    },
  };
}
