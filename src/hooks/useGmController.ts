// The GM window's state and what can be done with it, apart from how it is
// laid out (App.tsx). It owns the library and the loaded map's state and wires
// the pieces together: the fog lives in useFog, the painted effects in
// useEffectLayer, the spell areas in useAreas, the markers in useMarkers, the tokens in useTokens
// (their pictures in useTokenLibrary). The keyboard shortcuts are handled here too; their keys are
// in lib/shortcuts.ts.
//
// The window gets it in groups (library, tools, player view…), each the same
// object until one of its values changes and with actions of a fixed identity,
// so memoized parts of the layout skip the renders that dragging the player
// frame or an area causes on every animation frame.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AreaGrid,
  AreaShape,
  BackupInfo,
  GridStyle,
  EffectKind,
  HandoutMeta,
  ImportResult,
  LibrarySnapshot,
  MapEntryMeta,
  MapGrid,
  MapPan,
  MapToken,
  MapView,
  MarkerColor,
  MediaType,
  OptionalTool,
  PlayerScreenOption,
  Point,
  ProblemReport,
  RulerState,
  ScreenText,
  StartNotice,
  TokenColor,
  TokenMeta,
} from '../types/map';
import { forgetThumb } from '../components/MapLibraryPanel';
import type { FogShape, MapStageProps, Tool, ViewControls, WallMode } from '../components/MapStage';
import { screenDimensions } from '../components/SettingsDialog';
import type { Calibration, GridMethod } from '../components/GridCalibrationBar';
import { useFog } from './useFog';
import { useHandlers } from './useHandlers';
import { useEffectLayer } from './useEffectLayer';
import { useSettings } from './useSettings';
import { useAreas } from './useAreas';
import { useLoadedMap } from './useLoadedMap';
import { useRoomEdits } from './useRoomEdits';
import { useMarkers } from './useMarkers';
import { useTokens, type TokenFlag } from './useTokens';
import { useTokenLibrary } from './useTokenLibrary';
import { toPlayerTokens } from '../lib/tokens';
import { useScene } from './useScene';
import { detectGridCell } from './detectGrid';
import { usePlayerOverlays } from './usePlayerOverlays';
import { useLightingSync } from './useLightingSync';
import { isSquareScale } from '../lib/squareCheck';
import { blockingSegments, NO_DARKNESS, sceneHasContent } from '../lib/scene';
import { DEFAULT_LIGHT, pixelsPerFoot, type LightStyle } from '../lib/sceneLights';
import { bindingFor, type Command } from '../lib/shortcuts';
import type { Preferences } from '../lib/settings';
import { cleanScreenText, MAX_SCREEN_TEXT, MAX_SCREEN_TEXTS } from '../lib/textScreen';
import {
  clamp,
  clampZoom,
  MAX_ZOOM,
  MIN_ZOOM,
  mapToOriented,
  orientedSize,
  orientedToMap,
  screenToMapDirection,
  stepZoom,
  type Size,
} from '../lib/geometry';
import { deletesInLibrary, keyLabel, shortcutsPaused } from '../lib/platform';
import { smallerVideoSize } from '../lib/video';
import type { PingColor, PingTool } from '../lib/ping';
import { parseBrightness, type TimeOfDay } from '../lib/timeOfDay';
import {
  DEFAULT_FEET_PER_CELL,
  GRID_SHOWN_MODES,
  gridFits,
  gridFromCorners,
  gridFromFit,
  gridFromSize,
  nearestFit,
  normalizeGrid,
  typedCell,
  type GridFit,
} from '../lib/grid';
import { AREA_SQUARES_MODES, MAX_AREAS, toDrawnAreas } from '../lib/areas';
import { chooseOne, confirmAction, notify, pressedControl, type Anchor } from '../ui/notify';

export const MIN_BRUSH = 10;
export const MAX_BRUSH = 600;
export const BRUSH_STEP = 10;

/** What True scale needs first: the screen size, the player screen open (to know its pixels), or the map's grid. */
export type TrueScaleNeed = 'setup' | 'player' | 'grid';
/** What adding a shape needs first: the map's grid, or room (the map has as many as it can). */
export type ShapesNeed = 'grid' | 'full';

/** A change to a map's orientation, from its menu in the library. */
export interface OrientationChange {
  rotation?: number;
  mirrorHorizontal?: boolean;
  mirrorVertical?: boolean;
}

/** The map library: the maps and handouts, which are selected, and what can be done with them. */
export interface GmLibrary {
  /** Until the library has been read on start-up */
  loading: boolean;
  maps: MapEntryMeta[];
  /** The map loaded in the GM window, or null */
  currentMapId: string | null;
  selectedMapId: string | null;
  selectMap: (id: string) => void;
  loadMap: (id: string) => void;
  /** Loads the map if need be and starts measuring its grid */
  measureMapGrid: (id: string) => void;
  /** Loads the map if need be, and takes its walls, doors and lights from a file chosen in a dialog */
  importMapWalls: (id: string) => void;
  reorderMaps: (ids: string[]) => void;
  renameMap: (id: string, name: string) => void;
  /** Asks first; a loaded map is let go of in both windows before its files go */
  removeMap: (id: string) => void;
  changeOrientation: (id: string, change: OrientationChange) => void;
  /** Opens the file dialog; the first map added is loaded */
  addMaps: () => void;
  dropMaps: (files: File[]) => void;
  /** Pictures pasted from the clipboard, or files copied in a file manager; the first is selected */
  pasteMaps: (files: File[]) => void;
  handouts: HandoutMeta[];
  selectedHandoutId: string | null;
  selectHandout: (id: string) => void;
  /** Shows the handout on the player screen, or hides it if it is shown */
  toggleHandout: (handout: HandoutMeta) => void;
  rotateHandout: (id: string) => void;
  renameHandout: (id: string, name: string) => void;
  /** Asks first */
  removeHandout: (id: string) => void;
  addHandouts: () => void;
  dropHandouts: (files: File[]) => void;
  pasteHandouts: (files: File[]) => void;
}

/** The active tool and its options, and what they do to the loaded map. */
export interface GmTools {
  /** Whether a map is loaded; every tool but View needs one */
  hasMap: boolean;
  tool: Tool;
  /** Leaving the View and Spells tools drops the selected spell area */
  setTool: (tool: Tool) => void;
  brushSize: number;
  setBrushSize: (size: number) => void;
  /** How the Fog tool draws */
  fogShape: FogShape;
  setFogShape: (shape: FogShape) => void;
  /** What the Walls tool draws */
  wallMode: WallMode;
  setWallMode: (mode: WallMode) => void;
  /** How the Walls tool's next light looks; the selected light, if one is, takes a change too */
  lightStyle: LightStyle;
  setLightStyle: (style: LightStyle) => void;
  /** The selected light's look, its reach in feet; null when no light is selected */
  selectedLight: LightStyle | null;
  /** Something is selected in the Walls tool, so Remove can remove it */
  sceneSelected: boolean;
  removeSceneSelected: () => void;
  /** The map's darkness where no light reaches ('#ffffff': none) */
  ambient: string;
  setAmbient: (ambient: string) => void;
  /** Takes the loaded map's walls, doors and lights from a file chosen in a dialog */
  importWalls: () => void;
  /** The colour painted, and given to new shapes */
  effectKind: EffectKind;
  /** In the Spells tool, the selected shape takes the colour too */
  setEffectKind: (kind: EffectKind) => void;
  /** Undo and redo apply to the layer of the active tool: effects in the Effects tool, markers in the Markers tool, walls and doors in the Walls tool, otherwise fog */
  canUndo: boolean;
  canRedo: boolean;
  undo: () => void;
  redo: () => void;
  canClearEffects: boolean;
  clearEffects: () => void;
  /** Asks first */
  revealAll: () => void;
  coverAll: () => void;
  /** The View tool's ping in use, or null: the frame drags as usual */
  pingTool: PingTool | null;
  /** Turns that ping on, or off if it already was */
  togglePingTool: (ping: PingTool) => void;
  pingColor: PingColor;
  setPingColor: (color: PingColor) => void;
  /** The Markers tool: the colour of the next marker, and of the selected one */
  markerColor: MarkerColor;
  setMarkerColor: (color: MarkerColor) => void;
  /** Its size: squares across on a map with a grid (measureNeedsGrid false), else a radius in map pixels */
  markerSize: number;
  setMarkerSize: (size: number) => void;
  /** The selected marker's letter, or the one the next marker gets; '' for none */
  markerLetter: string;
  /** Whether a marker is selected, so its letter can be changed */
  markerSelected: boolean;
  /** The selected marker's letter, A to Z; '' for none */
  setMarkerLetter: (letter: string) => void;
  canClearMarkers: boolean;
  /** Undo brings them back */
  clearMarkers: () => void;
  /** Adds a spell area, or starts measuring the grid when the map has none (it follows the save) */
  addArea: (shape: AreaShape) => void;
  shapesNeed: ShapesNeed | null;
  /** The Measure tool measures a straight line instead of movement */
  measureStraight: boolean;
  setMeasureStraight: (straight: boolean) => void;
  /** The loaded map has no grid yet, so distances can't be measured */
  measureNeedsGrid: boolean;
  /** Starts measuring the loaded map's grid */
  measureGrid: () => void;
}

/** The player view: its zoom, and the ways of setting it. */
export interface GmPlayerView {
  zoom: number;
  /** Kept within the zoom range */
  setZoom: (zoom: number) => void;
  /** Locked, the zoom is left alone by the wheel, the keys and the zoom controls */
  zoomLocked: boolean;
  toggleZoomLock: () => void;
  /** Fill screen: the map fills the player screen with no black edges, and the frame stays on the map */
  fillScreen: boolean;
  toggleFillScreen: () => void;
  /** Whether the zoom is true scale: the map's squares the size set in Settings → Player screen */
  atTrueScale: boolean;
  trueScaleNeeds: TrueScaleNeed | null;
  /** Applies true scale, or starts measuring the grid when that is what it needs */
  trueScale: () => void;
  /** The map's time of day and brightness on the player screen (kept for each map) */
  timeOfDay: TimeOfDay;
  setTimeOfDay: (time: TimeOfDay) => void;
  brightness: number;
  setBrightness: (brightness: number) => void;
}

/** The player screen: whether it is open, and what it shows besides the map. */
export interface GmPlayerScreen {
  playerOpen: boolean;
  /** Opens the player window, or brings it to the front */
  openPlayer: () => void;
  /** Opens the player window, or closes it if it is open */
  togglePlayer: () => void;
  /** The screens the player window can go on, for the menu beside Player screen */
  listScreens: () => Promise<PlayerScreenOption[]>;
  /** Opens the player window on a screen, or moves it there */
  openPlayerOn: (id: number) => void;
  blackout: boolean;
  toggleBlackout: () => void;
  /** The handout players see, or null */
  activeHandoutId: string | null;
  activeHandoutName: string | null;
  hideHandout: () => void;
  /** The words on black players see: the kill screen (Ctrl+K) or the GM's own text; null when none */
  textScreen: { text: string; kill: boolean } | null;
  /** The GM's own lines kept ready to show (a setting) */
  screenTexts: ScreenText[];
  /** Shows a line in place of whatever text players see: red for a kill line, white otherwise */
  showText: (text: string, kill: boolean) => void;
  hideText: () => void;
  /** Keeps a line ready to show; false if it can't be kept (it says why) */
  saveText: (text: string) => boolean;
  removeText: (text: string) => void;
  /** Marks a saved line as a kill line (red, and one Ctrl+K picks from) or not */
  setTextKill: (text: string, kill: boolean) => void;
  /** Whether the Text popover in the player controls is open (Ctrl+Shift+K) */
  textPanelOpen: boolean;
  setTextPanelOpen: (open: boolean) => void;
  /** The slideshow players see in place of the map, or null */
  slideshow: { folderName: string; count: number } | null;
  /** Starts the slideshow (it replaces a blackout), or stops it */
  toggleSlideshow: () => void;
  /** The map players are held on (Hold, H), while the GM gets another ready; null when not held */
  held: { mapId: string; name: string } | null;
  /** Holds the player screen on the map as it is, or shows players the GM window's map again */
  toggleHold: () => void;
}

/** The GM's settings that the toolbar and the Settings dialog change; saved as they change. */
/** What changing a setting needs an action of its own for: more happens than saving it. */
type SettingsWithAction = 'hiddenTools' | 'showLibrary' | 'showRulerToPlayers';

export interface GmSettings extends Preferences {
  /** Change some settings and save them */
  change: (patch: Partial<Omit<Preferences, SettingsWithAction>>) => void;
  /** Brings the interface back first if it is hidden */
  toggleLibrary: () => void;
  /** Toolbar and panel hidden so the map fills the window; not saved, so the app always starts with them */
  interfaceHidden: boolean;
  toggleInterface: () => void;
  /** Hiding the current tool goes back to the View tool */
  toggleToolShown: (tool: OptionalTool) => void;
  /** Off, then the player screen, then both windows, then off again */
  stepShowGrid: () => void;
  /** Off, then the squares over the areas, then the squares alone, then off again */
  stepAreaSquares: () => void;
  /** Shows players the ruler on the map, or takes it away, at once */
  setShowRulerToPlayers: (show: boolean) => void;
  /** Shows a new opacity at once; `save` once the slider is let go */
  setOpacity: (layer: OpacityLayer, value: number, save: boolean) => void;
  /** The player screen's diagonal, from the slider of the check with squares: at once; `save` once it is let go */
  setDiagonal: (diagonal: number, save: boolean) => void;
}

/** The layers with an opacity setting. */
export type OpacityLayer =
  'markerOpacity' | 'effectOpacity' | 'areaOpacity' | 'squareOpacity' | 'gridOpacity';

