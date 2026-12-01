// Time of day on the player screen, kept for each map. Dawn, dusk and night
// tint and darken the whole map, and the map's brightness darkens it further.
// Both make one colour the map is multiplied by (mix-blend-mode: multiply), so
// its texture and contrast show through instead of turning grey. Plain day at
// full brightness has no layer at all, so a map that doesn't use it costs
// nothing.
//
// Pure, with no DOM access, like grid.ts: the main process checks what
// arrives over IPC and from project files with these.

export type TimeOfDay = 'day' | 'dawn' | 'dusk' | 'night';

export const TIMES_OF_DAY: readonly TimeOfDay[] = ['day', 'dawn', 'dusk', 'night'];
export const DEFAULT_TIME_OF_DAY: TimeOfDay = 'day';

export const TIME_OF_DAY_LABELS: Record<TimeOfDay, string> = {
  day: 'Day',
  dawn: 'Dawn',
  dusk: 'Dusk',
  night: 'Night',
};

/** The colour each time multiplies the map by: white leaves it as it is. */
const TINTS: Record<TimeOfDay, readonly [number, number, number]> = {
  day: [255, 255, 255],
  // A pale rose
  dawn: [255, 205, 190],
  // Warm orange, a little darker
  dusk: [240, 160, 115],
  // Dark blue: colours fade, blues last
  night: [85, 105, 170],
};

export const isTimeOfDay = (value: unknown): value is TimeOfDay => TIMES_OF_DAY.includes(value as TimeOfDay);

/** The brightness slider's range: never black, up to the map as it is. */
export const MIN_BRIGHTNESS = 0.2;
export const MAX_BRIGHTNESS = 1;
export const DEFAULT_BRIGHTNESS = 1;

/** A brightness the slider could set, or undefined. */
export const parseBrightness = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= MIN_BRIGHTNESS && value <= MAX_BRIGHTNESS
    ? value
    : undefined;

/** Whether the map is shown as it is: no layer over it. */
export const isPlainDaylight = (time: TimeOfDay, brightness: number) =>
  time === 'day' && brightness >= MAX_BRIGHTNESS;

/** The CSS colour the map is multiplied by, or null for none. */
export function lightColor(time: TimeOfDay, brightness: number): string | null {
  if (isPlainDaylight(time, brightness)) return null;
  const [r, g, b] = TINTS[time].map((channel) => Math.round(channel * brightness));
  return `rgb(${r} ${g} ${b})`;
}
