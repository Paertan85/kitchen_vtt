// Keys: their names as the person's keyboard shows them, and who gets a key
// press (a text field or a shortcut). On a Mac, Cmd stands in for
// Ctrl and Option for Alt (the app accepts both), and full screen is the
// system's Ctrl+Cmd+F rather than F11.

export const IS_MAC = /Mac/i.test(navigator.platform);

/** Ctrl held, or Cmd on a Mac: the key that snaps to the grid, and zooms with the wheel. */
export const ctrlHeld = (event: { ctrlKey: boolean; metaKey: boolean }) => event.ctrlKey || event.metaKey;

/** The keys that move a slider. */
const SLIDER_KEYS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'];

/**
 * True when a key press should go to a text field rather than a shortcut. A
 * slider or checkbox only takes the keys that change it, so the shortcuts
 * still work after using one. `key` is left out for a paste.
 */
const isTypingTarget = (target: EventTarget | null, key?: string) => {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement && target.type === 'range')
    return key !== undefined && SLIDER_KEYS.includes(key);
  if (target instanceof HTMLInputElement && target.type === 'checkbox') return key === ' ';
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
};

/**
 * True when the window's shortcuts (and paste) should leave a key press
 * alone: it goes to a text field, or a modal dialog is open. A popover or a
 * menu isn't modal, so the shortcuts still work while one is open.
 */
export const shortcutsPaused = (target: EventTarget | null, key?: string) =>
  isTypingTarget(target, key) || document.querySelector('[aria-modal="true"]') !== null;

/**
 * Delete or Backspace pressed in the library panel: it removes the panel's
 * selected entry (MapLibraryPanel), so the map's tools leave it alone.
 */
export const deletesInLibrary = (event: KeyboardEvent) =>
  (event.key === 'Delete' || event.key === 'Backspace') &&
  event.target instanceof Element &&
  event.target.closest('#library-panel') !== null;

/** A shortcut written for Windows, as a Mac user would press it. */
export function keyLabel(text: string): string {
  if (!IS_MAC) return text;
  return text
    .replace(/\bCtrl\+Shift\+I\b/g, 'Option+Cmd+I')
    .replace(/\bCtrl\b/g, 'Cmd')
    .replace(/\bAlt\b/g, 'Option')
    .replace(/\bF11\b/g, 'Ctrl+Cmd+F');
}
