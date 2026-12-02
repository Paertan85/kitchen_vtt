// Walls and doors from a Universal VTT file, in the DM window only: a guide
// while revealing fog. Players never see them (the fog tools stop at them,
// and the lights they cut off darken the player screen, elsewhere).
//
//   SceneLines   the walls and doors, drawn over the fog in every tool. In
//                the Fog tool's Walls they also take the mouse:
//                  drag                  draws a wall (its ends snap to the
//                                        ends of walls and doors nearby, so a
//                                        gap closes exactly; Ctrl: to the grid)
//                  click on a door       opens or closes it
//                  right-click           removes the wall segment or door under it
//   DoorHandles  a round button on each door, in the View tool and in Walls:
//                a click opens or closes it. On the stage surface, above the
//                player frame, so a door inside the frame can be clicked.
//
// Both are SVG or a few buttons, redrawn only when the scene, the DM view's
// scale or the map's turn changes; a wall being drawn moves its preview
// directly, without re-rendering. Nothing is mounted for a map without walls,
// doors or lights unless the DM is in Walls.

import React, { memo, useMemo, useRef } from 'react';
import type { MapGrid, MapScene, Point, SceneDoor } from '../types/map';
import { mapToOriented, slipped, type Orientation, type Size } from '../lib/geometry';
import { snapToCorner } from '../lib/grid';
import { doorAt, doorsPath, nearestEnd, wallAt, wallsPath } from '../lib/sceneEdits';
import { ctrlHeld } from '../lib/platform';
import type { SceneEdits } from '../hooks/useScene';

const WALL_COLOR = 'rgb(95 208 224)';
const CLOSED_DOOR_COLOR = 'rgb(245 166 35)';
const OPEN_DOOR_COLOR = 'rgb(69 182 73)';
const OUTLINE = 'rgb(0 0 0 / 0.6)';
/** How near (screen px) the mouse must be to a wall or door to hit it */
const HIT_PX = 8;
/** How near (screen px) a drawn wall's end snaps to the end of another */
const SNAP_PX = 12;

interface SceneLinesProps {
  scene: MapScene;
  media: Size;
  grid: MapGrid | null;
  /** Screen px per map px */
  displayScale: number;
  /** The Fog tool's Walls: walls can be drawn and removed, doors clicked */
  editing: boolean;
  /** Client coordinates → map natural pixels */
  toMapPoint: (clientX: number, clientY: number) => Point | null;
  edits: SceneEdits;
}

type Press =
  | { kind: 'left'; pointerId: number; from: Point; start: Point; drawing: boolean }
  | { kind: 'right'; pointerId: number; from: Point; at: Point };

