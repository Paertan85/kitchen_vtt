// Editing a map's walls, doors and lights (see scene.ts): finding what is
// under the mouse, drawing walls (a chain point by point, or a room's four),
// putting a door or window in a wall (a window is a door marked `window`,
// so it is found, moved and removed as a door is), moving points (and every wall end and door end
// on them, so joins stay joined), lights and the darkness, and removing a
// stray wall segment, door or light.
//
// Pure functions with no DOM access. All coordinates are map natural pixels,
// unrotated; tolerances are in map pixels too (the caller turns screen pixels
// into map pixels with the GM view's scale). A wall line an edit doesn't
// touch is kept as the same array, so its bounding box (kept per line, for
// the searches the mouse runs on every move) is worked out once.

import type { MapGrid, MapScene, Point, SceneDoor, SceneLight } from '../types/map';
import { placeOffWalls } from './lighting';
import { blockingSegments, MAX_DOORS, MAX_LIGHTS, MAX_WALL_POINTS, newDoorId } from './scene';

/** A wall segment: the `segment`-th one of wall `line` (from point `segment` to the next). */
export interface WallHit {
  line: number;
  segment: number;
}

/** What the Walls tool has selected: a wall segment, a door, or a light (by its place in the list). */
export type SceneSelection =
  ({ kind: 'wall' } & WallHit) | { kind: 'door'; id: string } | { kind: 'light'; index: number };

/** Points that are being moved, so a search for something to snap to passes over them. */
export type Skip = (x: number, y: number) => boolean;

const round = (value: number) => Math.round(value * 10) / 10;

/** How near two points must be to count as one (a join): well under the tenth points are rounded to. */
const SAME = 0.05;
const samePoint = (ax: number, ay: number, bx: number, by: number) =>
  Math.abs(ax - bx) <= SAME && Math.abs(ay - by) <= SAME;

/** The distance from `p` to the segment from (ax, ay) to (bx, by). */
export function segmentDistance(p: Point, ax: number, ay: number, bx: number, by: number): number {
  const t = along(p, ax, ay, bx, by);
  return Math.hypot(p.x - (ax + t * (bx - ax)), p.y - (ay + t * (by - ay)));
}

/** Where on the segment from (ax, ay) to (bx, by) `p` is: 0 at its start, 1 at its end. */
function along(p: Point, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const length2 = dx * dx + dy * dy;
  return length2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.y - ay) * dy) / length2));
}

/** Each wall line's bounding box (min x, min y, max x, max y), kept while the line is unchanged */
const boxes = new WeakMap<number[], [number, number, number, number]>();

function lineBox(line: number[]): [number, number, number, number] {
  let box = boxes.get(line);
  if (!box) {
    box = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0; i + 1 < line.length; i += 2) {
      box[0] = Math.min(box[0], line[i]);
      box[1] = Math.min(box[1], line[i + 1]);
      box[2] = Math.max(box[2], line[i]);
      box[3] = Math.max(box[3], line[i + 1]);
    }
    boxes.set(line, box);
  }
  return box;
}

/**
 * The rectangle (map px) holding the map, `width` × `height`, and everything
 * in its scene: an exported torch hung on an outer wall, or a light dragged
 * off the map, can lie past the image's edge, and the Walls tool still has to
 * take a click on it.
 */
export function sceneExtent(scene: MapScene, width: number, height: number) {
  let x0 = 0;
  let y0 = 0;
  let x1 = width;
  let y1 = height;
  const take = (x: number, y: number) => {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  };
  for (const line of scene.walls) {
    const box = lineBox(line);
    take(box[0], box[1]);
    take(box[2], box[3]);
  }
  for (const door of scene.doors) {
    take(door.a.x, door.a.y);
    take(door.b.x, door.b.y);
  }
  for (const light of scene.lights) take(light.x, light.y);
  return { x0, y0, x1, y1 };
}

