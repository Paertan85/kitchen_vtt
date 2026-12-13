// Tokens on the map: drawn in the GM window, over the fog so the GM can work
// with them anywhere, and on the player screen under the fog (TokenShapes),
// so players don't see a token in a fogged part of the map. In the GM window
// they show in every tool; in the Tokens tool they can be moved and changed:
//
//   drag a token            moves it (snapped to the grid while Snap is on;
//                           Ctrl does the opposite of Snap for that drag)
//   click a token           selects it: its name, colour and size show in the
//                           toolbar, and changing them changes it
//   right-click a token     removes it (when the button comes up unmoved: a
//                           right-drag pans a zoomed-in GM view)
//   click the map           deselects
//
// New tokens come from the library (dragged onto the map, or double-clicked)
// and the toolbar's Plain token; the toolbar sizes them. Delete is handled
// with the stage's other keys, and the wheel zooms the GM view.
//
// A static SVG in map coordinates inside the rotated map container, so it
// turns with the map. A picture is mirrored back when the map is, so its art
// never reads backwards, and names are turned back upright, as the markers'
// letters are. A drag re-renders only this layer and moves the token (which is
// then saved and sent to players) once, when it is dropped; with Settings →
// Show tokens moving as you drag them, the position also goes to players once
// per animation frame (onDragMove). Nothing is mounted on a map without tokens
// outside the Tokens tool. Every picture is the library's small copy, decoded
// once by the browser however many tokens show it.
//
// Both windows draw tokens as arrangeTokens lays them out: larger under
// smaller, and on a map with a grid tokens of one size on one spot share it.
// The GM window hits and drags a token where it is drawn.

import React, { memo, useId, useRef, useState } from 'react';
import type { MapGrid, MapToken, PlayerToken, Point } from '../types/map';
import { slipped, type Orientation, type Size } from '../lib/geometry';
import { ctrlHeld } from '../lib/platform';
import { mediaUrlOf } from '../lib/media';
import { arrangeTokens, nameInside, placeToken, TOKEN_STYLES, tokenAt, tokenMinRadius } from '../lib/tokens';
import type { TokenEdits } from '../hooks/useTokens';

/** What the library's cards carry when one is dragged onto the map: the picture's id */
export const TOKEN_DRAG_TYPE = 'application/x-kitchen-vtt-token';

/**
 * The SVG transform that undoes the map's turn and mirroring about `at`, so
 * a name reads upright. The map's container is rotated after it is mirrored,
 * so this mirrors back after turning back.
 */
const upright = (at: Point, { rotation, mirrorHorizontal, mirrorVertical }: Orientation) =>
  `translate(${at.x} ${at.y}) scale(${mirrorHorizontal ? -1 : 1} ${mirrorVertical ? -1 : 1}) rotate(${-rotation}) translate(${-at.x} ${-at.y})`;

/** A picture's transform: mirrored back with the map, then turned as the token is. */
const pictureTransform = (token: PlayerToken, { mirrorHorizontal, mirrorVertical }: Orientation) =>
  `translate(${token.x} ${token.y}) scale(${mirrorHorizontal ? -1 : 1} ${mirrorVertical ? -1 : 1}) rotate(${token.rotation}) translate(${-token.x} ${-token.y})`;

interface ShapeOptions {
  orientation: Orientation;
  /** Screen px per map px, so lines and names keep a size on screen */
  scale: number;
  /** The smallest a name is drawn, in screen pixels */
  minNamePx: number;
  /** The id of the round clip path (objectBoundingBox) in the same SVG */
  clipId: string;
  /** The library's pictures: a token of one that is gone is drawn as a plain token */
  hasPicture: (pictureId: string) => boolean;
}