/** Commands for the app as a whole: dialogs, project files and the window. */
export interface GmApp {
  openSettings: () => void;
  openShortcuts: () => void;
  openWelcome: () => void;
  exportProject: () => void;
  importProject: () => void;
  /** Removes every map and handout, after asking */
  newProject: () => void;
  revealLibraryFolder: () => void;
  openBackups: () => void;
  openReport: () => void;
  chooseSlideshowFolder: () => void;
  revealSlideshowFolder: () => void;
  toggleFullScreen: () => void;
  /** Sends what is still on its way first */
  reload: () => void;
  toggleDevTools: () => void;
  /** Sends what is still on its way first */
  quit: () => void;
}

/** The dialog that is open, if any, and what the dialogs show that isn't a setting. */
export interface GmDialogs {
  open: 'welcome' | 'settings' | 'shortcuts' | 'backups' | 'report' | null;
  close: () => void;
  /** The player window's size in pixels, for the screen size Settings works out; null while it is closed */
  viewportSize: Size | null;
  /** Welcome: whether it opens on start-up */
  showWelcome: boolean;
  setShowWelcome: (show: boolean) => void;
  /** Settings: whether players see the squares that check the size */
  squareCheck: boolean;
  setSquareCheck: (on: boolean) => void;
  listBackups: () => Promise<BackupInfo[]>;
  /** Asks first; the window reloads once it is back. False when nothing was restored */
  restoreBackup: (backup: BackupInfo) => Promise<boolean>;
  makeReport: () => Promise<ProblemReport | null>;
  saveReport: () => void;
  openIssues: () => void;
}

/** The Tokens tool and the token library: what the toolbar and the library's Tokens tab show and do. */
export interface GmTokens {
  /** Whether the Tokens tool is in the tool rail; the library's Tokens tab shows only then */
  shown: boolean;
  /** The library's token pictures, newest first */
  pictures: TokenMeta[];
  selectedPictureId: string | null;
  selectPicture: (id: string) => void;
  /** Pictures picked, dropped or pasted: each is shrunk and kept in the library */
  addPictures: (files: File[]) => void;
  renamePicture: (id: string, name: string) => void;
  /** Asks first; tokens of it already on maps stay, as plain tokens */
  removePicture: (id: string) => void;
  /** A token of the picture in the middle of the player view (a double-click on its card) */
  placePicture: (id: string) => void;
  /** A plain token, of the tool's colour and size, in the middle of the player view */
  addPlain: () => void;
  /** The tool's colour, and the selected token's ring (or disc) */
  color: TokenColor;
  setColor: (color: TokenColor) => void;
  /** Its size: a creature size in squares on a map with a grid (hasGrid), else a radius in map pixels */
  size: number;
  setSize: (size: number) => void;
  hasGrid: boolean;
  /** The selected token, or null */
  selected: MapToken | null;
  /** Whether the selected token shows a library picture (else it is plain, or its picture is gone) */
  selectedHasPicture: boolean;
  setName: (name: string) => void;
  setFlag: (flag: TokenFlag, on: boolean) => void;
  rotate: () => void;
  removeSelected: () => void;
  /** Whether tokens keep to the grid's squares, on a map with a grid */
  snap: boolean;
  toggleSnap: () => void;
}

/** Measuring the loaded map's grid, while it goes on. */
export interface GmCalibration {
  calibration: Calibration;
  /** The grid the corners and fields give, or null until there are two corners */
  preview: MapGrid | null;
  hasGrid: boolean;
  /** The grids of whole squares that fit the map, fewest squares first */
  fits: GridFit[];
  /** The map's size as the GM sees it, turned with the map */
  mapSize: Size;
  /** Whether the map is turned a quarter */
  turned: boolean;
  /** Where a grid line lies before an offset is typed, as the GM sees the map; null until there is a grid */
  placedOffset: Point | null;
  /** Whether there is a grid to move in Offset: one shown, or the map's own */
  canOffset: boolean;
  change: (calibration: Calibration) => void;
  /** Change how the grid is set */
  chooseMethod: (method: GridMethod) => void;
  /** Show the next grid that fits the image: smaller (1) or larger (-1) squares */
  stepFit: (direction: 1 | -1) => void;
  save: () => void;
  remove: () => void;
  cancel: () => void;
}

/** Everything the GM window shows and does. */
export interface GmController {
  library: GmLibrary;
  tools: GmTools;
  tokens: GmTokens;
  playerView: GmPlayerView;
  playerScreen: GmPlayerScreen;
  settings: GmSettings;
  app: GmApp;
  dialogs: GmDialogs;
  /** Null unless the grid is being measured */
  calibration: GmCalibration | null;
  /** The map area: map, fog, player frame, spell areas, ruler (changes with every frame of a drag) */
  stage: MapStageProps;
}

const VIEW_SAVE_DELAY_MS = 400;

/** With Move the player view when you let go: how long the wheel rests before players see its zoom */
const WHEEL_GESTURE_MS = 400;

/** The square size the first fit to the image size is nearest, on a map without a grid (pixels) */
const USUAL_CELL_PX = 100;

/** The arrow keys' directions on screen, for nudging an area. */
const ARROW_DIRECTIONS: Record<string, Point> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};

/**
 * Whether a map is viewed the same way. Its lists are replaced when they
 * change, never edited, and a frame not placed yet (null) is no change.
 */
const sameView = (before: MapView, now: MapView) =>
  (Object.keys(now) as (keyof MapView)[]).every((key) =>
    key === 'pan'
      ? !before.pan || !now.pan || (before.pan.x === now.pan.x && before.pan.y === now.pan.y)
      : before[key] === now[key],
  );

