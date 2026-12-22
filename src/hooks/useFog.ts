// The GM window's fog of war: the mask canvas and painting it. Undo, redo and
// keeping the player screen in sync are useLayerHistory's.
//
// Sync model: strokes are painted locally only. When a stroke ends the whole
// mask is encoded once and sent as a snapshot, which the main process relays
// to the player screen and saves to disk. Players never watch the brush move:
// a room the GM reveals in one drag appears all at once when the mouse is
// released, and the encode happens exactly once per stroke.
//
// Shapes (a lasso, a rectangle, a fog room) are one fill of an outline,
// published like a stroke; drawing them is useFogShapeDrag's. Whoever needs to
// know when the mask changes (the rooms' status) subscribes; nothing is
// watched while no one does.
//
// Fog stops at walls: on a map with walls (a Universal VTT map), a stroke or
// shape changes the mask only on the side of the walls, closed doors and
// windows (unless Settings lets the fog through them) it starts from (see
// lib/wallRegion.ts). While it is painted it shows as it
// is; when it ends, the mask past the walls is put back as it was, before it
// is sent. Only the part of the mask the stroke reaches is copied beforehand
// (growing as the stroke does) and worked on, so a short stroke costs little
// however large the map or the room. A brush stroke counts from where it starts, a lasso from its first
// point, a rectangle from its middle; fog rooms, Reveal all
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
import { floodRegion, pixelBox, rasterizeWalls, regionPixels, type PixelBox } from '../lib/wallRegion';
import { useLayerHistory } from './useLayerHistory';

/** Mask colour in the GM window: a deep indigo, so fog never blends into dark maps. */
export const GM_FOG_COLOR = '#1d1a2e';

export interface Fog {
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  /** Size the mask for a newly loaded map and show its saved fog (or full fog). */
  initialize: (mapId: string, media: Size, savedMask: string | null) => Promise<void>;
  /**
   * Another map is being put in place: the mask on screen is no longer that
   * of the map loaded, so nothing can be painted or undone until `initialize`.
   */
  detach: () => void;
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
   * The walls, closed doors and windows strokes and shapes stop at
   * (blockingSegments of the map's scene), or null for none. Kept until the next call or release.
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
  /** The mask as it was before the stroke, where it reaches, on a map with walls; null otherwise */
  before: MaskCopy | null;
}

/** Part of the mask as it was before a stroke: `canvas` holds the mask pixels in `box`. */
interface MaskCopy {
  canvas: HTMLCanvasElement;
  box: PixelBox;
}

/** The walls drawn into mask pixels: one set of walls at one mask size. */
interface WallRaster {
  segments: Float64Array;
  width: number;
  height: number;
  blocked: Uint8Array;
}

/** Whether box `inner` lies within box `outer`. */
const within = (inner: PixelBox, outer: PixelBox) =>
  inner.x0 >= outer.x0 && inner.y0 >= outer.y0 && inner.x1 <= outer.x1 && inner.y1 <= outer.y1;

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

  /** Drop a stroke in progress, and its copy of the mask. */
  const dropStroke = useCallback(() => {
    freeCanvas(strokeRef.current?.before?.canvas ?? null);
    strokeRef.current = null;
  }, []);

  const history = useLayerHistory({
    canvasRef,
    // A fog state is never empty: the mask always exists
    send: (mapId, state, persist) => {
      if (state) window.electronAPI?.sendFogSnapshot({ mapId, dataUrl: state, persist });
    },
    show: async (state, stillCurrent) => {
      const image = state ? await loadImage(state) : null;
      const ctx = context();
      if (!ctx || !stillCurrent()) return false;
      // No state yet: a map that starts fully fogged, whose mask was never encoded
      if (image) drawSnapshot(ctx, image, GM_FOG_COLOR);
      else fillMask(ctx, GM_FOG_COLOR);
      changed();
      return true;
    },
    busy: () => !!strokeRef.current,
    wiped: dropStroke,
    redrawn: (state) => {
      if (!state && canvasRef.current) commit(encodeMask(canvasRef.current), false);
    },
  });
  const { start, adopt, commit, release: releaseHistory, ready } = history;

