// Reading Universal VTT files (.dd2vtt, .uvtt, .df2vtt): JSON with the map's
// image as one long base64 string, beside its grid, walls, doors and lights.
//
// Exports can be 100 MB or more, nearly all of it the image. The file is read
// in chunks and the top-level "image" string is decoded straight into a file
// as it goes by, so neither its base64 text nor a second copy of the image is
// ever held in memory. Everything else (small) is kept and parsed once, with
// the image's value left empty. What the JSON means is src/lib/scene.ts's.
//
// Plain Node file handling: nothing here uses Electron.

import fs from 'node:fs/promises';
import path from 'node:path';
import type { MapScene, Point } from '../src/types/map';
import { normalizeGrid } from '../src/lib/grid';
import { placeOffWalls } from '../src/lib/lighting';
import { blockingSegments, normalizeScene, UVTT_EXTENSIONS, type UvttContent } from '../src/lib/scene';

/** The rest of the file (walls, doors, lights) may be this large at most */
const MAX_JSON_BYTES = 16 * 1024 * 1024;
/** How much of the file is read at a time */
const CHUNK_BYTES = 1024 * 1024;
/** A key longer than this is no key we look for, and isn't kept while it is read */
const MAX_KEY_BYTES = 32;

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const COLON = 0x3a;
const COMMA = 0x2c;

/** Whether a file's name says it is a Universal VTT file. */
export const isUvttPath = (filePath: string) =>
  UVTT_EXTENSIONS.includes(path.extname(filePath).slice(1).toLowerCase());

/** Thrown when a Universal VTT file can't be read as one. */
export class UvttError extends Error {}

/** Bytes that are no part of base64 but some writers put in it: line breaks and spaces */
const WHITESPACE = [0x0a, 0x0d, 0x20, 0x09];
/** Anything but base64 (either alphabet) and its padding */
const NOT_BASE64 = /[^A-Za-z0-9+/=_-]/g;

/**
 * Base64 text decoded as it arrives, written to a file. Text is decoded in
 * whole groups of four characters; the rest waits for the next piece. Line
 * breaks and spaces (base64 broken into lines) are left out first, so they
 * don't upset the groups, and padding (`=`) ends a piece of its own, for
 * base64 written in pieces put end to end. Plain base64, nearly every file,
 * is only searched for those, natively, and never filtered.
 */
class Base64Sink {
  private pending = '';
  bytes = 0;
  constructor(private readonly file: fs.FileHandle) {}

  private async emit(text: string) {
    const decoded = Buffer.from(text, 'base64');
    if (decoded.length === 0) return;
    await this.file.write(decoded);
    this.bytes += decoded.length;
  }

  async write(text: Buffer) {
    let chunk = text.toString('latin1');
    if (WHITESPACE.some((byte) => text.includes(byte))) chunk = chunk.replace(NOT_BASE64, '');
    let all = this.pending + chunk;
    for (let at = all.indexOf('='); at !== -1; at = all.indexOf('=')) {
      let end = at + 1;
      while (all.charCodeAt(end) === 0x3d) end++;
      await this.emit(all.slice(0, end));
      all = all.slice(end);
    }
    const whole = all.length - (all.length % 4);
    this.pending = all.slice(whole);
    if (whole > 0) await this.emit(all.slice(0, whole));
  }

  /** The image's string has ended: what is left is decoded as it is. */
  async end() {
    if (this.pending) await this.emit(this.pending);
    this.pending = '';
  }
}

/**
 * Split a Universal VTT file: its image is decoded into `imagePath`, and the
 * rest of its JSON is returned parsed, with `image` empty. Throws UvttError
 * when the file isn't one (no image, not JSON, or its other content larger
 * than MAX_JSON_BYTES). With no `imagePath` the image is passed over, and the
 * file needn't have one: only its walls are wanted (sceneImport.ts).
 */
