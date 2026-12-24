// The GM window's map area: the map, its fog, the player frame and the brush.
//
// Mouse:  fog tool      left button reveals, right button covers, with the
//                       brush, a lasso or a rectangle (useFogShapeDrag); in
//                       Rooms, FogRoomsLayer takes the mouse
//         effects tool  left button paints the chosen effect, right button erases
//         frame tool    drag the frame to move the player view (Ctrl: its
//                       corner keeps to the grid, on a map with one)
//         measure tool  drag to measure a distance in feet
//         markers tool  click puts down a marker only the GM sees, drag
//                       moves one, right-click removes it (MarkersLayer)
//         tokens tool   drag moves a token, click selects one, right-click
//                       removes it (TokensLayer); a token picture dragged
//                       from the library puts one down where it is dropped
//         walls tool    draws walls point by point, rooms and doors, and
//                       right-click removes one (WallEditor); there and in
//                       the View tool, a door's handle opens or closes it
//                       (DoorHandles)
//         any tool      Shift + left/right paints fog (not in the Walls
//                       tool, where Shift keeps a wall to 45° steps)
//         ping tools    View tool, Circle or Dot on: a click pulses a ring
//                       (onPing), a held button moves a dot with a short
//                       trail (onPingDot), for players too; the frame stays
//
// Wheel:  Ctrl          zooms the GM view around the pointer (touchpad pinch
//                       too); players are unaffected
//         Alt           zooms the player view in 1% steps, in any tool
//         plain         resizes what you work with: the selected area under
//                       the pointer (5 ft per notch), else the Fog tool's
//                       circle (5 ft per notch), else in the Markers tool
//                       the selected marker, or the one under the pointer,
//                       or the next one (a square or 10 px per notch), else
//                       the brush (Fog and Effects tools, or while Shift is
//                       held), else the player view when over the frame (View
//                       tool, unless its zoom is locked); in the Tokens tool
//                       it zooms the GM view
//         swapped       with Settings → Mouse wheel zooms your view
//                       (wheelZoomsView), Ctrl + wheel over the frame zooms
//                       the player view (View tool), and the plain wheel
//                       zooms the GM view where it resizes nothing
//
// Panning a zoomed GM view: middle-button drag, and right-button drag where
// the right button doesn't paint (not the Fog tool's brush, lasso, rectangle
// and circle, the Effects tool, or Shift). A right press there that comes up
// without moving is still a right-click, such as removing a marker. Alt + drag on the player
// frame moves it from any tool, zoomed in or not (Ctrl too: on the grid).
// Circles (View and Spells tools): drag the centre dot to move (Ctrl: snap
// to square centres).

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Lock } from 'lucide-react';
import type {
  AreaGrid,
  SpellArea,
  DiagonalRule,
  EffectKind,
  FogRoom,
  GridStyle,
  MapGrid,
  MapMarker,
  MapPan,
  MapScene,
  MapToken,
  MarkerColor,
  MediaType,
  Point,
  RulerState,
} from '../types/map';
import type { Fog } from '../hooks/useFog';
import type { EffectLayer } from '../hooks/useEffectLayer';
import { useFogShapeDrag } from '../hooks/useFogShapeDrag';
import type { RoomEdits } from '../hooks/useRoomEdits';
import type { MarkerEdits } from '../hooks/useMarkers';
import type { TokenEdits } from '../hooks/useTokens';
import type { SceneEdits } from '../hooks/useScene';
import { EMPTY_SCENE } from '../lib/scene';
import { DoorHandles, SceneLines } from './SceneLayer';
import { WallEditor } from './WallEditor';
import type { SceneSelection } from '../lib/sceneEdits';
import { pixelsPerFoot, type LightStyle } from '../lib/sceneLights';
import { EFFECT_STYLES } from '../lib/effects';
import { areaContains, toDrawnAreas } from '../lib/areas';
import { rectCorners } from '../lib/rect';
import { markerAt, markerMinRadius } from '../lib/markers';
import { AreaHandles } from './AreaHandles';
import { DrawnAreas } from './DrawnAreas';
import { FogRoomsLayer } from './FogRoomsLayer';
import { MeasureLayer } from './MeasureLayer';
import { MarkersLayer } from './MarkersLayer';
import { TOKEN_DRAG_TYPE, TokensLayer } from './TokensLayer';
import {
  clamp,
  mapToOriented,
  orientedSize,
  screenToMapDirection,
  snapPanToGrid,
  slipped,
  wheelPixels,
  type Size,
} from '../lib/geometry';
import { PING_COLOR_STYLES, PingTrail, type PingColor, type PingTool } from '../lib/ping';
import { ctrlHeld, keyLabel } from '../lib/platform';
import { releaseVideo } from '../lib/video';
import { FRAME_COLOR_STYLES, type FrameColor } from '../lib/frameColors';
import { gridStroke, gridTilePath } from '../lib/grid';

export type Tool = 'view' | 'fog' | 'effect' | 'shapes' | 'measure' | 'markers' | 'tokens' | 'grid' | 'walls';

/**
 * How the Fog tool draws: a round brush, a freehand lasso, a rectangle, or
 * (Rooms) rooms to reveal later
 */
export type FogShape = 'brush' | 'lasso' | 'rect' | 'rooms';

/**
 * What the Walls tool does: select and move, draw a chain of walls, a room's
 * four walls, a door or window in a wall, or put down a light
 */
export type WallMode = 'select' | 'wall' | 'room' | 'door' | 'window' | 'light';

export interface MapStageProps {
  mediaUrl: string | null;
  mediaType: MediaType;
  /** Natural size of the loaded media; null until it has loaded */
  mediaSize: Size | null;
  rotation: number;
  mirrorHorizontal: boolean;
  mirrorVertical: boolean;
  onMediaLoad: (size: Size) => void;
  onMediaError: () => void;

  fog: Fog;
  effects: EffectLayer;
  effectKind: EffectKind;
  tool: Tool;
  shiftHeld: boolean;
  /** How the Fog tool draws */
  fogShape: FogShape;
  /** The map's fog rooms; outlined in the Fog tool, and changed in its Rooms */
  rooms: FogRoom[];
  roomEdits: RoomEdits;
  /** Alt held: the player frame can be dragged from any tool */
  altHeld: boolean;
  brushSize: number;
  onBrushResize: (direction: 1 | -1) => void;

