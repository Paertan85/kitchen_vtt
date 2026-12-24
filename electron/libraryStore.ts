// The library folder and its index: where every map's and handout's files
// live, and index.json, read and written one change at a time.
//
//   <userData>/library/index.json            settings + per-map metadata (small JSON)
//   <userData>/library/<id>/image.<ext>      the map's media file (image or WebM;
//                                            the name predates video support and is
//                                            kept so existing libraries still load)
//   <userData>/library/<id>/thumb.png        small panel preview
//   <userData>/library/<id>/fog.png          saved fog mask (optional)
//   <userData>/library/<id>/effects.png      painted effect layer (only once used)
//   <userData>/library/<id>/scene.json       walls, doors and lights (Universal VTT maps)
//   <userData>/library/handouts/<id>/...     handouts, same layout
//   <userData>/library/tokens/<id>/image.png token pictures, shrunk when added

import { app } from 'electron';
import path from 'node:path';
import fs from 'node:fs/promises';
import type {
  HandoutMeta,
  IndexDamage,
  LibrarySettings,
  LibrarySnapshot,
  MapEntryMeta,
  TokenMeta,
} from '../src/types/map';
import { DEFAULT_SETTINGS, isLibraryId, normalizeSettings } from '../src/lib/settings';
import { detectExt, EXTENSIONS, isCompletePng, readImageSize } from './mediaFiles';
import { type AreaReport, normalizeAreas } from '../src/lib/areas';
import { normalizeRooms } from '../src/lib/rooms';
import { normalizeMarkers } from '../src/lib/markers';
import { isTokenLibraryId, MAX_TOKEN_PICTURE, normalizeTokens, TOKEN_ID_PREFIX } from '../src/lib/tokens';
import { DEFAULT_BRIGHTNESS, DEFAULT_TIME_OF_DAY, isTimeOfDay, parseBrightness } from '../src/lib/timeOfDay';
import { normalizeGrid } from '../src/lib/grid';

export const LIBRARY_DIR = () => path.join(app.getPath('userData'), 'library');
export const INDEX_FILE = () => path.join(LIBRARY_DIR(), 'index.json');

/** The app's user-data folder while it was called Mini VTT (from package.json's name). */
const OLD_USER_DATA_NAME = 'mini-vtt';

const isThere = (p: string) =>
  fs.access(p).then(
    () => true,
    () => false,
  );

/**
 * Kitchen VTT was called Mini VTT, and kept its library in a folder of that
 * name. On the first start after the rename the library moves over, once,
 * before anything reads it. Only from and to the usual folders: a test or a
 * trial run with a folder of its own is left alone. If the move fails, the
 * library is used where it is, and the next start tries again.
 */
export async function moveLibraryFromOldName(): Promise<void> {
  const appData = app.getPath('appData');
  const userData = app.getPath('userData');
  const oldUserData = path.join(appData, OLD_USER_DATA_NAME);
  const oldLibrary = path.join(oldUserData, 'library');
  if (userData !== path.join(appData, app.getName()) || userData === oldUserData) return;
  if ((await isThere(LIBRARY_DIR())) || !(await isThere(oldLibrary))) return;
  try {
    await fs.mkdir(userData, { recursive: true });
    await fs.rename(oldLibrary, LIBRARY_DIR());
  } catch (err) {
    console.error('Couldn’t move the library from Mini VTT’s folder; using it there:', err);
    app.setPath('userData', oldUserData);
    return;
  }
  // A slideshow folder chosen inside the library moved with it
  try {
    await mutateIndex((index) => {
      const chosen = index.settings.slideshowFolder;
      if (!chosen) return;
      const inside = path.relative(oldLibrary, chosen);
      if (inside === '' || (!inside.startsWith('..') && !path.isAbsolute(inside))) {
        index.settings.slideshowFolder = path.join(LIBRARY_DIR(), inside);
      }
    });
  } catch (err) {
    console.error('Couldn’t update the slideshow folder after moving the library:', err);
  }
}
export const mapDir = (id: string) => path.join(LIBRARY_DIR(), id);

