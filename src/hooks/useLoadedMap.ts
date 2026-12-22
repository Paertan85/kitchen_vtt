// The map loaded in the GM window: its media and the per-map view the GM
// changes (zoom, orientation, grid, fog rooms, markers, tokens, time of day), held as one object.
//
// Loading and unloading replace the whole object, so no per-map value can be
// left over from the previous map: a new field gets its value from the
// library entry in `loadedFrom`, or the type check fails. The fog, the effects
// and the spell areas have their own owners and are restored by loadMap in
// useGmController.

import { useCallback, useState } from 'react';
import type {
  FogRoom,
  MapEntryMeta,
  MapGrid,
  MapMarker,
  MapPan,
  MapScene,
  MapToken,
  MediaType,
} from '../types/map';
import type { Size } from '../lib/geometry';
import { DEFAULT_BRIGHTNESS, DEFAULT_TIME_OF_DAY, type TimeOfDay } from '../lib/timeOfDay';

export interface LoadedMap {
  /** Library id, or null when no map is loaded */
  id: string | null;
  /** The library entry it was loaded from, a new one for every load: what a change is compared with */
  loadedFrom: MapEntryMeta | null;
  mediaUrl: string | null;
  mediaType: MediaType;
  /** Natural size of the media; null until it has loaded */
  mediaSize: Size | null;
  /** Player view zoom */
  zoom: number;
  /** The player frame's top-left corner; null until the media has loaded */
  pan: MapPan | null;
  rotation: number;
  mirrorHorizontal: boolean;
  mirrorVertical: boolean;
  grid: MapGrid | null;
  /** Fog rooms marked out on the map; only the GM sees them */
  rooms: FogRoom[];
  /** The GM's markers on the map; only the GM sees them */
  markers: MapMarker[];
  /** The tokens on the map; players see those that aren't hidden */
  tokens: MapToken[];
  /** Time of day and brightness on the player screen */
  timeOfDay: TimeOfDay;
  brightness: number;
  /** Walls, doors and lights from a Universal VTT file; null for a plain image or video */
  scene: MapScene | null;
  /** Its scene file couldn't be read: wall changes aren't saved, so they never replace it */
  sceneUnreadable: boolean;
}

const NO_MAP: LoadedMap = {
  id: null,
  loadedFrom: null,
  mediaUrl: null,
  mediaType: 'image',
  mediaSize: null,
  zoom: 1,
  pan: null,
  rotation: 0,
  mirrorHorizontal: false,
  mirrorVertical: false,
  grid: null,
  rooms: [],
  markers: [],
  tokens: [],
  timeOfDay: DEFAULT_TIME_OF_DAY,
  brightness: DEFAULT_BRIGHTNESS,
  scene: null,
  sceneUnreadable: false,
};

/** A library entry, loaded from `mediaUrl`; its size follows once the media has loaded. */
const loadedFrom = (meta: MapEntryMeta, mediaUrl: string, scene: MapScene | null): LoadedMap => ({
  id: meta.id,
  loadedFrom: { ...meta },
  mediaUrl,
  mediaType: meta.mediaType,
  mediaSize: null,
  zoom: meta.zoom,
  pan: null,
  rotation: meta.rotation,
  mirrorHorizontal: meta.mirrorHorizontal,
  mirrorVertical: meta.mirrorVertical,
  grid: meta.grid,
  rooms: meta.rooms,
  markers: meta.markers,
  tokens: meta.tokens,
  timeOfDay: meta.timeOfDay,
  brightness: meta.brightness,
  scene,
  sceneUnreadable: meta.hasScene === true && scene === null,
});

type Change<T> = T | ((current: T) => T);

export function useLoadedMap() {
  const [map, setMap] = useState<LoadedMap>(NO_MAP);

  const set = useCallback(
    <K extends keyof LoadedMap>(key: K, change: Change<LoadedMap[K]>) =>
      setMap((current) => ({
        ...current,
        [key]:
          typeof change === 'function'
            ? (change as (value: LoadedMap[K]) => LoadedMap[K])(current[key])
            : change,
      })),
    [],
  );

  return {
    map,
    load: useCallback(
      (meta: MapEntryMeta, mediaUrl: string, scene: MapScene | null) =>
        setMap(loadedFrom(meta, mediaUrl, scene)),
      [],
    ),
    unload: useCallback(() => setMap(NO_MAP), []),
    setMediaSize: useCallback((size: Size) => set('mediaSize', size), [set]),
    setPan: useCallback((pan: MapPan | null) => set('pan', pan), [set]),
    setZoom: useCallback((change: Change<number>) => set('zoom', change), [set]),
    setRotation: useCallback((rotation: number) => set('rotation', rotation), [set]),
    setMirrorHorizontal: useCallback((mirrored: boolean) => set('mirrorHorizontal', mirrored), [set]),
    setMirrorVertical: useCallback((mirrored: boolean) => set('mirrorVertical', mirrored), [set]),
    setGrid: useCallback((grid: MapGrid | null) => set('grid', grid), [set]),
    setRooms: useCallback((change: Change<FogRoom[]>) => set('rooms', change), [set]),
    setMarkers: useCallback((change: Change<MapMarker[]>) => set('markers', change), [set]),
    setTokens: useCallback((change: Change<MapToken[]>) => set('tokens', change), [set]),
    setTimeOfDay: useCallback((time: TimeOfDay) => set('timeOfDay', time), [set]),
    setBrightness: useCallback((brightness: number) => set('brightness', brightness), [set]),
    setScene: useCallback((change: Change<MapScene | null>) => set('scene', change), [set]),
  };
}
