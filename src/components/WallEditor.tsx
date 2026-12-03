// The Walls tool: drawing, selecting, moving and removing walls, doors and
// lights on the map. Over the walls (SceneLines), in the DM window only.
//
//   Select  click a wall, door or light to select it; drag it to move it,
//           or drag one of its square handles to move that end (a wall's
//           corner or a door's end moves every wall and door that meets
//           there, so joins stay joined; a light's outer handle sets its
//           reach). Delete removes it, Esc lets go of it.
//   Wall    click point after point, or drag from one to the next: a chain
//           of walls. Each point snaps to the chain's first point (closing
//           it), to the end of a wall or door nearby, onto a wall (a T join),
//           or with Ctrl to a grid corner. Shift keeps it to 45° steps from
//           the last point, as in drawing programs (with Ctrl: whole squares
//           along), still joining a wall's end it meets. Right-click, Enter
//           or a double-click ends the chain; a click on its first point
//           closes it. Backspace or Ctrl+Z takes back its last point, Esc
//           drops it.
//   Room    drag a rectangle: four walls, joined. Its corners snap as a
//           chain's points do.
//   Door    drag along a wall: a closed door in it, the wall cut between
//           its ends (sceneEdits.addDoor). Its ends snap onto walls; Shift
//           keeps it to 45° steps, as a wall.
//   Window  as Door, but a window: it never opens, lets light through, and
//           stops the fog tools unless Settings lets the fog through.
//   Light   click to put down a light as the toolbar sets it (Ctrl: in the
//           middle of a square), or drag out from its middle to set its reach.
//   any     a light is picked up in every mode, unless a chain is being
//           drawn: a click on it selects it, a drag moves it, and the
//           selected light's square handle sets its reach.
//   any     right-click on a light, door or wall, with no chain being drawn,
//           removes it.
//
// The lights, with their reach, and what is selected are drawn here, so they
// show only in the Walls tool. Previews and the snap ring move directly in
// the DOM, without re-rendering; the chain's points are state, changed once
// per click. Keys are listened for only while a chain is drawn or something
// is selected. Mounted only while the Walls tool is on.

import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import type { MapGrid, MapScene, Point } from '../types/map';
import { slipped, type Size } from '../lib/geometry';
import { snapToCell, snapToCorner } from '../lib/grid';
import {
  constrainAngle,
  doorAt,
  isOneOf,
  lightAt,
  nearestEnd,
  nearestOnWall,
  roomCorners,
  touchingSegments,
  wallAt,
  type SceneSelection,
  type Skip,
} from '../lib/sceneEdits';
import type { LightStyle } from '../lib/sceneLights';
import { ctrlHeld, shortcutsPaused } from '../lib/platform';
import type { SceneEdits } from '../hooks/useScene';
import type { WallMode } from './MapStage';
import { CLOSED_DOOR_COLOR, WALL_COLOR, WINDOW_COLOR } from './SceneLayer';

/** How near (screen px) the mouse must be to a wall, door or light to hit it */
const HIT_PX = 8;
/** How near (screen px) a point snaps to a wall's end, onto a wall, or to the chain's start */
const SNAP_PX = 12;
/** Half the size (screen px) of a selected item's square handles, and how near hits one */
const HANDLE_PX = 5;
const SELECTED_COLOR = 'rgb(255 255 255)';

interface WallEditorProps {
  scene: MapScene;
  media: Size;
  grid: MapGrid | null;
  /** Screen px per map px */
  displayScale: number;
  mode: WallMode;
  /** False while Alt moves the player view: the mouse goes through, and a chain half drawn waits */
  active: boolean;
  selected: SceneSelection | null;
  /** How the Light mode's next light looks, and map px per foot to size it */
  lightStyle: LightStyle;
  pixelsPerFoot: number;
  /** Client coordinates → map natural pixels */
  toMapPoint: (clientX: number, clientY: number) => Point | null;
  edits: SceneEdits;
}

/** What a left press in the Select mode drags */
type Drag =
  | { kind: 'points'; targets: Point[]; anchor: Point; segments: number[][] }
  | { kind: 'light'; index: number; origin: Point }
  | { kind: 'reach'; index: number };

type Press =
  | {
      kind: 'left';
      pointerId: number;
      from: Point;
      start: Point;
      startsChain: boolean;
      drag: Drag | null;
    }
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

/**
 * Eight short rays round a light's middle, from `inner` to `outer` (map px):
 * a sun, so a light never looks like a door's round handle, whose amber is
 * close to a torch's orange.
 */
