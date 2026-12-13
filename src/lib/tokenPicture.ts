// Token pictures as the library keeps them: shrunk here, in the GM window,
// to at most MAX_TOKEN_PICTURE pixels across and encoded as a PNG, before
// they go to the main process. Every token showing a picture then draws this
// small copy, never the original file, which isn't kept.

import { encodePng } from './png';
import { MAX_TOKEN_PICTURE } from './tokens';

/** The image types a token picture can be made from */
export const TOKEN_PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp'];

/** A file's name without its extension, as a token picture's name. */
export const pictureName = (fileName: string) => fileName.replace(/\.[^.]+$/, '').trim() || 'Token';

/** An image's own size, turned by its EXIF orientation as the browser shows it; read without drawing it. */
function naturalSize(url: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
    image.onerror = () => reject(new Error('Not an image'));
    image.src = url;
  });
}

// One picture at a time, so dropping many large images never decodes them all at once
let queue: Promise<unknown> = Promise.resolve();

/** The picture in `file` as a token picture's PNG bytes; null when it can't be read. */
export function shrinkTokenPicture(file: Blob): Promise<Uint8Array | null> {
  const run = queue.then(async () => {
    const url = URL.createObjectURL(file);
    try {
      const { width, height } = await naturalSize(url);
      if (width === 0 || height === 0) return null;
      const scale = Math.min(1, MAX_TOKEN_PICTURE / Math.max(width, height));
      const bitmap = await createImageBitmap(file, {
        resizeWidth: Math.max(1, Math.round(width * scale)),
        resizeHeight: Math.max(1, Math.round(height * scale)),
        resizeQuality: 'high',
      });
      // Encoded in the worker the fog uses; the bitmap goes to it
      const png = await encodePng(bitmap);
      return new Uint8Array(await png.arrayBuffer());
    } catch (err) {
      console.warn('Could not read a token picture:', err);
      return null;
    } finally {
      URL.revokeObjectURL(url);
    }
  });
  queue = run.catch(() => undefined);
  return run;
}
