// The player screen: shows the framed part of the map with solid black fog,
// plus handouts, blackout, the slideshow and the kill screen. Everything is
// driven from the GM window over IPC; this window only reports its size back.
//
// Its two buttons (full screen, close handout) fade out when the mouse is idle,
// so players see nothing but the map. A double-click anywhere else also
// toggles full screen.
//
// A change of map on screen, and letting go of Hold, fade through black: the
// old map fades out, and the new one fades in once it has loaded. What
// arrives while the old map fades out (the new map, its framing, fog and
// effects) is kept and shown once it is black, so nothing of the new map is
// ever drawn over the old one. Only one map is held at a time.

import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Maximize2, Minimize2, X } from 'lucide-react';
import type {
  EffectSnapshot,
  FogSnapshot,
  LoadingHint,
  MapState,
  GridStyle,
  PlayerGrid,
  PlayerLighting,
  Point,
  RulerState,
  Slideshow,
  TextScreen,
  TokenDrag,
} from '../types/map';
import { mediaUrlOf } from '../lib/media';
import { drawSnapshot, fillMask, fogMaskSize, loadImage } from '../lib/fog';
import { showLayer } from '../lib/effects';
import { DEFAULT_SETTINGS } from '../lib/settings';
import { gridStroke, gridTilePath } from '../lib/grid';
import { CheckSquares } from './SquareCheck';
import { DrawnAreas } from './DrawnAreas';
import { TokenShapes } from './TokensLayer';
import { RulerGraphic } from './MeasureLayer';
import { clamp, mapToOriented, wheelPixels, type Size } from '../lib/geometry';
import { keyLabel } from '../lib/platform';
import { releaseVideo } from '../lib/video';
import { slideshowPictureUrl } from '../lib/slideshow';
import { PING_COLOR_STYLES, PingTrail, type PingMark } from '../lib/ping';
import { DEFAULT_BRIGHTNESS, DEFAULT_TIME_OF_DAY, lightColor } from '../lib/timeOfDay';
import { drawLighting, lightingCanvasSize } from '../lib/lighting';
import { screenTextSize } from '../lib/textScreen';
import { useKeepAwake } from '../hooks/useKeepAwake';

const PLAYER_FOG_COLOR = '#000000';
// The fog and the darkness hide things from players, so their canvases are kept
// in ordinary memory: a graphics driver that restarts empties the ones it holds,
// which would show the bare map. The first getContext of a canvas decides.
const IN_MEMORY: CanvasRenderingContext2DSettings = { willReadFrequently: true };
const MIN_HANDOUT_ZOOM = 0.1;
const MAX_HANDOUT_ZOOM = 5;
const CONTROLS_IDLE_MS = 2000;

/** Width of the dot on each spell area's point of origin, in screen pixels */
const ORIGIN_DOT_PX = 12;
/** Circle pings drawn at once; a new one past this drops the oldest */
const MAX_PINGS = 4;

/** How long the old map takes to fade to black, and the new one to fade in; as .map-fade-* in index.css */
const MAP_FADE_MS = 400;

/** Fading through black: the old map fading out, black while the new one loads, the new one fading in. */
type MapFade = 'out' | 'black' | 'in';

const INITIAL_STATE: MapState = {
  mediaUrl: null,
  mediaType: 'image',
  zoom: 1,
  rotation: 0,
  mirrorHorizontal: false,
  mirrorVertical: false,
  handoutUrl: null,
  handoutRotation: 0,
  squareCheck: null,
  blackout: false,
  textScreen: null,
  slideshow: null,
  hint: null,
  areas: [],
  tokens: [],
  tokensShare: false,
  grid: null,
  areaGrid: null,
  areaSquaresOnly: false,
  gridStyle: {
    color: DEFAULT_SETTINGS.gridColor,
    opacity: DEFAULT_SETTINGS.gridOpacity,
    width: DEFAULT_SETTINGS.gridWidth,
  },
  effectOpacity: DEFAULT_SETTINGS.effectOpacity,
  areaOpacity: DEFAULT_SETTINGS.areaOpacity,
  squareOpacity: DEFAULT_SETTINGS.squareOpacity,
  timeOfDay: DEFAULT_TIME_OF_DAY,
  brightness: DEFAULT_BRIGHTNESS,
};

