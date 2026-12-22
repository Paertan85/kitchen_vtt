// The map library: adding, changing and removing maps, handouts and token
// pictures, and the maps' thumbnails, fog and effect layers. The folder layout and index.json
// are in libraryStore.ts, reading media files in mediaFiles.ts, and project
// files (the whole library in one file) in project.ts.
//
// Only the small JSON crosses the IPC boundary. Media is served to the windows
// through the map-media:// protocol; thumbnails and fog masks are returned as
// data URLs because they are small.

import { nativeImage } from 'electron';
import path from 'node:path';
import fs from 'node:fs/promises';
import type {
  HandoutMeta,
  MapEntryMeta,
  MapGrid,
  MapScene,
  MapView,
  TokenMeta,
  VideoCodec,
} from '../src/types/map';
import { cellFromNames, DEFAULT_FEET_PER_CELL, NAME_FOLDER_LEVELS, normalizeGrid } from '../src/lib/grid';
import { normalizeAreas } from '../src/lib/areas';
import { normalizeRooms } from '../src/lib/rooms';
import { normalizeMarkers } from '../src/lib/markers';
import {
  isTokenLibraryId,
  MAX_TOKEN_RADIUS,
  MIN_TOKEN_RADIUS,
  normalizeTokens,
  TOKEN_SIZES,
} from '../src/lib/tokens';
import { normalizeScene, sceneHasContent, uvttContent } from '../src/lib/scene';
import { fitToImage, isUvttPath, lightsOffWalls, orientContent, splitUvtt, UvttError } from './uvtt';
import { isTimeOfDay, parseBrightness } from '../src/lib/timeOfDay';
import { mediaUrlOf } from '../src/lib/media';
import { cleanSettingsPatch, isLibraryId } from '../src/lib/settings';
import {
  CORRUPT_INDEX_SUFFIX,
  HANDOUT_ID_PREFIX,
  INDEX_FILE,
  LIBRARY_DIR,
  MAP_ID_PREFIX,
  TOKEN_FILE,
  TOKEN_ID_PREFIX,
  handoutDir,
  handoutsDir,
  IN_USE_CODES,
  MAX_NAME_LENGTH,
  isHandoutId,
  mapDir,
  mapValuesFrom,
  mutateIndex,
  newId,
  normalizeRotation,
  readMapFile,
  readOptional,
  resolveMapMediaPath,
  rotationForNew,
  tokenDir,
  tokenPictureSize,
  tokensDir,
  withIndex,
  writeFileAtomic,
  type IndexShape,
} from './libraryStore';
import {
  EXTENSIONS,
  HEADER_BYTES,
  detectExt,
  isCompletePng,
  probeImage,
  readHeader,
  readJpegOrientation,
  readVideoSize,
  sniffVideoCodec,
  toDataUrl,
} from './mediaFiles';

// The library's API, for main.ts and the tests, in one place
export {
  isHandoutId,
  isTokenId,
  resolveTokenPath,
  isIndexBusy,
  loadSnapshot,
  moveLibraryFromOldName,
  resolveHandoutPath,
  resolveMapMediaPath,
  takeIndexDamage,
  whenIndexIdle,
} from './libraryStore';
export {
  byteRange,
  mediaMimeType,
  orientedSource,
  readImageSize,
  readJpegOrientation,
  readVideoSize,
  sniffVideoCodec,
} from './mediaFiles';
export { exportProject, importProject, ProjectError } from './project';
export {
  defaultSlideshowFolder,
  isCurrentListing,
  isSlideshowId,
  listSlideshow,
  setSlideshowFolder,
  slideshowFolder,
  slideshowPicture,
} from './slideshow';

/** A map's walls, doors and lights, beside its image */
const SCENE_FILE = 'scene.json';

// A removed map's or handout's folder is first renamed with this prefix, then
// deleted. The dot keeps it from ever matching an id.
const REMOVED_PREFIX = '.removed-';
// Folders no index entry points to are deleted at startup once they are this
// old, so an import that is still copying its file is never touched
const LEFTOVER_AGE_MS = 10 * 60 * 1000;

/** A new map's or handout's name: its file's, without the extension, kept as long as a rename keeps it. */
const nameFromPath = (sourcePath: string) =>
  path
    .basename(sourcePath)
    .replace(/\.[^.]+$/, '')
    .slice(0, MAX_NAME_LENGTH);

/** What was added isn't listed, so its folder, perhaps with a large video, goes at once. */
const dropFolder = (dir: string) => fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);

