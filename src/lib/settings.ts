// The app's settings: one rule per setting, giving its default and how a
// stored or sent value is checked. The main process uses the rules both to
// read index.json and to accept a change from the GM window, and the GM window
// starts from the defaults, so a new setting is added here and nowhere else
// (besides its type in LibrarySettings).
//
// Pure functions with no DOM or Node access, like grid.ts.

import type { LibrarySettings, OptionalTool } from '../types/map';
import { DEFAULT_MOVEMENT_RULE, isGridColor, isGridShown, isGridWidth, isMovementRule } from './grid';
import { DEFAULT_FRAME_COLOR, isFrameColor } from './frameColors';
import { DEFAULT_PING_COLOR, isPingColor } from './ping';
import { DEFAULT_SLIDESHOW_SECONDS, isSlideshowSeconds } from './slideshow';
import { isAreaSquaresMode } from './areas';

const LIBRARY_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * An id as the library generates them; anything else is refused, so no path
 * can escape its folder. The type is checked first: a pattern test would read
 * ['m_x'] or undefined as the strings "m_x" and "undefined".
 */
export const isLibraryId = (value: unknown): value is string =>
  typeof value === 'string' && LIBRARY_ID.test(value);

/** Settings only the main process sets: the slideshow folder and the player window's screen. */
type MainOnly = 'slideshowFolder' | 'playerDisplayId';

/** The settings the GM sets: everything but the loaded map, the map order and the main process's own. */
export type Preferences = Omit<LibrarySettings, 'currentMapId' | 'mapOrder' | MainOnly>;

/**
 * Settings that a change from the GM window may set. The slideshow folder is
 * a path, so only the main process sets it, from the folder the GM chose; the
 * player window's screen it sets when the GM picks one.
 */
export type SettingsPatch = Partial<Omit<LibrarySettings, 'mapOrder' | MainOnly>>;

/** An Electron display id: a whole number. */
export const isDisplayId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value);

/** The longest folder path kept for the slideshow. */
const MAX_FOLDER_PATH = 4096;

interface Rule<T> {
  default: T;
  /** The value to keep, or undefined when `value` isn't valid */
  parse: (value: unknown) => T | undefined;
}

