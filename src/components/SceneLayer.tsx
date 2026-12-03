// A map's walls, doors and windows (from a Universal VTT file, or drawn in
// the Walls tool), in the DM window only: a guide while revealing fog.
// Players never see them (the fog tools stop at them, and the lights they cut
// off darken the player screen, elsewhere).
//
//   SceneLines   the walls, doors and windows, drawn over the fog in every
//                tool; the Walls tool draws and removes them (WallEditor)
//   DoorHandles  a round button on each door (not a window, which never
//                opens), in the View tool and in Walls:
//                a click opens or closes it. On the stage surface, above the
//                player frame, so a door inside the frame can be clicked.
//
// Both are SVG or a few buttons, redrawn only when the scene, the DM view's
// scale or the map's turn changes. Nothing is mounted for a map without walls,
// doors or lights unless the DM is in Walls.

import { memo, useMemo } from 'react';
import type { MapScene, SceneDoor } from '../types/map';
import { mapToOriented, type Orientation, type Size } from '../lib/geometry';
import { doorsPath, wallsPath, windowsPath } from '../lib/sceneEdits';

export const WALL_COLOR = 'rgb(95 208 224)';
// A closed door blocks as a wall does, so it is the wall's colour: thicker,
// with its handle. Open, it is green.
export const CLOSED_DOOR_COLOR = WALL_COLOR;
const OPEN_DOOR_COLOR = 'rgb(69 182 73)';
export const WINDOW_COLOR = 'rgb(190 150 255)';
const OUTLINE = 'rgb(0 0 0 / 0.6)';

interface SceneLinesProps {
  scene: MapScene;
  media: Size;
}

// Memoized: the DM window re-renders on every frame of a player frame drag
export const SceneLines = memo(function SceneLines({ scene, media }: SceneLinesProps) {
  const walls = useMemo(() => wallsPath(scene), [scene]);
  const closedDoors = useMemo(() => doorsPath(scene, false), [scene]);
  const openDoors = useMemo(() => doorsPath(scene, true), [scene]);
  const windows = useMemo(() => windowsPath(scene), [scene]);

  return (
    <svg
      aria-hidden="true"
      data-scene-walls={scene.walls.length}
      data-scene-doors={scene.doors.length}
      className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
      viewBox={`0 0 ${media.w} ${media.h}`}
      preserveAspectRatio="none"
    >
      {/* A dark edge under each line, so it shows on light and dark maps alike */}
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        {walls && (
          <>
            <path d={walls} stroke={OUTLINE} strokeWidth={4} vectorEffect="non-scaling-stroke" />
            <path d={walls} stroke={WALL_COLOR} strokeWidth={2} vectorEffect="non-scaling-stroke" />
          </>
        )}
        {closedDoors && (
          <>
            <path d={closedDoors} stroke={OUTLINE} strokeWidth={6} vectorEffect="non-scaling-stroke" />
            <path
              data-doors="closed"
              d={closedDoors}
              stroke={CLOSED_DOOR_COLOR}
              strokeWidth={4}
              vectorEffect="non-scaling-stroke"
            />
          </>
        )}
        {openDoors && (
          <path
            data-doors="open"
            d={openDoors}
            stroke={OPEN_DOOR_COLOR}
            strokeWidth={3}
            strokeDasharray="4 4"
            vectorEffect="non-scaling-stroke"
          />
        )}
        {windows && (
          <>
            <path d={windows} stroke={OUTLINE} strokeWidth={5} vectorEffect="non-scaling-stroke" />
            <path
              data-windows=""
              d={windows}
              stroke={WINDOW_COLOR}
              strokeWidth={3}
              vectorEffect="non-scaling-stroke"
            />
          </>
        )}
      </g>
    </svg>
  );
});

interface DoorHandlesProps {
  doors: SceneDoor[];
  media: Size;
  orientation: Orientation;
  /** Screen px per map px */
  displayScale: number;
  onToggle: (id: string) => void;
  /** In the Walls tool: a right-click on a handle removes its door */
  onRemove?: (id: string) => void;
}

/** A button on each door's middle, laid out on the unturned stage surface. */
export const DoorHandles = memo(function DoorHandles({
  doors,
  media,
  orientation,
  displayScale,
  onToggle,
  onRemove,
}: DoorHandlesProps) {
  // A window never opens: no button (the Walls tool still selects and removes it)
  const openable = doors.filter((door) => !door.window);
  if (openable.length === 0) return null;
  return (
    <div className="pointer-events-none absolute inset-0 z-20">
      {openable.map((door) => {
        const middle = { x: (door.a.x + door.b.x) / 2, y: (door.a.y + door.b.y) / 2 };
        const at = mapToOriented(middle, media, orientation);
        return (
          <button
            key={door.id}
            type="button"
            data-door={door.id}
            data-open={door.open}
            aria-label={door.open ? 'Close door' : 'Open door'}
            title={
              (door.open ? 'Open door: click to close it' : 'Closed door: click to open it') +
              (onRemove ? ', right-click to remove it' : '')
            }
            className="pointer-events-auto absolute h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 cursor-pointer rounded-full border-2 border-black/60 hover:scale-125"
            style={{
              left: at.x * displayScale,
              top: at.y * displayScale,
              backgroundColor: door.open ? OPEN_DOOR_COLOR : CLOSED_DOOR_COLOR,
            }}
            // Not a frame drag, a ping or a pan
            onPointerDown={(event) => {
              if (event.button === 0 || (event.button === 2 && onRemove)) event.stopPropagation();
            }}
            onClick={() => onToggle(door.id)}
            onContextMenu={(event) => {
              event.preventDefault();
              if (onRemove) {
                event.stopPropagation();
                onRemove(door.id);
              }
            }}
          />
        );
      })}
    </div>
  );
});