export async function addHandout(sourcePath: string): Promise<HandoutMeta | null> {
  const header = await readHeader(sourcePath, HEADER_BYTES);
  const ext = detectExt(header);
  if (!ext || ext === 'webm') return null;

  // GIF, WebP and BMP get no thumbnail: this process can't decode them
  const { size, thumb } = probeImage(sourcePath, header, ext);
  if (!size) return null;
  const id = newId(HANDOUT_ID_PREFIX);
  const dir = handoutDir(id);
  await fs.mkdir(dir, { recursive: true });
  try {
    await fs.copyFile(sourcePath, path.join(dir, `image.${ext}`));
    if (thumb) await fs.writeFile(path.join(dir, 'thumb.png'), thumb);

    const handout: HandoutMeta = {
      id,
      name: nameFromPath(sourcePath),
      width: size.width,
      height: size.height,
      rotation: 0,
      addedAt: Date.now(),
    };
    await mutateIndex((index) => {
      handout.rotation = rotationForNew(size, index.settings);
      index.handouts.push(handout);
    });
    return handout;
  } catch (err) {
    await dropFolder(dir);
    throw err;
  }
}

export async function rotateHandout(id: unknown, rotation: unknown): Promise<boolean> {
  if (!isLibraryId(id) || !isHandoutId(id)) return false;
  if (typeof rotation !== 'number' || !Number.isFinite(rotation)) return false;
  return mutateIndex((index) => {
    const handout = index.handouts.find((entry) => entry.id === id);
    if (!handout) return false;
    handout.rotation = normalizeRotation(rotation);
    return true;
  });
}

export async function renameHandout(id: unknown, name: unknown): Promise<boolean> {
  if (!isLibraryId(id) || !isHandoutId(id) || typeof name !== 'string') return false;
  const trimmed = name.trim().slice(0, MAX_NAME_LENGTH);
  if (!trimmed) return false;
  return mutateIndex((index) => {
    const handout = index.handouts.find((entry) => entry.id === id);
    if (!handout) return false;
    handout.name = trimmed;
    return true;
  });
}

export async function removeHandout(id: unknown): Promise<boolean> {
  if (!isLibraryId(id) || !isHandoutId(id)) return false;
  return removeEntry(
    handoutDir(id),
    (index) => index.handouts.some((entry) => entry.id === id),
    (index) => {
      index.handouts = index.handouts.filter((entry) => entry.id !== id);
    },
  );
}

// ─── Token pictures ───────────────────────────────────────────────────────────

/**
 * Add a token picture. The GM window shrinks the picture first, to at most
 * MAX_TOKEN_PICTURE pixels across, and sends it as a PNG: so tokens never
 * hold a large image, and this process decodes nothing. Null when it isn't
 * such a PNG.
 */
export async function addToken(name: unknown, png: unknown): Promise<TokenMeta | null> {
  if (!(png instanceof Uint8Array)) return null;
  const bytes = Buffer.from(png.buffer, png.byteOffset, png.byteLength);
  const size = tokenPictureSize(bytes);
  if (!size) return null;
  const cleanName = typeof name === 'string' ? name.trim().slice(0, MAX_NAME_LENGTH) : '';
  const id = newId(TOKEN_ID_PREFIX);
  const dir = tokenDir(id);
  const token: TokenMeta = {
    id,
    name: cleanName || 'Token',
    width: size.width,
    height: size.height,
    addedAt: Date.now(),
  };
  try {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, TOKEN_FILE), bytes);
    await mutateIndex((index) => {
      index.tokens.push(token);
    });
  } catch (err) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }
  return token;
}

export async function renameToken(id: unknown, name: unknown): Promise<boolean> {
  if (!isTokenLibraryId(id) || typeof name !== 'string') return false;
  const trimmed = name.trim().slice(0, MAX_NAME_LENGTH);
  if (!trimmed) return false;
  return mutateIndex((index) => {
    const token = index.tokens.find((entry) => entry.id === id);
    if (!token) return false;
    token.name = trimmed;
    return true;
  });
}

/**
 * Keep the size a token of this picture was last given: a creature size in
 * squares on a map with a grid, or a radius in map pixels on one without.
 */
