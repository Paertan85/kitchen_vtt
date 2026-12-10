// A map's own grid (measured by the GM, or read from its file name) and
// measuring on it. Spell areas placed on the grid are in areas.ts.
//
// Pure functions with no DOM access: the main process uses the validators for
// everything that arrives over IPC or from a project file, and both windows
// use the geometry. All coordinates are map natural pixels, unrotated.

import type {
  DiagonalRule,
  GridColor,
  GridShown,
  GridStyle,
  MapGrid,
  MovementRule,
  Point,
} from '../types/map';

export const DEFAULT_FEET_PER_CELL = 5;

/** Show grid's modes, in the order a click steps through them */
export const GRID_SHOWN_MODES: readonly GridShown[] = ['off', 'players', 'both'];
export const isGridShown = (value: unknown): value is GridShown =>
  GRID_SHOWN_MODES.includes(value as GridShown);

// ─── How the grid is drawn ────────────────────────────────────────────────────
// Mini Gridder's line styles: black, white or grey lines, or Invert, a white
// line blended with `difference`, so each pixel under it moves toward its
// opposite colour by the opacity. Invert suits maps that change brightness
// from room to room, but fades on mid-grey floors.

/** The grid colours, in the order Settings shows them */
export const GRID_COLORS: readonly GridColor[] = ['white', 'black', 'gray', 'invert'];
export const isGridColor = (value: unknown): value is GridColor => GRID_COLORS.includes(value as GridColor);
export const GRID_COLOR_LABELS: Record<GridColor, string> = {
  white: 'White',
  black: 'Black',
  gray: 'Gray',
  invert: 'Invert',
};

/** The grid's line widths, in screen pixels: past 4 the map starts to look like a spreadsheet */
export const GRID_WIDTHS: readonly number[] = [1, 2, 3, 4];
export const isGridWidth = (value: unknown): value is number => GRID_WIDTHS.includes(value as number);

const GRID_RGB: Record<GridColor, string> = {
  white: '255 255 255',
  black: '0 0 0',
  gray: '128 128 128',
  invert: '255 255 255',
};

/** The SVG stroke colour a grid style draws with, and the blend mode its lines need. */
export const gridStroke = (style: GridStyle) => ({
  stroke: `rgb(${GRID_RGB[style.color]} / ${style.opacity})`,
  blend: style.color === 'invert' ? ('difference' as const) : undefined,
});

/**
 * The path of one pattern tile's lines, `width` units wide along its top and
 * left edges: the line starts on the grid line and runs right and down, as a
 * 1 px line always has. One path, so the corner where they cross isn't drawn twice.
 */
export const gridTilePath = (cell: number, width: number) => `M0 ${width / 2}H${cell}M${width / 2} 0V${cell}`;

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** A valid grid, or null. Offsets are wrapped into 0..cell. */
export function normalizeGrid(value: unknown): MapGrid | null {
  if (!value || typeof value !== 'object') return null;
  const { cell, offsetX, offsetY, feetPerCell } = value as Record<string, unknown>;
  if (!finite(cell) || cell < 2 || cell > 100_000) return null;
  if (!finite(feetPerCell) || feetPerCell <= 0 || feetPerCell > 1000) return null;
  const wrap = (offset: unknown) => (finite(offset) ? ((offset % cell) + cell) % cell : 0);
  return { cell, offsetX: wrap(offsetX), offsetY: wrap(offsetY), feetPerCell };
}

// ─── Grid size from a file or folder name ─────────────────────────────────────
// The same rules as Mini Gridder: `forest_32x32`, `[27 x 19]`, `(40×40)` give
// the squares across × down, `300PPI` the pixels per square.

/** Smallest and largest square, in pixels, a name may give */
const NAME_MIN_CELL = 8;
const NAME_MAX_CELL = 1000;
/** Width- and height-based square sizes may differ by this much and still fit */
const NAME_FIT_TOLERANCE = 0.02;
/** The file name, then its folder, then up to two folders above it */
export const NAME_FOLDER_LEVELS = 3;

// A number not continuing another one, `x` or `×`, a number not running into
// a version-like `.N`, and not marked `px` (an image size, not squares)
const NAME_PAIR = /(?<![\d.])(\d+(?:\.\d+)?) *[xX×] *(\d+(?:\.\d+)?)(?!\d|\.\d| *px)/gi;
const NAME_PPI = /(?<![\d.])(\d+(?:\.\d+)?) *ppi/i;

const inCellRange = (cell: number) => cell >= NAME_MIN_CELL && cell <= NAME_MAX_CELL;
const relDiff = (a: number, b: number) => Math.abs(a - b) / Math.max(a, b);

