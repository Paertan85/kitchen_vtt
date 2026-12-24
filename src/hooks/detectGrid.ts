// The grid printed on the map on screen, looked for once when the GM asks to
// fit a grid to the image size: a shrunk copy of its picture is read back, and
// lib/gridDetect.ts finds the lines in it. The copy is let go at once.

import { detectCell } from '../lib/gridDetect';

/** The shrunk copy's longest side: enough to keep a thin line, small enough to read in a moment */
const LONGEST_SIDE = 2048;
/** Drawing a larger picture than this shrunk could hold the window up for seconds */
const MAX_PIXELS = 64_000_000;

/** The size of its printed squares in map pixels, or null when no grid is clear. */
export function detectGridCell(media: HTMLImageElement | HTMLVideoElement): number | null {
  const [width, height] =
    media instanceof HTMLVideoElement
      ? [media.videoWidth, media.videoHeight]
      : [media.naturalWidth, media.naturalHeight];
  if (!width || !height || width * height > MAX_PIXELS) return null;
  const scale = Math.min(1, LONGEST_SIDE / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(media, 0, 0, canvas.width, canvas.height);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const brightness = new Uint8Array(canvas.width * canvas.height);
    for (let i = 0; i < brightness.length; i++) {
      brightness[i] = (data[i * 4] * 77 + data[i * 4 + 1] * 150 + data[i * 4 + 2] * 29) >> 8;
    }
    const cell = detectCell(brightness, canvas.width, canvas.height);
    return cell && (cell * width) / canvas.width;
  } catch (err) {
    console.error('Could not look for a grid on the map.', err);
    return null;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
