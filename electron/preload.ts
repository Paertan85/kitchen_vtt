// The bridge between the sandboxed renderer and the main process. Everything
// the windows can do outside the page goes through window.electronAPI.
//
// Channel names follow one rule: `domain:action`. Request/response calls use
// ipcRenderer.invoke; one-way messages that the main process relays to another
// window keep the same channel name on both legs.

import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  BackupInfo,
  EffectSnapshot,
  FogSnapshot,
  ImportResult,
  LibrarySnapshot,
  MapGrid,
  MapScene,
  MapState,
  MapView,
  PlayerLeaves,
  PlayerLighting,
  PlayerScreenOption,
  PlayerSync,
  ProblemReport,
  ProjectImportSummary,
  ProjectResult,
  RulerState,
  SceneImport,
  SlideshowListing,
  TokenDrag,
  TokenMeta,
  VideoCodec,
} from '../src/types/map';
import type { SettingsPatch } from '../src/lib/settings';
import type { PingMark } from '../src/lib/ping';

/** Subscribe to a channel; returns an unsubscribe function. */
function subscribe<Args extends unknown[]>(channel: string, callback: (...args: Args) => void) {
  const handler = (_event: Electron.IpcRendererEvent, ...args: unknown[]) => callback(...(args as Args));
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

const api = {
  // ─── Library: maps ──────────────────────────────────────────────────────────

  loadLibrary: (): Promise<LibrarySnapshot> => ipcRenderer.invoke('library:load'),
  /** Opens the file dialog and imports every chosen map. */
  importMapsFromDialog: (): Promise<ImportResult | null> =>
    ipcRenderer.invoke('library:importMapsFromDialog'),
  importMaps: (paths: string[]): Promise<ImportResult> => ipcRenderer.invoke('library:importMaps', paths),
  /** Adds a picture pasted from the clipboard, which has no file, as a map or a handout. */
  importPasted: (kind: 'map' | 'handout', bytes: Uint8Array): Promise<ImportResult> =>
    ipcRenderer.invoke('library:importPasted', kind, bytes),
  /** Absolute paths of files dropped on the page (needed for importMaps). */
  getDroppedFilePaths: (files: File[]): string[] => files.map((file) => webUtils.getPathForFile(file)),
  loadMapMedia: (id: string): Promise<string | null> => ipcRenderer.invoke('library:loadMapMedia', id),
  loadMapThumb: (id: string): Promise<string | null> => ipcRenderer.invoke('library:loadMapThumb', id),
  /** Keep a thumbnail drawn in this window, for a map or handout without one (PNG bytes). */
  saveThumb: (id: string, png: Uint8Array): Promise<boolean> =>
    ipcRenderer.invoke('library:saveThumb', id, png),
  /** A video map's codec (from its file header), or null for images. */
  loadVideoCodec: (id: string): Promise<VideoCodec | null> =>
    ipcRenderer.invoke('library:loadVideoCodec', id),
  loadMapFog: (id: string): Promise<string | null> => ipcRenderer.invoke('library:loadMapFog', id),
  /** The map's painted effect layer, or null when it has none. */
  loadMapEffects: (id: string): Promise<string | null> => ipcRenderer.invoke('library:loadMapEffects', id),
  /** Main process → GM window: a change to a map's fog or effects couldn't be saved yet. */
  onSaveFailed: (callback: (failed: { mapId: string; layer: 'fog' | 'effects' }) => void) =>
    subscribe('library:saveFailed', callback),
  saveMapView: (id: string, view: MapView): Promise<boolean> =>
    ipcRenderer.invoke('library:saveMapView', id, view),
  /** Save the map's measured grid; null removes it. */
  saveMapGrid: (id: string, grid: MapGrid | null): Promise<boolean> =>
    ipcRenderer.invoke('library:saveMapGrid', id, grid),
  /** The map's walls, doors and lights (from a Universal VTT file), or null when it has none. */
  loadMapScene: (id: string): Promise<MapScene | null> => ipcRenderer.invoke('library:loadMapScene', id),
  /** Save the map's walls, doors and lights (a door opened, a wall fixed). */
  saveMapScene: (id: string, scene: MapScene): Promise<boolean> =>
    ipcRenderer.invoke('library:saveMapScene', id, scene),
  /** Opens a file dialog and reads the walls in a Foundry VTT or Universal VTT file, for a map of this size. */
  importSceneFromDialog: (width: number, height: number): Promise<SceneImport | null> =>
    ipcRenderer.invoke('library:importSceneFromDialog', width, height),
  renameMap: (id: string, name: string): Promise<boolean> =>
    ipcRenderer.invoke('library:renameMap', id, name),
  removeMap: (id: string): Promise<boolean> => ipcRenderer.invoke('library:removeMap', id),
  reorderMaps: (ids: string[]): Promise<boolean> => ipcRenderer.invoke('library:reorderMaps', ids),
  saveSettings: (patch: SettingsPatch): Promise<boolean> => ipcRenderer.invoke('library:saveSettings', patch),
  revealLibraryFolder: (): Promise<boolean> => ipcRenderer.invoke('library:revealFolder'),
  /** Saves the whole library to one .kitchenvtt file chosen in a dialog; null if cancelled. */
  exportProject: (): Promise<ProjectResult<{ maps: number; handouts: number; tokens: number }> | null> =>
    ipcRenderer.invoke('library:exportProject'),
  /** Adds everything in a .kitchenvtt (or older .minivtt) file chosen in a dialog; null if cancelled. */
  importProject: (): Promise<ProjectResult<ProjectImportSummary> | null> =>
    ipcRenderer.invoke('library:importProject'),
  /** Removes every map, handout and token picture (the settings stay); `left` counts those still in use. */
  clearLibrary: (): Promise<{ left: number }> => ipcRenderer.invoke('library:clear'),

  // ─── Backups and reporting a problem ────────────────────────────────────────

  /** The dated backups of the library, newest first. */
  listBackups: (): Promise<BackupInfo[]> => ipcRenderer.invoke('backups:list'),
  /** Puts the library back as it was then; this window reloads once it is done. */
  restoreBackup: (madeAt: number): Promise<{ ok: true } | { ok: false; error: string }> =>
    ipcRenderer.invoke('backups:restore', madeAt),
  /** What a problem report would hold. */
  makeReport: (): Promise<ProblemReport> => ipcRenderer.invoke('report:make'),
  /** Saves the report made last as a zip chosen in a dialog; null if cancelled. */
  saveReport: (): Promise<ProjectResult<object> | null> => ipcRenderer.invoke('report:save'),
  /** Opens the page where problems are reported, in the browser. */
  openIssues: (): void => ipcRenderer.send('report:openIssues'),

  // ─── Library: handouts ──────────────────────────────────────────────────────

  importHandoutsFromDialog: (): Promise<ImportResult | null> =>
    ipcRenderer.invoke('library:importHandoutsFromDialog'),
  importHandouts: (paths: string[]): Promise<ImportResult> =>
    ipcRenderer.invoke('library:importHandouts', paths),
  loadHandoutMedia: (id: string): Promise<string | null> =>
    ipcRenderer.invoke('library:loadHandoutMedia', id),
  loadHandoutThumb: (id: string): Promise<string | null> =>
    ipcRenderer.invoke('library:loadHandoutThumb', id),
  rotateHandout: (id: string, rotation: number): Promise<boolean> =>
    ipcRenderer.invoke('library:rotateHandout', id, rotation),
  renameHandout: (id: string, name: string): Promise<boolean> =>
    ipcRenderer.invoke('library:renameHandout', id, name),
  removeHandout: (id: string): Promise<boolean> => ipcRenderer.invoke('library:removeHandout', id),

  // ─── Library: token pictures ────────────────────────────────────────────────

  /** Adds a token picture, already shrunk to a PNG of at most MAX_TOKEN_PICTURE pixels across; null if refused. */
  addToken: (name: string, png: Uint8Array): Promise<TokenMeta | null> =>
    ipcRenderer.invoke('library:addToken', name, png),
  renameToken: (id: string, name: string): Promise<boolean> =>
    ipcRenderer.invoke('library:renameToken', id, name),
  /** Keeps the size a token of it was last given: squares on a map with a grid, else a radius. */
  setTokenSize: (id: string, size: { squares: number } | { radius: number }): Promise<boolean> =>
    ipcRenderer.invoke('library:setTokenSize', id, size),
  removeToken: (id: string): Promise<boolean> => ipcRenderer.invoke('library:removeToken', id),

  // ─── Slideshow ──────────────────────────────────────────────────────────────

  /** Lists the slideshow folder's pictures, for the player screen to show. */
  listSlideshow: (): Promise<SlideshowListing> => ipcRenderer.invoke('slideshow:list'),
  /** Opens a folder dialog and keeps the folder chosen; its listing, or null if cancelled. */
  chooseSlideshowFolder: (): Promise<SlideshowListing | null> => ipcRenderer.invoke('slideshow:chooseFolder'),
  revealSlideshowFolder: (): Promise<boolean> => ipcRenderer.invoke('slideshow:revealFolder'),
  /** Player window → GM window: the next picture of this listing is on screen, for a new rule hint. */
  sendSlideshowPictureShown: (listing: string): void => ipcRenderer.send('slideshow:pictureShown', listing),
  onSlideshowPictureShown: (callback: (listing: string) => void) =>
    subscribe('slideshow:pictureShown', callback),

  // ─── Player window ──────────────────────────────────────────────────────────

  /** Opens the player window, or focuses it if it is already open. */
  openPlayerWindow: (): Promise<boolean> => ipcRenderer.invoke('player:open'),
  /** Closes the player window, if it is open. */
  closePlayerWindow: (): Promise<boolean> => ipcRenderer.invoke('player:close'),
  /** The player window closed; why, when the GM didn't close it. */
  onPlayerWindowClosed: (callback: (why: PlayerLeaves | null) => void) =>
    subscribe('player:closed', callback),
  /** The player window opened by itself: its screen came back. */
  onPlayerWindowOpened: (callback: () => void) => subscribe('player:opened', callback),
  /** The player window crashed, and is loaded again. */
  onPlayerTrouble: (callback: () => void) => subscribe('player:trouble', callback),
  /** The screens the player window can go on. */
  listPlayerScreens: (): Promise<PlayerScreenOption[]> => ipcRenderer.invoke('player:listScreens'),
  /** Opens the player window on a screen, or moves it there; it opens there from now on. */
  openPlayerOn: (id: number): Promise<boolean> => ipcRenderer.invoke('player:openOn', id),
  /** Fill screen: gives a player window that isn't full screen its screen's shape; returns its size. */
  matchPlayerWindowToScreen: (): Promise<{ width: number; height: number } | null> =>
    ipcRenderer.invoke('player:matchScreen'),
  /**
   * Hold: the player screen keeps showing the map as it is now, while the GM
   * window moves on; false shows players what the GM window has.
   */
  holdPlayer: (hold: boolean): void => ipcRenderer.send('player:hold', hold),
  /** Main process → player window: Hold was let go, so what changed meanwhile fades in through black. */
  onMapFade: (callback: () => void) => subscribe('player:fade', callback),
  /** GM window → player window: the full render state. */
  sendMapState: (state: MapState): void => ipcRenderer.send('player:state', state),
  onMapState: (callback: (state: MapState) => void) => subscribe('player:state', callback),
  /** GM window → player window: the Measure tool's ruler, or null to hide it. */
  sendRuler: (ruler: RulerState | null): void => ipcRenderer.send('ruler:update', ruler),
  onRuler: (callback: (ruler: RulerState | null) => void) => subscribe('ruler:update', callback),
  /** GM window → player window: a circle ping on the map (map pixels). */
  sendPing: (mark: PingMark): void => ipcRenderer.send('ping:show', mark),
  onPing: (callback: (mark: PingMark) => void) => subscribe('ping:show', callback),
  /** GM window → player window: where the ping dot is, or null when it is let go. */
  sendPingDot: (dot: PingMark | null): void => ipcRenderer.send('ping:dot', dot),
  onPingDot: (callback: (dot: PingMark | null) => void) => subscribe('ping:dot', callback),
  /**
   * GM window → player window: where a token is while it is dragged, with
   * Settings → Show tokens moving as you drag them; null when the drag ends.
   */
  sendTokenDrag: (drag: TokenDrag | null): void => ipcRenderer.send('tokens:drag', drag),
  onTokenDrag: (callback: (drag: TokenDrag | null) => void) => subscribe('tokens:drag', callback),
  /** Player window, on start-up: everything it shows, for the map on screen. */
  requestPlayerSync: (): Promise<PlayerSync> => ipcRenderer.invoke('player:requestSync'),
  /** Player window → GM window: the handout was dismissed (Esc or its button). */
  closeHandout: (): void => ipcRenderer.send('handout:close'),
  onHandoutClosed: (callback: () => void) => subscribe('handout:close', callback),

  // ─── Fog of war (GM window → player window) ─────────────────────────────────

  /** A different map was loaded: the player clears its fog until a snapshot arrives. */
  sendFogReset: (): void => ipcRenderer.send('fog:reset'),
  onFogReset: (callback: () => void) => subscribe('fog:reset', callback),
  /** A full copy of the mask. The main process also saves it when `persist` is set. */
  sendFogSnapshot: (snapshot: FogSnapshot): void => ipcRenderer.send('fog:snapshot', snapshot),
  onFogSnapshot: (callback: (snapshot: FogSnapshot) => void) => subscribe('fog:snapshot', callback),

  // ─── Painted effects (GM window → player window) ────────────────────────────

  /** The whole effect layer after each change (null: empty). Saved when `persist` is set. */
  sendEffectsSnapshot: (snapshot: EffectSnapshot): void => ipcRenderer.send('effects:snapshot', snapshot),
  onEffectsSnapshot: (callback: (snapshot: EffectSnapshot) => void) =>
    subscribe('effects:snapshot', callback),

  // ─── Lighting (GM window → player window) ───────────────────────────────────

  /** The loaded map's lights and darkness (src/lib/lighting.ts), or null for none. */
  sendLighting: (lighting: PlayerLighting | null): void => ipcRenderer.send('scene:lighting', lighting),
  onLighting: (callback: (lighting: PlayerLighting | null) => void) => subscribe('scene:lighting', callback),

  // ─── Player viewport ────────────────────────────────────────────────────────

  /** Player window → GM window: the viewport size, so the GM can draw the frame. */
  sendViewportSize: (width: number, height: number): void => ipcRenderer.send('viewport:size', width, height),
  onViewportSize: (callback: (width: number, height: number) => void) => subscribe('viewport:size', callback),
  /** GM window → player window: the framed area's top-left corner. */
  sendViewportPan: (x: number, y: number): void => ipcRenderer.send('viewport:pan', x, y),
  onViewportPan: (callback: (x: number, y: number) => void) => subscribe('viewport:pan', callback),

  // ─── Full screen (the calling window) ───────────────────────────────────────

  toggleFullScreen: (): Promise<boolean> => ipcRenderer.invoke('window:toggleFullScreen'),
  isFullScreen: (): Promise<boolean> => ipcRenderer.invoke('window:isFullScreen'),
  onFullScreenChanged: (callback: (isFullScreen: boolean) => void) =>
    subscribe('window:fullScreenChanged', callback),
  /** The bare Alt key was released; the main process keeps that keyup from the page. */
  onAltReleased: (callback: () => void) => subscribe('window:altReleased', callback),
  /** Before the GM window closes or the app quits: send everything still on its way, then answer. */
  onSettleSaves: (callback: () => void) => subscribe('window:settleSaves', callback),
  savesSettled: (): void => ipcRenderer.send('window:savesSettled'),
  reloadWindow: (): void => ipcRenderer.send('window:reload'),
  toggleDevTools: (): void => ipcRenderer.send('window:toggleDevTools'),
  quitApp: (): void => ipcRenderer.send('app:quit'),
};

contextBridge.exposeInMainWorld('electronAPI', api);

/** The shape of window.electronAPI, derived from the implementation above. */
export type ElectronAPI = typeof api;