export async function setTokenSize(id: unknown, size: unknown): Promise<boolean> {
  if (!isTokenLibraryId(id) || !size || typeof size !== 'object') return false;
  const { squares, radius } = size as Record<string, unknown>;
  const validSquares = TOKEN_SIZES.some((entry) => entry.squares === squares);
  const validRadius =
    typeof radius === 'number' &&
    Number.isInteger(radius) &&
    radius >= MIN_TOKEN_RADIUS &&
    radius <= MAX_TOKEN_RADIUS;
  if (validSquares === validRadius) return false;
  return mutateIndex((index) => {
    const token = index.tokens.find((entry) => entry.id === id);
    if (!token) return false;
    if (validSquares) {
      if (token.squares === squares) return false;
      token.squares = squares as number;
    } else {
      if (token.radius === radius) return false;
      token.radius = radius as number;
    }
    return true;
  });
}

/**
 * Remove a token picture from the library. Tokens of it already on maps stay:
 * they are drawn as plain tokens from then on.
 */
export async function removeToken(id: unknown): Promise<boolean> {
  if (!isTokenLibraryId(id)) return false;
  return removeEntry(
    tokenDir(id),
    (index) => index.tokens.some((entry) => entry.id === id),
    (index) => {
      index.tokens = index.tokens.filter((entry) => entry.id !== id);
    },
  );
}

/**
 * Remove a map or handout: its folder first, then its index entry. The folder
 * is renamed aside before anything else changes. Windows refuses that while a
 * window still has a file in it open (a playing video); the GM window unloads
 * the map first, so a few short retries cover the moment until the windows
 * let go. If the folder stays in use, nothing has changed and this returns
 * false. Never throws.
 */
async function removeEntry(
  dir: string,
  listed: (index: IndexShape) => boolean,
  unlist: (index: IndexShape) => void,
): Promise<boolean> {
  try {
    if (!(await withIndex(listed))) return false;
    const aside = await setAside(dir);
    if (!aside) return false;
    try {
      await mutateIndex((index) => {
        unlist(index);
      });
    } catch (err) {
      // Put the folder back, so the entry that is still listed keeps its files
      if (aside.moved) await fs.rename(aside.moved, dir).catch(() => undefined);
      throw err;
    }
    // A failure here only leaves a set-aside folder, deleted at next startup
    if (aside.moved) await fs.rm(aside.moved, { recursive: true, force: true }).catch(() => undefined);
    return true;
  } catch (err) {
    console.error(`Failed to remove ${path.basename(dir)}:`, err);
    return false;
  }
}

const SET_ASIDE_ATTEMPTS = 8;

/** The wait before set-aside attempt `attempt + 1`: about 3 s in all. */
let setAsidePause = (attempt: number) => new Promise<void>((resolve) => setTimeout(resolve, attempt * 100));

/** For the library test only: wait with `pause` instead, so its retries take no real time. */
export const setAsidePauseForTests = (pause: (attempt: number) => Promise<void>) => {
  setAsidePause = pause;
};

/** Rename `dir` aside for deletion; null while a file in it stays in use. */
async function setAside(dir: string): Promise<{ moved: string | null } | null> {
  const target = path.join(path.dirname(dir), `${REMOVED_PREFIX}${path.basename(dir)}`);
  for (let attempt = 1; ; attempt++) {
    try {
      await fs.rename(dir, target);
      return { moved: target };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (code === 'ENOENT') return { moved: null }; // no files on disk: just unlist it
      if (!IN_USE_CODES.includes(code) || attempt === SET_ASIDE_ATTEMPTS) {
        console.error(`Couldn’t set ${dir} aside for deletion:`, err);
        return null;
      }
      await setAsidePause(attempt);
    }
  }
}

/**
 * Delete what earlier sessions left behind: folders set aside for deletion
 * that couldn't be deleted yet, and folders no index entry points to (from
 * versions before 1.2, which unlisted a map before deleting its folder, or an
 * import cut short by a crash). Unlisted folders are only deleted when the
 * index was read successfully and they haven't changed for a while, so a
 * damaged index or an import still copying never loses anything. Nor does
 * one damaged earlier: while its backup is in the library folder, the index
 * saved since may not list the maps it did, so no unlisted folder is deleted.
 *
 * An unlisted token picture is listed again instead: a version from before
 * tokens saves the index without them, and its pictures must survive going
 * back to that version and forward again.
 */
