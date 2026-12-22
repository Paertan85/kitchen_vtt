# The `.kitchenvtt` project file

A project file holds a whole Kitchen VTT library in one file: maps, handouts, token pictures, fog, painted effects, spell areas, tokens and the player screen setup. **Menu (☰) → Export project…** writes one; **Menu (☰) → Import project…** reads one.

Until the app was renamed from Mini VTT, project files ended in `.minivtt`. That is the same format, and those files still import; the `"mini-vtt-project"` in every manifest stays from that name too.

This page explains how to create one yourself, by hand or from your own program. [`project-manifest.schema.json`](project-manifest.schema.json) defines the same format as a JSON Schema, for tools that check files.

## In short

- A `.kitchenvtt` file is a **ZIP archive**.
- At its top is **`manifest.json`**, which lists the maps, handouts and token pictures and names their files.
- The images and videos are files in the same archive.
- Only three things are required: `"format"`, `"version"`, and at least one map, handout or token picture with a `"media"` file. Everything else is optional and has a default.

## Make a project file in four steps

1. **Put your images in a folder**, for example `maps/1/media.png` and `maps/2/media.jpg`.
2. **Write `manifest.json`** in that folder. The smallest valid one:

   ```json
   {
     "format": "mini-vtt-project",
     "version": 2,
     "maps": [{ "name": "Crypt", "media": "maps/1/media.png" }]
   }
   ```

3. **Zip what is in the folder**, not the folder itself: `manifest.json` must be at the top of the ZIP.
4. **Rename the `.zip` to `.kitchenvtt`** and open it with **Menu (☰) → Import project…**.

Kitchen VTT measures each image, makes the thumbnails, and starts every map fully fogged.

### With a script

This Python script (standard library only) makes a project from image files:

```python
# make_project.py: python make_project.py session.kitchenvtt crypt.png tavern.jpg
import json
import sys
import zipfile
from pathlib import Path

output, images = sys.argv[1], [Path(name) for name in sys.argv[2:]]
manifest = {"format": "mini-vtt-project", "version": 2, "generator": "make_project.py", "maps": []}

with zipfile.ZipFile(output, "w", zipfile.ZIP_STORED) as archive:
    for number, image in enumerate(images, start=1):
        media = f"maps/{number}/media{image.suffix.lower()}"
        archive.write(image, media)
        manifest["maps"].append({"name": image.stem, "media": media})
    archive.writestr("manifest.json", json.dumps(manifest, indent=2))
```

Any ZIP library works. The order of files in the archive doesn't matter, and the files may be stored or deflated.

## A complete example