export async function splitUvtt(sourcePath: string, imagePath: string | null): Promise<{ json: unknown }> {
  const source = await fs.open(sourcePath, 'r');
  let target: fs.FileHandle | null = null;
  try {
    if (imagePath !== null) target = await fs.open(imagePath, 'w');
  } catch (err) {
    await source.close().catch(() => undefined);
    throw err;
  }
  const image = target && new Base64Sink(target);
  const kept: Buffer[] = [];
  let keptBytes = 0;
  const keep = (bytes: Buffer) => {
    if (bytes.length === 0) return;
    keptBytes += bytes.length;
    if (keptBytes > MAX_JSON_BYTES) throw new UvttError('Too much besides the image');
    kept.push(Buffer.from(bytes));
  };

  // Where the reader is in the JSON
  let depth = 0;
  let inString = false;
  let escaped = false;
  /** The string being read at depth 1 (a key, or a value we don't keep whole) */
  let key: number[] | null = null;
  /** The last string finished at depth 1, until a colon makes it a key */
  let lastString: string | null = null;
  /** After `"image":`, until its string starts */
  let imageNext = false;
  /** Inside the image's string */
  let inImage = false;
  /**
   * Inside an escape in the image's string: '' just after its backslash,
   * 'u' and the hex digits so far in a unicode escape; null outside one
   */
  let imageEscape: string | null = null;
  /** The image is given again after one that had something in it: the first is kept */
  let skipImage = false;
  /** The image's first characters, to skip a `data:...;base64,` prefix some tools write */
  let head: Buffer | null = null;
  let sawImage = false;

  const feedImage = async (text: Buffer) => {
    if (skipImage || !image) return;
    if (head === null) return image.write(text);
    head = Buffer.concat([head, text]);
    if (head.length < 5) return;
    const start = head.subarray(0, 5).toString('latin1') === 'data:' ? head.indexOf(COMMA) + 1 : 0;
    if (start === 0 && head.subarray(0, 5).toString('latin1') === 'data:') {
      if (head.length > 256) throw new UvttError('Unreadable image');
      return; // the comma hasn't come yet
    }
    const rest = head.subarray(start);
    head = null;
    await image.write(rest);
  };

  try {
    const chunk = Buffer.alloc(CHUNK_BYTES);
    for (;;) {
      const { bytesRead } = await source.read(chunk, 0, CHUNK_BYTES, null);
      if (bytesRead === 0) break;
      const bytes = chunk.subarray(0, bytesRead);
      /** Where the bytes not yet kept start */
      let from = 0;
      let i = 0;
      while (i < bytes.length) {
        if (inImage) {
          if (imageEscape !== null) {
            // One escape at a time: rare, so byte by byte. `\/` is a slash and
            // a unicode escape a character (some writers escape `+` or `=` that way);
            // the rest (`\n`, `\"`, `\\`) is no part of base64 and left out
            const byte = bytes[i];
            i += 1;
            if (imageEscape === '') {
              if (byte === 0x75) imageEscape = 'u';
              else {
                if (byte === 0x2f) await feedImage(Buffer.from('/'));
                imageEscape = null;
              }
            } else {
              imageEscape += String.fromCharCode(byte);
              if (imageEscape.length === 5) {
                const code = parseInt(imageEscape.slice(1), 16);
                if (code > 0x20 && code < 0x7f) await feedImage(Buffer.from([code]));
                imageEscape = null;
              }
            }
            continue;
          }
          // Most of the file: take everything up to the next quote or backslash at once
          let end = i;
          while (end < bytes.length && bytes[end] !== QUOTE && bytes[end] !== BACKSLASH) end++;
          if (end > i) await feedImage(bytes.subarray(i, end));
          if (end === bytes.length) {
            i = end;
            from = end;
            break;
          }
          if (bytes[end] === BACKSLASH) {
            imageEscape = '';
            i = end + 1;
            continue;
          }
          // The closing quote: kept, so the JSON reads `"image":""`
          inImage = false;
          if (head !== null) {
            const rest: Buffer = head;
            head = null;
            if (!skipImage) await image?.write(rest);
          }
          if (!skipImage) await image?.end();
          from = end;
          i = end + 1;
          continue;
        }

        const byte = bytes[i];
        if (inString) {
          if (escaped) escaped = false;
          else if (byte === BACKSLASH) escaped = true;
          else if (byte === QUOTE) {
            inString = false;
            if (key) lastString = Buffer.from(key).toString('utf8');
            key = null;
          }
          if (inString && key && !(byte === BACKSLASH && escaped)) {
            if (key.length < MAX_KEY_BYTES) key.push(byte);
            else key = null;
          }
          i += 1;
          continue;
        }
        if (imageNext && byte > 0x20) {
          imageNext = false;
          if (byte === QUOTE) {
            // Keep the opening quote, and nothing more until the closing one
            keep(bytes.subarray(from, i + 1));
            inImage = true;
            sawImage = true;
            imageEscape = null;
            // Given twice: the first that had anything in it is the image
            skipImage = !!image && image.bytes > 0;
            head = Buffer.alloc(0);
            i += 1;
            from = i;
            continue;
          }
        }
        if (byte === QUOTE) {
          inString = true;
          key = depth === 1 ? [] : null;
          lastString = null;
        } else if (byte === COLON) {
          if (depth === 1 && lastString === 'image') imageNext = true;
          lastString = null;
        } else if (byte === 0x7b || byte === 0x5b) {
          depth += 1;
        } else if (byte === 0x7d || byte === 0x5d) {
          depth -= 1;
        } else if (byte > 0x20) {
          lastString = null;
        }
        i += 1;
      }
      if (!inImage) keep(bytes.subarray(from));
    }
  } finally {
    // Each closed on its own, so one failing still closes the other (an open
    // handle would keep the folder from being removed on Windows)
    await source.close().catch(() => undefined);
    await target?.close().catch(() => undefined);
  }
  if (image && (!sawImage || image.bytes === 0)) throw new UvttError('No image');
  try {
    // Some Windows exporters start the file with a byte order mark, which JSON.parse refuses
    const text = Buffer.concat(kept, keptBytes)
      .toString('utf8')
      .replace(/^\uFEFF/, '');
    return { json: JSON.parse(text) as unknown };
  } catch {
    throw new UvttError('Not JSON');
  }
}

