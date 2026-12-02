// Editing a map's walls and doors (see scene.ts): finding the wall or door
// under the mouse, drawing walls (a chain point by point, or a room's four),
// putting a door in a wall, and removing a stray wall segment or door.
//
// Pure functions with no DOM access. All coordinates are map natural pixels,
// unrotated; tolerances are in map pixels too (the caller turns screen pixels
// into map pixels with the DM view's scale).

import type { MapGrid, MapScene, Point, SceneDoor } from '../types/map';
import { MAX_DOORS, MAX_WALL_POINTS, newDoorId } from './scene';

/** A wall segment: the `segment`-th one of wall `line` (from point `segment` to the next). */
export interface WallHit {
  line: number;
  segment: number;
}

/** The distance from `p` to the segment from (ax, ay) to (bx, by). */
export function segmentDistance(p: Point, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const length2 = dx * dx + dy * dy;
  const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.y - ay) * dy) / length2));
  return Math.hypot(p.x - (ax + t * dx), p.y - (ay + t * dy));
}

/** The wall segment nearest `point`, if one is within `tolerance`. */
export function wallAt(scene: MapScene, point: Point, tolerance: number): WallHit | null {
  let best: WallHit | null = null;
  let bestDistance = tolerance;
  scene.walls.forEach((line, lineIndex) => {
    for (let i = 0; i + 3 < line.length; i += 2) {
      const distance = segmentDistance(point, line[i], line[i + 1], line[i + 2], line[i + 3]);
      if (distance <= bestDistance) {
        bestDistance = distance;
        best = { line: lineIndex, segment: i / 2 };
      }
    }
  });
  return best;
}

/** The door nearest `point`, if one is within `tolerance` of it. */
export function doorAt(scene: MapScene, point: Point, tolerance: number): SceneDoor | null {
  let best: SceneDoor | null = null;
  let bestDistance = tolerance;
  for (const door of scene.doors) {
    const distance = segmentDistance(point, door.a.x, door.a.y, door.b.x, door.b.y);
    if (distance <= bestDistance) {
      bestDistance = distance;
      best = door;
    }
  }
  return best;
}

/** How many wall points the scene has, against MAX_WALL_POINTS. */
export const wallPointCount = (scene: MapScene) =>
  scene.walls.reduce((count, line) => count + line.length / 2, 0);

/**
 * Without one wall segment. A wall it was in the middle of becomes two; a
 * piece left with a single point goes.
 */
export function removeWallSegment(scene: MapScene, hit: WallHit): MapScene {
  const line = scene.walls[hit.line];
  if (!line || hit.segment < 0 || hit.segment * 2 + 3 >= line.length) return scene;
  const before = line.slice(0, hit.segment * 2 + 2);
  const after = line.slice(hit.segment * 2 + 2);
  const pieces = [before, after].filter((piece) => piece.length >= 4);
  return {
    ...scene,
    walls: [...scene.walls.slice(0, hit.line), ...pieces, ...scene.walls.slice(hit.line + 1)],
  };
}

const round = (value: number) => Math.round(value * 10) / 10;

/**
 * With a new wall through `points` (a chain drawn point by point, or a room's
 * corners); `closed` joins its last point back to its first. A point repeating
 * the one before is skipped. Unchanged when it has no length or the walls are full.
 */
export function addWallLine(scene: MapScene, points: Point[], closed = false): MapScene {
  const line: number[] = [];
  for (const point of points) {
    const x = round(point.x);
    const y = round(point.y);
    if (line.length >= 2 && line[line.length - 2] === x && line[line.length - 1] === y) continue;
    line.push(x, y);
  }
  if (closed && line.length >= 6) line.push(line[0], line[1]);
  if (line.length < 4) return scene;
  if (wallPointCount(scene) + line.length / 2 > MAX_WALL_POINTS) return scene;
  return { ...scene, walls: [...scene.walls, line] };
}

/** With a new wall from `a` to `b`. */
export const addWall = (scene: MapScene, a: Point, b: Point): MapScene => addWallLine(scene, [a, b]);

/** The eight directions Shift keeps a wall to, starting east and turning clockwise (y grows down) */
const DIRECTIONS = [
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
  [0, -1],
  [1, -1],
];

/**
 * `point` moved onto the nearest of the eight lines from `from` at 45° steps,
 * as Shift does in drawing programs. With `grid`, it goes a whole number of
 * squares along (a diagonal: squares across), so from a grid corner it lands
 * on one.
 */
export function constrainAngle(from: Point, point: Point, grid: MapGrid | null): Point {
  const dx = point.x - from.x;
  const dy = point.y - from.y;
  const octant = Math.round(Math.atan2(dy, dx) / (Math.PI / 4));
  const [ux, uy] = DIRECTIONS[(octant + 8) % 8];
  let steps = (dx * ux + dy * uy) / (ux * ux + uy * uy);
  if (grid) steps = Math.round(steps / grid.cell) * grid.cell;
  return { x: from.x + steps * ux, y: from.y + steps * uy };
}

