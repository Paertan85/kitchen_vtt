// Dated backups of what the GM made: the library's index, and each map's fog,
// painted effects and walls. Not the maps themselves, which are large and
// never change.
//
//   <userData>/backups/backup-<time>.json   the index then, and which files went with it
//   <userData>/backups/files/<sha256>       those files, each kept once however many backups have it
//
// One is made at each start, in the background, unless nothing changed since
// the last; older ones thin out by age (backupRules.ts). A file that hasn't
// changed since the last backup isn't even read.

import { app } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { BackupInfo } from '../src/types/map';
import { keptBackups } from './backupRules';
import {
  mapDir,
  mutateIndex,
  parseIndex,
  readMapFile,
  resolveHandoutPath,
  resolveMapMediaPath,
  resolveTokenPath,
  withIndex,
  writeFileAtomic,
  type IndexShape,
} from './libraryStore';

const BACKUPS_DIR = () => path.join(app.getPath('userData'), 'backups');
const FILES_DIR = () => path.join(BACKUPS_DIR(), 'files');
const manifestFile = (time: number) => path.join(BACKUPS_DIR(), `backup-${time}.json`);
const MANIFEST_NAME = /^backup-(\d{1,16})\.json$/;
const HASH = /^[0-9a-f]{64}$/;

/** What is backed up of each map, beside its entry in the index */
const MAP_FILES = ['fog.png', 'effects.png', 'scene.json'];

interface BackedUpFile {
  hash: string;
  /** As the file was then: the same now, it needn't be read again */
  size: number;
  mtimeMs: number;
}

interface Manifest {
  madeAt: number;
  index: IndexShape;
  /** By `<map id>/<file name>` */
  files: Record<string, BackedUpFile>;
}

const isMissing = (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT';
const hashOf = (bytes: Buffer) => crypto.createHash('sha256').update(bytes).digest('hex');
const storedFile = (hash: string) => path.join(FILES_DIR(), hash);

const isStored = (hash: string) =>
  fs.access(storedFile(hash)).then(
    () => true,
    () => false,
  );

/** When each backup was made, newest first. */
async function backupTimes(): Promise<number[]> {
  let names: string[];
  try {
    names = await fs.readdir(BACKUPS_DIR());
  } catch (err) {
    if (isMissing(err)) return [];
    throw err;
  }
  return names
    .flatMap((name) => MANIFEST_NAME.exec(name)?.[1] ?? [])
    .map(Number)
    .sort((a, b) => b - a);
}

/** A backup's manifest, checked like the index itself; throws when it can't be read. */
async function readManifest(time: number): Promise<Manifest> {
  const raw = JSON.parse(await fs.readFile(manifestFile(time), 'utf8')) as Partial<Manifest>;
  if (!raw.index || !raw.files || typeof raw.files !== 'object') throw new Error('Not a backup');
  const files = Object.entries(raw.files).filter(([, file]) => file && HASH.test(file.hash));
  return { madeAt: time, index: parseIndex(JSON.stringify(raw.index)), files: Object.fromEntries(files) };
}

/** Whether two backups hold the same; when each file was written doesn't count. */
const sameContent = (a: Omit<Manifest, 'madeAt'>, b: Omit<Manifest, 'madeAt'>) => {
  const hashes = (files: Manifest['files']) =>
    Object.keys(files)
      .sort()
      .map((key) => `${key} ${files[key].hash}`)
      .join('\n');
  return JSON.stringify(a.index) === JSON.stringify(b.index) && hashes(a.files) === hashes(b.files);
};

// One at a time: a backup being made and one being restored share the folder
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task);
  queue = run.catch(() => undefined);
  return run;
}

/** Back the library up, unless it is empty or as it was at the last backup; true when one was made. */
export const makeBackup = (now = Date.now()): Promise<boolean> =>
  inTurn(async () => (await backUp(now)).made);

/** Makes a backup if anything changed; `files` is what each map has now, all of it stored. */
async function backUp(now: number, keep?: number): Promise<{ made: boolean; files: Manifest['files'] }> {
  // A copy: the read hands out the object the caller may go on to change
  const index = await withIndex((current) => structuredClone(current));
  const files: Manifest['files'] = {};
  if (index.maps.length + index.handouts.length + index.tokens.length === 0) return { made: false, files };
  const times = await backupTimes();
  // Not one from a day the computer's clock was ahead: that isn't the last one made
  const newest = times.find((time) => time <= now);
  const previous = newest === undefined ? null : await readManifest(newest).catch(() => null);

  await fs.mkdir(FILES_DIR(), { recursive: true });
  for (const { id } of index.maps) {
    for (const name of MAP_FILES) {
      const key = `${id}/${name}`;
      const file = path.join(mapDir(id), name);
      const stats = await fs.stat(file).catch((err: unknown) => {
        if (isMissing(err)) return null;
        throw err;
      });
      if (!stats) continue;
      const { size, mtimeMs } = stats;
      const known = previous?.files[key];
      if (known && known.size === size && known.mtimeMs === mtimeMs && (await isStored(known.hash))) {
        files[key] = known;
        continue;
      }
      const bytes = await readMapFile(file);
      if (!bytes) continue;
      const hash = hashOf(bytes);
      if (!(await isStored(hash))) await writeFileAtomic(storedFile(hash), bytes);
      files[key] = { hash, size, mtimeMs };
    }
  }

  const unchanged = previous !== null && sameContent(previous, { index, files });
  const kept = keep === undefined ? [] : [keep];
  if (!unchanged) {
    let madeAt = now;
    while (times.includes(madeAt)) madeAt += 1;
    kept.push(madeAt);
    const manifest: Manifest = { madeAt, index, files };
    await writeFileAtomic(manifestFile(madeAt), Buffer.from(JSON.stringify(manifest)));
  }
  // The backup is made: an old one that can't be deleted now goes another time
  await thinOut(now, kept).catch((err) => console.error('Couldn’t delete old backups:', err));
  return { made: !unchanged, files };
}

