// Keeps the screen on while the player window is open: hours at one map with
// no key pressed must not send the TV to sleep. The browser's own wake lock,
// which costs nothing while it is held. The system lets go of it when the
// window is hidden or minimised, so it is asked for again when it shows; and
// it goes with the window, so the computer sleeps as usual after that.

import { useEffect } from 'react';

export function useKeepAwake(): void {
  useEffect(() => {
    let lock: WakeLockSentinel | null = null;
    let ended = false;
    let asking = false;
    const ask = async () => {
      if (document.visibilityState !== 'visible' || asking || (lock && !lock.released)) return;
      asking = true;
      try {
        const granted = await navigator.wakeLock.request('screen');
        // Closed, or in development mounted twice, while it was on its way
        if (ended) void granted.release();
        else lock = granted;
      } catch (err) {
        console.error('Could not keep the screen awake.', err);
      } finally {
        asking = false;
      }
    };
    const onVisible = () => void ask();
    void ask();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      ended = true;
      document.removeEventListener('visibilitychange', onVisible);
      void lock?.release();
    };
  }, []);
}
