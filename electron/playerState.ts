// What the GM window sends for the player screen, checked, and what players
// keep while it is held. No Electron here, so scripts/test-lib.mjs tests it in
// plain node; main.ts keeps the latest state and passes it on.

import type {
  AreaGrid,
  EffectSnapshot,
  FogSnapshot,
  GridStyle,
  LoadingHint,
  MapState,
  PlayerGrid,
  PlayerSync,
  Point,
  RulerState,
  Slideshow,
  TextScreen,
  TokenDrag,
} from '../src/types/map';
import { normalizeDrawnAreas } from '../src/lib/areas';
import { MAX_RULER_POINTS, isCellSize, isGridColor, isGridWidth, isMovementRule } from '../src/lib/grid';
import { isLoadingHint } from '../src/lib/loadingHints';
import { isSquareScale } from '../src/lib/squareCheck';
import { isFiniteNumber, isItemId } from '../src/lib/mapList';
import { mediaUrlOf } from '../src/lib/media';
import { isPingColor, type PingMark } from '../src/lib/ping';
import { DEFAULT_SETTINGS, isLibraryId, parseOpacity, PORTRAIT_ROTATIONS } from '../src/lib/settings';
import { isListingName, isSlideshowSeconds } from '../src/lib/slideshow';
import { isScreenText } from '../src/lib/textScreen';
import { DEFAULT_BRIGHTNESS, DEFAULT_TIME_OF_DAY, isTimeOfDay, parseBrightness } from '../src/lib/timeOfDay';
import { normalizePlayerTokens } from '../src/lib/tokens';

// ─── What the GM window sends, checked ────────────────────────────────────────

/** Whether a slideshow is of the folder's latest listing (library.isCurrentListing). */
type IsCurrentListing = (listing: string, count: number) => boolean;

// A media URL's start, as mediaUrlOf gives it for an id
const MEDIA_URL_PREFIX = mediaUrlOf('');
const PNG_DATA_URL = 'data:image/png;base64,';
const QUARTER_TURNS = [0, 90, 180, 270];

export const isMediaUrl = (value: unknown): value is string | null =>
  value === null ||
  (typeof value === 'string' &&
    value.startsWith(MEDIA_URL_PREFIX) &&
    isLibraryId(value.slice(MEDIA_URL_PREFIX.length)));
export const isPngDataUrl = (value: unknown): value is string =>
  typeof value === 'string' && value.startsWith(PNG_DATA_URL);

/** A valid player state, or null. */
export function normalizeMapState(value: unknown, isCurrentListing: IsCurrentListing): MapState | null {
  if (!value || typeof value !== 'object') return null;
  const state = value as Record<string, unknown>;
  const { mediaUrl, handoutUrl, mediaType, zoom, rotation, handoutRotation } = state;
  if (!isMediaUrl(mediaUrl) || !isMediaUrl(handoutUrl)) return null;
  if (mediaType !== 'image' && mediaType !== 'video') return null;
  if (!isFiniteNumber(zoom) || zoom <= 0) return null;
  if (!isFiniteNumber(rotation) || !QUARTER_TURNS.includes(rotation)) return null;
  if (!isFiniteNumber(handoutRotation) || !QUARTER_TURNS.includes(handoutRotation)) return null;
  const blackout = state.blackout === true;
  const slideshow = normalizeSlideshow(state.slideshow, isCurrentListing);
  return {
    mediaUrl,
    mediaType,
    zoom,
    rotation,
    mirrorHorizontal: state.mirrorHorizontal === true,
    mirrorVertical: state.mirrorVertical === true,
    handoutUrl,
    handoutRotation,
    squareCheck: isSquareScale(state.squareCheck) ? state.squareCheck : null,
    blackout,
    textScreen: normalizeTextScreen(state.textScreen),
    slideshow,
    // Only over the blackout or slideshow
    hint: blackout || slideshow ? normalizeLoadingHint(state.hint) : null,
    areas: normalizeDrawnAreas(state.areas),
    tokens: normalizePlayerTokens(state.tokens),
    tokensShare: state.tokensShare === true,
    grid: normalizePlayerGrid(state.grid),
    gridStyle: normalizeGridStyle(state.gridStyle),
    areaGrid: normalizeAreaGrid(state.areaGrid),
    areaSquaresOnly: state.areaSquaresOnly === true,
    effectOpacity: parseOpacity(state.effectOpacity) ?? DEFAULT_SETTINGS.effectOpacity,
    areaOpacity: parseOpacity(state.areaOpacity) ?? DEFAULT_SETTINGS.areaOpacity,
    squareOpacity: parseOpacity(state.squareOpacity) ?? DEFAULT_SETTINGS.squareOpacity,
    timeOfDay: isTimeOfDay(state.timeOfDay) ? state.timeOfDay : DEFAULT_TIME_OF_DAY,
    brightness: parseBrightness(state.brightness) ?? DEFAULT_BRIGHTNESS,
  };
}