/**
 * The square size in pixels one name gives a `width` × `height` image, or
 * null. A pair may be read across × down or down × across, whichever fits the
 * image; a pair that is the image's own pixel size is skipped. Of several that
 * fit, the last one in the name wins. A pair that fits neither way is not used.
 */
function cellFromPairs(name: string, width: number, height: number): number | null {
  let cell: number | null = null;
  for (const match of name.matchAll(NAME_PAIR)) {
    const a = Number(match[1]);
    const b = Number(match[2]);
    if (!(a > 0 && b > 0)) continue;
    if ((a === width && b === height) || (a === height && b === width)) continue;
    for (const [across, down] of [
      [a, b],
      [b, a],
    ]) {
      const cellW = width / across;
      if (inCellRange(cellW) && relDiff(cellW, height / down) <= NAME_FIT_TOLERANCE) {
        cell = cellW;
        break;
      }
    }
  }
  return cell;
}

/**
 * The square size in pixels that a map's names give, or null. `names` holds
 * the file name without its extension, then the folders above it, nearest
 * first. A squares count anywhere wins over a PPI value; nearer names win
 * over farther ones.
 */
export function cellFromNames(names: readonly string[], width: number, height: number): number | null {
  if (!(width > 0 && height > 0)) return null;
  const searched = names.slice(0, NAME_FOLDER_LEVELS + 1);
  for (const name of searched) {
    const cell = cellFromPairs(name, width, height);
    if (cell !== null) return cell;
  }
  for (const name of searched) {
    const ppi = NAME_PPI.exec(name);
    if (ppi && inCellRange(Number(ppi[1]))) return Number(ppi[1]);
  }
  return null;
}

// ─── Grids that fit the image size ────────────────────────────────────────────
// As Mini Gridder does: most battle maps are a whole number of squares across
// and down, so the square sizes that fit both ways are few, and the GM steps
// through them until the grid lines up, instead of measuring.

/** A grid of whole squares across and down an image, starting at its top-left corner. */
export interface GridFit {
  across: number;
  down: number;
  /** The square's side, in map pixels */
  cell: number;
}

/** Smallest square a fit may have, in pixels: below this, almost any count fits */
const FIT_MIN_CELL = 16;
/**
 * How far the squares may end from the far edge, in pixels: a map scaled to
 * a size that isn't a whole number of pixels per square is rounded by up to
 * half a pixel each way.
 */
const FIT_SLACK_PX = 1;

/**
 * The grids of whole squares that fit a `width` × `height` image both ways,
 * fewest squares first. For each count across, the count down is the nearest
 * whole number; it fits when the squares then end within FIT_SLACK_PX of the
 * bottom edge. The square is the average of the two sizes.
 */
export function gridFits(width: number, height: number): GridFit[] {
  if (!(width > 0 && height > 0)) return [];
  const fits: GridFit[] = [];
  const most = Math.floor(Math.max(width, height) / FIT_MIN_CELL);
  for (let across = 1; across <= most; across++) {
    const cellW = width / across;
    const down = Math.round(height / cellW);
    if (down < 1) continue;
    const cellH = height / down;
    const cell = (cellW + cellH) / 2;
    if (cell < FIT_MIN_CELL || Math.abs(down * cellW - height) > FIT_SLACK_PX) continue;
    fits.push({ across, down, cell });
  }
  return fits;
}

/** The fit whose square is nearest `cell` in size (by ratio), or -1 when there are none. */
export function nearestFit(fits: readonly GridFit[], cell: number): number {
  let best = -1;
  let bestDistance = Infinity;
  fits.forEach((fit, index) => {
    const distance = Math.abs(Math.log(fit.cell / cell));
    if (distance < bestDistance) {
      best = index;
      bestDistance = distance;
    }
  });
  return best;
}

/** The grid a fit gives, with `feetPerCell` feet per square, or null when the feet aren't valid. */
export const gridFromFit = (fit: GridFit, feetPerCell: number): MapGrid | null =>
  normalizeGrid({ cell: fit.cell, offsetX: 0, offsetY: 0, feetPerCell });

/** A square size as the GM typed it: squares across the map, or pixels per square. */
export interface TypedSize {
  field: 'across' | 'cell';
  value: string;
}

/** The square size, in pixels, that a typed size gives a map `width` pixels across (NaN or Infinity if it isn't a number). */
export const typedCell = (typed: TypedSize, width: number) =>
  typed.field === 'cell' ? parseFloat(typed.value) : width / parseFloat(typed.value);

/**
 * The grid a typed square size gives: `cell` pixels per square, lined up on
 * `corner` (a corner of a square the GM clicked), or on the map's top-left
 * corner. Null when the size or the feet aren't valid.
 */
