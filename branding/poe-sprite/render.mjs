// Draws Poe's rpg.actor sprite sheets, pixel by pixel, and the previews beside them.
//   node branding/poe-sprite/render.mjs
// Writes what gets published into website/public/poe-sprite/, so the site serves it:
//   poe-sprite.png          the main sheet: 144x192, a 3x4 grid of 48x48 frames
//   emotes/<name>.png       the same sheet with each of Poe's other faces
//   manifest.json           what the sheets are, for mentions/src/tools/rpg-sprite.js
// and what is only for looking at into this folder:
//   frames/                 the main sheet's twelve frames on their own, 48x48 each
//   poe-sprite-preview.png  those twelve frames at 8x, labelled, on a light and a dark ground
//   poe-sprite-faces.png    every face, standing, from the front and both sides
//   poe-sprite-contact-sheet.png  the walk and every face in one picture, to show the set
//   poe-sprite-walk.gif     the four walk cycles, played in the order rpg.actor plays them
// No dependencies. The layout is rpg.actor's baseline (see README.md): rows are
// down, left, right, up; columns are step, idle, step; a walk plays 0, 1, 2, 1.
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const OUT = dirname(fileURLToPath(import.meta.url));
const SITE = join(OUT, '..', '..', 'website', 'public', 'poe-sprite');
const FW = 48;
const FH = 48;
const COLS = 3;
const ROWS = 4;

// The three browns and two greens are the mascot's own (brandkit/atpotato-mascot.svg).
// The rest are a step lighter or darker, for the shading the pixel style wants.
const PALETTE = {
  o: '#7f6339', // outer edge of the skin
  t: '#a58650', // skin, and the @ (brand)
  T: '#b99b63', // skin, lit
  s: '#927543', // skin, in shade
  c: '#e3ce90', // body (brand)
  C: '#eedda6', // body, lit
  k: '#d4bc7e', // body, in shade
  e: '#725b36', // eyes and mouth (brand)
  v: '#39b54a', // vine (brand)
  w: '#2a933f', // vine, in shade
  l: '#006837', // leaf (brand)
  d: '#004a28', // leaf edge
  h: '#1c8c4b', // leaf, lit
};

// ---------------------------------------------------------------- a frame

const blank = () => Array.from({ length: FH }, () => Array(FW).fill('.'));

function put(g, x, y, ch) {
  if (ch === '.' || ch === ' ' || x < 0 || y < 0 || x >= FW || y >= FH) return;
  g[y][x] = ch;
}

/** Paints rows of palette letters with their top-left corner at x, y. `flip` mirrors them. */
function stamp(g, x, y, rows, flip = false) {
  rows.forEach((row, j) => {
    const line = flip ? [...row].reverse() : [...row];
    line.forEach((ch, i) => put(g, x + i, y + j, ch));
  });
}

/** Like stamp, but only onto the body's cream, so a mark never spills onto the skin. */
function mark(g, x, y, rows, flip = false) {
  let missed = 0;
  rows.forEach((row, j) => {
    const line = flip ? [...row].reverse() : [...row];
    line.forEach((ch, i) => {
      if (ch === '.') return;
      const at = g[y + j]?.[x + i];
      if (at === 'c' || at === 'C' || at === 'k') put(g, x + i, y + j, ch);
      else missed += 1;
    });
  });
  return missed; // how many pixels fell off the cream and were left out
}

/** A part of the face. Unlike the @, a face that loses a pixel to the skin is a mistake. */
function feature(g, x, y, rows, flip = false) {
  const missed = mark(g, x, y, rows, flip);
  if (missed) throw new Error(`a face part at ${x},${y} runs ${missed}px off the cream: ${rows.join(' ')}`);
}

// ---------------------------------------------------------------- the body

/**
 * Poe's body: an egg, a little wider at the bottom, leaning the way the mascot leans.
 * `lean` is how many pixels the top sits to the right of the bottom's middle.
 */
