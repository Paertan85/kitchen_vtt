// Where the player window opens. Kept free of Electron, so it is plain data
// handling that tests can run.

import type { PlayerScreenOption } from '../src/types/map';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DisplayInfo {
  id: number;
  bounds: Rect;
  workArea: Rect;
  /** The monitor's name, where the system gives one */
  label?: string;
  /** Physical pixels per layout pixel */
  scaleFactor?: number;
}

/** The player window's size when it opens in a window. */
export const PLAYER_WINDOW = { width: 1024, height: 768 };

/**
 * The display the player screen opens on, full screen: the one it was last on
 * in this session, if that is still connected and isn't the GM window's,
 * otherwise the largest display the GM window isn't on (a TV beside a laptop).
 * Null when the GM window's display is the only one: the player window then
 * opens in a window, as on a single screen.
 */
export function pickPlayerDisplay(
  displays: readonly DisplayInfo[],
  gmDisplayId: number | null,
  lastDisplayId: number | null,
): DisplayInfo | null {
  const others = displays.filter((display) => display.id !== gmDisplayId);
  if (others.length === 0) return null;
  const last = others.find((display) => display.id === lastDisplayId);
  if (last) return last;
  const area = (display: DisplayInfo) => display.bounds.width * display.bounds.height;
  return others.reduce((best, display) => (area(display) > area(best) ? display : best));
}

/** The player window's bounds centred in a display's work area, shrunk to fit it. */
export function centredIn(workArea: Rect, size = PLAYER_WINDOW): Rect {
  const width = Math.min(size.width, workArea.width);
  const height = Math.min(size.height, workArea.height);
  return {
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: Math.round(workArea.y + (workArea.height - height) / 2),
    width,
    height,
  };
}

/**
 * The screens, as the GM window's menu lists them: numbered left to right
 * (then top to bottom), as they are laid out in the system's display settings.
 * `current` is the one the player window is on, or else the one it would open on.
 */
export function screenOptions(
  displays: readonly DisplayInfo[],
  gmDisplayId: number | null,
  playerDisplayId: number | null,
  lastDisplayId: number | null,
): PlayerScreenOption[] {
  const current =
    playerDisplayId ?? pickPlayerDisplay(displays, gmDisplayId, lastDisplayId)?.id ?? gmDisplayId;
  return [...displays]
    .sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y)
    .map((display, index) => {
      const scale = display.scaleFactor ?? 1;
      return {
        id: display.id,
        name: `Screen ${index + 1}`,
        label: display.label?.trim() ?? '',
        width: Math.round(display.bounds.width * scale),
        height: Math.round(display.bounds.height * scale),
        gm: display.id === gmDisplayId,
        current: display.id === current,
      };
    });
}

/** How the player window is put on a display: full screen, unless the GM window is on it too. */
export const placementOn = (display: DisplayInfo, gmDisplayId: number | null) => ({
  bounds: centredIn(display.workArea),
  fullscreen: display.id !== gmDisplayId,
});
