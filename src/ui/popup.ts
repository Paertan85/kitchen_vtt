// Shared by the dropdown menu and the popover: places a popup below the
// button that opened it (above, when there is no room below), or beside it for
// a button in the tool rail, keeps it on
// screen, focuses its first button, and closes it on an outside click,
// Escape, or when the window loses focus. Listeners exist only while open.

import { useEffect, useLayoutEffect, useState, type RefObject } from 'react';

export function useAnchoredPopup(
  open: boolean,
  close: () => void,
  anchorRef: RefObject<HTMLElement | null>,
  popupRef: RefObject<HTMLElement | null>,
  /** Below the anchor from its left or right edge, or beside it (to its right, from its top up) */
  align: 'left' | 'right' | 'beside' = 'left',
): { top: number; left: number } | null {
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    const element = popupRef.current;
    if (!open || !element) return;
    const place = () => {
      const anchor = anchorRef.current?.getBoundingClientRect();
      if (!anchor) return;
      const popup = element.getBoundingClientRect();
      let left = align === 'right' ? anchor.right - popup.width : anchor.left;
      const below = anchor.bottom + 4;
      let top = below + popup.height > window.innerHeight - 8 ? anchor.top - popup.height - 4 : below;
      if (align === 'beside') {
        left = anchor.right + 4;
        top = Math.min(anchor.top, window.innerHeight - popup.height - 8);
      }
      const next = {
        top: Math.max(8, top),
        left: Math.min(Math.max(8, left), window.innerWidth - popup.width - 8),
      };
      setPosition((current) =>
        current && current.top === next.top && current.left === next.left ? current : next,
      );
    };
    place();
    // What it says can change while it is open: the help follows the tool
    const observer = new ResizeObserver(place);
    observer.observe(element);
    return () => observer.disconnect();
  }, [open, align, anchorRef, popupRef]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!popupRef.current?.contains(target) && !anchorRef.current?.contains(target)) close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      // A dialog opened over it closes first
      const dialog = document.querySelector('[aria-modal="true"]');
      if (event.key === 'Escape' && (!dialog || dialog.contains(popupRef.current))) {
        event.stopPropagation();
        close();
        anchorRef.current?.focus();
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', close);
    };
  }, [open, close, anchorRef, popupRef]);

  useEffect(() => {
    if (!open) setPosition(null);
    // Unless a field in it took the focus as it opened (autoFocus)
    else if (!popupRef.current?.contains(document.activeElement))
      popupRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [open, popupRef]);

  return position;
}
