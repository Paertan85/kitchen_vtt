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
}

/** Whether a file's JSON looks like a Foundry scene, rather than another kind of file. */
export const isFoundryScene = (json: unknown): boolean => {
  const raw = objectOf(json);
  return Array.isArray(raw.walls) && isFiniteNumber(raw.width) && isFiniteNumber(raw.height);
};

/**
 * The walls, doors and lights of a Foundry scene, from its map's top-left
 * corner; null when the file isn't one. A wall that stops nothing is left out.
 * One that stops movement but neither sight nor light, or lets sight through
 * from close by, is a window. Secret doors become doors: only the GM sees them.
 * Hidden lights and those that cast darkness are left out.
 */
export function foundryContent(json: unknown): FoundryContent | null {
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

  const walls: number[][] = [];
  const doors: unknown[] = [];
  for (const entry of raw.walls as unknown[]) {
    if (walls.length * 2 >= MAX_WALL_POINTS) break;
    const wall = objectOf(entry);
    const c = wall.c;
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
      if (move > 0) doors.push({ id: `door${doors.length + 1}`, a, b, open: false, window: true });
      continue;
    }
    walls.push([a.x, a.y, b.x, b.y]);
  }

  const lights: unknown[] = [];
  for (const entry of Array.isArray(raw.lights) ? (raw.lights as unknown[]) : []) {
    const light = objectOf(entry);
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
  };
}
