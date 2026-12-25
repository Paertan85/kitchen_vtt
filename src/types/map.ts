// Types shared by the main process, the preload bridge and both windows.

import type { FrameColor } from '../lib/frameColors';
import type { PingColor } from '../lib/ping';
import type { TimeOfDay } from '../lib/timeOfDay';

export type MediaType = 'image' | 'video';

/** What a fog stroke does: `reveal` erases fog, `cover` paints it back. */
export type FogMode = 'reveal' | 'cover';

export interface Point {
  x: number;
  y: number;
}

/**
 * Pan offset of the top-left corner of the player viewport, in rotated-map
 * natural coordinates. Persisted per map so reopening restores the framed area.
 */
export type MapPan = Point;

/** Everything the player screen needs to render; pushed from the GM window. */
export interface MapState {
  /** `map-media://` URL of the loaded map, or null when no map is loaded */
  mediaUrl: string | null;
  mediaType: MediaType;
  /** Zoom factor of the player view (1 = one map pixel per screen pixel) */
  zoom: number;
  /** Clockwise rotation in degrees, in 90-degree steps */
  rotation: number;
  mirrorHorizontal: boolean;
  mirrorVertical: boolean;
  /** Fullscreen handout shown over the map, if any */
  handoutUrl: string | null;
  handoutRotation: number;
  /** Settings → Check the square size: 3 × 3 squares, each this many pixels; null: not shown */
  squareCheck: number | null;
  /** When true the player screen shows nothing but black */
  blackout: boolean;
  /** Words on black over everything: the kill screen, or the GM's own text; or null */
  textScreen: TextScreen | null;
  /** Pictures shown one after another in place of the map, or null */
  slideshow: Slideshow | null;
  /** A rule hint: in the middle of the blackout, along the bottom of the slideshow; or null */
  hint: LoadingHint | null;
  /** Spell areas, drawn under the fog */
  areas: DrawnArea[];
  /** The tokens players may see, drawn under the fog (src/lib/tokens.ts) */
  tokens: PlayerToken[];
  /** Tokens of one size on one spot share it, each shrunk into its own part: on a map with a grid */
  tokensShare: boolean;
  /** The map's grid, drawn under the fog when the GM shows it to players; null: no grid */
  grid: PlayerGrid | null;
  /** The grid the squares each spell area covers are shown on; null: not shown */
  areaGrid: AreaGrid | null;
  /** The squares alone, without the areas' shapes (with an area grid only) */
  areaSquaresOnly: boolean;
  /** How the map's grid is drawn: its colour, opacity and line width (Settings) */
  gridStyle: GridStyle;
  /** How strongly the painted effects show (the Effects opacity setting) */
  effectOpacity: number;
  /** How strongly spell areas are filled (the Spell areas opacity setting) */
  areaOpacity: number;
  /** How strongly the squares a spell area covers are filled (the Affected squares opacity setting) */
  squareOpacity: number;
  /** The map's time of day: dawn, dusk and night tint and darken it */
  timeOfDay: TimeOfDay;
  /** How bright the map is shown, MIN_BRIGHTNESS to 1 */
  brightness: number;
}

/**
 * Words on black over everything on the player screen, turned like a portrait
 * handout (src/lib/textScreen.ts): the kill screen in red, or the GM's own text in white.
 */
export interface TextScreen {
  /** One line, as cleanScreenText leaves it */
  text: string;
  /** Clockwise: 0, 90, 180 or 270 */
  rotation: number;
  /** The kill screen's red (Ctrl+K, or a kill line); white otherwise */
  kill: boolean;
}

/** A line the GM keeps ready to show on the player screen; a kill line is also one Ctrl+K picks from. */
export interface ScreenText {
  text: string;
  kill: boolean;
}

/**
 * A rule hint: one of LOADING_HINTS (src/lib/loadingHints.ts), turned like
 * portrait maps and handouts, so Rotate left puts it along the screen's right edge.
 */
export interface LoadingHint {
  text: string;
  /** Clockwise: 0, 90 or 270, as portraitRotation */
  rotation: number;
}

/**
 * The slideshow on the player screen: pictures from the slideshow folder,
 * shown one after another over the map while the GM gets the next one ready.
 * The pictures are those of one listing of the folder (see SlideshowListing).
 */
