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

import type { MapScene, PlayerLighting, SceneLight } from '../types/map';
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
 * What the player screen draws for a scene, or null when it would change
 * nothing: no lights to draw (or they are baked into the image) and no darkness.
 */
export function lightingFrom(mapId: string, scene: MapScene): PlayerLighting | null {
  const lights = scene.bakedLighting ? [] : scene.lights;
  if (lights.length === 0 && scene.ambient === NO_DARKNESS) return null;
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
  // A square just outside the range, so every ray stops somewhere
  const r = range * 1.05;
  near.push(x - r, y - r, x + r, y - r, x + r, y - r, x + r, y + r);
  near.push(x + r, y + r, x - r, y + r, x - r, y + r, x - r, y - r);

  const angles: number[] = [];
  for (let i = 0; i < near.length; i += 2) {
    const angle = Math.atan2(near[i + 1] - y, near[i] - x);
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

/** Whether `light` reaches the point (x, y): within its range, and no wall or closed door between. */
export function lightReaches(light: SceneLight, x: number, y: number, segments: ArrayLike<number>): boolean {
  if ((x - light.x) ** 2 + (y - light.y) ** 2 > light.range ** 2) return false;
  return pointInPolygon(x, y, visibilityPolygon(light.x, light.y, light.range, segments));
}

/** The light map's size for a map of `media` size: the map's shape, at most MAX_LIGHTING_EDGE a side. */
export function lightingCanvasSize(media: Size): { width: number; height: number } {
  const scale = Math.min(1, MAX_LIGHTING_EDGE / Math.max(media.w, media.h));
  return {
    width: Math.max(1, Math.round(media.w * scale)),
    height: Math.max(1, Math.round(media.h * scale)),
  };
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
  if (!lighting.bakedLighting) {
    ctx.globalCompositeOperation = 'lighter';
    for (const light of lighting.lights) {
      const polygon = visibilityPolygon(light.x, light.y, light.range, lighting.segments);
      if (polygon.length < 6) continue;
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
    }
  }
  if (tint) {
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = tint;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.globalCompositeOperation = 'source-over';
}