function body(g, { cx, top, w, h, lean = 0, skin = 3.05 }) {
  const a = w / 2;
  const b = h / 2;
  const cy = top + b;
  const n = 2.35;
  const inside = Array.from({ length: FH }, () => Array(FW).fill(false));
  for (let y = 0; y < FH; y++) {
    const u = (y + 0.5 - cy) / b;
    if (Math.abs(u) >= 1) continue;
    const half = a * (1 + 0.09 * u);
    const mid = cx - lean * u;
    for (let x = 0; x < FW; x++) {
      const px = (x + 0.5 - mid) / half;
      if (Math.abs(px) ** n + Math.abs(u) ** n <= 1) inside[y][x] = true;
    }
  }
  const isIn = (x, y) => x >= 0 && y >= 0 && x < FW && y < FH && inside[y][x];
  // How far each pixel sits from the outside, to cut the skin to an even thickness.
  const depth = (x, y) => {
    let best = Infinity;
    for (let j = -5; j <= 5; j++) {
      for (let i = -5; i <= 5; i++) {
        if (!isIn(x + i, y + j)) best = Math.min(best, Math.hypot(i, j));
      }
    }
    return best;
  };
  for (let y = 0; y < FH; y++) {
    for (let x = 0; x < FW; x++) {
      if (!inside[y][x]) continue;
      const edge = !isIn(x - 1, y) || !isIn(x + 1, y) || !isIn(x, y - 1) || !isIn(x, y + 1);
      const d = depth(x, y);
      // Light comes from the upper left: `lit` is 1 facing it, -1 facing away.
      const nx = (x + 0.5 - cx) / a;
      const ny = (y + 0.5 - cy) / b;
      const len = Math.hypot(nx, ny) || 1;
      const lit = (-0.62 * nx - 0.78 * ny) / len;
      if (edge) g[y][x] = 'o';
      else if (d <= skin) g[y][x] = lit > 0.5 ? 'T' : lit < -0.55 ? 's' : 't';
      else if (d <= skin + 1.05 && lit < -0.35) g[y][x] = 'k';
      else if (d <= skin + 1.05 && lit > 0.8) g[y][x] = 'C';
      else g[y][x] = 'c';
    }
  }
}

// ---------------------------------------------------------------- marks on the body

// An eye is drawn in a 4x4 box. `dy` moves a shorter or taller one into place, and
// `handed` marks one that differs between Poe's two eyes: as written it is the eye on the
// viewer's left, and it is mirrored for the other. A fifth column grows to the right from
// the front, which keeps both big eyes two pixels from the mouth and off the skin when
// Poe leans into a step.
const OPEN = { rows: ['.ee.', 'eeee', 'eeee', '.ee.'] };
const BIG = { rows: ['.eee.', 'eCCee', 'eCeee', 'eeeee', '.eee.'], dy: -1 };
const ARC = { rows: ['.ee.', 'e..e'], dy: 1 };
const LASH = { rows: ['e..e', '.ee.'], dy: 1 };
const SHUT = { rows: ['eeee'], dy: 2 };
const EX = { rows: ['e..e', '.ee.', '.ee.', 'e..e'] };
// Scawy: a brow that slants down toward the mouth and overhangs the eye by a pixel on
// that side, a clear row, then a smaller eye. A brow that touches the eye reads as a
// smudge at this size.
const CROSS = { rows: ['..e..', '...ee', '.....', '.ee..', 'eeee.', '.ee..'], dy: -2, handed: true };

// A mouth sits in a box 5 wide from the front and 4 wide from the side.
const SMILE = { rows: ['e...e', '.eee.'], side: ['e..e', '.ee.'] };
const FROWN = { rows: ['.eee.', 'e...e'], side: ['.ee.', 'e..e'] };
const OH = { rows: ['ee', 'ee', 'ee'], dx: 1 };
const DOT = { rows: ['ee', 'ee'], dx: 1 };

/**
 * Poe's faces, the eight the site has (website/src/assets/mascot) and a blink. `name` is
 * the expression's name in the record: rpg.actor's own word where it has one for the
 * face, so a game that asks for "shock" gets Poe's wow. `label` is what Poe calls it.
 * `eyes` are the viewer's left and right, from the front.
 */
export const FACES = [
  { name: 'neutral', label: 'Normal', eyes: [OPEN, OPEN], mouth: SMILE },
  { name: 'blink', label: 'Blink', eyes: [SHUT, SHUT], mouth: SMILE },
  { name: 'happy', label: 'Happy', eyes: [ARC, ARC], mouth: SMILE },
  { name: 'kawaii', label: 'Kawaii', eyes: [BIG, BIG], mouth: SMILE },
  { name: 'wink', label: 'Wink', eyes: [BIG, ARC], mouth: SMILE },
  { name: 'shock', label: 'Wow', eyes: [BIG, BIG], mouth: OH },
  { name: 'tired', label: 'Sleepy', eyes: [LASH, LASH], mouth: SMILE },
  { name: 'angry', label: 'Scawy', eyes: [CROSS, CROSS], mouth: FROWN },
  { name: 'dead', label: 'Dead', eyes: [EX, EX], mouth: DOT },
];

/**
 * One eye, its 4x4 box at x, y. `mirror` draws a handed eye as the other one, which puts
 * its fifth column on the left. `outLeft` grows a wider eye that has no hand leftward.
 */