export interface Slideshow {
  /** The listing the pictures come from */
  listing: string;
  /** How many pictures it has, at least one */
  count: number;
  /** How long each picture is shown */
  seconds: number;
  /** How pictures taller than wide are turned: 0, 90 or 270, as portrait handouts */
  portraitRotation: number;
}

/**
 * The pictures the main process found in the slideshow folder. They are
 * served by number (see slideshowPictureUrl), so no path leaves it.
 */
export interface SlideshowListing {
  listing: string;
  count: number;
  /** The folder's name, to tell the GM where the pictures come from */
  folderName: string;
}

/** The part of a map's grid the player screen needs to draw it (map natural pixels). */
export type PlayerGrid = Pick<MapGrid, 'cell' | 'offsetX' | 'offsetY'>;

/**
 * What both windows need to work out the squares a spell area covers: the
 * map's grid, and how a circle counts diagonal squares (the Movement setting).
 */
export interface AreaGrid extends PlayerGrid {
  rule: MovementRule;
  /** House rule: a cone always covers the square nearest its tip, outside the caster's (Settings: Cones catch the square at their tip) */
  coneTip?: boolean;
}

/**
 * The Spells tool's Affected squares: off, the squares each area covers
 * outlined over the areas, or the squares alone, without the areas' shapes.
 */
export type AreaSquaresMode = 'off' | 'over' | 'only';

/** Show grid: the map's grid drawn nowhere, on the player screen, or there and in the GM window too. */
export type GridShown = 'off' | 'players' | 'both';

/** The map grid's colour: white, black or grey lines, or Invert, which turns each pixel under a line toward its opposite. */
export type GridColor = 'white' | 'black' | 'gray' | 'invert';

/** How the map's grid is drawn, in both windows. */
export interface GridStyle {
  color: GridColor;
  /** OPACITY_MIN to 1 */
  opacity: number;
  /** Line width in screen pixels, 1 to 4 */
  width: number;
}

/** An area template as the player screen draws it: map pixels, already converted from feet. */
export interface DrawnArea {
  x: number;
  y: number;
  /** Circle radius, square side, cone or line length, emanation distance */
  radius: number;
  kind: EffectKind;
  shape: AreaShape;
  /** Degrees, map space (0 points along +x); cones and lines */
  angle: number;
  /** Line width; for an emanation, the side of the square it comes from (one grid square) */
  width: number;
}

/** The per-map view settings that are saved and restored. */
export interface MapView {
  zoom: number;
  /** null until the player frame has been positioned for this map */
  pan: MapPan | null;
  rotation: number;
  mirrorHorizontal: boolean;
  mirrorVertical: boolean;
  /** Spell areas placed on this map (saved as `circles`, after the first shape) */
  circles: SpellArea[];
  /** Fog rooms marked out on this map */
  rooms: FogRoom[];
  /** The GM's markers on this map */
  markers: MapMarker[];
  /** The tokens on this map */
  tokens: MapToken[];
  /** Time of day on the player screen */
  timeOfDay: TimeOfDay;
  /** How bright the player screen shows the map, MIN_BRIGHTNESS to 1 */
  brightness: number;
}

/** The colours a marker can be. */
export type MarkerColor = 'red' | 'blue' | 'green' | 'yellow';

/**
 * A round marker the GM puts on a map, such as where enemies will appear or
 * where something invisible stands. Only the GM sees it. Map natural pixels,
 * unrotated; on a map with a grid it covers whole squares.
 */
export interface MapMarker {
  id: string;
  x: number;
  y: number;
  radius: number;
  color: MarkerColor;
  /** One capital letter, A to Z, shown large in its middle so the GM knows what it stands for */
  letter?: string;
}

/**
 * The colours a token's ring can be, and a plain token's disc. `none`: a
 * token with a picture shows it as it is, without a ring or a round crop.
 */
export type TokenColor = 'none' | 'white' | 'red' | 'blue' | 'green' | 'yellow';

/**
 * A token on a map (the Tokens tool): a picture from the token library, or a
 * plain disc in a colour with its name in it. Players see it unless it is
 * hidden, or under the fog. Map natural pixels, unrotated; on a map with a
 * grid it usually covers whole squares, as markers do.
 */
