// Fog stops at walls: the part of a fog mask a stroke or shape may change,
// worked out once when it ends. The walls, closed doors and windows
// (blockingSegments in scene.ts) are drawn into a grid of mask pixels, and
// the space around the point the stroke started from is filled up to them,
// within the box the stroke covers; the stroke then changes the mask only
// there, so revealing one room doesn't spill into the next.
//
// Pure functions on typed arrays, with no DOM access, so they can be tested
// in Node; useFog turns the result into a canvas.

/**
 * A wall pixel counts as inside the region when a region pixel is this close
 * (in mask pixels, either way), so revealing a room reveals up to its walls,
 * with no fogged seam along them. The walls are drawn 2 pixels thick.
 */
const WALL_REACH = 2;

/** A rectangle of mask pixels: left, top, and the first column and row past it. */
export interface PixelBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * Clip the segment (x1, y1)–(x2, y2) to the box [minX, maxX] × [minY, maxY]
 * (Liang–Barsky); null when none of it is inside.
 */
function clipSegment(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): [number, number, number, number] | null {
  const dx = x2 - x1;
  const dy = y2 - y1;
  let t0 = 0;
  let t1 = 1;
  const edges: [number, number][] = [
    [-dx, x1 - minX],
    [dx, maxX - x1],
    [-dy, y1 - minY],
    [dy, maxY - y1],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const t = q / p;
    if (p < 0) {
      if (t > t1) return null;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return null;
      if (t < t1) t1 = t;
    }
  }
  return [x1 + t0 * dx, y1 + t0 * dy, x1 + t1 * dx, y1 + t1 * dy];
}

/**
 * The walls as a `width` × `height` grid of mask pixels, 1 where a wall is.
 * `segments` are in map pixels (x1, y1, x2, y2, …), scaled by `scaleX` and
 * `scaleY` to the mask. Each line is drawn 8-connected and 2 pixels thick, so
 * a 4-connected fill can't slip through a diagonal, and a gap of under a mask
 * pixel between a wall and a door (rounding in the export) is closed.
 */
export function rasterizeWalls(
  segments: ArrayLike<number>,
  width: number,
  height: number,
  scaleX: number,
  scaleY: number,
  out?: Uint8Array,
): Uint8Array {
  const blocked = out && out.length === width * height ? out : new Uint8Array(width * height);
  blocked.fill(0);
  const mark = (x: number, y: number) => {
    for (let oy = 0; oy < 2; oy++) {
      const row = y + oy;
      if (row < 0 || row >= height) continue;
      for (let ox = 0; ox < 2; ox++) {
        const col = x + ox;
        if (col >= 0 && col < width) blocked[row * width + col] = 1;
      }
    }
  };
  for (let i = 0; i + 3 < segments.length; i += 4) {
    const clipped = clipSegment(
      segments[i] * scaleX,
      segments[i + 1] * scaleY,
      segments[i + 2] * scaleX,
      segments[i + 3] * scaleY,
      -1,
      -1,
      width,
      height,
    );
    if (!clipped) continue;
    // Bresenham between the pixels the ends fall in, half a pixel up and left:
    // the 2-pixel band then lies across the true line, not beside it, so a
    // point just past a wall is never on the wall's pixels
    let x = Math.floor(clipped[0] - 0.5);
    let y = Math.floor(clipped[1] - 0.5);
    const xEnd = Math.floor(clipped[2] - 0.5);
    const yEnd = Math.floor(clipped[3] - 0.5);
    const dx = Math.abs(xEnd - x);
    const dy = -Math.abs(yEnd - y);
    const stepX = x < xEnd ? 1 : -1;
    const stepY = y < yEnd ? 1 : -1;
    let error = dx + dy;
    for (;;) {
      mark(x, y);
      if (x === xEnd && y === yEnd) break;
      const twice = 2 * error;
      if (twice >= dy) {
        error += dy;
        x += stepX;
      }
      if (twice <= dx) {
        error += dx;
        y += stepY;
      }
    }
  }
  return blocked;
}

/**
 * The open pixel in `box` whose middle is nearest the point (x, y) (mask
 * pixels, not rounded), out to `reach` pixels: a stroke that starts on a wall
 * line counts from the side of it the point is on. A point on the box's edge
 * counts as inside it. Null when the point is outside the box or every pixel
 * near it is wall.
 */
function openPixelNear(
  blocked: Uint8Array,
  width: number,
  box: PixelBox,
  x: number,
  y: number,
  reach = 3,
): { col: number; row: number } | null {
  if (x < box.x0 || y < box.y0 || x > box.x1 || y > box.y1) return null;
  const px = Math.min(x, box.x1 - 1e-6);
  const py = Math.min(y, box.y1 - 1e-6);
  const col0 = Math.floor(px);
  const row0 = Math.floor(py);
  if (!blocked[row0 * width + col0]) return { col: col0, row: row0 };
  let best: { col: number; row: number } | null = null;
  let bestDistance = Infinity;
  for (let row = Math.max(box.y0, row0 - reach); row <= Math.min(box.y1 - 1, row0 + reach); row++) {
    for (let col = Math.max(box.x0, col0 - reach); col <= Math.min(box.x1 - 1, col0 + reach); col++) {
      if (blocked[row * width + col]) continue;
      const distance = (col + 0.5 - px) ** 2 + (row + 0.5 - py) ** 2;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = { col, row };
      }
    }
  }
  return best;
}