/** Pan and fog to apply once the map being loaded has finished loading. */
interface PendingRestore {
  mapId: string;
  name: string;
  mediaType: MediaType;
  /** null: never framed, so centre the player frame */
  pan: MapPan | null;
  fog: string | null;
  effects: string | null;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** "3 maps and 2 handouts", with ", and 4 tokens" when there are any. */
const projectCounts = ({ maps, handouts, tokens }: { maps: number; handouts: number; tokens: number }) =>
  tokens > 0
    ? `${plural(maps, 'map')}, ${plural(handouts, 'handout')} and ${plural(tokens, 'token')}`
    : `${plural(maps, 'map')} and ${plural(handouts, 'handout')}`;

/** Say why the window has just started again, or, reloaded by the GM, only what players see now. */
function tellStartNotice(notice: StartNotice) {
  const blackout = 'Players see a blackout, as something covered their map: press B to end it.';
  if (notice.kind === 'reloaded') {
    if (notice.blackout) notify(blackout, 'info', { anchor: null, durationMs: 10000 });
    return;
  }
  const covered = notice.blackout ? ` ${blackout}` : '';
  if (notice.kind === 'crashed') {
    notify(`This window crashed and was loaded again. Your maps are as they were.${covered}`, 'error', {
      anchor: null,
      durationMs: 10000,
    });
    return;
  }
  notify(`The library is as it was in the backup.${covered}`, 'info', {
    anchor: null,
    durationMs: covered ? 10000 : 6000,
  });
  if (notice.missing.length > 0) {
    const names = notice.missing.slice(0, 5).map((name) => `“${name}”`);
    const more = notice.missing.length - names.length;
    notify(
      `Not brought back, as their files were removed since: ${names.join(', ')}${more > 0 ? ` and ${more} more` : ''}. Add them again if you still have them.`,
      'error',
      { anchor: null, durationMs: 12000 },
    );
  }
}

/** Resolves once React has rendered and the browser has painted. */
const afterPaint = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

// Video maps already checked this session: the advice shows once per map
const checkedVideos = new Set<string>();

/** Suggest a smaller copy of a video map this computer can't decode in hardware. */
async function adviseOnVideo(mapId: string, name: string, size: Size) {
  if (checkedVideos.has(mapId)) return;
  checkedVideos.add(mapId);
  const codec = await window.electronAPI?.loadVideoCodec(mapId);
  if (!codec) return;
  const smaller = await smallerVideoSize(codec, size);
  if (!smaller) return;
  notify(
    `“${name}” is a ${size.w} × ${size.h} video, too large for this computer to decode in hardware. ` +
      `It will use a lot of CPU and may stutter on the player screen; a copy at ${smaller.w} × ${smaller.h} ` +
      'plays much more smoothly.',
    'info',
    { durationMs: 15000 },
  );
}

export function useGmController(): GmController {
  const api = window.electronAPI;

  // ─── Library ────────────────────────────────────────────────────────────────
  const [loading, setLoading] = useState(true);
  const [maps, setMaps] = useState<MapEntryMeta[]>([]);
  const [handouts, setHandouts] = useState<HandoutMeta[]>([]);
  const [selectedMapId, setSelectedMapId] = useState<string | null>(null);
  const [selectedHandoutId, setSelectedHandoutId] = useState<string | null>(null);

  // ─── Loaded map ─────────────────────────────────────────────────────────────
  // One object, replaced whole when a map is loaded or unloaded (useLoadedMap)
  const loadedMap = useLoadedMap();
  const {
    id: currentMapId,
    loadedFrom,
    mediaUrl,
    mediaType,
    mediaSize,
    zoom,
    // The player frame, moved once per animation frame while dragged (see applyPan)
    pan,
    rotation,
    mirrorHorizontal,
    mirrorVertical,
    grid,
    rooms,
    markers,
    tokens,
    timeOfDay,
    brightness,
    scene,
    sceneUnreadable,
  } = loadedMap.map;
  const {
    setMediaSize,
    setZoom,
    setPan,
    setRotation,
    setMirrorHorizontal,
    setMirrorVertical,
    setGrid,
    setRooms,
    setMarkers,
    setTokens,
    setTimeOfDay,
    setBrightness,
  } = loadedMap;
  // The map loaded now, for work that waited for a file or a dialog meanwhile
  const currentMapIdRef = useRef(currentMapId);
  currentMapIdRef.current = currentMapId;
  const loadedRef = useRef(loadedMap.map);
  loadedRef.current = loadedMap.map;

  // ─── Tools ──────────────────────────────────────────────────────────────────
  const [tool, setTool] = useState<Tool>('view');
  const [altHeld, setAltHeld] = useState(false);
  const [shiftHeld, setShiftHeld] = useState(false);
  const [brushSize, setBrushSize] = useState(80);
  const fog = useFog();
  const effects = useEffectLayer();
  const { whenIdle: fogIdle, detach: detachFog, setBlockers: setFogBlockers } = fog;
  const { whenIdle: effectsIdle, detach: detachEffects } = effects;
  const [effectKind, setEffectKind] = useState<EffectKind>('fire');
  // Fog tool: brush, freehand lasso, rectangle, or marking out rooms
  const [fogShape, setFogShape] = useState<FogShape>('brush');
  const [wallMode, setWallMode] = useState<WallMode>('select');
  const [lightStyle, setLightStyle] = useState<LightStyle>(DEFAULT_LIGHT);
  // A tool change, V included, leaves it for the plain View tool
  const [pingTool, setPingTool] = useState<PingTool | null>(null);
  // Measure tool: whether the toolbar picked the straight line instead of
  // movement (counted by the movementRule setting)
  const [measureStraight, setMeasureStraight] = useState(false);

  // ─── Settings (saved as they change) ────────────────────────────────────────
  const {
    settings,
    update: updateSettings,
    preview: previewSettings,
    restore: restoreSettings,
  } = useSettings();
  const {
    hiddenTools,
    showLibrary,
    showWelcome,
    diagonalRule: movementRule,
    // The ruler can be shown on the player screen too; it is sent as it changes
    showRulerToPlayers,
    // The map's own grid can be drawn on the player screen, and in the GM window too
    showGrid,
    // How it is drawn, in both windows
    gridColor,
    gridOpacity,
    gridWidth,
    wheelZoomsView,
    // The squares each spell area covers, over the areas or alone, in both windows
    areaSquares,
    // Locks the player view zoom: the wheel, the keys and the toolbar leave it alone
    lockZoom: zoomLocked,
    // Players see a drag or wheel zoom of the frame once it ends
    moveViewOnRelease,
    playerScreenDiagonal: screenDiagonal,
    gridSize,
    // New maps and handouts taller than wide are turned this much (the main process applies it)
    portraitRotation,
    frameColor,
    pingColor,
    // How strongly each layer shows; effects and spell areas on the player screen too
    markerOpacity,
    effectOpacity,
    areaOpacity,
    squareOpacity,
    slideshowSeconds,
    showRuleHints,
    // Lights and darkness of Universal VTT maps on the player screen
    showLighting,
    // Whether the fog tools stop at windows
    fogThroughWindows,
    // House rule: a cone never skips the square at its tip
    coneTipSquare,
    // Whether tokens keep to the grid's squares (the Tokens tool's Snap)
    tokenSnap,
    // Players see a token move while it is dragged, not only once it is let go
    liveTokenDrag,
    // The GM's own lines for the player screen; kill lines join the kill screen's phrases
    screenTexts,
  } = settings;
  // Fog strokes and shapes stop at the map's walls and closed doors, and at
  // its windows unless the setting lets the fog through them
  useEffect(
    () => setFogBlockers(scene ? blockingSegments(scene, !fogThroughWindows) : null),
    [scene, fogThroughWindows, setFogBlockers],
  );
  const showRulerRef = useRef(false);
  showRulerRef.current = showRulerToPlayers;
  const rulerRef = useRef<RulerState | null>(null);

  // ─── Spell areas and grid measuring (per map) ───────────────────────────────
  const spellAreas = useAreas(grid, { rotation, mirrorHorizontal, mirrorVertical }, mediaSize);
  const { areas, selectedId: selectedAreaId, select: setSelectedAreaId } = spellAreas;
  const [calibration, setCalibration] = useState<Calibration | null>(null);

  // ─── Fog rooms (per map, part of the loaded map; saved with its view) ────────
  const roomEdits = useRoomEdits(rooms, setRooms);

  // ─── Markers (per map, part of the loaded map; saved with its view) ──────────
  const markerTool = useMarkers(currentMapId, markers, setMarkers, grid);

  // ─── Tokens (per map, part of the loaded map; saved with its view) ───────────
  const tokenLibrary = useTokenLibrary();
  const { setPictures: setTokenPictures, hasPicture: hasTokenPicture } = tokenLibrary;
  const tokenTool = useTokens(
    currentMapId,
    tokens,
    setTokens,
    grid,
    !!grid && tokenSnap,
    tokenLibrary.pictures,
    tokenLibrary.rememberSize,
  );
  const { edits: tokenEdits, selected: selectedToken } = tokenTool;
  const selectedTokenId = selectedToken?.id ?? null;

  // ─── Walls and doors (per map, part of the loaded map; saved as they change) ─
  const markHasScene = useCallback(
    (id: string) =>
      setMaps((entries) =>
        entries.map((entry) => (entry.id === id && !entry.hasScene ? { ...entry, hasScene: true } : entry)),
      ),
    [],
  );
  const sceneTool = useScene(currentMapId, scene, loadedMap.setScene, markHasScene, sceneUnreadable);
  // Map pixels per foot, for the Walls tool's lights (sized in feet)
  const feetScale = pixelsPerFoot(grid, mediaSize);
  const { edits: markerEdits, selectedId: selectedMarkerId } = markerTool;

  // ─── Player screen ──────────────────────────────────────────────────────────
  const [playerOpen, setPlayerOpen] = useState(false);
  const [viewportSize, setViewportSize] = useState<Size | null>(null);
  const [fillScreen, setFillScreen] = useState(false);
  // What players see in place of the map or over it: blackout, slideshow,
  // kill screen and the rule hint (usePlayerOverlays)
  const killLines = useMemo(
    () => screenTexts.filter((line) => line.kill).map((line) => line.text),
    [screenTexts],
  );
  const overlays = usePlayerOverlays({ portraitRotation, killLines, slideshowSeconds, showRuleHints });
  const [textPanelOpen, setTextPanelOpen] = useState(false);
  // The map's lights and darkness, sent when the map, a door or the setting changes
  const { sent: overlayState, blackout, textScreen, slideshowListing } = overlays;
  const [activeHandout, setActiveHandout] = useState<{ id: string; url: string; rotation: number } | null>(
    null,
  );
  // Hold: players keep the map as it was, while the GM gets another one ready
  const [held, setHeld] = useState<{ mapId: string; name: string } | null>(null);
  // Bumped by every hold and release, so a hold still waiting for the last
  // stroke isn't sent once it has been let go of
  const holdTokenRef = useRef(0);
  const releaseHold = () => {
    holdTokenRef.current++;
    api?.holdPlayer(false);
    setHeld(null);
  };
  const [dialog, setDialog] = useState<GmDialogs['open']>(null);
  // Squares of the grid square size on the player screen, only while Settings and that screen are open
  const [squareCheckOn, setSquareCheckOn] = useState(false);
  const squareScale =
    squareCheckOn && dialog === 'settings' && viewportSize && screenDiagonal
      ? (gridSize * viewportSize.w) / screenDimensions(screenDiagonal, viewportSize).width
      : null;
  const squareCheck = isSquareScale(squareScale) ? squareScale : null;

  const pendingRestoreRef = useRef<PendingRestore | null>(null);
  // Bumped by every load and unload, so only the latest of quick loads applies
  const loadTokenRef = useRef(0);
  // The map picked last, on screen or still on its way
  const pickedMapRef = useRef<string | null>(null);

  const reloadLibrary = useCallback(async () => {
    let snapshot: LibrarySnapshot | null | undefined;
    try {
      snapshot = await api?.loadLibrary();
    } catch (err) {
      // Not an empty library: the index is there but can't be read. Saves
      // fail the same way, so nothing overwrites it.
      console.error('Could not read the library.', err);
      notify(
        'Couldn’t read the library. If another program (a virus scanner or backup) has it open, wait a moment and restart Kitchen VTT.',
        'error',
      );
      return null;
    }
    if (!snapshot) return null;
    if (snapshot.indexDamage === 'restored') {
      notify(
        'The library’s list of maps was damaged or missing. Kitchen VTT went back to the copy from before the last change, so that change may be missing.',
        'error',
      );
    } else if (snapshot.indexDamage === 'lost') {
      notify(
        'The library’s list of maps was damaged, and there was no copy to go back to. Your maps are still in the library folder (Menu → Open library folder), with the damaged list kept beside them.',
        'error',
      );
    }
    setMaps(snapshot.maps);
    setHandouts(snapshot.handouts);
    setTokenPictures(snapshot.tokens);
    return snapshot;
  }, [api, setTokenPictures]);

  // ─── Player frame (pan) ─────────────────────────────────────────────────────
  //
  // The pan is pushed to the player screen immediately, but React re-renders at
  // most once per animation frame while the frame is being dragged.

  const panRef = useRef<MapPan | null>(null);
  // Frame size (map pixels) the current pan was set for, to keep its centre when zooming
  const frameSizeRef = useRef<Size | null>(null);
  const panFrameRequest = useRef<number | null>(null);

  // Settings → Move the player view when you let go. While the frame is
  // dragged, or zoomed with the wheel until it stops, players keep the view
  // from before: `viewGesture` keeps its zoom, and the pan isn't sent. When
  // it ends, both are sent once. A ref as well, read by applyPan, which
  // a drag calls before this re-renders.
  const [viewGesture, setViewGesture] = useState<{ zoom: number } | null>(null);
  const gestureRef = useRef({ drag: false, wheel: false });
  const holdingViewRef = useRef(false);
  const panHeldRef = useRef(false);
  const wheelGestureTimer = useRef<number | null>(null);
  const holdingView = moveViewOnRelease && viewGesture !== null;
  holdingViewRef.current = holdingView;
  const playerZoom = holdingView && viewGesture ? viewGesture.zoom : zoom;

  const applyPan = useCallback(
    (next: MapPan | null, frameSize: Size | null) => {
      panRef.current = next;
      frameSizeRef.current = frameSize;
      if (next && holdingViewRef.current) panHeldRef.current = true;
      else if (next) api?.sendViewportPan(next.x, next.y);
      if (panFrameRequest.current === null) {
        panFrameRequest.current = requestAnimationFrame(() => {
          panFrameRequest.current = null;
          setPan(panRef.current);
        });
      }
    },
    [api, setPan],
  );

  /** A drag of the frame, or a wheel zoom of it, begins: players keep their view until it ends. */
  const startViewGesture = (kind: 'drag' | 'wheel') => {
    if (!moveViewOnRelease) return;
    gestureRef.current[kind] = true;
    holdingViewRef.current = true;
    setViewGesture((current) => current ?? { zoom });
  };
  // Only refs and setters, so a timer may call it from an earlier render
  const endViewGesture = useCallback((kind: 'drag' | 'wheel') => {
    gestureRef.current[kind] = false;
    if (!gestureRef.current.drag && !gestureRef.current.wheel) setViewGesture(null);
  }, []);
  /** A wheel step zooms the frame: the gesture ends once the wheel has stopped for a moment. */
  const wheelViewGesture = () => {
    if (!moveViewOnRelease) return;
    startViewGesture('wheel');
    if (wheelGestureTimer.current !== null) window.clearTimeout(wheelGestureTimer.current);
    wheelGestureTimer.current = window.setTimeout(() => {
      wheelGestureTimer.current = null;
      endViewGesture('wheel');
    }, WHEEL_GESTURE_MS);
  };
  useEffect(
    () => () => {
      if (wheelGestureTimer.current !== null) window.clearTimeout(wheelGestureTimer.current);
    },
    [],
  );

  const frameSize = viewportSize ? { w: viewportSize.w / zoom, h: viewportSize.h / zoom } : null;

  const constrainPan = useCallback(
    (next: MapPan): MapPan => {
      if (!fillScreen || !mediaSize || !frameSize) return next;
      const map = orientedSize(mediaSize, rotation);
      return {
        x: clamp(next.x, 0, Math.max(0, map.w - frameSize.w)),
        y: clamp(next.y, 0, Math.max(0, map.h - frameSize.h)),
      };
    },
    [fillScreen, mediaSize, frameSize?.w, frameSize?.h, rotation], // eslint-disable-line react-hooks/exhaustive-deps
  );

  // Keep the frame centred on the same spot when the zoom, viewport or map changes
  useEffect(() => {
    if (!mediaSize || !frameSize) return;
    const map = orientedSize(mediaSize, rotation);
    const previous = panRef.current;
    const previousFrame = frameSizeRef.current ?? frameSize;
    const center = previous
      ? { x: previous.x + previousFrame.w / 2, y: previous.y + previousFrame.h / 2 }
      : { x: map.w / 2, y: map.h / 2 };
    applyPan(constrainPan({ x: center.x - frameSize.w / 2, y: center.y - frameSize.h / 2 }), frameSize);
  }, [mediaSize, rotation, frameSize?.w, frameSize?.h, constrainPan, applyPan]); // eslint-disable-line react-hooks/exhaustive-deps

  // ─── View persistence ───────────────────────────────────────────────────────

  const saveView = useCallback(
    (id: string, view: MapView) => {
      api?.saveMapView(id, view).catch(() => {
        notify(
          'This map’s view and what is on it couldn’t be saved. If another program (a virus scanner or backup) has the library open, the next change saves it.',
          'error',
        );
      });
      // Mirror the save in memory, so switching back restores the latest view
      setMaps((entries) =>
        entries.map((entry) => (entry.id === id ? { ...entry, ...view, pan: view.pan ?? entry.pan } : entry)),
      );
    },
    [api],
  );

  const pendingViewSave = useRef<{ id: string; view: MapView; timer: number } | null>(null);

  const flushViewSave = useCallback(() => {
    const pending = pendingViewSave.current;
    if (!pending) return;
    window.clearTimeout(pending.timer);
    pendingViewSave.current = null;
    saveView(pending.id, pending.view);
  }, [saveView]);

  /**
   * Send everything still on its way: a fog or effects change being encoded
   * and a view change waiting out its delay. Before a map is switched, the library is
   * exported, or the window reloads or quits.
   */
  const whenSceneSaved = sceneTool.whenSaved;
  const settleSaves = useCallback(async () => {
    await Promise.all([fogIdle(), effectsIdle(), whenSceneSaved()]);
    flushViewSave();
  }, [fogIdle, effectsIdle, whenSceneSaved, flushViewSave]);

  // The view of the loaded map as loaded, or as last seen here
  const lastViewRef = useRef<{ from: MapEntryMeta; view: MapView } | null>(null);
  // Save the view when something in it changed. Loading a map changes nothing,
  // and what the GM changes before its picture is there counts like any other.
  useEffect(() => {
    if (!loadedFrom) return;
    const view: MapView = {
      zoom,
      pan,
      rotation,
      mirrorHorizontal,
      mirrorVertical,
      circles: areas,
      rooms,
      markers,
      tokens,
      timeOfDay,
      brightness,
    };
    const last = lastViewRef.current?.from === loadedFrom ? lastViewRef.current.view : loadedFrom;
    lastViewRef.current = { from: loadedFrom, view: { ...view, pan: pan ?? last.pan } };
    if (sameView(last, view)) return;
    const { id } = loadedFrom;
    const pending = pendingViewSave.current;
    if (pending && pending.id !== id) flushViewSave();
    else if (pending) window.clearTimeout(pending.timer);
    const timer = window.setTimeout(() => {
      pendingViewSave.current = null;
      saveView(id, view);
    }, VIEW_SAVE_DELAY_MS);
    pendingViewSave.current = { id, view, timer };
  }, [
    loadedFrom,
    zoom,
    pan,
    rotation,
    mirrorHorizontal,
    mirrorVertical,
    areas,
    rooms,
    markers,
    tokens,
    timeOfDay,
    brightness,
    saveView,
    flushViewSave,
  ]);

  // The change is still on screen, and kept by the main process to try again
  const mapsRef = useRef(maps);
  mapsRef.current = maps;
  useEffect(
    () =>
      api?.onSaveFailed(({ mapId, layer }) => {
        const name = mapsRef.current.find((entry) => entry.id === mapId)?.name ?? 'this map';
        notify(
          `The ${layer} of “${name}” couldn’t be saved. Is the disk full, or does another program have the file open? It is tried again at your next change, and when you switch maps or quit.`,
          'error',
          { durationMs: 10000, anchor: null },
        );
      }),
    [api],
  );

  // Before the window closes or the app quits, the main process waits for this
  useEffect(
    () => api?.onSettleSaves(() => void settleSaves().finally(() => api.savesSettled())),
    [api, settleSaves],
  );

  useEffect(() => {
    window.addEventListener('beforeunload', flushViewSave);
    return () => window.removeEventListener('beforeunload', flushViewSave);
  }, [flushViewSave]);

  useEffect(() => {
    if (!loading) void api?.saveSettings({ currentMapId });
  }, [api, currentMapId, loading]);

  // ─── Loading maps ───────────────────────────────────────────────────────────

  /**
   * The one place a map gets loaded: on startup, from the library, after an
   * import and after deleting the current map. Per-map state is applied
   * together; pan and fog follow once the media has loaded.
   */
  const loadAreas = spellAreas.load;
  const loadMapState = loadedMap.load;
  const loadMap = useCallback(
    async (meta: MapEntryMeta) => {
      const token = ++loadTokenRef.current;
      pickedMapRef.current = meta.id;
      // The last stroke reaches the disk before this map's fog is read back
      await settleSaves();
      // A map just added has fog saved too, unless it starts fully fogged
      const files = await Promise.all([
        api?.loadMapMedia(meta.id),
        api?.loadMapFog(meta.id),
        api?.loadMapEffects(meta.id),
        meta.hasScene ? api?.loadMapScene(meta.id) : null,
      ]).catch((err) => {
        console.error('Could not read the map.', err);
        return null;
      });
      // Another map was picked while this one's files were read
      if (token !== loadTokenRef.current) return false;
      // Opened without its fog or walls, the map would be saved without them
      if (!files) {
        notify(
          `Couldn’t read the files of “${meta.name}”. If another program (a virus scanner or backup) has them open, wait a moment and pick the map again.`,
          'error',
          { durationMs: 10000 },
        );
        return false;
      }
      const [url, savedFog, savedEffects, scene] = files;
      if (!url) {
        notify(`Couldn’t find the file for “${meta.name}” in the library folder.`, 'error');
        return false;
      }
      // Saved fog that is damaged (cut short by a crash) is never shown: it
      // would reveal part of the map, so the map starts fully fogged instead
      if (meta.hasFog && !savedFog) {
        notify(
          `The saved fog of “${meta.name}” couldn’t be read, so the map starts fully fogged. Undo can’t bring it back; reveal it again with the Fog tool.`,
          'error',
          { durationMs: 10000 },
        );
      }
      // Walls that can't be read are never replaced by changes made now
      if (meta.hasScene && !scene) {
        notify(
          `The walls, doors and lights of “${meta.name}” couldn’t be read, so they aren’t shown. Changes in the Walls tool won’t be saved for this map.`,
          'error',
          { durationMs: 10000 },
        );
      }
      // A change to the map on screen since settleSaves goes to that map
      flushViewSave();
      // The fog and effects on screen are still the last map's until this one's
      // picture has loaded (handleMediaLoad), and stay so if it never does
      detachFog();
      detachEffects();
      // Nor may the last map's frame, still waiting to be drawn, land on this one
      if (panFrameRequest.current !== null) cancelAnimationFrame(panFrameRequest.current);
      panFrameRequest.current = null;
      panRef.current = null;
      pendingRestoreRef.current = {
        mapId: meta.id,
        name: meta.name,
        mediaType: meta.mediaType,
        pan: meta.pan,
        fog: savedFog ?? null,
        effects: savedEffects ?? null,
      };
      loadMapState(meta, url, scene ?? null);
      setSelectedMapId(meta.id);
      loadAreas(meta.circles);
      setCalibration(null);
      return true;
    },
    [api, settleSaves, flushViewSave, loadAreas, loadMapState, detachFog, detachEffects],
  );

  const handleMediaLoad = useCallback(
    async (size: Size) => {
      const restore = pendingRestoreRef.current;
      pendingRestoreRef.current = null;
      if (!restore) return;
      // A saved pan is the frame's top-left corner at the current frame size
      panRef.current = restore.pan;
      frameSizeRef.current = null;
      setPan(restore.pan);
      if (restore.pan) api?.sendViewportPan(restore.pan.x, restore.pan.y);
      setMediaSize(size);
      await fog.initialize(restore.mapId, size, restore.fog);
      await effects.initialize(restore.mapId, size, restore.effects);
      // Unless another map was put in place meanwhile
      if (restore.mediaType === 'video' && restore.mapId === currentMapIdRef.current)
        void adviseOnVideo(restore.mapId, restore.name, size);
    },
    [api, fog, effects, setMediaSize, setPan],
  );

  const handleMediaError = useCallback(() => {
    pendingRestoreRef.current = null;
    const name = maps.find((entry) => entry.id === currentMapId)?.name ?? 'this map';
    notify(`Couldn’t open “${name}”. The file may be damaged or in an unsupported format.`, 'error');
  }, [maps, currentMapId]);

  // Load the library on start-up and reopen the last map
  const startedRef = useRef(false);
  const { startBlackout } = overlays;
  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    // A window reloaded while players were held starts with them seeing its map
    api?.holdPlayer(false);
    void (async () => {
      const snapshot = await reloadLibrary();
      if (snapshot) {
        restoreSettings(snapshot.settings);
        const { notice, playerSize } = snapshot;
        // Not while something is to be told: the GM is in the middle of a session
        if (snapshot.settings.showWelcome && !notice) setDialog('welcome');
        // Reloaded while the player screen is open
        if (playerSize) {
          setPlayerOpen(true);
          setViewportSize({ w: playerSize.width, h: playerSize.height });
        }
        // Before the map loads, so players never see it uncovered
        if (notice?.blackout) startBlackout();
        if (notice) tellStartNotice(notice);
        const last = snapshot.maps.find((entry) => entry.id === snapshot.settings.currentMapId);
        if (last) await loadMap(last);
      }
      setLoading(false);
    })();
  }, [api, reloadLibrary, loadMap, restoreSettings, startBlackout]);

  // Actions that wait for a file dialog or a confirmation take the pressed
  // button at their start, so their messages still show beneath it
  const reportImport = (result: ImportResult, kind: 'map' | 'handout', anchor: Anchor | null) => {
    if (result.added > 0) notify(`${plural(result.added, kind)} added`, 'info', { anchor });
    if (result.skipped.length > 0) {
      const what = kind === 'map' ? 'an image or WebM video' : 'an image';
      notify(`Skipped ${result.skipped.join(', ')}: not ${what} Kitchen VTT can open.`, 'error', { anchor });
    }
  };

  const handleAddMaps = async () => {
    const anchor = pressedControl();
    const result = await api?.importMapsFromDialog();
    if (!result) return;
    reportImport(result, 'map', anchor);
    await reloadLibrary();
    if (result.firstMap) await loadMap(result.firstMap);
  };

  /**
   * Add files dropped on the window or pasted. A file copied in a file manager
   * is added from where it is, keeping its name; a picture copied from a
   * screenshot tool or a web page has no file, so its bytes are sent instead.
   * Neither loads a map while one is loaded, as that would change what the
   * players see: a pasted one is selected, so Enter loads it.
   */
  const handleAddFiles = async (files: File[], kind: 'map' | 'handout', pasted = false) => {
    if (!api || files.length === 0) return;
    const paths = api.getDroppedFilePaths(files);
    const onDisk = paths.filter(Boolean);
    const results: ImportResult[] = [];
    if (onDisk.length > 0) {
      results.push(kind === 'map' ? await api.importMaps(onDisk) : await api.importHandouts(onDisk));
    }
    for (const [index, file] of files.entries()) {
      if (!paths[index]) results.push(await api.importPasted(kind, new Uint8Array(await file.arrayBuffer())));
    }
    const result: ImportResult = {
      added: results.reduce((sum, each) => sum + each.added, 0),
      skipped: results.flatMap((each) => each.skipped),
      firstMap: results.find((each) => each.firstMap)?.firstMap ?? null,
    };
    // Dropped or pasted files have no button to point at
    reportImport(result, kind, null);
    const before = new Set(handouts.map((entry) => entry.id));
    const snapshot = await reloadLibrary();
    if (kind === 'handout' && pasted) {
      const added = snapshot?.handouts.find((entry) => !before.has(entry.id));
      if (added) setSelectedHandoutId(added.id);
    }
    if (!result.firstMap) return;
    // With no map loaded, the first one added is, as with Add maps…
    if (!currentMapIdRef.current) await loadMap(result.firstMap);
    else if (pasted) setSelectedMapId(result.firstMap.id);
  };

  const handleLoadMap = (id: string) => {
    const meta = maps.find((entry) => entry.id === id);
    if (!meta) return;
    // The map on screen again: a load still on its way (another map picked a
    // moment ago) is dropped, so the latest pick counts
    if (id === currentMapId) loadTokenRef.current++;
    else void loadMap(meta);
  };

  const handleRenameMap = async (id: string, name: string) => {
    if (await api?.renameMap(id, name)) await reloadLibrary();
    else notify('Couldn’t rename the map.', 'error');
  };

  const handleReorderMaps = async (ids: string[]) => {
    setMaps((entries) => ids.map((id) => entries.find((entry) => entry.id === id)!).filter(Boolean));
    if (!(await api?.reorderMaps(ids))) {
      notify('Couldn’t save the new order.', 'error');
      await reloadLibrary();
    }
  };

  const handleChangeOrientation = (id: string, change: OrientationChange) => {
    if (id === currentMapId) {
      if (change.rotation !== undefined) setRotation(change.rotation);
      if (change.mirrorHorizontal !== undefined) setMirrorHorizontal(change.mirrorHorizontal);
      if (change.mirrorVertical !== undefined) setMirrorVertical(change.mirrorVertical);
      return;
    }
    const meta = maps.find((entry) => entry.id === id);
    if (meta) saveView(id, { ...meta, ...change });
  };

  /** Show no map, in either window. */
  const unloadMap = () => {
    loadTokenRef.current += 1; // a load still reading its files must not apply
    pickedMapRef.current = null;
    pendingRestoreRef.current = null;
    loadedMap.unload();
    applyPan(null, null);
    fog.release();
    effects.release();
    spellAreas.load([]);
    setCalibration(null);
  };

  const handleRemoveMap = async (id: string) => {
    const meta = maps.find((entry) => entry.id === id);
    if (!meta) return;
    const anchor = pressedControl();
    const confirmed = await confirmAction({
      title: 'Remove map',
      message: `Remove “${meta.name}” from the library? Its fog and framing are deleted too. The original file isn’t affected.`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!confirmed) return;
    // Picked a moment ago, it may have come up behind the question, or still be on its way
    const wasLoaded = id === currentMapIdRef.current;
    if (id === pickedMapRef.current) loadTokenRef.current += 1;
    // Players can't be held on a map that is going: its file must be let go of
    if (held?.mapId === id) releaseHold();
    if (wasLoaded) {
      // Save the latest framing, in case the map can't be removed after all
      flushViewSave();
      // Both windows let go of the map's file first: a video stays open while
      // it is shown, and Windows can't delete an open file
      unloadMap();
      await afterPaint();
    }
    const removed = await api?.removeMap(id).catch(() => false);
    const snapshot = await reloadLibrary();
    if (!removed) {
      notify(
        `Couldn’t remove “${meta.name}”: its file is in use. If another program has it open, close it and try again.`,
        'error',
        { anchor },
      );
      const stillThere = snapshot?.maps.find((entry) => entry.id === id);
      if (wasLoaded && stillThere) await loadMap(stillThere);
      return;
    }
    forgetThumb(id);
    if (id === selectedMapId) setSelectedMapId(null);
    const next = snapshot?.maps[0];
    if (wasLoaded && next) await loadMap(next);
  };

  // ─── Project files ──────────────────────────────────────────────────────────

  const handleExportProject = async () => {
    const anchor = pressedControl();
    // Save the latest fog and framing first, so the file has them
    await settleSaves();
    const result = await api?.exportProject();
    if (!result) return;
    if (!result.ok) {
      notify(result.error, 'error', { anchor });
      return;
    }
    notify(`Exported ${projectCounts(result)} to “${result.fileName}”`, 'info', { anchor });
  };

  const handleImportProject = async () => {
    const anchor = pressedControl();
    const result = await api?.importProject();
    if (!result) return;
    if (!result.ok) {
      notify(result.error, 'error', { anchor });
      return;
    }
    notify(`Imported ${projectCounts(result)} from “${result.fileName}”`, 'info', { anchor });
    // What didn't come across, e.g. from a newer version or a fork of Kitchen VTT
    const leftOut = [
      result.skipped > 0 &&
        `Skipped ${plural(result.skipped, 'item')} that were damaged or in an unsupported format.`,
      result.areasLeftOut > 0 &&
        `Left out ${plural(result.areasLeftOut, 'spell area')} this version can’t show.`,
      result.areasRestyled > 0 &&
        `${plural(result.areasRestyled, 'spell area')} of a kind this version doesn’t have ${result.areasRestyled === 1 ? 'is' : 'are'} shown in the nearest colour.`,
      result.fogLeftOut > 0 &&
        `The fog of ${plural(result.fogLeftOut, 'map')} couldn’t be read, so ${result.fogLeftOut === 1 ? 'it starts' : 'they start'} fully fogged.`,
      result.effectsLeftOut > 0 &&
        `The painted effects of ${plural(result.effectsLeftOut, 'map')} couldn’t be read.`,
      result.scenesLeftOut > 0 &&
        `The walls, doors and lights of ${plural(result.scenesLeftOut, 'map')} couldn’t be read.`,
    ].filter(Boolean);
    if (leftOut.length > 0) notify(leftOut.join(' '), 'error', { anchor });
    const snapshot = await reloadLibrary();
    if (snapshot && result.settingsApplied) restoreSettings(snapshot.settings);
    if (!currentMapIdRef.current && result.firstMap) await loadMap(result.firstMap);
  };

  const handleNewProject = async () => {
    const anchor = pressedControl();
    if (maps.length === 0 && handouts.length === 0 && tokenLibrary.pictures.length === 0) {
      notify('The library is already empty: add maps and handouts to start your project.', 'info', {
        anchor,
      });
      return;
    }
    const confirmed = await confirmAction({
      title: 'New project',
      message: `Remove all ${projectCounts({ maps: maps.length, handouts: handouts.length, tokens: tokenLibrary.pictures.length })} from the library, to start afresh? Their fog, effects and framing are deleted too. To keep them, export the project first. The original files aren’t affected, and your settings stay.`,
      confirmLabel: 'Remove all',
      danger: true,
    });
    if (!confirmed) return;
    const before = [...maps, ...handouts].map((entry) => entry.id);
    if (held) releaseHold();
    setActiveHandout(null);
    if (currentMapId) {
      flushViewSave();
      // Both windows let go of the map's file first: Windows can't delete an
      // open file (a playing video)
      unloadMap();
      await afterPaint();
    }
    const result = await api?.clearLibrary().catch(() => null);
    const snapshot = await reloadLibrary();
    const kept = new Set([...(snapshot?.maps ?? []), ...(snapshot?.handouts ?? [])].map((entry) => entry.id));
    for (const id of before) if (!kept.has(id)) forgetThumb(id);
    setSelectedMapId(null);
    setSelectedHandoutId(null);
    tokenLibrary.setSelectedId(null);
    if (!result || result.left > 0) {
      notify(
        `Couldn’t remove ${result ? plural(result.left, 'item') : 'everything'}: a file is in use. If another program has it open, close it and choose New project again.`,
        'error',
        { anchor },
      );
      return;
    }
    notify('New project: the library is empty.', 'info', { anchor });
  };

  // ─── Backups and reporting a problem ────────────────────────────────────────

  const handleRestoreBackup = async (backup: BackupInfo) => {
    const date = new Date(backup.madeAt).toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' });
    const confirmed = await confirmAction({
      title: 'Restore backup',
      message: `Go back to the library as it was on ${date}? The settings, and each map’s fog, effects, walls and framing, become what they were then. Maps added since stay. The library as it is now is backed up first, so you can come back to it.`,
      confirmLabel: 'Restore',
    });
    if (!confirmed) return false;
    // Nothing may still be on its way when the older files are put in place
    await settleSaves();
    const result = await api?.restoreBackup(backup.madeAt).catch(() => null);
    if (result?.ok) return true;
    notify(result?.error ?? 'Couldn’t restore the backup.', 'error', { anchor: null, durationMs: 10000 });
    return false;
  };

  const handleSaveReport = async () => {
    const anchor = pressedControl();
    const result = await api?.saveReport();
    if (!result) return;
    if (result.ok) notify(`Saved “${result.fileName}”. Attach it to an issue on GitHub.`, 'info', { anchor });
    else notify(result.error, 'error', { anchor });
  };

  // ─── Handouts ───────────────────────────────────────────────────────────────

  const handleAddHandouts = async () => {
    const anchor = pressedControl();
    const result = await api?.importHandoutsFromDialog();
    if (!result) return;
    reportImport(result, 'handout', anchor);
    await reloadLibrary();
  };

  const handleToggleHandout = async (handout: HandoutMeta) => {
    if (activeHandout?.id === handout.id) {
      setActiveHandout(null);
      return;
    }
    const url = await api?.loadHandoutMedia(handout.id);
    if (!url) {
      notify(`Couldn’t find the file for “${handout.name}”.`, 'error');
      return;
    }
    setSelectedHandoutId(handout.id);
    setActiveHandout({ id: handout.id, url, rotation: handout.rotation });
  };

  const handleRenameHandout = async (id: string, name: string) => {
    if (await api?.renameHandout(id, name)) await reloadLibrary();
    else notify('Couldn’t rename the handout.', 'error');
  };

  const handleRotateHandout = async (id: string) => {
    const handout = handouts.find((entry) => entry.id === id);
    if (!handout) return;
    const next = (handout.rotation + 90) % 360;
    if (!(await api?.rotateHandout(id, next))) {
      notify('Couldn’t rotate the handout.', 'error');
      return;
    }
    setHandouts((entries) =>
      entries.map((entry) => (entry.id === id ? { ...entry, rotation: next } : entry)),
    );
    setActiveHandout((active) => (active?.id === id ? { ...active, rotation: next } : active));
  };

  const handleRemoveHandout = async (id: string) => {
    const handout = handouts.find((entry) => entry.id === id);
    if (!handout) return;
    const anchor = pressedControl();
    const confirmed = await confirmAction({
      title: 'Remove handout',
      message: `Remove “${handout.name}” from the library? The original file isn’t affected.`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!confirmed) return;
    if (!(await api?.removeHandout(id).catch(() => false))) {
      notify(
        `Couldn’t remove “${handout.name}”. If another program has its file open, close it and try again.`,
        'error',
        { anchor },
      );
      return;
    }
    forgetThumb(id);
    setHandouts((entries) => entries.filter((entry) => entry.id !== id));
    setSelectedHandoutId((selected) => (selected === id ? null : selected));
    setActiveHandout((active) => (active?.id === id ? null : active));
  };

  useEffect(() => api?.onHandoutClosed(() => setActiveHandout(null)), [api]);

  // ─── Player window ──────────────────────────────────────────────────────────

  useEffect(() => api?.onViewportSize((w, h) => setViewportSize({ w, h })), [api]);
  // The bare Alt key's release never reaches the page (it would open the
  // hidden menu); the main process says when it happens instead
  useEffect(() => api?.onAltReleased(() => setAltHeld(false)), [api]);
  useEffect(
    () =>
      api?.onPlayerWindowClosed((why) => {
        setPlayerOpen(false);
        setViewportSize(null);
        setFillScreen(false);
        setSquareCheckOn(false);
        if (why === 'screenLost') {
          notify(
            'The player screen’s display is gone, so the player screen was closed. It opens there again when the display is back.',
            'error',
            { durationMs: 10000, anchor: null },
          );
        } else if (why === 'crashing') {
          notify(
            'The player screen kept crashing, so it was closed. Click Player screen to try again; a smaller map may help.',
            'error',
            { durationMs: 10000, anchor: null },
          );
        }
      }),
    [api],
  );
  useEffect(
    () =>
      api?.onPlayerWindowOpened(() => {
        setPlayerOpen(true);
        notify('The display is back, and the player screen with it.', 'info', { anchor: null });
      }),
    [api],
  );
  useEffect(
    () =>
      api?.onPlayerTrouble(() =>
        notify('The player screen crashed and is loaded again, as it was.', 'error', { anchor: null }),
      ),
    [api],
  );

  // While an area is dragged, players keep the copy from before the drag, so
  // this stays the same object and nothing is sent until it is dropped
  const shownAreas = spellAreas.shownToPlayers;
  const playerAreas = useMemo(() => toDrawnAreas(shownAreas, grid), [shownAreas, grid]);
  // The same object until the grid or the setting changes, so a pan sends nothing new
  const playerGrid = useMemo(
    () =>
      showGrid !== 'off' && grid ? { cell: grid.cell, offsetX: grid.offsetX, offsetY: grid.offsetY } : null,
    [showGrid, grid],
  );
  const gridStyle = useMemo<GridStyle>(
    () => ({ color: gridColor, opacity: gridOpacity, width: gridWidth }),
    [gridColor, gridOpacity, gridWidth],
  );
  // Both windows outline the areas' squares on this; the same object until it changes
  const areaGrid = useMemo<AreaGrid | null>(
    () =>
      areaSquares !== 'off' && grid
        ? {
            cell: grid.cell,
            offsetX: grid.offsetX,
            offsetY: grid.offsetY,
            rule: movementRule,
            coneTip: coneTipSquare,
          }
        : null,
    [areaSquares, grid, movementRule, coneTipSquare],
  );
  // The squares alone: the areas' shapes are left out where their squares show
  const areaSquaresOnly = areaSquares === 'only' && areaGrid !== null;
  // The tokens players see; one whose picture was removed from the library goes as a plain token
  const playerTokens = useMemo(
    () =>
      toPlayerTokens(tokens).map((token) => {
        if (!token.tokenId || hasTokenPicture(token.tokenId)) return token;
        const { tokenId: _gone, ...plain } = token;
        return plain;
      }),
    [tokens, hasTokenPicture],
  );

  // On a map with a grid, tokens of one size on one spot share it (arrangeTokens)
  const tokensShare = grid !== null;

  useEffect(() => {
    api?.sendMapState({
      mediaUrl,
      mediaType,
      zoom: playerZoom,
      rotation,
      mirrorHorizontal,
      mirrorVertical,
      handoutUrl: activeHandout?.url ?? null,
      handoutRotation: activeHandout?.rotation ?? 0,
      squareCheck,
      ...overlayState,
      areas: playerAreas,
      tokens: playerTokens,
      tokensShare,
      grid: playerGrid,
      gridStyle,
      areaGrid,
      areaSquaresOnly,
      effectOpacity,
      areaOpacity,
      squareOpacity,
      timeOfDay,
      brightness,
    });
  }, [
    overlayState,
    squareCheck,
    api,
    mediaUrl,
    mediaType,
    playerZoom,
    rotation,
    mirrorHorizontal,
    mirrorVertical,
    activeHandout,
    playerAreas,
    playerTokens,
    tokensShare,
    playerGrid,
    gridStyle,
    areaGrid,
    areaSquaresOnly,
    effectOpacity,
    areaOpacity,
    squareOpacity,
    timeOfDay,
    brightness,
  ]);
  // After the map's state, which starts the player screen's fade: before it, a
  // map without darkness would show the dark one it follows at full brightness
  useLightingSync(currentMapId, scene, showLighting);

  // The drag or wheel zoom players didn't see has ended: the pan follows the
  // zoom just sent, so they get the new view at once
  useEffect(() => {
    if (holdingView || !panHeldRef.current) return;
    panHeldRef.current = false;
    const current = panRef.current;
    if (current) api?.sendViewportPan(current.x, current.y);
  }, [api, holdingView]);

  // The last stroke reaches the player screen before it is held
  const handleToggleHold = async () => {
    if (held) return releaseHold();
    if (!currentMapId) return;
    const mapId = currentMapId;
    const name = maps.find((entry) => entry.id === mapId)?.name ?? 'the map';
    const token = ++holdTokenRef.current;
    setHeld({ mapId, name });
    await Promise.all([fogIdle(), effectsIdle()]);
    // Let go of (H again, or the map removed) while the stroke was on its way
    if (token !== holdTokenRef.current) return;
    api?.holdPlayer(true);
  };

  const handleOpenPlayer = async () => {
    await api?.openPlayerWindow();
    setPlayerOpen(true);
  };

  const handleOpenPlayerOn = async (id: number) => {
    if (await api?.openPlayerOn(id)) setPlayerOpen(true);
    else notify('That screen is no longer connected.', 'error');
  };

  // Closing is reported back through onPlayerWindowClosed, which resets the rest
  const handleTogglePlayer = () => {
    if (playerOpen) void api?.closePlayerWindow();
    else void handleOpenPlayer();
  };

  const handleToggleFillScreen = async () => {
    if (fillScreen) {
      setFillScreen(false);
      return;
    }
    if (!mediaSize || !viewportSize) return;
    // The player window takes its screen's shape, unless it is full screen already
    const id = currentMapId;
    const resized = await api?.matchPlayerWindowToScreen();
    // The sizes below are of the map it was asked for
    if (!resized || currentMapIdRef.current !== id) return;
    const map = orientedSize(mediaSize, rotation);
    const fitZoom = clampZoom(Math.max(resized.width / map.w, resized.height / map.h));
    const frame = { w: resized.width / fitZoom, h: resized.height / fitZoom };
    setViewportSize({ w: resized.width, h: resized.height });
    setZoom(fitZoom);
    applyPan({ x: Math.max(0, (map.w - frame.w) / 2), y: Math.max(0, (map.h - frame.h) / 2) }, frame);
    setFillScreen(true);
  };

  // True scale: the player view zoom at which the map's own squares come out
  // at the grid square size from Settings → Player screen on the player screen, so
  // miniatures fit them. Like the frame's grid, it takes the player window to
  // fill the screen.
  const trueScaleFor = (mapGrid: MapGrid | null) =>
    screenDiagonal && viewportSize && mapGrid
      ? (gridSize * viewportSize.w) / (screenDimensions(screenDiagonal, viewportSize).width * mapGrid.cell)
      : null;
  const trueScaleZoom = trueScaleFor(grid);
  // What it needs first, explained beneath the button on a click; a missing
  // grid is measured on the click instead
  const trueScaleNeeds: TrueScaleNeed | null = !screenDiagonal
    ? 'setup'
    : !viewportSize
      ? 'player'
      : !grid
        ? 'grid'
        : null;
  const atTrueScale = trueScaleZoom !== null && Math.abs(zoom / trueScaleZoom - 1) < 1e-3;
  // What to do once the grid being measured is saved: True scale, or add the
  // shape that was asked for. Forgotten when measuring ends without a save.
  const afterGridRef = useRef<'trueScale' | AreaShape | null>(null);
  useEffect(() => {
    if (!calibration) afterGridRef.current = null;
  }, [calibration]);

  const applyTrueScale = (target: number) => {
    const next = clampZoom(target);
    setZoom(next);
    if (next !== target) {
      notify(
        `True scale would need ${Math.round(target * 100)}% zoom for this map, but the player view goes from ${Math.round(MIN_ZOOM * 100)}% to ${Math.round(MAX_ZOOM * 100)}%. It is zoomed as close as it can be.`,
        'error',
      );
    }
  };

  // The note beneath the button explains what is missing; for the grid, its
  // button comes here to start measuring, and true scale follows the save
  const handleTrueScale = () => {
    if (trueScaleNeeds === 'grid') {
      startCalibration();
      afterGridRef.current = 'trueScale';
    } else if (!trueScaleNeeds && trueScaleZoom !== null) applyTrueScale(trueScaleZoom);
  };

  const handleRevealAll = async () => {
    const confirmed = await confirmAction({
      title: 'Reveal entire map',
      message: keyLabel('Players will see the whole map straight away. You can undo this with Ctrl+Z.'),
      confirmLabel: 'Reveal map',
      danger: true,
    });
    if (confirmed) fog.revealAll();
  };

  // ─── Grid calibration ───────────────────────────────────────────────────────

  const beginCalibration = (feetPerCell = DEFAULT_FEET_PER_CELL) => {
    setSelectedAreaId(null);
    setCalibration({
      method: 'corners',
      points: [],
      squares: '1',
      feet: String(feetPerCell),
      fit: 0,
      size: { field: 'across', value: '' },
      moved: null,
      offset: null,
    });
  };
  const startCalibration = () => {
    if (mediaUrl) beginCalibration(grid?.feetPerCell);
  };
  // From a map's menu in the library: another map is loaded first
  const handleMeasureMapGrid = async (id: string) => {
    if (id === currentMapId) return startCalibration();
    const meta = maps.find((entry) => entry.id === id);
    if (meta && (await loadMap(meta))) beginCalibration(meta.grid?.feetPerCell);
  };

  /**
   * The loaded map's walls, doors and lights from a file: a scene exported
   * from Foundry VTT, or a Universal VTT file. One undo step.
   */
  const importWalls = async (meta: MapEntryMeta, size: Size, hasScene: boolean) => {
    const anchor = pressedControl();
    const result = await api?.importSceneFromDialog(size.w, size.h);
    if (!result) return;
    if (!result.ok) {
      notify(result.error, 'error', { anchor, durationMs: 9000 });
      return;
    }
    const { fileName, levels, otherShape, hexMargin } = result;
    let found = result.scene;
    let from = `“${fileName}”`;
    if (levels.length > 0) {
      const chosen = await chooseOne({
        title: 'Import walls',
        message: `The scene in “${fileName}” has several levels. Which one does “${meta.name}” show?`,
        choices: levels.map((level) => level.name),
        first: levels.findIndex((level) => level.opens),
      });
      const level = chosen === null ? undefined : levels[chosen];
      if (!level) return;
      found = level.scene;
      from += `, ${level.name}`;
    }
    if (hasScene) {
      const confirmed = await confirmAction({
        title: 'Import walls',
        message: `Replace the walls, doors and lights of “${meta.name}” with those from ${from}? ${keyLabel('You can undo this with Ctrl+Z in the Walls tool.')}`,
        confirmLabel: 'Replace',
      });
      if (!confirmed) return;
    }
    // Another map came up while the dialog was open: they aren't that one's
    if (currentMapIdRef.current !== meta.id) return;
    sceneTool.edits.replaceAll(found);
    const windows = found.doors.filter((door) => door.window).length;
    const counts = [
      plural(found.walls.length, 'wall'),
      plural(found.doors.length - windows, 'door'),
      plural(windows, 'window'),
      plural(found.lights.length, 'light'),
    ].join(', ');
    notify(
      `From ${from}: ${counts}.${found.ambient === NO_DARKNESS ? '' : ' The map is dark now, as in the file: Darkness in the Walls tool changes that.'}`,
      'info',
      { anchor, durationMs: 7000 },
    );
    if (otherShape) {
      notify(
        `The map in “${fileName}” has another shape than “${meta.name}”, so its walls may not line up. ${keyLabel('Ctrl+Z in the Walls tool takes them away again.')}`,
        'error',
        { anchor, durationMs: 10000 },
      );
    } else if (hexMargin) {
      notify(
        'The scene has a hex grid and a margin around its map, so its walls may be off by part of a hex. If they are, set Padding to 0 in Foundry VTT and export it again.',
        'error',
        { anchor, durationMs: 10000 },
      );
    }
  };
  // From a map's menu in the library: another map is loaded first
  const handleImportMapWalls = async (id: string) => {
    const meta = maps.find((entry) => entry.id === id);
    if (!meta) return;
    if (id !== currentMapId) {
      if (!(await loadMap(meta))) return;
      setTool('walls');
      // Until it is in place, with the walls it has
      await afterPaint();
    }
    const loaded = loadedRef.current;
    if (loaded.id !== id) return;
    // Its own walls are in a file that couldn't be read, and must not be replaced
    if (loaded.sceneUnreadable) {
      notify(`The walls of “${meta.name}” couldn’t be read, so others can’t be put in their place.`, 'error');
      return;
    }
    // A picture still loading has its size in the library
    const size = loaded.mediaSize ?? { w: meta.width, h: meta.height };
    await importWalls(meta, size, !!loaded.scene && sceneHasContent(loaded.scene));
  };

  // The grids of whole squares that fit the map, to step through instead of
  // measuring; worked out once each time measuring starts
  const measuringGrid = calibration !== null;
  const gridFitList = useMemo(
    () => (measuringGrid && mediaSize ? gridFits(mediaSize.w, mediaSize.h) : []),
    [measuringGrid, mediaSize],
  );
  // Squares across, typed, are counted as the GM sees the map, turned with it
  const turned = rotation % 180 !== 0;
  const shownMapSize = mediaSize ? orientedSize(mediaSize, rotation) : { w: 0, h: 0 };
  const shownFit = calibration?.method === 'fit' ? (gridFitList[calibration.fit] ?? null) : null;

  // Where the clicks, the fit, the typed size or a drag put the grid, before
  // an offset is typed; the feet come last, so the offset fields stay while
  // the feet are being typed
  const placedGrid = !calibration
    ? null
    : calibration.method === 'fit'
      ? shownFit && gridFromFit(shownFit, 1)
      : calibration.method === 'size'
        ? gridFromSize(typedCell(calibration.size, shownMapSize.w), calibration.points[0] ?? null, 1)
        : calibration.method === 'offset'
          ? calibration.moved && normalizeGrid({ ...calibration.moved, feetPerCell: 1 })
          : calibration.points.length === 2
            ? gridFromCorners(
                calibration.points[0],
                calibration.points[1],
                parseFloat(calibration.squares),
                1,
              )
            : null;

  // The offset fields count right and down as the GM sees the map, turned and
  // mirrored with it: one corner of a square, taken across, is wrapped into
  // the first square there
  const gridOrientation = { rotation, mirrorHorizontal, mirrorVertical };
  const wrapIn = (value: number, cell: number) => ((value % cell) + cell) % cell;
  const placedOffset =
    placedGrid && mediaSize
      ? (() => {
          const at = mapToOriented(
            { x: placedGrid.offsetX, y: placedGrid.offsetY },
            mediaSize,
            gridOrientation,
          );
          return { x: wrapIn(at.x, placedGrid.cell), y: wrapIn(at.y, placedGrid.cell) };
        })()
      : null;
  const typedOffset =
    calibration?.method === 'offset' && calibration.offset && mediaSize
      ? orientedToMap(
          { x: parseFloat(calibration.offset.x) || 0, y: parseFloat(calibration.offset.y) || 0 },
          mediaSize,
          gridOrientation,
        )
      : null;

  // The grid shown, without its feet, and then with them
  const shownGrid =
    placedGrid &&
    (typedOffset
      ? normalizeGrid({ ...placedGrid, offsetX: typedOffset.x, offsetY: typedOffset.y })
      : placedGrid);
  const calibrationPreview =
    calibration && shownGrid
      ? normalizeGrid({ ...shownGrid, feetPerCell: parseFloat(calibration.feet) })
      : null;
  // Offset moves the grid shown, or the map's own
  const gridToMove = shownGrid ?? grid;

  // Clicking corners, a third click starts over; a click while fitting the
  // grid to the image size goes to clicking corners; with a typed size, a
  // click lines the grid up on that corner. In Offset the grid is dragged
  // instead (handleGridDrag).
  const handleCalibrationPoint = (point: Point) =>
    setCalibration((current) =>
      !current || current.method === 'offset'
        ? current
        : current.method === 'size'
          ? { ...current, points: [point] }
          : {
              ...current,
              method: 'corners',
              points:
                current.method === 'corners' && current.points.length < 2
                  ? [...current.points, point]
                  : [point],
            },
    );

  // Offset: the grid follows the mouse from where it was when the drag began
  const gridDragRef = useRef<{ from: Point; offset: Point } | null>(null);
  const handleGridDrag = (point: Point, start: boolean) => {
    if (start) {
      gridDragRef.current = null;
      if (calibration?.method !== 'offset' || !shownGrid) return;
      const { cell, offsetX, offsetY } = shownGrid;
      gridDragRef.current = { from: point, offset: { x: offsetX, y: offsetY } };
      setCalibration({ ...calibration, moved: { cell, offsetX, offsetY }, offset: null });
      return;
    }
    const drag = gridDragRef.current;
    if (!drag) return;
    setCalibration((current) =>
      current?.method === 'offset' && current.moved
        ? {
            ...current,
            moved: {
              ...current.moved,
              offsetX: drag.offset.x + point.x - drag.from.x,
              offsetY: drag.offset.y + point.y - drag.from.y,
            },
          }
        : current,
    );
  };

  /** Offset: the arrow keys move the grid a pixel (10 with Shift) on screen. */
  const nudgeGrid = (direction: Point, far: boolean) => {
    if (calibration?.method !== 'offset' || !shownGrid) return false;
    const along = screenToMapDirection(direction, gridOrientation);
    const step = far ? 10 : 1;
    setCalibration({
      ...calibration,
      offset: null,
      moved: {
        cell: shownGrid.cell,
        offsetX: shownGrid.offsetX + along.x * step,
        offsetY: shownGrid.offsetY + along.y * step,
      },
    });
    return true;
  };

  // The grid printed on the map, looked for once for each map, when it is first needed
  const printedCellRef = useRef<{ mediaUrl: string; cell: number | null } | null>(null);
  const printedCell = () => {
    const media = viewControls.current?.media();
    if (!mediaUrl || !media) return null;
    if (printedCellRef.current?.mediaUrl !== mediaUrl) {
      printedCellRef.current = { mediaUrl, cell: detectGridCell(media) };
    }
    return printedCellRef.current.cell;
  };

  /**
   * The next fit to the image size, with smaller (1) or larger (-1) squares.
   * The first step shows the fit nearest the map's grid; for a map without
   * one, the grid printed on it, or a usual square size if none is seen.
   */
  const stepGridFit = (direction: 1 | -1) => {
    if (!calibration || gridFitList.length === 0) return false;
    const fit =
      calibration.method !== 'fit'
        ? nearestFit(gridFitList, calibrationPreview?.cell ?? grid?.cell ?? printedCell() ?? USUAL_CELL_PX)
        : clamp(calibration.fit + direction, 0, gridFitList.length - 1);
    setCalibration({ ...calibration, method: 'fit', points: [], fit });
  };

  // Offset and Type size start from the grid shown, or the map's own: Offset
  // to move it, Type size to correct its numbers, lined up on the same corner
  const chooseGridMethod = (method: GridMethod) => {
    if (!calibration || method === calibration.method) return;
    if (method === 'fit') return void stepGridFit(1);
    if (method === 'corners') return setCalibration({ ...calibration, method, points: [] });
    const from = gridToMove;
    if (method === 'offset') {
      if (!from) return;
      const { cell, offsetX, offsetY } = from;
      return setCalibration({
        ...calibration,
        method,
        points: [],
        moved: { cell, offsetX, offsetY },
        offset: null,
      });
    }
    const corner =
      from && (from.offsetX > 0 || from.offsetY > 0) ? [{ x: from.offsetX, y: from.offsetY }] : [];
    setCalibration({
      ...calibration,
      method,
      points: corner,
      size: from ? { field: 'cell', value: String(Math.round(from.cell * 100) / 100) } : calibration.size,
    });
  };

  const saveGrid = async (next: MapGrid | null) => {
    const id = currentMapId;
    if (!id) return;
    if (!(await api?.saveMapGrid(id, next).catch(() => false))) {
      notify('Couldn’t save the grid.', 'error');
      return;
    }
    setMaps((entries) => entries.map((entry) => (entry.id === id ? { ...entry, grid: next } : entry)));
    // Another map came up while it was saved: the grid isn't that one's
    if (currentMapIdRef.current !== id) return;
    setGrid(next);
    const after = next ? afterGridRef.current : null;
    setCalibration(null);
    notify(next ? 'Grid saved for this map' : 'Grid removed from this map');
    if (after === 'trueScale') {
      const target = trueScaleFor(next);
      if (target !== null) applyTrueScale(target);
    } else if (after) addArea(after);
  };

  // ─── Spell areas ────────────────────────────────────────────────────────────

  // What adding a shape needs first, explained beneath the shape's button
  const shapesNeed: ShapesNeed | null = !grid ? 'grid' : areas.length >= MAX_AREAS ? 'full' : null;

  // Without a grid, the note's Set grid button comes here: the shape is
  // added once the grid is saved
  const handleAddArea = (shape: AreaShape) => {
    if (!grid) {
      startCalibration();
      afterGridRef.current = shape;
    } else addArea(shape);
  };

  /**
   * Where something new goes (map pixels): the middle of what the players
   * see, or of the map; but where the GM can see it appear when zoomed in on
   * another part of the map.
   */
  const placeForNew = (): Point | null => {
    if (!mediaSize) return null;
    const center =
      pan && frameSize
        ? orientedToMap({ x: pan.x + frameSize.w / 2, y: pan.y + frameSize.h / 2 }, mediaSize, {
            rotation,
            mirrorHorizontal,
            mirrorVertical,
          })
        : { x: mediaSize.w / 2, y: mediaSize.h / 2 };
    return viewControls.current?.placeInView(center) ?? center;
  };

  /** A new area in the middle of what the players see, or of the map. */
  const addArea = (shape: AreaShape) => {
    const at = placeForNew();
    if (at) spellAreas.add(shape, at, effectKind, viewControls.current?.displayScale ?? 1);
  };

  /** A token in the middle of what the players see: of a library picture, or a plain one (null). */
  const addTokenInView = (picture: TokenMeta | null) => {
    const at = placeForNew();
    if (!at) return;
    if (tool !== 'tokens') changeTool('tokens');
    tokenEdits.add(picture, at);
  };

  /** A library picture dropped on the map, at `at` (map pixels). */
  const handleTokenDrop = (pictureId: string, at: Point) => {
    const picture = tokenLibrary.pictures.find((entry) => entry.id === pictureId);
    if (!picture || !toolShown('tokens')) return;
    if (tool !== 'tokens') changeTool('tokens');
    tokenLibrary.setSelectedId(picture.id);
    tokenEdits.add(picture, at);
  };

  // Settings → Show tokens moving as you drag them: where a dragged token is
  // goes to players at each move (pointer moves come at most once a frame).
  // The main process passes it on only while players see this map.
  const tokenDrag = useHandlers({
    move: (id: string, center: Point) => {
      if (liveTokenDrag && currentMapId) api?.sendTokenDrag({ mapId: currentMapId, id, ...center });
    },
    // A token dropped somewhere new goes to players with the tokens, which
    // ends their drag; one put back where it was ends it here
    end: (moved: boolean) => {
      if (liveTokenDrag && !moved) api?.sendTokenDrag(null);
    },
  });

  // The colour picked in the Spells tool also goes to the selected shape
  const handleEffectKindChange = (kind: EffectKind) => {
    setEffectKind(kind);
    if (tool === 'shapes' && selectedAreaId) spellAreas.recolor(selectedAreaId, kind);
  };

  // Areas can only be edited in the View and Spells tools, markers in the
  // Markers tool: leaving them drops the selection, so Delete can't remove
  // something that can't be changed
  const changeTool = useCallback(
    (next: Tool) => {
      setTool(next);
      setPingTool(null);
      if (next !== 'view' && next !== 'shapes') setSelectedAreaId(null);
      if (next !== 'markers') markerEdits.select(null);
      if (next !== 'tokens') tokenEdits.select(null);
    },
    [setSelectedAreaId, markerEdits, tokenEdits],
  );

  const handlePing = useCallback((at: Point) => api?.sendPing({ ...at, color: pingColor }), [api, pingColor]);
  const handlePingDot = useCallback(
    (at: Point | null) => api?.sendPingDot(at && { ...at, color: pingColor }),
    [api, pingColor],
  );

  // Kept in a ref, so a drag re-renders nothing here
  const handleRulerChange = useCallback((ruler: RulerState | null) => {
    if (ruler === rulerRef.current) return;
    rulerRef.current = ruler;
    if (showRulerRef.current) window.electronAPI?.sendRuler(ruler);
  }, []);

  const handleShowRulerToPlayers = (show: boolean) => {
    updateSettings({ showRulerToPlayers: show });
    showRulerRef.current = show;
    api?.sendRuler(show ? rulerRef.current : null);
  };

  const handleToggleZoomLock = () => updateSettings({ lockZoom: !zoomLocked });
  const handleStepShowGrid = () =>
    updateSettings({
      showGrid: GRID_SHOWN_MODES[(GRID_SHOWN_MODES.indexOf(showGrid) + 1) % GRID_SHOWN_MODES.length],
    });
  const handleStepAreaSquares = () =>
    updateSettings({
      areaSquares:
        AREA_SQUARES_MODES[(AREA_SQUARES_MODES.indexOf(areaSquares) + 1) % AREA_SQUARES_MODES.length],
    });
  // A line kept ready for the player screen, after the others; the same line twice is kept once
  const handleSaveText = (line: string) => {
    const text = cleanScreenText(line);
    if (!text) {
      notify(`A line on the player screen is one line of up to ${MAX_SCREEN_TEXT} characters.`, 'error');
      return false;
    }
    if (screenTexts.some((saved) => saved.text === text)) return true;
    if (screenTexts.length >= MAX_SCREEN_TEXTS) {
      notify(`Up to ${MAX_SCREEN_TEXTS} lines can be kept. Remove one to keep another.`, 'error');
      return false;
    }
    updateSettings({ screenTexts: [...screenTexts, { text, kill: false }] });
    return true;
  };

  const handleOpacityChange = (layer: OpacityLayer, value: number, save: boolean) =>
    (save ? updateSettings : previewSettings)({ [layer]: value });

  const [interfaceHidden, setInterfaceHidden] = useState(false);
  const handleToggleInterface = () => setInterfaceHidden((hidden) => !hidden);

  // With the interface hidden, Ctrl+B brings it back with the panel showing
  const handleToggleLibrary = () => {
    if (!interfaceHidden) updateSettings({ showLibrary: !showLibrary });
    else {
      setInterfaceHidden(false);
      if (!showLibrary) updateSettings({ showLibrary: true });
    }
  };

  const toolShown = (optional: OptionalTool) => !hiddenTools.includes(optional);
  const handleToggleToolShown = (optional: OptionalTool) => {
    const hide = toolShown(optional);
    updateSettings({
      hiddenTools: hide ? [...hiddenTools, optional] : hiddenTools.filter((hidden) => hidden !== optional),
    });
    if (!hide) return;
    // Spell areas can't be moved without the Spells tool, so none stays selected
    if (optional === 'shapes') setSelectedAreaId(null);
    if (tool === optional) changeTool('view');
  };

  // ─── Keyboard ───────────────────────────────────────────────────────────────

  const resizeBrush = useCallback(
    (direction: 1 | -1) => setBrushSize((size) => clamp(size + direction * BRUSH_STEP, MIN_BRUSH, MAX_BRUSH)),
    [],
  );

  // Undo and redo apply to the layer of the active tool: effects, markers, tokens, walls, otherwise fog
  const history =
    tool === 'effect'
      ? effects
      : tool === 'markers'
        ? markerTool.history
        : tool === 'tokens'
          ? tokenTool.history
          : tool === 'walls'
            ? sceneTool.history
            : fog;
  const viewControls = useRef<ViewControls | null>(null);
  const hasMap = !!mediaUrl;

  /** The Fog tool drawing with `shape`, or back with the brush if it already was (L, R). */
  const toggleFogShape = (shape: FogShape) => {
    if (!hasMap) return false;
    changeTool('fog');
    setFogShape((current) => (current === shape ? 'brush' : shape));
  };

  /** A ping tool on, in the View tool, or off if it already was (P, D, the toolbar's Circle and Dot). */
  const togglePing = (ping: PingTool) => {
    if (!hasMap) return false;
    // Leaving another tool clears the ping, so this then turns it on
    if (tool !== 'view') changeTool('view');
    setPingTool((current) => (current === ping ? null : ping));
  };

  // What each shortcut does (the keys are in lib/shortcuts.ts). A handler
  // that returns false didn't apply, so the key keeps its usual effect.
  const commands: Record<Command, (event: KeyboardEvent) => boolean | void> = {
    // One thing at a time: stop measuring the grid, else drop the selection,
    // else go back to the View tool (the Measure tool's ruler takes Esc first)
    cancel: () => {
      if (calibration) return setCalibration(null);
      if (selectedAreaId || selectedMarkerId || selectedTokenId) {
        setSelectedAreaId(null);
        markerEdits.select(null);
        tokenEdits.select(null);
        return;
      }
      if (tool === 'view' && pingTool) return setPingTool(null);
      if (tool === 'view') return false;
      changeTool('view');
    },
    // A spell area, or in the Markers or Tokens tool the selected marker or token
    deleteArea: () => {
      if (selectedAreaId) return spellAreas.remove(selectedAreaId);
      if (tool === 'markers' && selectedMarkerId) return markerEdits.remove(selectedMarkerId);
      if (tool === 'tokens' && selectedTokenId) return tokenEdits.remove(selectedTokenId);
      return false;
    },
    brushSize: (event) => hasMap && resizeBrush(event.key === ']' ? 1 : -1),
    undo: () => history.undo(),
    redo: () => history.redo(),
    viewZoomIn: () => viewControls.current?.zoomBy(1.25),
    viewZoomOut: () => viewControls.current?.zoomBy(0.8),
    viewFit: () => viewControls.current?.fit(),
    duplicateArea: () => !!selectedAreaId && spellAreas.duplicate(selectedAreaId),
    addMaps: () => void handleAddMaps(),
    toggleLibrary: () => handleToggleLibrary(),
    toggleInterface: () => handleToggleInterface(),
    // While the grid is set, ← and → step through the grids that fit the image;
    // in Offset, the arrow keys move the grid
    nudgeArea: (event) => {
      if (calibration) {
        if (calibration.method === 'offset') return nudgeGrid(ARROW_DIRECTIONS[event.key], event.shiftKey);
        const step = ARROW_DIRECTIONS[event.key].x;
        return step !== 0 && stepGridFit(step > 0 ? 1 : -1);
      }
      return (
        !!selectedAreaId && spellAreas.nudge(selectedAreaId, ARROW_DIRECTIONS[event.key], event.shiftKey)
      );
    },
    // A focused button handles Enter itself
    loadSelectedMap: (event) =>
      !!selectedMapId && !(event.target instanceof HTMLButtonElement) && handleLoadMap(selectedMapId),
    showShortcuts: () => setDialog('shortcuts'),
    openSettings: () => setDialog('settings'),
    zoomIn: () => hasMap && !zoomLocked && setZoom((current) => stepZoom(current, 1)),
    zoomOut: () => hasMap && !zoomLocked && setZoom((current) => stepZoom(current, -1)),
    // Space never scrolls or presses a button
    toggleZoomLock: () => handleToggleZoomLock(),
    viewTool: () => changeTool('view'),
    fogTool: () => hasMap && changeTool('fog'),
    lasso: () => toggleFogShape('lasso'),
    rectangle: () => toggleFogShape('rect'),
    wallsTool: () => hasMap && toolShown('walls') && changeTool('walls'),
    effectsTool: () => hasMap && toolShown('effect') && changeTool('effect'),
    shapesTool: () => hasMap && toolShown('shapes') && changeTool('shapes'),
    measureTool: () => hasMap && toolShown('measure') && changeTool('measure'),
    markersTool: () => hasMap && toolShown('markers') && changeTool('markers'),
    tokensTool: () => hasMap && toolShown('tokens') && changeTool('tokens'),
    gridTool: () => hasMap && toolShown('grid') && changeTool('grid'),
    blackout: () => overlays.toggleBlackout(),
    hold: () => void handleToggleHold(),
    pingCircle: () => togglePing('circle'),
    pingDot: () => togglePing('dot'),
    slideshow: () => void overlays.toggleSlideshow(),
    killScreen: () => overlays.toggleKillScreen(),
    // It opens in the toolbar, so the interface comes back with it
    textPanel: () => {
      setTextPanelOpen(!textPanelOpen || interfaceHidden);
      setInterfaceHidden(false);
    },
  };
  // Read by the key listener, which is registered once
  const commandsRef = useRef(commands);
  commandsRef.current = commands;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Shift') setShiftHeld(true);
      // Held Alt moves the player frame from any tool (AltGr reports AltGraph, so typing is unaffected)
      if (event.key === 'Alt') setAltHeld(true);
      // Taken already, such as an arrow key in an open menu
      if (event.defaultPrevented || shortcutsPaused(event.target, event.key)) return;
      if (deletesInLibrary(event)) return;
      const binding = bindingFor(event);
      if (!binding) return;
      if (event.repeat && !binding.repeats) {
        // Nor does the held key do anything else, except Enter on a button
        if (event.key !== 'Enter') event.preventDefault();
        return;
      }
      if (commandsRef.current[binding.command](event) !== false) event.preventDefault();
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Shift') setShiftHeld(false);
      if (event.key === 'Alt') setAltHeld(false);
    };
    const onBlur = () => {
      setShiftHeld(false);
      setAltHeld(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  // ─── What the window shows ──────────────────────────────────────────────────

  const libraryActions = useHandlers({
    selectMap: setSelectedMapId,
    loadMap: handleLoadMap,
    measureMapGrid: handleMeasureMapGrid,
    importMapWalls: (id: string) => void handleImportMapWalls(id),
    reorderMaps: handleReorderMaps,
    renameMap: handleRenameMap,
    removeMap: handleRemoveMap,
    changeOrientation: handleChangeOrientation,
    addMaps: handleAddMaps,
    dropMaps: (files: File[]) => handleAddFiles(files, 'map'),
    pasteMaps: (files: File[]) => handleAddFiles(files, 'map', true),
    selectHandout: setSelectedHandoutId,
    toggleHandout: handleToggleHandout,
    rotateHandout: handleRotateHandout,
    renameHandout: handleRenameHandout,
    removeHandout: handleRemoveHandout,
    addHandouts: handleAddHandouts,
    dropHandouts: (files: File[]) => handleAddFiles(files, 'handout'),
    pasteHandouts: (files: File[]) => handleAddFiles(files, 'handout', true),
  });
  const library = useMemo<GmLibrary>(
    () => ({ loading, maps, currentMapId, selectedMapId, handouts, selectedHandoutId, ...libraryActions }),
    [loading, maps, currentMapId, selectedMapId, handouts, selectedHandoutId, libraryActions],
  );

  const toolActions = useHandlers({
    setTool: changeTool,
    setBrushSize,
    setFogShape,
    setWallMode,
    setLightStyle: (style: LightStyle) => {
      setLightStyle(style);
      const light = sceneTool.selected?.kind === 'light' ? sceneTool.selected.index : null;
      if (light !== null) {
        sceneTool.edits.updateLight(light, {
          range: style.rangeFt * feetScale,
          color: style.color,
          intensity: style.intensity,
        });
      }
    },
    removeSceneSelected: () => sceneTool.edits.removeSelected(),
    setAmbient: (ambient: string) => sceneTool.edits.setAmbient(ambient),
    importWalls: () => {
      if (currentMapId) void handleImportMapWalls(currentMapId);
    },
    togglePingTool: togglePing,
    setPingColor: (color: PingColor) => updateSettings({ pingColor: color }),
    setEffectKind: handleEffectKindChange,
    undo: () => history.undo(),
    redo: () => history.redo(),
    clearEffects: () => effects.clear(),
    revealAll: handleRevealAll,
    coverAll: () => fog.coverAll(),
    addArea: handleAddArea,
    setMeasureStraight,
    measureGrid: startCalibration,
    setMarkerColor: markerEdits.setColor,
    setMarkerSize: markerEdits.setSize,
    setMarkerLetter: markerEdits.setLetter,
    clearMarkers: markerEdits.clear,
  });
  const canUndo = history.canUndo;
  const canRedo = history.canRedo;
  const sceneSelected = sceneTool.selected !== null;
  const ambient = scene?.ambient ?? NO_DARKNESS;
  const selectedLightEntry =
    sceneTool.selected?.kind === 'light' ? scene?.lights[sceneTool.selected.index] : undefined;
  const selectedLight = useMemo<LightStyle | null>(
    () =>
      selectedLightEntry
        ? {
            rangeFt: Math.round(selectedLightEntry.range / feetScale),
            color: selectedLightEntry.color,
            intensity: selectedLightEntry.intensity,
          }
        : null,
    [selectedLightEntry, feetScale],
  );
  const canClearEffects = !effects.isEmpty;
  const measureNeedsGrid = !grid;
  const { color: markerColor, size: markerSize, letter: markerLetter } = markerTool;
  const markerSelected = selectedMarkerId !== null;
  const canClearMarkers = markers.length > 0;
  const tools = useMemo<GmTools>(
    () => ({
      hasMap,
      tool,
      brushSize,
      fogShape,
      wallMode,
      lightStyle,
      selectedLight,
      sceneSelected,
      ambient,
      pingTool,
      pingColor,
      effectKind,
      canUndo,
      canRedo,
      canClearEffects,
      shapesNeed,
      measureStraight,
      measureNeedsGrid,
      markerColor,
      markerSize,
      markerLetter,
      markerSelected,
      canClearMarkers,
      ...toolActions,
    }),
    [
      hasMap,
      tool,
      brushSize,
      fogShape,
      wallMode,
      lightStyle,
      selectedLight,
      sceneSelected,
      ambient,
      pingTool,
      pingColor,
      effectKind,
      canUndo,
      canRedo,
      canClearEffects,
      shapesNeed,
      measureStraight,
      measureNeedsGrid,
      markerColor,
      markerSize,
      markerLetter,
      markerSelected,
      canClearMarkers,
      toolActions,
    ],
  );

  const tokenActions = useHandlers({
    selectPicture: (id: string) => tokenLibrary.setSelectedId(id),
    addPictures: (files: File[]) => void tokenLibrary.add(files),
    renamePicture: (id: string, name: string) => void tokenLibrary.rename(id, name),
    removePicture: (id: string) => void tokenLibrary.remove(id),
    placePicture: (id: string) => {
      const picture = tokenLibrary.pictures.find((entry) => entry.id === id);
      if (picture && hasMap) addTokenInView(picture);
    },
    addPlain: () => hasMap && addTokenInView(null),
    setColor: tokenEdits.setColor,
    setSize: tokenEdits.setSize,
    setName: tokenEdits.setName,
    setFlag: tokenEdits.setFlag,
    rotate: () => tokenEdits.rotate(1),
    removeSelected: () => {
      if (selectedTokenId) tokenEdits.remove(selectedTokenId);
    },
    toggleSnap: () => updateSettings({ tokenSnap: !tokenSnap }),
  });
  const tokensShown = toolShown('tokens');
  const { pictures: tokenPictures, selectedId: selectedPictureId } = tokenLibrary;
  const { color: tokenColor, size: tokenSize } = tokenTool;
  const hasGrid = !!grid;
  const selectedHasPicture = !!selectedToken?.tokenId && hasTokenPicture(selectedToken.tokenId);
  const tokensGroup = useMemo<GmTokens>(
    () => ({
      shown: tokensShown,
      pictures: tokenPictures,
      selectedPictureId,
      color: tokenColor,
      size: tokenSize,
      hasGrid,
      selected: selectedToken,
      selectedHasPicture,
      snap: tokenSnap,
      ...tokenActions,
    }),
    [
      tokensShown,
      tokenPictures,
      selectedPictureId,
      tokenColor,
      tokenSize,
      hasGrid,
      selectedToken,
      selectedHasPicture,
      tokenSnap,
      tokenActions,
    ],
  );

  const playerViewActions = useHandlers({
    setZoom: (next: number) => setZoom(clampZoom(next)),
    setTimeOfDay: (time: TimeOfDay) => hasMap && setTimeOfDay(time),
    setBrightness: (value: number) => {
      const clean = parseBrightness(value);
      if (hasMap && clean !== undefined) setBrightness(clean);
    },
    toggleZoomLock: handleToggleZoomLock,
    toggleFillScreen: handleToggleFillScreen,
    trueScale: handleTrueScale,
  });
  const playerView = useMemo<GmPlayerView>(
    () => ({
      zoom,
      zoomLocked,
      fillScreen,
      atTrueScale,
      trueScaleNeeds,
      timeOfDay,
      brightness,
      ...playerViewActions,
    }),
    [zoom, zoomLocked, fillScreen, atTrueScale, trueScaleNeeds, timeOfDay, brightness, playerViewActions],
  );

  const playerScreenActions = useHandlers({
    openPlayer: handleOpenPlayer,
    togglePlayer: handleTogglePlayer,
    listScreens: async () => (await api?.listPlayerScreens()) ?? [],
    openPlayerOn: (id: number) => void handleOpenPlayerOn(id),
    toggleBlackout: overlays.toggleBlackout,
    hideHandout: () => setActiveHandout(null),
    toggleSlideshow: () => void overlays.toggleSlideshow(),
    toggleHold: () => void handleToggleHold(),
    showText: (text: string, kill: boolean) => {
      if (!overlays.showText(text, kill)) {
        notify(`A line on the player screen is one line of up to ${MAX_SCREEN_TEXT} characters.`, 'error');
      }
    },
    hideText: overlays.hideText,
    saveText: handleSaveText,
    removeText: (text: string) =>
      updateSettings({ screenTexts: screenTexts.filter((line) => line.text !== text) }),
    setTextKill: (text: string, kill: boolean) =>
      updateSettings({
        screenTexts: screenTexts.map((line) => (line.text === text ? { ...line, kill } : line)),
      }),
    setTextPanelOpen,
  });
  const activeHandoutId = activeHandout?.id ?? null;
  const activeHandoutName = handouts.find((entry) => entry.id === activeHandoutId)?.name ?? null;
  const textShown = useMemo(
    () => textScreen && { text: textScreen.text, kill: textScreen.kill },
    [textScreen],
  );
  const slideshow = useMemo(
    () => slideshowListing && { folderName: slideshowListing.folderName, count: slideshowListing.count },
    [slideshowListing],
  );
  const playerScreen = useMemo<GmPlayerScreen>(
    () => ({
      playerOpen,
      blackout,
      activeHandoutId,
      activeHandoutName,
      textScreen: textShown,
      screenTexts,
      textPanelOpen,
      slideshow,
      held,
      ...playerScreenActions,
    }),
    [
      held,
      playerOpen,
      blackout,
      activeHandoutId,
      activeHandoutName,
      textShown,
      screenTexts,
      textPanelOpen,
      slideshow,
      playerScreenActions,
    ],
  );

  const settingsActions = useHandlers({
    change: updateSettings,
    toggleLibrary: handleToggleLibrary,
    toggleInterface: handleToggleInterface,
    toggleToolShown: handleToggleToolShown,
    stepShowGrid: handleStepShowGrid,
    stepAreaSquares: handleStepAreaSquares,
    setShowRulerToPlayers: handleShowRulerToPlayers,
    setOpacity: handleOpacityChange,
    setDiagonal: (diagonal: number, save: boolean) =>
      (save ? updateSettings : previewSettings)({ playerScreenDiagonal: diagonal }),
  });
  const settingsGroup = useMemo<GmSettings>(
    () => ({ ...settings, interfaceHidden, ...settingsActions }),
    [settings, interfaceHidden, settingsActions],
  );

  // Nothing but actions, so always the same object
  const appCommands: GmApp = useHandlers({
    openSettings: () => setDialog('settings'),
    openShortcuts: () => setDialog('shortcuts'),
    openWelcome: () => setDialog('welcome'),
    exportProject: () => void handleExportProject(),
    importProject: () => void handleImportProject(),
    newProject: () => void handleNewProject(),
    revealLibraryFolder: () => void api?.revealLibraryFolder(),
    openBackups: () => setDialog('backups'),
    openReport: () => setDialog('report'),
    chooseSlideshowFolder: () => void overlays.chooseSlideshowFolder(),
    revealSlideshowFolder: () => void overlays.revealSlideshowFolder(),
    toggleFullScreen: () => void api?.toggleFullScreen(),
    // The main process has the window send its saves first
    reload: () => api?.reloadWindow(),
    toggleDevTools: () => api?.toggleDevTools(),
    // The main process has the window send its saves first
    quit: () => api?.quitApp(),
  });

  const dialogActions = useHandlers({
    close: () => {
      setDialog(null);
      setSquareCheckOn(false);
    },
    setSquareCheck: setSquareCheckOn,
    listBackups: async () => (await api?.listBackups()) ?? [],
    restoreBackup: handleRestoreBackup,
    makeReport: async () => (await api?.makeReport()) ?? null,
    saveReport: () => void handleSaveReport(),
    openIssues: () => api?.openIssues(),
    setShowWelcome: (show: boolean) => updateSettings({ showWelcome: show }),
  });
  const dialogs = useMemo<GmDialogs>(
    () => ({
      open: dialog,
      viewportSize,
      showWelcome,
      squareCheck: squareCheckOn,
      ...dialogActions,
    }),
    [dialog, viewportSize, showWelcome, squareCheckOn, dialogActions],
  );

  const calibrationActions = useHandlers({
    change: (next: Calibration) => setCalibration(next),
    chooseMethod: chooseGridMethod,
    stepFit: stepGridFit,
    save: () => {
      if (calibrationPreview) void saveGrid(calibrationPreview);
    },
    remove: () => void saveGrid(null),
    cancel: () => setCalibration(null),
  });
  const calibrationGroup: GmCalibration | null = calibration
    ? {
        calibration,
        preview: calibrationPreview,
        hasGrid: !!grid,
        fits: gridFitList,
        mapSize: shownMapSize,
        turned,
        placedOffset,
        canOffset: !!gridToMove,
        ...calibrationActions,
      }
    : null;

  const gridCell =
    screenDiagonal && viewportSize && frameSize
      ? frameSize.w / (screenDimensions(screenDiagonal, viewportSize).width / gridSize)
      : 0;
  const stage: MapStageProps = {
    mediaUrl,
    mediaType,
    mediaSize,
    rotation,
    mirrorHorizontal,
    mirrorVertical,
    onMediaLoad: handleMediaLoad,
    onMediaError: handleMediaError,
    fog,
    effects,
    effectKind,
    tool: altHeld ? 'view' : tool,
    // In the Walls tool, Shift keeps a wall to 45° steps instead of painting fog
    shiftHeld: shiftHeld && (altHeld || tool !== 'walls'),
    fogShape,
    rooms,
    roomEdits,
    altHeld,
    brushSize,
    onBrushResize: resizeBrush,
    pan,
    viewportSize,
    zoom,
    gridCell,
    constrainPan,
    onPanChange: (next) => applyPan(next, frameSize),
    onFrameDrag: (dragging) => (dragging ? startViewGesture('drag') : endViewGesture('drag')),
    zoomLocked,
    frameColor,
    onZoomWheel: (factor) => {
      wheelViewGesture();
      setZoom((current) => clampZoom(current * factor));
    },
    onZoomPercentStep: (steps) => {
      wheelViewGesture();
      setZoom((current) => clampZoom((Math.round(current * 100) + steps) / 100));
    },
    grid,
    diagonalRule: measureStraight ? 'straight' : movementRule,
    onRulerChange: handleRulerChange,
    gridPreview: calibrationPreview,
    // While the grid is set, its preview is drawn instead; the Grid tool
    // shows it here too, so the GM sees the look they choose
    shownGrid: (showGrid === 'both' || tool === 'grid') && !calibration ? grid : null,
    gridStyle,
    areas,
    areaGrid,
    areaSquaresOnly,
    areaOpacity,
    squareOpacity,
    effectOpacity,
    markerOpacity,
    selectedAreaId,
    areasInteractive:
      toolShown('shapes') && !calibration && !shiftHeld && (altHeld || tool === 'view' || tool === 'shapes'),
    onSelectArea: setSelectedAreaId,
    onAreaDrag: spellAreas.drag,
    onMoveArea: spellAreas.move,
    onResizeArea: spellAreas.resize,
    onSetAreaSize: spellAreas.setSize,
    onSetAreaWidth: spellAreas.setWidth,
    onAimArea: spellAreas.aim,
    onDuplicateArea: spellAreas.duplicate,
    onDeleteArea: spellAreas.remove,
    onRecolorArea: spellAreas.recolor,
    markers,
    selectedMarkerId,
    markerColor,
    markerRadius: markerTool.radius,
    markerEdits,
    tokens,
    selectedTokenId,
    tokenSnap: !!grid && tokenSnap,
    tokenEdits,
    hasTokenPicture,
    onTokenDragMove: tokenDrag.move,
    onTokenDragEnd: tokenDrag.end,
    onTokenDrop: toolShown('tokens') ? handleTokenDrop : null,
    scene,
    sceneEdits: sceneTool.edits,
    wallMode,
    wallsTool: tool === 'walls',
    sceneSelected: sceneTool.selected,
    lightStyle,
    calibrationPoints: calibration?.points ?? null,
    onCalibrationPoint: handleCalibrationPoint,
    gridDrag: calibration?.method === 'offset',
    onGridDrag: handleGridDrag,
    // The main process passes them on only while players see this map
    pingTool: tool === 'view' ? pingTool : null,
    pingColor,
    onPing: handlePing,
    onPingDot: handlePingDot,
    wheelZoomsView,
    viewControls,
  };

  return {
    library,
    tools,
    tokens: tokensGroup,
    playerView,
    playerScreen,
    settings: settingsGroup,
    app: appCommands,
    dialogs,
    calibration: calibrationGroup,
    stage,
  };
}
