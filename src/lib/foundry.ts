// The walls, doors and lights of a Foundry VTT scene, from the JSON its Export
// Data gives. Like scene.ts, which does the same for Universal VTT files: pure
// functions, and the result is checked with normalizeScene.
//
// Positions in Foundry count from the corner of the scene's canvas, which has
// a margin (`padding`) around the map; here they become map pixels.

import type { MapScene, Point } from '../types/map';
import { isFiniteNumber } from './mapList';
import { isHexColor, MAX_WALL_POINTS, NO_DARKNESS, normalizeScene } from './scene';

type Json = Record<string, unknown>;
const objectOf = (value: unknown): Json => (value && typeof value === 'object' ? (value as Json) : {});
const numberOr = (value: unknown, fallback: number) => (isFiniteNumber(value) ? value : fallback);

/** A scene's darkness at its fullest still leaves the map this bright, as Foundry does */
const DARKEST = 0.15;

/** Foundry's colours: “#rrggbb”, or a number in newer versions. */
function colorOf(value: unknown): string {
  if (typeof value === 'string' && isHexColor(value.toLowerCase())) return value.toLowerCase();
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffff) {
    return `#${value.toString(16).padStart(6, '0')}`;
  }
  return NO_DARKNESS;
}

/** The grey the map is multiplied by for a darkness of 0 to 1. */
function ambientOf(darkness: number): string {
  const level = Math.min(1, Math.max(0, darkness));
  if (level === 0) return NO_DARKNESS;
  const grey = Math.round(255 * (1 - level * (1 - DARKEST)))
    .toString(16)
    .padStart(2, '0');
  return `#${grey}${grey}${grey}`;
}

/** What a scene gives a map: its size in its own pixels, and what is on it. */
export interface FoundryContent {
  size: { width: number; height: number };
  scene: MapScene;
  /** A hex grid with a margin: how wide that is isn't known exactly, so all of it may be off by part of a hex */
  hexMargin: boolean;
}

/** Whether a file's JSON looks like a Foundry scene, rather than another kind of file. */
export const isFoundryScene = (json: unknown): boolean => {
  const raw = objectOf(json);
  return Array.isArray(raw.walls) && isFiniteNumber(raw.width) && isFiniteNumber(raw.height);
};

/** A scene with more levels than this has them made up */
const MAX_LEVELS = 50;

export interface FoundryLevel {
  id: string;
  name: string;
  /** The one the scene opens with */
  opens: boolean;
}

/** The levels of a scene that has several (version 14), from the lowest up; none otherwise. */
export function foundryLevels(json: unknown): FoundryLevel[] {
  const raw = objectOf(json);
  const levels = (Array.isArray(raw.levels) ? (raw.levels as unknown[]) : [])
    .map(objectOf)
    .filter((level) => typeof level._id === 'string')
    .slice(0, MAX_LEVELS);
  if (levels.length < 2) return [];
  const opening = levels.find((level) => level._id === raw.initialLevel) ?? levels[0];
  const bottom = (level: Json) => numberOr(objectOf(level.elevation).bottom, 0);
  return levels
    .map((level, index) => ({
      id: level._id as string,
      name: (typeof level.name === 'string' && level.name.trim().slice(0, 60)) || `Level ${index + 1}`,
      opens: level === opening,
      bottom: bottom(level),
    }))
    .sort((a, b) => a.bottom - b.bottom)
    .map(({ id, name, opens }) => ({ id, name, opens }));
}

/**
 * Whether the scene is from version 11 or later. Those have a kind of wall for
 * windows (seen through from near by), so one that only stops movement is what
 * Foundry calls it, an invisible wall: around a table, or along a ledge. Before
 * that, windows were made with it too.
 */
const hasWindows = (raw: Json) => parseInt(String(objectOf(raw._stats).coreVersion), 10) >= 11;

/**
 * The walls, doors and lights of a Foundry scene, from its map's top-left
 * corner; null when the file isn't one. A wall that stops nothing is left out,
 * and so is an invisible one (see hasWindows). One that lets sight through from
 * close by is a window. Secret doors become doors: only the GM sees them.
 * Hidden lights and those that cast darkness are left out. Of a scene with
 * several levels, only what is on `levelId` is kept, or on the one it opens with.
 */