/** Words on black: one line of plain text, a quarter turn, and red or not; or null. */
function normalizeTextScreen(value: unknown): TextScreen | null {
  if (!value || typeof value !== 'object') return null;
  const { text, rotation, kill } = value as Record<string, unknown>;
  if (!isScreenText(text) || !isFiniteNumber(rotation) || !QUARTER_TURNS.includes(rotation)) return null;
  return { text, rotation, kill: kill === true };
}

/** A rule hint with one of the known texts and a portrait turn, or null. */
function normalizeLoadingHint(value: unknown): LoadingHint | null {
  if (!value || typeof value !== 'object') return null;
  const { text, rotation } = value as Record<string, unknown>;
  if (!isLoadingHint(text) || !PORTRAIT_ROTATIONS.includes(rotation as 0)) return null;
  return { text, rotation: rotation as number };
}

/** A slideshow of the folder's latest listing, with a known picture time and turn, or null. */
function normalizeSlideshow(value: unknown, isCurrentListing: IsCurrentListing): Slideshow | null {
  if (!value || typeof value !== 'object') return null;
  const { listing, count, seconds, portraitRotation } = value as Record<string, unknown>;
  if (!isListingName(listing) || !Number.isInteger(count)) return null;
  if (!isCurrentListing(listing, count as number)) return null;
  if (!isSlideshowSeconds(seconds) || !PORTRAIT_ROTATIONS.includes(portraitRotation as 0)) return null;
  return { listing, count: count as number, seconds, portraitRotation: portraitRotation as number };
}

/** A grid the player screen can draw, or null: squares of any size a measured grid can have. */
function normalizePlayerGrid(value: unknown): PlayerGrid | null {
  if (!value || typeof value !== 'object') return null;
  const { cell, offsetX, offsetY } = value as Record<string, unknown>;
  if (!isCellSize(cell)) return null;
  if (!isFiniteNumber(offsetX) || !isFiniteNumber(offsetY)) return null;
  // Within one square, as the GM window keeps them
  return { cell, offsetX: ((offsetX % cell) + cell) % cell, offsetY: ((offsetY % cell) + cell) % cell };
}

/** How the grid is drawn; each part that isn't valid takes the setting's default. */
function normalizeGridStyle(value: unknown): GridStyle {
  const { color, opacity, width } = (value && typeof value === 'object' ? value : {}) as Record<
    string,
    unknown
  >;
  return {
    color: isGridColor(color) ? color : DEFAULT_SETTINGS.gridColor,
    opacity: parseOpacity(opacity) ?? DEFAULT_SETTINGS.gridOpacity,
    width: isGridWidth(width) ? width : DEFAULT_SETTINGS.gridWidth,
  };
}

/** A grid to show the spell areas' squares on, with how circles count diagonals, or null. */
function normalizeAreaGrid(value: unknown): AreaGrid | null {
  const grid = normalizePlayerGrid(value);
  const { rule, coneTip } = (value ?? {}) as Record<string, unknown>;
  return grid && isMovementRule(rule) ? { ...grid, rule, coneTip: coneTip === true } : null;
}

/** A valid ruler: 2 to MAX_RULER_POINTS points on the map and a distance in feet. */
export function normalizeRuler(value: unknown): RulerState | null {
  if (!value || typeof value !== 'object') return null;
  const { points, feet } = value as Record<string, unknown>;
  if (!Array.isArray(points) || points.length < 2 || points.length > MAX_RULER_POINTS) return null;
  if (!isFiniteNumber(feet) || feet < 0 || feet > 1_000_000) return null;
  const clean: Point[] = [];
  for (const raw of points) {
    if (!raw || typeof raw !== 'object') return null;
    const { x, y } = raw as Record<string, unknown>;
    if (!isFiniteNumber(x) || !isFiniteNumber(y)) return null;
    clean.push({ x, y });
  }
  return { points: clean, feet };
}