/** One token: a picture (round with a ring, or as it is), or a plain disc; greyed and crossed out when defeated. */
function TokenShape({
  token,
  radius,
  options,
  hidden = false,
  selected = false,
}: {
  token: PlayerToken;
  /** As it is drawn: never smaller than tokenMinRadius */
  radius: number;
  options: ShapeOptions;
  /** GM window: players don't see it, so it is faint and dashed */
  hidden?: boolean;
  selected?: boolean;
}) {
  const { orientation, scale, minNamePx, clipId } = options;
  const picture = token.tokenId && options.hasPicture(token.tokenId) ? token.tokenId : null;
  const ringed = !picture || token.color !== 'none';
  const { rgb } = TOKEN_STYLES[token.color];
  const inside = nameInside(token, !picture);
  // Dark on a white disc, else white edged in black
  const darkName = inside && token.color === 'white';
  const fontSize = Math.max(radius * (inside ? 0.9 : 0.42), minNamePx / scale);
  const box = { x: token.x - radius, y: token.y - radius, width: radius * 2, height: radius * 2 };
  return (
    <g
      data-token={token.id}
      data-token-name={token.name}
      data-hidden={hidden || undefined}
      data-defeated={token.defeated || undefined}
      opacity={hidden ? 0.45 : token.defeated ? 0.6 : undefined}
    >
      <g style={token.defeated ? { filter: 'grayscale(1)' } : undefined}>
        {picture ? (
          <image
            href={mediaUrlOf(picture)}
            {...box}
            transform={pictureTransform(token, orientation)}
            preserveAspectRatio={ringed ? 'xMidYMid slice' : 'xMidYMid meet'}
            clipPath={ringed ? `url(#${clipId})` : undefined}
          />
        ) : (
          <circle cx={token.x} cy={token.y} r={radius} fill={`rgb(${rgb})`} />
        )}
        {ringed && (
          <>
            {/* A dark edge under the coloured one, so it stands out on light and dark maps alike */}
            <circle
              cx={token.x}
              cy={token.y}
              r={radius}
              fill="none"
              stroke="rgb(0 0 0 / 0.6)"
              strokeWidth={5}
              vectorEffect="non-scaling-stroke"
            />
            <circle
              cx={token.x}
              cy={token.y}
              r={radius}
              fill="none"
              stroke={picture ? `rgb(${rgb})` : 'rgb(255 255 255 / 0.85)'}
              strokeWidth={2.5}
              vectorEffect="non-scaling-stroke"
            />
          </>
        )}
      </g>
      {token.defeated && (
        <path
          d={`M${token.x - radius * 0.7} ${token.y - radius * 0.7}L${token.x + radius * 0.7} ${token.y + radius * 0.7}M${token.x + radius * 0.7} ${token.y - radius * 0.7}L${token.x - radius * 0.7} ${token.y + radius * 0.7}`}
          stroke="rgb(220 38 38)"
          strokeWidth={Math.max(radius * 0.14, 3 / scale)}
          strokeLinecap="round"
        />
      )}
      {token.name && (
        <text
          x={token.x}
          y={inside ? token.y : token.y + radius + fontSize * 0.75}
          transform={upright(token, orientation)}
          textAnchor="middle"
          dominantBaseline={inside ? 'central' : 'hanging'}
          fontSize={fontSize}
          fontWeight={600}
          className="pointer-events-none font-sans select-none"
          fill={darkName ? 'rgb(24 24 27)' : 'white'}
          stroke={darkName ? 'rgb(255 255 255 / 0.6)' : 'rgb(0 0 0 / 0.75)'}
          strokeWidth={fontSize * (inside ? 0.08 : 0.14)}
          strokeLinejoin="round"
          paintOrder="stroke"
        >
          {token.name}
        </text>
      )}
      {(hidden || selected) && (
        <circle
          data-token-selected={selected || undefined}
          cx={token.x}
          cy={token.y}
          r={radius + 5 / scale}
          fill="none"
          className={selected ? 'stroke-ink' : 'stroke-muted'}
          strokeWidth={1.5}
          strokeDasharray={selected ? '5 4' : '2 3'}
          vectorEffect="non-scaling-stroke"
        />
      )}
    </g>
  );
}

