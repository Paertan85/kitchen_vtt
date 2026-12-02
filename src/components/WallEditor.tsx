// The Walls tool: drawing walls, rooms and doors on the map, and removing
// them. Over the walls (SceneLines), in the DM window only.
//
//   Wall   click point after point, or drag from one to the next: a chain of
//          walls. Each point snaps to the chain's first point (closing it),
//          to the end of a wall or door nearby, onto a wall (a T join), or
//          with Ctrl to a grid corner. Shift keeps it to 45° steps from the
//          last point, as in drawing programs (with Ctrl: whole squares
//          along), still joining a wall's end it meets. Right-click, Enter or a double-click
//          ends the chain; a click on its first point closes it. Backspace
//          takes back its last point, Esc drops it.
//   Room   drag a rectangle: four walls, joined. Its corners snap as a
//          chain's points do.
//   Door   drag across a wall: a closed door in it, the wall cut between
//          its ends (sceneEdits.addDoor). Its ends snap onto walls; Shift
//          keeps it to 45° steps, as a wall.
//   any    right-click on a wall or door, with no chain being drawn, removes it.
//
// Where the next point would snap shows as a ring while the mouse moves. The
// previews move directly in the DOM, without re-rendering; the chain's points
// are state, changed once per click. Keys are listened for only while a chain
// is drawn. Mounted only while the Walls tool is on.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { MapGrid, MapScene, Point } from '../types/map';
import { slipped, type Size } from '../lib/geometry';
import { snapToCorner } from '../lib/grid';
import { constrainAngle, doorAt, nearestEnd, nearestOnWall, roomCorners, wallAt } from '../lib/sceneEdits';
import { ctrlHeld, shortcutsPaused } from '../lib/platform';
import type { SceneEdits } from '../hooks/useScene';
import type { WallMode } from './MapStage';
import { CLOSED_DOOR_COLOR, WALL_COLOR } from './SceneLayer';

/** How near (screen px) the mouse must be to a wall or door to remove it */
const HIT_PX = 8;
/** How near (screen px) a point snaps to a wall's end, onto a wall, or to the chain's start */
const SNAP_PX = 12;

interface WallEditorProps {
  scene: MapScene;
  media: Size;
  grid: MapGrid | null;
  /** Screen px per map px */
  displayScale: number;
  mode: WallMode;
  /** Client coordinates → map natural pixels */
  toMapPoint: (clientX: number, clientY: number) => Point | null;
  edits: SceneEdits;
}

type Press =
  | { kind: 'left'; pointerId: number; from: Point; start: Point; startsChain: boolean }
  | { kind: 'right'; from: Point; at: Point };

const samePlace = (a: Point, b: Point, tolerance: number) => Math.hypot(a.x - b.x, a.y - b.y) <= tolerance;

const hide = (element: SVGElement | null) => element?.setAttribute('visibility', 'hidden');

function showLine(element: SVGLineElement | null, a: Point, b: Point) {
  if (!element) return;
  element.setAttribute('x1', String(a.x));
  element.setAttribute('y1', String(a.y));
  element.setAttribute('x2', String(b.x));
  element.setAttribute('y2', String(b.y));
  element.setAttribute('visibility', 'visible');
}

const pointsAttribute = (points: Point[]) => points.map((point) => `${point.x},${point.y}`).join(' ');