/**
 * The file's grid and scene, fitted to the image's actual size, when the
 * image isn't the size the file's `resolution` gives (an export scaled down
 * afterwards, say). Unchanged when it is.
 */
export function fitToImage(content: UvttContent, actual: { width: number; height: number }): UvttContent {
  const sx = content.size.width > 0 ? actual.width / content.size.width : 1;
  const sy = content.size.height > 0 ? actual.height / content.size.height : 1;
  if (Math.abs(sx - 1) < 1e-3 && Math.abs(sy - 1) < 1e-3) return content;
  const { scene, grid } = content;
  const point = (p: Point) => ({ x: p.x * sx, y: p.y * sy });
  return {
    size: actual,
    // Squares stay square: the grid follows the width
    grid:
      grid &&
      normalizeGrid({
        ...grid,
        cell: grid.cell * sx,
        offsetX: grid.offsetX * sx,
        offsetY: grid.offsetY * sy,
      }),
    scene: normalizeScene({
      ...scene,
      walls: scene.walls.map((line) => line.map((value, index) => value * (index % 2 === 0 ? sx : sy))),
      doors: scene.doors.map((door) => ({ ...door, a: point(door.a), b: point(door.b) })),
      lights: scene.lights.map((light) => ({ ...light, ...point(light), range: light.range * sx })),
    }),
  };
}

/**
 * The content turned the way a JPEG's EXIF `orientation` (2 to 8) turns its
 * image to show it, so the walls stay on the picture the windows show.
 * Exporters place everything on the image as its pixels are stored: when the
 * file's size fits the stored image, the walls, doors, lights and grid are
 * turned with it. A file whose size fits the image as shown (`shown`, turned
 * on its side) already counts from that, and is left as it is.
 */
export function orientContent(
  content: UvttContent,
  orientation: number,
  shown: { width: number; height: number },
): UvttContent {
  if (orientation < 2 || orientation > 8) return content;
  const { width: w, height: h } = content.size;
  if (!(w > 0 && h > 0 && shown.width > 0 && shown.height > 0)) return content;
  const sideways = orientation >= 5;
  if (sideways) {
    // How far the file's shape is from the image's, as shown and as stored
    const shape = Math.log(w / h);
    const fromShown = Math.abs(shape - Math.log(shown.width / shown.height));
    const fromStored = Math.abs(shape - Math.log(shown.height / shown.width));
    if (fromShown < fromStored) return content;
  }
  const turn = (p: Point): Point => {
    switch (orientation) {
      case 2:
        return { x: w - p.x, y: p.y };
      case 3:
        return { x: w - p.x, y: h - p.y };
      case 4:
        return { x: p.x, y: h - p.y };
      case 5:
        return { x: p.y, y: p.x };
      case 6:
        return { x: h - p.y, y: p.x };
      case 7:
        return { x: h - p.y, y: w - p.x };
      default: // 8
        return { x: p.y, y: w - p.x };
    }
  };
  const { scene, grid } = content;
  const corner = grid && turn({ x: grid.offsetX, y: grid.offsetY });
  return {
    size: sideways ? { width: h, height: w } : { width: w, height: h },
    grid: grid && corner && normalizeGrid({ ...grid, offsetX: corner.x, offsetY: corner.y }),
    scene: normalizeScene({
      ...scene,
      walls: scene.walls.map((line) => {
        const out: number[] = [];
        for (let i = 0; i + 1 < line.length; i += 2) {
          const p = turn({ x: line[i], y: line[i + 1] });
          out.push(p.x, p.y);
        }
        return out;
      }),
      doors: scene.doors.map((door) => ({ ...door, a: turn(door.a), b: turn(door.b) })),
      lights: scene.lights.map((light) => ({ ...light, ...turn(light) })),
    }),
  };
}

/**
 * The scene with each light that sits exactly on a wall or door moved just
 * off it, to the side it lights (lighting.ts, placeOffWalls): exporters
 * often put a torch right on the wall it hangs on.
 */
export function lightsOffWalls(scene: MapScene): MapScene {
  if (scene.lights.length === 0) return scene;
  const segments = blockingSegments({
    ...scene,
    doors: scene.doors.map((door) => ({ ...door, open: false })),
  });
  return normalizeScene({ ...scene, lights: scene.lights.map((light) => placeOffWalls(light, segments)) });
}