export interface MapToken {
  id: string;
  /** The library token whose picture it shows; left out for a plain token */
  tokenId?: string;
  x: number;
  y: number;
  radius: number;
  /** Such as "Goblin 3"; may be empty */
  name: string;
  color: TokenColor;
  /** Clockwise, in degrees: a multiple of 45, below 360 */
  rotation: number;
  /** Only the GM sees it */
  hidden?: boolean;
  /** Shown greyed and crossed out */
  defeated?: boolean;
  /** Players see its name too */
  nameShown?: boolean;
}

/** A token as the player screen draws it: only those players may see, with a name only when they may. */
export type PlayerToken = Pick<
  MapToken,
  'id' | 'tokenId' | 'x' | 'y' | 'radius' | 'name' | 'color' | 'rotation' | 'defeated'
>;

/**
 * Where a token is while the GM drags it, for the player screen when
 * Settings shows tokens moving as they are dragged; null when the drag ends.
 */
export interface TokenDrag {
  mapId: string;
  id: string;
  x: number;
  y: number;
}

/** A picture in the token library, for tokens on any map. */
export interface TokenMeta {
  id: string;
  name: string;
  /** The picture's size in pixels: shrunk to at most MAX_TOKEN_PICTURE across when it was added */
  width: number;
  height: number;
  addedAt: number;
  /** The size a token of it was last given on a map with a grid, in squares */
  squares?: number;
  /** …and on a map without one, as a radius in map pixels */
  radius?: number;
}

/**
 * A room the GM marked out on a map ahead of time, to reveal (or cover) in one
 * click. Only the GM sees it; players see the fog it changes. An axis-aligned
 * rectangle in map natural pixels, unrotated: rotating or mirroring the map in
 * 90° steps keeps it a rectangle on screen.
 */
export interface FogRoom {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** The GM's name for it, such as "Throne room"; without one it shows its number */
  name?: string;
}

/**
 * The map image's own grid, measured by the GM. All values are in map natural
 * pixels (unrotated), so the calibration survives rotation and mirroring.
 */
export interface MapGrid {
  /** Width of one grid square */
  cell: number;
  /** Position of a grid line, in 0..cell */
  offsetX: number;
  offsetY: number;
  /** Feet one square stands for, usually 5 */
  feetPerCell: number;
}

/**
 * A wall from a Universal VTT file (or drawn by the GM): a polyline in map
 * natural pixels, unrotated, as a flat list x0, y0, x1, y1, … of at least two points.
 */
export type WallLine = number[];

/**
 * A door: a segment that blocks like a wall while closed. Map natural pixels.
 * A window (`window`) is never open: it lets light through, and stops the
 * fog tools unless the GM's setting fogThroughWindows says otherwise.
 */
export interface SceneDoor {
  id: string;
  a: Point;
  b: Point;
  open: boolean;
  /** A window, not a door; left out for a door */
  window?: true;
}

/** A light from a Universal VTT file. Map natural pixels. */
export interface SceneLight {
  x: number;
  y: number;
  /** How far it reaches, in map pixels */
  range: number;
  /** '#rrggbb' */
  color: string;
  /** 0 to 1 */
  intensity: number;
}

/**
 * The walls, doors and lights a Universal VTT file (.dd2vtt, .uvtt) brought
 * with a map, kept beside it in scene.json. Only the GM sees walls and doors;
 * the lights, cut off by walls and closed doors, darken the player screen.
 */
export interface MapScene {
  walls: WallLine[];
  doors: SceneDoor[];
  lights: SceneLight[];
  /** The light where no light reaches, '#rrggbb'; '#ffffff' is no darkness */
  ambient: string;
  /** The lights are already painted into the image too; drawn all the same once the map is dark */
  bakedLighting: boolean;
}

/** The shapes of spell areas: sphere (circle), cube (square), cone, line/wall and emanation. */
export type AreaShape = 'circle' | 'square' | 'cone' | 'line' | 'emanation';

/**
 * A spell area on the map: a circle, square, cone, line or emanation. The
 * point is the centre of a circle or square, the origin of a cone or line,
 * and the middle of the square an emanation comes from. Saved as
 * it is (`radiusFt` is named for the circle, the first shape).
 */
export interface SpellArea {
  id: string;
  x: number;
  y: number;
  /** Circle radius, square side, cone or line length, emanation distance, in feet */
  radiusFt: number;
  kind: EffectKind;
  shape: AreaShape;
  /** Degrees, map space (0 points along +x); cones and lines */
  angle: number;
  /** Line width in feet */
  widthFt: number;
}