export const gridFromSize = (cell: number, corner: Point | null, feetPerCell: number): MapGrid | null =>
  normalizeGrid({ cell, offsetX: corner?.x ?? 0, offsetY: corner?.y ?? 0, feetPerCell });

/** The grid squares across × down a map holds, for showing in the library. */
export const gridSquares = (grid: MapGrid, width: number, height: number) =>
  width > 0 && height > 0
    ? `${Math.round((width / grid.cell) * 10) / 10} × ${Math.round((height / grid.cell) * 10) / 10}`
    : null;

/**
 * Measure a grid from two clicked corners `squares` squares apart. Corners on
 * a diagonal average both axes; corners along one line use that axis.
 */
export function gridFromCorners(a: Point, b: Point, squares: number, feetPerCell: number): MapGrid | null {
  if (!(squares > 0) || !(feetPerCell > 0)) return null;
  const dx = Math.abs(b.x - a.x);
  const dy = Math.abs(b.y - a.y);
  const longer = Math.max(dx, dy);
  const diagonal = Math.min(dx, dy) > longer * 0.5;
  const cell = (diagonal ? (dx + dy) / 2 : longer) / squares;
  return normalizeGrid({ cell, offsetX: Math.min(a.x, b.x), offsetY: Math.min(a.y, b.y), feetPerCell });
}

/** The centre of the grid square containing `point`. */
export function snapToCell(point: Point, grid: MapGrid): Point {
  const snap = (value: number, offset: number) =>
    offset + (Math.floor((value - offset) / grid.cell) + 0.5) * grid.cell;
  return { x: snap(point.x, grid.offsetX), y: snap(point.y, grid.offsetY) };
}

/** The grid intersection nearest `point`. */
export function snapToCorner(point: Point, grid: MapGrid): Point {
  const snap = (value: number, offset: number) =>
    offset + Math.round((value - offset) / grid.cell) * grid.cell;
  return { x: snap(point.x, grid.offsetX), y: snap(point.y, grid.offsetY) };
}

export const MOVEMENT_RULES: readonly MovementRule[] = ['alternate', 'uniform'];
export const DEFAULT_MOVEMENT_RULE: MovementRule = 'alternate';
/** The Settings dialog's names for the Movement ruler's rules */
export const MOVEMENT_LABELS: Record<MovementRule, string> = {
  alternate: '5/10 diagonals',
  uniform: 'Every square',
};
/** How each rule counts, for tooltips */
export const MOVEMENT_TITLES: Record<MovementRule, string> = {
  alternate: 'every second diagonal square counts double: 5, 10, 5 ft…',
  uniform: 'diagonal squares count like any other',
};
export const isMovementRule = (value: unknown): value is MovementRule =>
  MOVEMENT_RULES.includes(value as MovementRule);

/** The most points a measured path can have */
export const MAX_RULER_POINTS = 100;

/**
 * The length in feet of a path through `points` (map pixels). The rules that
 * count squares count the squares moved from the one holding each point to
 * the one holding the next, and the 5/10 rule counts diagonals across the
 * whole path, so two single diagonal steps round a corner are 5 + 10 ft. A
 * straight line is rounded to the foot.
 */
export function measurePathFeet(points: readonly Point[], grid: MapGrid, rule: DiagonalRule): number {
  if (rule === 'straight') {
    let pixels = 0;
    for (let i = 1; i < points.length; i++) {
      pixels += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    }
    return Math.round(pixelsToFeet(pixels, grid));
  }
  const square = (value: number, offset: number) => Math.floor((value - offset) / grid.cell);
  let straight = 0;
  let diagonal = 0;
  for (let i = 1; i < points.length; i++) {
    const dx = Math.abs(square(points[i].x, grid.offsetX) - square(points[i - 1].x, grid.offsetX));
    const dy = Math.abs(square(points[i].y, grid.offsetY) - square(points[i - 1].y, grid.offsetY));
    diagonal += Math.min(dx, dy);
    straight += Math.max(dx, dy) - Math.min(dx, dy);
  }
  const squares = rule === 'uniform' ? straight + diagonal : straight + diagonal + Math.floor(diagonal / 2);
  return squares * grid.feetPerCell;
}

/** The distance in feet from `a` to `b` (map pixels); see `measurePathFeet`. */
export const measureFeet = (a: Point, b: Point, grid: MapGrid, rule: DiagonalRule) =>
  measurePathFeet([a, b], grid, rule);

export const feetToPixels = (feet: number, grid: MapGrid) => (feet / grid.feetPerCell) * grid.cell;
export const pixelsToFeet = (pixels: number, grid: MapGrid) => (pixels / grid.cell) * grid.feetPerCell;
