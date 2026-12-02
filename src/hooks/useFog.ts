// The DM window's fog of war: the mask canvas and painting it. Undo, redo and
// keeping the player screen in sync are useLayerHistory's.
//
// Sync model: strokes are painted locally only. When a stroke ends the whole
// mask is encoded once and sent as a snapshot, which the main process relays
// to the player screen and saves to disk. Players never watch the brush move:
// a room the DM reveals in one drag appears all at once when the mouse is
// released, and the encode happens exactly once per stroke.
//
// Shapes (a lasso, a rectangle, a fog room) are one fill of an outline,
// published like a stroke; drawing them is useFogShapeDrag's. Whoever needs to
// know when the mask changes (the rooms' status) subscribes; nothing is
// watched while no one does.
//
// Fog stops at walls: on a map with walls (a Universal VTT map), a stroke or
// shape changes the mask only on the side of the walls and closed doors it
// starts from (see lib/wallRegion.ts). While it is painted it shows as it
// is; when it ends, the mask past the walls is put back as it was, before it
// is sent. A brush stroke counts from where it starts, a lasso from its first
// point, a rectangle and the Circle from their middle; fog rooms, Reveal all
// and Cover all are never cut off. Without walls none of this runs or is kept.

import { useCallback, useRef } from 'react';
import type { FogMode, Point } from '../types/map';
import type { Size } from '../lib/geometry';
import {
  drawSnapshot,
  drawStroke,
  encodeMask,
  fillMask,
  fillOutline,
  fogMaskSize,
  loadImage,
} from '../lib/fog';
import { floodRegion, pixelBox, rasterizeWalls, regionPixels } from '../lib/wallRegion';
import { useLayerHistory } from './useLayerHistory';

/** Mask colour in the DM window: a deep indigo, so fog never blends into dark maps. */
export const DM_FOG_COLOR = '#1d1a2e';

export interface Fog {
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  /** Size the mask for a newly loaded map and show its saved fog (or full fog). */
  initialize: (mapId: string, media: Size, savedMask: string | null) => Promise<void>;
  /** No map loaded any more: free the mask and its history, and clear the player's copy. */
  release: () => void;
  beginStroke: (mode: FogMode, point: Point, radius: number) => void;
  continueStroke: (point: Point) => void;
  endStroke: () => void;
  /**
   * Reveal or cover the inside of an outline (map pixels) in one step: a
   * lasso, rectangle or room. With `clipFrom`, on a map with walls only the
   * side of the walls that point is on changes; without it, all of the inside.
   */
  fillOutline: (outline: Point[], mode: FogMode, clipFrom?: Point | null) => void;
  /**
   * The walls and closed doors strokes and shapes stop at (blockingSegments
   * of the map's scene), or null for none. Kept until the next call or release.
   */
  setBlockers: (segments: Float64Array | null) => void;
  revealAll: () => void;
  coverAll: () => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  /** Resolves once every change so far has been encoded and sent. */
  whenIdle: () => Promise<void>;
  /**
   * Call `listener` whenever the mask shown changes: a stroke or fill ends,
   * an undo or redo is drawn, a map's fog is loaded or let go. Returns the
   * unsubscribe.
   */
  subscribe: (listener: () => void) => () => void;
}

interface Stroke {
  mode: FogMode;
  last: Point;
  radius: number;
  /** Where it started, and the corners of the box its points lie in (map pixels) */
  start: Point;
  min: Point;
  max: Point;
  /** The mask as it was before the stroke, on a map with walls; null otherwise */
  before: HTMLCanvasElement | null;
}

/** The walls drawn into mask pixels, and room for a region: one set of walls at one mask size. */
interface WallRaster {
  segments: Float64Array;
  width: number;
  height: number;
  blocked: Uint8Array;
  region: Uint8Array;
}