export async function removeLeftovers(): Promise<void> {
  let listed: Set<string> | null = null;
  try {
    const parsed = JSON.parse(await fs.readFile(INDEX_FILE(), 'utf8')) as Partial<IndexShape>;
    const backupName = `${path.basename(INDEX_FILE())}${CORRUPT_INDEX_SUFFIX}`;
    const damagedBefore = (await fs.readdir(LIBRARY_DIR())).some((name) => name.startsWith(backupName));
    if (!damagedBefore && Array.isArray(parsed.maps) && Array.isArray(parsed.handouts)) {
      // An index from before tokens, or saved by a version from before them, lists none
      const tokens = Array.isArray(parsed.tokens) ? parsed.tokens : [];
      listed = new Set([...parsed.maps, ...parsed.handouts, ...tokens].map((entry) => entry?.id));
    }
  } catch {
    // No index, or a damaged one: only delete folders that were set aside
  }
  const cutoff = Date.now() - LEFTOVER_AGE_MS;
  const places: [string, string][] = [
    [LIBRARY_DIR(), MAP_ID_PREFIX],
    [handoutsDir(), HANDOUT_ID_PREFIX],
    [tokensDir(), TOKEN_ID_PREFIX],
  ];
  const unlistedPictures: TokenMeta[] = [];
  for (const [parent, prefix] of places) {
    let names: string[];
    try {
      names = await fs.readdir(parent);
    } catch {
      continue;
    }
    for (const name of names) {
      const dir = path.join(parent, name);
      try {
        const setAsideBefore = name.startsWith(REMOVED_PREFIX);
        const unlisted = listed !== null && name.startsWith(prefix) && isLibraryId(name) && !listed.has(name);
        if (!setAsideBefore && !unlisted) continue;
        const stats = await fs.stat(dir);
        if (!stats.isDirectory() || (unlisted && stats.mtimeMs > cutoff)) continue;
        if (unlisted && prefix === TOKEN_ID_PREFIX) {
          const picture = await unlistedPicture(name, stats.mtimeMs);
          if (picture) {
            unlistedPictures.push(picture);
            continue;
          }
        }
        await fs.rm(dir, { recursive: true, force: true });
      } catch (err) {
        console.error(`Couldn’t delete the leftover folder ${dir}:`, err);
      }
    }
  }
  if (unlistedPictures.length > 0) await relistPictures(unlistedPictures);
}

/** An unlisted token picture's folder as an index entry; null when it holds no token picture. */
async function unlistedPicture(id: string, changedAt: number): Promise<TokenMeta | null> {
  const bytes = await readOptional(path.join(tokenDir(id), TOKEN_FILE));
  const size = bytes && tokenPictureSize(bytes);
  return size ? { id, name: 'Token', ...size, addedAt: Math.round(changedAt) } : null;
}

/**
 * List token pictures again. The name went with the index entry, so each takes
 * its tokens' on the maps, without their number ("Goblin 2" → "Goblin").
 */
async function relistPictures(pictures: TokenMeta[]): Promise<void> {
  try {
    await mutateIndex((index) => {
      const listed = new Set(index.tokens.map((entry) => entry.id));
      const added = pictures.filter((picture) => !listed.has(picture.id));
      if (added.length === 0) return false;
      for (const picture of added) {
        const onMap = index.maps
          .flatMap((map) => map.tokens)
          .find((token) => token.tokenId === picture.id && token.name.trim() !== '');
        const name = onMap?.name
          .replace(/\s+\d+$/, '')
          .trim()
          .slice(0, MAX_NAME_LENGTH);
        index.tokens.push({ ...picture, name: name || picture.name });
      }
      return true;
    });
  } catch (err) {
    console.error('Couldn’t list token pictures again:', err);
  }
}

export async function loadHandoutThumb(id: unknown): Promise<string | null> {
  if (!isLibraryId(id) || !isHandoutId(id)) return null;
  try {
    const bytes = await fs.readFile(path.join(handoutDir(id), 'thumb.png'));
    return toDataUrl(bytes, 'png');
  } catch {
    return null;
  }
}

/** A drawn thumbnail is a small PNG: anything bigger is refused */
const MAX_THUMB_BYTES = 2 * 1024 * 1024;
const MAX_THUMB_EDGE = 4096;

/**
 * Keep a thumbnail the GM window drew for a map or handout without one (this
 * process can't decode GIF, WebP or BMP). It must be a small PNG, for an
 * entry in the library, and never replaces a thumbnail already there.
 */
export async function saveThumb(id: unknown, png: unknown): Promise<boolean> {
  if (!isLibraryId(id)) return false;
  if (!(png instanceof Uint8Array) || png.length === 0 || png.length > MAX_THUMB_BYTES) return false;
  const bytes = Buffer.from(png.buffer, png.byteOffset, png.byteLength);
  if (detectExt(bytes) !== 'png') return false;
  const image = nativeImage.createFromBuffer(bytes);
  const { width, height } = image.getSize();
  if (image.isEmpty() || width > MAX_THUMB_EDGE || height > MAX_THUMB_EDGE) return false;
  const handout = isHandoutId(id);
  const listed = await withIndex((index) =>
    handout ? index.handouts.some((entry) => entry.id === id) : index.maps.some((m) => m.id === id),
  );
  if (!listed) return false;
  try {
    // 'wx': fails if the file exists, so a thumbnail is never replaced
    await fs.writeFile(path.join(handout ? handoutDir(id) : mapDir(id), 'thumb.png'), bytes, { flag: 'wx' });
    return true;
  } catch {
    return false;
  }
}

