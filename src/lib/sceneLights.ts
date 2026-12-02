// The lights the Walls tool puts down, and the darkness it sets for a map.
//
// A light's reach is in feet, as D&D gives it (bright light plus dim light),
// and kept in map pixels (scene.ts); the map's grid turns one into the other.
// A light is brightest at its middle and fades out to nothing at its reach
// (lib/lighting.ts), roughly bright light for the first half and dim light
// beyond. Lights only show where there is darkness to light up: on a map in
// daylight they change nothing.

import type { MapGrid } from '../types/map';
import type { Size } from './geometry';
import { NO_DARKNESS } from './scene';

/** How a new light looks: its reach in feet, colour and brightness (0 to 1). */
export interface LightStyle {
  rangeFt: number;
  color: string;
  intensity: number;
}

export interface LightPreset extends LightStyle {
  label: string;
  title: string;
}

/** Common light sources, with their full reach (bright plus dim) from the 2024 rules */
export const LIGHT_PRESETS: LightPreset[] = [
  {
    label: 'Candle',
    rangeFt: 10,
    color: '#ffc46b',
    intensity: 0.7,
    title: 'Candle: 5 ft bright light and 5 ft dim, warm',
  },
  {
    label: 'Torch',
    rangeFt: 40,
    color: '#ffa94d',
    intensity: 0.85,
    title: 'Torch: 20 ft bright light and 20 ft dim, orange',
  },
  {
    label: 'Lamp',
    rangeFt: 45,
    color: '#ffd58a',
    intensity: 0.85,
    title: 'Lamp: 15 ft bright light and 30 ft dim, warm',
  },
  {
    label: 'Lantern',
    rangeFt: 60,
    color: '#ffe2a8',
    intensity: 0.9,
    title: 'Hooded lantern: 30 ft bright light and 30 ft dim',
  },
  {
    label: 'Magic',
    rangeFt: 40,
    color: '#d6e4ff',
    intensity: 0.9,
    title: 'Light (the cantrip) or a magical glow: 20 ft bright light and 20 ft dim, cool white',
  },
];

export const DEFAULT_LIGHT: LightStyle = LIGHT_PRESETS[1];

/** Longest reach the Walls tool's field takes, in feet */
export const MAX_LIGHT_FT = 600;

/** How dark a map is where no light reaches: the colour the map is multiplied by. */
export const DARKNESS_LEVELS: { label: string; ambient: string; title: string }[] = [
  { label: 'Daylight', ambient: NO_DARKNESS, title: 'No darkness: the map as it is; lights change nothing' },
  { label: 'Dim', ambient: '#a6abb8', title: 'Dim: a cloudy day, or a room with some light from outside' },
  { label: 'Dark', ambient: '#5f6676', title: 'Dark: dusk, or a dim cellar; the lights stand out' },
  { label: 'Night', ambient: '#2f3545', title: 'Night: only what the lights reach is clear' },
  { label: 'Pitch black', ambient: '#0b0c12', title: 'Pitch black: a dungeon with no light but the lights' },
];

/** The darkness level `ambient` is, or null for another colour (one from the map's file). */
export const darknessLabel = (ambient: string) =>
  DARKNESS_LEVELS.find((level) => level.ambient === ambient)?.label ?? null;

/**
 * Map pixels per foot: from the grid, or without one, as if the map were
 * 150 ft across its longer side (thirty 5 ft squares), so a torch is a
 * sensible size until the grid is measured.
 */
export function pixelsPerFoot(grid: MapGrid | null, media: Size | null): number {
  if (grid && grid.cell > 0 && grid.feetPerCell > 0) return grid.cell / grid.feetPerCell;
  return media ? Math.max(media.w, media.h) / 150 : 10;
}
