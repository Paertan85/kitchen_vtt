// What the fog and the painted effects share: a map layer whose states are
// PNG data URLs (null: an empty layer), with undo and redo, and every finished
// change sent once to the main process, which relays it to the player screen
// and saves it.
//
// A change is encoded in the background, so the window doesn't freeze when the
// mouse is released. Encoded changes and undo/redo steps wait their turn in one
// queue, so they apply in the order they happened, and `whenIdle` tells when
// everything so far has been sent.
//
// Undo needs no extra work: the state before a change is the one encoded at
// the end of the change before it.
//
// When the graphics driver restarts, a canvas loses its picture: the browser
// tells it so (contextlost), and later that it can be drawn on again
// (contextrestored). Until the layer is drawn again from the history, nothing
// can be painted and nothing encoded is sent: a wiped mask, saved over the
// real one, would show players the whole map.

import { useCallback, useRef, useState } from 'react';
import { notify } from '../ui/notify';

const MAX_HISTORY = 20;

/** An encoded layer: a PNG data URL, or null for an empty layer. */
export type LayerState = string | null;

export interface LayerHistoryOptions {
  /** The layer's canvas, watched for a graphics restart. */
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  /** Hand a state to the main process: relayed to players, and saved when `persist` is set. */
  send: (mapId: string, state: LayerState, persist: boolean) => void;
  /**
   * Show a state from the history on the canvas, decoding it first; draw
   * only if `stillCurrent()` holds once it is decoded (no other map loaded, no
   * stroke begun, no change made). Resolves to whether it was drawn: only then does the
   * history move to it.
   */
  show: (state: LayerState, stillCurrent: () => boolean) => Promise<boolean>;
  /** Whether a stroke is under way; undo and redo do nothing then. */
  busy: () => boolean;
  /** The canvas lost its picture: drop a stroke under way. */
  wiped: () => void;
  /** The canvas shows `state` again after that. */
  redrawn?: (state: LayerState) => void;
}

export interface LayerHistory {
  /** A map was loaded into the layer: an empty history. Returns whether this is still the latest load. */
  start: (mapId: string) => () => boolean;
  /** The state the layer shows now, as loaded: no undo step, nothing sent. */
  adopt: (state: LayerState) => void;
  /**
   * A finished change, perhaps still encoding: sent and saved, and, unless
   * `record` is false, the previous state becomes an undo step.
   */
  commit: (state: LayerState | Promise<LayerState>, record?: boolean) => void;
  undo: () => void;
  redo: () => void;
  /** No map any more: an empty history. Changes still encoding are saved for their own map. */
  release: () => void;
  /** Resolves once every change so far has been encoded and sent. */
  whenIdle: () => Promise<void>;
  /** Whether the layer can be changed: it belongs to a map, and its canvas shows it. */
  ready: () => boolean;
  /** The map whose layer this is, or null. */
  mapId: () => string | null;
  canUndo: boolean;
  canRedo: boolean;
  /** Whether the layer is empty, as of the last change sent */
  isEmpty: boolean;
}