export function foundryContent(json: unknown, levelId?: string): FoundryContent | null {
  if (!isFoundryScene(json)) return null;
  const raw = objectOf(json);
  const width = raw.width as number;
  const height = raw.height as number;
  // An object since version 10, the square's size alone before that
  const grid = objectOf(raw.grid);
  const size = numberOr(raw.grid, numberOr(grid.size, 100));
  const distance = numberOr(grid.distance, numberOr(raw.gridDistance, 5));
  if (!(width > 0 && height > 0 && size > 0 && distance > 0)) return null;

  // The margin is a whole number of squares; the map can be shifted in it
  const padding = Math.max(0, numberOr(raw.padding, 0.25));
  const background = objectOf(raw.background);
  const margin = (length: number) => Math.ceil((padding * length) / size) * size;
  const left = margin(width) - numberOr(background.offsetX, numberOr(raw.shiftX, 0));
  const top = margin(height) - numberOr(background.offsetY, numberOr(raw.shiftY, 0));
  const place = (x: number, y: number): Point => ({ x: x - left, y: y - top });

  // Rows or columns of hexes, in versions before and since 10
  const gridType = numberOr(grid.type, numberOr(raw.gridType, 1));

  // What is on no level in particular is on all of them
  const level = levelId ?? foundryLevels(raw).find(({ opens }) => opens)?.id;
  const onLevel = (entry: Json) =>
    level === undefined ||
    !Array.isArray(entry.levels) ||
    entry.levels.length === 0 ||
    entry.levels.includes(level);

  const invisibleWalls = hasWindows(raw);
  const walls: number[][] = [];
  const doors: unknown[] = [];
  for (const entry of raw.walls as unknown[]) {
    if (walls.length * 2 >= MAX_WALL_POINTS) break;
    const wall = objectOf(entry);
    const c = wall.c;
    if (!onLevel(wall)) continue;
    if (!Array.isArray(c) || c.length < 4 || !c.slice(0, 4).every(isFiniteNumber)) continue;
    const a = place(c[0] as number, c[1] as number);
    const b = place(c[2] as number, c[3] as number);
    if (a.x === b.x && a.y === b.y) continue;
    // 0 lets through; `sense` is sight's name before version 9, when light went with it
    const sight = numberOr(wall.sight, numberOr(wall.sense, 20));
    const light = numberOr(wall.light, sight);
    const move = numberOr(wall.move, 20);
    if (numberOr(wall.door, 0) > 0) {
      doors.push({ id: `door${doors.length + 1}`, a, b, open: wall.ds === 1 });
      continue;
    }
    // 30 and 40: seen through from near by, or from afar
    const seeThrough = sight === 0 || sight === 30 || sight === 40;
    if (seeThrough && light !== 20 && light !== 10) {
      const invisible = invisibleWalls && sight === 0 && light === 0;
      if (move > 0 && !invisible)
        doors.push({ id: `door${doors.length + 1}`, a, b, open: false, window: true });
      continue;
    }
    walls.push([a.x, a.y, b.x, b.y]);
  }

  const lights: unknown[] = [];
  for (const entry of Array.isArray(raw.lights) ? (raw.lights as unknown[]) : []) {
    const light = objectOf(entry);
    if (!onLevel(light)) continue;
    // In `config` since version 9
    const config = light.config ? objectOf(light.config) : light;
    const reach = Math.max(numberOr(config.dim, 0), numberOr(config.bright, 0));
    if (!isFiniteNumber(light.x) || !isFiniteNumber(light.y) || reach <= 0) continue;
    if (light.hidden === true || config.negative === true || numberOr(config.luminosity, 0) < 0) continue;
    lights.push({
      ...place(light.x, light.y),
      range: (reach / distance) * size,
      color: colorOf(config.color ?? config.tintColor),
      intensity: 1,
    });
  }

  const environment = objectOf(raw.environment);
  const darkness = numberOr(environment.darknessLevel, numberOr(raw.darkness, 0));
  return {
    size: { width, height },
    scene: normalizeScene({ walls, doors, lights, ambient: ambientOf(darkness), bakedLighting: false }),
    hexMargin: gridType >= 2 && gridType <= 5 && padding > 0,
  };
}
