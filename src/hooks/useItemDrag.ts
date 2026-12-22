// Dragging one thing on the map by hand: a marker, a token, a spell area or
// its aiming handle. This keeps what every such drag needs the same way:
//
//   - a press that hardly moves stays a click
//   - the thing keeps its place under the pointer, wherever it was grabbed
//   - it is dropped where the button comes up, not where it was last drawn
//   - the drag ends exactly once: on release, when the window loses the
//     mouse, or when the layer stops being editable or goes away (Shift, Alt
//     or a tool key pressed while dragging)
//
// Finding what is under the pointer, snapping and drawing stay with each
// layer. The drag is kept in a ref: only what `onMove` changes re-renders.

import { useCallback, useEffect, useRef } from 'react';
import type { Point } from '../types/map';
import { slipped } from '../lib/geometry';

interface Drag<T> {
  item: T;
  pointerId: number;
  /** The element that has the mouse meanwhile */
  target: Element;
  /** From the pointer to the item's place when it was pressed, map px */
  offset: Point;
  /** Where it was pressed, screen px */
  from: Point;
  /** Where the item is now; null until the mouse has moved far enough to be a drag */
  at: Point | null;
}

export interface ItemDragOptions<T> {
  /** Whether things can be dragged now; a drag under way ends when it turns false. */
  enabled: boolean;
  /** Client coordinates → map natural pixels */
  toMapPoint: (clientX: number, clientY: number) => Point | null;
  /** Where the item goes with its place at `point`: snapped, or kept on the map. */
  place: (item: T, point: Point, event: React.PointerEvent) => Point;
  /** The item is somewhere new, still held. */
  onMove: (item: T, at: Point, event: React.PointerEvent) => void;
  /** Let go at `at`, somewhere new or not. */
  onDrop: (item: T, at: Point, event: React.PointerEvent) => void;
  /** The press is over: after `onDrop`, or without it for a click or a drag that was cut short. */
  onEnd: (item: T) => void;
}

export interface ItemDrag<T> {
  /** `item`, whose place is `center` (map px), was pressed. */
  begin: (event: React.PointerEvent, item: T, center: Point) => void;
  /** The pointer moved. Returns whether it is dragging, or may be about to. */
  move: (event: React.PointerEvent) => boolean;
  /** The button came up, or (pointercancel, lostpointercapture) the mouse was lost. */
  end: (event: React.PointerEvent) => void;
}

export function useItemDrag<T>(options: ItemDragOptions<T>): ItemDrag<T> {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const dragRef = useRef<Drag<T> | null>(null);

  const finish = useCallback((at: Point | null, event?: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    // First, as letting go of the mouse reports the capture lost
    dragRef.current = null;
    if (drag.target.hasPointerCapture(drag.pointerId)) drag.target.releasePointerCapture(drag.pointerId);
    if (at && event) optionsRef.current.onDrop(drag.item, at, event);
    optionsRef.current.onEnd(drag.item);
  }, []);

  /** Where the item goes for this event; null while it is still a click. */
  const placeAt = (drag: Drag<T>, event: React.PointerEvent): Point | null => {
    if (!drag.at && !slipped(drag.from, { x: event.clientX, y: event.clientY })) return null;
    const point = optionsRef.current.toMapPoint(event.clientX, event.clientY);
    if (!point) return drag.at;
    return optionsRef.current.place(
      drag.item,
      { x: point.x + drag.offset.x, y: point.y + drag.offset.y },
      event,
    );
  };

  const begin = (event: React.PointerEvent, item: T, center: Point) => {
    finish(null);
    const point = optionsRef.current.toMapPoint(event.clientX, event.clientY);
    if (!point) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      item,
      pointerId: event.pointerId,
      target: event.currentTarget,
      offset: { x: center.x - point.x, y: center.y - point.y },
      from: { x: event.clientX, y: event.clientY },
      at: null,
    };
  };

  const move = (event: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return false;
    const at = placeAt(drag, event);
    if (at && (!drag.at || at.x !== drag.at.x || at.y !== drag.at.y)) {
      drag.at = at;
      optionsRef.current.onMove(drag.item, at, event);
    }
    return true;
  };

  const end = (event: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (event.type === 'pointerup') finish(placeAt(drag, event), event);
    else finish(null);
  };

  const { enabled } = options;
  useEffect(() => {
    if (!enabled) finish(null);
  }, [enabled, finish]);
  useEffect(() => () => finish(null), [finish]);

  return { begin, move, end };
}