// Memoized: the DM window re-renders on every frame of a player frame drag
export const SceneLines = memo(function SceneLines({
  scene,
  media,
  grid,
  displayScale,
  editing,
  toMapPoint,
  edits,
}: SceneLinesProps) {
  const walls = useMemo(() => wallsPath(scene), [scene]);
  const closedDoors = useMemo(() => doorsPath(scene, false), [scene]);
  const openDoors = useMemo(() => doorsPath(scene, true), [scene]);
  const pressRef = useRef<Press | null>(null);
  const previewRef = useRef<SVGLineElement>(null);

  /** Where a drawn wall's end goes: the end of a wall or door nearby, else (Ctrl) a grid corner. */
  const snapped = (point: Point, event: React.PointerEvent) =>
    nearestEnd(scene, point, SNAP_PX / displayScale) ??
    (grid && ctrlHeld(event) ? snapToCorner(point, grid) : point);

  const showPreview = (from: Point | null, to?: Point) => {
    const line = previewRef.current;
    if (!line) return;
    if (!from || !to) {
      line.setAttribute('visibility', 'hidden');
      return;
    }
    line.setAttribute('x1', String(from.x));
    line.setAttribute('y1', String(from.y));
    line.setAttribute('x2', String(to.x));
    line.setAttribute('y2', String(to.y));
    line.setAttribute('visibility', 'visible');
  };

  const handlePointerDown = (event: React.PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0 && event.button !== 2) return;
    const point = toMapPoint(event.clientX, event.clientY);
    if (!point) return;
    event.preventDefault();
    const from = { x: event.clientX, y: event.clientY };
    if (event.button === 2) {
      pressRef.current = { kind: 'right', pointerId: event.pointerId, from, at: point };
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    pressRef.current = { kind: 'left', pointerId: event.pointerId, from, start: point, drawing: false };
  };

  const handlePointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    const press = pressRef.current;
    if (press?.kind !== 'left' || press.pointerId !== event.pointerId) return;
    if (!press.drawing && !slipped(press.from, { x: event.clientX, y: event.clientY })) return;
    press.drawing = true;
    const point = toMapPoint(event.clientX, event.clientY);
    if (point) showPreview(snapped(press.start, event), snapped(point, event));
  };

  const handlePointerUp = (event: React.PointerEvent<SVGSVGElement>) => {
    const press = pressRef.current;
    if (!press || press.pointerId !== event.pointerId) return;
    pressRef.current = null;
    showPreview(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (event.type === 'pointercancel') return;
    const tolerance = HIT_PX / displayScale;
    if (press.kind === 'right') {
      // Moved: the stage panned the view instead
      if (event.button !== 2 || slipped(press.from, { x: event.clientX, y: event.clientY })) return;
      const door = doorAt(scene, press.at, tolerance);
      if (door) return edits.removeDoor(door.id);
      const wall = wallAt(scene, press.at, tolerance);
      if (wall) edits.removeWall(wall);
      return;
    }
    const point = toMapPoint(event.clientX, event.clientY);
    if (press.drawing) {
      if (point) edits.addWall(snapped(press.start, event), snapped(point, event));
      return;
    }
    const door = doorAt(scene, press.start, tolerance);
    if (door) edits.toggleDoor(door.id);
  };

  return (
    <svg
      aria-label={editing ? 'Walls' : undefined}
      aria-hidden={editing ? undefined : 'true'}
      data-scene-walls={scene.walls.length}
      data-scene-doors={scene.doors.length}
      className={`absolute inset-0 h-full w-full overflow-visible ${
        editing ? 'cursor-crosshair' : 'pointer-events-none'
      }`}
      viewBox={`0 0 ${media.w} ${media.h}`}
      preserveAspectRatio="none"
      onPointerDown={editing ? handlePointerDown : undefined}
      onPointerMove={editing ? handlePointerMove : undefined}
      onPointerUp={editing ? handlePointerUp : undefined}
      onPointerCancel={editing ? handlePointerUp : undefined}
      onContextMenu={(event) => event.preventDefault()}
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
        {editing && (
          <line
            ref={previewRef}
            visibility="hidden"
            stroke={WALL_COLOR}
            strokeWidth={2}
            strokeDasharray="6 4"
            vectorEffect="non-scaling-stroke"
            className="pointer-events-none"
          />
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
}

/** A button on each door's middle, laid out on the unturned stage surface. */
export const DoorHandles = memo(function DoorHandles({
  doors,
  media,
  orientation,
  displayScale,
  onToggle,
}: DoorHandlesProps) {
  if (doors.length === 0) return null;
  return (
    <div className="pointer-events-none absolute inset-0 z-20">
      {doors.map((door) => {
        const middle = { x: (door.a.x + door.b.x) / 2, y: (door.a.y + door.b.y) / 2 };
        const at = mapToOriented(middle, media, orientation);
        return (
          <button
            key={door.id}
            type="button"
            data-door={door.id}
            data-open={door.open}
            aria-label={door.open ? 'Close door' : 'Open door'}
            title={door.open ? 'Open door: click to close it' : 'Closed door: click to open it'}
            className="pointer-events-auto absolute h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 cursor-pointer rounded-full border-2 border-black/60 hover:scale-125"
            style={{
              left: at.x * displayScale,
              top: at.y * displayScale,
              backgroundColor: door.open ? OPEN_DOOR_COLOR : CLOSED_DOOR_COLOR,
            }}
            // Not a frame drag, a ping or a pan
            onPointerDown={(event) => {
              if (event.button === 0) event.stopPropagation();
            }}
            onClick={() => onToggle(door.id)}
          />
        );
      })}
    </div>
  );
});