/** A room's walls: the rectangle with opposite corners `a` and `b`, as a closed chain. */
export const roomCorners = (a: Point, b: Point): Point[] => [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }];

/** Where on the segment from (ax, ay) to (bx, by) `p` is: 0 at its start, 1 at its end. */
function along(p: Point, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const length2 = dx * dx + dy * dy;
  return length2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.y - ay) * dy) / length2));
}

/**
 * The point on a wall nearest `point`, if one is within `tolerance`: a wall
 * drawn to it meets the wall there (a T), and a door put there sits in it.
 */
export function nearestOnWall(scene: MapScene, point: Point, tolerance: number): Point | null {
  const hit = wallAt(scene, point, tolerance);
  if (!hit) return null;
  const line = scene.walls[hit.line];
  const i = hit.segment * 2;
  const t = along(point, line[i], line[i + 1], line[i + 2], line[i + 3]);
  return { x: line[i] + t * (line[i + 2] - line[i]), y: line[i + 1] + t * (line[i + 3] - line[i + 1]) };
}

/**
 * With a new closed door from `a` to `b`. A door whose both ends are within
 * `tolerance` of the same wall segment sits in that wall: its ends move onto
 * the wall, and the wall is cut between them, so the door alone closes the
 * gap. Unchanged when it has no length or the doors are full.
 */
export function addDoor(scene: MapScene, a: Point, b: Point, tolerance: number): MapScene {
  if (scene.doors.length >= MAX_DOORS) return scene;
  let walls = scene.walls;
  let ends = [a, b];
  const hit = wallAt(scene, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, tolerance);
  const line = hit && scene.walls[hit.line];
  if (hit && line) {
    const i = hit.segment * 2;
    const [ax, ay, bx, by] = [line[i], line[i + 1], line[i + 2], line[i + 3]];
    const inWall =
      segmentDistance(a, ax, ay, bx, by) <= tolerance && segmentDistance(b, ax, ay, bx, by) <= tolerance;
    if (inWall) {
      const [t1, t2] = [along(a, ax, ay, bx, by), along(b, ax, ay, bx, by)].sort((p, q) => p - q);
      const at = (t: number) => [round(ax + t * (bx - ax)), round(ay + t * (by - ay))];
      const [x1, y1] = at(t1);
      const [x2, y2] = at(t2);
      ends = [
        { x: x1, y: y1 },
        { x: x2, y: y2 },
      ];
      // The wall up to the door, and on from it; a piece of no length goes
      const before = [...line.slice(0, i + 2), x1, y1];
      const after = [x2, y2, ...line.slice(i + 2)];
      const pieces = [before, after].map(dropRepeats).filter((piece) => piece.length >= 4);
      walls = [...scene.walls.slice(0, hit.line), ...pieces, ...scene.walls.slice(hit.line + 1)];
    }
  }
  const [from, to] = ends;
  if (Math.hypot(to.x - from.x, to.y - from.y) < 1) return scene;
  const door: SceneDoor = {
    id: newDoorId(),
    a: { x: round(from.x), y: round(from.y) },
    b: { x: round(to.x), y: round(to.y) },
    open: false,
  };
  return { ...scene, walls, doors: [...scene.doors, door] };
}

/** A wall's points without one repeating the point before it. */
function dropRepeats(line: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < line.length; i += 2) {
    if (out.length >= 2 && out[out.length - 2] === line[i] && out[out.length - 1] === line[i + 1]) continue;
    out.push(line[i], line[i + 1]);
  }
  return out;
}

export const removeDoor = (scene: MapScene, id: string): MapScene => ({
  ...scene,
  doors: scene.doors.filter((door) => door.id !== id),
});

/**
 * The end of a wall or door nearest `point` within `tolerance`, so a wall
 * drawn across a gap meets the walls on both sides exactly; null if none.
 */
export function nearestEnd(scene: MapScene, point: Point, tolerance: number): Point | null {
  let best: Point | null = null;
  let bestDistance = tolerance;
  const consider = (x: number, y: number) => {
    const distance = Math.hypot(point.x - x, point.y - y);
    if (distance <= bestDistance) {
      bestDistance = distance;
      best = { x, y };
    }
  };
  for (const line of scene.walls) {
    for (let i = 0; i + 1 < line.length; i += 2) consider(line[i], line[i + 1]);
  }
  for (const door of scene.doors) {
    consider(door.a.x, door.a.y);
    consider(door.b.x, door.b.y);
  }
  return best;
}

/** One SVG path for all the walls: `M x y L x y …` per wall. */
export function wallsPath(scene: MapScene): string {
  const parts: string[] = [];
  for (const line of scene.walls) {
    parts.push(`M${line[0]} ${line[1]}`);
    for (let i = 2; i + 1 < line.length; i += 2) parts.push(`L${line[i]} ${line[i + 1]}`);
  }
  return parts.join('');
}

/** One SVG path for the doors that are open (`open`) or closed. */
export const doorsPath = (scene: MapScene, open: boolean): string =>
  scene.doors
    .filter((door) => door.open === open)
    .map((door) => `M${door.a.x} ${door.a.y}L${door.b.x} ${door.b.y}`)
    .join('');
