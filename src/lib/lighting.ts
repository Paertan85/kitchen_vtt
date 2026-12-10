// Lighting from Universal VTT maps on the player screen: the file's lights,
// with their range and colour, shadows cast by the walls and closed doors,
// and the ambient darkness where no light reaches.
//
// One small canvas (a light map, at most MAX_LIGHTING_EDGE a side) is drawn
// when the map, a door, the time of day or the Lighting setting changes, and
// never otherwise; the map is multiplied by it (mix-blend-mode: multiply), as
// it is by the time of day's colour, which is folded into the same canvas so
// the map gets one blended layer, not two. A map without lights or darkness,
// or with the setting off, has no canvas and nothing runs.
//
// The geometry is pure, with no DOM access, so the main process validates
// what arrives over IPC with normalizeLighting and the tests run it in Node.

import type { MapScene, PlayerLighting, Point, SceneLight } from '../types/map';
import type { Size } from './geometry';
import { blockingSegments, MAX_DOORS, MAX_WALL_POINTS, NO_DARKNESS, normalizeScene } from './scene';
import { isLibraryId } from './settings';

/** Longest edge of the light map in pixels: light and soft shadows need no more, even on a 4K screen. */
const MAX_LIGHTING_EDGE = 1536;
/** Every segment a scene can have: each wall point starts at most one, and each door is one */
const MAX_SEGMENTS = MAX_WALL_POINTS + MAX_DOORS;
/** Rays are cast this far (radians) either side of each wall end, to see past it */
const RAY_NUDGE = 1e-4;
/** A wall closer than this (map pixels) to a light doesn't stop it: a torch hung on a wall lights its room */
const MIN_HIT = 1e-3;
/**
 * How far (map pixels) a light sitting on a wall is moved off it, to the
 * side it lights (see lightOrigin): far enough that the wall stops it, too
 * little to see
 */
const OFF_WALL = 0.5;
/**
 * Walls near one light up to which their crossings get rays too (a pair at a
 * time, so the work grows with the square of this); past it, crossing walls
 * may cut a corner of the light, which exported maps rarely have
 */
const MAX_CROSSING_WALLS = 300;

/**
 * What the player screen draws for a scene, or null when it would change
 * nothing: without darkness the map shows as it is, and lights (added to the
 * darkness, then multiplied with the map) can't make it any brighter.
 */
export function lightingFrom(mapId: string, scene: MapScene): PlayerLighting | null {
  if (scene.ambient === NO_DARKNESS) return null;
  const lights = scene.lights;
  return {
    mapId,
    segments: lights.length > 0 ? Array.from(blockingSegments(scene)) : [],
    lights,
    ambient: scene.ambient,
    bakedLighting: scene.bakedLighting,
  };
}

/** Lighting as sent over IPC, checked: null when it isn't valid. */
export function normalizeLighting(value: unknown): PlayerLighting | null {
  if (!value || typeof value !== 'object') return null;
  const { mapId, segments, lights, ambient, bakedLighting } = value as Record<string, unknown>;
  if (!isLibraryId(mapId) || !Array.isArray(segments) || !Array.isArray(lights)) return null;
  if (segments.length % 4 !== 0 || segments.length > MAX_SEGMENTS * 4) return null;
  if (!segments.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  // The lights and colour are checked as a scene's are
  const scene = normalizeScene({ lights, ambient, bakedLighting });
  if (scene.lights.length !== lights.length) return null;
  return {
    mapId,
    segments: segments as number[],
    lights: scene.lights,
    ambient: scene.ambient,
    bakedLighting: scene.bakedLighting,
  };
}

/** Squared distance from (px, py) to the segment (ax, ay)–(bx, by). */
function segmentDistance2(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax;
  const dy = by - ay;
  const length2 = dx * dx + dy * dy;
  const t = length2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length2)) : 0;
  const x = ax + t * dx - px;
  const y = ay + t * dy - py;
  return x * x + y * y;
}

/**
 * The area a light at (x, y) reaches within `range`, cut off by `segments`
 * (x1, y1, x2, y2 each): a polygon as a flat list x0, y0, x1, y1, …, its
 * points in order around the light. A ray is cast at each end of every wall
 * near the light (and just either side, to see past it), and stops at the
 * nearest wall; only walls within range are looked at.
 */
