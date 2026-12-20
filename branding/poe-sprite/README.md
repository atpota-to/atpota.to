# Poe's rpg.actor sprite

Poe as a walking character for [rpg.actor](https://rpg.actor): twelve frames, three for each of the four directions, in the layout rpg.actor's `actor.rpg.sprite` record expects.

![The twelve frames at 8x, on a light ground and a dark one](poe-sprite-preview.png)

![The four walk cycles](poe-sprite-walk.gif)

| File | What it is |
| --- | --- |
| `poe-sprite.png` | The sheet to upload. 144×192, 13 colours, every pixel fully opaque or fully clear |
| `frames/` | The twelve frames on their own, 48×48 each, named `<direction>-<column>-<step or idle>.png` |
| `poe-sprite-preview.png` | Every frame at 8x with its row and column labelled |
| `poe-sprite-walk.gif` | Down, left, right and up, each stepping at 200ms a frame |
| `render.mjs` | Draws all of the above. `node branding/poe-sprite/render.mjs`, no dependencies |

## The format

Taken from the [dev guide](https://rpg.actor/dev-guide) and the `actor.rpg.sprite` lexicon as they stood on 20 December 2026.

- One PNG, 144×192: 3 columns by 4 rows of 48×48 frames.
- Rows, top to bottom: down, left, right, up.
- Columns: 0 is a step, 1 is standing, 2 is the other step. A walk plays 0, 1, 2, 1, and a character standing still shows column 1.
- The anchor defaults to the bottom centre of the frame, so Poe's feet sit on the bottom row.
- The lexicon says `animationSpeed` defaults to 200ms a frame. The dev guide's walk table says about 150ms when a record gives no timing. The painter writes 200, so the GIF here plays at 200.

The lexicon also allows other grid sizes, a custom frame order, and extra named sheets. This sheet sticks to the baseline because the dev guide says older clients ignore the rest.

## How Poe is drawn

The three browns and two greens come from `brandkit/atpotato-mascot.svg`. Each has one or two neighbours a step lighter or darker for shading, the way rpg.actor's generator characters are shaded. In four sheets pulled from rpg.actor, no pixel on a character's outer edge is pure black: the outline is a darker shade of the colour beside it. Poe's outer edge is a darker tan for the same reason.

| | Colour | Used for |
| --- | --- | --- |
| brand | `#e3ce90` | body |
| brand | `#a58650` | skin, the @, the spots, the feet |
| brand | `#725b36` | eyes and mouth |
| brand | `#39b54a` | vine arms |
| brand | `#006837` | leaf hands |
| added | `#eedda6`, `#d4bc7e` | body, lit and in shade |
| added | `#b99b63`, `#927543`, `#7f6339` | skin lit, skin in shade, outer edge |
| added | `#2a933f` | vine in shade |
| added | `#1c8c4b`, `#004a28` | leaf lit, leaf edge |

- **Size.** The body is 32 wide and 38 tall, and with feet Poe stands 42 of the frame's 48 pixels. The characters in those four sheets fill all 48 and are 27 to 33 wide standing, so Poe comes out a little shorter than a person and about as wide as the widest.
- **The bob.** On the two step frames everything above the feet sits one pixel lower. All four of those sheets do the same.
- **Feet.** The mascot has none. Without them a walk is only a bob, so Poe gets two small skin-coloured feet tucked under the body.
- **Arms.** Standing, both leaves hang. On a step, the arm across from the forward foot swings up to where the mascot holds its wave, and the other tucks behind.
- **Left and right.** The eye, the mouth and the @ slide toward the way Poe is walking. The right-facing row is the left-facing row turned round, with two exceptions: the light still comes from the upper left, and the @ is drawn again so it never reads backwards. The mascot's two spots are on Poe's left, so only the left-facing row shows them.
- **Up.** Poe from behind: no face and no @, four spots, and the lean goes the other way.

## Putting it on Poe's profile

Poe's repo had no `actor.rpg.sprite` record on 20 December 2026.

These steps come from reading the painter's page and `painter.js`. Nobody has run them signed in as Poe yet.

1. Open [rpg.actor/painter](https://rpg.actor/painter) on a desktop and sign in as `poe.atpota.to`.
2. FILE, then Import PNG, and pick `poe-sprite.png`. A 144×192 PNG is copied in pixel for pixel. Any other size is stretched to fit.
3. Choose Start Fresh, then Apply.
4. Walk Poe round the preview with WASD and Space, then Save Sprite and Save to Profile.

The painter then writes this to `actor.rpg.sprite/self`, with a backdrop it picks at random:

```json
{
  "$type": "actor.rpg.sprite",
  "spriteSheet": "<the uploaded PNG blob>",
  "isCustom": true,
  "spriteBackdrop": "<random>",
  "rows": 4,
  "columns": 3,
  "frames": 12,
  "width": 144,
  "height": 192,
  "frameWidth": 48,
  "frameHeight": 48,
  "animationSpeed": 200,
  "createdAt": "<now>",
  "updatedAt": "<now>"
}
```

`isCustom` tells rpg.actor's tools not to rebuild the sprite from generator layers. Anything else that can write to Poe's repo can upload the blob and put the same record.

## Changing it

Every mark is a few rows of letters near the top of `render.mjs`: the eyes, the mouth, the three @ signs, the leaves and the feet. Edit, run the script, and look at the preview. Touching the sheet up in the painter works too, but the script will no longer match it.

Not made yet: expression sheets (the lexicon's `emoteSheets`, which could carry the faces Poe already has on the site) and named `animations` such as a wave.