/** Free a canvas's pixels now, rather than whenever it is collected. */
function freeCanvas(canvas: HTMLCanvasElement | null) {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

export function useFog(): Fog {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mediaRef = useRef<Size>({ w: 0, h: 0 });
  const strokeRef = useRef<Stroke | null>(null);
  const listenersRef = useRef(new Set<() => void>());
  // The walls, and their pixels at the mask's size (drawn at the first stroke that needs them)
  const blockersRef = useRef<Float64Array | null>(null);
  const rasterRef = useRef<WallRaster | null>(null);

  const context = () => canvasRef.current?.getContext('2d') ?? null;

  const subscribe = useCallback((listener: () => void) => {
    listenersRef.current.add(listener);
    return () => {
      listenersRef.current.delete(listener);
    };
  }, []);
  const changed = useCallback(() => listenersRef.current.forEach((listener) => listener()), []);

  const history = useLayerHistory({
    // A fog state is never empty: the mask always exists
    send: (mapId, state, persist) => {
      if (state) window.electronAPI?.sendFogSnapshot({ mapId, dataUrl: state, persist });
    },
    show: async (state, stillCurrent) => {
      if (!state) return false;
      const image = await loadImage(state);
      const ctx = context();
      if (!ctx || !stillCurrent()) return false;
      drawSnapshot(ctx, image, DM_FOG_COLOR);
      changed();
      return true;
    },
    busy: () => !!strokeRef.current,
  });
  const { start, adopt, commit, release: releaseHistory } = history;

  /** The mask has just been painted: send it as it is now (encoded in the background). */
  const publish = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    changed();
    commit(encodeMask(canvas));
  }, [commit, changed]);

  /** A copy of the mask as it is now, to put back what a stroke paints past a wall; null without walls. */
  const copyBefore = useCallback((): HTMLCanvasElement | null => {
    const canvas = canvasRef.current;
    if (!canvas || !blockersRef.current || canvas.width === 0) return null;
    const copy = document.createElement('canvas');
    copy.width = canvas.width;
    copy.height = canvas.height;
    copy.getContext('2d')?.drawImage(canvas, 0, 0);
    return copy;
  }, []);

  /**
   * Keep what was just painted (in the box around `bounds`, grown by
   * `radius`) only on the side of the walls `from` is on, and put the mask
   * from `before` back everywhere else. Frees `before`.
   */
  const keepWithinWalls = useCallback(
    (before: HTMLCanvasElement, from: Point, bounds: Point[], radius: number) => {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      const blockers = blockersRef.current;
      const media = mediaRef.current;
      try {
        if (!canvas || !ctx || !blockers || !media.w || !media.h) return;
        const { width, height } = canvas;
        if (before.width !== width || before.height !== height) return;
        const scaleX = width / media.w;
        const scaleY = height / media.h;
        const box = pixelBox(bounds, radius, width, height, scaleX, scaleY);
        if (!box) return;
        let raster = rasterRef.current;
        if (!raster || raster.segments !== blockers || raster.width !== width || raster.height !== height) {
          const reuse = raster?.blocked.length === width * height ? raster : null;
          raster = {
            segments: blockers,
            width,
            height,
            blocked: rasterizeWalls(blockers, width, height, scaleX, scaleY, reuse?.blocked),
            region: reuse?.region ?? new Uint8Array(width * height),
          };
          rasterRef.current = raster;
        }
        // Started off the map or deep inside a wall: nothing to go by, so it stays as painted
        if (!floodRegion(raster.blocked, width, height, from.x * scaleX, from.y * scaleY, raster.region))
          return;
        const boxWidth = box.x1 - box.x0;
        const boxHeight = box.y1 - box.y0;
        const inside = document.createElement('canvas');
        inside.width = boxWidth;
        inside.height = boxHeight;
        const insideCtx = inside.getContext('2d');
        const beforeCtx = before.getContext('2d');
        if (insideCtx && beforeCtx) {
          const pixels = regionPixels(raster.region, raster.blocked, width, height, box);
          insideCtx.putImageData(new ImageData(pixels, boxWidth, boxHeight), 0, 0);
          // The mask from before, only outside the region…
          beforeCtx.globalCompositeOperation = 'destination-out';
          beforeCtx.drawImage(inside, box.x0, box.y0);
          // …and the painted one only inside it
          insideCtx.globalCompositeOperation = 'source-in';
          insideCtx.drawImage(canvas, box.x0, box.y0, boxWidth, boxHeight, 0, 0, boxWidth, boxHeight);
          ctx.globalCompositeOperation = 'source-over';
          ctx.clearRect(box.x0, box.y0, boxWidth, boxHeight);
          ctx.drawImage(before, box.x0, box.y0, boxWidth, boxHeight, box.x0, box.y0, boxWidth, boxHeight);
          ctx.drawImage(inside, box.x0, box.y0);
        }
        freeCanvas(inside);
      } finally {
        freeCanvas(before);
      }
    },
    [],
  );

  /** Drop a stroke in progress, and its copy of the mask. */
  const dropStroke = useCallback(() => {
    freeCanvas(strokeRef.current?.before ?? null);
    strokeRef.current = null;
  }, []);

  const initialize = useCallback(
    async (mapId: string, media: Size, savedMask: string | null) => {
      const canvas = canvasRef.current;
      const ctx = context();
      if (!canvas || !ctx) return;
      const isLatest = start(mapId);
      mediaRef.current = media;
      dropStroke();
      // The walls drawn for the last map's mask don't fit this one
      rasterRef.current = null;
      const size = fogMaskSize(media);
      canvas.width = size.width;
      canvas.height = size.height;
      let restored = false;
      if (savedMask) {
        try {
          const image = await loadImage(savedMask);
          // Another map started loading while this mask decoded: it owns the canvas now
          if (!isLatest()) return;
          drawSnapshot(ctx, image, DM_FOG_COLOR);
          restored = true;
        } catch (err) {
          if (!isLatest()) return;
          console.error('Saved fog is unreadable; starting fully fogged instead.', err);
        }
      }
      if (!restored) fillMask(ctx, DM_FOG_COLOR);
      changed();
      window.electronAPI?.sendFogReset();
      if (restored && savedMask) {
        // Already saved: relay the mask as loaded, without encoding it again
        window.electronAPI?.sendFogSnapshot({ mapId, dataUrl: savedMask, persist: false });
        adopt(savedMask);
      } else {
        // A freshly fogged map has nothing on disk yet, so save it (not an undo step)
        commit(encodeMask(canvas), false);
      }
    },
    [start, adopt, commit, changed, dropStroke],
  );

  const release = useCallback(() => {
    releaseHistory();
    dropStroke();
    // The walls stay until the map's scene changes (setBlockers); their pixels go
    rasterRef.current = null;
    const canvas = canvasRef.current;
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
    changed();
    window.electronAPI?.sendFogReset();
  }, [releaseHistory, changed, dropStroke]);

  /** Paint one segment in the DM window only. */
  const paint = useCallback((mode: FogMode, from: Point, to: Point, radius: number) => {
    const ctx = canvasRef.current?.getContext('2d');
    if (ctx) drawStroke(ctx, { mode, from, to, radius }, mediaRef.current, DM_FOG_COLOR);
  }, []);

  const beginStroke = useCallback(
    (mode: FogMode, point: Point, radius: number) => {
      dropStroke();
      strokeRef.current = {
        mode,
        last: point,
        radius,
        start: point,
        min: { ...point },
        max: { ...point },
        before: copyBefore(),
      };
      // A zero-length segment paints a dot where the stroke starts
      paint(mode, point, { x: point.x + 0.01, y: point.y + 0.01 }, radius);
    },
    [paint, copyBefore, dropStroke],
  );

  const continueStroke = useCallback(
    (point: Point) => {
      const stroke = strokeRef.current;
      if (!stroke) return;
      paint(stroke.mode, stroke.last, point, stroke.radius);
      stroke.last = point;
      stroke.min = { x: Math.min(stroke.min.x, point.x), y: Math.min(stroke.min.y, point.y) };
      stroke.max = { x: Math.max(stroke.max.x, point.x), y: Math.max(stroke.max.y, point.y) };
    },
    [paint],
  );

  const endStroke = useCallback(() => {
    const stroke = strokeRef.current;
    if (!stroke) return;
    strokeRef.current = null;
    if (stroke.before) keepWithinWalls(stroke.before, stroke.start, [stroke.min, stroke.max], stroke.radius);
    publish();
  }, [publish, keepWithinWalls]);

  const fill = useCallback(
    (outline: Point[], mode: FogMode, clipFrom?: Point | null) => {
      const ctx = context();
      // A click or a line encloses nothing
      if (!ctx || outline.length < 3) return;
      const before = clipFrom ? copyBefore() : null;
      fillOutline(ctx, outline, mode, mediaRef.current, DM_FOG_COLOR);
      if (before && clipFrom) keepWithinWalls(before, clipFrom, outline, 0);
      publish();
    },
    [publish, copyBefore, keepWithinWalls],
  );

  const setBlockers = useCallback((segments: Float64Array | null) => {
    blockersRef.current = segments && segments.length > 0 ? segments : null;
    // Drawn again, for the new walls, at the next stroke that needs them
    if (!blockersRef.current) rasterRef.current = null;
  }, []);

  const revealAll = useCallback(() => {
    const ctx = context();
    if (!ctx) return;
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    publish();
  }, [publish]);

  const coverAll = useCallback(() => {
    const ctx = context();
    if (!ctx) return;
    fillMask(ctx, DM_FOG_COLOR);
    publish();
  }, [publish]);

  return {
    canvasRef,
    initialize,
    release,
    beginStroke,
    continueStroke,
    endStroke,
    fillOutline: fill,
    setBlockers,
    revealAll,
    coverAll,
    undo: history.undo,
    redo: history.redo,
    canUndo: history.canUndo,
    canRedo: history.canRedo,
    whenIdle: history.whenIdle,
    subscribe,
  };
}