function raysPath(x: number, y: number, inner: number, outer: number): string {
  let d = '';
  for (let k = 0; k < 8; k++) {
    const cos = Math.cos((k * Math.PI) / 4);
    const sin = Math.sin((k * Math.PI) / 4);
    d += `M${x + cos * inner} ${y + sin * inner}L${x + cos * outer} ${y + sin * outer}`;
  }
  return d;
}

const pointsAttribute = (points: Point[]) => points.map((point) => `${point.x},${point.y}`).join(' ');

/** The square handles of what is selected: the points a drag can move on their own. */
function handlesOf(scene: MapScene, selected: SceneSelection | null): Point[] {
  if (!selected) return [];
  if (selected.kind === 'door') {
    const door = scene.doors.find((entry) => entry.id === selected.id);
    return door ? [door.a, door.b] : [];
  }
  if (selected.kind === 'light') {
    const light = scene.lights[selected.index];
    return light ? [{ x: light.x + light.range, y: light.y }] : [];
  }
  const line = scene.walls[selected.line];
  const i = selected.segment * 2;
  return line && i + 3 < line.length
    ? [
        { x: line[i], y: line[i + 1] },
        { x: line[i + 2], y: line[i + 3] },
      ]
    : [];
}

// Memoized: the DM window re-renders on every frame of a player frame drag
export const WallEditor = memo(function WallEditor({
  scene,
  media,
  grid,
  displayScale,
  mode,
  active,
  selected,
  lightStyle,
  pixelsPerFoot,
  toMapPoint,
  edits,
}: WallEditorProps) {
  const [chain, setChain] = useState<Point[] | null>(null);
  // Read by the key listener and the pointer handlers between renders
  const chainRef = useRef(chain);
  chainRef.current = chain;
  const pressRef = useRef<Press | null>(null);
  const bandRef = useRef<SVGLineElement>(null);
  const roomRef = useRef<SVGPolygonElement>(null);
  const doorRef = useRef<SVGLineElement>(null);
  const ringRef = useRef<SVGCircleElement>(null);
  const movingRef = useRef<SVGPathElement>(null);
  const lightRef = useRef<SVGCircleElement>(null);
  const tolerance = SNAP_PX / displayScale;
  const handles = handlesOf(scene, selected);
  // A window is drawn as a door is
  const doorMode = mode === 'door' || mode === 'window';

  /** The point a new wall or door goes from: the chain's last point, or where a door's drag started. */
  const anchor = (): Point | null => {
    const points = chainRef.current;
    if (mode === 'wall') return points ? points[points.length - 1] : null;
    const press = pressRef.current;
    return doorMode && press?.kind === 'left' ? press.start : null;
  };

  /**
   * Where a point goes: the chain's first point, the end of a wall or door,
   * a grid corner (Ctrl), a point on a wall, else where the mouse is. With
   * Shift, on a 45° line from the anchor, joining only the chain's first
   * point or a wall's end. `skip` passes over points being moved. `snapped`
   * says whether it moved to one of those, for the ring.
   */
  const snap = (mouse: Point, event: React.MouseEvent, skip?: Skip): { point: Point; snapped: boolean } => {
    const from = skip ? null : anchor();
    const straight = event.shiftKey && from !== null;
    const raw = straight ? constrainAngle(from, mouse, ctrlHeld(event) ? grid : null) : mouse;
    const first = chainRef.current?.[0];
    if (first && (chainRef.current?.length ?? 0) >= 3 && samePlace(raw, first, tolerance)) {
      return { point: first, snapped: true };
    }
    const end = nearestEnd(scene, raw, tolerance, skip);
    if (end) return { point: end, snapped: true };
    if (straight) return { point: raw, snapped: false };
    if (grid && ctrlHeld(event)) return { point: snapToCorner(raw, grid), snapped: true };
    const onWall = nearestOnWall(scene, raw, tolerance, skip);
    return onWall ? { point: onWall, snapped: true } : { point: raw, snapped: false };
  };

  const showRing = (at: Point | null) => {
    const ring = ringRef.current;
    if (!ring) return;
    if (!at) return hide(ring);
    ring.setAttribute('cx', String(at.x));
    ring.setAttribute('cy', String(at.y));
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

  /** The chain without its last point; without any when that was its only one. */
  const takeBack = useCallback(() => {
    const points = chainRef.current;
    const rest = points && points.length > 1 ? points.slice(0, -1) : null;
    chainRef.current = rest;
    setChain(rest);
    hide(bandRef.current);
  }, []);

  // Keys while a chain is drawn or something is selected, before the app's
  // own shortcuts (Esc would leave the tool, Enter load the selected map,
  // Ctrl+Z undo the last wall)
  const drawing = chain !== null;
  const hasSelection = selected !== null;
  useEffect(() => {
    if (!drawing && !hasSelection) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (shortcutsPaused(event.target)) return;
      const undoKey = (event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'z';
      if (chainRef.current) {
        if (event.key === 'Enter') finish(false);
        else if (event.key === 'Escape') {
          chainRef.current = null;
          setChain(null);
          hide(bandRef.current);
        } else if (event.key === 'Backspace' || event.key === 'Delete' || undoKey) takeBack();
        else return;
      } else if (event.key === 'Delete' || event.key === 'Backspace') edits.removeSelected();
      else if (event.key === 'Escape') edits.select(null);
      else return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [drawing, hasSelection, finish, takeBack, edits]);

  /**
   * A light a left press at `point` grabs, in any mode: the selected light's
   * reach handle, else the light under it (selected then). Null if neither.
   */
  const grabLight = (point: Point): Drag | null => {
    const handleTolerance = (HANDLE_PX + 3) / displayScale;
    if (selected?.kind === 'light' && handles.some((entry) => samePlace(point, entry, handleTolerance))) {
      return { kind: 'reach', index: selected.index };
    }
    const light = lightAt(scene, point, HIT_PX / displayScale);
    if (light === null) return null;
    edits.select({ kind: 'light', index: light });
    return { kind: 'light', index: light, origin: { x: scene.lights[light].x, y: scene.lights[light].y } };
  };

  /** What a left press at `point` grabs in the Select mode: a handle, a light, else whatever is under it. */
  const grab = (point: Point): Drag | null => {
    const lightDrag = grabLight(point);
    if (lightDrag) return lightDrag;
    const handleTolerance = (HANDLE_PX + 3) / displayScale;
    const handle = handles.find((entry) => samePlace(point, entry, handleTolerance));
    if (handle) return pointsDrag([handle], handle);
    const hitTolerance = HIT_PX / displayScale;
    const door = doorAt(scene, point, hitTolerance);
    if (door) {
      edits.select({ kind: 'door', id: door.id });
      return pointsDrag([door.a, door.b], point);
    }
    const wall = wallAt(scene, point, hitTolerance);
    if (wall) {
      edits.select({ kind: 'wall', ...wall });
      const line = scene.walls[wall.line];
      const i = wall.segment * 2;
      return pointsDrag(
        [
          { x: line[i], y: line[i + 1] },
          { x: line[i + 2], y: line[i + 3] },
        ],
        point,
      );
    }
    edits.select(null);
    return null;
  };

  const pointsDrag = (targets: Point[], anchorPoint: Point): Drag => ({
    kind: 'points',
    targets,
    anchor: anchorPoint,
    segments: touchingSegments(scene, targets),
  });

  /** How far a drag has moved what it holds: a single point snaps as a wall's end does, more keep their shape. */
  const dragDelta = (
    drag: Extract<Drag, { kind: 'points' }>,
    mouse: Point,
    event: React.MouseEvent,
  ): Point => {
    if (drag.targets.length === 1) {
      const target = drag.targets[0];
      const { point } = snap(mouse, event, isOneOf(drag.targets));
      return { x: point.x - target.x, y: point.y - target.y };
    }
    let dx = mouse.x - drag.anchor.x;
    let dy = mouse.y - drag.anchor.y;
    // Ctrl: the first end lands on a grid corner, the rest keep their place from it
    if (grid && ctrlHeld(event)) {
      const first = drag.targets[0];
      const corner = snapToCorner({ x: first.x + dx, y: first.y + dy }, grid);
      dx = corner.x - first.x;
      dy = corner.y - first.y;
    }
    return { x: dx, y: dy };
  };

  const showMoving = (segments: number[][], dx: number, dy: number) => {
    const path = movingRef.current;
    if (!path) return;
    const d = segments
      .map(([ax, ay, bx, by, ma, mb]) => `M${ax + ma * dx} ${ay + ma * dy}L${bx + mb * dx} ${by + mb * dy}`)
      .join('');
    path.setAttribute('d', d);
    path.setAttribute('visibility', 'visible');
  };

  const lightPoint = (point: Point, event: React.MouseEvent) =>
    grid && ctrlHeld(event) ? snapToCell(point, grid) : point;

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
    // A light is picked up in every mode (a click selects it, a drag moves it),
    // but not while a chain of walls is drawn: a click there adds a point
    const drag = mode === 'select' ? grab(raw) : chainRef.current ? null : grabLight(raw);
    if (mode === 'select' || drag) {
      pressRef.current = {
        kind: 'left',
        pointerId: event.pointerId,
        from,
        start: raw,
        startsChain: false,
        drag,
      };
      return;
    }
    const point = mode === 'light' ? lightPoint(raw, event) : snap(raw, event).point;
    const startsChain = mode === 'wall' && !chainRef.current;
    if (startsChain) {
      chainRef.current = [point];
      setChain([point]);
    }
    pressRef.current = {
      kind: 'left',
      pointerId: event.pointerId,
      from,
      start: point,
      startsChain,
      drag: null,
    };
  };

  const handlePointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    const raw = toMapPoint(event.clientX, event.clientY);
    if (!raw) return;
    const press = pressRef.current;
    const pressed =
      press?.kind === 'left' &&
      press.pointerId === event.pointerId &&
      slipped(press.from, { x: event.clientX, y: event.clientY });
    const held = press?.kind === 'left' && press.pointerId === event.pointerId ? press.drag : null;
    // Over a light (no button held, no chain drawn): the move cursor says it can be dragged
    if (!press) {
      const overLight = !chainRef.current && lightAt(scene, raw, HIT_PX / displayScale) !== null;
      event.currentTarget.style.cursor = overLight ? 'move' : '';
    }
    if (mode === 'select' || held) {
      const drag = pressed ? held : null;
      if (!drag) return;
      if (drag.kind === 'points') {
        const delta = dragDelta(drag, raw, event);
        showMoving(drag.segments, delta.x, delta.y);
      } else {
        const light = scene.lights[drag.index];
        const circle = lightRef.current;
        if (!light || !circle) return;
        const at = drag.kind === 'light' ? lightPoint(raw, event) : light;
        const reach = drag.kind === 'reach' ? Math.hypot(raw.x - light.x, raw.y - light.y) : light.range;
        circle.setAttribute('cx', String(at.x));
        circle.setAttribute('cy', String(at.y));
        circle.setAttribute('r', String(Math.max(1, reach)));
        circle.setAttribute('visibility', 'visible');
      }
      return;
    }
    if (mode === 'light') {
      if (!pressed) return;
      const circle = lightRef.current;
      circle?.setAttribute('cx', String(press.start.x));
      circle?.setAttribute('cy', String(press.start.y));
      circle?.setAttribute(
        'r',
        String(Math.max(1, Math.hypot(raw.x - press.start.x, raw.y - press.start.y))),
      );
      circle?.setAttribute('visibility', 'visible');
      return;
    }
    const { point, snapped } = snap(raw, event);
    showRing(snapped ? point : null);
    if (mode === 'wall') {
      const points = chainRef.current;
      if (points) showLine(bandRef.current, points[points.length - 1], point);
    } else if (pressed && mode === 'room') {
      roomRef.current?.setAttribute('points', pointsAttribute(roomCorners(press.start, point)));
      roomRef.current?.setAttribute('visibility', 'visible');
    } else if (pressed && doorMode) {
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
    hide(movingRef.current);
    hide(lightRef.current);
    if (event.type === 'pointercancel') return;
    const moved = slipped(press.from, { x: event.clientX, y: event.clientY });

    if (press.kind === 'right') {
      // Moved: the stage panned the view instead
      if (event.button !== 2 || moved) return;
      if (chainRef.current) return finish(false);
      const hitTolerance = HIT_PX / displayScale;
      const light = lightAt(scene, press.at, hitTolerance);
      if (light !== null) return edits.removeLight(light);
      const door = doorAt(scene, press.at, hitTolerance);
      if (door) return edits.removeDoor(door.id);
      const wall = wallAt(scene, press.at, hitTolerance);
      if (wall) edits.removeWall(wall);
      return;
    }

    const raw = toMapPoint(event.clientX, event.clientY) ?? press.start;
    if (mode === 'select' || press.drag) {
      const drag = press.drag;
      if (!drag || !moved) return;
      if (drag.kind === 'points') {
        const delta = dragDelta(drag, raw, event);
        edits.move(drag.targets, delta.x, delta.y);
      } else if (drag.kind === 'light') {
        const at = lightPoint(raw, event);
        edits.updateLight(drag.index, { x: at.x, y: at.y });
      } else {
        const light = scene.lights[drag.index];
        if (light)
          edits.updateLight(drag.index, { range: Math.max(1, Math.hypot(raw.x - light.x, raw.y - light.y)) });
      }
      return;
    }
    if (mode === 'light') {
      const range = moved
        ? Math.hypot(raw.x - press.start.x, raw.y - press.start.y)
        : lightStyle.rangeFt * pixelsPerFoot;
      edits.addLight({ ...press.start, range, color: lightStyle.color, intensity: lightStyle.intensity });
      return;
    }
    const point = snap(raw, event).point;
    if (mode === 'room') {
      if (moved) edits.addRoom(press.start, point);
      return;
    }
    if (doorMode) {
      if (moved) edits.addDoor(press.start, point, tolerance, mode === 'window');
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

  // The selected wall segment or door, drawn over the walls
  let selectedLine: [Point, Point] | null = null;
  if (selected?.kind !== 'light' && handles.length === 2) selectedLine = [handles[0], handles[1]];
  const selectedLight = selected?.kind === 'light' ? selected.index : null;
  const dot = 6 / displayScale;
  const lightDot = 4.5 / displayScale;
  const handleSize = (HANDLE_PX * 2) / displayScale;

  return (
    <svg
      aria-label="Walls"
      data-wall-mode={mode}
      className={`absolute inset-0 h-full w-full overflow-visible ${active ? 'cursor-crosshair' : 'pointer-events-none'}`}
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
        {/* The lights: their reach dashed, their middle a small sun in their colour */}
        {scene.lights.map((light, index) => {
          const rays = raysPath(light.x, light.y, 7.5 / displayScale, 12 / displayScale);
          const outline = index === selectedLight ? SELECTED_COLOR : 'rgb(0 0 0 / 0.7)';
          return (
            <g key={index} data-light={index}>
              <circle
                cx={light.x}
                cy={light.y}
                r={light.range}
                stroke={light.color}
                strokeOpacity={index === selectedLight ? 1 : 0.6}
                strokeWidth={index === selectedLight ? 2 : 1.5}
                strokeDasharray="6 5"
                vectorEffect="non-scaling-stroke"
              />
              <path d={rays} stroke={outline} strokeWidth={4.5} vectorEffect="non-scaling-stroke" />
              <path d={rays} stroke={light.color} strokeWidth={2} vectorEffect="non-scaling-stroke" />
              <circle
                cx={light.x}
                cy={light.y}
                r={lightDot}
                fill={light.color}
                stroke={outline}
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
              />
            </g>
          );
        })}
        {selectedLine && (
          <line
            data-selected={selected?.kind}
            x1={selectedLine[0].x}
            y1={selectedLine[0].y}
            x2={selectedLine[1].x}
            y2={selectedLine[1].y}
            stroke={SELECTED_COLOR}
            strokeOpacity={0.6}
            strokeWidth={7}
            vectorEffect="non-scaling-stroke"
          />
        )}
        {handles.map((handle, index) => (
          <rect
            key={index}
            x={handle.x - handleSize / 2}
            y={handle.y - handleSize / 2}
            width={handleSize}
            height={handleSize}
            fill={SELECTED_COLOR}
            stroke="rgb(0 0 0 / 0.8)"
            strokeWidth={1.5}
            vectorEffect="non-scaling-stroke"
          />
        ))}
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
          stroke={mode === 'window' ? WINDOW_COLOR : CLOSED_DOOR_COLOR}
          strokeWidth={4}
          strokeDasharray="6 4"
          vectorEffect="non-scaling-stroke"
        />
        <path
          ref={movingRef}
          visibility="hidden"
          stroke={SELECTED_COLOR}
          strokeWidth={2}
          strokeDasharray="6 4"
          vectorEffect="non-scaling-stroke"
        />
        <circle
          ref={lightRef}
          visibility="hidden"
          stroke={lightStyle.color}
          strokeWidth={2}
          strokeDasharray="6 4"
          vectorEffect="non-scaling-stroke"
        />
        <circle
          ref={ringRef}
          visibility="hidden"
          r={dot}
          stroke="white"
          strokeWidth={2}
          vectorEffect="non-scaling-stroke"
        />
      </g>
    </svg>
  );
});
