// Watches the computer's screens while the app runs: a TV unplugged or
// switched off and back on, the laptop's own screen going dark as its lid
// closes. screenChanges.ts decides what to do; this keeps track of which
// screen each window belongs on, and moves them.
//
// Nothing runs until a window moves or a screen comes or goes. Windows takes
// a moment to put the windows where it wants them, so the screens are looked
// at again a little later, twice.

import { screen, type BrowserWindow, type Display, type Rectangle } from 'electron';
import { centredIn } from './playerPlacement';
import { isNewGmHome, screenActions, type LostScreen, type ScreenAction } from './screenChanges';

/** When the screens are looked at after one came or went (ms); the last one ends the wait */
const CHECKS_MS = [1000, 3000];
/** A window that hasn't moved for this long has been put where it is */
const REST_MS = 1000;

/** Where the GM window belongs: put back like this when its screen returns. */
interface GmSpot {
  displayId: number;
  bounds: Rectangle;
  maximized: boolean;
}

export interface ScreenWatchHost {
  gmWindow: () => BrowserWindow | null;
  playerWindow: () => BrowserWindow | null;
  /** Open the player window on a display, as when the GM picks one */
  openPlayer: (display: Display) => void;
  movePlayer: (window: BrowserWindow, display: Display) => void;
  /** Close the player window because its screen went away; it opens there next time */
  closePlayer: (displayId: number) => void;
}

export interface ScreenWatch {
  /** Listen for screens that come and go; once the app is ready, as Electron's `screen` needs. */
  start: () => void;
  /** A window was created: follow where it is put. */
  follow: (window: BrowserWindow) => void;
  /** The player window was opened, by the GM or because its screen came back. */
  playerOpened: () => void;
  /** Whether the GM window is on the players' screen only because its own is gone. */
  gmIsAway: () => boolean;
  /** Whether the screens are still settling after one came or went. */
  isSettling: () => boolean;
}

export function watchScreens(host: ScreenWatchHost): ScreenWatch {
  let gmHome: GmSpot | null = null;
  let playerHome: number | null = null;
  let lost: LostScreen | null = null;
  let restTimer: NodeJS.Timeout | null = null;
  /** The checks still to come after a change of screens; empty when nothing is settling */
  let checks: NodeJS.Timeout[] = [];

  const displayOf = (window: BrowserWindow | null) =>
    window && !window.isDestroyed() ? screen.getDisplayMatching(window.getBounds()).id : null;
  const situation = () => ({
    displays: screen.getAllDisplays(),
    gmOn: displayOf(host.gmWindow()),
    playerOn: displayOf(host.playerWindow()),
    gmHome: gmHome?.displayId ?? null,
    playerHome,
    lost,
  });

  /** The windows are where someone put them: that is where they belong. */
  const rested = () => {
    restTimer = null;
    if (checks.length > 0) return;
    const now = situation();
    const gm = host.gmWindow();
    playerHome = now.playerOn;
    if (gm && now.gmOn !== null && !gm.isMinimized() && isNewGmHome(now)) {
      gmHome = { displayId: now.gmOn, bounds: gm.getNormalBounds(), maximized: gm.isMaximized() };
    }
  };
  const moved = () => {
    if (restTimer) clearTimeout(restTimer);
    restTimer = checks.length > 0 ? null : setTimeout(rested, REST_MS);
  };

  const returnGm = (display: Display) => {
    const gm = host.gmWindow();
    if (!gm) return;
    if (gm.isMaximized()) gm.unmaximize();
    gm.setBounds(
      gmHome?.displayId === display.id ? gmHome.bounds : centredIn(display.workArea, gm.getNormalBounds()),
    );
    if (gmHome?.maximized) gm.maximize();
  };

  const act = (action: ScreenAction) => {
    const player = host.playerWindow();
    if (action.do === 'coverGm') {
      player?.moveTop();
      return;
    }
    if (action.do === 'closePlayer') {
      if (playerHome === null) return;
      lost = { displayId: playerHome, remaining: screen.getAllDisplays().map((display) => display.id) };
      const closing = playerHome;
      playerHome = null;
      host.closePlayer(closing);
      return;
    }
    const display = screen.getAllDisplays().find((entry) => entry.id === action.displayId);
    if (!display) return;
    if (action.do === 'returnGm') returnGm(display);
    else if (action.do === 'returnPlayer') {
      if (player) host.movePlayer(player, display);
    } else {
      host.openPlayer(display);
      // The GM may be typing
      host.gmWindow()?.focus();
    }
  };

  const check = () => screenActions(situation()).forEach(act);

  const changed = () => {
    // Where the system puts the windows now is not where they belong
    if (restTimer) clearTimeout(restTimer);
    restTimer = null;
    for (const timer of checks) clearTimeout(timer);
    // Players must not see the GM window even for a second
    screenActions(situation())
      .filter((action) => action.do === 'coverGm')
      .forEach(act);
    checks = CHECKS_MS.map((delay, index) =>
      setTimeout(() => {
        check();
        if (index < CHECKS_MS.length - 1) return;
        checks = [];
        moved();
      }, delay),
    );
  };
  return {
    start: () => {
      screen.on('display-added', changed);
      screen.on('display-removed', changed);
    },
    follow: (window) => {
      window.on('move', moved);
      window.on('resize', moved);
      moved();
    },
    playerOpened: () => {
      lost = null;
      playerHome = displayOf(host.playerWindow());
    },
    gmIsAway: () => {
      const { displays, gmOn, playerOn } = situation();
      return (
        gmOn !== null &&
        gmOn === playerOn &&
        gmHome !== null &&
        !displays.some((display) => display.id === gmHome?.displayId)
      );
    },
    isSettling: () => checks.length > 0,
  };
}