  /** Player frame; hidden while the player window is closed */
  pan: MapPan | null;
  viewportSize: Size | null;
  zoom: number;
  /** Grid cell size in map pixels, or 0 for no grid */
  gridCell: number;
  constrainPan: (pan: MapPan) => MapPan;
  onPanChange: (pan: MapPan) => void;
  /** A drag of the player frame starts (true) or ends (false) */
  onFrameDrag: (dragging: boolean) => void;
  /** The player view zoom is locked: the wheel over the frame leaves it alone */
  zoomLocked: boolean;
  /** Colour of the player view frame */
  frameColor: FrameColor;
  onZoomWheel: (factor: number) => void;
  /** Alt + wheel: the player view zoom, by whole percent steps (positive zooms in) */
  onZoomPercentStep: (steps: number) => void;
  /** The wheel zooms the GM view, and Ctrl + wheel the player frame: the other way round */
  wheelZoomsView: boolean;

  /** The map's measured grid, needed to size and snap spell areas */
  grid: MapGrid | null;
  /** How the Measure tool counts diagonal squares */
  diagonalRule: DiagonalRule;
  /** The Measure tool's ruler changed, or went (null) */
  onRulerChange: (ruler: RulerState | null) => void;
  /** A grid drawn over the map, while calibrating */
  gridPreview: MapGrid | null;
  /** The map's grid, drawn for the GM too (View tool: Show grid, Players and you) */
  shownGrid: MapGrid | null;
  /** How the map's grid is drawn (Settings) */
  gridStyle: GridStyle;
  areas: SpellArea[];
  /** The grid to outline the squares each area covers on; null: not shown */
  areaGrid: AreaGrid | null;
  /** How strongly spell areas, painted effects and markers show (the opacity settings) */
  areaOpacity: number;
  squareOpacity: number;
  /** Affected squares: Squares only, without the areas' shapes */
  areaSquaresOnly: boolean;
  effectOpacity: number;
  markerOpacity: number;
  selectedAreaId: string | null;
  /** Whether the areas' handles are shown and respond to the mouse */
  areasInteractive: boolean;
  onSelectArea: (id: string | null) => void;
  /** An area drag started (true) or ended (false); players only see where it lands. */
  onAreaDrag: (dragging: boolean) => void;
  onMoveArea: (id: string, center: Point) => void;
  /** Wheel notches: positive grows, 5 ft per notch */
  onResizeArea: (id: string, notches: number) => void;
  /** A size typed into the template's toolbar: radius, side or length */
  onSetAreaSize: (id: string, radiusFt: number) => void;
  /** A line width typed into its toolbar */
  onSetAreaWidth: (id: string, widthFt: number) => void;
  /**
   * Cones and lines: the aim handle was dragged to `point` (direction and
   * length); `snap` (Ctrl held) keeps the direction to 45° steps
   */
  onAimArea: (id: string, point: Point, snap: boolean) => void;
  onDuplicateArea: (id: string) => void;
  onDeleteArea: (id: string) => void;
  onRecolorArea: (id: string, kind: EffectKind) => void;

  /** The GM's markers: drawn over the fog in every tool, never on the player screen */
  markers: MapMarker[];
  selectedMarkerId: string | null;
  /** The next marker's colour and radius (map px) */
  markerColor: MarkerColor;
  markerRadius: number;
  markerEdits: MarkerEdits;

  /** The tokens: drawn over the fog in every tool; players see them under theirs */
  tokens: MapToken[];
  selectedTokenId: string | null;
  /** Whether tokens keep to the grid's squares (Snap, on a map with a grid) */
  tokenSnap: boolean;
  tokenEdits: TokenEdits;
  /** Whether a library picture is still there; a token of one that is gone is drawn plain */
  hasTokenPicture: (pictureId: string) => boolean;
  onTokenDragMove: (id: string, center: Point) => void;
  onTokenDragEnd: (moved: boolean) => void;
  /** A library token picture dropped on the map, at a point in map pixels; null while the Tokens tool is hidden */
  onTokenDrop: ((pictureId: string, at: Point) => void) | null;

  /** The map's walls, doors and lights (Universal VTT); null for a plain image or video */
  scene: MapScene | null;
  sceneEdits: SceneEdits;
  /** What the Walls tool draws */
  wallMode: WallMode;
  /** What the Walls tool has selected */
  sceneSelected: SceneSelection | null;
  /** How the Walls tool's next light looks */
  lightStyle: LightStyle;
  /**
   * The Walls tool is the GM's tool, even while Alt makes the stage act as
   * the View tool: a chain half drawn waits for Alt to be let go
   */
  wallsTool: boolean;

  /** Corners clicked so far while calibrating the grid; null when not calibrating */
  calibrationPoints: Point[] | null;
  onCalibrationPoint: (point: Point) => void;
  /** While setting the grid, in Offset: the grid is dragged instead of clicking corners */
  gridDrag: boolean;
  /** A drag of the grid, from its press (`start`) through each move */
  onGridDrag: (point: Point, start: boolean) => void;

  /** The View tool's ping in use, or null: the frame drags as usual */
  pingTool: PingTool | null;
  pingColor: PingColor;
  /** A circle ping on this spot (map pixels) */
  onPing: (point: Point) => void;
  /** Where the ping dot is, or null when the button is let go */
  onPingDot: (point: Point | null) => void;

  /** Filled in by the stage, so keyboard shortcuts can zoom the GM view */
  viewControls: React.RefObject<ViewControls | null>;
}

/** Circle pings drawn at once; a new one past this drops the oldest */
const MAX_PINGS = 4;

export interface ViewControls {
  /** Zoom the GM view around the middle of the stage */
  zoomBy: (factor: number) => void;
  fit: () => void;
  /**
   * Where to put something new (map pixels): `preferred` when the GM can see
   * it, else the middle of what the zoomed-in GM view shows
   */
  placeInView: (preferred: Point) => Point;
  /** Screen px per map px in the GM view, as last drawn */
  displayScale: number;
  /** The map's picture on the page, to look for a grid in; null while there is none */
  media: () => HTMLImageElement | HTMLVideoElement | null;
}

const STAGE_PADDING = 24;
/** Wheel distance that counts as one notch; trackpads send many small deltas */
const WHEEL_NOTCH = 100;
/** How close (screen px) the pointer must be to a small area for the wheel to resize it */
const MIN_WHEEL_TARGET = 24;
/** GM view zoom range, relative to fitting the whole map */
const MAX_VIEW_ZOOM = 8;
/** The player frame's border (screen px), drawn inside its outline */
const FRAME_BORDER_PX = 2;

interface ViewZoom {
  zoom: number;
  /** Offset of the map from the centre of the stage, in screen px */
  x: number;
  y: number;
}
const FIT_VIEW: ViewZoom = { zoom: 1, x: 0, y: 0 };

const mediaSizeOf = (element: HTMLImageElement | HTMLVideoElement): Size =>
  element instanceof HTMLVideoElement
    ? { w: element.videoWidth, h: element.videoHeight }
    : { w: element.naturalWidth, h: element.naturalHeight };

