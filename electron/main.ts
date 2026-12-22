import { app, BrowserWindow, Menu, ipcMain, dialog, shell, protocol, screen } from 'electron';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createReadStream, existsSync } from 'node:fs';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import * as library from './library.js';
import { delayedMapSave } from './delayedSave.js';
import { pickPlayerDisplay, placementOn, PLAYER_WINDOW, screenOptions } from './playerPlacement.js';
import { MAX_RULER_POINTS, isGridColor, isGridWidth, isMovementRule } from '../src/lib/grid';
import { normalizeDrawnAreas } from '../src/lib/areas';
import { normalizePlayerTokens } from '../src/lib/tokens';
import type {
  AreaGrid,
  EffectSnapshot,
  FogSnapshot,
  GridStyle,
  ImportResult,
  TextScreen,
  LoadingHint,
  LibrarySnapshot,
  MapState,
  PlayerSync,
  ProjectImportSummary,
  Point,
  ProjectResult,
  RulerState,
  PlayerGrid,
  PlayerScreenOption,
  Slideshow,
  SlideshowListing,
  TokenDrag,
} from '../src/types/map';
import { mediaUrlOf } from '../src/lib/media';
import { isScreenText } from '../src/lib/textScreen';
import { isLoadingHint } from '../src/lib/loadingHints';
import { normalizeLighting } from '../src/lib/lighting';
import { UVTT_EXTENSIONS } from '../src/lib/scene';
import {
  DEFAULT_SETTINGS,
  isDisplayId,
  isLibraryId,
  parseOpacity,
  PORTRAIT_ROTATIONS,
} from '../src/lib/settings';
import { isPingColor, type PingMark } from '../src/lib/ping';
import { isListingName, isSlideshowSeconds } from '../src/lib/slideshow';
import { DEFAULT_BRIGHTNESS, DEFAULT_TIME_OF_DAY, isTimeOfDay, parseBrightness } from '../src/lib/timeOfDay';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Must run before `ready`: lets the windows load library media by id. CORS is
// enabled (the handler answers with Access-Control-Allow-Origin) for the GM
// window's fetch of a GIF, WebP or BMP to draw its thumbnail, as its file://
// page makes that fetch cross-origin. Only the app's own pages load here.
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'map-media',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  },
]);

// Build output:
//
//   dist/index.html            both windows' page (the player adds ?mode=view)
//   dist-electron/main.js      this file
//   dist-electron/preload.cjs  the window.electronAPI bridge
process.env.APP_ROOT = path.join(__dirname, '..');

const VITE_DEV_SERVER_URL = process.env['VITE_DEV_SERVER_URL'];
const RENDERER_DIST = path.join(process.env.APP_ROOT, 'dist');

// Development only (npm run dev): KITCHEN_VTT_USER_DATA gives the app another
// folder for its library, so a trial run never touches the real one
const devUserData = process.env['KITCHEN_VTT_USER_DATA'];
if (VITE_DEV_SERVER_URL && devUserData) app.setPath('userData', path.resolve(devUserData));

// Windows takes the icon from the executable, except in unpacked runs (npm run
// dev). Linux has no executable icon, and an AppImage that isn't integrated
// into the desktop has no .desktop file either, so the window always sets it.
const iconFile = path.join(
  process.env.APP_ROOT,
  'build',
  process.platform === 'linux' ? 'icon.png' : 'icon.ico',
);
const windowIcon =
  (process.platform === 'linux' || !app.isPackaged) && existsSync(iconFile) ? iconFile : undefined;

/** The GM window's preferred size, shrunk to fit small screens such as the Steam Deck's 1280×800. */
const GM_WINDOW = { width: 1280, height: 860 };

// Matches the UI's background colour, so windows don't flash white on open
const WINDOW_BACKGROUND = '#131417';

const MAP_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'webm', ...UVTT_EXTENSIONS];
const HANDOUT_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'];

let gmWindow: BrowserWindow | null = null;
let playerWindow: BrowserWindow | null = null;
// The display the player window opens on (see openPlayerWindow): the one it was
// on when it last closed in this session, else the one the GM last chose in its
// menu, which is kept in the library (read once the app is ready)
let lastPlayerDisplayId: number | null = null;

// Everything the player screen shows, so a player window that opens or
// reloads later starts in sync (see "Player window and relayed messages")
const latest: PlayerSync = { state: null, pan: null, fog: null, effects: null, lighting: null };
// While the GM holds the player screen (Hold, H): what it showed then, which
// it keeps showing while `latest` follows the GM window; null when not held
let held: PlayerSync | null = null;

const webPreferences = (): Electron.WebPreferences => ({
  preload: path.join(__dirname, 'preload.cjs'),
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
});

/**
 * The app only ever shows its own bundled page. Block navigation and pop-ups so
 * a file dropped in the wrong place (or any stray link) can't replace the UI.
 * In development the page may still reload itself from the Vite dev server:
 * Vite reloads it once it has prepared new dependencies (or the preload is
 * rebuilt), and a blocked reload left the window blank. Electron counts a
 * page's own reload as a navigation.
 */
function lockDownNavigation(target: BrowserWindow) {
  const devOrigin = VITE_DEV_SERVER_URL ? new URL(VITE_DEV_SERVER_URL).origin : null;
  target.webContents.on('will-navigate', (event) => {
    if (devOrigin && URL.canParse(event.url) && new URL(event.url).origin === devOrigin) return;
    event.preventDefault();
  });
  target.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
}