export function useLayerHistory(options: LayerHistoryOptions): LayerHistory {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const mapIdRef = useRef<string | null>(null);
  // Bumped by every start and release, so work for an earlier map leaves this one alone
  const runRef = useRef(0);
  // Bumped by every change as it is made, so an undo still decoding knows one came after it
  const changesRef = useRef(0);
  const currentRef = useRef<LayerState>(null);
  const undoRef = useRef<LayerState[]>([]);
  const redoRef = useRef<LayerState[]>([]);
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  // Graphics restarts so far, and whether the canvas still has to be drawn again after one
  const lossesRef = useRef(0);
  const wipedRef = useRef(false);
  // Whether the map's layer has been drawn at all: one still decoding draws itself
  const drawnRef = useRef(false);
  const [status, setStatus] = useState({ canUndo: false, canRedo: false, isEmpty: true });

  const sync = useCallback(
    () =>
      setStatus({
        canUndo: undoRef.current.length > 0,
        canRedo: redoRef.current.length > 0,
        isEmpty: currentRef.current === null,
      }),
    [],
  );

  const enqueue = useCallback((task: () => Promise<void> | void) => {
    queueRef.current = queueRef.current
      .then(task)
      .catch((err) => console.error('Could not update the layer.', err));
  }, []);

  const reset = useCallback(
    (mapId: string | null) => {
      const run = ++runRef.current;
      mapIdRef.current = mapId;
      currentRef.current = null;
      drawnRef.current = false;
      undoRef.current = [];
      redoRef.current = [];
      sync();
      return run;
    },
    [sync],
  );

  const handleLost = useCallback(() => {
    lossesRef.current += 1;
    wipedRef.current = true;
    optionsRef.current.wiped();
  }, []);

  /** Draw the layer again, behind any change still encoding from before the restart. */
  const handleRestored = useCallback(
    () =>
      enqueue(async () => {
        const run = runRef.current;
        const losses = lossesRef.current;
        // No map, or one still loading, which draws its own layer
        if (!drawnRef.current) {
          wipedRef.current = false;
          return;
        }
        const state = currentRef.current;
        const current = () => run === runRef.current && losses === lossesRef.current;
        if (!(await optionsRef.current.show(state, current)) || !current()) return;
        wipedRef.current = false;
        optionsRef.current.redrawn?.(state);
      }),
    [enqueue],
  );

  const start = useCallback(
    (mapId: string) => {
      const run = reset(mapId);
      const canvas = optionsRef.current.canvasRef.current;
      // The same two functions each time, so a canvas has them once
      canvas?.addEventListener('contextlost', handleLost);
      canvas?.addEventListener('contextrestored', handleRestored);
      // A new map's layer is drawn whole, unless the canvas can't be drawn on yet
      wipedRef.current = canvas?.getContext('2d')?.isContextLost() ?? false;
      return () => run === runRef.current;
    },
    [reset, handleLost, handleRestored],
  );

  const release = useCallback(() => void reset(null), [reset]);

  const adopt = useCallback(
    (state: LayerState) => {
      currentRef.current = state;
      drawnRef.current = true;
      sync();
    },
    [sync],
  );

  const commit = useCallback(
    (state: LayerState | Promise<LayerState>, record = true) => {
      const mapId = mapIdRef.current;
      const run = runRef.current;
      const losses = lossesRef.current;
      if (!mapId) return;
      changesRef.current += 1;
      drawnRef.current = true;
      enqueue(async () => {
        let encoded: LayerState;
        try {
          encoded = await state;
        } catch (err) {
          console.error('Could not encode the layer.', err);
          notify(
            'Players don’t see your last change to the fog or effects, and it isn’t saved. Your next change brings it along.',
            'error',
            { anchor: null },
          );
          return;
        }
        const lost = optionsRef.current.canvasRef.current?.getContext('2d')?.isContextLost();
        if (encoded !== null && (lost || losses !== lossesRef.current)) {
          console.error('A change was dropped: the graphics driver restarted while it was encoded.');
          return;
        }
        // Saved even when another map has been loaded since: it belongs to this one
        optionsRef.current.send(mapId, encoded, true);
        if (run !== runRef.current) return;
        if (record) {
          undoRef.current = [...undoRef.current.slice(-(MAX_HISTORY - 1)), currentRef.current];
          redoRef.current = [];
        }
        currentRef.current = encoded;
        sync();
      });
    },
    [enqueue, sync],
  );

  /** Show a state from history; `from` loses it, `to` gains the current one. */
  const step = useCallback(
    (from: React.RefObject<LayerState[]>, to: React.RefObject<LayerState[]>) =>
      enqueue(async () => {
        const mapId = mapIdRef.current;
        if (!mapId || wipedRef.current || from.current.length === 0 || optionsRef.current.busy()) return;
        const run = runRef.current;
        const changes = changesRef.current;
        const target = from.current[from.current.length - 1];
        let shown: boolean;
        try {
          shown = await optionsRef.current.show(
            target,
            () => run === runRef.current && changes === changesRef.current && !optionsRef.current.busy(),
          );
        } catch (err) {
          console.error('Could not restore that step.', err);
          return;
        }
        // Not drawn (a stroke began, a change was made or another map loaded
        // while it decoded):
        // the history stays as the canvas is, and nothing is sent. Changes
        // queue behind this step, so the history hasn't moved meanwhile.
        if (!shown || run !== runRef.current) return;
        from.current = from.current.slice(0, -1);
        to.current = [...to.current.slice(-(MAX_HISTORY - 1)), currentRef.current];
        currentRef.current = target;
        sync();
        optionsRef.current.send(mapId, target, true);
      }),
    [enqueue, sync],
  );

  // Behind any change still encoding, so a step always starts from the latest one
  const undo = useCallback(() => step(undoRef, redoRef), [step]);
  const redo = useCallback(() => step(redoRef, undoRef), [step]);
  const whenIdle = useCallback(() => queueRef.current, []);
  const mapId = useCallback(() => mapIdRef.current, []);
  const ready = useCallback(() => mapIdRef.current !== null && !wipedRef.current, []);

  return {
    start,
    adopt,
    commit,
    undo,
    redo,
    release,
    whenIdle,
    ready,
    mapId,
    canUndo: status.canUndo,
    canRedo: status.canRedo,
    isEmpty: status.isEmpty,
  };
}
