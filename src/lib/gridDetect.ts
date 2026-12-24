// Finding the grid printed on a map: the distance at which straight lines
// repeat, the same across and down. It only gives Fit to image size a better
// place to start from; the GM still checks it against the map and saves it.
//
// Works on the brightness of a shrunk copy (hooks/detectGrid.ts makes it), so
// nothing here touches the DOM and tests can run it on numbers alone.

/** Smallest square looked for, in pixels of the shrunk copy: closer lines are texture */
const MIN_PERIOD = 10;
/** A grid shows at least this many lines each way */
const MIN_LINES = 5;
/** A single pixel counts for no more than this, so one strong edge in the art doesn't pass for a faint line all the way across */
const MAX_RESPONSE = 24;
/** The shrunk copy's longest side: enough to keep a thin line, small enough to read in a moment */
const LONGEST_SIDE = 2048;

/**
 * How many times smaller the copy is than the map: a whole number. Shrunk by a
 * little (2100 pixels to 2048), fine texture blurs and sharpens at a regular
 * distance, which looks like a grid.
 */
export const shrinkFactor = (width: number, height: number) =>
  Math.max(1, Math.ceil(Math.max(width, height) / LONGEST_SIDE));

/** How far a grid's lines must stand out from the rest of the map, each way, in standard errors */
const MIN_SCORE = 5;
/** The part of a grid's lines that must be seen: some lie under art or in the dark */
const MIN_SEEN = 0.6;

/**
 * How much of a line there is along each column of the picture (or, with the
 * strides swapped, each row): how far its pixels differ from both neighbours,
 * so a thin line counts and the edge of something large hardly does. The
 * neighbours are those beside it, or two pixels away for a line 2 or 3 wide.
 */
function lineProfile(
  brightness: ArrayLike<number>,
  across: number,
  down: number,
  strideAcross: number,
  strideDown: number,
): Float64Array {
  const profile = new Float64Array(across);
  for (let y = 0; y < down; y++) {
    const row = y * strideDown;
    for (let x = 2; x < across - 2; x++) {
      const at = row + x * strideAcross;
      const here = brightness[at];
      let response = 0;
      for (let away = strideAcross; away <= 2 * strideAcross; away += strideAcross) {
        const before = here - brightness[at - away];
        const after = here - brightness[at + away];
        // Lighter than both sides or darker than both
        if (before * after > 0) response = Math.max(response, Math.min(Math.abs(before), Math.abs(after)));
      }
      profile[x] += Math.min(MAX_RESPONSE, response);
    }
  }
  for (let x = 0; x < across; x++) profile[x] /= down;
  return profile;
}

/** The profile, with each place taking the strongest of it and its neighbours: a line rarely falls on one pixel exactly. */
function widened(profile: Float64Array): Float64Array {
  const out = new Float64Array(profile.length);
  for (let i = 0; i < profile.length; i++) {
    out[i] = Math.max(profile[i - 1] ?? 0, profile[i], profile[i + 1] ?? 0);
  }
  return out;
}

interface Spread {
  values: Float64Array;
  mean: number;
  deviation: number;
}

function spreadOf(values: Float64Array): Spread {
  let sum = 0;
  for (const value of values) sum += value;
  const mean = sum / values.length;
  let squares = 0;
  for (const value of values) squares += (value - mean) ** 2;
  return { values, mean, deviation: Math.sqrt(squares / values.length) };
}

/**
 * How clearly lines `period` apart stand out, at whichever offset shows them
 * best. In standard errors, which settles which multiple is the grid: every
 * second line of a grid stands out as much but there are half as many, and
 * with lines between the lines half of them aren't there.
 */
function scoreAt({ values, mean, deviation }: Spread, period: number): number {
  if (deviation === 0) return 0;
  let best = 0;
  for (let offset = 0; offset < period; offset++) {
    let sum = 0;
    let seen = 0;
    let lines = 0;
    for (let at = offset; Math.round(at) < values.length; at += period) {
      const value = values[Math.round(at)];
      sum += value;
      if (value > mean + deviation / 2) seen++;
      lines++;
    }
    if (lines < MIN_LINES || seen < lines * MIN_SEEN) continue;
    best = Math.max(best, ((sum / lines - mean) / deviation) * Math.sqrt(lines));
  }
  return best;
}

/**
 * The size of the squares printed on a `width` × `height` picture, in its own
 * pixels, or null when there is no clear grid. `brightness` has one value from
 * 0 to 255 for each pixel, row by row.
 */
export function detectCell(brightness: ArrayLike<number>, width: number, height: number): number | null {
  const shortest = Math.min(width, height);
  const longest = Math.max(width, height);
  if (brightness.length < width * height || shortest < MIN_PERIOD * MIN_LINES) return null;
  const columns = spreadOf(widened(lineProfile(brightness, width, height, 1, width)));
  const rows = spreadOf(widened(lineProfile(brightness, height, width, width, 1)));

  let best: { period: number; score: number } | null = null;
  const largest = shortest / MIN_LINES;
  // Each step moves the last line by about half a pixel
  for (let period = MIN_PERIOD; period <= largest; period += (0.5 * period) / longest) {
    const across = scoreAt(columns, period);
    if (across < MIN_SCORE) continue;
    const down = scoreAt(rows, period);
    if (down < MIN_SCORE) continue;
    const score = across + down;
    if (!best || score > best.score) best = { period, score };
  }
  return best?.period ?? null;
}