/**
 * Fill the space around mask pixel (x, y) up to the walls (4-connected, so a
 * diagonal wall holds), inside `box` only: the part of the mask a stroke or
 * shape can have changed, so the fill costs what the stroke covers, not the
 * whole room (or the whole map, outdoors). A wall that cuts across the box
 * stops it even where it could go round outside the box: the stroke changes
 * only what is on its own side within reach. `blocked` is the whole mask
 * (`width` pixels a row); the result is the box's own, a row of its width
 * after another: 1 in the region, 0 elsewhere. Null when there is no open
 * pixel at the point. A scanline fill with its own stack, never recursion.
 */
export function floodRegion(
  blocked: Uint8Array,
  width: number,
  box: PixelBox,
  x: number,
  y: number,
): Uint8Array | null {
  const start = openPixelNear(blocked, width, box, x, y);
  if (start === null) return null;
  const boxWidth = box.x1 - box.x0;
  const boxHeight = box.y1 - box.y0;
  const region = new Uint8Array(boxWidth * boxHeight);
  let stack = new Int32Array(1024);
  let top = 0;
  const push = (index: number) => {
    if (top === stack.length) {
      const grown = new Int32Array(stack.length * 2);
      grown.set(stack);
      stack = grown;
    }
    stack[top++] = index;
  };
  // `index` is the box's; the wall under it is at the same place on the whole mask
  const open = (index: number) => {
    if (region[index] !== 0) return false;
    const row = Math.floor(index / boxWidth);
    return blocked[(box.y0 + row) * width + box.x0 + (index - row * boxWidth)] === 0;
  };
  push((start.row - box.y0) * boxWidth + (start.col - box.x0));
  while (top > 0) {
    const index = stack[--top];
    if (!open(index)) continue;
    const row = Math.floor(index / boxWidth);
    const rowStart = row * boxWidth;
    let left = index;
    while (left > rowStart && open(left - 1)) left--;
    let right = index;
    while (right < rowStart + boxWidth - 1 && open(right + 1)) right++;
    region.fill(1, left, right + 1);
    // Seed each open run in the rows above and below
    for (const next of [row - 1, row + 1]) {
      if (next < 0 || next >= boxHeight) continue;
      const shift = (next - row) * boxWidth;
      let inRun = false;
      for (let at = left + shift; at <= right + shift; at++) {
        if (open(at)) {
          if (!inRun) push(at);
          inRun = true;
        } else inRun = false;
      }
    }
  }
  return region;
}

/**
 * The region (floodRegion's, for `box`) as RGBA for a canvas the box's size:
 * opaque where the stroke may change the mask (the filled region, and the
 * walls along it, see WALL_REACH), clear elsewhere.
 */
export function regionPixels(
  region: Uint8Array,
  blocked: Uint8Array,
  width: number,
  box: PixelBox,
): Uint8ClampedArray<ArrayBuffer> {
  const boxWidth = box.x1 - box.x0;
  const boxHeight = box.y1 - box.y0;
  const pixels = new Uint8ClampedArray(Math.max(0, boxWidth * boxHeight * 4));
  for (let y = 0; y < boxHeight; y++) {
    for (let x = 0; x < boxWidth; x++) {
      const index = y * boxWidth + x;
      let inside = region[index] === 1;
      if (!inside && blocked[(box.y0 + y) * width + box.x0 + x]) {
        for (let oy = -WALL_REACH; oy <= WALL_REACH && !inside; oy++) {
          const row = y + oy;
          if (row < 0 || row >= boxHeight) continue;
          for (let ox = -WALL_REACH; ox <= WALL_REACH; ox++) {
            const col = x + ox;
            if (col >= 0 && col < boxWidth && region[row * boxWidth + col] === 1) {
              inside = true;
              break;
            }
          }
        }
      }
      if (inside) pixels[index * 4 + 3] = 255;
    }
  }
  return pixels;
}

/**
 * The mask pixels a stroke or shape can have changed: the bounds of `points`
 * (map pixels) grown by `radius`, scaled to the mask and kept on it. Null
 * when that is off the mask.
 */
export function pixelBox(
  points: readonly { x: number; y: number }[],
  radius: number,
  width: number,
  height: number,
  scaleX: number,
  scaleY: number,
): PixelBox | null {
  if (points.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  // A pixel more each way for the brush's soft edge
  const box = {
    x0: Math.max(0, Math.floor((minX - radius) * scaleX) - 1),
    y0: Math.max(0, Math.floor((minY - radius) * scaleY) - 1),
    x1: Math.min(width, Math.ceil((maxX + radius) * scaleX) + 2),
    y1: Math.min(height, Math.ceil((maxY + radius) * scaleY) + 2),
  };
  return box.x1 > box.x0 && box.y1 > box.y0 ? box : null;
}