/** Whether `point` is within `tolerance` of `line`'s bounding box: if not, nothing on it is near. */
function nearLine(line: number[], point: Point, tolerance: number): boolean {
  const box = lineBox(line);
  return (
    point.x >= box[0] - tolerance &&
    point.x <= box[2] + tolerance &&
    point.y >= box[1] - tolerance &&
    point.y <= box[3] + tolerance
  );
}

/**
 * The wall segment nearest `point`, if one is within `tolerance`. With
 * `skip`, a segment with an end being moved is passed over.
 */
export function wallAt(scene: MapScene, point: Point, tolerance: number, skip?: Skip): WallHit | null {
  let best: WallHit | null = null;
  let bestDistance = tolerance;
  scene.walls.forEach((line, lineIndex) => {
    if (!nearLine(line, point, tolerance)) return;
    for (let i = 0; i + 3 < line.length; i += 2) {
      if (skip && (skip(line[i], line[i + 1]) || skip(line[i + 2], line[i + 3]))) continue;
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

/** The light whose middle is nearest `point`, if one is within `tolerance`: its place in the list. */
export function lightAt(scene: MapScene, point: Point, tolerance: number): number | null {
  let best: number | null = null;
  let bestDistance = tolerance;
  scene.lights.forEach((light, index) => {
    const distance = Math.hypot(point.x - light.x, point.y - light.y);
    if (distance <= bestDistance) {
      bestDistance = distance;
      best = index;
    }
  });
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

/**
 * With a new wall through `points` (a chain drawn point by point, or a room's
 * corners); `closed` joins its last point back to its first, unless it ends
 * there already. A point repeating the one before is skipped. Unchanged when
 * it has no length or the walls are full.
 */
export function addWallLine(scene: MapScene, points: Point[], closed = false): MapScene {
  const line: number[] = [];
  for (const point of points) {
    const x = round(point.x);
    const y = round(point.y);
    if (line.length >= 2 && line[line.length - 2] === x && line[line.length - 1] === y) continue;
    line.push(x, y);
  }
  const endsAtStart =
    line.length >= 4 && line[0] === line[line.length - 2] && line[1] === line[line.length - 1];
  if (closed && line.length >= 6 && !endsAtStart) line.push(line[0], line[1]);
  if (line.length < 4) return scene;
  if (wallPointCount(scene) + line.length / 2 > MAX_WALL_POINTS) return scene;
  return { ...scene, walls: [...scene.walls, line] };
}

/** With a new wall from `a` to `b`. */
export const addWall = (scene: MapScene, a: Point, b: Point): MapScene => addWallLine(scene, [a, b]);

/** A room's walls: the rectangle with opposite corners `a` and `b`, as a closed chain. */
export const roomCorners = (a: Point, b: Point): Point[] => [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }];

/** With a room's four walls; unchanged when the rectangle is flat (less than a pixel either way). */
export const addRoom = (scene: MapScene, a: Point, b: Point): MapScene =>
  Math.abs(b.x - a.x) < 1 || Math.abs(b.y - a.y) < 1 ? scene : addWallLine(scene, roomCorners(a, b), true);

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

/**
 * The point on a wall nearest `point`, if one is within `tolerance`: a wall
 * drawn to it meets the wall there (a T), and a door put there sits in it.
 */
export function nearestOnWall(scene: MapScene, point: Point, tolerance: number, skip?: Skip): Point | null {
  const hit = wallAt(scene, point, tolerance, skip);
  if (!hit) return null;
  const line = scene.walls[hit.line];
  const i = hit.segment * 2;
  const t = along(point, line[i], line[i + 1], line[i + 2], line[i + 3]);
  return { x: line[i] + t * (line[i + 2] - line[i]), y: line[i + 1] + t * (line[i + 3] - line[i + 1]) };
}

/** Where `p` falls on `line`: its nearest segment, how far along that segment, and how far off the line. */
function nearestOnLine(line: number[], p: Point) {
  let best = { segment: -1, t: 0, distance: Infinity };
  for (let i = 0; i + 3 < line.length; i += 2) {
    const distance = segmentDistance(p, line[i], line[i + 1], line[i + 2], line[i + 3]);
    if (distance < best.distance) {
      best = { segment: i / 2, t: along(p, line[i], line[i + 1], line[i + 2], line[i + 3]), distance };
    }
  }
  return best;
}

/**
 * `line` cut for a door from `a` to `b` along it: the wall pieces left either
 * side of the door, and the door's ends moved onto the wall. The door may
 * cross bends in the wall (a straight wall drawn in several pieces, a curved
 * cave wall), as long as every point between its ends is within `tolerance`
 * of it; on a closed wall, it may cross where the wall starts. Null when the
 * door doesn't lie along this wall. `off` is how far from it the door was drawn.
 */
function cutLine(line: number[], a: Point, b: Point, tolerance: number) {
  const hitA = nearestOnLine(line, a);
  const hitB = nearestOnLine(line, b);
  if (hitA.distance > tolerance || hitB.distance > tolerance) return null;
  const [first, second] =
    hitA.segment < hitB.segment || (hitA.segment === hitB.segment && hitA.t <= hitB.t)
      ? [hitA, hitB]
      : [hitB, hitA];
  const onLine = ({ segment, t }: { segment: number; t: number }) => {
    const i = segment * 2;
    return [
      round(line[i] + t * (line[i + 2] - line[i])),
      round(line[i + 1] + t * (line[i + 3] - line[i + 1])),
    ];
  };
  const [x1, y1] = onLine(first);
  const [x2, y2] = onLine(second);
  const points = line.length / 2;
  const byDoor = (index: number) =>
    segmentDistance({ x: line[index * 2], y: line[index * 2 + 1] }, x1, y1, x2, y2) <= tolerance;
  const range = (from: number, to: number) =>
    Array.from({ length: Math.max(0, to - from + 1) }, (_, k) => from + k);
  const ends = { a: { x: x1, y: y1 }, b: { x: x2, y: y2 }, off: hitA.distance + hitB.distance };
  // The points between the door's ends, going forwards along the wall
  if (range(first.segment + 1, second.segment).every(byDoor)) {
    const before = [...line.slice(0, (first.segment + 1) * 2), x1, y1];
    const after = [x2, y2, ...line.slice((second.segment + 1) * 2)];
    return { pieces: [before, after], ...ends };
  }
  // A closed wall, the door across where it starts (the points skipped are
  // those after the door's far end round to its near end): the wall left is
  // one piece, from the door's near end forwards to its far end
  const closed = points >= 3 && line[0] === line[line.length - 2] && line[1] === line[line.length - 1];
  if (closed && [...range(second.segment + 1, points - 1), ...range(1, first.segment)].every(byDoor)) {
    const piece = [x1, y1, ...line.slice((first.segment + 1) * 2, (second.segment + 1) * 2), x2, y2];
    return { pieces: [piece], ...ends };
  }
  return null;
}

/** How far off a door a wall may run and still count as lying on it (map px). */
const ON_DOOR = 0.5;

/**
 * `line` without the parts of it that lie along the door from `a` to `b`, no
 * further off it than `within`: the pieces left, and the stretches of the door
 * the removed parts covered. Null when none of it does.
 */
function trimLine(line: number[], a: Point, b: Point, within = ON_DOOR) {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (length === 0) return null;
  const dx = (b.x - a.x) / length;
  const dy = (b.y - a.y) / length;
  const pieces: number[][] = [];
  const covered: [number, number][] = [];
  let piece = [line[0], line[1]];
  for (let i = 0; i + 3 < line.length; i += 2) {
    const [x1, y1, x2, y2] = line.slice(i, i + 4);
    // How far along the door, and how far off it, the segment starts and ends
    const from = (x1 - a.x) * dx + (y1 - a.y) * dy;
    const to = (x2 - a.x) * dx + (y2 - a.y) * dy;
    const offFrom = (y1 - a.y) * dx - (x1 - a.x) * dy;
    const offTo = (y2 - a.y) * dx - (x2 - a.x) * dy;
    const start = Math.max(0, Math.min(from, to));
    const end = Math.min(length, Math.max(from, to));
    if (end - start > ON_DOOR) {
      const at = (distance: number) => (distance - from) / (to - from);
      const [t1, t2] = from < to ? [at(start), at(end)] : [at(end), at(start)];
      const off = (t: number) => Math.abs(offFrom + t * (offTo - offFrom));
      if (off(t1) <= within && off(t2) <= within) {
        pieces.push([...piece, round(x1 + t1 * (x2 - x1)), round(y1 + t1 * (y2 - y1))]);
        piece = [round(x1 + t2 * (x2 - x1)), round(y1 + t2 * (y2 - y1))];
        covered.push([start, end]);
      }
    }
    piece.push(x2, y2);
  }
  return covered.length > 0 ? { pieces: [...pieces, piece], covered } : null;
}

/** Whether `stretches` leave no part of a door of `length` open. */
function coversDoor(stretches: [number, number][], length: number): boolean {
  let reached = 0;
  for (const [start, end] of [...stretches].sort((one, two) => one[0] - two[0])) {
    if (start > reached + ON_DOOR) return false;
    reached = Math.max(reached, end);
  }
  return reached >= length - ON_DOOR;
}

/**
 * A door from `a` to `b` over the place where two walls drawn apart meet: its
 * ends moved onto them, and the pieces left of each by its index. Null when
 * the two don't close the whole of it.
 */
function cutJoint(scene: MapScene, a: Point, b: Point, tolerance: number) {
  const first = wallAt(scene, a, tolerance);
  const second = wallAt(scene, b, tolerance);
  const from = nearestOnWall(scene, a, tolerance);
  const to = nearestOnWall(scene, b, tolerance);
  if (!first || !second || !from || !to || first.line === second.line) return null;
  const ends = {
    a: { x: round(from.x), y: round(from.y) },
    b: { x: round(to.x), y: round(to.y) },
  };
  const one = trimLine(scene.walls[first.line], ends.a, ends.b, tolerance);
  const two = trimLine(scene.walls[second.line], ends.a, ends.b, tolerance);
  const length = Math.hypot(ends.b.x - ends.a.x, ends.b.y - ends.a.y);
  if (!one || !two || !coversDoor([...one.covered, ...two.covered], length)) return null;
  return {
    ...ends,
    cuts: new Map([
      [first.line, one.pieces],
      [second.line, two.pieces],
    ]),
  };
}

/** The wall a door from `a` to `b` was drawn along, cut for it: of several within `tolerance`, the nearest. */
function cutNearest(scene: MapScene, a: Point, b: Point, tolerance: number) {
  const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const reach = Math.hypot(b.x - a.x, b.y - a.y) / 2 + tolerance;
  let best: { a: Point; b: Point; off: number; cuts: Map<number, number[][]> } | null = null;
  scene.walls.forEach((line, index) => {
    if (!nearLine(line, middle, reach)) return;
    const cut = cutLine(line, a, b, tolerance);
    if (cut && (!best || cut.off < best.off)) {
      best = { a: cut.a, b: cut.b, off: cut.off, cuts: new Map([[index, cut.pieces]]) };
    }
  });
  return best as { a: Point; b: Point; cuts: Map<number, number[][]> } | null;
}

/**
 * With a new closed door from `a` to `b`, or a window (`window`). A door drawn
 * along a wall (its ends within `tolerance` of it), or over the place where
 * two walls meet, sits in it: its ends move onto the wall, and the wall is cut
 * between them. So is every other wall that lies there too (the shared side of
 * two rooms is two walls), so the door alone closes the gap. Unchanged when it
 * has no length, the doors (windows count among them) are full, or the cut
 * would take the walls past MAX_WALL_POINTS.
 */
export function addDoor(scene: MapScene, a: Point, b: Point, tolerance: number, window = false): MapScene {
  if (scene.doors.length >= MAX_DOORS) return scene;
  let walls = scene.walls;
  const cut = cutNearest(scene, a, b, tolerance) ?? cutJoint(scene, a, b, tolerance);
  const ends = cut ?? { a, b };
  if (Math.hypot(ends.b.x - ends.a.x, ends.b.y - ends.a.y) < 1) return scene;
  if (cut) {
    const middle = { x: (cut.a.x + cut.b.x) / 2, y: (cut.a.y + cut.b.y) / 2 };
    const reach = Math.hypot(cut.b.x - cut.a.x, cut.b.y - cut.a.y) / 2 + ON_DOOR;
    walls = scene.walls.flatMap((line, index) => {
      let pieces = cut.cuts.get(index);
      if (!pieces && nearLine(line, middle, reach)) {
        // One of the same shape on top of it, or one that shares part of it
        const same = cutLine(line, cut.a, cut.b, tolerance);
        pieces = same && same.off <= ON_DOOR ? same.pieces : trimLine(line, cut.a, cut.b)?.pieces;
      }
      return pieces ? pieces.map(dropRepeats).filter((piece) => piece.length >= 4) : [line];
    });
    if (wallPointCount({ ...scene, walls }) > MAX_WALL_POINTS) return scene;
  }
  const door: SceneDoor = {
    id: newDoorId(),
    a: { x: round(ends.a.x), y: round(ends.a.y) },
    b: { x: round(ends.b.x), y: round(ends.b.y) },
    open: false,
  };
  if (window) door.window = true;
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

/** A test for whether a point is one of `targets` (a join counts as one point). */
export const isOneOf =
  (targets: Point[]): Skip =>
  (x, y) =>
    targets.some((target) => samePoint(x, y, target.x, target.y));

/**
 * With every wall point and door end on one of `targets` moved by (dx, dy):
 * dragging a corner moves the walls and doors that meet there with it, so
 * joins stay joined. Lines and doors without one keep their identity.
 */
export function moveVertices(scene: MapScene, targets: Point[], dx: number, dy: number): MapScene {
  if (targets.length === 0 || (dx === 0 && dy === 0)) return scene;
  const moves = isOneOf(targets);
  const move = (x: number, y: number): [number, number] =>
    moves(x, y) ? [round(x + dx), round(y + dy)] : [x, y];
  const walls = scene.walls.map((line) => {
    let changed: number[] | null = null;
    for (let i = 0; i + 1 < line.length; i += 2) {
      if (!moves(line[i], line[i + 1])) continue;
      changed ??= line.slice();
      [changed[i], changed[i + 1]] = move(line[i], line[i + 1]);
    }
    return changed ? dropRepeats(changed) : line;
  });
  const doors = scene.doors.map((door) => {
    if (!moves(door.a.x, door.a.y) && !moves(door.b.x, door.b.y)) return door;
    const [ax, ay] = move(door.a.x, door.a.y);
    const [bx, by] = move(door.b.x, door.b.y);
    return { ...door, a: { x: ax, y: ay }, b: { x: bx, y: by } };
  });
  return { ...scene, walls: walls.filter((line) => line.length >= 4), doors };
}

/**
 * The wall segments and doors with an end on one of `targets`, as
 * [ax, ay, bx, by, moves a (1/0), moves b (1/0)] each: what a drag of those
 * points redraws while it moves.
 */
export function touchingSegments(scene: MapScene, targets: Point[]): number[][] {
  const moves = isOneOf(targets);
  const out: number[][] = [];
  const consider = (ax: number, ay: number, bx: number, by: number) => {
    const ma = moves(ax, ay);
    const mb = moves(bx, by);
    if (ma || mb) out.push([ax, ay, bx, by, ma ? 1 : 0, mb ? 1 : 0]);
  };
  for (const line of scene.walls) {
    if (!targets.some((target) => nearLine(line, target, SAME))) continue;
    for (let i = 0; i + 3 < line.length; i += 2) consider(line[i], line[i + 1], line[i + 2], line[i + 3]);
  }
  for (const door of scene.doors) consider(door.a.x, door.a.y, door.b.x, door.b.y);
  return out;
}

/**
 * The end of a wall or door nearest `point` within `tolerance`, so a wall
 * drawn across a gap meets the walls on both sides exactly; null if none.
 * With `skip`, the points being moved are passed over.
 */
export function nearestEnd(scene: MapScene, point: Point, tolerance: number, skip?: Skip): Point | null {
  let best: Point | null = null;
  let bestDistance = tolerance;
  const consider = (x: number, y: number) => {
    if (skip?.(x, y)) return;
    const distance = Math.hypot(point.x - x, point.y - y);
    if (distance <= bestDistance) {
      bestDistance = distance;
      best = { x, y };
    }
  };
  for (const line of scene.walls) {
    if (!nearLine(line, point, tolerance)) continue;
    for (let i = 0; i + 1 < line.length; i += 2) consider(line[i], line[i + 1]);
  }
  for (const door of scene.doors) {
    consider(door.a.x, door.a.y);
    consider(door.b.x, door.b.y);
  }
  return best;
}

/**
 * A light put down or moved to `light`, kept off the walls and doors (open
 * ones too, as they may close): one dropped exactly on a wall moves just off
 * it, to the side it lights (lighting.ts, placeOffWalls).
 */
function placed(scene: MapScene, light: SceneLight): SceneLight {
  const allClosed = { ...scene, doors: scene.doors.map((door) => ({ ...door, open: false })) };
  return roundLight(placeOffWalls(light, blockingSegments(allClosed)));
}

/** With a new light; unchanged when the lights are full or it reaches nowhere. */
export function addLight(scene: MapScene, light: SceneLight): MapScene {
  if (scene.lights.length >= MAX_LIGHTS || !(light.range > 0)) return scene;
  return { ...scene, lights: [...scene.lights, placed(scene, light)] };
}

/** With the `index`-th light changed: moved, its reach, colour or brightness. */
export function updateLight(scene: MapScene, index: number, change: Partial<SceneLight>): MapScene {
  const light = scene.lights[index];
  if (!light) return scene;
  const moved = change.x !== undefined || change.y !== undefined;
  const next = moved ? placed(scene, { ...light, ...change }) : roundLight({ ...light, ...change });
  if (!(next.range > 0)) return scene;
  return { ...scene, lights: scene.lights.map((entry, i) => (i === index ? next : entry)) };
}

export const removeLight = (scene: MapScene, index: number): MapScene =>
  index in scene.lights ? { ...scene, lights: scene.lights.filter((_, i) => i !== index) } : scene;

const roundLight = (light: SceneLight): SceneLight => ({
  ...light,
  x: round(light.x),
  y: round(light.y),
  range: round(light.range),
  intensity: Math.min(1, Math.max(0, light.intensity)),
});

/** With the darkness where no light reaches: '#ffffff' for none (daylight). */
export const setAmbient = (scene: MapScene, ambient: string): MapScene =>
  scene.ambient === ambient ? scene : { ...scene, ambient };

/** One SVG path for all the walls: `M x y L x y …` per wall. */
export function wallsPath(scene: MapScene): string {
  const parts: string[] = [];
  for (const line of scene.walls) {
    parts.push(`M${line[0]} ${line[1]}`);
    for (let i = 2; i + 1 < line.length; i += 2) parts.push(`L${line[i]} ${line[i + 1]}`);
  }
  return parts.join('');
}

const segmentPath = (door: SceneDoor) => `M${door.a.x} ${door.a.y}L${door.b.x} ${door.b.y}`;

/** One SVG path for the doors that are open (`open`) or closed; windows aren't among them. */
export const doorsPath = (scene: MapScene, open: boolean): string =>
  scene.doors
    .filter((door) => !door.window && door.open === open)
    .map(segmentPath)
    .join('');

/** One SVG path for the windows. */
export const windowsPath = (scene: MapScene): string =>
  scene.doors
    .filter((door) => door.window)
    .map(segmentPath)
    .join('');