function eye(g, x, y, spec, { mirror = false, outLeft = false } = {}) {
  const extra = spec.rows[0].length - 4;
  const flip = mirror && Boolean(spec.handed);
  feature(g, x - ((spec.handed ? flip : outLeft) ? extra : 0), y + (spec.dy ?? 0), spec.rows, flip);
}

const AT = [
  '....ttttttt....',
  '..ttttttttttt..',
  '.ttt.......ttt.',
  'ttt..ttttt..ttt',
  'tt..ttttttt..tt',
  'tt..tt...tt..tt',
  'tt..tt...tt..tt',
  'tt..ttttttt.ttt',
  'tt...ttttttttt.',
  'ttt.......tt...',
  '.ttt...........',
  '..tttttttttt...',
  '....tttttttt...',
];

// The @ as it wraps round the belly when Poe turns: its far side thins out.
const AT_LEFT = [
  '..tttttt..',
  '.tttttttt.',
  'tt.....ttt',
  't..tttt.tt',
  't.tt..t.tt',
  't.tt..t.tt',
  't.tt..t.tt',
  't..ttttttt',
  't....tttt.',
  'tt........',
  '.tttttttt.',
  '..tttttt..',
];
const AT_RIGHT = [
  '..tttttt..',
  '.tttttttt.',
  'ttt.....tt',
  'tt.ttt...t',
  'tt.t.tt..t',
  'tt.t.tt..t',
  'tt.t.tt..t',
  'tt.ttttttt',
  'tt...tttt.',
  'ttt.......',
  '.tttttttt.',
  '..tttttt..',
];

// ---------------------------------------------------------------- arms

// A heart-shaped leaf for a hand. UP has its lobes on top, DOWN hangs by its point.
const LEAF_UP = ['.dd.dd.', 'dlldlld', 'dlhllld', 'dllllld', '.dllld.', '..dld..', '...d...'];
const LEAF_DOWN = ['...d...', '..dld..', '.dllld.', 'dlhllld', 'dllllld', 'dlldlld', '.dd.dd.'];

/**
 * An arm on the viewer's left of a body whose edge is at `x` and whose shoulder is at row `y`.
 * `pose` is hang (at rest), up (swung forward, the mascot's wave) or back (swung behind).
 * Pass `flip` for the arm on the viewer's right.
 */
function arm(g, x, y, pose, flip = false) {
  const at = (i, j, ch) => put(g, flip ? x - i : x + i, y + j, ch);
  // a leaf is the same shape either way round, so it is never mirrored and stays lit from the left
  const leaf = (i, j, rows) => stamp(g, flip ? x - i - 6 : x + i, y + j, rows);
  if (pose === 'up') {
    // out, then up to a leaf held at eye level
    for (const [i, j, ch] of [[0, 0, 'v'], [-1, 0, 'v'], [-2, 0, 'v'], [0, 1, 'w'], [-1, 1, 'w'], [-2, 1, 'w'], [-3, 1, 'w'],
      [-3, 0, 'v'], [-4, 0, 'w'], [-3, -1, 'v'], [-4, -1, 'v'], [-4, -2, 'v'], [-3, -2, 'w'], [-4, -3, 'v'], [-3, -3, 'w']]) at(i, j, ch);
    leaf(-7, -10, LEAF_UP);
  } else if (pose === 'back') {
    // tucked in close, the leaf hanging low and half behind the body
    for (const [i, j, ch] of [[0, 0, 'v'], [-1, 0, 'v'], [0, 1, 'w'], [-1, 1, 'v'], [-2, 1, 'v'], [-1, 2, 'w'], [-2, 2, 'v'], [-2, 3, 'v'], [-1, 3, 'w']]) at(i, j, ch);
    leaf(-5, 4, LEAF_DOWN);
  } else {
    // out, then down to a hanging leaf
    for (const [i, j, ch] of [[0, 0, 'v'], [-1, 0, 'v'], [-2, 0, 'v'], [-3, 0, 'v'], [-4, 0, 'v'], [0, 1, 'w'], [-1, 1, 'w'], [-2, 1, 'w'], [-3, 1, 'w'], [-4, 1, 'v'], [-5, 1, 'v'],
      [-4, 2, 'w'], [-5, 2, 'v'], [-5, 3, 'v'], [-4, 3, 'w']]) at(i, j, ch);
    leaf(-8, 4, LEAF_DOWN);
  }
}

// ---------------------------------------------------------------- feet

// Poe has no legs on the hill at atpota.to. These are for walking: small, skin-coloured,
// and tucked under the body so they only show from the ankle down.
const FOOT = ['.ooooo.', 'otTttso', 'otttsso', 'otttsso', 'ossssoo', '.ooooo.'];
const FOOT_SIDE = ['..oooooo.', '.oTtttsso', 'otttttsso', 'ottttssso', '.ooooooo.'];
const FOOT_SIDE_FAR = ['..oooooo.', '.osssssso', 'ossssssso', 'ossssssso', '.ooooooo.'];