export function visibilityPolygon(
  x: number,
  y: number,
  range: number,
  segments: ArrayLike<number>,
): number[] {
  const range2 = range * range;
  const near: number[] = [];
  for (let i = 0; i + 3 < segments.length; i += 4) {
    const ax = segments[i];
    const ay = segments[i + 1];
    const bx = segments[i + 2];
    const by = segments[i + 3];
    if (segmentDistance2(x, y, ax, ay, bx, by) <= range2) near.push(ax, ay, bx, by);
  }
  const walls = near.length;
  // A square just outside the range, so every ray stops somewhere
  const r = range * 1.05;
  near.push(x - r, y - r, x + r, y - r, x + r, y - r, x + r, y + r);
  near.push(x + r, y + r, x - r, y + r, x - r, y + r, x - r, y - r);

  // Rays go to every corner of the lit area: each wall end, each square
  // corner, where a wall leaves the square (a long wall past the range has
  // its ends far outside), and where two walls cross
  const corners: number[] = near.slice();
  for (let i = 0; i < walls; i += 4) {
    const clipped = clipToSquare(near[i], near[i + 1], near[i + 2], near[i + 3], x - r, y - r, x + r, y + r);
    if (clipped) corners.push(...clipped);
  }
  if (walls / 4 <= MAX_CROSSING_WALLS) {
    for (let i = 0; i < walls; i += 4) {
      for (let j = i + 4; j < walls; j += 4) {
        const crossing = crossingOf(near, i, j);
        if (crossing) corners.push(crossing[0], crossing[1]);
      }
    }
  }

  const angles: number[] = [];
  for (let i = 0; i < corners.length; i += 2) {
    const angle = Math.atan2(corners[i + 1] - y, corners[i] - x);
    angles.push(angle - RAY_NUDGE, angle, angle + RAY_NUDGE);
  }
  angles.sort((a, b) => a - b);

  const polygon: number[] = [];
  let previous = Number.NaN;
  for (const angle of angles) {
    if (angle - previous < 1e-9) continue;
    previous = angle;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    let nearest = Infinity;
    for (let i = 0; i < near.length; i += 4) {
      const sx = near[i + 2] - near[i];
      const sy = near[i + 3] - near[i + 1];
      const denominator = dx * sy - dy * sx;
      if (Math.abs(denominator) < 1e-12) continue; // parallel
      const ox = near[i] - x;
      const oy = near[i + 1] - y;
      const t = (ox * sy - oy * sx) / denominator;
      const u = (ox * dy - oy * dx) / denominator;
      if (t > MIN_HIT && t < nearest && u >= 0 && u <= 1) nearest = t;
    }
    if (nearest !== Infinity) polygon.push(x + dx * nearest, y + dy * nearest);
  }
  return polygon;
}

/**
 * The ends of the segment (ax, ay)-(bx, by) cut to the box, where they differ
 * from its own ends (x, y pairs); null when it misses the box.
 */
function clipToSquare(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): number[] | null {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;
  const edges: [number, number][] = [
    [-dx, ax - minX],
    [dx, maxX - ax],
    [-dy, ay - minY],
    [dy, maxY - ay],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const t = q / p;
    if (p < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 > t1) return null;
  }
  const out: number[] = [];
  if (t0 > 0) out.push(ax + t0 * dx, ay + t0 * dy);
  if (t1 < 1) out.push(ax + t1 * dx, ay + t1 * dy);
  return out;
}

/** Where the segments at `i` and `j` of `list` (x1, y1, x2, y2 each) cross, or null. */
function crossingOf(list: number[], i: number, j: number): [number, number] | null {
  const [ax, ay, bx, by] = [list[i], list[i + 1], list[i + 2], list[i + 3]];
  const [cx, cy, dx, dy] = [list[j], list[j + 1], list[j + 2], list[j + 3]];
  const rx = bx - ax;
  const ry = by - ay;
  const sx = dx - cx;
  const sy = dy - cy;
  const denominator = rx * sy - ry * sx;
  if (Math.abs(denominator) < 1e-12) return null;
  const t = ((cx - ax) * sy - (cy - ay) * sx) / denominator;
  const u = ((cx - ax) * ry - (cy - ay) * rx) / denominator;
  // Strictly inside both: walls meeting at an end already have a ray there
  if (t <= 1e-9 || t >= 1 - 1e-9 || u <= 1e-9 || u >= 1 - 1e-9) return null;
  return [ax + t * rx, ay + t * ry];
}

