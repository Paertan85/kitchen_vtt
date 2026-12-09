// Sends the loaded map's lighting to the player screen (src/lib/lighting.ts):
// when the map, its scene (a door opened, a wall fixed) or the Lighting
// setting changes, and never otherwise. With the setting off, or a map
// without lights or darkness, it sends null, and the player screen draws
// nothing. The GM window doesn't draw the lighting: the GM sees the whole map.

import { useEffect } from 'react';
import type { MapScene } from '../types/map';
import { lightingFrom } from '../lib/lighting';

export function useLightingSync(mapId: string | null, scene: MapScene | null, enabled: boolean) {
  useEffect(() => {
    window.electronAPI?.sendLighting(enabled && mapId && scene ? lightingFrom(mapId, scene) : null);
  }, [mapId, scene, enabled]);
}