/** The round clip a ringed picture is cut to, sized to each picture's box. */
const RoundClip = ({ id }: { id: string }) => (
  <defs>
    <clipPath id={id} clipPathUnits="objectBoundingBox">
      <circle cx={0.5} cy={0.5} r={0.5} />
    </clipPath>
  </defs>
);

/** Ids from useId, without the colons that would need escaping inside url() */
const useClipId = () => `token-clip-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;

/**
 * The player screen's tokens: drawn only, under the fog. Pictures the player
 * window can't find (a picture removed from the library) are never sent as
 * pictures: the GM window sends those tokens as plain ones.
 */
export const TokenShapes = memo(function TokenShapes({
  tokens,
  media,
  orientation,
  zoom,
  share,
  drag,
}: {
  tokens: PlayerToken[];
  media: Size;
  orientation: Orientation;
  /** Screen px per map px */
  zoom: number;
  /** Tokens of one size on one spot share it (a map with a grid) */
  share: boolean;
  /** A token being dragged, where it is now (Settings → Show tokens moving as you drag them) */
  drag: { id: string; x: number; y: number } | null;
}) {
  const clipId = useClipId();
  if (tokens.length === 0) return null;
  const options: ShapeOptions = {
    orientation,
    scale: zoom,
    // Names read across the table
    minNamePx: 16,
    clipId,
    hasPicture: () => true,
  };
  const minRadius = tokenMinRadius(zoom);
  return (
    <svg
      aria-label="Tokens"
      // Clipped to the map, as the fog covers only the map: a token at its edge,
      // or its name, mustn't show in the space beyond it
      className="pointer-events-none absolute inset-0 h-full w-full overflow-hidden"
      viewBox={`0 0 ${media.w} ${media.h}`}
      preserveAspectRatio="none"
    >
      <RoundClip id={clipId} />
      {arrangeTokens(
        tokens.map((token) => (drag?.id === token.id ? { ...token, x: drag.x, y: drag.y } : token)),
        share,
      ).map(({ token, x, y, radius }) => (
        <TokenShape
          key={token.id}
          token={{ ...token, x, y }}
          radius={Math.max(minRadius, radius)}
          options={options}
        />
      ))}
    </svg>
  );
});

interface TokensLayerProps {
  tokens: MapToken[];
  media: Size;
  grid: MapGrid | null;
  orientation: Orientation;
  /** Screen px per map px */
  displayScale: number;
  /** The Tokens tool: tokens can be moved and changed, not just seen */
  editable: boolean;
  selectedId: string | null;
  /** Whether a drag keeps to the grid's squares (Snap, on a map with a grid); Ctrl does the opposite */
  snap: boolean;
  /** The library's pictures: a token of one that is gone is drawn as a plain token */
  hasPicture: (pictureId: string) => boolean;
  /** Client coordinates → map natural pixels */
  toMapPoint: (clientX: number, clientY: number) => Point | null;
  edits: TokenEdits;
  /** Where a dragged token is now, each time it moves (for players, with the setting on) */
  onDragMove: (id: string, center: Point) => void;
  /** A drag ended; `moved`: it was dropped somewhere new, so the tokens change */
  onDragEnd: (moved: boolean) => void;
}

interface Drag {
  pointerId: number;
  id: string;
  /** From the pointer to the token's centre when it was pressed, map px */
  offset: Point;
  /** Where it was pressed, screen px */
  from: Point;
  /** Where it would be dropped; null until the mouse has moved far enough to be a drag */
  center: Point | null;
}

// Memoized: the GM window re-renders on every frame of a player frame drag
export const TokensLayer = memo(function TokensLayer({
  tokens,
  media,
  grid,
  orientation,
  displayScale,
  editable,
  selectedId,
  snap,
  hasPicture,
  toMapPoint,
  edits,
  onDragMove,
  onDragEnd,
}: TokensLayerProps) {
  const [drag, setDrag] = useState<Drag | null>(null);
  // A right press on a token, removed when the button comes up unmoved
  const removeRef = useRef<{ id: string; from: Point } | null>(null);
  const clipId = useClipId();
  const minRadius = tokenMinRadius(displayScale);
  // Where each is drawn, the dragged one where it would be dropped
  const shown = arrangeTokens(
    tokens.map((token) => (drag?.id === token.id && drag.center ? { ...token, ...drag.center } : token)),
    grid !== null,
  );
  // Hit where and at the size it is drawn, with its edge
  const hit = (point: Point) => tokenAt(shown, point, 2 / displayScale, minRadius);

  if (!editable && tokens.length === 0) return null;

  const handlePointerDown = (event: React.PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0 && event.button !== 2) return;
    const point = toMapPoint(event.clientX, event.clientY);
    if (!point) return;
    event.preventDefault();
    const pressed = hit(point);
    removeRef.current = null;
    if (event.button === 2) {
      if (pressed) removeRef.current = { id: pressed.token.id, from: { x: event.clientX, y: event.clientY } };
      return;
    }
    edits.select(pressed?.token.id ?? null);
    if (!pressed) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({
      pointerId: event.pointerId,
      id: pressed.token.id,
      // From where it is kept, not where it is drawn: a small drag of a token
      // sharing its spot then snaps back onto the same spot
      offset: { x: pressed.token.x - point.x, y: pressed.token.y - point.y },
      from: { x: event.clientX, y: event.clientY },
      center: null,
    });
  };

  const handlePointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (!drag.center && !slipped(drag.from, { x: event.clientX, y: event.clientY })) return;
    const point = toMapPoint(event.clientX, event.clientY);
    const token = tokens.find((entry) => entry.id === drag.id);
    if (!point || !token) return;
    const center = placeToken(
      { x: point.x + drag.offset.x, y: point.y + drag.offset.y },
      token.radius,
      grid,
      snap !== ctrlHeld(event),
    );
    if (drag.center && center.x === drag.center.x && center.y === drag.center.y) return;
    setDrag({ ...drag, center });
    onDragMove(drag.id, center);
  };

  const handlePointerUp = (event: React.PointerEvent<SVGSVGElement>) => {
    const remove = removeRef.current;
    removeRef.current = null;
    if (remove && event.button === 2 && event.type === 'pointerup') {
      if (!slipped(remove.from, { x: event.clientX, y: event.clientY })) edits.remove(remove.id);
      return;
    }
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const token = tokens.find((entry) => entry.id === drag.id);
    // A cancelled drag (the window lost the mouse) leaves the token where it was
    const moved =
      !!drag.center &&
      !!token &&
      event.type !== 'pointercancel' &&
      (drag.center.x !== token.x || drag.center.y !== token.y);
    if (moved && drag.center) edits.move(drag.id, drag.center);
    if (drag.center) onDragEnd(moved);
    setDrag(null);
  };

  const options: ShapeOptions = { orientation, scale: displayScale, minNamePx: 11, clipId, hasPicture };
  return (
    <svg
      aria-label={editable ? 'Tokens' : undefined}
      aria-hidden={editable ? undefined : 'true'}
      className={`absolute inset-0 h-full w-full overflow-visible ${editable ? '' : 'pointer-events-none'}`}
      viewBox={`0 0 ${media.w} ${media.h}`}
      preserveAspectRatio="none"
      onPointerDown={editable ? handlePointerDown : undefined}
      onPointerMove={editable ? handlePointerMove : undefined}
      onPointerUp={editable ? handlePointerUp : undefined}
      onPointerCancel={editable ? handlePointerUp : undefined}
      onContextMenu={(event) => event.preventDefault()}
    >
      <RoundClip id={clipId} />
      {shown.map(({ token, x, y, radius }) => (
        <TokenShape
          key={token.id}
          token={{ ...token, x, y }}
          radius={Math.max(minRadius, radius)}
          options={options}
          hidden={token.hidden}
          selected={editable && token.id === selectedId}
        />
      ))}
    </svg>
  );
});
