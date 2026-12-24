// Whether a window whose page crashed is worth loading again. No Electron
// here, so tests can run it; main.ts does the loading.

/** The crash in a row that is one too many */
const CRASH_LIMIT = 3;
/** A page that ran this long since its last crash starts counting afresh */
const CALM_MS = 60_000;

export interface CrashCount {
  /** The page crashed: true to load it again, false to give up. */
  crashed: () => boolean;
  /** Start afresh: the GM asked for another try. */
  reset: () => void;
}

export function crashCount(now: () => number = Date.now): CrashCount {
  let inARow = 0;
  let last = -Infinity;
  return {
    crashed: () => {
      const at = now();
      inARow = at - last > CALM_MS ? 1 : inARow + 1;
      last = at;
      return inARow < CRASH_LIMIT;
    },
    reset: () => {
      inARow = 0;
      last = -Infinity;
    },
  };
}
