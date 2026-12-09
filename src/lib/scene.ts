// A map's scene: the walls, doors and lights a Universal VTT file (.dd2vtt,
// .uvtt, from Dungeondraft and others) brings with its image. Only the GM
// sees walls and doors, as a guide while revealing fog; the fog tools stop at
// them, and the lights (cut off by walls and closed doors) darken the map.
//
// Pure functions with no DOM or Node access: the main process converts a
// file's JSON and validates everything that arrives over IPC with them, and
// both windows read the scene with them. All coordinates are map natural
// pixels, unrotated.

import type { MapGrid, MapScene, Point, SceneDoor, SceneLight, WallLine } from '../types/map';
import { DEFAULT_FEET_PER_CELL, normalizeGrid } from './grid';

/** At most this many wall points in all (a cave's curved walls use many) */
export const MAX_WALL_POINTS = 50_000;
export const MAX_DOORS = 1_000;
export const MAX_LIGHTS = 500;
/** The largest coordinate kept: far beyond any map the app can show */
const MAX_COORD = 1_000_000;
const DOOR_ID = /^[A-Za-z0-9_-]{1,32}$/;
const HEX_COLOR = /^#[0-9a-f]{6}$/;
export const NO_DARKNESS = '#ffffff';

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const inRange = (value: unknown): value is number => finite(value) && Math.abs(value) <= MAX_COORD;
/** Tenths of a pixel are plenty, and keep scene.json small */
const round = (value: number) => Math.round(value * 10) / 10;

export const newDoorId = () => `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export const isHexColor = (value: unknown): value is string =>
  typeof value === 'string' && HEX_COLOR.test(value);

export const EMPTY_SCENE: MapScene = {
  walls: [],
  doors: [],
  lights: [],
  ambient: NO_DARKNESS,
  bakedLighting: false,
};

/** Whether a scene has anything in it worth keeping. */
export const sceneHasContent = (scene: MapScene) =>
  scene.walls.length > 0 ||
  scene.doors.length > 0 ||
  scene.lights.length > 0 ||
  scene.ambient !== NO_DARKNESS;

function normalizePoint(value: unknown): Point | null {
  const { x, y } = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  return inRange(x) && inRange(y) ? { x: round(x), y: round(y) } : null;
}

/**
 * A scene as stored or sent, checked: anything malformed is left out, and the
 * limits (MAX_WALL_POINTS, MAX_DOORS, MAX_LIGHTS) are kept. Never throws.
 */
export function normalizeScene(value: unknown): MapScene {
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const walls: WallLine[] = [];
  let points = 0;
  if (Array.isArray(raw.walls)) {
    for (const line of raw.walls) {
      if (!Array.isArray(line) || line.length < 4 || line.length % 2 !== 0) continue;
      if (!line.every(inRange)) continue;
      // A wall past the limit is left out; shorter ones after it may still fit
      if (points + line.length / 2 > MAX_WALL_POINTS) continue;
      points += line.length / 2;
      walls.push((line as number[]).map(round));
    }
  }
  const doors: SceneDoor[] = [];
  const seen = new Set<string>();
  if (Array.isArray(raw.doors)) {
    for (const door of raw.doors) {
      if (doors.length >= MAX_DOORS) break;
      const { id, a, b, open, window } = (door && typeof door === 'object' ? door : {}) as Record<
        string,
        unknown
      >;
      if (typeof id !== 'string' || !DOOR_ID.test(id) || seen.has(id)) continue;
      const from = normalizePoint(a);
      const to = normalizePoint(b);
      if (!from || !to) continue;
      seen.add(id);
      doors.push(
        window === true
          ? { id, a: from, b: to, open: false, window: true }
          : { id, a: from, b: to, open: open === true },
      );
    }
  }
  const lights: SceneLight[] = [];
  if (Array.isArray(raw.lights)) {
    for (const light of raw.lights) {
      if (lights.length >= MAX_LIGHTS) break;
      const { x, y, range, color, intensity } = (light && typeof light === 'object' ? light : {}) as Record<
        string,
        unknown
      >;
      if (!inRange(x) || !inRange(y) || !inRange(range) || range <= 0 || !isHexColor(color)) continue;
      if (!finite(intensity)) continue;
      lights.push({
        x: round(x),
        y: round(y),
        range: round(range),
        color,
        intensity: Math.min(1, Math.max(0, intensity)),
      });
    }
  }
  return {
    walls,
    doors,
    lights,
    ambient: isHexColor(raw.ambient) ? raw.ambient : NO_DARKNESS,
    bakedLighting: raw.bakedLighting === true,
  };
}

/**
 * What blocks light, or the fog tools: every wall segment and every closed
 * door, as a flat list x1, y1, x2, y2, … (four numbers a segment). Windows
 * block only with `windows` (the fog tools, unless the GM lets the fog through
 * them); light always passes them.
 */
export function blockingSegments(scene: MapScene, windows = false): Float64Array {
  const blocks = (door: SceneDoor) => (door.window ? windows : !door.open);
  let count = scene.doors.filter(blocks).length;
  for (const line of scene.walls) count += line.length / 2 - 1;
  const out = new Float64Array(count * 4);
  let at = 0;
  for (const line of scene.walls) {
    for (let i = 0; i + 3 < line.length; i += 2) {
      out[at++] = line[i];
      out[at++] = line[i + 1];
      out[at++] = line[i + 2];
      out[at++] = line[i + 3];
    }
  }
  for (const door of scene.doors) {
    if (!blocks(door)) continue;
    out[at++] = door.a.x;
    out[at++] = door.a.y;
    out[at++] = door.b.x;
    out[at++] = door.b.y;
  }
  return out;
}

/** With one door opened or closed; a window stays as it is. */
export const setDoorOpen = (scene: MapScene, id: string, open: boolean): MapScene => ({
  ...scene,
  doors: scene.doors.map((door) => (door.id === id && !door.window ? { ...door, open } : door)),
});

// ─── Universal VTT files ──────────────────────────────────────────────────────

/** File extensions of Universal VTT files: Dungeondraft's, the format's own, DungeonFog's. */
export const UVTT_EXTENSIONS = ['dd2vtt', 'uvtt', 'df2vtt'];

/**
 * A colour as Universal VTT files write it: 'AARRGGBB' (Dungeondraft) or
 * 'RRGGBB', with or without '#'. The alpha is left out; null if unreadable.
 */
export function uvttColor(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const hex = value.trim().replace(/^#/, '').toLowerCase();
  if (/^[0-9a-f]{8}$/.test(hex)) return `#${hex.slice(2)}`;
  if (/^[0-9a-f]{6}$/.test(hex)) return `#${hex}`;
  return null;
}