function loadPage(target: BrowserWindow, mode?: 'view') {
  if (VITE_DEV_SERVER_URL) {
    target.loadURL(mode ? `${VITE_DEV_SERVER_URL}?mode=${mode}` : VITE_DEV_SERVER_URL);
  } else {
    target.loadFile(path.join(RENDERER_DIST, 'index.html'), mode ? { query: { mode } } : undefined);
  }
}

/**
 * Hide a window's menu bar for good. Its shortcuts still work, but Alt (move
 * and zoom the player view) must not pop it up: over the GM window's layout,
 * or on the table screen. On Windows a hidden menu still takes focus when Alt
 * is released, so the bare Alt release is swallowed and the page is told
 * instead. The press goes through: swallowing it would also drop its release
 * before this handler sees it, and the page would think Alt stays held.
 */
function hideMenuBar(target: BrowserWindow) {
  target.setMenuBarVisibility(false);
  target.webContents.on('before-input-event', (event, input) => {
    if (input.key !== 'Alt' || input.type !== 'keyUp' || input.control || input.shift || input.meta) return;
    event.preventDefault();
    target.webContents.send('window:altReleased');
  });
}

const isOpen = (target: BrowserWindow | null): target is BrowserWindow => !!target && !target.isDestroyed();
const sendToDm = (channel: string, ...args: unknown[]) => {
  if (isOpen(gmWindow)) gmWindow.webContents.send(channel, ...args);
};
const sendToPlayer = (channel: string, ...args: unknown[]) => {
  if (isOpen(playerWindow)) playerWindow.webContents.send(channel, ...args);
};

function createGmWindow() {
  const area = screen.getPrimaryDisplay().workArea;
  const tooSmall = area.width < GM_WINDOW.width || area.height < GM_WINDOW.height;
  gmWindow = new BrowserWindow({
    title: 'Kitchen VTT',
    // In development and test runs, open at the left edge rather than centred,
    // so the window doesn't cover a terminal or chat kept on the right
    ...(app.isPackaged ? {} : { x: area.x, y: area.y }),
    width: Math.min(GM_WINDOW.width, area.width),
    height: Math.min(GM_WINDOW.height, area.height),
    minWidth: 960,
    minHeight: 620,
    icon: windowIcon,
    backgroundColor: WINDOW_BACKGROUND,
    webPreferences: webPreferences(),
  });
  hideMenuBar(gmWindow);
  // On a screen smaller than the preferred size, use all of it
  if (tooSmall) gmWindow.maximize();
  lockDownNavigation(gmWindow);
  gmSettled = false;
  afterGmSettled = null;
  gmWindow.on('close', (event) => {
    if (gmSettled) return;
    event.preventDefault();
    settleGmWindow('close');
  });
  gmWindow.on('closed', () => {
    gmWindow = null;
    // A player screen without its controlling window is a dead end
    if (isOpen(playerWindow)) playerWindow.close();
  });
  loadPage(gmWindow);
}

// The GM window encodes a fog or effects change before sending it here, and
// a window that closes mid-encode loses it. So before it closes, by its close
// button, the system's quit (Cmd+Q, the dock) or the app's own Quit, it is
// asked to send what it still has, and closes once it has answered.

/** How long a GM window that doesn't answer may hold up closing. */
const GM_SETTLE_TIMEOUT_MS = 5000;

/** Set once the GM window has sent everything it had: it may then close. */
let gmSettled = false;
/** What to do once it has: close it, or quit the app. Null while not asked. */
let afterGmSettled: 'close' | 'quit' | null = null;
let gmSettleTimer: NodeJS.Timeout | null = null;

function settleGmWindow(then: 'close' | 'quit') {
  const asked = afterGmSettled !== null;
  // A quit asked for while closing still quits
  if (afterGmSettled !== 'quit') afterGmSettled = then;
  if (asked) return;
  // A page still loading, or one that has crashed, has nothing to send
  if (!isOpen(gmWindow) || gmWindow.webContents.isLoading() || gmWindow.webContents.isCrashed()) {
    gmWindowSettled();
    return;
  }
  gmWindow.webContents.send('window:settleSaves');
  gmSettleTimer = setTimeout(gmWindowSettled, GM_SETTLE_TIMEOUT_MS);
}

function gmWindowSettled() {
  if (afterGmSettled === null) return;
  if (gmSettleTimer) clearTimeout(gmSettleTimer);
  gmSettleTimer = null;
  gmSettled = true;
  const then = afterGmSettled;
  afterGmSettled = null;
  if (then === 'quit') app.quit();
  else if (isOpen(gmWindow)) gmWindow.close();
}

/** The display the GM window is on, or null when it is closed. */
const gmDisplayId = () => (isOpen(gmWindow) ? screen.getDisplayMatching(gmWindow.getBounds()).id : null);

/**
 * Open the player window, or bring it to the front. With a second display (a
 * TV beside the laptop) it opens full screen there, on the one it was last on;
 * on a single screen it opens in a window. `display` is one the GM chose.
 */
