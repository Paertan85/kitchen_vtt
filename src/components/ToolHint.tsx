// One line at the bottom of the map saying how the current tool works, so the
// mouse buttons and keys aren't only in tooltips (Microsoft's tooltip
// guidelines: important information shouldn't be in a tooltip alone).
// Static text: it changes only when the tool does, and the mouse goes through it.
// Settings → Show tool hints turns it off.

import { memo } from 'react';
import type { FogShape, Tool, WallMode } from './MapStage';
import { keyLabel } from '../lib/platform';
import type { PingTool } from '../lib/ping';

const FOG_HINTS: Record<FogShape, string> = {
  brush: 'Left button reveals, right button covers. Mouse wheel or [ ] sizes the brush.',
  lasso: 'Draw around an area: left button reveals it, right button covers it.',
  rect: 'Drag a rectangle: left button reveals it, right button covers it. Ctrl snaps it to the grid.',
  rooms:
    'Drag to mark out a room. Click inside a room to reveal it, right-click to cover it. Ctrl snaps to the grid.',
};

const WALL_HINTS: Record<WallMode, string> = {
  select:
    'Click a wall, door, window or light to select it; drag it, or a square handle, to move it. Delete removes it, right-click removes what is under the mouse.',
  wall: 'Click point by point to draw walls; right-click, Enter or a double-click ends them, a click on the first point closes them. Ctrl snaps to the grid, Shift to 45°.',
  room: 'Drag a rectangle to wall in a room; its corners snap to walls nearby, Ctrl to the grid. Right-click a wall or door to remove it.',
  door: 'Drag along a wall to put a door in it. Click a door’s handle to open or close it, right-click a door to remove it.',
  window:
    'Drag along a wall to put a window in it. Light passes; the fog tools stop at it unless Settings lets the fog through. Right-click a window to remove it.',
  light:
    'Click to put down a light, or drag to set its reach; drag a light to move it. Lights only show on the player screen where the map is dark: set Darkness above.',
};

const TOOL_HINTS: Record<Exclude<Tool, 'fog' | 'walls'>, string> = {
  view: 'Drag the frame to move the player view, and scroll over it to zoom. Ctrl+drag keeps it on the grid.',
  effect: 'Left button paints, right button erases. Mouse wheel or [ ] sizes the brush.',
  shapes:
    'Add a spell area with the buttons above. Drag its dot to move it; the mouse wheel over it resizes it.',
  measure:
    'Drag, or click point by point for a path. Double-click or Enter finishes; right-click takes back a point.',
  grid: 'Choose how the map’s grid looks above; your window shows it while this tool is on.',
  markers:
    'Click to put down a marker only you see. Drag to move it, right-click to remove it; the mouse wheel sizes it.',
  tokens:
    'Drag a token from the Tokens tab onto the map. Drag to move it, right-click to remove it; the mouse wheel sizes it.',
};

/** The View tool's hint with Settings → Mouse wheel zooms your view on */
const VIEW_HINT_WHEEL_ZOOMS_VIEW =
  'Drag the frame to move the player view, and Ctrl+scroll over it to zoom. Ctrl+drag keeps it on the grid.';

const PING_HINTS: Record<PingTool, string> = {
  circle: 'Click the map to ping that spot with a ring the players see too. Esc stops pinging.',
  dot: 'Hold the left button and move: players see a dot with a short trail. Esc stops pinging.',
};

export const ToolHint = memo(function ToolHint({
  tool,
  fogShape,
  wallMode,
  pingTool,
  wheelZoomsView,
}: {
  tool: Tool;
  fogShape: FogShape;
  wallMode: WallMode;
  pingTool: PingTool | null;
  wheelZoomsView: boolean;
}) {
  const text =
    tool === 'fog'
      ? FOG_HINTS[fogShape]
      : tool === 'walls'
        ? WALL_HINTS[wallMode]
        : tool === 'view' && pingTool
          ? PING_HINTS[pingTool]
          : tool === 'view' && wheelZoomsView
            ? VIEW_HINT_WHEEL_ZOOMS_VIEW
            : TOOL_HINTS[tool];
  return (
    <p
      role="note"
      aria-label="How the tool works"
      className="pointer-events-none absolute bottom-3 left-1/2 z-20 max-w-[calc(100%-2rem)] -translate-x-1/2 rounded border border-line bg-panel/90 px-3 py-1 text-center text-xs text-muted"
    >
      {keyLabel(text)}
    </p>
  );
});
