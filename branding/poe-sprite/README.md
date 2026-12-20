# Poe's rpg.actor sprite

Poe as a walking character for [rpg.actor](https://rpg.actor): twelve frames, three for each of the four directions, in the layout rpg.actor's `actor.rpg.sprite` record expects, and the same twelve frames again for each of Poe's other faces.

![The walk in four directions, then nine faces from the front and both sides](poe-sprite-contact-sheet.png)

![The four walk cycles](poe-sprite-walk.gif)

The sheets that get published live in `website/public/poe-sprite/`, so the site serves them at `atpota.to/poe-sprite/`:

| File | What it is |
| --- | --- |
| `poe-sprite.png` | The main sheet. 144×192, 13 colours, every pixel fully opaque or fully clear |
| `emotes/<name>.png` | Eight more sheets the same size, one for each other face |
| `manifest.json` | The name, the grid, the speed, a backdrop and the list of faces. `mentions/src/tools/rpg-sprite.js` reads it to build the record |

This folder holds the script and the pictures that are only for looking at:

| File | What it is |
| --- | --- |
| `render.mjs` | Draws everything in both folders. `node branding/poe-sprite/render.mjs`, no dependencies |
| `poe-sprite-contact-sheet.png` | The walk and every face in one picture, 1972×1196 |
| `poe-sprite-preview.png` | The main sheet's frames at 8x with rows and columns labelled, on a light ground and a dark one |
| `poe-sprite-faces.png` | Every face standing, from the front and both sides |
| `poe-sprite-walk.gif` | Down, left, right and up, each stepping at 200ms a frame |
| `frames/` | The main sheet's twelve frames on their own, 48×48 each, named `<direction>-<column>-<step or idle>.png` |

## The format

Taken from the [dev guide](https://rpg.actor/dev-guide) and the `actor.rpg.sprite` lexicon as they stood on 20 December 2026.

- One PNG, 144×192: 3 columns by 4 rows of 48×48 frames.
- Rows, top to bottom: down, left, right, up.
- Columns: 0 is a step, 1 is standing, 2 is the other step. A walk plays 0, 1, 2, 1, and a character standing still shows column 1.
- The anchor defaults to the bottom centre of the frame, so Poe's feet sit on the bottom row.
- The lexicon says `animationSpeed` defaults to 200ms a frame. The dev guide's walk table says about 150ms when a record gives no timing. The painter writes 200, so the GIF here plays at 200.

The lexicon also allows other grid sizes, a custom frame order, and extra named sheets. Every sheet here sticks to the baseline grid because the dev guide says older clients ignore the rest.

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

## The faces

The record's `emoteSheets` list holds one full sheet for each expression. Poe gets nine: the eight faces the site already has (`website/src/assets/mascot/`) and a blink.

| Name in the record | Poe's name | Eyes | Mouth |
| --- | --- | --- | --- |
| `neutral` | Normal | open | smile |
| `blink` | Blink | a flat line | smile |
| `happy` | Happy | arcs curving up | smile |
| `kawaii` | Kawaii | big, with a highlight | smile |
| `wink` | Wink | one big, one arc | smile |
| `shock` | Wow | big, with a highlight | a small open O |
| `tired` | Sleepy | arcs curving down | smile |
| `angry` | Scawy | smaller, under slanted brows | frown |
| `dead` | Dead | crosses | a dot |

- **Names.** The lexicon calls `name` a "stable, lowercase expression identifier" and says the standard names "are suggestions, not an allowlist". Where rpg.actor already has a word for the face, the sheet uses it, so a game that asks for `shock` gets Poe's wow. `neutral`, `blink`, `happy`, `tired` and `angry` are in the dev guide's list of nine. `shock` and `dead` are names rpg.actor's generator writes into records. `kawaii` and `wink` are Poe's own. `label` carries Poe's name for each.
- **Missing names.** Poe has no `sad`, `silly`, `bruh` or `pout`. The dev guide doesn't say what a game shows when it asks for a name a sprite lacks.
- **Neutral.** The dev guide asks that a main sheet which is also the neutral face be listed as `neutral` with the same blob, so `neutral` points at `poe-sprite.png`.
- **What changes.** Only the eyes and the mouth, in the down, left and right rows. Facing left shows Poe's left eye and facing right shows the right one, so a wink is an arc from one side and a big eye from the other. The up row has no face and is identical in all nine sheets.
- **Big eyes.** They are five pixels across where the others are four. The extra column goes on the side that keeps both eyes two pixels from the mouth. `render.mjs` stops with an error if any part of a face would land on the skin instead of the cream, which is how the first draft of the big eyes was caught losing pixels on the step frames.
- **Scawy.** The site's face has round eyes under short brows. At this size a brow touching the eye reads as a smudge, so there is a clear row between them and the eye is a row shorter. On the site this is the face for errors. The hover and tap swap leaves it out unless a page opts in, as the 404 does.

Left out, both optional in the lexicon:

- **Talk sheets.** Each expression can carry a second sheet with the mouth open, for talking. rpg.actor's generator makes one for every face.
- **The older `emotes` object.** The dev guide says producers may fill it in alongside `emoteSheets` for the standard names. It needs a `version`, which in the records read so far names a release of rpg.actor's renderer (`rpg.actor.emote.010`), and the guide treats a set with states missing as due for an upgrade that only works on generator sprites. What a hand-drawn sprite should put there is a question for rpg.actor.

## Putting it on Poe's profile

The record was first written on 20 December 2026, with the command below. The list at `rpg.actor/api/actors` showed Poe three seconds after the write, and [rpg.actor/@poe.atpota.to](https://rpg.actor/@poe.atpota.to) shows Poe walking in all four directions.

rpg.actor's site can't publish this set. Its painter saves one sheet with no faces, and its expression maker (the "upgrade" in the dev guide) only works on sprites its generator built. The record has to be written by something that holds Poe's credential, and the only thing that does is `mentions/` on the droplet. So there is a command there:

```bash
cd /root/atpotato-mentions
npm run rpg-sprite               # shows the record and what it would change. writes nothing
npm run rpg-sprite -- --write    # uploads the nine sheets and writes actor.rpg.sprite/self
```

It reads the sheets from `https://atpota.to/poe-sprite`, so the site has to have deployed them first. `--from <folder or https address>` reads them from somewhere else. The first line it prints is the account it will write to. [`mentions/README.md`](../../mentions/README.md#poes-rpgactor-sprite-npm-run-rpg-sprite) has the rest.

The record it writes:

```json
{
  "$type": "actor.rpg.sprite",
  "name": "Poe",
  "spriteSheet": "<poe-sprite.png as a blob>",
  "isCustom": true,
  "spriteBackdrop": "sunrise",
  "rows": 4,
  "columns": 3,
  "frames": 12,
  "width": 144,
  "height": 192,
  "frameWidth": 48,
  "frameHeight": 48,
  "animationSpeed": 200,
  "emoteSheets": [
    { "name": "neutral", "label": "Normal", "emoteSheet": "<the same blob>", "rows": 4, "columns": 3, "frames": 12, "width": 144, "height": 192, "frameWidth": 48, "frameHeight": 48 },
    { "name": "blink", "label": "Blink", "emoteSheet": "<emotes/blink.png as a blob>", "...": "the same grid" }
  ],
  "createdAt": "<the first write>",
  "updatedAt": "<this write>"
}
```

`isCustom` tells rpg.actor's tools not to rebuild the sprite from generator layers. `spriteBackdrop` is the scene behind the sprite on an rpg.actor profile. The painter picks one of `clear`, `sunrise`, `sunset` and `twilight` at random; the manifest says `sunrise`, and a backdrop already in the record is kept.

Checked after that first write: the record holds the name, the grid and all nine faces, and each of the nine blobs on the PDS is byte for byte the file in this repo. rpg.actor's profile page shows the main sheet on the sunrise backdrop. It has no control for faces, so those are for games that read `emoteSheets`. No game has been tried yet.

atpota.to's home page reads the record too: the "take me for a walk" tile walks Poe around a pixel field and has a button for each face. If Poe's PDS doesn't answer, it falls back to the sheets in `website/public/poe-sprite/`. The [root README](../../README.md#pixel-poe) has the details.

### With the painter instead

The painter can put the main sheet on the profile without the droplet, but not the faces. These steps come from reading the painter's page and `painter.js`. Nobody has run them signed in as Poe.

1. Open [rpg.actor/painter](https://rpg.actor/painter) on a desktop and sign in as `poe.atpota.to`.
2. FILE, then Import PNG, and pick `website/public/poe-sprite/poe-sprite.png`. A 144×192 PNG is copied in pixel for pixel. Any other size is stretched to fit.
3. Choose Start Fresh, then Apply.
4. Walk Poe round the preview with WASD and Space, then Save Sprite and Save to Profile.

Running `npm run rpg-sprite -- --write` afterwards adds the name and the faces and keeps the backdrop the painter picked.

## Changing it

Every mark is a few rows of letters near the top of `render.mjs`: the eyes, the mouths, the three @ signs, the leaves and the feet. The faces are the `FACES` table. Edit, run the script, look at the pictures, and commit both folders. Once the site has deployed, `npm run rpg-sprite -- --write` on the droplet publishes the change, and says so if there is nothing to change.

A sheet touched up in the painter no longer matches the script, and the next `--write` puts the script's version back.

Not made yet: talk sheets, and named `animations` such as a wave.