export function MapStage(props: MapStageProps) {
  const {
    mediaUrl,
    mediaType,
    mediaSize,
    rotation,
    mirrorHorizontal,
    mirrorVertical,
    fog,
    effects,
    effectKind,
    tool,
    shiftHeld,
    fogShape,
    rooms,
    altHeld,
    brushSize,
    pan,
    viewportSize,
    zoom,
    gridCell,
    grid,
    diagonalRule,
    gridPreview,
    areas,
    selectedAreaId,
    areasInteractive,
    calibrationPoints,
  } = props;

  const containerRef = useRef<HTMLElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  // A video map lets go of its file and decoder as soon as it is replaced or unloaded
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const setVideo = useCallback((element: HTMLVideoElement | null) => {
    if (!element) releaseVideo(videoRef.current);
    videoRef.current = element;
  }, []);
  const imageRef = useRef<HTMLImageElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  // The player frame being dragged: in the View tool, or with Alt from any tool
  const frameDragRef = useRef<{ start: Point; startPan: MapPan; pointerId: number } | null>(null);
  const wheelRemainderRef = useRef(0);
  const brushWheelRef = useRef(0);
  const playerWheelRef = useRef(0);
  const viewDragRef = useRef<{ start: Point; startView: ViewZoom; pointerId: number } | null>(null);
  // A right press where the right button doesn't paint: a pan once the mouse
  // moves, else a right-click for the tool under it
  const rightPressRef = useRef<{ start: Point; startView: ViewZoom; pointerId: number } | null>(null);
  // The circle pings drawn here, each removed when its animation ends
  const [pings, setPings] = useState<{ id: number; at: Point; color: PingColor }[]>([]);
  const pingIdRef = useRef(0);
  // The ping dot: the pointer moving it, and its trail over the stage
  const pingDotRef = useRef<number | null>(null);
  const trailCanvasRef = useRef<HTMLCanvasElement>(null);
  const trailRef = useRef<PingTrail | null>(null);
  const [available, setAvailable] = useState<Size>({ w: 0, h: 0 });
  // GM-only zoom and pan; the player screen never sees it
  const [view, setView] = useState<ViewZoom>(FIT_VIEW);
  useEffect(() => {
    setView(FIT_VIEW);
    setPings([]);
    trailRef.current?.clear();
  }, [mediaUrl]);

  // Latest props for the native listeners, which are registered once
  const latest = useRef(props);
  latest.current = props;

  // Track the space the map can use
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(() => {
      setAvailable({
        w: container.clientWidth - STAGE_PADDING * 2,
        h: container.clientHeight - STAGE_PADDING * 2,
      });
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  // Fit the (rotated) map into the available space, never upscaling; the GM
  // view zoom scales up from there
  const oriented = mediaSize ? orientedSize(mediaSize, rotation) : null;
  const fitScale =
    oriented && available.w > 0 && available.h > 0
      ? Math.min(1, available.w / oriented.w, available.h / oriented.h)
      : 1;
  const displayScale = fitScale * view.zoom;
  const surfaceSize = oriented
    ? { w: oriented.w * displayScale, h: oriented.h * displayScale }
    : { w: 0, h: 0 };
  const mediaDisplay = mediaSize
    ? { w: mediaSize.w * displayScale, h: mediaSize.h * displayScale }
    : { w: 0, h: 0 };

  // How a drag paints fog: the Fog tool's choice; Shift from another tool is
  // always the brush. In Rooms nothing is painted: FogRoomsLayer takes the mouse.
  const fogDraw: FogShape = tool === 'fog' ? fogShape : 'brush';
  const paintsEffects = tool === 'effect' && !shiftHeld;
  const canPaint = fogDraw !== 'rooms' && (tool === 'fog' || tool === 'effect' || shiftHeld);
  // The Walls tool takes the mouse, and can draw on a map without any walls yet
  const editingWalls = tool === 'walls' && !shiftHeld && !calibrationPoints;
  const wallEditorShown = props.wallsTool && !calibrationPoints;
  const scene = props.scene ?? (wallEditorShown ? EMPTY_SCENE : null);
  // Doors open and close with a click in the View tool (no ping in use) and in Walls
  const doorsClickable =
    editingWalls || (tool === 'view' && !props.pingTool && !shiftHeld && !calibrationPoints);
  const drawsShape = canPaint && (fogDraw === 'lasso' || fogDraw === 'rect') ? fogDraw : null;
  const brushShown = canPaint && !drawsShape;
  const shapes = useFogShapeDrag(fog.fillOutline, grid, displayScale);

  // The same object until the map is turned or mirrored, so memoized layers skip renders
  const orientation = useMemo(
    () => ({ rotation, mirrorHorizontal, mirrorVertical }),
    [rotation, mirrorHorizontal, mirrorVertical],
  );

  /** Client coordinates → map natural pixels, undoing rotation and mirroring. */
  const toMapPoint = useCallback(
    (clientX: number, clientY: number): Point | null => {
      const surface = surfaceRef.current;
      if (!surface || !mediaSize) return null;
      const rect = surface.getBoundingClientRect();
      const width = rotation % 180 === 0 ? rect.width : rect.height;
      const height = rotation % 180 === 0 ? rect.height : rect.width;
      const at = screenToMapDirection(
        { x: clientX - rect.left - rect.width / 2, y: clientY - rect.top - rect.height / 2 },
        { rotation, mirrorHorizontal, mirrorVertical },
      );
      return {
        x: (at.x + width / 2) * (mediaSize.w / width),
        y: (at.y + height / 2) * (mediaSize.h / height),
      };
    },
    [mediaSize, rotation, mirrorHorizontal, mirrorVertical],
  );

  /** Map natural pixels → position on the surface (CSS px), applying mirroring then rotation. */
  const mapToSurface = (point: Point): Point => {
    if (!mediaSize) return { x: 0, y: 0 };
    const oriented = mapToOriented(point, mediaSize, { rotation, mirrorHorizontal, mirrorVertical });
    return { x: oriented.x * displayScale, y: oriented.y * displayScale };
  };
  /** Keep a zoomed map covering the stage: it can be panned edge to edge, no further. */
  const clampView = (next: ViewZoom): ViewZoom => {
    if (!oriented || next.zoom <= 1) return FIT_VIEW;
    const limitX = Math.max(0, (oriented.w * fitScale * next.zoom - available.w) / 2);
    const limitY = Math.max(0, (oriented.h * fitScale * next.zoom - available.h) / 2);
    return {
      zoom: next.zoom,
      x: Math.max(-limitX, Math.min(limitX, next.x)),
      y: Math.max(-limitY, Math.min(limitY, next.y)),
    };
  };
  const shownView = clampView(view);

  const geometry = useRef({ mapToSurface, toMapPoint, displayScale, clampView });
  geometry.current = { mapToSurface, toMapPoint, displayScale, clampView };

  // ─── Brush cursor (moved directly, without re-rendering) ──────────────────

  const moveCursor = (clientX: number, clientY: number) => {
    const cursor = cursorRef.current;
    const surface = surfaceRef.current;
    if (!cursor || !surface) return;
    const rect = surface.getBoundingClientRect();
    cursor.style.transform = `translate(${clientX - rect.left}px, ${clientY - rect.top}px)`;
    cursor.style.visibility = 'visible';
  };
  const hideCursor = () => {
    if (cursorRef.current) cursorRef.current.style.visibility = 'hidden';
  };
  // Where the pointer last was over the map, so pressing Shift shows the brush
  // straight away instead of on the next move
  const lastPointerRef = useRef<Point | null>(null);
  useEffect(() => {
    const last = lastPointerRef.current;
    if (brushShown && last) moveCursor(last.x, last.y);
    else hideCursor();
  }, [brushShown]);

  // ─── Painting ──────────────────────────────────────────────────────────────

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!canPaint || (event.button !== 0 && event.button !== 2)) return;
    const point = toMapPoint(event.clientX, event.clientY);
    if (!point) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const mode = event.button === 0 ? 'reveal' : 'cover';
    if (paintsEffects) effects.beginStroke(event.button === 0 ? effectKind : null, point, brushSize);
    else if (drawsShape) shapes.begin(drawsShape, mode, point, ctrlHeld(event));
    else fog.beginStroke(mode, point, brushSize);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (brushShown) moveCursor(event.clientX, event.clientY);
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const point = toMapPoint(event.clientX, event.clientY);
    if (!point) return;
    if (shapes.move(point, ctrlHeld(event))) return;
    fog.continueStroke(point);
    effects.continueStroke(point);
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    // A cancelled drag (the window lost the mouse) fills no shape
    const point = event.type === 'pointercancel' ? null : toMapPoint(event.clientX, event.clientY);
    shapes.end(point, ctrlHeld(event));
    fog.endStroke();
    effects.endStroke();
  };

  // ─── GM view zoom ──────────────────────────────────────────────────────────

  /** Zoom by `factor`, keeping the point at (fromCenterX, fromCenterY) — screen px from the stage centre — in place. */
  const zoomViewAt = (fromCenterX: number, fromCenterY: number, factor: number) =>
    setView((previous) => {
      const { clampView: clamp } = geometry.current;
      const start = clamp(previous);
      const zoom = Math.max(1, Math.min(MAX_VIEW_ZOOM, start.zoom * factor));
      const grow = zoom / start.zoom;
      return clamp({
        zoom,
        x: fromCenterX - (fromCenterX - start.x) * grow,
        y: fromCenterY - (fromCenterY - start.y) * grow,
      });
    });
  props.viewControls.current = {
    zoomBy: (factor) => zoomViewAt(0, 0, factor),
    fit: () => setView(FIT_VIEW),
    media: () => imageRef.current ?? videoRef.current,
    placeInView: (preferred) => {
      const container = containerRef.current;
      const surface = surfaceRef.current;
      // Fitted, the whole map is in view
      if (!container || !surface || shownView.zoom <= 1) return preferred;
      const stage = container.getBoundingClientRect();
      const origin = surface.getBoundingClientRect();
      const at = mapToSurface(preferred);
      const x = origin.left + at.x;
      const y = origin.top + at.y;
      // Well inside, not just at the edge, so all of a new shape can be seen
      const marginX = stage.width * 0.15;
      const marginY = stage.height * 0.15;
      const seen =
        x >= stage.left + marginX &&
        x <= stage.right - marginX &&
        y >= stage.top + marginY &&
        y <= stage.bottom - marginY;
      return seen
        ? preferred
        : (toMapPoint(stage.left + stage.width / 2, stage.top + stage.height / 2) ?? preferred);
    },
    displayScale,
  };

  /**
   * Whether a point on screen is inside the player frame. From the latest
   * props, so the wheel listener, registered once, can ask too.
   */
  const overFrame = (clientX: number, clientY: number) => {
    const { pan: framePan, viewportSize: viewport, zoom: playerZoom } = latest.current;
    const surface = surfaceRef.current;
    if (!framePan || !viewport || !surface) return false;
    const { displayScale: scale } = geometry.current;
    const rect = surface.getBoundingClientRect();
    const x = (clientX - rect.left) / scale - framePan.x;
    const y = (clientY - rect.top) / scale - framePan.y;
    return x >= 0 && y >= 0 && x <= viewport.w / playerZoom && y <= viewport.h / playerZoom;
  };

  // ─── Wheel: zoom, area, brush and player view (native, so preventDefault works)

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onWheel = (event: WheelEvent) => {
      const current = latest.current;
      if (!current.mediaUrl) return;
      const surface = surfaceRef.current;
      /** The GM view, keeping the spot under the pointer */
      const zoomGmView = () => {
        event.preventDefault();
        const rect = container.getBoundingClientRect();
        hideCursor(); // it would sit off the pointer until the next move
        zoomViewAt(
          event.clientX - rect.left - rect.width / 2,
          event.clientY - rect.top - rect.height / 2,
          Math.exp(-wheelPixels(event) * 0.002),
        );
      };
      /** View tool, pointer over the player frame: the player view zoom, unless it is locked */
      const zoomPlayerViewOverFrame = () => {
        if (current.tool !== 'view' || !overFrame(event.clientX, event.clientY)) return false;
        event.preventDefault();
        if (!current.zoomLocked) current.onZoomWheel(Math.exp(-wheelPixels(event) * 0.001));
        return true;
      };
      // Ctrl or Cmd + wheel zooms the GM view in any tool. A touchpad pinch
      // arrives as Ctrl + wheel. Swapped, over the frame it zooms the player view.
      if (ctrlHeld(event)) {
        if (!(current.wheelZoomsView && zoomPlayerViewOverFrame())) zoomGmView();
        return;
      }
      /** Whole notches so far; trackpads send many small deltas */
      const notchesFrom = (remainder: React.RefObject<number>) => {
        const total = remainder.current - wheelPixels(event);
        const notches = Math.trunc(total / WHEEL_NOTCH);
        remainder.current = total - notches * WHEEL_NOTCH;
        return notches;
      };
      // Alt + wheel, like Alt + drag, works on the player view: its zoom in
      // 1% steps, anywhere over the map and in any tool, unless it is locked
      if (event.altKey) {
        event.preventDefault();
        if (current.zoomLocked) return;
        const notches = notchesFrom(playerWheelRef);
        if (notches !== 0) current.onZoomPercentStep(notches);
        return;
      }
      // The wheel over the selected area resizes it
      const selected = current.areasInteractive
        ? current.areas.find((area) => area.id === current.selectedAreaId)
        : undefined;
      if (selected && current.grid && surface) {
        const { toMapPoint: toMap, displayScale: scale } = geometry.current;
        const pointer = toMap(event.clientX, event.clientY);
        const [disc] = toDrawnAreas([selected], current.grid);
        if (pointer && areaContains(disc, pointer, MIN_WHEEL_TARGET / scale)) {
          event.preventDefault();
          const notches = notchesFrom(wheelRemainderRef);
          if (notches !== 0) current.onResizeArea(selected.id, notches);
          return;
        }
      }
      // The Markers tool: the selected marker, wherever the pointer is; else
      // the marker under the pointer; else the next one
      if (current.tool === 'markers' && !current.shiftHeld && !event.shiftKey && surface) {
        event.preventDefault();
        const notches = notchesFrom(brushWheelRef);
        if (notches === 0) return;
        const { toMapPoint: toMap, displayScale: scale } = geometry.current;
        const pointer = toMap(event.clientX, event.clientY);
        const under = pointer && markerAt(current.markers, pointer, 2 / scale, markerMinRadius(scale));
        const target = current.selectedMarkerId ?? under?.id;
        if (target) current.markerEdits.resize(target, notches);
        else current.markerEdits.stepSize(notches);
        return;
      }
      // The Tokens tool sizes nothing with the wheel: it zooms the GM view
      if (current.tool === 'tokens' && !current.shiftHeld && !event.shiftKey) {
        zoomGmView();
        return;
      }
      // Painting tools (or Shift, which paints fog from any tool): brush size.
      // Shift turns vertical scrolling horizontal in Chromium; wheelPixels reads both axes.
      // (Not the Walls tool, where Shift keeps a wall to 45°: the brush isn't there)
      const shiftPaints = (event.shiftKey || current.shiftHeld) && current.tool !== 'walls';
      if (current.tool === 'fog' || current.tool === 'effect' || shiftPaints) {
        event.preventDefault();
        const notches = notchesFrom(brushWheelRef);
        for (let i = 0; i < Math.abs(notches); i++) current.onBrushResize(notches > 0 ? 1 : -1);
        return;
      }
      // Swapped: the GM view, anywhere the wheel has nothing to resize
      if (current.wheelZoomsView) {
        zoomGmView();
        return;
      }
      // View tool, pointer over the player frame: the player view zoom. Not in
      // the Spells tool, where a wheel that just misses a shape would zoom it.
      zoomPlayerViewOverFrame();
    };
    container.addEventListener('wheel', onWheel, { passive: false });
    return () => container.removeEventListener('wheel', onWheel);
  }, []);

  // ─── GM view: middle- or right-button drag pans a zoomed map; Alt + drag the frame

  /**
   * Where the player frame goes when dragged from `startPan`, the mouse
   * having moved from `start`. With Ctrl (Cmd) held its corner keeps to the
   * corners of the map's grid squares; on a map without a grid, Ctrl
   * changes nothing.
   */
  const draggedPan = (start: Point, startPan: MapPan, event: React.PointerEvent): MapPan => {
    const next = {
      x: startPan.x + (event.clientX - start.x) / displayScale,
      y: startPan.y + (event.clientY - start.y) / displayScale,
    };
    const snapped =
      grid && mediaSize && ctrlHeld(event)
        ? snapPanToGrid(next, grid, mediaSize, { rotation, mirrorHorizontal, mirrorVertical })
        : next;
    return props.constrainPan(snapped);
  };

  /**
   * Runs in the capture phase, so a pan never also paints or drags the frame.
   * Alt + drag also moves the player frame from any tool. Alt is read from the
   * press itself as well as the key: Windows doesn't always deliver the Alt
   * keydown before the press.
   *
   * A right press where the right button doesn't paint goes on to the tool
   * under it, which acts when the button comes up unmoved; once the mouse
   * moves, the stage takes the mouse and pans.
   */
  const handleViewPointerDown = (event: React.PointerEvent<HTMLElement>) => {
    // Working on the map takes the keys from whatever was used last. In the
    // library, Delete would remove the entry last clicked there; a list or
    // number field would keep every shortcut for itself. The paint layers
    // cancel the press, so the browser doesn't do this itself
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && !focused.contains(event.target as Node)) focused.blur();
    const alt = event.button === 0 && (altHeld || event.altKey);
    rightPressRef.current = null;
    const onControl = event.target instanceof Element && !!event.target.closest('button, input');
    // A ping tool takes the left button, frame and spell areas included
    if (event.button === 0 && props.pingTool && tool === 'view' && !alt && !shiftHeld && !event.shiftKey) {
      const at = onControl || calibrationPoints ? null : pingPoint(event);
      if (at) {
        event.preventDefault();
        event.stopPropagation();
        if (props.pingTool === 'circle') {
          props.onPing(at);
          const id = ++pingIdRef.current;
          setPings((list) => [...list.slice(1 - MAX_PINGS), { id, at, color: props.pingColor }]);
        } else {
          event.currentTarget.setPointerCapture(event.pointerId);
          pingDotRef.current = event.pointerId;
          trailRef.current?.move(at, props.pingColor);
          props.onPingDot(at);
        }
        return;
      }
    }
    if (event.button === 2 && shownView.zoom > 1 && !canPaint && !event.shiftKey && !onControl) {
      rightPressRef.current = {
        start: { x: event.clientX, y: event.clientY },
        startView: shownView,
        pointerId: event.pointerId,
      };
      return;
    }
    if (event.button === 1 && shownView.zoom > 1) {
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.setPointerCapture(event.pointerId);
      viewDragRef.current = {
        start: { x: event.clientX, y: event.clientY },
        startView: shownView,
        pointerId: event.pointerId,
      };
      return;
    }
    // Alt + drag on the frame moves it, whatever the tool; an area's own
    // handles still drag the area
    if (!alt || !overFrame(event.clientX, event.clientY)) return;
    if (event.target instanceof Element && event.target.closest('button')) return;
    event.stopPropagation();
    startFrameDrag(event);
  };

  const handleViewPointerMove = (event: React.PointerEvent<HTMLElement>) => {
    if (pingDotRef.current === event.pointerId) {
      const at = pingPoint(event, true);
      if (at) {
        trailRef.current?.move(at, props.pingColor);
        props.onPingDot(at);
      }
      return;
    }
    const frameDrag = frameDragRef.current;
    if (frameDrag?.pointerId === event.pointerId) {
      props.onPanChange(draggedPan(frameDrag.start, frameDrag.startPan, event));
      return;
    }
    const press = rightPressRef.current;
    if (press?.pointerId === event.pointerId) {
      // The button came up where the stage never saw it
      if ((event.buttons & 2) === 0) rightPressRef.current = null;
      else if (slipped(press.start, { x: event.clientX, y: event.clientY })) {
        rightPressRef.current = null;
        viewDragRef.current = press;
        // From the tool under it too, which then drops its right-click
        event.currentTarget.setPointerCapture(event.pointerId);
      }
    }
    const drag = viewDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    setView(
      clampView({
        zoom: drag.startView.zoom,
        x: drag.startView.x + event.clientX - drag.start.x,
        y: drag.startView.y + event.clientY - drag.start.y,
      }),
    );
  };

  const endViewDrag = (event: React.PointerEvent<HTMLElement>) => {
    if (pingDotRef.current === event.pointerId) {
      pingDotRef.current = null;
      trailRef.current?.lift();
      props.onPingDot(null);
    }
    if (viewDragRef.current?.pointerId === event.pointerId) viewDragRef.current = null;
    if (rightPressRef.current?.pointerId === event.pointerId) rightPressRef.current = null;
    if (frameDragRef.current?.pointerId === event.pointerId) {
      frameDragRef.current = null;
      props.onFrameDrag(false);
    }
  };

  // ─── Ping tools ────────────────────────────────────────────────────────────

  /** The map point under the pointer; null off the map, unless `clamped` to its edge (the dot, once moving) */
  function pingPoint(event: React.PointerEvent, clamped = false): Point | null {
    const at = toMapPoint(event.clientX, event.clientY);
    if (!at || !mediaSize) return null;
    const inside = at.x >= 0 && at.y >= 0 && at.x <= mediaSize.w && at.y <= mediaSize.h;
    if (inside) return at;
    return clamped ? { x: clamp(at.x, 0, mediaSize.w), y: clamp(at.y, 0, mediaSize.h) } : null;
  }

  // The dot's trail, drawn over the whole stage in its own pixels
  useEffect(() => {
    const canvas = trailCanvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const trail = new PingTrail(
      canvas,
      (point) => {
        const surface = surfaceRef.current;
        if (!surface) return point;
        const at = geometry.current.mapToSurface(point);
        const from = surface.getBoundingClientRect();
        const to = container.getBoundingClientRect();
        return { x: at.x + from.left - to.left, y: at.y + from.top - to.top };
      },
      () => ({ radius: 6, width: 4 }),
    );
    trailRef.current = trail;
    return () => {
      trail.dispose();
      trailRef.current = null;
    };
  }, []);
  // Follows the map while the GM view zooms or pans; nothing when there is no dot
  useEffect(() => trailRef.current?.redraw());

  // ─── Player frame dragging ────────────────────────────────────────────────

  const frameDraggable = tool === 'view' && !shiftHeld && !props.pingTool;

  /**
   * A drag of the player frame: pressed on the frame in the View tool, or with
   * Alt from any tool. The element pressed keeps the pointer (the frame keeps
   * its move cursor); the stage's move and up handlers, which its events
   * bubble to, move the frame and end the drag.
   */
  function startFrameDrag(event: React.PointerEvent<HTMLElement>) {
    if (!pan) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    frameDragRef.current = {
      start: { x: event.clientX, y: event.clientY },
      startPan: pan,
      pointerId: event.pointerId,
    };
    props.onFrameDrag(true);
  }

  const handleFramePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button === 0) startFrameDrag(event);
  };

  // ─── Grid calibration: clicks pick the corners, or drag the grid ──────────

  const handleCalibrationPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const point = toMapPoint(event.clientX, event.clientY);
    if (!point) return;
    if (props.gridDrag) {
      event.currentTarget.setPointerCapture(event.pointerId);
      props.onGridDrag(point, true);
    } else props.onCalibrationPoint(point);
  };
  // Moves only while the button that took the pointer is held
  const handleCalibrationPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!props.gridDrag || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const point = toMapPoint(event.clientX, event.clientY);
    if (point) props.onGridDrag(point, false);
  };

  // ─── Render ────────────────────────────────────────────────────────────────

  const cursorDiameter = Math.max(4, brushSize * 2 * displayScale);
  // The same array while the templates are unchanged, so DrawnAreas skips the
  // renders that moving the player frame causes
  const discs = useMemo(() => toDrawnAreas(areas, grid), [areas, grid]);
  const previewCell = gridPreview ? gridPreview.cell * displayScale : 0;
  const gridPx = gridCell * displayScale;
  const frameRgb = FRAME_COLOR_STYLES[props.frameColor].rgb;
  const handleMediaLoad = (event: React.SyntheticEvent<HTMLImageElement | HTMLVideoElement>) => {
    const size = mediaSizeOf(event.currentTarget);
    if (size.w && size.h) props.onMediaLoad(size);
  };

  return (
    <main
      ref={containerRef}
      className={`relative flex min-h-0 flex-1 items-center justify-center overflow-hidden ${
        props.pingTool && tool === 'view' && mediaUrl ? 'cursor-crosshair' : ''
      }`}
      style={{ padding: STAGE_PADDING }}
      onPointerDownCapture={handleViewPointerDown}
      onPointerMove={handleViewPointerMove}
      onPointerUp={endViewDrag}
      onPointerCancel={endViewDrag}
      // No autoscroll on a middle click
      onMouseDown={(event) => event.button === 1 && event.preventDefault()}
    >
      {mediaUrl ? (
        <div
          ref={surfaceRef}
          className="relative shrink-0"
          style={{
            width: surfaceSize.w,
            height: surfaceSize.h,
            transform: shownView.zoom > 1 ? `translate(${shownView.x}px, ${shownView.y}px)` : undefined,
          }}
          onPointerMove={(event) => {
            lastPointerRef.current = { x: event.clientX, y: event.clientY };
          }}
          onPointerLeave={() => {
            lastPointerRef.current = null;
            hideCursor();
          }}
          onPointerDownCapture={(event) => {
            const target = event.target as HTMLElement;
            // Panning the view keeps the selection; only the left button drops it
            if (event.button !== 0) return;
            if (selectedAreaId && !target.closest('[data-area-control]')) props.onSelectArea(null);
          }}
          // A token picture dragged from the library: put down where it is dropped
          onDragOver={(event) => {
            if (!props.onTokenDrop || !event.dataTransfer.types.includes(TOKEN_DRAG_TYPE)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'copy';
          }}
          onDrop={(event) => {
            const pictureId = event.dataTransfer.getData(TOKEN_DRAG_TYPE);
            if (!props.onTokenDrop || !pictureId) return;
            event.preventDefault();
            const at = toMapPoint(event.clientX, event.clientY);
            if (at) props.onTokenDrop(pictureId, at);
          }}
        >
          <div
            className="absolute"
            style={{
              width: mediaDisplay.w,
              height: mediaDisplay.h,
              left: (surfaceSize.w - mediaDisplay.w) / 2,
              top: (surfaceSize.h - mediaDisplay.h) / 2,
              transform: `rotate(${rotation}deg) scaleX(${mirrorHorizontal ? -1 : 1}) scaleY(${mirrorVertical ? -1 : 1})`,
            }}
          >
            {mediaType === 'video' ? (
              <video
                key={mediaUrl}
                ref={setVideo}
                src={mediaUrl}
                crossOrigin="anonymous"
                muted
                playsInline
                preload="metadata"
                onLoadedData={handleMediaLoad}
                onError={props.onMediaError}
                className="block h-full w-full"
              />
            ) : (
              <img
                key={mediaUrl}
                ref={imageRef}
                src={mediaUrl}
                // So its pixels may be read back, to look for a printed grid (hooks/detectGrid.ts)
                crossOrigin="anonymous"
                alt=""
                draggable={false}
                onLoad={handleMediaLoad}
                onError={props.onMediaError}
                className="block h-full w-full"
              />
            )}
            {/* Draw order: map, effects, fog. Both effect canvases are 0×0 until used. */}
            <canvas
              ref={effects.canvasRef}
              width={0}
              height={0}
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full"
              style={{ opacity: props.effectOpacity }}
            />
            <canvas
              ref={effects.scratchRef}
              width={0}
              height={0}
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full"
              style={{ opacity: props.effectOpacity }}
            />
            <DrawnAreas
              discs={discs}
              media={mediaSize}
              squares={props.areaGrid}
              opacity={props.areaOpacity}
              squareOpacity={props.squareOpacity}
              squaresOnly={props.areaSquaresOnly}
            />
            {props.shownGrid && props.shownGrid.cell * displayScale > 1 && (
              <GridLines
                cell={props.shownGrid.cell * displayScale}
                {...gridStroke(props.gridStyle)}
                width={props.gridStyle.width}
                offsetX={props.shownGrid.offsetX * displayScale}
                offsetY={props.shownGrid.offsetY * displayScale}
                className="z-10"
                layer="grid"
              />
            )}
            {gridPreview && previewCell > 1 && (
              <GridLines
                cell={previewCell}
                stroke="rgb(95 208 224 / 0.8)"
                offsetX={gridPreview.offsetX * displayScale}
                offsetY={gridPreview.offsetY * displayScale}
                className="z-10"
              />
            )}
            <canvas
              ref={fog.canvasRef}
              aria-label="Fog of war"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              onContextMenu={(event) => event.preventDefault()}
              className={`absolute inset-0 h-full w-full opacity-80 ${
                drawsShape ? 'cursor-crosshair' : brushShown ? 'cursor-none' : 'cursor-default'
              }`}
            />
            {/* Over the fog, so the GM can work with them on fogged parts of the map; players see them under it */}
            {mediaSize && (
              <TokensLayer
                tokens={props.tokens}
                media={mediaSize}
                grid={grid}
                orientation={orientation}
                displayScale={displayScale}
                editable={tool === 'tokens' && !shiftHeld && !calibrationPoints}
                selectedId={props.selectedTokenId}
                snap={props.tokenSnap}
                hasPicture={props.hasTokenPicture}
                toMapPoint={toMapPoint}
                edits={props.tokenEdits}
                onDragMove={props.onTokenDragMove}
                onDragEnd={props.onTokenDragEnd}
              />
            )}
            {/* Over the fog, so the GM sees them on fogged parts of the map; players never do */}
            {mediaSize && (
              <MarkersLayer
                markers={props.markers}
                media={mediaSize}
                grid={grid}
                orientation={orientation}
                displayScale={displayScale}
                editable={tool === 'markers' && !shiftHeld && !calibrationPoints}
                selectedId={props.selectedMarkerId}
                color={props.markerColor}
                radius={props.markerRadius}
                fillOpacity={props.markerOpacity}
                toMapPoint={toMapPoint}
                edits={props.markerEdits}
              />
            )}
            {/* Walls and doors: over the fog and markers, for the GM only */}
            {mediaSize && scene && <SceneLines scene={scene} media={mediaSize} />}
            {mediaSize && scene && wallEditorShown && (
              <WallEditor
                active={editingWalls}
                // A chain half drawn goes with the mode it was drawn in
                key={props.wallMode}
                scene={scene}
                media={mediaSize}
                grid={grid}
                displayScale={displayScale}
                mode={props.wallMode}
                selected={props.sceneSelected}
                lightStyle={props.lightStyle}
                pixelsPerFoot={pixelsPerFoot(grid, mediaSize)}
                toMapPoint={toMapPoint}
                edits={props.sceneEdits}
              />
            )}
            {/* A lasso or rectangle while it is drawn; a lasso's closing edge is implied */}
            {mediaSize && drawsShape && (
              <svg
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
                viewBox={`0 0 ${mediaSize.w} ${mediaSize.h}`}
                preserveAspectRatio="none"
              >
                <polygon
                  ref={shapes.previewRef}
                  className="fill-accent/15 stroke-accent data-[mode=cover]:fill-ground/40"
                  strokeWidth={2}
                  strokeDasharray="6 4"
                  vectorEffect="non-scaling-stroke"
                  strokeLinejoin="round"
                />
              </svg>
            )}
          </div>

          {/* The rooms: outlined in the Fog tool, changed in its Rooms; players never see them */}
          {tool === 'fog' && mediaSize && (
            <FogRoomsLayer
              rooms={rooms}
              media={mediaSize}
              grid={grid}
              orientation={{ rotation, mirrorHorizontal, mirrorVertical }}
              displayScale={displayScale}
              editable={fogShape === 'rooms'}
              toMapPoint={toMapPoint}
              mapToSurface={mapToSurface}
              maskRef={fog.canvasRef}
              subscribeMask={fog.subscribe}
              edits={props.roomEdits}
              onFill={(room, mode) => fog.fillOutline(rectCorners(room), mode)}
            />
          )}

          {mediaSize && scene && doorsClickable && (
            <DoorHandles
              doors={scene.doors}
              media={mediaSize}
              orientation={orientation}
              displayScale={displayScale}
              onToggle={props.sceneEdits.toggleDoor}
              onRemove={editingWalls ? props.sceneEdits.removeDoor : undefined}
            />
          )}

          {pan && viewportSize && (
            <div
              aria-label="Player view"
              className={`absolute z-10 ${frameDraggable ? 'cursor-move' : 'pointer-events-none'}`}
              style={{
                left: pan.x * displayScale,
                top: pan.y * displayScale,
                width: (viewportSize.w / zoom) * displayScale,
                height: (viewportSize.h / zoom) * displayScale,
                borderWidth: FRAME_BORDER_PX,
                borderColor: `rgb(${frameRgb})`,
                backgroundColor: `rgb(${frameRgb} / 0.1)`,
              }}
              onPointerDown={handleFramePointerDown}
            >
              {/* Inside the border, so moved back by its width: the lines start at
                  the frame's outer corner, the player screen's edge */}
              {gridPx > 2 && (
                <GridLines
                  cell={gridPx}
                  stroke={`rgb(${frameRgb} / 0.35)`}
                  offsetX={-FRAME_BORDER_PX}
                  offsetY={-FRAME_BORDER_PX}
                />
              )}
              {/* A locked zoom shows as a padlock, like a locked layer in an image editor */}
              {props.zoomLocked && (
                <span
                  aria-label="Zoom locked"
                  className="pointer-events-none absolute right-1 top-1 flex items-center rounded-sm border bg-ground/85 p-1 text-ink"
                  style={{ borderColor: `rgb(${frameRgb})` }}
                >
                  <Lock className="h-3 w-3" aria-hidden="true" />
                </span>
              )}
            </div>
          )}

          {areasInteractive && grid && (
            <AreaHandles
              areas={areas}
              discs={discs}
              grid={grid}
              selectedId={selectedAreaId}
              displayScale={displayScale}
              toMapPoint={toMapPoint}
              mapToSurface={mapToSurface}
              // A drag starts the wheel's notch count afresh
              onDragStart={() => (wheelRemainderRef.current = 0)}
              onSelect={props.onSelectArea}
              onDrag={props.onAreaDrag}
              onMove={props.onMoveArea}
              onAim={props.onAimArea}
              onSetSize={props.onSetAreaSize}
              onSetWidth={props.onSetAreaWidth}
              onRecolor={props.onRecolorArea}
              onDuplicate={props.onDuplicateArea}
              onDelete={props.onDeleteArea}
            />
          )}

          {tool === 'measure' && grid && !calibrationPoints && (
            <MeasureLayer
              key={mediaUrl}
              passThrough={shiftHeld}
              grid={grid}
              rule={diagonalRule}
              toMapPoint={toMapPoint}
              mapToSurface={mapToSurface}
              onChange={props.onRulerChange}
            />
          )}

          {calibrationPoints && (
            <div
              aria-label="Grid calibration"
              className={`absolute inset-0 z-40 ${props.gridDrag ? 'cursor-move' : 'cursor-crosshair'}`}
              onPointerDown={handleCalibrationPointerDown}
              onPointerMove={handleCalibrationPointerMove}
            >
              {calibrationPoints.map((point, index) => {
                const at = mapToSurface(point);
                return (
                  <span
                    key={index}
                    aria-hidden="true"
                    className="pointer-events-none absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-ground bg-accent"
                    style={{ left: at.x, top: at.y }}
                  />
                );
              })}
            </div>
          )}

          {pings.map((ping) => {
            const at = mapToSurface(ping.at);
            return (
              <span
                key={ping.id}
                aria-hidden="true"
                data-ping=""
                className="map-ping z-30"
                style={{ left: at.x, top: at.y, borderColor: `rgb(${PING_COLOR_STYLES[ping.color].rgb})` }}
                onAnimationEnd={() => setPings((list) => list.filter((other) => other.id !== ping.id))}
              />
            );
          })}

          <div
            ref={cursorRef}
            aria-hidden="true"
            className="pointer-events-none absolute left-0 top-0 z-20 rounded-full border-2 border-accent"
            style={{
              borderColor: paintsEffects ? EFFECT_STYLES[effectKind].color : undefined,
              visibility: 'hidden',
              width: cursorDiameter,
              height: cursorDiameter,
              marginLeft: -cursorDiameter / 2,
              marginTop: -cursorDiameter / 2,
            }}
          />
        </div>
      ) : (
        <div className="max-w-xs text-center">
          <p className="text-lg font-medium text-ink">No map loaded</p>
          <p className="mt-2 text-[13px] leading-relaxed text-muted">
            Add maps in the library, or drop image and WebM files onto it. Double-click a map to load it.
          </p>
        </div>
      )}
      {/* The ping dot's trail; 0 × 0 while there is none */}
      <canvas
        ref={trailCanvasRef}
        aria-hidden="true"
        data-ping-trail=""
        width={0}
        height={0}
        className="pointer-events-none absolute inset-0 z-40 h-full w-full"
      />
      {/* The GM view's zoom, always shown while a map is loaded; zoomed in, a click fits the map again */}
      {mediaUrl && (
        <button
          type="button"
          title={keyLabel(
            `GM view only; players are unaffected. ${props.wheelZoomsView ? 'The mouse wheel' : 'Ctrl + mouse wheel'} zooms, middle-drag pans (right-drag too, where the right button doesn’t paint).${shownView.zoom > 1 ? ' Click to fit the map.' : ''}`,
          )}
          onClick={() => setView(FIT_VIEW)}
          className="absolute bottom-3 right-3 z-50 rounded-sm border border-line bg-panel/90 px-2 py-1 text-[12px] tabular-nums text-ink hover:bg-raised"
        >
          GM view {Math.round(shownView.zoom * 100)}%{shownView.zoom > 1 && ' · Fit'}
        </button>
      )}
    </main>
  );
}

