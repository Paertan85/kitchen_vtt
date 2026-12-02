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
import type { Point } from '../src/types/map';
import { normalizeGrid } from '../src/lib/grid';
import { normalizeScene, UVTT_EXTENSIONS, type UvttContent } from '../src/lib/scene';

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

/**
 * Base64 text decoded as it arrives, written to a file. Text is decoded in
 * whole groups of four characters; the rest waits for the next piece.
 */
class Base64Sink {
  private pending = Buffer.alloc(0);
  bytes = 0;
  constructor(private readonly file: fs.FileHandle) {}

  async write(text: Buffer) {
    const all = this.pending.length ? Buffer.concat([this.pending, text]) : text;
    const whole = all.length - (all.length % 4);
    // Copied: `text` is a view into the read buffer, which the next read reuses
    this.pending = Buffer.from(all.subarray(whole));
    if (whole === 0) return;
    const decoded = Buffer.from(all.subarray(0, whole).toString('latin1'), 'base64');
    await this.file.write(decoded);
    this.bytes += decoded.length;
  }

  async end() {
    if (this.pending.length) {
      const decoded = Buffer.from(this.pending.toString('latin1'), 'base64');
      await this.file.write(decoded);
      this.bytes += decoded.length;
    }
  }
}

/**
 * Split a Universal VTT file: its image is decoded into `imagePath`, and the
 * rest of its JSON is returned parsed, with `image` empty. Throws UvttError
 * when the file isn't one (no image, not JSON, or its other content larger
 * than MAX_JSON_BYTES).
 */
export async function splitUvtt(sourcePath: string, imagePath: string): Promise<{ json: unknown }> {
  const source = await fs.open(sourcePath, 'r');
  let target: fs.FileHandle;
  try {
    target = await fs.open(imagePath, 'w');
  } catch (err) {
    await source.close().catch(() => undefined);
    throw err;
  }
  const image = new Base64Sink(target);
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
  let imageEscape = false;
  /** The image's first characters, to skip a `data:...;base64,` prefix some tools write */
  let head: Buffer | null = null;
  let sawImage = false;

  const feedImage = async (text: Buffer) => {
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
          // Most of the file: take everything up to the next quote or backslash at once
          let end = i;
          while (end < bytes.length && bytes[end] !== QUOTE && bytes[end] !== BACKSLASH) end++;
          if (imageEscape && end > i) {
            // After a backslash: `\/` is a slash; anything else (`\n`) is left out
            if (bytes[i] === 0x2f) await feedImage(Buffer.from('/'));
            imageEscape = false;
            i += 1;
            continue;
          }
          if (end > i) await feedImage(bytes.subarray(i, end));
          if (end === bytes.length) {
            i = end;
            from = end;
            break;
          }
          if (bytes[end] === BACKSLASH) {
            if (imageEscape)
              imageEscape = false; // `\\` isn't base64 either
            else imageEscape = true;
            i = end + 1;
            continue;
          }
          if (imageEscape) {
            // `\"`: not base64, and not the end
            imageEscape = false;
            i = end + 1;
            continue;
          }
          // The closing quote: kept, so the JSON reads `"image":""`
          inImage = false;
          if (head !== null) {
            const rest: Buffer = head;
            head = null;
            await image.write(rest);
          }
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
    await image.end();
  } finally {
    // Each closed on its own, so one failing still closes the other (an open
    // handle would keep the folder from being removed on Windows)
    await source.close().catch(() => undefined);
    await target.close().catch(() => undefined);
  }
  if (!sawImage || image.bytes === 0) throw new UvttError('No image');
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
