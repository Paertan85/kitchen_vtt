// Tokens: figures on the map that players see (the Tokens tool), for groups
// that put some or all of their figures on the screen instead of the table.
// A token shows a picture from the token library, or is a plain disc in a
// colour with its name in it.
//
// On a map with a grid a token is a creature size (Tiny to Gargantuan) and,
// while Snap is on, sits on the squares it covers as markers do. Without a
// grid its size is a radius in map pixels, like the fog brush. Players see
// every token that isn't hidden, under the fog, so a token in a fogged part
// of the map isn't seen; a name only when the GM shows it.
//
// Pure functions with no DOM access: the main process validates with them
// everything that arrives over IPC or from a project file, and both windows
// draw and edit tokens with them. All coordinates are map natural pixels,
// unrotated.

import type { MapGrid, MapToken, PlayerToken, Point, TokenColor } from '../types/map';
import { FRAME_COLOR_STYLES } from './frameColors';
import { snapToCell, snapToCorner } from './grid';
import { isLibraryId } from './settings';

/** Tokens a map can have */
export const MAX_TOKENS = 100;
/** The longest name a token on a map keeps */
export const MAX_TOKEN_NAME = 40;
/** A token picture is shrunk to at most this many pixels across when it is added */
export const MAX_TOKEN_PICTURE = 512;
/** Library ids of token pictures start with this (libraryStore.ts makes them) */
export const TOKEN_ID_PREFIX = 't_';

/** On a grid: the creature sizes, in squares across */
export const TOKEN_SIZES: readonly { squares: number; label: string }[] = [
  { squares: 0.5, label: 'Tiny' },
  { squares: 1, label: 'Medium' },
  { squares: 2, label: 'Large' },
  { squares: 3, label: 'Huge' },
  { squares: 4, label: 'Gargantuan' },
];
const SQUARES = TOKEN_SIZES.map((size) => size.squares);
export const DEFAULT_TOKEN_SQUARES = 1;
/** Without a grid: a radius in map pixels, in the fog brush's range and steps */
export const MIN_TOKEN_RADIUS = 10;
export const MAX_TOKEN_RADIUS = 600;
export const TOKEN_RADIUS_STEP = 10;
export const DEFAULT_TOKEN_RADIUS = 40;
/** Largest radius a saved token may have */
const MAX_SAVED_RADIUS = 1_000_000;
const TOKEN_ID = /^[A-Za-z0-9_-]{1,32}$/;

export const TOKEN_COLORS: readonly TokenColor[] = ['none', 'white', 'red', 'blue', 'green', 'yellow'];
/** A new token's colour (a picture's ring) unless the GM picks another */
export const DEFAULT_TOKEN_COLOR: TokenColor = 'white';

/**
 * Label, and the colour as space-separated RGB: the markers' colours, white,
 * and a mid grey for a plain token with none.
 */
export const TOKEN_STYLES: Record<TokenColor, { label: string; rgb: string }> = {
  none: { label: 'None', rgb: '128 128 128' },
  white: { label: 'White', rgb: '240 240 240' },
  red: { label: 'Red', rgb: FRAME_COLOR_STYLES.crimson.rgb },
  blue: { label: 'Blue', rgb: FRAME_COLOR_STYLES.sky.rgb },
  green: { label: 'Green', rgb: '69 182 73' },
  yellow: { label: 'Yellow', rgb: FRAME_COLOR_STYLES.gold.rgb },
};

export const isTokenColor = (value: unknown): value is TokenColor =>
  TOKEN_COLORS.includes(value as TokenColor);

