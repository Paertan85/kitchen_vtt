// Whether a window whose page crashed is worth loading again. No Electron
// here, so tests can run it; main.ts does the loading.

/**
 * How long to wait before each try (ms); a crash after the last is one too
 * many. Loading a page again from within its crash event fails, so even the
 * first waits a moment. The last waits for what may be wrong for a few seconds
 * only, such as a screen being plugged in.
 */
const TRIES_MS = [300, 5000];
/** A page that ran this long since its last crash starts counting afresh */
const CALM_MS = 60_000;

export interface CrashCount {
  /** The page crashed: how long to wait before loading it again (ms), or null to give up. */
  crashed: () => number | null;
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
      return TRIES_MS[inARow - 1] ?? null;
    },
    reset: () => {
      inARow = 0;
      last = -Infinity;
    },
  };
}