/** A valid ping: a point on the map and one of the ping colours. */
export function normalizePing(value: unknown): PingMark | null {
  if (!value || typeof value !== 'object') return null;
  const { x, y, color } = value as Record<string, unknown>;
  return isFiniteNumber(x) && isFiniteNumber(y) && isPingColor(color) ? { x, y, color } : null;
}

/** A token being dragged on a map, as Settings can show players; null when it isn't valid. */
export function normalizeTokenDrag(value: unknown): TokenDrag | null {
  if (!value || typeof value !== 'object') return null;
  const { mapId, id, x, y } = value as Record<string, unknown>;
  if (!isLibraryId(mapId) || !isItemId(id)) return null;
  return isFiniteNumber(x) && isFiniteNumber(y) ? { mapId, id, x, y } : null;
}

/** A map's fog as the GM window sends it, or null. */
export function normalizeFogSnapshot(value: unknown): FogSnapshot | null {
  const { mapId, dataUrl, persist } = (value ?? {}) as Record<string, unknown>;
  return isLibraryId(mapId) && isPngDataUrl(dataUrl) ? { mapId, dataUrl, persist: persist === true } : null;
}

/** A map's effects as the GM window sends them (a null `dataUrl` for none), or null. */
export function normalizeEffectSnapshot(value: unknown): EffectSnapshot | null {
  const { mapId, dataUrl, persist } = (value ?? {}) as Record<string, unknown>;
  if (!isLibraryId(mapId) || (dataUrl !== null && !isPngDataUrl(dataUrl))) return null;
  return { mapId, dataUrl, persist: persist === true };
}

// ─── Hold ─────────────────────────────────────────────────────────────────────

/**
 * For each part of the player state: whether players keep it from when the
 * map was held (what the held map shows), or get the GM window's at once
 * (what covers the map, and settings). A new part needs its choice here, or
 * the app doesn't compile.
 */
const WHILE_HELD: Record<keyof MapState, 'held' | 'live'> = {
  mediaUrl: 'held',
  mediaType: 'held',
  zoom: 'held',
  rotation: 'held',
  mirrorHorizontal: 'held',
  mirrorVertical: 'held',
  areas: 'held',
  tokens: 'held',
  tokensShare: 'held',
  grid: 'held',
  // How the grid looks is a setting, not part of the held map
  gridStyle: 'live',
  areaGrid: 'held',
  areaSquaresOnly: 'held',
  timeOfDay: 'held',
  brightness: 'held',
  handoutUrl: 'live',
  handoutRotation: 'live',
  squareCheck: 'live',
  blackout: 'live',
  textScreen: 'live',
  slideshow: 'live',
  hint: 'live',
  effectOpacity: 'live',
  areaOpacity: 'live',
  squareOpacity: 'live',
};
/** What the held map shows, kept from when it was held. */
const HELD_FIELDS = (Object.keys(WHILE_HELD) as (keyof MapState)[]).filter(
  (field) => WHILE_HELD[field] === 'held',
);

/** The state the player screen gets: the GM window's, with the map in `held` in it while held. */
export function shownState(state: MapState, held: PlayerSync | null): MapState {
  const kept = held?.state;
  if (!kept) return state;
  return { ...state, ...Object.fromEntries(HELD_FIELDS.map((field) => [field, kept[field]])) };
}

/** Whether the held map, its framing, fog or effects differ from what the GM window has now. */
export function heldChanged(kept: PlayerSync, latest: PlayerSync): boolean {
  const before = kept.state;
  const now = latest.state;
  if (!before || !now) return before !== now;
  return (
    HELD_FIELDS.some((field) => JSON.stringify(before[field]) !== JSON.stringify(now[field])) ||
    kept.pan?.x !== latest.pan?.x ||
    kept.pan?.y !== latest.pan?.y ||
    // A new snapshot is a new object, so a stroke while held counts
    kept.fog !== latest.fog ||
    kept.effects !== latest.effects ||
    kept.lighting !== latest.lighting
  );
}