/**
 * Library entry metadata. The heavy payloads (media, thumbnail, fog mask) live
 * on disk under the Electron userData directory and are loaded on demand.
 */
export interface MapEntryMeta {
  id: string;
  name: string;
  mediaType: MediaType;
  /** Media dimensions in pixels (0 for video until playback starts) */
  width: number;
  height: number;
  zoom: number;
  /** Null until the player frame has been placed: the map opens with it centred */
  pan: MapPan | null;
  rotation: number;
  mirrorHorizontal: boolean;
  mirrorVertical: boolean;
  /** Whether a fog mask has been saved for this map */
  hasFog: boolean;
  /** Whether the map has walls, doors or lights (scene.json), from a Universal VTT file */
  hasScene?: boolean;
  /** The map's measured grid, or null until it is calibrated */
  grid: MapGrid | null;
  circles: SpellArea[];
  rooms: FogRoom[];
  markers: MapMarker[];
  /** None for maps from before tokens existed */
  tokens: MapToken[];
  /** Time of day on the player screen; day for maps from before it existed */
  timeOfDay: TimeOfDay;
  /** How bright the player screen shows the map; 1 for maps from before it existed */
  brightness: number;
  /** Epoch ms when the map was added */
  addedAt: number;
}

export interface HandoutMeta {
  id: string;
  name: string;
  width: number;
  height: number;
  rotation: number;
  addedAt: number;
}

/** The tools Settings can hide: all but View and Fog. */
export type OptionalTool = 'effect' | 'shapes' | 'measure' | 'markers' | 'tokens' | 'grid' | 'walls';

/** App-level settings that are not per map. */
export interface LibrarySettings {
  /** Map loaded in the GM window, or null when none */
  currentMapId: string | null;
  /** Diagonal of the player's physical screen, or null for no grid */
  playerScreenDiagonal: number | null;
  /** Grid cell size, in the same unit as the diagonal */
  gridSize: number;
  /** Custom map order; maps not listed are shown newest first above it */
  mapOrder?: string[];
  /**
   * Tools taken out of the tool rail in Settings, with their keys. What they
   * already put on maps stays; the View and Fog tools are always there
   */
  hiddenTools: OptionalTool[];
  /** Whether a line at the bottom of the map says how the current tool works */
  showToolHints: boolean;
  /**
   * The wheel zooms the GM's own view and Ctrl + wheel the player view (over
   * the frame, View tool): the other way round from the default
   */
  wheelZoomsView: boolean;
  /** Whether the welcome screen opens on start-up */
  showWelcome: boolean;
  /** Whether the map and handout library panel is shown */
  showLibrary: boolean;
  /**
   * Rotation given to maps and handouts taller than wide when they are added,
   * so they lie along a landscape player screen: 0 (none), 90 or 270
   */
  portraitRotation: number;
  /** How the Measure tool's Movement ruler counts diagonal squares */
  diagonalRule: MovementRule;
  /** Where the map's grid is drawn: nowhere, on the player screen, or there and in the GM window */
  showGrid: GridShown;
  /** The map grid's colour, opacity (OPACITY_MIN to 1) and line width (1 to 4 screen pixels), in both windows */
  gridColor: GridColor;
  gridOpacity: number;
  gridWidth: number;
  /** Whether the Measure tool's ruler is also shown on the player screen */
  showRulerToPlayers: boolean;
  /** Whether the player view zoom is locked, so a stray wheel or key can't change it */
  lockZoom: boolean;
  /**
   * Whether dragging the player frame, or zooming it with the wheel, changes
   * the player screen only once the mouse is let go (or the wheel stops)
   */
  moveViewOnRelease: boolean;
  /** Colour of the player view frame in the GM window */
  frameColor: FrameColor;
  /** The colour of the View tool's pings */
  pingColor: PingColor;
  /**
   * Whether maps start fully fogged when they are added. Otherwise they start
   * revealed: the main process saves them a fog mask that hides nothing.
   */
  fogNewMaps: boolean;
  /** Whether the grid squares each spell area covers are shown, over the areas or alone, in both windows (the Spells tool's Affected squares) */
  areaSquares: AreaSquaresMode;
  /** How strongly markers are filled, 0.1 to 1 (GM window only) */
  markerOpacity: number;
  /** How strongly painted effects show, 0.1 to 1, in both windows */
  effectOpacity: number;
  /** How strongly spell areas are filled, 0.1 to 1, in both windows */
  areaOpacity: number;
  /** How strongly the squares a spell area covers are filled, 0.1 to 1, in both windows (Affected squares) */
  squareOpacity: number;
  /** How long the slideshow shows each picture, in seconds */
  slideshowSeconds: number;
  /** Whether the blackout and slideshow show a rule hint along the bottom of the player screen */
  showRuleHints: boolean;
  /** The GM's own lines kept ready to show on the player screen, in the order they were saved */
  screenTexts: ScreenText[];
  /**
   * Whether the lights and darkness of maps from Universal VTT files are drawn
   * on the player screen; off on slower computers, so nothing is drawn or run
   */
  showLighting: boolean;
  /** Whether the fog tools reveal and cover through windows on maps with walls; off, they stop at them */
  fogThroughWindows: boolean;
  /** Whether tokens snap to the grid as they are put down and moved, on a map with one (the Tokens tool's Snap) */
  tokenSnap: boolean;
  /**
   * Whether players see a token move while the GM drags it; off, it moves
   * on the player screen when it is let go
   */
  liveTokenDrag: boolean;
  /**
   * House rule: the square nearest a cone's point of origin, outside the
   * square the point is in (the caster's), counts as covered even under half,
   * so the square right in front of the caster is never skipped
   */
  coneTipSquare: boolean;
  /**
   * The folder the GM chose for the slideshow; the library's own slideshow
   * folder when not set. Only the main process sets it, from its folder dialog.
   */
  slideshowFolder?: string;
  /**
   * The screen the GM chose for the player window (an Electron display id).
   * Only the main process sets it, when the GM picks a screen.
   */
  playerDisplayId?: number;
}

