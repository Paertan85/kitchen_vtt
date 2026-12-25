// Walls, doors and lights from a file for a map that is already in the
// library: a Foundry VTT scene (its Export Data, JSON) or a Universal VTT
// file. Only read here; the GM window puts them on the map, so it can ask
// first, and undo it.

import type { MapScene, SceneLevel } from '../src/types/map';
import { foundryContent, foundryLevels } from '../src/lib/foundry';
import { newDoorId, sceneHasContent, UVTT_EXTENSIONS, uvttContent } from '../src/lib/scene';
import { fitToImage, lightsOffWalls, splitUvtt, UvttError } from './uvtt';

export const SCENE_FILE_EXTENSIONS = ['json', ...UVTT_EXTENSIONS];

/** The file's map may differ this much in shape before the GM is told (a pixel or two is only rounding) */
const SAME_SHAPE = 0.01;

export interface SceneFromFile {
  scene: MapScene;
  /** From Foundry: what is on each of several levels; `scene` is then the one it opens with */
  levels: SceneLevel[];
  /** The file's map has another shape than this one, so its walls may not fit */
  otherShape: boolean;
  /** From Foundry: a margin that may be a little off (see foundry.ts) */
  hexMargin: boolean;
}

/**
 * The walls, doors and lights in `file`, scaled to a map of `size`; null when
 * it has none, or is no file of either kind. What the file holds decides
 * which it is, not its name: some tools save Universal VTT files as .json.
 */
export async function readSceneFile(
  file: string,
  size: { width: number; height: number },
): Promise<SceneFromFile | null> {
  let json: unknown;
  try {
    ({ json } = await splitUvtt(file, null));
  } catch (err) {
    if (err instanceof UvttError) return null;
    throw err;
  }
  const foundry = foundryContent(json);
  const content = foundry ? { ...foundry, grid: null } : uvttContent(json);
  if (!content) return null;
  const known = content.size.width > 0 && content.size.height > 0 && size.width > 0 && size.height > 0;
  const shape = known ? (content.size.width / content.size.height) * (size.height / size.width) : 1;
  const fitted = (from: MapScene): MapScene => {
    const whole = { ...content, scene: from };
    const scene = lightsOffWalls((known ? fitToImage(whole, size) : whole).scene);
    // Every file numbers its doors alike, and undo tells doors apart by id
    return { ...scene, doors: scene.doors.map((door) => ({ ...door, id: newDoorId() })) };
  };
  const levels = (foundry ? foundryLevels(json) : []).map(({ id, name, opens }) => ({
    name,
    opens,
    scene: fitted(foundryContent(json, id)?.scene ?? content.scene),
  }));
  if (![content, ...levels].some(({ scene }) => sceneHasContent(scene))) return null;
  return {
    scene: fitted(content.scene),
    levels,
    otherShape: Math.abs(shape - 1) > SAME_SHAPE,
    hexMargin: !!foundry?.hexMargin,
  };
}
