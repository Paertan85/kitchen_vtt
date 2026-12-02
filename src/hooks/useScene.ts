// The loaded map's walls and doors in the DM window: opening and closing
// doors, the Walls tool's changes (walls, rooms, doors), undo for those, and saving.
//
// The scene is part of the loaded map (useLoadedMap), so it is replaced whole
// when another map loads; the editing steps are lib/sceneEdits.ts's. Every
// change is saved straight away (scene.json beside the map): edits come one
// click at a time, never while the mouse moves.
//
// Opening or closing a door is part of play, not an edit, so it is no undo
// step. Changes in the Walls tool are: at most MAX_HISTORY steps, dropped when another map
// loads. Each step keeps the walls list from before it, whose lines are
// shared with the scene, so a step costs little more than the list itself.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MapScene, Point } from '../types/map';
import { EMPTY_SCENE, MAX_DOORS, MAX_WALL_POINTS, setDoorOpen } from '../lib/scene';
import {
  addDoor,
  addWallLine,
  removeDoor,
  removeWallSegment,
  wallPointCount,
  type WallHit,
} from '../lib/sceneEdits';
import { notify } from '../ui/notify';

/** Undo steps kept for the loaded map's walls */
const MAX_HISTORY = 50;

export interface SceneEdits {
  /** Open a closed door, close an open one; saved, but no undo step */
  toggleDoor: (id: string) => void;
  /** A door the export put where there is none */
  removeDoor: (id: string) => void;
  /** A stray wall segment */
  removeWall: (hit: WallHit) => void;
  /**
   * A new wall through `points` (a chain, or a room's corners with `closed`);
   * refused, with a message, when the walls are full
   */
  addWall: (points: Point[], closed: boolean) => void;
  /** A new closed door; one drawn along a wall is cut into it (sceneEdits.addDoor) */
  addDoor: (a: Point, b: Point, tolerance: number) => void;
}

/** Undo and redo for the walls, shaped like the fog's and the markers' */
export interface SceneHistory {
  canUndo: boolean;
  canRedo: boolean;
  undo: () => void;
  redo: () => void;
}

interface History {
  mapId: string | null;
  undo: MapScene[];
  redo: MapScene[];
}

/**
 * A step's walls and doors, each door open or closed as it is now: undoing a
 * wall fix never shuts a door opened since (a door removed comes back as it was).
 */
function withDoorsOf(step: MapScene, now: MapScene | null): MapScene {
  const open = new Map(now?.doors.map((door) => [door.id, door.open]));
  return {
    ...step,
    doors: step.doors.map((door) => {
      const nowOpen = open.get(door.id);
      return nowOpen === undefined || nowOpen === door.open ? door : { ...door, open: nowOpen };
    }),
  };
}

export function useScene(
  mapId: string | null,
  scene: MapScene | null,
  setScene: (change: (current: MapScene | null) => MapScene | null) => void,
  /** The map's library entry now has a scene (one drawn on a plain image) */
  onHasScene: (mapId: string) => void,
) {
  const historyRef = useRef<History>({ mapId, undo: [], redo: [] });
  if (historyRef.current.mapId !== mapId) historyRef.current = { mapId, undo: [], redo: [] };
  const [, setSteps] = useState(0);
  const counted = useCallback(() => setSteps((count) => count + 1), []);

  // Read by the edits, so they keep a fixed identity
  const latest = useRef(scene);
  latest.current = scene;

  /** Show `next`; saved by the effect below. */
  const show = useCallback(
    (next: MapScene) => {
      latest.current = next;
      setScene(() => next);
    },
    [setScene],
  );

  /** A wall fix, keeping the scene from before for undo. */
  const commit = useCallback(
    (change: (current: MapScene) => MapScene) => {
      const before = latest.current ?? EMPTY_SCENE;
      const after = change(before);
      if (after === before) return;
      const history = historyRef.current;
      history.undo.push(before);
      if (history.undo.length > MAX_HISTORY) history.undo.shift();
      history.redo = [];
      show(after);
      counted();
    },
    [show, counted],
  );

  const edits = useMemo<SceneEdits>(
    () => ({
      toggleDoor: (id) => {
        const current = latest.current;
        const door = current?.doors.find((entry) => entry.id === id);
        if (current && door) show(setDoorOpen(current, id, !door.open));
      },
      removeDoor: (id) => commit((current) => removeDoor(current, id)),
      removeWall: (hit) => commit((current) => removeWallSegment(current, hit)),
      addWall: (points, closed) => {
        if (wallPointCount(latest.current ?? EMPTY_SCENE) + points.length + 1 > MAX_WALL_POINTS) {
          notify(
            `A map can have up to ${MAX_WALL_POINTS} wall points. Remove a wall to draw another.`,
            'error',
          );
          return;
        }
        commit((current) => addWallLine(current, points, closed));
      },
      addDoor: (a, b, tolerance) => {
        if ((latest.current?.doors.length ?? 0) >= MAX_DOORS) {
          notify(`A map can have up to ${MAX_DOORS} doors. Remove a door to put in another.`, 'error');
          return;
        }
        commit((current) => addDoor(current, a, b, tolerance));
      },
    }),
    [show, commit],
  );

  const undo = useCallback(() => {
    const history = historyRef.current;
    const previous = history.undo.pop();
    if (!previous) return;
    history.redo.push(latest.current ?? EMPTY_SCENE);
    show(withDoorsOf(previous, latest.current));
    counted();
  }, [show, counted]);
  const redo = useCallback(() => {
    const history = historyRef.current;
    const next = history.redo.pop();
    if (!next) return;
    history.undo.push(latest.current ?? EMPTY_SCENE);
    show(withDoorsOf(next, latest.current));
    counted();
  }, [show, counted]);
  const canUndo = historyRef.current.undo.length > 0;
  const canRedo = historyRef.current.redo.length > 0;
  const history = useMemo<SceneHistory>(
    () => ({ canUndo, canRedo, undo, redo }),
    [canUndo, canRedo, undo, redo],
  );

  // Save each change. A map just loaded brought its scene from disk: nothing to save.
  const savedRef = useRef<{ mapId: string | null; scene: MapScene | null }>({ mapId, scene });
  const onHasSceneRef = useRef(onHasScene);
  onHasSceneRef.current = onHasScene;
  useEffect(() => {
    const saved = savedRef.current;
    savedRef.current = { mapId, scene };
    if (saved.mapId !== mapId || !mapId || !scene || scene === saved.scene) return;
    void window.electronAPI?.saveMapScene(mapId, scene).then((ok) => {
      if (ok) onHasSceneRef.current(mapId);
      else notify('The walls and doors of this map couldn’t be saved.', 'error');
    });
  }, [mapId, scene]);

  return { edits, history };
}