export function PlayerScreen() {
  useKeepAwake();
  const [state, setState] = useState<MapState>(INITIAL_STATE);
  const [pan, setPan] = useState<{ x: number; y: number } | null>(null);
  const [mediaSize, setMediaSize] = useState<Size | null>(null);
  const [isFullScreen, setIsFullScreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  // The GM's ruler, when they show it to players (map pixels)
  const [ruler, setRuler] = useState<RulerState | null>(null);
  // A token the GM is dragging, where it is now (Settings → Show tokens moving
  // as you drag them); the next state, with the token where it was dropped, ends it
  const [tokenDrag, setTokenDrag] = useState<TokenDrag | null>(null);
  // The GM's circle pings (map pixels), each removed when its animation ends
  const [pings, setPings] = useState<(PingMark & { id: number })[]>([]);
  const pingIdRef = useRef(0);
  // The GM's ping dot and its trail, drawn only while it moves or fades
  const trailCanvasRef = useRef<HTMLCanvasElement>(null);
  const trailRef = useRef<PingTrail | null>(null);
  // For the trail, which draws outside renders: map pixels → this window's,
  // and whether the map is shown to draw on
  const toScreenRef = useRef<(point: Point) => Point>((point) => point);
  const mapShownRef = useRef(false);

  const mainRef = useRef<HTMLElement>(null);
  const fogCanvasRef = useRef<HTMLCanvasElement>(null);
  const mediaSizeRef = useRef<Size | null>(null);
  // The latest snapshot, for whichever map it names: it is drawn only on that
  // one (latestFor). Kept, not consumed, so it can be applied again when this
  // window's copy of the map finishes loading: the snapshot often arrives
  // first, and in a window just opened even before the map's name.
  const latestFogRef = useRef<FogSnapshot | null>(null);
  const currentMediaUrlRef = useRef<string | null>(null);
  // Snapshots decode asynchronously. Each gets a sequence number so a stale one
  // that finishes late is ignored.
  const snapshotSeqRef = useRef(0);
  // Painted effects: the latest layer, kept in the same way
  const effectsCanvasRef = useRef<HTMLCanvasElement>(null);
  const latestEffectsRef = useRef<EffectSnapshot | null>(null);
  const effectsSeqRef = useRef(0);
  // Lighting: the latest the GM window sent (for whichever map it names), and
  // the one drawn over the map on screen
  const latestLightingRef = useRef<PlayerLighting | null>(null);
  const [shownLighting, setShownLighting] = useState<PlayerLighting | null>(null);
  const lightingCanvasRef = useRef<HTMLCanvasElement>(null);
  // The text screen shown, and the one fading out after the GM hid it
  const textScreenRef = useRef<TextScreen | null>(null);
  const [leavingTextScreen, setLeavingTextScreen] = useState<TextScreen | null>(null);
  const endTextScreen = useCallback(() => setLeavingTextScreen(null), []);
  // The map rendered, which during a fade-out is still the old one, while
  // currentMediaUrlRef already names the one coming
  const shownMediaUrlRef = useRef<string | null>(null);
  // Counts the maps rendered, as their key: one left and come back to before
  // it was rendered must load again too, or it would stay hidden
  const [mapCount, setMapCount] = useState(0);

  // ─── Fading through black ─────────────────────────────────────────────────

  const [fade, setFade] = useState<MapFade | null>(null);
  // For handlers registered once and for async work, which read it after an await
  const fadeRef = useRef<MapFade | null>(null);
  const fadeTimerRef = useRef<number | null>(null);
  // What arrived for the screen while the old map fades out
  const pendingRef = useRef<{ state: MapState | null; pan: Point | null }>({ state: null, pan: null });
  /** While the old map fades out, nothing new is drawn: it waits in pendingRef and the latest refs. */
  const fadingOut = () => fadeRef.current === 'out';

  const changeFade = (next: MapFade | null, endAfterMs?: number) => {
    if (fadeTimerRef.current !== null) window.clearTimeout(fadeTimerRef.current);
    fadeTimerRef.current = null;
    fadeRef.current = next;
    setFade(next);
    // On a timer rather than animationend, which a hidden window may never fire
    if (endAfterMs !== undefined) {
      fadeTimerRef.current = window.setTimeout(() => {
        fadeTimerRef.current = null;
        if (fadeRef.current === 'out') finishFadeOut();
        else changeFade(null);
      }, endAfterMs);
    }
  };
  useEffect(
    () => () => {
      if (fadeTimerRef.current !== null) window.clearTimeout(fadeTimerRef.current);
    },
    [],
  );

  /** Fade the map on screen to black; what arrives meanwhile shows once it is black. */
  const startFadeOut = () => {
    pendingRef.current = { state: null, pan: null };
    // Pings and the ping dot stop at once
    mapShownRef.current = false;
    trailRef.current?.clear();
    changeFade('out', MAP_FADE_MS);
  };

  const startFadeIn = () => changeFade('in', MAP_FADE_MS);

  /** Black: show what arrived meanwhile. A new map fades in once loaded; the same one at once. */
  const finishFadeOut = () => {
    const { state: next, pan: nextPan } = pendingRef.current;
    pendingRef.current = { state: null, pan: null };
    const changed = !!next?.mediaUrl && next.mediaUrl !== shownMediaUrlRef.current;
    changeFade('black');
    if (next) showState(next);
    if (nextPan) setPan(nextPan);
    // A new map: handleMediaLoad fades it in
    if (changed) return;
    // Hold let go on the same map: its lighting as it is now (a door opened meanwhile)
    applyLighting();
    void (async () => {
      // Hold let go on the same map: its fog and effects as they are now
      const fog = latestFor(latestFogRef.current);
      if (fog) await applySnapshot(fog.dataUrl);
      else {
        const ctx = fogContext();
        if (ctx) fillMask(ctx, PLAYER_FOG_COLOR);
      }
      await applyEffects();
      if (fadeRef.current === 'black') startFadeIn();
    })();
  };

  // ─── Fog ──────────────────────────────────────────────────────────────────

  const fogContext = () => {
    const canvas = fogCanvasRef.current;
    return canvas && canvas.width > 0 ? canvas.getContext('2d', IN_MEMORY) : null;
  };

  // The GM's whole stroke arrives as one snapshot, so a room is revealed at once
  const applySnapshot = async (dataUrl: string) => {
    if (!fogContext() || fadingOut()) return;
    const seq = ++snapshotSeqRef.current;
    try {
      const image = await loadImage(dataUrl);
      const ctx = fogContext();
      if (seq === snapshotSeqRef.current && ctx && !fadingOut()) drawSnapshot(ctx, image, PLAYER_FOG_COLOR);
    } catch {
      // A damaged snapshot: keep showing the previous fog
    }
  };

  /** Whether a message is for the map on screen, or for the one coming while the old one fades out. */
  const isShown = (mapId: string) => mediaUrlOf(mapId) === currentMediaUrlRef.current;
  /** `message` if it is for that map: fog or effects of another one are never drawn. */
  const latestFor = <T extends { mapId: string }>(message: T | null) =>
    message && isShown(message.mapId) ? message : null;

  const receiveSnapshot = (snapshot: FogSnapshot) => {
    latestFogRef.current = snapshot;
    if (isShown(snapshot.mapId)) void applySnapshot(snapshot.dataUrl);
  };

  // ─── Painted effects (one snapshot per change, drawn under the fog) ──────

  const applyEffects = async () => {
    const canvas = effectsCanvasRef.current;
    if (!canvas || fadingOut()) return;
    const seq = ++effectsSeqRef.current;
    const dataUrl = latestFor(latestEffectsRef.current)?.dataUrl;
    if (!dataUrl) {
      showLayer(canvas, null);
      return;
    }
    try {
      const image = await loadImage(dataUrl);
      if (seq === effectsSeqRef.current && !fadingOut()) showLayer(canvas, image);
    } catch {
      // A damaged snapshot: keep showing the previous layer
    }
  };

  const receiveEffects = (snapshot: EffectSnapshot) => {
    latestEffectsRef.current = snapshot;
    if (isShown(snapshot.mapId)) void applyEffects();
  };

  // ─── Lighting (drawn only when it, the map or the time of day changes) ────

  /**
   * Show the latest lighting if it is for the map on screen. Lighting for a
   * map still on its way leaves the current one until that map is shown.
   */
  const applyLighting = () => {
    if (fadingOut()) return;
    const lighting = latestLightingRef.current;
    if (!lighting) setShownLighting(null);
    else if (isShown(lighting.mapId)) setShownLighting(lighting);
  };

  const receiveLighting = (lighting: PlayerLighting | null) => {
    latestLightingRef.current = lighting;
    applyLighting();
  };

  const receiveState = (next: MapState) => {
    if (next.mediaUrl !== currentMediaUrlRef.current) {
      currentMediaUrlRef.current = next.mediaUrl;
      // A snapshot of the old map still decoding must not draw on the new one
      snapshotSeqRef.current += 1;
      effectsSeqRef.current += 1;
      // Another map over the one on screen fades through black; no map at
      // all is a cut, so a map being removed lets go of its file at once
      if (next.mediaUrl && mapShownRef.current && !fadingOut()) startFadeOut();
      else if (!next.mediaUrl && fadingOut()) changeFade(null);
    }
    if (fadingOut()) pendingRef.current.state = next;
    else showState(next);
  };

  /** Render `next`; a new map stays hidden until its fog is in place (handleMediaLoad). */
  const showState = (next: MapState) => {
    setTokenDrag(null);
    if (next.mediaUrl !== shownMediaUrlRef.current) {
      shownMediaUrlRef.current = next.mediaUrl;
      setMapCount((count) => count + 1);
      setRuler(null);
      // In the same render as the new map, so its image's load (handleMediaLoad)
      // always comes after: an effect could run after a cached image had loaded
      setMediaSize(null);
      void applyEffects();
      const lighting = latestLightingRef.current;
      setShownLighting(lighting && isShown(lighting.mapId) ? lighting : null);
      // No map to fade in
      if (!next.mediaUrl && fadeRef.current) changeFade(null);
    }
    // A hidden text screen stays while it fades back to the map
    if (!next.textScreen && textScreenRef.current) setLeavingTextScreen(textScreenRef.current);
    else if (next.textScreen) setLeavingTextScreen(null);
    textScreenRef.current = next.textScreen;
    setState(next);
  };

  // Size the fog for the newly loaded map, fully fogged until a snapshot applies,
  // then fade it in if it came through black
  const handleMediaLoad = async (event: React.SyntheticEvent<HTMLImageElement | HTMLVideoElement>) => {
    const element = event.currentTarget;
    const size =
      element instanceof HTMLVideoElement
        ? { w: element.videoWidth, h: element.videoHeight }
        : { w: element.naturalWidth, h: element.naturalHeight };
    const canvas = fogCanvasRef.current;
    if (!canvas || !size.w || !size.h) {
      handleMediaError();
      return;
    }
    const mask = fogMaskSize(size);
    canvas.width = mask.width;
    canvas.height = mask.height;
    mediaSizeRef.current = size;
    setMediaSize(size);
    const ctx = canvas.getContext('2d', IN_MEMORY);
    if (ctx) fillMask(ctx, PLAYER_FOG_COLOR);
    void applyEffects();
    const fog = latestFor(latestFogRef.current);
    if (fog) await applySnapshot(fog.dataUrl);
    if (fadeRef.current === 'black') startFadeIn();
  };

  // A map that won't load isn't waited for under black
  const handleMediaError = () => {
    if (fadeRef.current === 'black') changeFade(null);
  };

  // ─── Subscriptions (registered before the first viewport report) ──────────

  useEffect(() => {
    const api = window.electronAPI;
    // Everything as the main process has it, for one map. A part that has
    // already arrived live is newer and wins; the state comes first, so the
    // snapshots are checked against the right map.
    const live = { state: false, pan: false, fog: false, effects: false, lighting: false };
    void (async () => {
      const sync = await api?.requestPlayerSync();
      if (!sync) return;
      if (sync.state && !live.state) receiveState(sync.state);
      if (sync.pan && !live.pan) setPan(sync.pan);
      if (sync.fog && !live.fog) receiveSnapshot(sync.fog);
      if (sync.effects && !live.effects) receiveEffects(sync.effects);
      if (sync.lighting && !live.lighting) receiveLighting(sync.lighting);
    })();
    const unsubscribe = [
      api?.onMapState((state) => {
        live.state = true;
        receiveState(state);
      }),
      api?.onFogReset(() => {
        live.fog = true;
        snapshotSeqRef.current += 1;
        latestFogRef.current = null;
        const ctx = fogContext();
        if (ctx && !fadingOut()) fillMask(ctx, PLAYER_FOG_COLOR);
      }),
      api?.onFogSnapshot((snapshot) => {
        live.fog = true;
        receiveSnapshot(snapshot);
      }),
      api?.onEffectsSnapshot((snapshot) => {
        live.effects = true;
        receiveEffects(snapshot);
      }),
      api?.onLighting((lighting) => {
        live.lighting = true;
        receiveLighting(lighting);
      }),
      api?.onViewportPan((x, y) => {
        live.pan = true;
        if (fadingOut()) pendingRef.current.pan = { x, y };
        else setPan({ x, y });
      }),
      // Hold let go: whatever changed shows through black
      api?.onMapFade(() => {
        if (mapShownRef.current && !fadingOut()) startFadeOut();
      }),
      // Not kept while the old map fades out: it shows from its next change
      api?.onRuler((next) => {
        if (!fadingOut()) setRuler(next);
      }),
      api?.onTokenDrag((drag) => {
        if (!fadingOut()) setTokenDrag(drag);
      }),
      api?.onPing((mark) => {
        if (!mapShownRef.current) return;
        const id = ++pingIdRef.current;
        setPings((list) => [...list.slice(1 - MAX_PINGS), { ...mark, id }]);
      }),
      api?.onPingDot((dot) => {
        const trail = trailRef.current;
        if (!trail) return;
        if (dot && mapShownRef.current) trail.move(dot, dot.color);
        else trail.lift();
      }),
    ];
    return () => unsubscribe.forEach((stop) => stop?.());
    // Registered once; the handlers only touch refs and state setters
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Report the viewport size so the GM window can draw the frame
  useEffect(() => {
    const element = mainRef.current;
    if (!element) return;
    const report = () => window.electronAPI?.sendViewportSize(element.clientWidth, element.clientHeight);
    report();
    const observer = new ResizeObserver(report);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // ─── Full screen and idle controls ────────────────────────────────────────

  useEffect(() => {
    void window.electronAPI?.isFullScreen().then(setIsFullScreen);
    return window.electronAPI?.onFullScreenChanged(setIsFullScreen);
  }, []);

  useEffect(() => {
    let timer = window.setTimeout(() => setControlsVisible(false), CONTROLS_IDLE_MS);
    const wake = () => {
      setControlsVisible(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setControlsVisible(false), CONTROLS_IDLE_MS);
    };
    window.addEventListener('pointermove', wake);
    window.addEventListener('pointerdown', wake);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointermove', wake);
      window.removeEventListener('pointerdown', wake);
    };
  }, []);

  const toggleFullScreen = useCallback(() => void window.electronAPI?.toggleFullScreen(), []);
  const reportPictureShown = useCallback(
    (listing: string) => window.electronAPI?.sendSlideshowPictureShown(listing),
    [],
  );

  // A replaced or unloaded video lets go of its file and decoder straight away
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const setVideo = useCallback((element: HTMLVideoElement | null) => {
    if (!element) releaseVideo(videoRef.current);
    videoRef.current = element;
  }, []);

  // Pause a video map while it is covered, to save power
  const mapCovered = !!(
    state.handoutUrl ||
    state.blackout ||
    state.slideshow ||
    state.textScreen ||
    state.squareCheck
  );
  // A ping belongs to the map it was made on, and goes when the map is covered
  useEffect(() => {
    setPings([]);
    trailRef.current?.clear();
  }, [state.mediaUrl, mapCovered]);

  useEffect(() => {
    const canvas = trailCanvasRef.current;
    if (!canvas) return;
    const trail = new PingTrail(
      canvas,
      (point) => toScreenRef.current(point),
      // Sized to the screen, so it reads across the table
      () => {
        const side = Math.min(window.innerWidth, window.innerHeight);
        return { radius: side * 0.012, width: side * 0.007 };
      },
    );
    trailRef.current = trail;
    return () => {
      trail.dispose();
      trailRef.current = null;
    };
  }, []);
  // Follows the map as the view pans and zooms; nothing when there is no dot
  useEffect(() => trailRef.current?.redraw());

  // Draw the light map once per change of the lighting, the map or its time of
  // day; without lighting the canvas is let go (0 × 0). Before the screen is
  // painted (a layout effect), in the same step that shows a new map: drawn
  // after, the map could show at full brightness for a frame, or longer when
  // its fog was decoded first.
  const mapMounted = !!(state.mediaUrl && pan);
  const timeTint = lightColor(state.timeOfDay, state.brightness);
  useLayoutEffect(() => {
    const canvas = lightingCanvasRef.current;
    if (!canvas) return;
    if (!shownLighting || !mediaSize) {
      canvas.width = 0;
      canvas.height = 0;
      return;
    }
    const size = lightingCanvasSize(mediaSize);
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d', IN_MEMORY);
    if (ctx) drawLighting(ctx, shownLighting, mediaSize, timeTint);
  }, [shownLighting, mediaSize, timeTint, mapMounted]);
  // Also once it is there: under a blackout, it can come after its state
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (mapCovered) video.pause();
    else void video.play().catch(() => undefined);
  }, [mapCovered, mapCount, mapMounted]);

  // ─── Render ───────────────────────────────────────────────────────────────

  /** Map natural pixels → this window's pixels */
  const toScreen = (point: { x: number; y: number }) => {
    if (!mediaSize || !pan) return point;
    const at = mapToOriented(point, mediaSize, state);
    return { x: (at.x - pan.x) * state.zoom, y: (at.y - pan.y) * state.zoom };
  };
  toScreenRef.current = toScreen;
  mapShownRef.current = !!(mediaSize && pan && state.mediaUrl && !mapCovered && fade !== 'out');
  const oriented = mediaSize && (state.rotation % 180 === 0 ? mediaSize : { w: mediaSize.h, h: mediaSize.w });
  // A map stays hidden until its fog is sized and filled (handleMediaLoad sets
  // mediaSize in the same step). An image is drawn as its bytes arrive, so it
  // would otherwise show unfogged, or through the last map's revealed areas.
  const mediaStyle = mediaSize
    ? { width: mediaSize.w, height: mediaSize.h }
    : { visibility: 'hidden' as const };
  // Dawn, dusk, night and the brightness: one colour the map is multiplied by, or none
  const light = lightColor(state.timeOfDay, state.brightness);
  // A map's lighting has the time of day's colour folded in, so the map gets one layer, not two
  const lit = !!(shownLighting && mediaSize);
  const controlClass = `absolute z-30 flex h-9 w-9 items-center justify-center rounded border border-white/15 bg-black/60 text-white/80 transition-opacity duration-300 hover:text-white ${
    controlsVisible ? 'opacity-100' : 'pointer-events-none opacity-0'
  }`;

  return (
    <main
      ref={mainRef}
      className={`relative h-full overflow-hidden bg-black ${controlsVisible ? '' : 'cursor-none'}`}
      // Like a video player; the window's own buttons keep their click
      onDoubleClick={(event) => {
        if (!(event.target instanceof Element && event.target.closest('button'))) toggleFullScreen();
      }}
    >
      {state.mediaUrl && pan ? (
        <div
          className="absolute left-0 top-0"
          style={{
            width: oriented?.w ?? 'max-content',
            height: oriented?.h ?? 'max-content',
            transform: `translate(${-pan.x * state.zoom}px, ${-pan.y * state.zoom}px) scale(${state.zoom})`,
            transformOrigin: 'top left',
          }}
        >
          <div
            className="relative"
            style={{
              width: mediaSize?.w ?? 'max-content',
              height: mediaSize?.h ?? 'max-content',
              left: '50%',
              top: '50%',
              transform:
                `translate(-50%, -50%) rotate(${state.rotation}deg) ` +
                `scaleX(${state.mirrorHorizontal ? -1 : 1}) scaleY(${state.mirrorVertical ? -1 : 1})`,
            }}
          >
            {state.mediaType === 'video' ? (
              <video
                key={mapCount}
                ref={setVideo}
                src={state.mediaUrl}
                autoPlay
                loop
                muted
                playsInline
                onLoadedMetadata={handleMediaLoad}
                onError={handleMediaError}
                className="block"
                style={mediaStyle}
              />
            ) : (
              <img
                key={mapCount}
                src={state.mediaUrl}
                alt=""
                draggable={false}
                onLoad={handleMediaLoad}
                onError={handleMediaError}
                className="block"
                style={mediaStyle}
              />
            )}
            {/* Draw order: map, effects, tokens, spell areas, fog, so none shows through unrevealed areas */}
            <canvas
              ref={effectsCanvasRef}
              // 0×0 until a layer arrives (a bare canvas would allocate 300×150)
              width={0}
              height={0}
              className="pointer-events-none absolute inset-0 h-full w-full"
              style={{ opacity: state.effectOpacity }}
            />
            {/* Under the lighting, so a token in the dark is dark, and under the fog, so one in a fogged part isn't seen */}
            {mediaSize && (
              <TokenShapes
                tokens={state.tokens}
                media={mediaSize}
                orientation={state}
                zoom={state.zoom}
                share={state.tokensShare}
                drag={tokenDrag}
              />
            )}
            {/* Over the map and its effects, so the map's own texture shows through */}
            {/* 0 × 0 while the map has no lighting (or the setting is off) */}
            <canvas
              ref={lightingCanvasRef}
              aria-label={lit ? 'Lighting' : undefined}
              width={0}
              height={0}
              className="pointer-events-none absolute inset-0 h-full w-full"
              style={{ mixBlendMode: 'multiply', display: lit ? undefined : 'none' }}
            />
            {light && !lit && (
              <div
                aria-label="Time of day"
                className="pointer-events-none absolute inset-0"
                style={{ backgroundColor: light, mixBlendMode: 'multiply' }}
              />
            )}
            <DrawnAreas
              discs={state.areas}
              media={mediaSize}
              squares={state.areaGrid}
              opacity={state.areaOpacity}
              squareOpacity={state.squareOpacity}
              squaresOnly={state.areaSquaresOnly}
              // The same size at any zoom as the GM's dot
              originRadius={ORIGIN_DOT_PX / 2 / state.zoom}
            />
            {state.grid && <MapGridLines grid={state.grid} style={state.gridStyle} zoom={state.zoom} />}
            <canvas
              ref={fogCanvasRef}
              data-layer="fog"
              className="pointer-events-none absolute inset-0 h-full w-full"
            />
          </div>
        </div>
      ) : (
        <div className="flex h-full items-center justify-center">
          <p className="text-2xl font-semibold text-line">Kitchen VTT</p>
        </div>
      )}

      {/* Over the fog, in screen pixels, so it reads the same at any zoom */}
      {ruler && mediaSize && pan && state.mediaUrl && !state.handoutUrl && (
        <div aria-label="Ruler" className="pointer-events-none absolute inset-0">
          <RulerGraphic points={ruler.points.map(toScreen)} feet={ruler.feet} large />
        </div>
      )}

      {mediaSize && pan && state.mediaUrl && !mapCovered && pings.length > 0 && (
        <div aria-label="Pings" className="pointer-events-none absolute inset-0 overflow-hidden">
          {pings.map((ping) => {
            const at = toScreen(ping);
            return (
              <span
                key={ping.id}
                data-ping=""
                className="map-ping map-ping-large"
                style={{ left: at.x, top: at.y, borderColor: `rgb(${PING_COLOR_STYLES[ping.color].rgb})` }}
                onAnimationEnd={() => setPings((list) => list.filter((other) => other.id !== ping.id))}
              />
            );
          })}
        </div>
      )}

      {/* Over the map and what is drawn on it; under handouts and the rest */}
      {fade && (
        <div
          aria-hidden="true"
          data-map-fade={fade}
          className={`pointer-events-none absolute inset-0 z-[5] bg-black ${
            fade === 'out' ? 'map-fade-out' : fade === 'in' ? 'map-fade-in' : ''
          }`}
        />
      )}

      {/* The ping dot's trail; 0 × 0 while there is none */}
      <canvas
        ref={trailCanvasRef}
        aria-hidden="true"
        data-ping-trail=""
        width={0}
        height={0}
        className="pointer-events-none absolute inset-0 h-full w-full"
      />

      {state.handoutUrl && (
        <Handout
          // Each handout opens centred at its fitted size
          key={state.handoutUrl}
          url={state.handoutUrl}
          rotation={state.handoutRotation}
          controlsVisible={controlsVisible}
          closeClass={`${controlClass} right-3 top-3`}
        />
      )}

      {state.blackout && <div className="absolute inset-0 z-20 bg-black" aria-label="Blackout" />}

      {state.slideshow && (
        <SlideshowOverlay
          // A new listing starts again from its first picture
          key={state.slideshow.listing}
          {...state.slideshow}
          // Only while a hint shows: the GM window then picks the next one
          onPictureShown={state.hint ? reportPictureShown : undefined}
        />
      )}

      {state.hint && <LoadingHintLine hint={state.hint} centered={!state.slideshow} />}

      {(state.textScreen ?? leavingTextScreen) && (
        <TextScreenOverlay
          screen={(state.textScreen ?? leavingTextScreen) as TextScreen}
          leaving={!state.textScreen}
          onGone={endTextScreen}
        />
      )}

      {state.squareCheck !== null && <CheckSquares size={state.squareCheck} isFullScreen={isFullScreen} />}

      <button
        onClick={toggleFullScreen}
        title={keyLabel(isFullScreen ? 'Exit full screen (F11)' : 'Full screen (F11)')}
        aria-label={isFullScreen ? 'Exit full screen' : 'Full screen'}
        className={`${controlClass} bottom-3 right-3`}
      >
        {isFullScreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
      </button>
    </main>
  );
}

// ─── Slideshow ────────────────────────────────────────────────────────────────

/** How long a picture takes to fade in over the one before; as .slide-in in index.css */
const SLIDE_FADE_MS = 800;

/**
 * Pictures from the slideshow folder over the map, one at a time, each fitted
 * to the screen and turned like a portrait handout when taller than wide.
 * The next picture loads behind the one shown and fades in over it once it
 * has loaded; the one before is dropped when the fade is over, so only one
 * picture is kept apart from that moment. One timer, started once a picture
 * has loaded, so a large one still gets its full time; none for a single
 * picture, and nothing runs once the slideshow is hidden. Memoized on plain
 * values: the GM framing the next map meanwhile re-renders this window often.
 */
const SlideshowOverlay = memo(function SlideshowOverlay({
  listing,
  count,
  seconds,
  portraitRotation,
  onPictureShown,
}: Slideshow & {
  /** Each time the next picture has loaded and starts to fade in, not for the first */
  onPictureShown?: (listing: string) => void;
}) {
  const [index, setIndex] = useState(0);
  // The picture shown before, kept under this one until it has faded in
  const [previous, setPrevious] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  // Pictures in a row that wouldn't load: once all have failed, it stops trying
  const failuresRef = useRef(0);

  useEffect(() => {
    if (!loaded || count < 2) return;
    const timer = window.setTimeout(() => {
      setPrevious(index);
      setIndex((index + 1) % count);
      setLoaded(false);
    }, seconds * 1000);
    return () => window.clearTimeout(timer);
  }, [loaded, index, count, seconds]);

  // On a timer rather than animationend, which a hidden window may never fire
  useEffect(() => {
    if (!loaded || previous === null) return;
    const timer = window.setTimeout(() => setPrevious(null), SLIDE_FADE_MS);
    return () => window.clearTimeout(timer);
  }, [loaded, previous]);

  const handleLoad = () => {
    failuresRef.current = 0;
    setLoaded(true);
    if (previous !== null) onPictureShown?.(listing);
  };
  // A picture removed or damaged since the folder was listed: on to the next,
  // keeping the one before on screen
  const handleError = () => {
    failuresRef.current += 1;
    if (failuresRef.current >= count) return;
    const next = (index + 1) % count;
    setIndex(next);
    // Round to the picture still on screen: it stays, and its time starts again
    if (next === previous) {
      setPrevious(null);
      setLoaded(true);
    }
  };

  const shown = previous === null ? [index] : [previous, index];
  return (
    <div aria-label="Slideshow" className="absolute inset-0 z-20 overflow-hidden bg-black">
      {shown.map((picture) => (
        <SlideshowPicture
          key={picture}
          url={slideshowPictureUrl(listing, picture)}
          portraitRotation={portraitRotation}
          // The picture before stays as it is; the new one waits until it has loaded
          visible={picture !== index || loaded}
          fadeIn={picture === index && previous !== null}
          onLoad={picture === index ? handleLoad : undefined}
          onError={picture === index ? handleError : undefined}
        />
      ))}
    </div>
  );
});

interface SlideshowPictureProps {
  url: string;
  portraitRotation: number;
  visible: boolean;
  /** Fades in over the picture before, rather than appearing at once */
  fadeIn: boolean;
  onLoad?: () => void;
  onError?: () => void;
}

/** One picture, as large as the screen allows; turned when taller than wide. */
function SlideshowPicture({
  url,
  portraitRotation,
  visible,
  fadeIn,
  onLoad,
  onError,
}: SlideshowPictureProps) {
  const [portrait, setPortrait] = useState(false);
  const rotation = portrait ? portraitRotation : 0;
  const sideways = rotation % 180 !== 0;
  return (
    <img
      src={url}
      alt=""
      draggable={false}
      decoding="async"
      onLoad={(event) => {
        const { naturalWidth, naturalHeight } = event.currentTarget;
        setPortrait(naturalHeight > naturalWidth);
        onLoad?.();
      }}
      onError={onError}
      className={`absolute left-1/2 top-1/2 max-w-none object-contain ${visible ? (fadeIn ? 'slide-in' : '') : 'invisible'}`}
      style={{
        width: sideways ? '100vh' : '100vw',
        height: sideways ? '100vw' : '100vh',
        transform: `translate(-50%, -50%) rotate(${rotation}deg)`,
      }}
    />
  );
}

// ─── Rule hint ────────────────────────────────────────────────────────────────

/**
 * A rule hint in small text: in the middle of the blackout, and along the
 * bottom edge of the slideshow, on a dark band so it reads over a light
 * picture too. Turned like portrait maps and handouts: with Rotate left its
 * bottom is the screen's right edge. Keyed on its text, so each new hint
 * fades in once (CSS; nothing runs after).
 */
function LoadingHintLine({ hint: { text, rotation }, centered }: { hint: LoadingHint; centered: boolean }) {
  const sideways = rotation % 180 !== 0;
  return (
    <div
      className={`pointer-events-none absolute left-1/2 top-1/2 z-20 flex justify-center ${centered ? 'items-center' : 'items-end'}`}
      style={{
        width: sideways ? '100vh' : '100vw',
        height: sideways ? '100vw' : '100vh',
        transform: `translate(-50%, -50%) rotate(${rotation}deg)`,
      }}
    >
      <p
        key={text}
        aria-label="Rule hint"
        className={`loading-hint ${centered ? '' : 'mb-[3vmin]'} max-w-[85%] rounded-md bg-black/70 px-[2.4vmin] py-[1vmin] text-center text-[max(13px,2.2vmin)] leading-snug`}
      >
        {text}
      </p>
    </div>
  );
}

// ─── Text screen ──────────────────────────────────────────────────────────────

/** How long the text screen takes to fade back to the map; as .kill-screen-leaving in index.css */
const TEXT_SCREEN_FADE_OUT_MS = 700;

interface TextScreenProps {
  screen: TextScreen;
  /** Hidden by the GM: fading back to the map */
  leaving: boolean;
  /** The fade back is over */
  onGone: () => void;
}

/**
 * Over everything, the window's buttons too: a fade to black, then the words
 * (red capitals for the kill screen, white as typed for the GM's own text),
 * turned like a portrait handout; when hidden, a fade back to the map.
 * CSS fades on opacity (index.css), so nothing runs once they have played.
 * The fade back ends on a timer rather than animationend, which a hidden
 * window may never fire.
 */
function TextScreenOverlay({ screen, leaving, onGone }: TextScreenProps) {
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(onGone, TEXT_SCREEN_FADE_OUT_MS);
    return () => window.clearTimeout(timer);
  }, [leaving, onGone]);

  const sideways = screen.rotation % 180 !== 0;
  return (
    <div
      aria-label={leaving ? undefined : screen.kill ? 'Kill screen' : 'Your text'}
      className={`${leaving ? 'kill-screen-leaving pointer-events-none' : 'kill-screen'} absolute inset-0 z-40 bg-black`}
    >
      <div
        className="absolute left-1/2 top-1/2 flex items-center justify-center"
        style={{
          width: sideways ? '100vh' : '100vw',
          height: sideways ? '100vw' : '100vh',
          transform: `translate(-50%, -50%) rotate(${screen.rotation}deg)`,
        }}
      >
        {/* Keyed, so a new line fades in too when shown again mid-fade. As text, never markup */}
        <p
          key={`${screen.kill}:${screen.text}`}
          className={`${screen.kill ? 'kill-screen-text uppercase tracking-wide' : 'own-screen-text'} px-[6vmin] text-center leading-tight font-semibold [overflow-wrap:anywhere]`}
          style={{ fontSize: `${screenTextSize(screen.text)}vmin` }}
        >
          {screen.text}
        </p>
      </div>
    </div>
  );
}

// ─── Handout ──────────────────────────────────────────────────────────────────

interface HandoutProps {
  url: string;
  /** 0, 90, 180 or 270 */
  rotation: number;
  /** False while the mouse is idle: the pointer is hidden then */
  controlsVisible: boolean;
  closeClass: string;
}

/**
 * A handout over the map. Dragging or the arrow keys move it, the wheel zooms
 * it around the pointer, and Esc closes it. Moving it re-renders only
 * this, not the map beneath.
 */
function Handout({ url, rotation, controlsVisible, closeClass }: HandoutProps) {
  // The zoom, and where the handout's centre sits relative to the screen's
  // centre. One state, so a zoom can move the handout to keep the spot under
  // the pointer where it is.
  const [view, setView] = useState({ zoom: 1, x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const overlayRef = useRef<HTMLDivElement>(null);
  /** The pointer dragging the handout, and where it was last */
  const dragRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);

  useEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        window.electronAPI?.closeHandout();
        return;
      }
      const step = event.shiftKey ? 100 : 40;
      const offsets: Record<string, { x: number; y: number }> = {
        ArrowLeft: { x: step, y: 0 },
        ArrowRight: { x: -step, y: 0 },
        ArrowUp: { x: 0, y: step },
        ArrowDown: { x: 0, y: -step },
      };
      const offset = offsets[event.key];
      if (!offset) return;
      event.preventDefault();
      setView((current) => ({ ...current, x: current.x + offset.x, y: current.y + offset.y }));
    };
    // With or without Ctrl (a touchpad pinch arrives as Ctrl + wheel)
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      // By how far the wheel turned: about 1.1× a notch, and a touchpad's many
      // small steps add up to the same instead of 1.1× each
      const factor = Math.exp(-wheelPixels(event) * 0.001);
      if (factor === 1) return;
      // The pointer, from the screen's centre, where an unmoved handout's centre is
      const rect = overlay.getBoundingClientRect();
      const px = event.clientX - rect.left - rect.width / 2;
      const py = event.clientY - rect.top - rect.height / 2;
      setView((current) => {
        const zoom = clamp(current.zoom * factor, MIN_HANDOUT_ZOOM, MAX_HANDOUT_ZOOM);
        // Scale the handout's offset from the pointer, so the spot under it stays put
        const scale = zoom / current.zoom;
        return { zoom, x: px - (px - current.x) * scale, y: py - (py - current.y) * scale };
      });
    };
    window.addEventListener('keydown', onKeyDown);
    overlay.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      overlay.removeEventListener('wheel', onWheel);
    };
  }, []);

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    // The left button drags; the close button keeps its click
    if (event.button !== 0 || (event.target as Element).closest('button')) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    setDragging(true);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    // By the step since the last move, so a zoom or arrow key during the drag isn't undone
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    drag.x = event.clientX;
    drag.y = event.clientY;
    setView((current) => ({ ...current, x: current.x + dx, y: current.y + dy }));
  };

  const endDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
  };

  const sideways = rotation % 180 !== 0;
  const cursor = !controlsVisible ? '' : dragging ? 'cursor-grabbing' : 'cursor-grab';

  return (
    <div
      ref={overlayRef}
      aria-label="Handout"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      className={`absolute inset-0 z-10 flex touch-none items-center justify-center bg-black ${cursor}`}
    >
      <img
        src={url}
        alt=""
        draggable={false}
        className="object-contain"
        style={{
          maxWidth: sideways ? '100vh' : '100vw',
          maxHeight: sideways ? '100vw' : '100vh',
          transform: `translate3d(${view.x}px, ${view.y}px, 0) rotate(${rotation}deg) scale(${view.zoom})`,
        }}
      />
      <button
        onClick={() => window.electronAPI?.closeHandout()}
        title="Close handout (Esc)"
        aria-label="Close handout"
        className={closeClass}
      >
        <X className="h-5 w-5" />
      </button>
    </div>
  );
}

/**
 * The map's measured grid, in map pixels inside the zoomed and turned map, so
 * it follows the map; lines keep their width in screen pixels at any zoom. An
 * SVG pattern: the browser draws it once, and again only when the view
 * changes. Invert blends it with the map, effects and areas under it.
 */
function MapGridLines({ grid, style, zoom }: { grid: PlayerGrid; style: GridStyle; zoom: number }) {
  const { cell, offsetX, offsetY } = grid;
  const width = style.width / zoom;
  const { stroke, blend } = gridStroke(style);
  return (
    <svg
      aria-label="Grid"
      className="pointer-events-none absolute inset-0 h-full w-full"
      style={blend && { mixBlendMode: blend }}
    >
      <defs>
        <pattern
          id="player-grid"
          patternUnits="userSpaceOnUse"
          x={offsetX}
          y={offsetY}
          width={cell}
          height={cell}
        >
          <path d={gridTilePath(cell, width)} stroke={stroke} strokeWidth={width} />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="url(#player-grid)" />
    </svg>
  );
}