export async function reorderMaps(ids: unknown): Promise<boolean> {
  if (!Array.isArray(ids) || !ids.every(isLibraryId)) return false;
  return mutateIndex((index) => {
    if (
      ids.length !== index.maps.length ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => !index.maps.some((map) => map.id === id))
    ) {
      return false;
    }
    index.settings.mapOrder = [...ids];
    return true;
  });
}

/**
 * The grid a map's file or folder names give (`forest_32x32/map.jpg`,
 * `Saltmarsh (170x140).jpg`, `Crypt 140ppi.jpg`), lined up with the image's
 * top-left corner, or null.
 */
export function gridFromPath(sourcePath: string, size: { width: number; height: number }): MapGrid | null {
  const names = [path.basename(sourcePath).replace(/\.[^.]+$/, '')];
  let dir = path.dirname(sourcePath);
  while (names.length <= NAME_FOLDER_LEVELS && path.dirname(dir) !== dir) {
    names.push(path.basename(dir));
    dir = path.dirname(dir);
  }
  const cell = cellFromNames(names, size.width, size.height);
  return cell === null
    ? null
    : normalizeGrid({ cell, offsetX: 0, offsetY: 0, feetPerCell: DEFAULT_FEET_PER_CELL });
}

export async function addMap(sourcePath: string): Promise<MapEntryMeta | null> {
  if (isUvttPath(sourcePath)) return addUvttMap(sourcePath);
  const header = await readHeader(sourcePath, HEADER_BYTES);
  const ext = detectExt(header);
  if (!ext) return null;

  const id = newId(MAP_ID_PREFIX);
  const dir = mapDir(id);
  await fs.mkdir(dir, { recursive: true });

  try {
    const mediaPath = path.join(dir, `image.${ext}`);
    await fs.copyFile(sourcePath, mediaPath);

    // Decode straight from disk rather than buffering the whole file in JS; a
    // video's size comes from its track header
    const probe =
      ext === 'webm' ? { size: readVideoSize(header), thumb: null } : probeImage(mediaPath, header, ext);
    const size = probe.size ?? { width: 0, height: 0 };
    const { thumb } = probe;
    if (thumb) await fs.writeFile(path.join(dir, 'thumb.png'), thumb);

    const entry: MapEntryMeta = {
      id,
      name: nameFromPath(sourcePath),
      mediaType: ext === 'webm' ? 'video' : 'image',
      width: size.width,
      height: size.height,
      hasFog: false,
      ...mapValuesFrom({}),
      // A grid its file or folder name gives, such as "Saltmarsh (170x140).jpg"
      grid: gridFromPath(sourcePath, size),
      addedAt: Date.now(),
    };
    await mutateIndex(async (index) => {
      entry.rotation = rotationForNew(size, index.settings);
      // A map without a fog mask starts fully fogged. Unless the GM asked for
      // that (Settings: Cover new maps in fog), it gets a mask that hides nothing.
      if (!index.settings.fogNewMaps) entry.hasFog = await saveRevealedFog(dir);
      index.maps.push(entry);
    });
    return entry;
  } catch (err) {
    await dropFolder(dir);
    throw err;
  }
}

/**
 * Add a Universal VTT file (.dd2vtt, .uvtt) as a map: its image is decoded
 * straight into the map's folder (see uvtt.ts), its grid set from the file's
 * `resolution`, and its walls, doors and lights kept in scene.json. Null
 * when it isn't one, or its image isn't a picture the app shows.
 */
