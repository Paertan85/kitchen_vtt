// Editing a map's walls and doors (see scene.ts): finding the wall or door
// under the mouse, opening and closing doors, and the DM's fixes to walls an
// export got wrong (removing a stray segment, drawing one across a gap).
//
// Pure functions with no DOM access. All coordinates are map natural pixels,
// unrotated; tolerances are in map pixels too (the caller turns screen pixels
// into map pixels with the DM view's scale).

import type { MapScene, Point, SceneDoor } from '../types/map';
import { MAX_WALL_POINTS } from './scene';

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

/** With a new wall from `a` to `b`; unchanged when it has no length or the walls are full. */
export function addWall(scene: MapScene, a: Point, b: Point): MapScene {
  if (a.x === b.x && a.y === b.y) return scene;
  if (wallPointCount(scene) + 2 > MAX_WALL_POINTS) return scene;
  const round = (value: number) => Math.round(value * 10) / 10;
  return { ...scene, walls: [...scene.walls, [round(a.x), round(a.y), round(b.x), round(b.y)]] };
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