// ---------------------------------------------------------------- the four views

/**
 * Poe from the front, or from behind with `back`.
 * `step` is -1 or 1 for the two step frames and 0 for standing.
 */
function front(step, face, back = false) {
  const g = blank();
  const dy = step === 0 ? 0 : 1;
  const lean = back ? -1.75 : 1.75;
  const top = 6 + dy;
  // Which foot is nearer the viewer. Walking toward the viewer, that is the one stepping
  // forward; walking away, the one left behind.
  const nearLeft = back ? step === -1 : step === 1;
  const nearRight = back ? step === 1 : step === -1;
  const footY = 42;
  const feet = (near) => {
    if (step === 0) {
      if (near) return;
      stamp(g, 13, footY, FOOT);
      stamp(g, 28, footY, FOOT, true);
      return;
    }
    if (nearLeft === near) stamp(g, 13, near ? footY : footY - 2, FOOT);
    if (nearRight === near) stamp(g, 28, near ? footY : footY - 2, FOOT, true);
  };
  // The arm across from the forward foot swings up.
  const leftPose = step === 0 ? 'hang' : (back ? step === 1 : step === -1) ? 'up' : 'back';
  const rightPose = step === 0 ? 'hang' : leftPose === 'up' ? 'back' : 'up';
  arm(g, 9, 26 + dy, leftPose);
  arm(g, 38, 26 + dy, rightPose, true);
  feet(false);
  body(g, { cx: 24, top, w: 32, h: 38, lean });
  feet(true);
  if (back) {
    mark(g, 17, 15 + dy, ['tt', 'tt']);
    mark(g, 28, 22 + dy, ['tt']);
    mark(g, 20, 31 + dy, ['t']);
    mark(g, 26, 33 + dy, ['tt', 'tt']);
  } else {
    // the right eye sits a pixel lower, the way the mascot's face tilts with its lean
    eye(g, 16, 13 + dy, face.eyes[0]);
    eye(g, 30, 14 + dy, face.eyes[1], { mirror: true });
    feature(g, 23 + (face.mouth.dx ?? 0), 16 + dy, face.mouth.rows);
    mark(g, 16, 22 + dy, AT);
    mark(g, 32, 33 + dy, ['tt', 'tt']);
    mark(g, 34, 30 + dy, ['t']);
  }
  return g;
}

/**
 * Poe walking left, or right with `right`. Laid out facing left; X() turns each piece round
 * for the right-facing row, so the body is lit from the upper left either way.
 */
function side(step, face, right = false) {
  const g = blank();
  const dy = step === 0 ? 0 : 1;
  const X = (x, w = 1) => (right ? FW - x - w : x);
  const footY = 43;
  // The near side is the one the viewer sees. On step -1 the near foot is the forward one.
  const nearFwd = step === -1;
  if (step === 0) {
    stamp(g, X(15, 9), footY, FOOT_SIDE_FAR, right);
    stamp(g, X(18, 9), footY, FOOT_SIDE, right);
  } else {
    stamp(g, X(nearFwd ? 25 : 12, 9), nearFwd ? footY - 1 : footY, FOOT_SIDE_FAR, right);
    // The far arm shows past the body: held up ahead, or trailing behind.
    if (nearFwd) {
      for (const [x, y] of [[7, 26], [8, 26], [8, 27], [9, 27], [9, 28], [10, 28]]) put(g, X(x), y + dy, 'w');
      stamp(g, X(3, 7), 19 + dy, LEAF_UP);
    } else {
      for (const [x, y] of [[36, 27], [37, 27], [37, 28], [38, 28]]) put(g, X(x), y + dy, 'w');
      stamp(g, X(35, 7), 29 + dy, LEAF_DOWN);
    }
  }
  body(g, { cx: 24, top: 6 + dy, w: 28, h: 38 });
  if (step !== 0) stamp(g, X(nearFwd ? 12 : 25, 9), nearFwd ? footY : footY - 1, FOOT_SIDE, right);
  // The face and the @ sit toward the way Poe is going. The @ is drawn again for each
  // side, not mirrored, so it never reads backwards.
  // Facing left shows Poe's left eye, which from the front is the one on the viewer's right.
  const mouth = face.mouth.side ?? face.mouth.rows;
  const inset = face.mouth.dx ?? 0;
  feature(g, right ? X(15, 4) + 4 - inset - mouth[0].length : 15 + inset, 16 + dy, mouth);
  eye(g, X(20, 4), 13 + dy, face.eyes[right ? 0 : 1], { mirror: !right, outLeft: right });
  mark(g, X(13, 10), 22 + dy, right ? AT_RIGHT : AT_LEFT);
  if (right) {
    mark(g, 13, 33 + dy, ['tt']);
  } else {
    // the mascot's two spots are on Poe's left, which only this row shows
    mark(g, 25, 34 + dy, ['tt', 'tt']);
    mark(g, 28, 31 + dy, ['t']);
  }
  // The near arm: a short vine from the shoulder, the leaf swinging below it.
  const sx = 27;
  const sy = 26 + dy;
  const vine = (cells) => cells.forEach(([i, j]) => { put(g, X(sx + i + 1), sy + j, 'w'); put(g, X(sx + i), sy + j, 'v'); });
  if (step === 0) {
    vine([[0, 0], [0, 1], [0, 2]]);
    stamp(g, X(sx - 3, 7), sy + 3, LEAF_DOWN);
  } else if (nearFwd) {
    // the near foot is forward, so the near arm is behind
    vine([[0, 0], [0, 1], [1, 1], [1, 2], [2, 2]]);
    stamp(g, X(sx, 7), sy + 2, LEAF_DOWN);
  } else {
    // forward, across the belly
    vine([[0, 0], [0, 1], [-1, 1], [-1, 2], [-2, 2]].reverse());
    stamp(g, X(sx - 6, 7), sy + 2, LEAF_DOWN);
  }
  return g;
}