// Ids are prefixed by kind, so the media protocol can tell maps, handouts and token pictures apart
export const MAP_ID_PREFIX = 'm_';
export const HANDOUT_ID_PREFIX = 'h_';
export { TOKEN_ID_PREFIX };
export const newId = (prefix: string) =>
  `${prefix}${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
export const isHandoutId = (id: string) => id.startsWith(HANDOUT_ID_PREFIX);
export const isTokenId = (id: string) => id.startsWith(TOKEN_ID_PREFIX);

/** The longest name a map or handout keeps, however it got it. */
export const MAX_NAME_LENGTH = 80;

export const handoutsDir = () => path.join(LIBRARY_DIR(), 'handouts');
export const handoutDir = (id: string) => path.join(handoutsDir(), id);
export const tokensDir = () => path.join(LIBRARY_DIR(), 'tokens');
export const tokenDir = (id: string) => path.join(tokensDir(), id);
/** A token picture's file: always a PNG, made when it was added */
export const TOKEN_FILE = 'image.png';
/** A token picture is a PNG of at most MAX_TOKEN_PICTURE pixels across: far smaller than this */
const MAX_TOKEN_BYTES = 4 * 1024 * 1024;

/**
 * The size of a token picture, or null when `bytes` aren't one: a complete
 * PNG of at most MAX_TOKEN_PICTURE pixels across. Read from its header, so
 * nothing is decoded here.
 */
export function tokenPictureSize(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length === 0 || bytes.length > MAX_TOKEN_BYTES) return null;
  if (detectExt(bytes) !== 'png' || !isCompletePng(bytes)) return null;
  const size = readImageSize(bytes, 'png');
  return size && size.width <= MAX_TOKEN_PICTURE && size.height <= MAX_TOKEN_PICTURE ? size : null;
}

/** Errors Windows gives while another program (antivirus, the search indexer) has a file open. */
export const IN_USE_CODES = ['EBUSY', 'EPERM', 'EACCES'];
const RENAME_ATTEMPTS = 6;

/**
 * Rename `from` over `to`. Windows refuses while another program has `to`
 * open, usually for a moment, so that is tried again a few times (about 0.75 s
 * in all) before giving up.
 */
async function renameOver(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fs.rename(from, to);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (!IN_USE_CODES.includes(code) || attempt === RENAME_ATTEMPTS) throw err;
      await new Promise((resolve) => setTimeout(resolve, attempt * 50));
    }
  }
}

/**
 * Write `file` and wait until its bytes are on the disk, not only in the
 * system's cache. Renamed into place before that, a power cut can leave the
 * new name with no bytes behind it.
 */
async function writeToDisk(file: string, data: string | Buffer): Promise<void> {
  const handle = await fs.open(file, 'w');
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * Replace `file` with `bytes` in one step: written next to it, then renamed
 * over it, so a reader or a crash never meets a half-written file.
 */
export async function writeFileAtomic(file: string, bytes: Buffer): Promise<void> {
  const tmp = tempPath(file);
  try {
    await writeToDisk(tmp, bytes);
    await renameOver(tmp, file);
  } catch (err) {
    await fs.rm(tmp, { force: true });
    throw err;
  }
}

// ─── Index read/write ─────────────────────────────────────────────────────────

export interface IndexShape {
  settings: LibrarySettings;
  maps: MapEntryMeta[];
  handouts: HandoutMeta[];
  tokens: TokenMeta[];
}

/** A damaged index is copied to `index.json.corrupt-<time>` before anything replaces it. */
export const CORRUPT_INDEX_SUFFIX = '.corrupt-';

/** The index as it was before the last save, to fall back on if index.json is damaged. */
const PREVIOUS_INDEX = () => `${INDEX_FILE()}.prev`;

const emptyIndex = (): IndexShape => ({
  settings: { ...DEFAULT_SETTINGS },
  maps: [],
  handouts: [],
  tokens: [],
});

/** What the last damaged index was replaced with, until the GM window is told. */
let indexDamage: IndexDamage | null = null;

/** An index read from disk; `sound` is false when index.json couldn't be parsed. */
interface IndexRead {
  index: IndexShape;
  sound: boolean;
}

async function readIndex(): Promise<IndexRead> {
  let raw: string;
  try {
    raw = (await readInUse(INDEX_FILE())).toString('utf8');
  } catch (err) {
    // No index: a first run, unless the copy from before the last save is
    // there. Then something outside the app removed index.json, and an empty
    // library would be saved over it and removeLeftovers would delete every
    // map folder, so the copy is used instead
    if ((err as NodeJS.ErrnoException).code === 'ENOENT')
      return (await previousIndex()) ?? { index: emptyIndex(), sound: true };
    // Anything else must never look like an empty library: the next save
    // would write it, and removeLeftovers would then delete every folder
    throw err;
  }
  try {
    return { index: parseIndex(raw), sound: true };
  } catch (err) {
    // Unparseable index: keep a copy before the next save replaces it, so the
    // library can be recovered by hand instead of being silently lost. While
    // the copy is there, removeLeftovers deletes no unlisted folder: they hold
    // the maps the damaged index listed. Without a copy nothing would keep
    // them, so starting empty is then an error instead.
    const backup = `${INDEX_FILE()}${CORRUPT_INDEX_SUFFIX}${Date.now()}`;
    try {
      await fs.copyFile(INDEX_FILE(), backup);
    } catch (copyErr) {
      console.error('Library index is unreadable and couldn’t be backed up:', copyErr);
      throw err;
    }
    // The index from before the last save lacks only that save's change
    let previous: IndexShape | null = null;
    try {
      previous = parseIndex(await fs.readFile(PREVIOUS_INDEX(), 'utf8'));
    } catch {
      // None, or damaged too: start empty
    }
    indexDamage = previous ? 'restored' : 'lost';
    console.error(
      `Library index is unreadable; backed up to ${backup}${previous ? ', the one before it used instead' : ''}:`,
      err,
    );
    return { index: previous ?? emptyIndex(), sound: false };
  }
}

/**
 * The index from before the last save, when index.json is gone, or null when
 * there is no usable copy. Not sound, so the next save leaves the copy alone.
 *
 * It may not list what the last save added, so, as for a damaged index, a
 * backup of it stays in the library folder: while one is there,
 * removeLeftovers deletes no unlisted folder. Throws when it can't be made.
 */
async function previousIndex(): Promise<IndexRead | null> {
  let previous: IndexShape;
  try {
    previous = parseIndex(await fs.readFile(PREVIOUS_INDEX(), 'utf8'));
  } catch {
    return null;
  }
  await fs.copyFile(PREVIOUS_INDEX(), `${INDEX_FILE()}${CORRUPT_INDEX_SUFFIX}missing`);
  indexDamage = 'restored';
  console.error('Library index is missing; the one before the last save is used instead');
  return { index: previous, sound: false };
}

/** The index in `raw`, checked and tidied; throws when it isn't JSON. */
export function parseIndex(raw: string): IndexShape {
  const parsed = JSON.parse(raw) as Partial<IndexShape>;
  return {
    settings: normalizeSettings(parsed.settings),
    handouts: (parsed.handouts ?? [])
      .filter((entry) => entry && isLibraryId(entry.id))
      .map((entry) => ({
        ...entry,
        // In quarter turns, as the player screen shows handouts
        rotation: normalizeRotation(typeof entry.rotation === 'number' ? entry.rotation : 0),
      })),
    // None in libraries from before tokens
    tokens: (Array.isArray(parsed.tokens) ? parsed.tokens : []).flatMap((entry) => {
      const token = parseTokenMeta(entry);
      return token ? [token] : [];
    }),
    // Drop entries with a malformed id so a bad file can't escape the dir
    maps: (parsed.maps ?? [])
      .filter((m) => m && isLibraryId(m.id))
      .map((m) => ({
        ...m,
        mediaType: m.mediaType === 'video' ? 'video' : 'image',
        ...mapValuesFrom(m as unknown as Record<string, unknown>),
      })),
  };
}

const positiveOr = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;

/** A token picture's index entry, checked; null when its id isn't one. */
export function parseTokenMeta(value: unknown): TokenMeta | null {
  const entry = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  if (!isTokenLibraryId(entry.id)) return null;
  const name = typeof entry.name === 'string' ? entry.name.trim().slice(0, MAX_NAME_LENGTH) : '';
  const { squares, radius } = entry;
  return {
    id: entry.id,
    name: name || 'Token',
    width: positiveOr(entry.width, 1),
    height: positiveOr(entry.height, 1),
    addedAt: positiveOr(entry.addedAt, 0),
    ...(typeof squares === 'number' && Number.isFinite(squares) && squares > 0 ? { squares } : {}),
    ...(typeof radius === 'number' && Number.isFinite(radius) && radius > 0 ? { radius } : {}),
  };
}

/**
 * Save `index`. The one it replaces is kept as index.json.prev when it was
 * `sound`, so a damaged index.json can fall back on it; a damaged one must
 * never take the place of the last good copy.
 */
async function writeIndex(index: IndexShape, sound: boolean): Promise<void> {
  await fs.mkdir(LIBRARY_DIR(), { recursive: true });
  if (sound) {
    const tmp = tempPath(PREVIOUS_INDEX());
    try {
      await fs.copyFile(INDEX_FILE(), tmp);
      await renameOver(tmp, PREVIOUS_INDEX());
    } catch (err) {
      await fs.rm(tmp, { force: true });
      // No index yet (the first save); anything else only costs the fallback
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.error('Couldn’t keep the previous library index:', err);
      }
    }
  }
  // Write to a temp file then rename, so an interrupted write can't truncate it
  const tmp = tempPath(INDEX_FILE());
  try {
    await writeToDisk(tmp, JSON.stringify(index, null, 2));
    await renameOver(tmp, INDEX_FILE());
  } catch (err) {
    await fs.rm(tmp, { force: true });
    throw err;
  }
}

let tmpCounter = 0;

/** A name for a temporary file next to `file`, unique in this process. */
export const tempPath = (file: string) => `${file}.${process.pid}.${++tmpCounter}.tmp`;

// ─── Serialized index access ──────────────────────────────────────────────────
//
// The renderer fires several saves at once (view state, fog flag, settings).
// Each one is a read-modify-write of index.json, so without serialization the
// last reader silently overwrites the others' changes. Every index access goes
// through this queue so they run strictly one after another.

let indexQueue: Promise<unknown> = Promise.resolve();
// Tasks waiting or running, so quitting can tell whether a write is on its way
let queuedTasks = 0;

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  queuedTasks += 1;
  const run = indexQueue.then(task).finally(() => {
    queuedTasks -= 1;
  });
  // Keep the queue alive after a failed task; the caller still sees the error
  indexQueue = run.catch(() => undefined);
  return run;
}

/** Whether an index read or write is waiting or running. */
export const isIndexBusy = () => queuedTasks > 0;

/** Resolves once every index access started so far is done; never rejects. */
export const whenIndexIdle = (): Promise<void> => indexQueue.then(() => undefined);

/** Read the index without modifying it (ordered after pending writes). */
export function withIndex<T>(fn: (index: IndexShape) => T | Promise<T>): Promise<T> {
  return enqueue(async () => fn((await readIndex()).index));
}

/**
 * Read, modify and write the index as one atomic step. Return `false` from
 * `fn` to skip the write (nothing changed); any other value is passed through.
 */
export function mutateIndex<T>(fn: (index: IndexShape) => T | Promise<T>): Promise<T> {
  return enqueue(async () => {
    const { index, sound } = await readIndex();
    const result = await fn(index);
    if (result !== false) await writeIndex(index, sound);
    return result;
  });
}

/**
 * The rotation for a map or handout being added: one taller than wide is
 * turned as the settings ask, so it lies along the player screen. Square and
 * wider images already fit a landscape screen.
 */
export const rotationForNew = (size: { width: number; height: number }, settings: LibrarySettings) =>
  size.height > size.width ? settings.portraitRotation : 0;

/** Sort maps in place into display order: unordered maps newest first, then mapOrder. */
export function sortMaps(maps: MapEntryMeta[], settings: LibrarySettings): MapEntryMeta[] {
  const rank = new Map((settings.mapOrder ?? []).map((id, index) => [id, index]));
  return maps.sort((a, b) => {
    const rankA = rank.get(a.id);
    const rankB = rank.get(b.id);
    if (rankA === undefined && rankB === undefined) return b.addedAt - a.addedAt;
    if (rankA === undefined) return -1;
    if (rankB === undefined) return 1;
    return rankA - rankB;
  });
}

export async function loadSnapshot(): Promise<LibrarySnapshot> {
  const { settings, maps, handouts, tokens } = await withIndex((index) => index);
  sortMaps(maps, settings);
  handouts.sort((a, b) => b.addedAt - a.addedAt);
  tokens.sort((a, b) => b.addedAt - a.addedAt);
  return { maps, handouts, tokens, settings };
}

/**
 * How the index was replaced since this was last asked, if it was found
 * damaged. Asked once per load of the GM window's library, so the GM hears
 * of it once, however often the library is loaded again.
 */
export function takeIndexDamage(): IndexDamage | null {
  const damage = indexDamage;
  indexDamage = null;
  return damage;
}

export const normalizeRotation = (rotation: number) => {
  const normalized = ((Math.round(rotation) % 360) + 360) % 360;
  return normalized % 90 === 0 ? normalized : 0;
};

/** The values saved with a map, beside its files and its place in the library. */
export type MapValues = Pick<
  MapEntryMeta,
  | 'zoom'
  | 'pan'
  | 'rotation'
  | 'mirrorHorizontal'
  | 'mirrorVertical'
  | 'grid'
  | 'circles'
  | 'rooms'
  | 'markers'
  | 'tokens'
  | 'timeOfDay'
  | 'brightness'
>;

const finiteOr = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

/**
 * A map's saved values from a map entry or a project file's map record, each
 * checked, or its default when missing or invalid: a new map's values from
 * `{}`. One place for the index, project import and new maps, so a value added
 * to maps is read the same way by all three. Spell areas that can't be kept
 * are counted in `areas`, for the import message.
 */
export function mapValuesFrom(raw: Record<string, unknown>, areas?: AreaReport): MapValues {
  const zoom = finiteOr(raw.zoom, 1);
  const pan = raw.pan && typeof raw.pan === 'object' ? (raw.pan as Record<string, unknown>) : null;
  return {
    zoom: zoom > 0 ? zoom : 1,
    pan: pan && { x: finiteOr(pan.x, 0), y: finiteOr(pan.y, 0) },
    rotation: normalizeRotation(finiteOr(raw.rotation, 0)),
    mirrorHorizontal: raw.mirrorHorizontal === true,
    mirrorVertical: raw.mirrorVertical === true,
    // Each optional: maps from before it existed simply have none (plain day, full brightness)
    grid: normalizeGrid(raw.grid),
    circles: normalizeAreas(raw.circles, areas),
    rooms: normalizeRooms(raw.rooms),
    markers: normalizeMarkers(raw.markers),
    tokens: normalizeTokens(raw.tokens),
    timeOfDay: isTimeOfDay(raw.timeOfDay) ? raw.timeOfDay : DEFAULT_TIME_OF_DAY,
    brightness: parseBrightness(raw.brightness) ?? DEFAULT_BRIGHTNESS,
  };
}

export async function readOptional(filePath: string): Promise<Buffer | null> {
  try {
    return await fs.readFile(filePath);
  } catch {
    return null;
  }
}

/** Tries after the first at reading a file another program holds (0.1 + 0.2 + 0.3 s). */
const READ_RETRIES = 3;

/**
 * Read a file a virus scanner or backup may hold for a moment, trying again
 * a few times. Throws like fs.readFile.
 */
async function readInUse(filePath: string): Promise<Buffer> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fs.readFile(filePath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (!IN_USE_CODES.includes(code) || attempt >= READ_RETRIES) throw err;
      await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
    }
  }
}

/**
 * A map's fog, effects or walls file, or null when the map has none. One that
 * is there but can't be read is an error, never “none”: the GM window would
 * start the map without it, and then save that over the real one.
 */
export async function readMapFile(filePath: string): Promise<Buffer | null> {
  try {
    return await readInUse(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

export async function resolveHandoutPath(id: unknown): Promise<string | null> {
  if (!isLibraryId(id) || !isHandoutId(id)) return null;
  const dir = handoutDir(id);
  for (const ext of EXTENSIONS) {
    if (ext === 'webm') continue;
    const assetPath = path.join(dir, `image.${ext}`);
    try {
      await fs.access(assetPath);
      return assetPath;
    } catch {
      // Try the next supported image extension.
    }
  }
  return null;
}

export async function resolveTokenPath(id: unknown): Promise<string | null> {
  if (!isTokenLibraryId(id)) return null;
  const file = path.join(tokenDir(id), TOKEN_FILE);
  try {
    await fs.access(file);
    return file;
  } catch {
    return null;
  }
}

export async function resolveMapMediaPath(id: unknown): Promise<string | null> {
  if (!isLibraryId(id)) return null;
  for (const ext of EXTENSIONS) {
    const assetPath = path.join(mapDir(id), `image.${ext}`);
    try {
      await fs.access(assetPath);
      return assetPath;
    } catch {
      // Try the next supported extension.
    }
  }
  return null;
}
