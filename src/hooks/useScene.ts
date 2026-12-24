// The loaded map's walls, doors and lights in the GM window: opening and
// closing doors, the Walls tool's changes (walls, rooms, doors, windows, lights, the
// darkness, moving and removing them), what it has selected, undo for those
// changes, and saving.
//
// The scene is part of the loaded map (useLoadedMap), so it is replaced whole
// when another map loads; the editing steps are lib/sceneEdits.ts's. Every
// change is saved straight away (scene.json beside the map): edits come one
// click or one drag at a time, never while the mouse moves.
//
// Opening or closing a door is part of play, not an edit, so it is no undo
// step. Changes in the Walls tool are: at most MAX_HISTORY steps, dropped
// when another map loads. Each step keeps the scene from before it, whose
// lines are shared with the scene, so a step costs little more than its lists.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MapScene, Point, SceneLight } from '../types/map';
import { EMPTY_SCENE, MAX_DOORS, MAX_LIGHTS, MAX_WALL_POINTS, setDoorOpen } from '../lib/scene';
import {
  addDoor,
  addLight,
  addRoom,
  addWallLine,
  moveVertices,
  removeDoor,
  removeLight,
  removeWallSegment,
  setAmbient,
  updateLight,
  wallPointCount,
  type SceneSelection,
  type WallHit,
} from '../lib/sceneEdits';
import { notify } from '../ui/notify';

/** Undo steps kept for the loaded map's walls */
const MAX_HISTORY = 50;