/** A screen the player window can be put on, as the GM window's menu lists it. */
export interface PlayerScreenOption {
  id: number;
  /** “Screen 2”: numbered left to right, then top to bottom */
  name: string;
  /** The monitor's own name where the system gives one, else '' */
  label: string;
  /** Its size in pixels */
  width: number;
  height: number;
  /** The GM window is on it: the player window goes there in a window, not full screen */
  gm: boolean;
  /** The player window is on it, or would open on it */
  current: boolean;
}

/**
 * How the Measure tool counts a diagonal: `alternate` makes every second
 * diagonal square count double (5, 10, 5 ft…), `uniform` counts every square
 * the same, `straight` is the straight-line distance, not counted in squares.
 */
export type DiagonalRule = 'alternate' | 'uniform' | 'straight';

/** The rules that count squares, for the Measure tool's Movement ruler; a setting. */
export type MovementRule = Exclude<DiagonalRule, 'straight'>;

/** The Measure tool's ruler as the player screen draws it: map pixels, and the distance */
export interface RulerState {
  /** The start, any waypoints, and the end; at least two */
  points: Point[];
  feet: number;
}

/**
 * How an index.json that couldn't be parsed was replaced: by the copy kept
 * from before the last save (`restored`), or by an empty library (`lost`).
 * Either way the damaged file is kept as index.json.corrupt-<time>.
 */
export type IndexDamage = 'restored' | 'lost';

/**
 * What the GM window is told as it starts again: its page crashed, a backup
 * was restored, or it was reloaded with the map covered. `blackout`: something
 * covered the players' map, so the window starts with a blackout. `missing`:
 * names of maps and handouts whose files are gone, which the backup couldn't
 * bring back.
 */
export type StartNotice = { blackout: boolean } & (
  { kind: 'crashed' } | { kind: 'reloaded' } | { kind: 'restored'; missing: string[] }
);

/** The library plus settings, as returned on startup. */
export interface LibrarySnapshot {
  maps: MapEntryMeta[];
  handouts: HandoutMeta[];
  tokens: TokenMeta[];
  settings: LibrarySettings;
  /** Set on the first load after the index was found damaged */
  indexDamage?: IndexDamage;
  /** Set on the first load after it happened */
  notice?: StartNotice;
  /** The player window's size, while it is open: a GM window that reloaded doesn't know */
  playerSize?: { width: number; height: number };
}