  /** The mask has just been painted: send it as it is now (encoded in the background). */
  const publish = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    changed();
    commit(encodeMask(canvas));
  }, [commit, changed]);

  /** The mask pixels around `points` (map pixels), grown by `radius`; null when off the mask. */
  const boxAround = useCallback((points: Point[], radius: number): PixelBox | null => {
    const canvas = canvasRef.current;
    const media = mediaRef.current;
    if (!canvas || !media.w || !media.h) return null;
    const { width, height } = canvas;
    return pixelBox(points, radius, width, height, width / media.w, height / media.h);
  }, []);

  /**
   * Make sure `copy` (null: none yet) holds the mask from before the stroke
   * over `box` too, before anything is painted there, and return it; null
   * without walls. It grows with some room to spare, so a long stroke copies
   * again only a few times, and is never larger than the box the stroke covers
   * by more than that. Outside the copy so far nothing has been painted yet,
   * so the mask there is still as it was.
   */
  const copyBefore = useCallback((copy: MaskCopy | null, box: PixelBox | null): MaskCopy | null => {
    const canvas = canvasRef.current;
    if (!canvas || !blockersRef.current || canvas.width === 0 || !box) return copy;
    if (copy && within(box, copy.box)) return copy;
    const union = copy
      ? {
          x0: Math.min(copy.box.x0, box.x0),
          y0: Math.min(copy.box.y0, box.y0),
          x1: Math.max(copy.box.x1, box.x1),
          y1: Math.max(copy.box.y1, box.y1),
        }
      : box;
    // Grown copies get a quarter more each way, so a stroke going one way copies seldom
    const spare = copy ? Math.ceil(Math.max(union.x1 - union.x0, union.y1 - union.y0) / 4) : 0;
    const grown = {
      x0: Math.max(0, union.x0 - spare),
      y0: Math.max(0, union.y0 - spare),
      x1: Math.min(canvas.width, union.x1 + spare),
      y1: Math.min(canvas.height, union.y1 + spare),
    };
    const next = document.createElement('canvas');
    next.width = grown.x1 - grown.x0;
    next.height = grown.y1 - grown.y0;
    const ctx = next.getContext('2d');
    if (ctx) {
      ctx.drawImage(canvas, grown.x0, grown.y0, next.width, next.height, 0, 0, next.width, next.height);
      if (copy) {
        // Where the stroke has painted already, the copy from before it
        const x = copy.box.x0 - grown.x0;
        const y = copy.box.y0 - grown.y0;
        ctx.clearRect(x, y, copy.canvas.width, copy.canvas.height);
        ctx.drawImage(copy.canvas, x, y);
      }
    }
    freeCanvas(copy?.canvas ?? null);
    return { canvas: next, box: grown };
  }, []);

  /**
   * Keep what was just painted (in the box around `bounds`, grown by
   * `radius`) only on the side of the walls `from` is on, and put the mask
   * from `before` back everywhere else. Frees `before`'s canvas.
   */
  const keepWithinWalls = useCallback((before: MaskCopy, from: Point, bounds: Point[], radius: number) => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    const blockers = blockersRef.current;
    const media = mediaRef.current;
    try {
      if (!canvas || !ctx || !blockers || !media.w || !media.h) return;
      const { width, height } = canvas;
      const scaleX = width / media.w;
      const scaleY = height / media.h;
      const box = pixelBox(bounds, radius, width, height, scaleX, scaleY);
      // The copy covers everything painted; a box past it (the mask resized meanwhile) is left alone
      if (!box || !within(box, before.box)) return;
      let raster = rasterRef.current;
      if (!raster || raster.segments !== blockers || raster.width !== width || raster.height !== height) {
        const reuse = raster?.blocked.length === width * height ? raster.blocked : undefined;
        raster = {
          segments: blockers,
          width,
          height,
          blocked: rasterizeWalls(blockers, width, height, scaleX, scaleY, reuse),
        };
        rasterRef.current = raster;
      }
      // Started off the map or deep inside a wall: nothing to go by, so it stays as painted
      const region = floodRegion(raster.blocked, width, box, from.x * scaleX, from.y * scaleY);
      if (!region) return;
      const boxWidth = box.x1 - box.x0;
      const boxHeight = box.y1 - box.y0;
      const inside = document.createElement('canvas');
      inside.width = boxWidth;
      inside.height = boxHeight;
      const insideCtx = inside.getContext('2d');
      const beforeCtx = before.canvas.getContext('2d');
      if (insideCtx && beforeCtx) {
        const pixels = regionPixels(region, raster.blocked, width, box);
        insideCtx.putImageData(new ImageData(pixels, boxWidth, boxHeight), 0, 0);
        // Where the box is in the copy
        const x = box.x0 - before.box.x0;
        const y = box.y0 - before.box.y0;
        // The mask from before, only outside the region…
        beforeCtx.globalCompositeOperation = 'destination-out';
        beforeCtx.drawImage(inside, x, y);
        // …and the painted one only inside it
        insideCtx.globalCompositeOperation = 'source-in';
        insideCtx.drawImage(canvas, box.x0, box.y0, boxWidth, boxHeight, 0, 0, boxWidth, boxHeight);
        ctx.globalCompositeOperation = 'source-over';
        ctx.clearRect(box.x0, box.y0, boxWidth, boxHeight);
        ctx.drawImage(before.canvas, x, y, boxWidth, boxHeight, box.x0, box.y0, boxWidth, boxHeight);
        ctx.drawImage(inside, box.x0, box.y0);
      }
      freeCanvas(inside);
    } finally {
      freeCanvas(before.canvas);
    }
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
          drawSnapshot(ctx, image, GM_FOG_COLOR);
          restored = true;
        } catch (err) {
          if (!isLatest()) return;
          console.error('Saved fog is unreadable; starting fully fogged instead.', err);
        }
      }
      if (!restored) fillMask(ctx, GM_FOG_COLOR);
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

  const detach = useCallback(() => {
    releaseHistory();
    dropStroke();
  }, [releaseHistory, dropStroke]);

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

  /**
   * Paint one segment in the GM window only. On a map with walls, the mask
   * where it goes is copied first, to put back what lands past a wall.
   */
  const paint = useCallback(
    (stroke: Stroke, from: Point, to: Point) => {
      const ctx = canvasRef.current?.getContext('2d');
      if (!ctx) return;
      if (blockersRef.current)
        stroke.before = copyBefore(stroke.before, boxAround([from, to], stroke.radius));
      drawStroke(ctx, { mode: stroke.mode, from, to, radius: stroke.radius }, mediaRef.current, GM_FOG_COLOR);
    },
    [copyBefore, boxAround],
  );

  const beginStroke = useCallback(
    (mode: FogMode, point: Point, radius: number) => {
      dropStroke();
      if (!ready()) return;
      const stroke: Stroke = {
        mode,
        last: point,
        radius,
        start: point,
        min: { ...point },
        max: { ...point },
        before: null,
      };
      strokeRef.current = stroke;
      // A zero-length segment paints a dot where the stroke starts
      paint(stroke, point, { x: point.x + 0.01, y: point.y + 0.01 });
    },
    [paint, dropStroke, ready],
  );

  const continueStroke = useCallback(
    (point: Point) => {
      const stroke = strokeRef.current;
      if (!stroke) return;
      paint(stroke, stroke.last, point);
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
      if (!ctx || !ready() || outline.length < 3) return;
      // Only the outline's box can change, so only that is copied
      const before = clipFrom ? copyBefore(null, boxAround(outline, 0)) : null;
      fillOutline(ctx, outline, mode, mediaRef.current, GM_FOG_COLOR);
      if (before && clipFrom) keepWithinWalls(before, clipFrom, outline, 0);
      publish();
    },
    [publish, copyBefore, boxAround, keepWithinWalls, ready],
  );

  const setBlockers = useCallback((segments: Float64Array | null) => {
    blockersRef.current = segments && segments.length > 0 ? segments : null;
    // Drawn again, for the new walls, at the next stroke that needs them
    if (!blockersRef.current) rasterRef.current = null;
  }, []);

  const revealAll = useCallback(() => {
    const ctx = context();
    if (!ctx || !ready()) return;
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    publish();
  }, [publish, ready]);

  const coverAll = useCallback(() => {
    const ctx = context();
    if (!ctx || !ready()) return;
    fillMask(ctx, GM_FOG_COLOR);
    publish();
  }, [publish, ready]);

  return {
    canvasRef,
    initialize,
    detach,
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