async function addUvttMap(sourcePath: string): Promise<MapEntryMeta | null> {
  const id = newId(MAP_ID_PREFIX);
  const dir = mapDir(id);
  await fs.mkdir(dir, { recursive: true });
  const decoded = path.join(dir, 'image.decoding');
  try {
    const { json } = await splitUvtt(sourcePath, decoded);
    const content = uvttContent(json);
    const header = await readHeader(decoded, HEADER_BYTES);
    const ext = detectExt(header);
    if (!content || !ext || ext === 'webm') throw new UvttError('Not a map');
    const mediaPath = path.join(dir, `image.${ext}`);
    await fs.rename(decoded, mediaPath);
    const probe = probeImage(mediaPath, header, ext);
    if (!probe.size) throw new UvttError('Unreadable image');
    const size = probe.size;
    if (probe.thumb) await fs.writeFile(path.join(dir, 'thumb.png'), probe.thumb);
    // A JPEG turned by its orientation tag is shown turned: its walls turn with it
    const orientation = ext === 'jpg' ? readJpegOrientation(header) : 1;
    const fitted = fitToImage(orientContent(content, orientation, size), size);
    const { grid } = fitted;
    const scene = lightsOffWalls(fitted.scene);
    const hasScene = sceneHasContent(scene);
    if (hasScene) await writeScene(dir, scene);

    const entry: MapEntryMeta = {
      id,
      name: nameFromPath(sourcePath),
      mediaType: 'image',
      width: size.width,
      height: size.height,
      hasFog: false,
      ...mapValuesFrom({}),
      grid,
      addedAt: Date.now(),
      ...(hasScene ? { hasScene } : {}),
    };
    await mutateIndex(async (index) => {
      entry.rotation = rotationForNew(size, index.settings);
      if (!index.settings.fogNewMaps) entry.hasFog = await saveRevealedFog(dir);
      index.maps.push(entry);
    });
    return entry;
  } catch (err) {
    await dropFolder(dir);
    // The file is reported as skipped
    if (err instanceof UvttError) return null;
    throw err;
  }
}

/**
 * Give a new map a fog mask that hides nothing: one clear pixel, as a mask is
 * stretched over the whole map. False if it couldn't be written; the map then
 * starts fully fogged, which never shows players too much.
 */
async function saveRevealedFog(dir: string): Promise<boolean> {
  try {
    const clear = nativeImage.createFromBitmap(Buffer.alloc(4), { width: 1, height: 1 }).toPNG();
    await fs.writeFile(path.join(dir, 'fog.png'), clear);
    return true;
  } catch (err) {
    console.error('Couldn’t save the fog of a new map; it starts fully fogged:', err);
    return false;
  }
}

/** A video map's codec, read from the start of its file; null for images. */
export async function loadVideoCodec(id: unknown): Promise<VideoCodec | null> {
  const mediaPath = await resolveMapMediaPath(id);
  if (!mediaPath?.endsWith('.webm')) return null;
  try {
    return sniffVideoCodec(await readHeader(mediaPath, HEADER_BYTES));
  } catch {
    return null;
  }
}

/** Read one of a map's assets, trying each known extension. */
async function findAsset(id: unknown, base: string): Promise<{ bytes: Buffer; ext: string } | null> {
  if (!isLibraryId(id)) return null;
  for (const ext of EXTENSIONS) {
    try {
      return { bytes: await fs.readFile(path.join(mapDir(id), `${base}.${ext}`)), ext };
    } catch {
      // not this extension - try the next
    }
  }
  return null;
}

export async function loadMapMediaUrl(id: unknown): Promise<string | null> {
  return isLibraryId(id) && (await resolveMapMediaPath(id)) ? mediaUrlOf(id) : null;
}

export async function loadMapThumb(id: unknown): Promise<string | null> {
  const found = await findAsset(id, 'thumb');
  return found ? toDataUrl(found.bytes, 'png') : null;
}

/**
 * Fog masks round-trip perfectly as PNG: the canvas holds a *binary* mask
 * (opaque where fog exists, transparent where revealed), and PNG is lossless.
 */
export async function loadMapFog(id: unknown): Promise<string | null> {
  if (!isLibraryId(id)) return null;
  const bytes = await readMapFile(path.join(mapDir(id), 'fog.png'));
  return bytes && isCompletePng(bytes) ? toDataUrl(bytes, 'png') : null;
}

/** The PNG in a data URL, or null if it isn't a complete PNG. */
function pngFromDataUrl(dataUrl: unknown): Buffer | null {
  if (typeof dataUrl !== 'string') return null;
  const comma = dataUrl.indexOf(',');
  if (comma === -1) return null;
  const bytes = Buffer.from(dataUrl.slice(comma + 1), 'base64');
  return isCompletePng(bytes) ? bytes : null;
}