/**
 * Square grid lines, `cell` screen px apart, the first at (offsetX, offsetY),
 * `width` screen px wide. An SVG pattern rather than a CSS gradient: Chromium
 * samples a gradient's colours at a limited resolution, so a 1px line in a
 * square hundreds of pixels wide (a GM view zoomed far in) falls between
 * samples and vanishes. A blend mode (the grid's Invert) blends the lines
 * with the map under them.
 */
function GridLines({
  cell,
  stroke,
  blend,
  width = 1,
  offsetX = 0,
  offsetY = 0,
  className = '',
  layer,
}: {
  cell: number;
  stroke: string;
  blend?: 'difference';
  width?: number;
  offsetX?: number;
  offsetY?: number;
  className?: string;
  /** Names the layer (data-layer), for tests */
  layer?: string;
}) {
  // useId's colons would need escaping inside url()
  const id = `grid-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <svg
      aria-hidden="true"
      data-layer={layer}
      className={`pointer-events-none absolute inset-0 h-full w-full ${className}`}
      style={blend && { mixBlendMode: blend }}
    >
      <defs>
        <pattern id={id} patternUnits="userSpaceOnUse" x={offsetX} y={offsetY} width={cell} height={cell}>
          <path
            d={gridTilePath(cell, width)}
            stroke={stroke}
            strokeWidth={width}
            shapeRendering="crispEdges"
          />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill={`url(#${id})`} />
    </svg>
  );
}