function openPlayerWindow(display?: Electron.Display) {
  if (isOpen(playerWindow)) {
    if (playerWindow.isMinimized()) playerWindow.restore();
    if (display) movePlayerWindow(playerWindow, display);
    playerWindow.focus();
    return;
  }

  const target = display ?? pickPlayerDisplay(screen.getAllDisplays(), gmDisplayId(), lastPlayerDisplayId);
  const placement = target
    ? placementOn(target, gmDisplayId())
    : { bounds: PLAYER_WINDOW, fullscreen: false };
  const created = new BrowserWindow({
    title: 'Kitchen VTT — Player Screen',
    ...placement.bounds,
    // Only ever set to true: on macOS an explicit false makes the window
    // unable to go full screen at all (F11, double-click, the corner button)
    ...(placement.fullscreen ? { fullscreen: true } : {}),
    minWidth: 480,
    minHeight: 360,
    icon: windowIcon,
    backgroundColor: '#000000',
    webPreferences: webPreferences(),
  });
  playerWindow = created;
  hideMenuBar(created);
  lockDownNavigation(created);
  created.on('close', () => {
    lastPlayerDisplayId = screen.getDisplayMatching(created.getBounds()).id;
  });
  created.on('closed', () => {
    if (playerWindow === created) playerWindow = null;
    sendToDm('player:closed');
  });
  const pushFullScreen = () => {
    if (!created.isDestroyed()) created.webContents.send('window:fullScreenChanged', created.isFullScreen());
  };
  created.on('enter-full-screen', pushFullScreen);
  created.on('leave-full-screen', pushFullScreen);
  loadPage(created, 'view');
}

/**
 * Put the open player window on another display: full screen there, or in a
 * window on the GM window's display. A full-screen window leaves full screen
 * first (on macOS that is animated, so the move waits for it to end).
 */
function movePlayerWindow(target: BrowserWindow, display: Electron.Display) {
  const { bounds, fullscreen } = placementOn(display, gmDisplayId());
  let placed = false;
  const place = () => {
    if (placed || target.isDestroyed()) return;
    placed = true;
    target.setBounds(bounds);
    if (fullscreen) target.setFullScreen(true);
  };
  if (target.isFullScreen()) {
    target.once('leave-full-screen', place);
    target.setFullScreen(false);
    // In case the system never says it has left
    setTimeout(place, 1500);
  } else {
    if (target.isMaximized()) target.unmaximize();
    place();
  }
}

// ─── Fog and effect persistence ───────────────────────────────────────────────
//
// The GM window encodes the fog mask (or effect layer) once per change and
// sends it here. The snapshot is relayed to the player window immediately and
// saved to disk after a short pause (see delayedSave.ts).

const SNAPSHOT_SAVE_DELAY_MS = 500;

/** Tell the GM that a change is on screen but not on disk. */
const reportUnsaved = (layer: 'fog' | 'effects') => (mapId: string) => {
  if (isOpen(gmWindow)) gmWindow.webContents.send('library:saveFailed', { mapId, layer });
};
const fogSaves = delayedMapSave<string>(
  'fog',
  library.saveMapFog,
  SNAPSHOT_SAVE_DELAY_MS,
  reportUnsaved('fog'),
);
const effectSaves = delayedMapSave<string | null>(
  'effects',
  library.saveMapEffects,
  SNAPSHOT_SAVE_DELAY_MS,
  reportUnsaved('effects'),
);
const flushAllSaves = () => Promise.all([fogSaves.flush(), effectSaves.flush()]);

// ─── Player window and relayed messages ───────────────────────────────────────
//
// What the GM window sends for the player screen is checked before it is kept
// or passed on, like everything else that arrives over IPC.
//
// One rule decides what reaches the player screen: a fog or effects snapshot
// names its map, and is shown only while that map is on screen. Snapshots are
// encoded in the background, so one can arrive after the GM has moved on: it
// is still saved, but never shown over another map, where it would uncover
// the wrong parts. The player window checks the same, and `latest` only ever
// holds what belongs to the map on screen: a new map starts it afresh.

// A media URL's start, as mediaUrlOf gives it for an id
const MEDIA_URL_PREFIX = mediaUrlOf('');
const PNG_DATA_URL = 'data:image/png;base64,';
const QUARTER_TURNS = [0, 90, 180, 270];

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const isMediaUrl = (value: unknown): value is string | null =>
  value === null ||
  (typeof value === 'string' &&
    value.startsWith(MEDIA_URL_PREFIX) &&
    isLibraryId(value.slice(MEDIA_URL_PREFIX.length)));
const isPngDataUrl = (value: unknown): value is string =>
  typeof value === 'string' && value.startsWith(PNG_DATA_URL);