/** Delete the backups too old to keep, then the files no backup has any more. */
async function thinOut(now: number, keep: number[]): Promise<void> {
  const times = await backupTimes();
  const kept = keptBackups(times, now);
  for (const time of keep) kept.add(time);
  const going = times.filter((time) => !kept.has(time));
  for (const time of going) await fs.rm(manifestFile(time), { force: true });

  const needed = new Set<string>();
  for (const time of kept) {
    try {
      for (const file of Object.values((await readManifest(time)).files)) needed.add(file.hash);
    } catch {
      // What a damaged one needs can't be told, so nothing is deleted
      return;
    }
  }
  for (const name of await fs.readdir(FILES_DIR())) {
    if (!needed.has(name)) await fs.rm(storedFile(name), { force: true });
  }
}

/** The backups there are, newest first; one that can't be read is left out. Throws when none of them can be. */
export async function listBackups(): Promise<BackupInfo[]> {
  const found: BackupInfo[] = [];
  const times = await backupTimes();
  for (const time of times) {
    try {
      const { index } = await readManifest(time);
      found.push({ madeAt: time, maps: index.maps.length, handouts: index.handouts.length });
    } catch (err) {
      console.error(`Couldn’t read the backup ${time}:`, err);
    }
  }
  if (found.length === 0 && times.length > 0) throw new Error('None of the backups could be read');
  return found;
}

/** Put `file` as `hash` has it, or away for null. */
async function putBack(file: string, hash: string | null): Promise<void> {
  if (hash) await writeFileAtomic(file, await fs.readFile(storedFile(hash)));
  else await fs.rm(file, { force: true });
}

/** Thrown when a backup can't be restored; the library is then as it was. */
export class BackupError extends Error {}

/**
 * Put the library back as it was at a backup; the names of its maps and
 * handouts whose files are gone since, which can't come back. The library as
 * it is now is backed up first, so this can be undone the same way. What was
 * added since the backup stays.
 */
export const restoreBackup = (madeAt: unknown): Promise<{ missing: string[] }> =>
  inTurn(async () => {
    if (typeof madeAt !== 'number' || !(await backupTimes()).includes(madeAt)) {
      throw new BackupError('That backup is no longer there.');
    }
    let backup: Manifest;
    try {
      backup = await readManifest(madeAt);
      // Every file is checked before anything is changed
      for (const { hash } of Object.values(backup.files)) {
        if (hashOf(await fs.readFile(storedFile(hash))) !== hash) throw new Error('A changed file');
      }
    } catch (err) {
      console.error('Couldn’t read a backup:', err);
      throw new BackupError('That backup is damaged, so nothing was changed.');
    }
    let current: Manifest['files'];
    try {
      current = (await backUp(Date.now(), madeAt)).files;
    } catch (err) {
      console.error('Couldn’t back the library up before restoring:', err);
      throw new BackupError(
        'The library as it is now couldn’t be backed up first, so nothing was changed. If another program (a virus scanner or backup) has it open, wait a moment and try again.',
      );
    }

    const listedNow = await withIndex((index) => new Set(index.maps.map((map) => map.id)));
    const missing: string[] = [];
    const stillThere = async <T extends { id: string; name: string }>(
      entries: T[],
      find: (id: string) => Promise<string | null>,
    ) => {
      const found: T[] = [];
      for (const entry of entries) {
        if (await find(entry.id)) found.push(entry);
        else missing.push(entry.name);
      }
      return found;
    };
    const maps = await stillThere(backup.index.maps, resolveMapMediaPath);
    const handouts = await stillThere(backup.index.handouts, resolveHandoutPath);
    const tokens = await stillThere(backup.index.tokens, resolveTokenPath);

    // Only what differs is replaced: fewer files another program could be
    // holding. If one can't be, those before it go back to what they were
    const replaced: { file: string; hash: string | null }[] = [];
    try {
      for (const { id } of maps) {
        for (const name of MAP_FILES) {
          const key = `${id}/${name}`;
          const now = current[key]?.hash ?? null;
          const then = backup.files[key]?.hash ?? null;
          const file = path.join(mapDir(id), name);
          // A map not in the list now may still have files, which `current` doesn't know
          const listed = listedNow.has(id);
          if (listed && now === then) continue;
          await putBack(file, then);
          if (listed) replaced.push({ file, hash: now });
        }
      }
      await mutateIndex((index) => {
        const since = <T extends { id: string }>(now: T[], then: { id: string }[]) => {
          const listed = new Set(then.map((entry) => entry.id));
          return now.filter((entry) => !listed.has(entry.id));
        };
        const { currentMapId } = index.settings;
        index.maps = [...maps, ...since(index.maps, backup.index.maps)];
        index.handouts = [...handouts, ...since(index.handouts, backup.index.handouts)];
        index.tokens = [...tokens, ...since(index.tokens, backup.index.tokens)];
        // The map on screen stays the one on screen
        index.settings = { ...backup.index.settings, currentMapId };
        return true;
      });
    } catch (err) {
      console.error('Couldn’t restore a backup:', err);
      let stuck = false;
      for (const { file, hash } of replaced) {
        await putBack(file, hash).catch((failed) => {
          stuck = true;
          console.error('Couldn’t undo a restore:', failed);
        });
      }
      if (stuck) throw err;
      throw new BackupError(
        'Couldn’t restore the backup, so the library is as it was before. If another program (a virus scanner or backup) has it open, wait a moment and try again.',
      );
    }
    return { missing };
  });