/** Why the player window closed without the GM closing it: its screen went away, or it kept crashing. */
export type PlayerLeaves = 'screenLost' | 'crashing';

/** A dated backup of the library, as Menu → Backups… lists it. */
export interface BackupInfo {
  madeAt: number;
  maps: number;
  handouts: number;
}

/** What “Report a problem” saves, as the GM reads it first. */
export interface ProblemReport {
  /** The app, the system, the graphics card and the screens */
  about: string;
  log: string;
}

/** Video codecs a WebM map can use. */
export type VideoCodec = 'vp8' | 'vp9' | 'av1';

/** Result of a batch import: how many files were added and which were skipped. */
export interface ImportResult {
  added: number;
  skipped: string[];
  /** The first map added, so the GM window can load it straight away */
  firstMap: MapEntryMeta | null;
}

/** What a project import added to the library. */
export interface ProjectImportSummary {
  maps: number;
  handouts: number;
  tokens: number;
  /** Entries in the file that were damaged or not a supported format */
  skipped: number;
  /** Spell areas left out: a shape this version doesn't have, damaged, or over the limit */
  areasLeftOut: number;
  /** Spell areas of a kind this version doesn't have, shown as the nearest kind */
  areasRestyled: number;
  /** Maps whose saved fog couldn't be read; they start fully fogged */
  fogLeftOut: number;
  /** Maps whose painted effects couldn't be read */
  effectsLeftOut: number;
  /** Maps whose walls, doors and lights couldn't be read */
  scenesLeftOut: number;
  /** Whether the file's player screen settings were adopted (only into an empty library) */
  settingsApplied: boolean;
  /** The first imported map, so the GM window can open it if nothing is loaded */
  firstMap: MapEntryMeta | null;
}

/** Outcome of exporting or importing a project file; null from the API means cancelled. */
export type ProjectResult<T> = ({ ok: true; fileName: string } & T) | { ok: false; error: string };

/** One floor of a Foundry scene that has several; `opens`: the one the scene opens with. */
export interface SceneLevel {
  name: string;
  opens: boolean;
  scene: MapScene;
}

/**
 * Walls, doors and lights read from a file for the loaded map. `otherShape`:
 * its map has another shape. `levels`: what is on each of several levels, to
 * choose from; none otherwise. `hexMargin`: they may be off by part of a hex.
 */
export type SceneImport = ProjectResult<{
  scene: MapScene;
  otherShape: boolean;
  levels: SceneLevel[];
  hexMargin: boolean;
}>;

/** One painted fog segment, in map natural pixels. */
export interface FogStroke {
  mode: FogMode;
  from: Point;
  to: Point;
  radius: number;
}

/** The painted effect colours. */
export type EffectKind = 'fire' | 'poison' | 'magic';

/** A full copy of a map's effect layer; `dataUrl` is null when the layer is empty. */
export interface EffectSnapshot {
  mapId: string;
  dataUrl: string | null;
  /** Whether the main process should save it (false when just restored from disk) */
  persist: boolean;
}

/**
 * Everything a player window needs when it starts (or reloads), as the main
 * process has it: all for the same map. The ruler is not kept; it shows
 * from its next change.
 */
export interface PlayerSync {
  state: MapState | null;
  /** The framed area's top-left corner, once it has been sent for this map */
  pan: Point | null;
  fog: FogSnapshot | null;
  effects: EffectSnapshot | null;
  /** The lights and darkness drawn over the map, for the map it names */
  lighting: PlayerLighting | null;
}

/**
 * What the player screen needs to draw a map's lighting (src/lib/lighting.ts),
 * sent apart from MapState, which changes often: when the map, a door, or the
 * Lighting setting changes. Map natural pixels.
 */
export interface PlayerLighting {
  mapId: string;
  /** What casts shadows, the walls and closed doors: x1, y1, x2, y2 for each segment */
  segments: number[];
  lights: SceneLight[];
  /** '#rrggbb', the light where no light reaches */
  ambient: string;
}

/** A full copy of a map's fog mask, as a PNG data URL. */
export interface FogSnapshot {
  mapId: string;
  dataUrl: string;
  /**
   * Whether the main process should save it. False when the snapshot only
   * re-sends a mask that was just loaded from disk.
   */
  persist: boolean;
}