/** A valid player state, or null. */
function normalizeMapState(value: unknown): MapState | null {
  if (!value || typeof value !== 'object') return null;
  const state = value as Record<string, unknown>;
  const { mediaUrl, handoutUrl, mediaType, zoom, rotation, handoutRotation } = state;
  if (!isMediaUrl(mediaUrl) || !isMediaUrl(handoutUrl)) return null;
  if (mediaType !== 'image' && mediaType !== 'video') return null;
  if (!isFiniteNumber(zoom) || zoom <= 0) return null;
  if (!isFiniteNumber(rotation) || !QUARTER_TURNS.includes(rotation)) return null;
  if (!isFiniteNumber(handoutRotation) || !QUARTER_TURNS.includes(handoutRotation)) return null;
  const blackout = state.blackout === true;
  const slideshow = normalizeSlideshow(state.slideshow);
  return {
    mediaUrl,
    mediaType,
    zoom,
    rotation,
    mirrorHorizontal: state.mirrorHorizontal === true,
    mirrorVertical: state.mirrorVertical === true,
    handoutUrl,
    handoutRotation,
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
function normalizeSlideshow(value: unknown): Slideshow | null {
  if (!value || typeof value !== 'object') return null;
  const { listing, count, seconds, portraitRotation } = value as Record<string, unknown>;
  if (!isListingName(listing) || !Number.isInteger(count)) return null;
  if (!library.isCurrentListing(listing, count as number)) return null;
  if (!isSlideshowSeconds(seconds) || !PORTRAIT_ROTATIONS.includes(portraitRotation as 0)) return null;
  return { listing, count: count as number, seconds, portraitRotation: portraitRotation as number };
}

/** A grid the player screen can draw, or null: squares at least 4 map pixels wide, like a measured grid. */
function normalizePlayerGrid(value: unknown): PlayerGrid | null {
  if (!value || typeof value !== 'object') return null;
  const { cell, offsetX, offsetY } = value as Record<string, unknown>;
  if (!isFiniteNumber(cell) || cell < 4 || cell > 100_000) return null;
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

ipcMain.handle('player:open', async () => {
  openPlayerWindow();
  return true;
});

// The screens the player window can go on, for the menu beside Player screen
ipcMain.handle('player:listScreens', async (): Promise<PlayerScreenOption[]> =>
  screenOptions(
    screen.getAllDisplays(),
    gmDisplayId(),
    isOpen(playerWindow) ? screen.getDisplayMatching(playerWindow.getBounds()).id : null,
    lastPlayerDisplayId,
  ),
);

// The GM chose a screen: the player window opens there, or moves there if it
// is open, and opens there from now on
ipcMain.handle('player:openOn', async (_event, id: unknown) => {
  const display = isDisplayId(id) ? screen.getAllDisplays().find((entry) => entry.id === id) : undefined;
  if (!display) return false;
  lastPlayerDisplayId = display.id;
  openPlayerWindow(display);
  await library.choosePlayerDisplay(display.id).catch((err) => {
    console.error('Couldn’t keep the player screen chosen:', err);
  });
  return true;
});

// The GM window hears it has closed through 'player:closed', as when it is closed by hand
ipcMain.handle('player:close', async () => {
  if (isOpen(playerWindow)) playerWindow.close();
  return true;
});

// Fill screen: a player window in a window takes the shape of the screen it is
// on (16:9, 16:10, 4:3, ultrawide), as large as its width allows within the
// screen's work area; one that is full screen or maximised keeps its size,
// which already is the screen's. Returns the size the map is then fitted to.
ipcMain.handle('player:matchScreen', async () => {
  if (!isOpen(playerWindow)) return null;
  if (!playerWindow.isFullScreen() && !playerWindow.isMaximized()) {
    const display = screen.getDisplayMatching(playerWindow.getBounds());
    const aspect = display.size.width / display.size.height;
    const [contentWidth, contentHeight] = playerWindow.getContentSize();
    const bounds = playerWindow.getBounds();
    // The title bar and borders around the content
    const frameWidth = bounds.width - contentWidth;
    const frameHeight = bounds.height - contentHeight;
    let width = Math.min(contentWidth, display.workArea.width - frameWidth);
    let height = Math.round(width / aspect);
    if (height > display.workArea.height - frameHeight) {
      height = display.workArea.height - frameHeight;
      width = Math.round(height * aspect);
    }
    playerWindow.setContentSize(Math.max(480, width), Math.max(360, height));
  }
  const [width, height] = playerWindow.getContentSize();
  return { width, height };
});

/** Whether `mapId` is the map loaded in the GM window, which is on the player screen unless it is held. */
const isShown = (mapId: string) => latest.state?.mediaUrl === mediaUrlOf(mapId);

// ─── Hold ─────────────────────────────────────────────────────────────────────
//
// Held, the player screen keeps the map, framing, fog, effects and spell areas
// it had, while the GM loads and prepares another map (or the same one). What
// covers the map still gets through: a handout, the blackout, the slideshow and
// the text screen. Everything else is kept in `latest` as usual (and fog and
// effects saved), and sent all at once when the hold is let go.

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

/** The state the player screen gets: the GM window's, with the held map in it while held. */
function shownState(state: MapState): MapState {
  const kept = held?.state;
  if (!kept) return state;
  return { ...state, ...Object.fromEntries(HELD_FIELDS.map((field) => [field, kept[field]])) };
}

/** Whether the held map, its framing, fog or effects differ from what the GM window has now. */
function heldChanged(kept: PlayerSync): boolean {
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

/** What a player window that opens or reloads starts with. */
const shownSync = (): PlayerSync =>
  held ? { ...held, state: latest.state && shownState(latest.state) } : { ...latest };

ipcMain.on('player:hold', (_event, hold: unknown) => {
  if (hold === true && !held) {
    held = { ...latest };
    // The ruler, the ping dot and a token being dragged belong to the GM's map
    sendToPlayer('ruler:update', null);
    sendToPlayer('ping:dot', null);
    sendToPlayer('tokens:drag', null);
  } else if (hold === false && held) {
    const changed = heldChanged(held);
    held = null;
    // Through black, unless the GM changed nothing while it was held
    if (changed) sendToPlayer('player:fade');
    // Everything at once, the state first so the rest is checked against its map
    if (latest.state) sendToPlayer('player:state', latest.state);
    if (latest.pan) sendToPlayer('viewport:pan', latest.pan.x, latest.pan.y);
    if (latest.fog) sendToPlayer('fog:snapshot', latest.fog);
    else sendToPlayer('fog:reset');
    if (latest.effects) sendToPlayer('effects:snapshot', latest.effects);
    sendToPlayer('scene:lighting', latest.lighting);
  }
});

ipcMain.on('player:state', (_event, value: unknown) => {
  const state = normalizeMapState(value);
  if (!state) return;
  // Another map: what was kept belongs to the old one, and the GM window
  // sends the new map's pan, fog and effects once it has loaded
  if (state.mediaUrl !== latest.state?.mediaUrl)
    Object.assign(latest, { pan: null, fog: null, effects: null });
  latest.state = state;
  // Lighting can arrive before the state of the map it is for: only another map's is dropped
  if (latest.lighting && !isShown(latest.lighting.mapId)) latest.lighting = null;
  sendToPlayer('player:state', shownState(state));
});
ipcMain.handle('player:requestSync', async (): Promise<PlayerSync> => shownSync());

/** A valid ruler: 2 to MAX_RULER_POINTS points on the map and a distance in feet. */
function normalizeRuler(value: unknown): RulerState | null {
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

// The ruler is only relayed, never kept: a player screen opened later shows
// it from the next change
ipcMain.on('ruler:update', (_event, value: unknown) => {
  if (held) return;
  if (value === null) sendToPlayer('ruler:update', null);
  else {
    const ruler = normalizeRuler(value);
    if (ruler) sendToPlayer('ruler:update', ruler);
  }
});

/** A valid ping: a point on the map and one of the ping colours. */
function normalizePing(value: unknown): PingMark | null {
  if (!value || typeof value !== 'object') return null;
  const { x, y, color } = value as Record<string, unknown>;
  return isFiniteNumber(x) && isFiniteNumber(y) && isPingColor(color) ? { x, y, color } : null;
}

// Pings are only relayed, while the GM window shows its map to the players:
// a circle, and the dot as it moves (null: let go)
ipcMain.on('ping:show', (_event, value: unknown) => {
  const ping = normalizePing(value);
  if (ping && !held && latest.state?.mediaUrl) sendToPlayer('ping:show', ping);
});
ipcMain.on('ping:dot', (_event, value: unknown) => {
  if (value === null) sendToPlayer('ping:dot', null);
  else {
    const dot = normalizePing(value);
    if (dot && !held && latest.state?.mediaUrl) sendToPlayer('ping:dot', dot);
  }
});

/** A token being dragged on a map, as Settings can show players; null when it isn't valid. */
function normalizeTokenDrag(value: unknown): TokenDrag | null {
  if (!value || typeof value !== 'object') return null;
  const { mapId, id, x, y } = value as Record<string, unknown>;
  if (!isLibraryId(mapId) || typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(id)) return null;
  return isFiniteNumber(x) && isFiniteNumber(y) ? { mapId, id, x, y } : null;
}

// Only relayed, while players see the map the token is on; null: the drag ended
ipcMain.on('tokens:drag', (_event, value: unknown) => {
  if (value === null) sendToPlayer('tokens:drag', null);
  else {
    const drag = normalizeTokenDrag(value);
    if (drag && !held && isShown(drag.mapId)) sendToPlayer('tokens:drag', drag);
  }
});

ipcMain.on('handout:close', () => sendToDm('handout:close'));

// The player screen says when a slideshow showing a hint moves on to the next
// picture, so the GM window picks the next hint; only for the slideshow on screen
ipcMain.on('slideshow:pictureShown', (_event, listing: unknown) => {
  if (isListingName(listing) && latest.state?.hint && latest.state.slideshow?.listing === listing) {
    sendToDm('slideshow:pictureShown', listing);
  }
});

ipcMain.on('fog:reset', () => {
  latest.fog = null;
  if (!held) sendToPlayer('fog:reset');
});

ipcMain.on('fog:snapshot', (_event, value: unknown) => {
  const { mapId, dataUrl, persist } = (value ?? {}) as Record<string, unknown>;
  if (!isLibraryId(mapId) || !isPngDataUrl(dataUrl)) return;
  const snapshot: FogSnapshot = { mapId, dataUrl, persist: persist === true };
  if (isShown(snapshot.mapId)) {
    latest.fog = snapshot;
    if (!held) sendToPlayer('fog:snapshot', snapshot);
  }
  if (snapshot.persist) fogSaves.schedule(snapshot.mapId, snapshot.dataUrl);
});

ipcMain.on('effects:snapshot', (_event, value: unknown) => {
  const { mapId, dataUrl, persist } = (value ?? {}) as Record<string, unknown>;
  if (!isLibraryId(mapId) || (dataUrl !== null && !isPngDataUrl(dataUrl))) return;
  const snapshot: EffectSnapshot = { mapId, dataUrl, persist: persist === true };
  if (isShown(snapshot.mapId)) {
    latest.effects = snapshot;
    if (!held) sendToPlayer('effects:snapshot', snapshot);
  }
  if (snapshot.persist) effectSaves.schedule(snapshot.mapId, snapshot.dataUrl);
});

// The loaded map's lighting, kept for whichever map it names: it can come
// before that map's state. Sent when the map, a door or the setting changes.
ipcMain.on('scene:lighting', (_event, value: unknown) => {
  const lighting = value === null ? null : normalizeLighting(value);
  if (value !== null && !lighting) return;
  latest.lighting = lighting;
  if (!held) sendToPlayer('scene:lighting', lighting);
});

ipcMain.on('viewport:size', (_event, width: unknown, height: unknown) => {
  if (isFiniteNumber(width) && isFiniteNumber(height) && width > 0 && height > 0) {
    sendToDm('viewport:size', width, height);
  }
});
ipcMain.on('viewport:pan', (_event, x: unknown, y: unknown) => {
  if (!isFiniteNumber(x) || !isFiniteNumber(y)) return;
  // Kept like the rest: a player window that reloads reports the same size
  // as before, so nothing in the GM window would send the pan again
  latest.pan = { x, y };
  if (!held) sendToPlayer('viewport:pan', x, y);
});

// ─── Full screen (applies to whichever window asks) ───────────────────────────

ipcMain.handle('window:toggleFullScreen', async (event) => {
  const target = BrowserWindow.fromWebContents(event.sender);
  if (!target || target.isDestroyed()) return false;
  target.setFullScreen(!target.isFullScreen());
  return target.isFullScreen();
});

ipcMain.handle('window:isFullScreen', async (event) => {
  const target = BrowserWindow.fromWebContents(event.sender);
  return target ? target.isFullScreen() : false;
});

// The GM window's menu bar is hidden, so its useful commands live in the
// settings menu. They act on the window that asks.
ipcMain.on('window:reload', (event) => event.sender.reload());
ipcMain.on('window:toggleDevTools', (event) => event.sender.toggleDevTools());
ipcMain.on('app:quit', () => app.quit());
ipcMain.on('window:savesSettled', (event) => {
  if (isOpen(gmWindow) && event.sender === gmWindow.webContents) gmWindowSettled();
});

// ─── Library ──────────────────────────────────────────────────────────────────

/** Import files one by one; unsupported or failing files are reported, not fatal. */
async function importFiles(paths: unknown, kind: 'map' | 'handout'): Promise<ImportResult> {
  const result: ImportResult = { added: 0, skipped: [], firstMap: null };
  if (!Array.isArray(paths)) return result;
  for (const sourcePath of paths) {
    if (typeof sourcePath !== 'string') continue;
    try {
      if (kind === 'map') {
        const added = await library.addMap(sourcePath);
        if (added) {
          result.added += 1;
          result.firstMap ??= added;
        } else result.skipped.push(path.basename(sourcePath));
      } else if (await library.addHandout(sourcePath)) {
        result.added += 1;
      } else {
        result.skipped.push(path.basename(sourcePath));
      }
    } catch (err) {
      console.error(`Failed to import ${kind} "${sourcePath}":`, err);
      result.skipped.push(path.basename(sourcePath));
    }
  }
  return result;
}

/** The largest picture taken from the clipboard: a screenshot is a few MB, a large map a few hundred. */
const MAX_PASTED_BYTES = 512 * 1024 * 1024;

/** A pasted picture's name, from the time: “Pasted 2026-11-29 14.05”. */
function pastedName(now = new Date()) {
  const two = (value: number) => String(value).padStart(2, '0');
  const day = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  return `Pasted ${day} ${two(now.getHours())}.${two(now.getMinutes())}`;
}

/**
 * Add a picture pasted in the GM window (a screenshot, say), which has no file
 * of its own: its bytes are written to a file of their own first, and added
 * from there like any other file, which checks what they are.
 */
async function importPasted(kind: unknown, bytes: unknown): Promise<ImportResult> {
  const nothing: ImportResult = { added: 0, skipped: [], firstMap: null };
  if (kind !== 'map' && kind !== 'handout') return nothing;
  if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > MAX_PASTED_BYTES) return nothing;
  const dir = await fs.mkdtemp(path.join(app.getPath('temp'), 'kitchen-vtt-paste-'));
  try {
    // The extension is left to the header, which the library reads anyway
    const file = path.join(dir, `${pastedName()}.picture`);
    await fs.writeFile(file, bytes);
    return await importFiles([file], kind);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function importFromDialog(kind: 'map' | 'handout'): Promise<ImportResult | null> {
  if (!isOpen(gmWindow)) return null;
  const chosen = await dialog.showOpenDialog(gmWindow, {
    title: kind === 'map' ? 'Add maps' : 'Add handouts',
    properties: ['openFile', 'multiSelections'],
    filters:
      kind === 'map'
        ? [{ name: 'Images, WebM videos and Universal VTT files', extensions: MAP_EXTENSIONS }]
        : [{ name: 'Images', extensions: HANDOUT_EXTENSIONS }],
  });
  if (chosen.canceled || chosen.filePaths.length === 0) return null;
  return importFiles(chosen.filePaths, kind);
}

/** A change to the library that couldn't be written counts as refused, which the GM window tells the GM. */
async function orRefused(change: Promise<boolean>): Promise<boolean> {
  try {
    return await change;
  } catch (err) {
    console.error('The library couldn’t be changed:', err);
    return false;
  }
}

// A damaged index is reported with the first load after it was found
ipcMain.handle('library:load', async (): Promise<LibrarySnapshot> => {
  const snapshot = await library.loadSnapshot();
  const indexDamage = library.takeIndexDamage();
  return indexDamage ? { ...snapshot, indexDamage } : snapshot;
});
ipcMain.handle('library:importMapsFromDialog', async () => importFromDialog('map'));
ipcMain.handle('library:importMaps', async (_e, paths: unknown) => importFiles(paths, 'map'));
ipcMain.handle('library:importPasted', async (_e, kind: unknown, bytes: unknown) =>
  importPasted(kind, bytes),
);
ipcMain.handle('library:loadMapMedia', async (_e, id: unknown) => library.loadMapMediaUrl(id));
ipcMain.handle('library:loadMapThumb', async (_e, id: unknown) => library.loadMapThumb(id));
ipcMain.handle('library:loadVideoCodec', async (_e, id: unknown) => library.loadVideoCodec(id));
ipcMain.handle('library:saveThumb', async (_e, id: unknown, png: unknown) => library.saveThumb(id, png));
ipcMain.handle('library:loadMapFog', async (_e, id: unknown) => {
  // A save may still be pending for this map: write it first so the read is current
  await fogSaves.flushFor(id);
  // One that couldn't be saved is still the map's fog
  const unsaved = fogSaves.unsaved(id);
  return unsaved ? unsaved.value : library.loadMapFog(id);
});
ipcMain.handle('library:loadMapEffects', async (_e, id: unknown) => {
  await effectSaves.flushFor(id);
  const unsaved = effectSaves.unsaved(id);
  return unsaved ? unsaved.value : library.loadMapEffects(id);
});
ipcMain.handle('library:saveMapView', async (_e, id: unknown, view: unknown) =>
  library.saveMapView(id, view),
);
ipcMain.handle('library:saveMapGrid', async (_e, id: unknown, grid: unknown) =>
  orRefused(library.saveMapGrid(id, grid)),
);
ipcMain.handle('library:loadMapScene', async (_e, id: unknown) => library.loadMapScene(id));
ipcMain.handle('library:saveMapScene', async (_e, id: unknown, scene: unknown) =>
  library.saveMapScene(id, scene),
);
ipcMain.handle('library:renameMap', async (_e, id: unknown, name: unknown) =>
  orRefused(library.renameMap(id, name)),
);
ipcMain.handle('library:removeMap', async (_e, id: unknown) => {
  // Write a waiting fog or effects save first: before the folder goes, so no
  // late save recreates it, and so nothing painted is lost if the map can't be
  // removed after all (its video still in use)
  await fogSaves.flushFor(id);
  await effectSaves.flushFor(id);
  return library.removeMap(id);
});
ipcMain.handle('library:reorderMaps', async (_e, ids: unknown) => orRefused(library.reorderMaps(ids)));
ipcMain.handle('library:saveSettings', async (_e, patch: unknown) => library.saveSettings(patch));
ipcMain.handle('library:revealFolder', async () => {
  try {
    const folder = path.join(app.getPath('userData'), 'library');
    await fs.mkdir(folder, { recursive: true });
    await shell.openPath(folder);
    return true;
  } catch (err) {
    console.error('Failed to open the library folder:', err);
    return false;
  }
});

// ─── Slideshow ────────────────────────────────────────────────────────────────
//
// The GM window asks for a listing when the slideshow starts; the folder's path
// never leaves this process (see slideshow.ts).

ipcMain.handle('slideshow:list', async (): Promise<SlideshowListing> => library.listSlideshow());

/** Choose the slideshow folder in a dialog; its listing, or null if cancelled. */
ipcMain.handle('slideshow:chooseFolder', async (): Promise<SlideshowListing | null> => {
  if (!isOpen(gmWindow)) return null;
  const chosen = await dialog.showOpenDialog(gmWindow, {
    title: 'Slideshow folder',
    buttonLabel: 'Choose folder',
    defaultPath: await library.slideshowFolder(),
    properties: ['openDirectory', 'createDirectory'],
  });
  const folder = chosen.filePaths[0];
  if (chosen.canceled || !folder) return null;
  await library.setSlideshowFolder(folder);
  return library.listSlideshow(folder);
});

ipcMain.handle('slideshow:revealFolder', async () => {
  try {
    const folder = await library.slideshowFolder();
    if (folder === library.defaultSlideshowFolder()) await fs.mkdir(folder, { recursive: true });
    // An empty string when it opened; the error otherwise (a chosen folder that is gone)
    return (await shell.openPath(folder)) === '';
  } catch (err) {
    console.error('Failed to open the slideshow folder:', err);
    return false;
  }
});

// ─── Project files (the whole library in one file) ────────────────────────────

// Written as .kitchenvtt; .minivtt is the same format, from before the app was renamed
const PROJECT_EXTENSION = 'kitchenvtt';
const EXPORT_FILTERS = [{ name: 'Kitchen VTT project', extensions: [PROJECT_EXTENSION] }];
const IMPORT_FILTERS = [{ name: 'Kitchen VTT project', extensions: [PROJECT_EXTENSION, 'minivtt'] }];

const projectErrorMessage = (err: unknown, fallback: string) => {
  if (err instanceof library.ProjectError) return err.message;
  console.error(fallback, err);
  return fallback;
};

ipcMain.handle(
  'library:exportProject',
  async (): Promise<ProjectResult<{ maps: number; handouts: number; tokens: number }> | null> => {
    if (!isOpen(gmWindow)) return null;
    const date = new Date().toISOString().slice(0, 10);
    const chosen = await dialog.showSaveDialog(gmWindow, {
      title: 'Export project',
      buttonLabel: 'Export',
      defaultPath: path.join(app.getPath('documents'), `Kitchen VTT project ${date}.${PROJECT_EXTENSION}`),
      filters: EXPORT_FILTERS,
    });
    if (chosen.canceled || !chosen.filePath) return null;
    // Include fog and effects painted in the last moment before exporting
    await flushAllSaves();
    try {
      const counts = await library.exportProject(chosen.filePath);
      return { ok: true, fileName: path.basename(chosen.filePath), ...counts };
    } catch (err) {
      return { ok: false, error: projectErrorMessage(err, 'Couldn’t save the project file.') };
    }
  },
);

ipcMain.handle('library:importProject', async (): Promise<ProjectResult<ProjectImportSummary> | null> => {
  if (!isOpen(gmWindow)) return null;
  const chosen = await dialog.showOpenDialog(gmWindow, {
    title: 'Import project',
    buttonLabel: 'Import',
    properties: ['openFile'],
    filters: IMPORT_FILTERS,
  });
  const sourcePath = chosen.filePaths[0];
  if (chosen.canceled || !sourcePath) return null;
  try {
    const summary = await library.importProject(sourcePath);
    return { ok: true, fileName: path.basename(sourcePath), ...summary };
  } catch (err) {
    return { ok: false, error: projectErrorMessage(err, 'Couldn’t import the project file.') };
  }
});

ipcMain.handle('library:clear', async (): Promise<{ left: number }> => {
  // Write waiting fog and effects saves first, so no late save recreates a
  // removed map's folder
  await flushAllSaves();
  return library.clearLibrary();
});

ipcMain.handle('library:importHandoutsFromDialog', async () => importFromDialog('handout'));
ipcMain.handle('library:importHandouts', async (_e, paths: unknown) => importFiles(paths, 'handout'));
ipcMain.handle('library:loadHandoutMedia', async (_e, id: unknown) =>
  isLibraryId(id) && (await library.resolveHandoutPath(id)) ? mediaUrlOf(id) : null,
);
ipcMain.handle('library:loadHandoutThumb', async (_e, id: unknown) => library.loadHandoutThumb(id));
ipcMain.handle('library:rotateHandout', async (_e, id: unknown, rotation: unknown) =>
  orRefused(library.rotateHandout(id, rotation)),
);
ipcMain.handle('library:renameHandout', async (_e, id: unknown, name: unknown) =>
  orRefused(library.renameHandout(id, name)),
);
ipcMain.handle('library:removeHandout', async (_e, id: unknown) => library.removeHandout(id));

ipcMain.handle('library:addToken', async (_e, name: unknown, png: unknown) => {
  try {
    return await library.addToken(name, png);
  } catch (err) {
    console.error('Failed to add a token picture:', err);
    return null;
  }
});
ipcMain.handle('library:renameToken', async (_e, id: unknown, name: unknown) =>
  orRefused(library.renameToken(id, name)),
);
ipcMain.handle('library:setTokenSize', async (_e, id: unknown, size: unknown) =>
  orRefused(library.setTokenSize(id, size)),
);
ipcMain.handle('library:removeToken', async (_e, id: unknown) => library.removeToken(id));

/** The file a map-media:// id names, and its content type: a map, a handout, a token picture or a slideshow picture. */
async function resolveMedia(id: string): Promise<{ file: string; type: string } | null> {
  if (library.isSlideshowId(id)) return library.slideshowPicture(id);
  if (library.isTokenId(id)) {
    const picture = await library.resolveTokenPath(id);
    return picture ? { file: picture, type: 'image/png' } : null;
  }
  const file = library.isHandoutId(id)
    ? await library.resolveHandoutPath(id)
    : await library.resolveMapMediaPath(id);
  return file ? { file, type: library.mediaMimeType(file) } : null;
}

// ─── App lifecycle ────────────────────────────────────────────────────────────

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createGmWindow();
});

// Write any waiting fog or effects save, and finish one being written, before
// the process exits: cut short, the file would be lost. The same goes for an
// index write, such as the view save the GM window sends as it closes.
let quitAfterFlush = false;
app.on('before-quit', (event) => {
  // First the GM window sends what it is still encoding; then quit again
  if (isOpen(gmWindow) && !gmSettled) {
    event.preventDefault();
    settleGmWindow('quit');
    return;
  }
  if (quitAfterFlush || (!fogSaves.isBusy() && !effectSaves.isBusy() && !library.isIndexBusy())) return;
  event.preventDefault();
  quitAfterFlush = true;
  void flushAllSaves()
    .then(library.whenIndexIdle)
    .finally(() => app.quit());
});

app.whenReady().then(async () => {
  // Before anything reads the library: it may still be in Mini VTT's folder
  await library.moveLibraryFromOldName();
  // The menu bar is never shown; the menu only provides these shortcuts. It
  // leaves out Electron's page zoom (Ctrl+= / Ctrl+- / Ctrl+0): that zooms
  // every window, the player screen too, and the GM window uses those keys to
  // zoom its own view of the map.
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'Kitchen VTT',
        submenu: [
          { role: 'reload' },
          { role: 'toggleDevTools' },
          { role: 'togglefullscreen' },
          { role: 'quit' },
        ],
      },
      { role: 'editMenu' },
    ]),
  );
  protocol.handle('map-media', async (request) => {
    const media = await resolveMedia(new URL(request.url).hostname);
    if (!media) return new Response('Not found', { status: 404 });
    const mediaPath = media.file;
    // Streamed straight from the file rather than with net.fetch: when a
    // window drops the media (map switched or removed), this stream closes at
    // once and lets go of the file. A net.fetch of the file kept it open for
    // as long as it took to read it all, so a video map couldn't be deleted.
    const { size } = await fs.stat(mediaPath);
    const headers = {
      'Content-Type': media.type,
      'Accept-Ranges': 'bytes',
      'Access-Control-Allow-Origin': '*',
    };
    // Exactly the bytes asked for: a video asks for the rest of the file from
    // where it left off (see byteRange)
    const range = library.byteRange(request.headers.get('range'), size);
    if (range === 'unsatisfiable') {
      return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } });
    }
    if (size === 0) return new Response(null, { headers: { ...headers, 'Content-Length': '0' } });
    const { start, end } = range ?? { start: 0, end: size - 1 };
    const stream = createReadStream(mediaPath, { start, end });
    const body = Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>;
    return new Response(body, {
      status: range ? 206 : 200,
      headers: {
        ...headers,
        'Content-Length': String(end - start + 1),
        ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
      },
    });
  });
  // In the background: folders of removed maps that couldn't be deleted yet
  void library.removeLeftovers();
  void library
    .chosenPlayerDisplay()
    .then((id) => {
      lastPlayerDisplayId ??= id;
    })
    .catch(() => undefined);
  createGmWindow();
});