/** The twelve frames of one face, [row][column]: rows down, left, right, up; columns step, idle, step. */
export function frames(face = FACES[0]) {
  const steps = [-1, 0, 1];
  return [
    steps.map((s) => front(s, face)),
    steps.map((s) => side(s, face)),
    steps.map((s) => side(s, face, true)),
    steps.map((s) => front(s, face, true)),
  ];
}

// ---------------------------------------------------------------- writing images

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

function crc32(buf) {
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

/** An RGBA PNG from a w*h*4 byte buffer. */
function png(w, h, rgba) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 6, 0, 0, 0], 8);
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

class Canvas {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.px = Buffer.alloc(w * h * 4);
  }
  fill(x, y, w, h, hex) {
    const [r, g, b] = rgb(hex);
    for (let j = Math.max(0, y); j < Math.min(this.h, y + h); j++) {
      for (let i = Math.max(0, x); i < Math.min(this.w, x + w); i++) this.px.set([r, g, b, 255], (j * this.w + i) * 4);
    }
  }
  frame(g, x, y, scale = 1) {
    g.forEach((row, j) => row.forEach((ch, i) => {
      if (ch !== '.') this.fill(x + i * scale, y + j * scale, scale, scale, PALETTE[ch]);
    }));
  }
  text(str, x, y, scale, hex) {
    let cx = Math.round(x);   // a centred label can land on half a pixel
    const top = Math.round(y);
    for (const ch of str.toUpperCase()) {
      const glyph = FONT[ch];
      if (glyph) glyph.forEach((row, j) => [...row].forEach((bit, i) => { if (bit === '#') this.fill(cx + i * scale, top + j * scale, scale, scale, hex); }));
      cx += 6 * scale;
    }
  }
  png() {
    return png(this.w, this.h, this.px);
  }
}