/** Save a map's fog mask; false when there is nothing to save it to (or it isn't a PNG). Throws when it can't be written. */
export async function saveMapFog(id: unknown, dataUrl: unknown): Promise<boolean> {
  if (!isLibraryId(id)) return false;
  const bytes = pngFromDataUrl(dataUrl);
  if (!bytes) return false;
  // A late save for a map that was just deleted must not recreate its folder
  // (nor does the write: it fails once the folder is gone)
  const exists = await withIndex((index) => index.maps.some((m) => m.id === id));
  if (!exists) return false;
  await writeFileAtomic(path.join(mapDir(id), 'fog.png'), bytes);
  await mutateIndex((index) => {
    const map = index.maps.find((m) => m.id === id);
    if (!map || map.hasFog) return false;
    map.hasFog = true;
    return true;
  });
  return true;
}

/** A map's painted effect layer as a PNG data URL, or null when it has none. */
export async function loadMapEffects(id: unknown): Promise<string | null> {
  if (!isLibraryId(id)) return null;
  const bytes = await readMapFile(path.join(mapDir(id), 'effects.png'));
  return bytes && isCompletePng(bytes) ? toDataUrl(bytes, 'png') : null;
}

/** Save a map's effect layer; null removes it, so unused maps keep no file. Returns and throws like saveMapFog. */
export async function saveMapEffects(id: unknown, dataUrl: unknown): Promise<boolean> {
  if (!isLibraryId(id) || isHandoutId(id)) return false;
  const bytes = dataUrl === null ? null : pngFromDataUrl(dataUrl);
  if (dataUrl !== null && !bytes) return false;
  // A late save for a map that was just deleted must not recreate its folder
  const exists = await withIndex((index) => index.maps.some((m) => m.id === id));
  if (!exists) return false;
  const file = path.join(mapDir(id), 'effects.png');
  if (bytes) await writeFileAtomic(file, bytes);
  else await fs.rm(file, { force: true });
  return true;
}

/** A map's walls, doors and lights, or null when it has none (or they are damaged). */
export async function loadMapScene(id: unknown): Promise<MapScene | null> {
  if (!isLibraryId(id) || isHandoutId(id)) return null;
  const bytes = await readMapFile(path.join(mapDir(id), SCENE_FILE));
  if (!bytes) return null;
  try {
    return normalizeScene(JSON.parse(bytes.toString('utf8')));
  } catch {
    return null;
  }
}

/**
 * Save a map's walls, doors and lights as the GM window sends them (a door
 * opened or closed, a wall fixed), checked and kept within the limits.
 */
/**
 * Each map's scene saves, one after another in the order they arrived, so
 * the last change sent is the one on disk (two writes at once could finish
 * in either order). An entry goes when its last save is done.
 */
const sceneSaves = new Map<string, Promise<boolean>>();

export function saveMapScene(id: unknown, value: unknown): Promise<boolean> {
  if (!isLibraryId(id) || isHandoutId(id) || !value || typeof value !== 'object')
    return Promise.resolve(false);
  const scene = normalizeScene(value);
  const previous = sceneSaves.get(id) ?? Promise.resolve(true);
  const next = previous.catch(() => false).then(() => writeMapScene(id, scene));
  sceneSaves.set(id, next);
  void next.finally(() => {
    if (sceneSaves.get(id) === next) sceneSaves.delete(id);
  });
  return next;
}

async function writeMapScene(id: string, scene: MapScene): Promise<boolean> {
  try {
    // A late save for a map that was just deleted must not recreate its folder
    const exists = await withIndex((index) => index.maps.some((m) => m.id === id));
    if (!exists) return false;
    await writeScene(mapDir(id), scene);
    await mutateIndex((index) => {
      const map = index.maps.find((m) => m.id === id);
      if (!map || map.hasScene) return false;
      map.hasScene = true;
      return true;
    });
    return true;
  } catch (err) {
    console.error('Failed to save walls and doors:', err);
    return false;
  }
}

const writeScene = (dir: string, scene: MapScene) =>
  writeFileAtomic(path.join(dir, SCENE_FILE), Buffer.from(JSON.stringify(scene)));