/** Whether (x, y) is inside a polygon given as a flat list of points (even-odd). */
export function pointInPolygon(x: number, y: number, polygon: ArrayLike<number>): boolean {
  let inside = false;
  const count = polygon.length / 2;
  for (let i = 0, j = count - 1; i < count; j = i++) {
    const xi = polygon[i * 2];
    const yi = polygon[i * 2 + 1];
    const xj = polygon[j * 2];
    const yj = polygon[j * 2 + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Twice the area of a polygon given as a flat list of points (shoelace), unsigned. */
function polygonArea(polygon: ArrayLike<number>): number {
  let sum = 0;
  const count = polygon.length / 2;
  for (let i = 0, j = count - 1; i < count; j = i++) {
    sum += polygon[j * 2] * polygon[i * 2 + 1] - polygon[i * 2] * polygon[j * 2 + 1];
  }
  return Math.abs(sum);
}

/**
 * The directions (radians) in which walls leave the point (x, y): two for a
 * wall that runs through it, one for a wall that ends there, none for a wall
 * that doesn't touch it (further than MIN_HIT).
 */
function wallsLeaving(x: number, y: number, segments: ArrayLike<number>): number[] {
  const directions: number[] = [];
  for (let i = 0; i + 3 < segments.length; i += 4) {
    const [ax, ay, bx, by] = [segments[i], segments[i + 1], segments[i + 2], segments[i + 3]];
    if (segmentDistance2(x, y, ax, ay, bx, by) > MIN_HIT * MIN_HIT) continue;
    if (Math.hypot(ax - x, ay - y) > MIN_HIT) directions.push(Math.atan2(ay - y, ax - x));
    if (Math.hypot(bx - x, by - y) > MIN_HIT) directions.push(Math.atan2(by - y, bx - x));
  }
  return directions;
}

/**
 * The ways the walls and closed doors at (x, y) leave it, each once, in
 * order: fewer than two when it is on none, or at the free end of one.
 */
function wallSides(x: number, y: number, segments: ArrayLike<number>): number[] {
  const directions = wallsLeaving(x, y, segments).sort((a, b) => a - b);
  // Walls running the same way (a door in line with its wall) count once
  const unique = directions.filter((angle, index) => index === 0 || angle - directions[index - 1] > 1e-9);
  if (unique.length >= 2 && unique[unique.length - 1] - unique[0] > Math.PI * 2 - 1e-9) unique.pop();
  return unique;
}

/**
 * Where a light at (x, y) shines from, and the area it lights. A light on a
 * wall or closed door (a torch hung there) would light both sides of it, so
 * it shines from just off the wall (OFF_WALL), on the side where it reaches
 * least: the room, not the open ground or rock beyond its outer wall. Where
 * walls meet at the light, each gap between them is a side. Anywhere else it
 * shines from where it is, worked out once.
 */
export function lightOrigin(
  x: number,
  y: number,
  range: number,
  segments: ArrayLike<number>,
): { origin: Point; polygon: number[] } {
  const unique = wallSides(x, y, segments);
  // On no wall, or at the free end of one: every way out is open
  if (unique.length < 2) return { origin: { x, y }, polygon: visibilityPolygon(x, y, range, segments) };
  let best = { origin: { x, y }, polygon: [] as number[] };
  let bestArea = Infinity;
  for (let index = 0; index < unique.length; index++) {
    const next = index + 1 < unique.length ? unique[index + 1] : unique[0] + Math.PI * 2;
    const middle = (unique[index] + next) / 2;
    // Rounded, so a wall straight across moves the light straight, with no 1e-17 the other way
    const step = (value: number) => Math.round(value * OFF_WALL * 1e9) / 1e9;
    const origin = { x: x + step(Math.cos(middle)), y: y + step(Math.sin(middle)) };
    const polygon = visibilityPolygon(origin.x, origin.y, range, segments);
    const area = polygonArea(polygon);
    if (area < bestArea) {
      best = { origin, polygon };
      bestArea = area;
    }
  }
  return best;
}

/**
 * The light moved off a wall or door it sits on, to the side it lights
 * (see lightOrigin); the same light when it sits on none. For lights put
 * down in the Walls tool and those a Universal VTT file brings, so they are
 * kept where they shine from.
 */
export function placeOffWalls<T extends SceneLight>(light: T, segments: ArrayLike<number>): T {
  // A light on no wall stays put, without working out the area it lights:
  // with thousands of walls and a long reach that takes seconds
  if (wallSides(light.x, light.y, segments).length < 2) return light;
  const { origin } = lightOrigin(light.x, light.y, light.range, segments);
  return origin.x === light.x && origin.y === light.y ? light : { ...light, x: origin.x, y: origin.y };
}

/** Whether `light` reaches the point (x, y): within its range, and no wall or closed door between. */
export function lightReaches(light: SceneLight, x: number, y: number, segments: ArrayLike<number>): boolean {
  if ((x - light.x) ** 2 + (y - light.y) ** 2 > light.range ** 2) return false;
  return pointInPolygon(x, y, lightOrigin(light.x, light.y, light.range, segments).polygon);
}

/** The light map's size for a map of `media` size: the map's shape, at most MAX_LIGHTING_EDGE a side. */
export function lightingCanvasSize(media: Size): { width: number; height: number } {
  const scale = Math.min(1, MAX_LIGHTING_EDGE / Math.max(media.w, media.h));
  return {
    width: Math.max(1, Math.round(media.w * scale)),
    height: Math.max(1, Math.round(media.h * scale)),
  };
}

/**
 * Each light's lit area, worked out once per lighting sent: the time of day
 * or brightness changing redraws the light map with the same polygons. Kept
 * only as long as that lighting is (a WeakMap), so nothing builds up.
 */
const polygonCache = new WeakMap<PlayerLighting, number[][]>();
function lightPolygons(lighting: PlayerLighting): number[][] {
  let polygons = polygonCache.get(lighting);
  if (!polygons) {
    polygons = lighting.lights.map(
      (light) => lightOrigin(light.x, light.y, light.range, lighting.segments).polygon,
    );
    polygonCache.set(lighting, polygons);
  }
  return polygons;
}

/** '#rrggbb' at `alpha` as a CSS colour. */
function withAlpha(hex: string, alpha: number) {
  const value = parseInt(hex.slice(1), 16);
  return `rgb(${(value >> 16) & 255} ${(value >> 8) & 255} ${value & 255} / ${alpha})`;
}

/**
 * Draw the light map for a map of `media` size onto `ctx`, whose canvas is
 * sized by lightingCanvasSize: the ambient colour, each light added on top
 * (fading out towards its range, cut off by walls and closed doors), then
 * multiplied by the time of day's colour, `tint`, if there is one.
 */
export function drawLighting(
  ctx: CanvasRenderingContext2D,
  lighting: PlayerLighting,
  media: Size,
  tint: string | null,
) {
  const { width, height } = ctx.canvas;
  if (!media.w || !media.h || width === 0) return;
  const scale = width / media.w;
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = lighting.ambient;
  ctx.fillRect(0, 0, width, height);
  {
    ctx.globalCompositeOperation = 'lighter';
    const polygons = lightPolygons(lighting);
    lighting.lights.forEach((light, index) => {
      const polygon = polygons[index];
      if (polygon.length < 6) return;
      const cx = light.x * scale;
      const cy = light.y * scale;
      const radius = light.range * scale;
      const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
      // Bright near the light, fading out to nothing at its range
      gradient.addColorStop(0, withAlpha(light.color, light.intensity));
      gradient.addColorStop(0.5, withAlpha(light.color, light.intensity * 0.7));
      gradient.addColorStop(1, withAlpha(light.color, 0));
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(polygon[0] * scale, polygon[1] * scale);
      for (let i = 2; i < polygon.length; i += 2) ctx.lineTo(polygon[i] * scale, polygon[i + 1] * scale);
      ctx.closePath();
      ctx.clip();
      ctx.fillStyle = gradient;
      ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
      ctx.restore();
    });
  }
  if (tint) {
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = tint;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.globalCompositeOperation = 'source-over';
}
