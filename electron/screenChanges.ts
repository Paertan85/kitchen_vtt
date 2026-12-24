// What to do when a screen is unplugged, switched off or comes back, so
// players never end up looking at the GM window. Kept free of Electron, like
// playerPlacement.ts: main.ts says where the windows are, and carries out what
// this decides.
//
// Only while the two windows are on screens of their own: a GM who plays with
// both on one screen has put them there, and nothing is moved.

import type { DisplayInfo } from './playerPlacement';

/** The player window's screen went away with it open: where it was, and the screens left then. */
export interface LostScreen {
  displayId: number;
  remaining: readonly number[];
}

export interface ScreenSituation {
  displays: readonly DisplayInfo[];
  /** The display each window is on now; null while it is closed */
  gmOn: number | null;
  playerOn: number | null;
  /** The display each was on before the screens changed; null when it was closed */
  gmHome: number | null;
  playerHome: number | null;
  /** Set while the player window is closed because its screen went away */
  lost: LostScreen | null;
}

export type ScreenAction =
  /** The GM window has nowhere else to go: the player window goes on top of it */
  | { do: 'coverGm' }
  | { do: 'returnGm'; displayId: number }
  | { do: 'returnPlayer'; displayId: number }
  /** The player screen is gone: its window would only cover the GM's */
  | { do: 'closePlayer' }
  | { do: 'reopenPlayer'; displayId: number };

/** What to do about the screens as they are now, in order; nothing when all is as it was. */
export function screenActions(situation: ScreenSituation): ScreenAction[] {
  const { displays, gmOn, playerOn, gmHome, playerHome, lost } = situation;
  const connected = (id: number | null) => id !== null && displays.some((display) => display.id === id);

  if (playerOn === null) {
    // Without a GM window (macOS keeps the app running) it would have nothing to control it
    if (!lost || gmOn === null) return [];
    // The same screen, or one that wasn't there when it went (it can come back under another id)
    const back =
      displays.find((display) => display.id === lost.displayId) ??
      displays.find((display) => !lost.remaining.includes(display.id));
    if (!back) return [];
    if (back.id !== gmOn) return [{ do: 'reopenPlayer', displayId: back.id }];
    // The GM window is on it: that one goes home first, if it has a home to go to
    if (gmHome === null || gmHome === back.id || !connected(gmHome)) return [];
    return [
      { do: 'returnGm', displayId: gmHome },
      { do: 'reopenPlayer', displayId: back.id },
    ];
  }

  if (playerHome === null || playerHome === gmHome) return [];
  if (!connected(playerHome)) return [{ do: 'closePlayer' }];

  const actions: ScreenAction[] = [];
  if (gmOn === playerHome) {
    const elsewhere = connected(gmHome)
      ? gmHome
      : (displays.find((display) => display.id !== playerHome)?.id ?? null);
    actions.push(elsewhere === null ? { do: 'coverGm' } : { do: 'returnGm', displayId: elsewhere });
  }
  if (playerOn !== playerHome) actions.push({ do: 'returnPlayer', displayId: playerHome });
  return actions;
}

/**
 * Whether the display the GM window has come to rest on is its new home. Not
 * when the system put it on the player screen because its own is gone: it is
 * to go back.
 */
export function isNewGmHome({
  displays,
  gmOn,
  gmHome,
  playerHome,
}: Pick<ScreenSituation, 'displays' | 'gmOn' | 'gmHome' | 'playerHome'>): boolean {
  if (gmOn === null) return false;
  const homeConnected = displays.some((display) => display.id === gmHome);
  return gmHome === null || homeConnected || gmOn !== playerHome;
}