export function WallEditor({ scene, media, grid, displayScale, mode, toMapPoint, edits }: WallEditorProps) {
  const [chain, setChain] = useState<Point[] | null>(null);
  // Read by the key listener and the pointer handlers between renders
  const chainRef = useRef(chain);
  chainRef.current = chain;
  const pressRef = useRef<Press | null>(null);
  const bandRef = useRef<SVGLineElement>(null);
  const roomRef = useRef<SVGPolygonElement>(null);
  const doorRef = useRef<SVGLineElement>(null);
  const ringRef = useRef<SVGCircleElement>(null);
  const tolerance = SNAP_PX / displayScale;

  /** The point a new wall or door goes from: the chain's last point, or where a door's drag started. */
  const anchor = (): Point | null => {
    const points = chainRef.current;
    if (mode === 'wall') return points ? points[points.length - 1] : null;
    const press = pressRef.current;
    return mode === 'door' && press?.kind === 'left' ? press.start : null;
  };

  /**
   * Where a point goes: the chain's first point, the end of a wall or door,
   * a grid corner (Ctrl), a point on a wall, else where the mouse is. With
   * Shift, on a 45° line from the anchor, joining only the chain's first
   * point or a wall's end. `snapped` says whether it moved to one of those, for the ring.
   */
  const snap = (mouse: Point, event: React.MouseEvent): { point: Point; snapped: boolean } => {
    const from = anchor();
    const straight = event.shiftKey && from !== null;
    const raw = straight ? constrainAngle(from, mouse, ctrlHeld(event) ? grid : null) : mouse;
    const first = chainRef.current?.[0];
    if (first && (chainRef.current?.length ?? 0) >= 3 && samePlace(raw, first, tolerance)) {
      return { point: first, snapped: true };
    }
    const end = nearestEnd(scene, raw, tolerance);
    if (end) return { point: end, snapped: true };
    if (straight) return { point: raw, snapped: false };
    if (grid && ctrlHeld(event)) return { point: snapToCorner(raw, grid), snapped: true };
    const onWall = nearestOnWall(scene, raw, tolerance);
    return onWall ? { point: onWall, snapped: true } : { point: raw, snapped: false };
  };

  const showRing = (at: Point | null) => {
    const ring = ringRef.current;
    if (!ring) return;
    if (!at) return hide(ring);
    ring.setAttribute('cx', String(at.x));
    ring.setAttribute('cy', String(at.y));
    ring.setAttribute('r', String(6 / displayScale));
    ring.setAttribute('visibility', 'visible');
  };

  /** The chain becomes a wall (closed: back to its first point); fewer than two points drop. */
  const finish = useCallback(
    (closed: boolean) => {
      const points = chainRef.current;
      chainRef.current = null;
      setChain(null);
      hide(bandRef.current);
      if (points && points.length >= 2) edits.addWall(points, closed && points.length >= 3);
    },
    [edits],
  );

  // Enter, Backspace and Esc while a chain is drawn, before the app's own
  // shortcuts (Esc would leave the tool, Enter load the selected map)
  const drawing = chain !== null;
  useEffect(() => {
    if (!drawing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (shortcutsPaused(event.target)) return;
      if (event.key === 'Enter') finish(false);
      else if (event.key === 'Escape') {
        chainRef.current = null;
        setChain(null);
        hide(bandRef.current);
      } else if (event.key === 'Backspace' || event.key === 'Delete') {
        const points = chainRef.current;
        const rest = points && points.length > 1 ? points.slice(0, -1) : null;
        chainRef.current = rest;
        setChain(rest);
        if (!rest) hide(bandRef.current);
      } else return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [drawing, finish]);

  const handlePointerDown = (event: React.PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0 && event.button !== 2) return;
    const raw = toMapPoint(event.clientX, event.clientY);
    if (!raw) return;
    event.preventDefault();
    const from = { x: event.clientX, y: event.clientY };
    if (event.button === 2) {
      pressRef.current = { kind: 'right', from, at: raw };
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    const { point } = snap(raw, event);
    const startsChain = mode === 'wall' && !chainRef.current;
    if (startsChain) {
      chainRef.current = [point];
      setChain([point]);
    }
    pressRef.current = { kind: 'left', pointerId: event.pointerId, from, start: point, startsChain };
  };

  const handlePointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    const raw = toMapPoint(event.clientX, event.clientY);
    if (!raw) return;
    const { point, snapped } = snap(raw, event);
    showRing(snapped ? point : null);
    const press = pressRef.current;
    const pressed =
      press?.kind === 'left' &&
      press.pointerId === event.pointerId &&
      slipped(press.from, { x: event.clientX, y: event.clientY });
    if (mode === 'wall') {
      const points = chainRef.current;
      if (points) showLine(bandRef.current, points[points.length - 1], point);
    } else if (pressed && mode === 'room') {
      roomRef.current?.setAttribute('points', pointsAttribute(roomCorners(press.start, point)));
      roomRef.current?.setAttribute('visibility', 'visible');
    } else if (pressed && mode === 'door') {
      showLine(doorRef.current, press.start, point);
    }
  };

  const handlePointerUp = (event: React.PointerEvent<SVGSVGElement>) => {
    const press = pressRef.current;
    pressRef.current = null;
    if (!press) return;
    if (press.kind === 'left') {
      if (press.pointerId !== event.pointerId) return;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    }
    hide(roomRef.current);
    hide(doorRef.current);
    if (event.type === 'pointercancel') return;
    const moved = slipped(press.from, { x: event.clientX, y: event.clientY });

    if (press.kind === 'right') {
      // Moved: the stage panned the view instead
      if (event.button !== 2 || moved) return;
      if (chainRef.current) return finish(false);
      const hitTolerance = HIT_PX / displayScale;
      const door = doorAt(scene, press.at, hitTolerance);
      if (door) return edits.removeDoor(door.id);
      const wall = wallAt(scene, press.at, hitTolerance);
      if (wall) edits.removeWall(wall);
      return;
    }

    const raw = toMapPoint(event.clientX, event.clientY);
    const point = raw ? snap(raw, event).point : press.start;
    if (mode === 'room') {
      if (moved) edits.addWall(roomCorners(press.start, point), true);
      return;
    }
    if (mode === 'door') {
      if (moved) edits.addDoor(press.start, point, tolerance);
      return;
    }
    // A chain: a click that started it is its first point; a drag that
    // started it adds where it ended. Later, each click adds a point; one on
    // the last point again (a double-click) ends the chain, one on the first closes it.
    const points = chainRef.current;
    if (!points || (press.startsChain && !moved)) return;
    const last = points[points.length - 1];
    if (samePlace(point, last, tolerance / 2)) return finish(false);
    if (points.length >= 3 && point === points[0]) return finish(true);
    const next = [...points, point];
    chainRef.current = next;
    setChain(next);
    showLine(bandRef.current, point, point);
  };

  return (
    <svg
      aria-label="Walls"
      className="absolute inset-0 h-full w-full cursor-crosshair overflow-visible"
      viewBox={`0 0 ${media.w} ${media.h}`}
      preserveAspectRatio="none"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onPointerLeave={() => showRing(null)}
      onContextMenu={(event) => event.preventDefault()}
    >
      <g fill="none" strokeLinecap="round" strokeLinejoin="round" className="pointer-events-none">
        {chain && chain.length >= 2 && (
          <polyline
            data-wall-chain={chain.length}
            points={pointsAttribute(chain)}
            stroke={WALL_COLOR}
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
          />
        )}
        <line
          ref={bandRef}
          visibility="hidden"
          stroke={WALL_COLOR}
          strokeWidth={2}
          strokeDasharray="6 4"
          vectorEffect="non-scaling-stroke"
        />
        <polygon
          ref={roomRef}
          visibility="hidden"
          stroke={WALL_COLOR}
          strokeWidth={2}
          strokeDasharray="6 4"
          vectorEffect="non-scaling-stroke"
        />
        <line
          ref={doorRef}
          visibility="hidden"
          stroke={CLOSED_DOOR_COLOR}
          strokeWidth={4}
          strokeDasharray="6 4"
          vectorEffect="non-scaling-stroke"
        />
        <circle
          ref={ringRef}
          visibility="hidden"
          stroke="white"
          strokeWidth={2}
          vectorEffect="non-scaling-stroke"
        />
      </g>
    </svg>
  );
}
