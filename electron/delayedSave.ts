// Saving a map's fog mask or effect layer a short while after it changes.
//
// The GM window sends a snapshot after every change. Saving it after a short
// pause turns a burst of strokes into one write. A waiting save is written
// (never dropped) when another map's snapshot arrives, and whenever a caller
// flushes: before the map's layer is read back, the map is removed, the
// library is exported, or the app quits.
//
// Saves run one after another, and a save being written still counts until it
// is done, so a flush always waits for the file to be complete.
//
// A save that fails (a full disk, a file another program holds) keeps its
// value: every later save or flush tries it again, and `unsaved` gives it to
// whoever reads the map's layer back, so the older file never passes for it.

export interface DelayedMapSave<T> {
  /** Save after the delay, replacing a waiting save for the same map. */
  schedule(mapId: string, value: T): void;
  /** Write the waiting save now, and those that failed before; resolves once each has been tried. */
  flush(): Promise<void>;
  /** Resolves once this map's latest change is on disk, or couldn't be written again. */
  flushFor(mapId: unknown): Promise<void>;
  /** This map's latest change while it isn't on disk; null when it is. */
  unsaved(mapId: unknown): { value: T } | null;
  /** Drop every change not on disk yet: the files were replaced by others (a backup put back). */
  forget(): void;
  /** Whether a save is waiting, being written, or to be tried again. */
  isBusy(): boolean;
}

export function delayedMapSave<T>(
  label: string,
  /** False when there is nothing to save it to (the map is gone); throws when it can't be written */
  save: (mapId: string, value: T) => Promise<boolean>,
  delayMs: number,
  /** A change couldn't be saved; not called again while that same change is retried */
  onFailure: (mapId: string) => void = () => undefined,
): DelayedMapSave<T> {
  let pending: { mapId: string; timer: ReturnType<typeof setTimeout> } | null = null;
  // Each map's latest change until it is on disk, and the maps whose save failed
  const latest = new Map<string, { value: T }>();
  const failed = new Set<string>();
  // The saves started so far, in order; resolves when the last is written
  let written: Promise<void> = Promise.resolve();
  let writing = 0;

  const write = (mapId: string, retry: boolean) => {
    const change = latest.get(mapId);
    if (!change) return;
    writing += 1;
    written = written.then(async () => {
      try {
        await save(mapId, change.value);
        if (latest.get(mapId) === change) latest.delete(mapId);
      } catch (err) {
        console.error(`Failed to save ${label} for ${mapId}:`, err);
        // A newer change of this map has its own save
        if (latest.get(mapId) === change) failed.add(mapId);
        if (!retry) onFailure(mapId);
      } finally {
        writing -= 1;
      }
    });
  };

  const flush = (): Promise<void> => {
    for (const mapId of failed) write(mapId, true);
    failed.clear();
    if (pending) {
      clearTimeout(pending.timer);
      write(pending.mapId, false);
      pending = null;
    }
    return written;
  };

  return {
    schedule(mapId, value) {
      if (pending && pending.mapId !== mapId) void flush();
      if (pending) clearTimeout(pending.timer);
      latest.set(mapId, { value });
      failed.delete(mapId);
      pending = { mapId, timer: setTimeout(() => void flush(), delayMs) };
    },
    flush,
    // A save of this map may already be on its way: wait for it too
    flushFor: (mapId) =>
      pending?.mapId === mapId || (typeof mapId === 'string' && failed.has(mapId)) ? flush() : written,
    unsaved: (mapId) => (typeof mapId === 'string' && latest.get(mapId)) || null,
    forget() {
      if (pending) clearTimeout(pending.timer);
      pending = null;
      latest.clear();
      failed.clear();
    },
    isBusy: () => pending !== null || writing > 0 || failed.size > 0,
  };
}