export interface SceneEdits {
  /** Open a closed door, close an open one; saved, but no undo step */
  toggleDoor: (id: string) => void;
  removeDoor: (id: string) => void;
  /** One wall segment */
  removeWall: (hit: WallHit) => void;
  /**
   * A new wall through `points` (a chain; `closed` joins it back to its
   * first point); refused, with a message, when the walls are full
   */
  addWall: (points: Point[], closed: boolean) => void;
  /** A room's four walls, the rectangle from `a` to `b` */
  addRoom: (a: Point, b: Point) => void;
  /** A new closed door, or a window; one drawn along a wall is cut into it (sceneEdits.addDoor) */
  addDoor: (a: Point, b: Point, tolerance: number, window?: boolean) => void;
  /** Wall points and door ends on `targets` moved by (dx, dy), as one undo step */
  move: (targets: Point[], dx: number, dy: number) => void;
  /** A new light, which is then selected */
  addLight: (light: SceneLight) => void;
  /** The `index`-th light moved, or its reach, colour or brightness changed */
  updateLight: (index: number, change: Partial<SceneLight>) => void;
  removeLight: (index: number) => void;
  /** Everything replaced by what a file holds, as one undo step */
  replaceAll: (scene: MapScene) => void;
  /** The darkness where no light reaches; '#ffffff' for none */
  setAmbient: (ambient: string) => void;
  select: (selection: SceneSelection | null) => void;
  /** Removes what is selected (Delete); false when nothing is */
  removeSelected: () => boolean;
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

/** Whether `selection` still names something in `scene`. */
function stillThere(scene: MapScene | null, selection: SceneSelection | null): boolean {
  if (!scene || !selection) return false;
  if (selection.kind === 'door') return scene.doors.some((door) => door.id === selection.id);
  if (selection.kind === 'light') return selection.index < scene.lights.length;
  const line = scene.walls[selection.line];
  return !!line && selection.segment * 2 + 3 < line.length;
}

const wallsFull = () =>
  notify(`A map can have up to ${MAX_WALL_POINTS} wall points. Remove a wall to draw another.`, 'error');

export function useScene(
  mapId: string | null,
  scene: MapScene | null,
  setScene: (change: (current: MapScene | null) => MapScene | null) => void,
  /** The map's library entry now has a scene (one drawn on a plain image) */
  onHasScene: (mapId: string) => void,
  /**
   * The map's scene file couldn't be read: changes are shown but not saved,
   * so they never replace the walls in it
   */
  readOnly: boolean,
) {
  const historyRef = useRef<History>({ mapId, undo: [], redo: [] });
  if (historyRef.current.mapId !== mapId) historyRef.current = { mapId, undo: [], redo: [] };
  const [, setSteps] = useState(0);
  const counted = useCallback(() => setSteps((count) => count + 1), []);

  // What the Walls tool has selected, for this map only
  const latestMapId = useRef(mapId);
  latestMapId.current = mapId;
  const [selection, setSelection] = useState<{ mapId: string | null; value: SceneSelection | null }>({
    mapId,
    value: null,
  });
  const selected = selection.mapId === mapId && stillThere(scene, selection.value) ? selection.value : null;
  const select = useCallback(
    (value: SceneSelection | null) => setSelection({ mapId: latestMapId.current, value }),
    [],
  );

  // Read by the edits, so they keep a fixed identity
  const latest = useRef(scene);
  latest.current = scene;
  const latestSelected = useRef(selected);
  latestSelected.current = selected;

  /** Show `next`; saved by the effect below. */
  const show = useCallback(
    (next: MapScene) => {
      latest.current = next;
      setScene(() => next);
    },
    [setScene],
  );

  /** A change in the Walls tool, keeping the scene from before for undo; false if nothing changed. */
  const commit = useCallback(
    (change: (current: MapScene) => MapScene) => {
      const before = latest.current ?? EMPTY_SCENE;
      const after = change(before);
      if (after === before) return false;
      const history = historyRef.current;
      history.undo.push(before);
      if (history.undo.length > MAX_HISTORY) history.undo.shift();
      history.redo = [];
      show(after);
      counted();
      return true;
    },
    [show, counted],
  );

  const edits = useMemo<SceneEdits>(() => {
    const current = () => latest.current ?? EMPTY_SCENE;
    const removeWall = (hit: WallHit) => {
      if (commit((scene) => removeWallSegment(scene, hit))) select(null);
    };
    const removeOneDoor = (id: string) => {
      if (commit((scene) => removeDoor(scene, id))) select(null);
    };
    const removeOneLight = (index: number) => {
      if (commit((scene) => removeLight(scene, index))) select(null);
    };
    return {
      toggleDoor: (id) => {
        const scene = latest.current;
        const door = scene?.doors.find((entry) => entry.id === id);
        if (scene && door) show(setDoorOpen(scene, id, !door.open));
      },
      removeDoor: removeOneDoor,
      removeWall,
      addWall: (points, closed) => {
        if (wallPointCount(current()) + points.length + (closed ? 1 : 0) > MAX_WALL_POINTS)
          return wallsFull();
        commit((scene) => addWallLine(scene, points, closed));
      },
      addRoom: (a, b) => {
        if (wallPointCount(current()) + 5 > MAX_WALL_POINTS) return wallsFull();
        commit((scene) => addRoom(scene, a, b));
      },
      addDoor: (a, b, tolerance, window = false) => {
        if (current().doors.length >= MAX_DOORS) {
          notify(
            `A map can have up to ${MAX_DOORS} doors and windows. Remove one to put in another.`,
            'error',
          );
          return;
        }
        // Cutting the wall adds up to two points
        if (wallPointCount(current()) + 2 > MAX_WALL_POINTS) return wallsFull();
        // It cuts walls in two, so a selected wall's number may now be another's
        if (commit((scene) => addDoor(scene, a, b, tolerance, window))) select(null);
        // More walls lie there than there was room to cut
        else if (wallPointCount(current()) + 8 > MAX_WALL_POINTS) wallsFull();
      },
      move: (targets, dx, dy) => {
        const lengths = () => current().walls.map((line) => line.length);
        const before = lengths().join();
        // A wall moved to nothing is gone, and the numbers after it change
        if (commit((scene) => moveVertices(scene, targets, dx, dy)) && lengths().join() !== before)
          select(null);
      },
      addLight: (light) => {
        if (current().lights.length >= MAX_LIGHTS) {
          notify(`A map can have up to ${MAX_LIGHTS} lights. Remove a light to put in another.`, 'error');
          return;
        }
        if (commit((scene) => addLight(scene, light))) {
          select({ kind: 'light', index: current().lights.length - 1 });
        }
      },
      updateLight: (index, change) => {
        commit((scene) => updateLight(scene, index, change));
      },
      removeLight: removeOneLight,
      replaceAll: (next) => {
        if (commit(() => next)) select(null);
      },
      setAmbient: (ambient) => {
        commit((scene) => setAmbient(scene, ambient));
      },
      select,
      removeSelected: () => {
        const target = latestSelected.current;
        if (!target) return false;
        if (target.kind === 'door') removeOneDoor(target.id);
        else if (target.kind === 'light') removeOneLight(target.index);
        else removeWall(target);
        return true;
      },
    };
  }, [show, commit, select]);

  const undo = useCallback(() => {
    const history = historyRef.current;
    const previous = history.undo.pop();
    if (!previous) return;
    history.redo.push(latest.current ?? EMPTY_SCENE);
    show(withDoorsOf(previous, latest.current));
    select(null);
    counted();
  }, [show, select, counted]);
  const redo = useCallback(() => {
    const history = historyRef.current;
    const next = history.redo.pop();
    if (!next) return;
    history.undo.push(latest.current ?? EMPTY_SCENE);
    show(withDoorsOf(next, latest.current));
    select(null);
    counted();
  }, [show, select, counted]);
  const canUndo = historyRef.current.undo.length > 0;
  const canRedo = historyRef.current.redo.length > 0;
  const history = useMemo<SceneHistory>(
    () => ({ canUndo, canRedo, undo, redo }),
    [canUndo, canRedo, undo, redo],
  );

  // Save each change. A map just loaded brought its scene from disk: nothing
  // to save. The library entry is marked at once, so a map switched away from
  // and back before the save lands still loads its scene; `whenSaved` lets a
  // map switch or an export wait for the last save.
  const savedRef = useRef<{ mapId: string | null; scene: MapScene | null }>({ mapId, scene });
  const pendingRef = useRef<Promise<unknown>>(Promise.resolve());
  const onHasSceneRef = useRef(onHasScene);
  onHasSceneRef.current = onHasScene;
  useEffect(() => {
    const saved = savedRef.current;
    savedRef.current = { mapId, scene };
    if (saved.mapId !== mapId || !mapId || !scene || scene === saved.scene) return;
    if (readOnly) return;
    onHasSceneRef.current(mapId);
    // Never rejects: a map switch, an export and a reload wait for it
    const save = window.electronAPI
      ?.saveMapScene(mapId, scene)
      .catch(() => false)
      .then((ok) => {
        if (!ok)
          notify(
            'The walls and doors of this map couldn’t be saved. The next change to them saves them all.',
            'error',
          );
      });
    if (save) pendingRef.current = Promise.all([pendingRef.current, save]);
  }, [mapId, scene, readOnly]);
  const whenSaved = useCallback(() => pendingRef.current, []);

  return { edits, history, selected, whenSaved };
}