// A 5x7 font for the labels on the previews: capitals, digits, a full stop and a times sign.
const FONT = Object.fromEntries(Object.entries({
  A: '.###.|#...#|#...#|#####|#...#|#...#|#...#', B: '####.|#...#|#...#|####.|#...#|#...#|####.', C: '.###.|#...#|#....|#....|#....|#...#|.###.',
  D: '####.|#...#|#...#|#...#|#...#|#...#|####.', E: '#####|#....|#....|####.|#....|#....|#####', F: '#####|#....|#....|####.|#....|#....|#....',
  G: '.###.|#...#|#....|#.###|#...#|#...#|.###.', H: '#...#|#...#|#...#|#####|#...#|#...#|#...#', I: '.###.|..#..|..#..|..#..|..#..|..#..|.###.',
  J: '..###|...#.|...#.|...#.|...#.|#..#.|.##..', K: '#...#|#..#.|#.#..|##...|#.#..|#..#.|#...#', L: '#....|#....|#....|#....|#....|#....|#####',
  M: '#...#|##.##|#.#.#|#.#.#|#...#|#...#|#...#', N: '#...#|##..#|#.#.#|#..##|#...#|#...#|#...#', O: '.###.|#...#|#...#|#...#|#...#|#...#|.###.',
  P: '####.|#...#|#...#|####.|#....|#....|#....', Q: '.###.|#...#|#...#|#...#|#.#.#|#..#.|.##.#', R: '####.|#...#|#...#|####.|#.#..|#..#.|#...#',
  S: '.####|#....|#....|.###.|....#|....#|####.', T: '#####|..#..|..#..|..#..|..#..|..#..|..#..', U: '#...#|#...#|#...#|#...#|#...#|#...#|.###.',
  V: '#...#|#...#|#...#|#...#|#...#|.#.#.|..#..', W: '#...#|#...#|#...#|#.#.#|#.#.#|##.##|#...#', X: '#...#|#...#|.#.#.|..#..|.#.#.|#...#|#...#',
  Y: '#...#|#...#|.#.#.|..#..|..#..|..#..|..#..', Z: '#####|....#|...#.|..#..|.#...|#....|#####', 0: '.###.|#...#|#..##|#.#.#|##..#|#...#|.###.',
  1: '..#..|.##..|..#..|..#..|..#..|..#..|.###.', 2: '.###.|#...#|....#|...#.|..#..|.#...|#####', 3: '####.|....#|....#|.###.|....#|....#|####.',
  4: '...#.|..##.|.#.#.|#..#.|#####|...#.|...#.', 5: '#####|#....|####.|....#|....#|#...#|.###.', 6: '.###.|#....|#....|####.|#...#|#...#|.###.',
  7: '#####|....#|...#.|..#..|..#..|..#..|..#..', 8: '.###.|#...#|#...#|.###.|#...#|#...#|.###.', 9: '.###.|#...#|#...#|.####|....#|....#|.###.',
  '.': '.....|.....|.....|.....|.....|.##..|.##..', '×': '.....|.....|#...#|.#.#.|..#..|.#.#.|#...#',
}).map(([k, v]) => [k, v.split('|')]));

/** An animated GIF from frames of palette indexes. Index 0 is transparent when `clear`. */
function gif(w, h, colours, images, delayMs, clear = false) {
  const bits = Math.max(2, Math.ceil(Math.log2(colours.length)));
  const table = Buffer.alloc(3 * (1 << bits));
  colours.forEach((hex, i) => table.set(rgb(hex), i * 3));
  const parts = [
    Buffer.from('GIF89a'),
    Buffer.from([w & 255, w >> 8, h & 255, h >> 8, 0xf0 | (bits - 1), 0, 0]),
    table,
    Buffer.from([0x21, 0xff, 11, ...Buffer.from('NETSCAPE2.0'), 3, 1, 0, 0, 0]),
  ];
  const cs = Math.round(delayMs / 10);
  for (const img of images) {
    parts.push(Buffer.from([0x21, 0xf9, 4, clear ? 0x09 : 0x04, cs & 255, cs >> 8, 0, 0]));
    parts.push(Buffer.from([0x2c, 0, 0, 0, 0, w & 255, w >> 8, h & 255, h >> 8, 0]));
    parts.push(Buffer.from([bits]), lzw(img, bits), Buffer.from([0]));
  }
  parts.push(Buffer.from([0x3b]));
  return Buffer.concat(parts);
}

function lzw(indexes, minBits) {
  const clearCode = 1 << minBits;
  const endCode = clearCode + 1;
  const out = [];
  let acc = 0;
  let accBits = 0;
  let size = minBits + 1;
  let next = endCode + 1;
  let dict = new Map();
  const emit = (code) => {
    acc |= code << accBits;
    accBits += size;
    while (accBits >= 8) { out.push(acc & 255); acc >>>= 8; accBits -= 8; }
  };
  emit(clearCode);
  let prefix = indexes[0];
  for (let i = 1; i < indexes.length; i++) {
    const k = indexes[i];
    const key = prefix * 4096 + k;
    const hit = dict.get(key);
    if (hit !== undefined) { prefix = hit; continue; }
    emit(prefix);
    if (next < 4096) {
      dict.set(key, next++);
      if (next > (1 << size) && size < 12) size++;
    } else {
      emit(clearCode);
      dict = new Map();
      next = endCode + 1;
      size = minBits + 1;
    }
    prefix = k;
  }
  emit(prefix);
  emit(endCode);
  if (accBits > 0) out.push(acc & 255);
  const blocks = [];
  for (let i = 0; i < out.length; i += 255) {
    const slice = out.slice(i, i + 255);
    blocks.push(Buffer.from([slice.length, ...slice]));
  }
  return Buffer.concat(blocks);
}

// ---------------------------------------------------------------- the files

const all = frames();
const DIRECTIONS = ['down', 'left', 'right', 'up'];
const SPEED_MS = 200; // what the lexicon says a record without a speed plays at

function sheetOf(grid) {
  const sheet = new Canvas(FW * COLS, FH * ROWS);
  grid.forEach((row, r) => row.forEach((g, c) => sheet.frame(g, c * FW, r * FH)));
  return sheet;
}