/** A token picture's library id. */
export const isTokenLibraryId = (value: unknown): value is string =>
  isLibraryId(value) && value.startsWith(TOKEN_ID_PREFIX);

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export const newTokenId = () => `o${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A name as a token keeps it: trimmed, at most MAX_TOKEN_NAME characters, '' for anything else. */
export const cleanTokenName = (value: unknown) =>
  typeof value === 'string' ? value.trim().slice(0, MAX_TOKEN_NAME) : '';

/** A rotation as a token keeps it: the nearest multiple of 45°, 0 to 315. */
export const cleanTokenRotation = (value: unknown) =>
  finite(value) ? (((Math.round(value / 45) * 45) % 360) + 360) % 360 : 0;

/**
 * Valid tokens only, at most MAX_TOKENS, with unique ids and a positive size.
 * A colour this version doesn't have (from a newer version or a fork) shows
 * as none; a picture id that isn't one makes it a plain token.
 */
export function normalizeTokens(value: unknown): MapToken[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const tokens: MapToken[] = [];
  for (const raw of value) {
    if (tokens.length >= MAX_TOKENS) break;
    const entry = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const { id, x, y, radius } = entry;
    if (typeof id !== 'string' || !TOKEN_ID.test(id) || seen.has(id)) continue;
    if (!finite(x) || !finite(y) || !finite(radius) || radius <= 0) continue;
    seen.add(id);
    tokens.push({
      id,
      ...(isTokenLibraryId(entry.tokenId) ? { tokenId: entry.tokenId } : {}),
      x,
      y,
      radius: Math.min(radius, MAX_SAVED_RADIUS),
      name: cleanTokenName(entry.name),
      color: isTokenColor(entry.color) ? entry.color : 'none',
      rotation: cleanTokenRotation(entry.rotation),
      ...(entry.hidden === true ? { hidden: true } : {}),
      ...(entry.defeated === true ? { defeated: true } : {}),
      ...(entry.nameShown === true ? { nameShown: true } : {}),
    });
  }
  return tokens;
}

/** A token as players see it: its name only when the GM shows it. */
const asPlayerToken = (token: MapToken, name: string): PlayerToken => ({
  id: token.id,
  ...(token.tokenId ? { tokenId: token.tokenId } : {}),
  x: token.x,
  y: token.y,
  radius: token.radius,
  name,
  color: token.color,
  rotation: token.rotation,
  ...(token.defeated ? { defeated: true } : {}),
});

/** What the player screen gets: the tokens that aren't hidden, each name only if it is shown. */
export const toPlayerTokens = (tokens: readonly MapToken[]): PlayerToken[] =>
  tokens
    .filter((token) => !token.hidden)
    .map((token) => asPlayerToken(token, token.nameShown ? token.name : ''));

/** Player tokens sent over IPC, checked: valid ones only, and none that is hidden. */
export const normalizePlayerTokens = (value: unknown): PlayerToken[] =>
  normalizeTokens(value)
    .filter((token) => !token.hidden)
    .map((token) => asPlayerToken(token, token.name));

// ─── Size and place ───────────────────────────────────────────────────────────

/** The creature size nearest `squares`. */
const nearestSquares = (squares: number) =>
  SQUARES.reduce((best, each) => (Math.abs(each - squares) < Math.abs(best - squares) ? each : best));

/** The size the GM picks: a creature size in squares on a map with a grid, else a radius in map pixels. */
export const clampTokenSize = (size: number, grid: MapGrid | null) =>
  grid
    ? nearestSquares(size)
    : clamp(Math.round(size / TOKEN_RADIUS_STEP) * TOKEN_RADIUS_STEP, MIN_TOKEN_RADIUS, MAX_TOKEN_RADIUS);

/** A token's radius in map pixels for a size as clampTokenSize gives it. */
export const tokenRadius = (size: number, grid: MapGrid | null) => (grid ? (size * grid.cell) / 2 : size);

/** A token's size as the GM picks it: its creature size on a grid, else its radius. */
export const tokenSize = (token: Pick<MapToken, 'radius'>, grid: MapGrid | null) =>
  clampTokenSize(grid ? (token.radius * 2) / grid.cell : token.radius, grid);

/** The creature size's name, such as Large, for a size in squares. */
export const tokenSizeLabel = (squares: number) =>
  TOKEN_SIZES.find((size) => size.squares === nearestSquares(squares))?.label ?? '';

/**
 * Where a token of `radius` put down at `point` goes. With `snap` on a map
 * with a grid, onto the squares it covers: an odd number across centres in a
 * square, an even number on a corner, and a Tiny one in a quarter of a
 * square. Otherwise just there.
 */
export function placeToken(point: Point, radius: number, grid: MapGrid | null, snap: boolean): Point {
  if (!grid || !snap) return { x: point.x, y: point.y };
  const squares = tokenSize({ radius }, grid);
  if (squares < 1) return snapToCell(point, { ...grid, cell: grid.cell / 2 });
  return squares % 2 === 1 ? snapToCell(point, grid) : snapToCorner(point, grid);
}

// ─── Shared squares ───────────────────────────────────────────────────────────

/** A token as it is drawn: where, and how big, once it shares its spot */
export interface ShownToken<T> {
  token: T;
  x: number;
  y: number;
  radius: number;
}

/** Two tokens are on the same spot when their centres are this close, as a part of their radius */
const SAME_SPOT = 0.02;
/** Two at the most that fit, corner to corner: each 2 − √2 of the space across */
const PAIR = 2 - Math.SQRT2;
/**
 * Where tokens sharing a spot go, for two, three and four: the centre's
 * offset and the radius, as parts of the token's own radius. Two go corner
 * to corner, three two above and one below, four one in each quarter.
 */
const SHARED_LAYOUTS: readonly (readonly [number, number, number][])[] = [
  [
    [PAIR - 1, PAIR - 1, PAIR],
    [1 - PAIR, 1 - PAIR, PAIR],
  ],
  [
    [-0.5, -0.5, 0.5],
    [0.5, -0.5, 0.5],
    [0, 0.5, 0.5],
  ],
  [
    [-0.5, -0.5, 0.5],
    [0.5, -0.5, 0.5],
    [-0.5, 0.5, 0.5],
    [0.5, 0.5, 0.5],
  ],
];

const sameSpot = (a: Pick<MapToken, 'x' | 'y' | 'radius'>, b: Pick<MapToken, 'x' | 'y' | 'radius'>) => {
  const near = a.radius * SAME_SPOT;
  return Math.abs(a.radius - b.radius) <= near && Math.abs(a.x - b.x) <= near && Math.abs(a.y - b.y) <= near;
};

/**
 * Tokens as they are drawn, bottom first: larger tokens under smaller ones,
 * else in the order they were put down. With `share` (a map with a grid),
 * two to four tokens of one size on the same spot share it, each shrunk into
 * its own part, so none hides another: such as four Medium tokens on one of
 * the squares a Large one covers. A fifth or more goes over the first ones.
 * Without it, tokens overlap as they were put down. Only how they are drawn
 * (and hit): where they are kept doesn't change.
 */
export function arrangeTokens<T extends Pick<MapToken, 'x' | 'y' | 'radius'>>(
  tokens: readonly T[],
  share: boolean,
): ShownToken<T>[] {
  const groups: T[][] = [];
  const groupOf = new Map<T, T[]>();
  for (const token of tokens) {
    const group = share ? groups.find(([first]) => sameSpot(first, token)) : undefined;
    if (group) group.push(token);
    else groups.push([token]);
    groupOf.set(token, group ?? groups[groups.length - 1]);
  }
  const shown = tokens.map((token): ShownToken<T> => {
    const group = groupOf.get(token) ?? [token];
    if (group.length < 2) return { token, x: token.x, y: token.y, radius: token.radius };
    const layout = SHARED_LAYOUTS[Math.min(group.length, 4) - 2];
    const [dx, dy, part] = layout[group.indexOf(token) % layout.length];
    const [first] = group;
    return {
      token,
      x: first.x + dx * first.radius,
      y: first.y + dy * first.radius,
      radius: part * first.radius,
    };
  });
  // Stable: tokens of one size keep their order
  return shown.sort((a, b) => b.token.radius - a.token.radius);
}

/** A token is never drawn smaller than this (screen px), however far the view is zoomed out */
const MIN_SHOWN_RADIUS_PX = 6;

/** The smallest radius (map px) a token is drawn and hit at, at `displayScale` screen px per map px. */
export const tokenMinRadius = (displayScale: number) => MIN_SHOWN_RADIUS_PX / displayScale;

/**
 * The topmost token at `point`, with `margin` map pixels to spare; null if
 * none. `tokens` are bottom first, where they are drawn (arrangeTokens).
 * Tokens smaller than `minRadius` count as that big, as they are drawn.
 */
export function tokenAt<T extends Pick<MapToken, 'x' | 'y' | 'radius'>>(
  tokens: readonly T[],
  point: Point,
  margin: number,
  minRadius = 0,
): T | null {
  for (let i = tokens.length - 1; i >= 0; i--) {
    const token = tokens[i];
    const reach = Math.max(token.radius, minRadius) + margin;
    if (Math.hypot(point.x - token.x, point.y - token.y) <= reach) return token;
  }
  return null;
}

// ─── Names ────────────────────────────────────────────────────────────────────

/**
 * The name a new token gets. A picture's token takes the picture's name, and
 * a copy of one already on the map a number after it, from 2 ("Goblin",
 * "Goblin 2", "Goblin 3"), the lowest not in use. A plain token gets the
 * lowest number not yet a token's name: 1, 2, 3…
 */
export function nextTokenName(tokens: readonly MapToken[], base: string): string {
  const used = new Set(tokens.map((token) => token.name));
  const stem = cleanTokenName(base).slice(0, MAX_TOKEN_NAME - 4);
  if (!stem) {
    for (let n = 1; ; n++) if (!used.has(String(n))) return String(n);
  }
  if (!used.has(stem)) return stem;
  for (let n = 2; ; n++) if (!used.has(`${stem} ${n}`)) return `${stem} ${n}`;
}

/** The most characters a name may have to be drawn inside a plain token; a longer one goes beneath it. */
const INSIDE_NAME = 3;

/** Whether a token's name is drawn inside it (a plain token's short name, such as "3") rather than beneath. */
export const nameInside = (token: Pick<MapToken, 'name'>, plain: boolean) =>
  plain && token.name.length > 0 && token.name.length <= INSIDE_NAME;

// ─── Editing ──────────────────────────────────────────────────────────────────

/** With a new token on top; unchanged when the map already has MAX_TOKENS. */
export const addToken = (tokens: MapToken[], token: MapToken): MapToken[] =>
  tokens.length >= MAX_TOKENS ? tokens : [...tokens, token];

/** With one token changed by `change`. */
export const changeToken = (
  tokens: MapToken[],
  id: string,
  change: (token: MapToken) => MapToken,
): MapToken[] => tokens.map((token) => (token.id === id ? change(token) : token));

export const removeToken = (tokens: MapToken[], id: string): MapToken[] =>
  tokens.filter((token) => token.id !== id);

/** A yes-or-no field set or left out, so saved tokens only carry the ones that are on. */
export function withFlag(token: MapToken, flag: 'hidden' | 'defeated' | 'nameShown', on: boolean): MapToken {
  const { [flag]: _old, ...rest } = token;
  return on ? { ...rest, [flag]: true } : rest;
}

/**
 * A token made `size` (as clampTokenSize gives it). Snapped, it keeps to the
 * squares it covers: between an odd and an even number of squares it moves
 * half a square, to an even size always down and right, back to an odd size
 * always up and left. Made Tiny, it goes in the quarter down and right of
 * its middle, and from Tiny back onto the square or corner that quarter is
 * in. So any size and back again puts it where it was, Tiny or not.
 */
export function resizeToken(token: MapToken, size: number, grid: MapGrid | null, snap: boolean): MapToken {
  const clean = clampTokenSize(size, grid);
  const radius = tokenRadius(clean, grid);
  if (!grid || !snap) return { ...token, radius };
  const quarter = grid.cell / 4;
  // Each nudge leaves the point inside a square (or a quarter), never on the
  // line between two, so the snap after it can't go either way
  const nudge = tokenSize(token, grid) < 1 ? 0 : clean < 1 ? quarter : clean % 2 === 0 ? quarter : -quarter;
  return { ...token, ...placeToken({ x: token.x + nudge, y: token.y + nudge }, radius, grid, snap), radius };
}

/** Whether two lists hold the same tokens, field for field, in the same order (an edit that changed nothing). */
export const sameTokens = (a: readonly MapToken[], b: readonly MapToken[]) =>
  a === b ||
  (a.length === b.length &&
    a.every((token, i) => {
      const other = b[i];
      return (
        token.id === other.id &&
        token.tokenId === other.tokenId &&
        token.x === other.x &&
        token.y === other.y &&
        token.radius === other.radius &&
        token.name === other.name &&
        token.color === other.color &&
        token.rotation === other.rotation &&
        !!token.hidden === !!other.hidden &&
        !!token.defeated === !!other.defeated &&
        !!token.nameShown === !!other.nameShown
      );
    }));