/** What a Universal VTT file's JSON (without its image) gives a map. */
export interface UvttContent {
  /** The image's size, as the file gives it (grid squares × pixels per square) */
  size: { width: number; height: number };
  grid: MapGrid | null;
  scene: MapScene;
}

/**
 * The grid, walls, doors, windows and lights in a Universal VTT file's JSON.
 * Positions there are in grid squares from `map_origin`; here they become map
 * pixels. The format has no windows of its own: Dungeondraft writes a window
 * as a portal that isn't `closed` (its doors are written closed), so such a
 * portal becomes a window. Line-of-sight objects (`objects_line_of_sight`)
 * are left out: they only matter for line of sight, which the app doesn't
 * have. Null when the file has no usable `resolution`.
 */
export function uvttContent(json: unknown): UvttContent | null {
  const raw = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
  const resolution = (raw.resolution && typeof raw.resolution === 'object' ? raw.resolution : {}) as Record<
    string,
    unknown
  >;
  const perGrid = resolution.pixels_per_grid;
  // In grid squares, so not rounded to tenths as pixels are
  const squaresAt = (value: unknown): Point | null => {
    const { x, y } = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
    return inRange(x) && inRange(y) ? { x, y } : null;
  };
  const origin = squaresAt(resolution.map_origin) ?? { x: 0, y: 0 };
  const squares = squaresAt(resolution.map_size);
  if (!finite(perGrid) || perGrid <= 0 || perGrid > 10_000 || !squares) return null;
  const toPixels = (value: unknown): Point | null => {
    const point = squaresAt(value);
    return point ? { x: (point.x - origin.x) * perGrid, y: (point.y - origin.y) * perGrid } : null;
  };

  const walls: number[][] = [];
  let wallPoints = 0;
  if (Array.isArray(raw.line_of_sight)) {
    for (const line of raw.line_of_sight) {
      // Only as many as a scene keeps (normalizeScene), so a huge list isn't built first
      if (wallPoints >= MAX_WALL_POINTS) break;
      if (!Array.isArray(line)) continue;
      const flat: number[] = [];
      for (const value of line) {
        const point = toPixels(value);
        if (point) flat.push(point.x, point.y);
      }
      if (flat.length < 4 || wallPoints + flat.length / 2 > MAX_WALL_POINTS) continue;
      wallPoints += flat.length / 2;
      walls.push(flat);
    }
  }
  const doors: unknown[] = [];
  if (Array.isArray(raw.portals)) {
    raw.portals.forEach((portal, index) => {
      const { bounds, closed } = (portal && typeof portal === 'object' ? portal : {}) as Record<
        string,
        unknown
      >;
      if (!Array.isArray(bounds) || bounds.length < 2) return;
      const a = toPixels(bounds[0]);
      const b = toPixels(bounds[bounds.length - 1]);
      if (a && b) {
        doors.push(
          closed === false
            ? { id: `door${index + 1}`, a, b, open: false, window: true }
            : { id: `door${index + 1}`, a, b, open: false },
        );
      }
    });
  }
  const lights: unknown[] = [];
  if (Array.isArray(raw.lights)) {
    for (const light of raw.lights) {
      const { position, range, intensity, color } = (
        light && typeof light === 'object' ? light : {}
      ) as Record<string, unknown>;
      const at = toPixels(position);
      if (!at || !finite(range)) continue;
      lights.push({
        ...at,
        range: range * perGrid,
        color: uvttColor(color) ?? NO_DARKNESS,
        intensity: finite(intensity) ? intensity : 1,
      });
    }
  }
  const environment = (
    raw.environment && typeof raw.environment === 'object' ? raw.environment : {}
  ) as Record<string, unknown>;
  const scene = normalizeScene({
    walls,
    doors,
    lights,
    // Lighting painted into the image already shows the map as its author
    // meant: it starts in daylight, keeping the lights for when the GM sets darkness
    ambient:
      environment.baked_lighting === true
        ? NO_DARKNESS
        : (uvttColor(environment.ambient_light) ?? NO_DARKNESS),
    bakedLighting: environment.baked_lighting === true,
  });
  // The grid's lines fall on whole squares from the origin
  const offset = (value: number) => (((-value * perGrid) % perGrid) + perGrid) % perGrid;
  return {
    size: { width: Math.round(squares.x * perGrid), height: Math.round(squares.y * perGrid) },
    grid: normalizeGrid({
      cell: perGrid,
      offsetX: offset(origin.x),
      offsetY: offset(origin.y),
      feetPerCell: DEFAULT_FEET_PER_CELL,
    }),
    scene,
  };
}