// 1. What gets published: a sheet for each face, and a manifest that says what they are.
mkdirSync(join(SITE, 'emotes'), { recursive: true });
const files = FACES.map((face, i) => {
  const file = i === 0 ? 'poe-sprite.png' : `emotes/${face.name}.png`;
  writeFileSync(join(SITE, file), sheetOf(frames(face)).png());
  return { name: face.name, label: face.label, file };
});
writeFileSync(join(SITE, 'manifest.json'), `${JSON.stringify({
  name: 'Poe',
  sheet: files[0].file,
  width: FW * COLS,
  height: FH * ROWS,
  columns: COLS,
  rows: ROWS,
  frames: COLS * ROWS,
  frameWidth: FW,
  frameHeight: FH,
  animationSpeed: SPEED_MS,
  backdrop: 'sunrise',
  emotes: files,
}, null, 2)}\n`);

// The main sheet's frames, each on its own.
mkdirSync(join(OUT, 'frames'), { recursive: true });
all.forEach((row, r) => row.forEach((g, c) => {
  const one = new Canvas(FW, FH);
  one.frame(g, 0, 0);
  writeFileSync(join(OUT, 'frames', `${DIRECTIONS[r]}-${c}-${c === 1 ? 'idle' : 'step'}.png`), one.png());
}));

// 2. A labelled look at every frame, at 8x, on a light ground and a dark one.
{
  const S = 8;
  const pad = 16;
  const label = 68;
  const cell = FW * S;
  const half = label + COLS * cell + pad;
  const sheetH = 40 + ROWS * (cell + pad);
  const pv = new Canvas(half * 2 + pad, sheetH + pad);
  const grounds = [['#f4ecd8', '#fbf6e9', '#6b5a3a'], ['#27303f', '#2f3a4c', '#c9d2e0']];
  pv.fill(0, 0, pv.w, pv.h, '#ffffff');
  grounds.forEach(([bg, tile, ink], side) => {
    const x0 = pad + side * half;
    pv.fill(x0 - pad / 2, pad / 2, half - pad / 2 + pad / 2, sheetH, bg);
    ['step', 'idle', 'step'].forEach((name, c) => pv.text(`${c} ${name}`, x0 + label + c * cell + cell / 2 - 36, 20, 2, ink));
    all.forEach((row, r) => {
      const y = 40 + r * (cell + pad);
      pv.text(DIRECTIONS[r], x0, y + cell / 2 - 7, 2, ink);
      row.forEach((g, c) => {
        const x = x0 + label + c * cell;
        pv.fill(x + 2, y + 2, cell - 4, cell - 4, tile);
        pv.frame(g, x, y, S);
      });
    });
  });
  writeFileSync(join(OUT, 'poe-sprite-preview.png'), pv.png());
}

// 3. Every face, standing: from the front, facing left and facing right.
{
  const S = 4;
  const pad = 16;
  const cell = FW * S;
  const perRow = 3;
  const boxW = 3 * cell + pad;
  const boxH = cell + 34;
  const pv = new Canvas(pad + perRow * (boxW + pad), pad + Math.ceil(FACES.length / perRow) * (boxH + pad));
  pv.fill(0, 0, pv.w, pv.h, '#ffffff');
  FACES.forEach((face, i) => {
    const x0 = pad + (i % perRow) * (boxW + pad);
    const y0 = pad + Math.floor(i / perRow) * (boxH + pad);
    pv.fill(x0, y0, boxW, boxH, '#f4ecd8');
    const title = face.label.toLowerCase() === face.name ? face.name : `${face.name}  ${face.label}`;
    pv.text(title, x0 + 10, y0 + 10, 2, '#6b5a3a');
    const grid = frames(face);
    [grid[0][1], grid[1][1], grid[2][1]].forEach((g, k) => pv.frame(g, x0 + pad / 2 + k * cell, y0 + 30, S));
  });
  writeFileSync(join(OUT, 'poe-sprite-faces.png'), pv.png());
}