/** A map's view as the GM window sends it (a MapView), checked here. */
export async function saveMapView(id: unknown, value: unknown): Promise<boolean> {
  if (!isLibraryId(id) || !value || typeof value !== 'object') return false;
  const view = value as Record<string, unknown>;
  const { zoom, rotation, mirrorHorizontal, mirrorVertical } = view;
  if (typeof zoom !== 'number' || !Number.isFinite(zoom) || zoom <= 0) return false;
  // pan === null means the player frame was never positioned: keep the old value
  const { x, y } = (view.pan ?? {}) as Record<string, unknown>;
  const pan = typeof x === 'number' && typeof y === 'number' ? { x, y } : null;
  if (view.pan !== null && (!pan || !Number.isFinite(pan.x) || !Number.isFinite(pan.y))) return false;
  // One line for each part of a view, or the app doesn't compile; undefined
  // leaves the value as it is. The grid has a save of its own (saveMapGrid)
  const change: { [Part in keyof MapView]: MapView[Part] | undefined } = {
    zoom,
    pan: pan ?? undefined,
    rotation: normalizeRotation(typeof rotation === 'number' ? rotation : 0),
    mirrorHorizontal: mirrorHorizontal === true,
    mirrorVertical: mirrorVertical === true,
    circles: Array.isArray(view.circles) ? normalizeAreas(view.circles) : undefined,
    rooms: Array.isArray(view.rooms) ? normalizeRooms(view.rooms) : undefined,
    markers: Array.isArray(view.markers) ? normalizeMarkers(view.markers) : undefined,
    tokens: Array.isArray(view.tokens) ? normalizeTokens(view.tokens) : undefined,
    timeOfDay: isTimeOfDay(view.timeOfDay) ? view.timeOfDay : undefined,
    brightness: parseBrightness(view.brightness),
  };
  const changed = Object.entries(change).filter(([, part]) => part !== undefined);
  return mutateIndex((index) => {
    const map = index.maps.find((m) => m.id === id);
    if (!map) return false;
    Object.assign(map, Object.fromEntries(changed));
    return true;
  });
}

/** Save a map's measured grid; null removes the calibration. */
export async function saveMapGrid(id: unknown, grid: unknown): Promise<boolean> {
  if (!isLibraryId(id)) return false;
  const clean = grid === null ? null : normalizeGrid(grid);
  if (grid !== null && !clean) return false;
  return mutateIndex((index) => {
    const map = index.maps.find((m) => m.id === id);
    if (!map) return false;
    map.grid = clean;
    return true;
  });
}

export async function renameMap(id: unknown, name: unknown): Promise<boolean> {
  if (!isLibraryId(id) || typeof name !== 'string') return false;
  const trimmed = name.trim().slice(0, MAX_NAME_LENGTH);
  if (!trimmed) return false;
  return mutateIndex((index) => {
    const map = index.maps.find((m) => m.id === id);
    if (!map) return false;
    map.name = trimmed;
    return true;
  });
}

/** Delete a map's folder and drop it from the index; false if its file is still in use. */
export async function removeMap(id: unknown): Promise<boolean> {
  if (!isLibraryId(id)) return false;
  return removeEntry(
    mapDir(id),
    (index) => index.maps.some((m) => m.id === id),
    (index) => {
      index.maps = index.maps.filter((m) => m.id !== id);
      if (index.settings.currentMapId === id) index.settings.currentMapId = null;
      if (index.settings.mapOrder) {
        index.settings.mapOrder = index.settings.mapOrder.filter((entry) => entry !== id);
      }
    },
  );
}

/**
 * Remove every map, handout and token picture, to start a new project; the settings stay.
 * Each goes as a single removal does, so one whose file is still in use stays
 * listed with its files: `left` counts those.
 */
export async function clearLibrary(): Promise<{ left: number }> {
  const ids = await withIndex((index) => ({
    maps: index.maps.map((entry) => entry.id),
    handouts: index.handouts.map((entry) => entry.id),
    tokens: index.tokens.map((entry) => entry.id),
  }));
  let left = 0;
  for (const id of ids.maps) if (!(await removeMap(id))) left += 1;
  for (const id of ids.handouts) if (!(await removeHandout(id))) left += 1;
  for (const id of ids.tokens) if (!(await removeToken(id))) left += 1;
  return { left };
}

/**
 * Apply a settings change from the renderer. Only known settings with valid
 * values are taken (see src/lib/settings.ts); map order goes through
 * reorderMaps instead.
 */
export async function saveSettings(patch: unknown): Promise<boolean> {
  const clean = cleanSettingsPatch(patch);
  if (Object.keys(clean).length === 0) return false;
  await mutateIndex((index) => {
    index.settings = { ...index.settings, ...clean };
  });
  return true;
}

/** The screen the GM chose for the player window, or null. */
export const chosenPlayerDisplay = (): Promise<number | null> =>
  withIndex((index) => index.settings.playerDisplayId ?? null);

/** Keep the screen the GM chose for the player window. */
export async function choosePlayerDisplay(id: number): Promise<void> {
  await mutateIndex((index) => {
    if (index.settings.playerDisplayId === id) return false;
    index.settings.playerDisplayId = id;
  });
}