Every field Kitchen VTT understands, filled in. All of them are explained in [Fields](#fields).

```json
{
  "format": "mini-vtt-project",
  "version": 2,
  "generator": "My Map Tool 1.0",
  "exportedAt": 1762300800000,
  "settings": {
    "playerScreenDiagonal": 43,
    "gridSize": 1,
    "portraitRotation": 270
  },
  "maps": [
    {
      "name": "Crypt",
      "media": "maps/1/media.png",
      "thumb": "maps/1/thumb.png",
      "fog": "maps/1/fog.png",
      "effects": "maps/1/effects.png",
      "mediaType": "image",
      "width": 3000,
      "height": 2000,
      "zoom": 1.5,
      "pan": { "x": 400, "y": 250 },
      "rotation": 0,
      "mirrorHorizontal": false,
      "mirrorVertical": false,
      "grid": { "cell": 100, "offsetX": 0, "offsetY": 0, "feetPerCell": 5 },
      "circles": [
        {
          "id": "fireball",
          "x": 1250,
          "y": 850,
          "shape": "circle",
          "radiusFt": 20,
          "angle": 0,
          "widthFt": 5,
          "kind": "fire",
          "color": "#ff6a1a"
        },
        {
          "id": "breath",
          "x": 600,
          "y": 400,
          "shape": "cone",
          "radiusFt": 15,
          "angle": 90,
          "widthFt": 5,
          "kind": "poison",
          "color": "#45b649"
        }
      ],
      "rooms": [{ "id": "hall", "x": 200, "y": 300, "width": 800, "height": 500, "name": "Great hall" }],
      "markers": [{ "id": "ogre", "x": 1450, "y": 950, "radius": 100, "color": "red", "letter": "O" }],
      "tokens": [
        { "id": "gob1", "token": 1, "x": 1250, "y": 650, "radius": 50, "name": "Goblin", "color": "red" },
        { "id": "p1", "x": 1350, "y": 650, "radius": 50, "name": "1", "color": "blue", "defeated": true }
      ],
      "timeOfDay": "night",
      "brightness": 0.8
    }
  ],
  "handouts": [
    {
      "name": "Letter from the duke",
      "media": "handouts/1/media.jpg",
      "thumb": "handouts/1/thumb.png",
      "width": 1200,
      "height": 1600,
      "rotation": 270
    }
  ],
  "tokens": [{ "name": "Goblin", "media": "tokens/1/media.png", "width": 256, "height": 256, "squares": 1 }]
}
```

The archive for it:

```
manifest.json
maps/1/media.png
maps/1/thumb.png
maps/1/fog.png
maps/1/effects.png
handouts/1/media.jpg
handouts/1/thumb.png
tokens/1/media.png
```

## Checklist

The usual mistakes:

- [ ] `manifest.json` is at the top of the ZIP, not inside a folder.
- [ ] Every path in the manifest matches a file name in the ZIP exactly: same case, `/` between folders, no leading `/`, no `..`.
- [ ] `"version"` is the number `2`, not the string `"2"`.
- [ ] Positions (`x`, `y`, `grid`) are in pixels of the original image, before any `rotation` or mirroring.
- [ ] Spell area sizes (`radiusFt`, `widthFt`) are in feet, not pixels.
- [ ] In a fog mask, opaque means hidden from the players and transparent means revealed.
- [ ] Each spell area's `id` is unique on its map.

To check a manifest, validate it against [`project-manifest.schema.json`](project-manifest.schema.json) with any JSON Schema validator that supports draft 2020-12, such as Ajv for JavaScript or `jsonschema` for Python. Then import the file into Kitchen VTT. If anything couldn't be used, the import message says what it left out.

## Fields

Positions and sizes use these units:

- **Map pixels**: pixels of the original image (or video frame), with x to the right and y down, before rotation or mirroring. Used by spell areas, fog rooms, markers, tokens and the grid.
- **`pan`** is the exception: it is in pixels of the map as shown, after rotation.
- **Feet** for spell area sizes. The map's `grid` turns feet into pixels.
- **Degrees** for rotations and angles. Rotations turn clockwise. An angle of 0 points right, and as y grows downward, larger angles turn clockwise.

### manifest.json

| Field        | Required | Value                                                                                              |
| ------------ | -------- | -------------------------------------------------------------------------------------------------- |
| `format`     | yes      | Always `"mini-vtt-project"` (from the app's old name, kept so every file keeps working).           |
| `version`    | yes      | `2`. See [Compatibility](#compatibility) for when it changes.                                      |
| `maps`       | \*       | The maps, top of the library first.                                                                |
| `handouts`   | \*       | The handouts, top of the library first.                                                            |
| `tokens`     | \*       | The token pictures, newest first. A map's tokens name them by their place here, counted from 1.    |
| `settings`   | no       | The player screen setup, below.                                                                    |
| `generator`  | no       | Your app's name and version, like `"My Map Tool 1.0"`. Shown to users when a file can't be opened. |
| `exportedAt` | no       | When the file was written, in milliseconds since 1970 (UTC).                                       |
| `requires`   | no       | Features a reader must have. Leave it out unless you need it: see [Compatibility](#compatibility). |
| `extensions` | no       | Your own data: see [Compatibility](#compatibility).                                                |

\* At least one map, handout or token picture.

### settings

All optional. They are only taken over when the library being imported into is empty, and only the ones the file gives.

| Field                  | Default | Value                                                                                      |
| ---------------------- | ------- | ------------------------------------------------------------------------------------------ |
| `playerScreenDiagonal` | `null`  | The diagonal of the player screen, in any unit. `null` shows no grid on the player screen. |
| `gridSize`             | `1`     | One grid square on the player screen, in the same unit as the diagonal.                    |
| `portraitRotation`     | `270`   | How maps and handouts taller than wide are turned when added later: `0`, `90` or `270`.    |

### A map

| Field              | Default         | Value                                                                                                                                   |
| ------------------ | --------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `media`            | required        | Path of the image or video in the archive.                                                                                              |
| `name`             | "Imported map"  | Shown in the library. Kitchen VTT keeps up to 80 characters.                                                                            |
| `thumb`            | made from media | Path of a PNG thumbnail.                                                                                                                |
| `fog`              | fully fogged    | Path of the PNG fog mask. See [Images](#images).                                                                                        |
| `effects`          | none            | Path of the PNG with painted effects. See [Images](#images).                                                                            |
| `scene`            | none            | Path of a JSON file with walls, doors and lights. See [Scenes](#scenes).                                                                |
| `width`, `height`  | measured        | The image's size in pixels, as shown (after its EXIF orientation).                                                                      |
| `mediaType`        | from the file   | `"image"` or `"video"`. Readers look at the file itself.                                                                                |
| `zoom`             | `1`             | The player view's zoom: `1` shows one map pixel per screen pixel.                                                                       |
| `pan`              | centred         | The top-left corner of the player view: `{ "x": …, "y": … }`, in pixels of the map as shown. Left out until the GM has placed the view. |
| `rotation`         | `0`             | `0`, `90`, `180` or `270`, clockwise.                                                                                                   |
| `mirrorHorizontal` | `false`         | Flip left to right.                                                                                                                     |
| `mirrorVertical`   | `false`         | Flip top to bottom.                                                                                                                     |
| `grid`             | `null`          | The map's own grid, below. `null` until measured.                                                                                       |
| `circles`          | none            | Spell areas, below, at most 50. (Named after the first shape, the circle.)                                                              |
| `rooms`            | none            | Fog rooms, below, at most 100. Only the GM sees them.                                                                                   |
| `markers`          | none            | Markers, below, at most 100. Only the GM sees them.                                                                                     |
| `tokens`           | none            | Tokens, below, at most 100, bottom first. Players see those that aren't hidden.                                                         |
| `timeOfDay`        | `"day"`         | `"day"`, `"dawn"`, `"dusk"` or `"night"`: dawn, dusk and night tint and darken the map.                                                 |
| `brightness`       | `1`             | How bright the player screen shows the map, `0.2` to `1`.                                                                               |

### grid

The squares drawn on the map image, in map pixels.

| Field         | Default  | Value                                                               |
| ------------- | -------- | ------------------------------------------------------------------- |
| `cell`        | required | The width of one square, 2 or more.                                 |
| `feetPerCell` | required | The feet one square stands for, usually `5`.                        |
| `offsetX`     | `0`      | The x of any vertical grid line, such as the left edge of a square. |
| `offsetY`     | `0`      | The y of any horizontal grid line.                                  |

### A spell area

| Field      | Default  | Value                                                                                                                                                                                        |
| ---------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`       | required | 1 to 32 of `A–Z a–z 0–9 _ -`, unique on its map.                                                                                                                                             |
| `x`, `y`   | required | In map pixels: the centre of a circle or square, the point a cone or line starts from, or the middle of the square an emanation comes from.                                                  |
| `radiusFt` | required | In feet, 1 to 500: a circle's radius, a square's side, a cone's or line's length, or how far an emanation reaches.                                                                           |
| `kind`     | required | `"fire"`, `"poison"` or `"magic"`: how it is coloured.                                                                                                                                       |
| `shape`    | circle   | `"circle"`, `"square"`, `"cone"`, `"line"` or `"emanation"`. An emanation comes from a creature in one grid square and reaches `radiusFt` out from its edges; that square isn't in its area. |
| `angle`    | `0`      | Degrees: where a cone or line points, or how a square is turned.                                                                                                                             |
| `widthFt`  | `5`      | A line's width in feet, 1 to 500.                                                                                                                                                            |
| `color`    | none     | The kind's colour: fire `#ff6a1a`, poison `#45b649`, magic `#5c7cff`. Used only by readers that don't know the kind.                                                                         |

### A fog room

A rectangle the GM marked out to reveal or cover in one click. It doesn't change the fog by itself, so a reader that ignores rooms shows players nothing extra.

| Field             | Default  | Value                                                                                 |
| ----------------- | -------- | ------------------------------------------------------------------------------------- |
| `id`              | required | 1 to 32 of `A–Z a–z 0–9 _ -`, unique on its map.                                      |
| `x`, `y`          | required | The top-left corner, in pixels of the unrotated map.                                  |
| `width`, `height` | required | In pixels of the unrotated map, more than 0.                                          |
| `name`            | none     | The GM's name for it, up to 40 characters. Without one, Kitchen VTT shows its number. |

### A marker

A round mark the GM puts on the map to plan with, such as where enemies will appear. It is never shown on the player screen.

| Field    | Default  | Value                                                                                                       |
| -------- | -------- | ----------------------------------------------------------------------------------------------------------- |
| `id`     | required | 1 to 32 of `A–Z a–z 0–9 _ -`, unique on its map.                                                            |
| `x`, `y` | required | The centre, in pixels of the unrotated map.                                                                 |
| `radius` | required | In pixels of the unrotated map, more than 0. On a map with a grid, half the width of the squares it covers. |
| `color`  | `"red"`  | `"red"`, `"blue"`, `"green"` or `"yellow"`.                                                                 |
| `letter` | none     | One capital letter, `A` to `Z`, shown in its middle.                                                        |

### A token

A figure on the map that players see: a token picture, or without one a plain disc of its colour with its name in it. On the player screen it is drawn under the fog, so a token in a fogged part isn't seen.

| Field       | Default  | Value                                                                                                                                                                                        |
| ----------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`        | required | 1 to 32 of `A–Z a–z 0–9 _ -`, unique on its map.                                                                                                                                             |
| `x`, `y`    | required | The centre, in pixels of the unrotated map.                                                                                                                                                  |
| `radius`    | required | In pixels of the unrotated map, more than 0. On a map with a grid, half the width of the squares it covers.                                                                                  |
| `token`     | none     | Its picture: a place in the manifest's `tokens`, counted from 1. Without one, or if that picture isn't there, a plain token.                                                                 |
| `name`      | none     | Up to 40 characters. The GM always sees it; players only with `nameShown`.                                                                                                                   |
| `color`     | `"none"` | `"none"`, `"white"`, `"red"`, `"blue"`, `"green"` or `"yellow"`: a picture's ring, or a plain token's colour. With `"none"` a picture shows whole, not cut round, and a plain token is grey. |
| `rotation`  | `0`      | How far its picture is turned: `0` to `315`, in steps of 45, clockwise.                                                                                                                      |
| `hidden`    | `false`  | Players don't see it.                                                                                                                                                                        |
| `defeated`  | `false`  | Drawn greyed and crossed out.                                                                                                                                                                |
| `nameShown` | `false`  | Players see its name.                                                                                                                                                                        |

### A token picture

| Field             | Default          | Value                                                                                                                    |
| ----------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `media`           | required         | Path of a PNG in the archive, at most 512 pixels across. A picture that isn't one is skipped.                            |
| `name`            | "Imported token" | Shown in the library, and the name a new token of it gets.                                                               |
| `width`, `height` | measured         | The picture's size in pixels.                                                                                            |
| `squares`         | none             | The size a token of it was last given on a map with a grid: `0.5` Tiny, `1` Medium, `2` Large, `3` Huge, `4` Gargantuan. |
| `radius`          | none             | The size a token of it was last given on a map without a grid, in map pixels, `10` to `600`.                             |

### A handout

| Field             | Default            | Value                                                       |
| ----------------- | ------------------ | ----------------------------------------------------------- |
| `media`           | required           | Path of the image in the archive. Handouts can't be videos. |
| `name`            | "Imported handout" | Shown in the library.                                       |
| `thumb`           | made from media    | Path of a PNG thumbnail.                                    |
| `width`, `height` | measured           | The image's size in pixels, as shown.                       |
| `rotation`        | `0`                | `0`, `90`, `180` or `270`, clockwise.                       |

### Images

- **Media**: PNG, JPEG, GIF, WebP or BMP images, and for maps also WebM video (VP8, VP9 or AV1). Kitchen VTT recognises the type from the file's bytes, so the file name's extension doesn't matter.
- **Fog mask** (`fog`): a PNG, opaque where the map is hidden and transparent where it is revealed. It is stretched over the whole map, so any size works; Kitchen VTT writes up to 1920 pixels on the long edge.
- **Effects** (`effects`): a PNG of coloured paint on a transparent background, stretched over the whole map and shown under the fog at the opacity set in the app's settings (35% unless changed). Kitchen VTT writes up to 1024 pixels on the long edge.
- **Thumbnails** (`thumb`): PNGs, up to 240 pixels wide. Leave them out and Kitchen VTT makes its own.
- **Token pictures**: PNGs of at most 512 pixels on the long edge. Kitchen VTT shrinks a picture to that size when it is added to the library, so every copy of the token shares one small image.

### Scenes

A map added from a Universal VTT file (`.dd2vtt`, `.uvtt`) keeps its walls, doors and lights in a JSON file, named by `scene`. All positions are in pixels of the map's image, unrotated:

```json
{
  "walls": [[0, 0, 512, 0, 512, 256]],
  "doors": [{ "id": "door1", "a": { "x": 512, "y": 256 }, "b": { "x": 512, "y": 512 }, "open": false }],
  "lights": [{ "x": 256, "y": 128, "range": 1024, "color": "#ffcc88", "intensity": 1 }],
  "ambient": "#404060",
  "bakedLighting": false
}
```

- `walls`: lines, each a flat list of points `x0, y0, x1, y1, …` (at least two points). Up to 50,000 points in all.
- `doors`: up to 1,000, each a line from `a` to `b` that blocks like a wall while `open` is false. An `id` is 1 to 32 letters, digits, `-` or `_`, different for each door. A window is a door with `"window": true` (and `open` false): it never blocks light, and the fog tools stop at it unless the GM lets the fog through windows. Windows count towards the 1,000.
- `lights`: up to 500, with their reach (`range`) in pixels, a `#rrggbb` colour and an `intensity` from 0 to 1.
- `ambient`: the light where no light reaches, `#rrggbb`; `#ffffff` (the default) is no darkness.
- `bakedLighting`: `true` when the lights are already painted into the image too. It is kept, but changes nothing on its own: `lights` are drawn whenever `ambient` is darker than `#ffffff`. For an image with its lights painted in, write `"ambient": "#ffffff"`, as Kitchen VTT does when it adds such a map; the lights then wait for the GM to make it dark.

Anything malformed is left out. Readers without scenes ignore the file.

### Limits

Kitchen VTT reads up to 10,000 maps, 10,000 handouts and 10,000 token pictures, a manifest of up to 16 MB, fog masks, effects and thumbnails of up to 64 MB each, and up to 100,000 files in the archive. It refuses a project that needs more disk space than is free.

## How Kitchen VTT reads a file

- Files are found only through the paths in the manifest. Other files in the archive are ignored.
- Kitchen VTT checks each file's size and CRC-32 checksum. A map or handout whose file fails either check, or isn't a supported type, is skipped.
- A file that is encrypted, or compressed in a way other than deflate, counts as missing.
- Each file in the archive is read once: a path the manifest names a second time counts as missing there. So does a file that would take the bytes read past the size of the archive, as happens only when entries share their bytes. Give each map and handout files of its own.
- An archive with a name that points outside it (`..`, or starting with `/`) is refused.
- Importing only ever adds to the library. Every map and handout gets a new id, so importing a file twice gives two copies.

## Compatibility

Project files travel between Kitchen VTT versions, forks and other tools. These rules decide what happens to the parts a reader doesn't understand.

### Reading a file

1. If `format` isn't `"mini-vtt-project"`, it isn't a project file.
2. If `version` is higher than the reader knows, refuse the file and ask the user to update.
3. If `requires` names a feature the reader doesn't have, refuse the file, naming the feature and the `generator`.
4. Ignore everything else unknown: fields anywhere, files in the archive, and all of `extensions`.
5. For a known field with an unknown value, keep what can still be shown correctly, leave out what can't, and tell the user. Kitchen VTT:
   - leaves out a spell area of an unknown `shape`, as it can't know which squares that covers;
   - keeps a spell area of an unknown `kind`, shown as the known kind nearest to its `color` (magic without one);
   - skips a map or handout whose media isn't a supported type.
6. When in doubt, hide rather than reveal: a fog mask that can't be read means a fully fogged map.

### Writing a file, in a fork or another tool

- **Add, don't change.** A new optional field or file needs no new version, because older readers ignore it. Never change what an existing field means.
- **`version` belongs to Kitchen VTT.** It goes up only for a change older readers would misread. A fork shouldn't raise it; use `requires`.
- **Keep your own data under `extensions`**, in an object named after your app, so it never clashes with a field Kitchen VTT adds later. The manifest, maps, handouts and spell areas can each have one:

  ```json
  "extensions": { "halfmoon": { "pinned": true } }
  ```

- **A new value for an existing field** (a new shape or kind) is read as above: older readers leave out a new shape, and show a new kind in the nearest colour, so always give a new kind its `color`. If a stand-in serves players better than leaving the area out, write a shape older readers know and put the real one in `extensions`, for example a half moon written as a circle with `"extensions": { "halfmoon": { "shape": "halfmoon" } }`.
- **Keep secrets where older readers won't show them.** Older readers ignore unknown fields, so a GM-only area in `circles` marked `"hidden": true` would be shown to the players. Put anything players must not see under `extensions` or in a new top-level field.
- **Use `requires` only when a file can't be read correctly without a feature.** Readers without it refuse the whole file. Start the feature's name with your app's, like `"halfmoon:arcs"`.
- **Name your app in `generator`**, so users can tell where a file came from.

### Round trips

Kitchen VTT doesn't keep what it doesn't understand. Importing a fork's file and exporting it again drops unknown fields and files, `extensions`, spell areas of unknown shapes, and the original kind of recoloured spell areas.

## Version 1 (versions 1.1 and 1.2)

Versions 1.1 and 1.2, then called Mini VTT, wrote a different file with the same extension. Later versions still import it, but 1.1 and 1.2 can't open ZIP project files.

```
8 bytes   "MVTTPRJ1"
4 bytes   length of the manifest, uint32 little-endian
n bytes   the manifest: the same fields with "version": 1, but each file is { "offset": …, "size": … }
...       the files back to back; offsets count from the end of the manifest
```