// 4. The contact sheet: the walk in all four directions, then every face from the front
// and mid-step to each side. One picture of the whole set, sized to post (under 2000px).
{
  const INK = '#725b36';
  const DIM = '#a08a5e';
  const GROUND = '#f4ecd8';
  const TILE = '#fbf6e9';
  const M = 48;            // margin
  const gutter = 100;      // the faces' row labels
  const FS = 4;            // the faces, at 4x
  const WS = 3;            // the walk, at 3x
  const gap = 6;
  const line = 14;         // a label at 2x
  const cell = FW * FS;
  const gridW = FACES.length * cell + (FACES.length - 1) * gap;
  const W = M + gutter + gridW + M;
  const wide = (str, scale) => str.length * 6 * scale - scale;

  const walkY = M + 56 + 40;
  const stripY = walkY + 21 + 14;
  const stripH = 14 + line + 10 + FH * WS + 8 + line + 14;
  const facesY = stripY + stripH + 44;
  const headY = facesY + 21 + 18;
  const rowsY = headY + line + 6 + line + 12;
  const views = [['down', 0, 1], ['left', 1, 0], ['right', 2, 2]];   // label, sheet row, column
  const noteY = rowsY + views.length * cell + (views.length - 1) * gap + 20;
  const pv = new Canvas(W, noteY + line + M);
  pv.fill(0, 0, pv.w, pv.h, GROUND);

  pv.text('poe', M, M, 8, INK);
  pv.text(`poe.atpota.to   rpg.actor sprite   ${FW}\u00d7${FH} frames   ${ROWS} directions   ${FACES.length} faces`,
    M + wide('poe', 8) + 32, M + 56 - line, 2, DIM);

  // The walk: one panel a direction, its three frames in the order the sheet holds them.
  pv.text('walk', M, walkY, 3, INK);
  pv.text(`the main sheet   ${FW * COLS}\u00d7${FH * ROWS}   plays step idle step idle`, M + wide('walk', 3) + 24, walkY + 7, 2, DIM);
  const panelGap = 20;
  const panelW = (W - 2 * M - (ROWS - 1) * panelGap) / ROWS;
  const frameW = FW * WS;
  all.forEach((row, r) => {
    const x0 = M + r * (panelW + panelGap);
    const inset = (panelW - COLS * frameW) / 2;
    pv.fill(x0, stripY, panelW, stripH, TILE);
    pv.text(DIRECTIONS[r], x0 + 14, stripY + 14, 2, INK);
    row.forEach((g, c) => {
      const x = x0 + inset + c * frameW;
      const y = stripY + 14 + line + 10;
      pv.frame(g, x, y, WS);
      const name = c === 1 ? 'idle' : 'step';
      pv.text(name, x + (frameW - wide(name, 2)) / 2, y + FH * WS + 8, 2, DIM);
    });
  });

  // The faces: a column each, named as the record names it, with Poe's own word under it.
  pv.text('faces', M, facesY, 3, INK);
  pv.text('one sheet each   the same twelve frames with another face', M + wide('faces', 3) + 24, facesY + 7, 2, DIM);
  FACES.forEach((face, i) => {
    const x = M + gutter + i * (cell + gap);
    pv.text(face.name, x + (cell - wide(face.name, 2)) / 2, headY, 2, INK);
    if (face.label.toLowerCase() !== face.name) pv.text(face.label, x + (cell - wide(face.label, 2)) / 2, headY + line + 6, 2, DIM);
    const grid = frames(face);
    views.forEach(([, r, c], k) => {
      const y = rowsY + k * (cell + gap);
      pv.fill(x, y, cell, cell, TILE);
      pv.frame(grid[r][c], x, y, FS);
    });
  });
  views.forEach(([name], k) => pv.text(name, M, rowsY + k * (cell + gap) + cell / 2 - line / 2, 2, INK));
  pv.text('facing up shows no face so that row is the same in every sheet', M + gutter, noteY, 2, DIM);

  writeFileSync(join(OUT, 'poe-sprite-contact-sheet.png'), pv.png());
}

// 5. The walk, played back: each direction steps 0, 1, 2, 1 at the lexicon's default 200ms.
{
  const S = 6;
  const gap = 12;
  const w = ROWS * FW * S + (ROWS + 1) * gap;
  const h = FH * S + 2 * gap;
  const keys = Object.keys(PALETTE);
  const colours = ['#9ccf7a', ...keys.map((k) => PALETTE[k])];
  const images = [0, 1, 2, 1].map((col) => {
    const img = new Uint8Array(w * h);
    all.forEach((row, r) => {
      row[col].forEach((line, j) => line.forEach((ch, i) => {
        if (ch === '.') return;
        const idx = keys.indexOf(ch) + 1;
        for (let dy = 0; dy < S; dy++) {
          for (let dx = 0; dx < S; dx++) img[(gap + j * S + dy) * w + gap + r * (FW * S + gap) + i * S + dx] = idx;
        }
      }));
    });
    return img;
  });
  writeFileSync(join(OUT, 'poe-sprite-walk.gif'), gif(w, h, colours, images, SPEED_MS));
}

console.log(`${FACES.length} sheets of ${FW * COLS}x${FH * ROWS}, ${COLS}x${ROWS} frames of ${FW}x${FH}: ${FACES.map((f) => f.name).join(', ')}`);