/** A positive finite number. Accepts numeric strings, as libraries before 1.1 stored them. */
const positive = (value: unknown): number | undefined => {
  const parsed = typeof value === 'string' ? parseFloat(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};
const boolean = (value: unknown) => (typeof value === 'boolean' ? value : undefined);

/** The tools Settings can hide, in the tool rail's order. */
export const OPTIONAL_TOOLS: readonly OptionalTool[] = [
  'effect',
  'shapes',
  'measure',
  'markers',
  'tokens',
  'grid',
  'walls',
];

const isOptionalTool = (value: unknown): value is OptionalTool =>
  OPTIONAL_TOOLS.includes(value as OptionalTool);

/** A list of tools to hide, in the rail's order and each once; a list with anything else in it is refused. */
const parseHiddenTools = (value: unknown): OptionalTool[] | undefined =>
  Array.isArray(value) && value.every(isOptionalTool)
    ? OPTIONAL_TOOLS.filter((tool) => value.includes(tool))
    : undefined;

/** The opacity sliders' range: faint but never invisible, up to solid. */
export const OPACITY_MIN = 0.1;
export const OPACITY_MAX = 1;
/** An opacity the sliders could set, or undefined. */
export const parseOpacity = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= OPACITY_MIN && value <= OPACITY_MAX
    ? value
    : undefined;

/** Turns a new portrait map or handout can get: none, right or left. */
export const PORTRAIT_ROTATIONS = [0, 90, 270] as const;

const RULES: { [K in keyof SettingsPatch]-?: Rule<LibrarySettings[K]> } = {
  currentMapId: {
    default: null,
    parse: (value) => (value === null || isLibraryId(value) ? value : undefined),
  },
  // null: no screen size, so no grid in the frame
  playerScreenDiagonal: { default: null, parse: (value) => (value === null ? null : positive(value)) },
  gridSize: { default: 1, parse: positive },
  // Tokens are for the few groups that want them: the tool starts hidden
  hiddenTools: { default: ['tokens'], parse: parseHiddenTools },
  showToolHints: { default: true, parse: boolean },
  wheelZoomsView: { default: false, parse: boolean },
  showLibrary: { default: true, parse: boolean },
  showWelcome: { default: true, parse: boolean },
  // Turned left: how most tables with the screen lying flat play
  portraitRotation: {
    default: 270,
    parse: (value) => (PORTRAIT_ROTATIONS.includes(value as 0) ? (value as number) : undefined),
  },
  diagonalRule: {
    default: DEFAULT_MOVEMENT_RULE,
    parse: (value) => (isMovementRule(value) ? value : undefined),
  },
  showRulerToPlayers: { default: false, parse: boolean },
  showGrid: { default: 'off', parse: (value) => (isGridShown(value) ? value : undefined) },
  // As the grid was always drawn: thin white lines that show on dark and light maps
  gridColor: { default: 'white', parse: (value) => (isGridColor(value) ? value : undefined) },
  gridOpacity: { default: 0.35, parse: parseOpacity },
  gridWidth: { default: 1, parse: (value) => (isGridWidth(value) ? value : undefined) },
  lockZoom: { default: false, parse: boolean },
  moveViewOnRelease: { default: false, parse: boolean },
  frameColor: { default: DEFAULT_FRAME_COLOR, parse: (value) => (isFrameColor(value) ? value : undefined) },
  pingColor: { default: DEFAULT_PING_COLOR, parse: (value) => (isPingColor(value) ? value : undefined) },
  fogNewMaps: { default: false, parse: boolean },
  areaSquares: { default: 'off', parse: (value) => (isAreaSquaresMode(value) ? value : undefined) },
  // Markers stand out for the GM; effects and spell areas leave the map readable under them
  markerOpacity: { default: 0.55, parse: parseOpacity },
  effectOpacity: { default: 0.35, parse: parseOpacity },
  areaOpacity: { default: 0.35, parse: parseOpacity },
  squareOpacity: { default: 0.2, parse: parseOpacity },
  slideshowSeconds: {
    default: DEFAULT_SLIDESHOW_SECONDS,
    parse: (value) => (isSlideshowSeconds(value) ? value : undefined),
  },
  showRuleHints: { default: true, parse: boolean },
  showLighting: { default: true, parse: boolean },
  // Off: revealing a room doesn't show the street through its windows
  fogThroughWindows: { default: false, parse: boolean },
  // A house rule, on unless turned off: a cone never skips the square at its tip
  coneTipSquare: { default: true, parse: boolean },
  tokenSnap: { default: true, parse: boolean },
  // Off: players see a token move once it is let go, as with fog strokes
  liveTokenDrag: { default: false, parse: boolean },
};

const KEYS = Object.keys(RULES) as (keyof SettingsPatch)[];

export const DEFAULT_SETTINGS: LibrarySettings = Object.fromEntries(
  KEYS.map((key) => [key, RULES[key].default]),
) as unknown as LibrarySettings;

/** Hidden tools from a library from before the Tokens tool, with it hidden too. */
const withTokensHidden = (stored: unknown, beforeTokens: boolean) =>
  beforeTokens && Array.isArray(stored) && !stored.includes('tokens') ? [...stored, 'tokens'] : stored;

/**
 * Stored settings, each missing or invalid one replaced by its default.
 * Libraries written before 1.1 named the screen size `playerViewDiagonal`;
 * before 1.9 Affected squares was on or off (`showAreaSquares`), and on is
 * now the squares over the areas, the Effects and Spells tools were hidden
 * together (`showEffectTools`), and the grid was shown to players or not
 * (`showGridToPlayers`). Libraries from before tokens had no Tokens tool (nor
 * `tokenSnap`): it starts hidden for them, as for a new library.
 */
export function normalizeSettings(stored: unknown): LibrarySettings {
  const raw = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>;
  const values: Record<string, unknown> = {
    ...raw,
    playerScreenDiagonal: raw.playerScreenDiagonal ?? raw.playerViewDiagonal ?? null,
    areaSquares: raw.areaSquares ?? (raw.showAreaSquares === true ? 'over' : undefined),
    hiddenTools: withTokensHidden(
      raw.hiddenTools ?? (raw.showEffectTools === false ? ['effect', 'shapes'] : undefined),
      !('tokenSnap' in raw),
    ),
    showGrid: raw.showGrid ?? (raw.showGridToPlayers === true ? 'players' : undefined),
  };
  const settings = Object.fromEntries(
    KEYS.map((key) => [key, RULES[key].parse(values[key]) ?? RULES[key].default]),
  ) as unknown as LibrarySettings;
  if (Array.isArray(raw.mapOrder)) {
    settings.mapOrder = raw.mapOrder.filter(isLibraryId);
  }
  const folder = raw.slideshowFolder;
  if (typeof folder === 'string' && folder.length > 0 && folder.length <= MAX_FOLDER_PATH) {
    settings.slideshowFolder = folder;
  }
  if (isDisplayId(raw.playerDisplayId)) settings.playerDisplayId = raw.playerDisplayId;
  return settings;
}

/**
 * The valid part of a change: unknown keys and invalid values are left out.
 * The map order is not a setting the GM sends; it goes through reorderMaps,
 * and the slideshow folder through the main process's folder dialog.
 */
export function cleanSettingsPatch(patch: unknown): SettingsPatch {
  if (!patch || typeof patch !== 'object') return {};
  const values = patch as Record<string, unknown>;
  const clean: Record<string, unknown> = {};
  for (const key of KEYS) {
    if (!(key in values)) continue;
    const parsed = RULES[key].parse(values[key]);
    if (parsed !== undefined) clean[key] = parsed;
  }
  return clean as SettingsPatch;
}
