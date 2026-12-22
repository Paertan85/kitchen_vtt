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
import { slipped, upright, type Orientation, type Size } from '../lib/geometry';
import { ctrlHeld } from '../lib/platform';
import { mediaUrlOf } from '../lib/media';
import { arrangeTokens, nameInside, placeToken, TOKEN_STYLES, tokenAt, tokenMinRadius } from '../lib/tokens';
import type { TokenEdits } from '../hooks/useTokens';
import { useItemDrag } from '../hooks/useItemDrag';

/** What the library's cards carry when one is dragged onto the map: the picture's id */
export const TOKEN_DRAG_TYPE = 'application/x-kitchen-vtt-token';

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
  // The token being dragged, where it would be dropped
  const [dragged, setDragged] = useState<{ id: string; center: Point } | null>(null);
  // Whether players may be seeing it move (Settings → Show tokens moving)
  const liveRef = useRef(false);
  const drag = useItemDrag<MapToken>({
    enabled: editable,
    toMapPoint,
    place: (token, point, event) => placeToken(point, token.radius, grid, snap !== ctrlHeld(event)),
    onMove: (token, center) => {
      setDragged({ id: token.id, center });
      liveRef.current = true;
      onDragMove(token.id, center);
    },
    onDrop: (token, center) => {
      if (center.x === token.x && center.y === token.y) return;
      edits.move(token.id, center);
      liveRef.current = false;
      onDragEnd(true);
    },
    onEnd: () => {
      // Players see one put back, or whose drag was cut short, where it was
      if (liveRef.current) onDragEnd(false);
      liveRef.current = false;
      setDragged(null);
    },
  });
  // A right press on a token, removed when the button comes up unmoved
  const removeRef = useRef<{ id: string; from: Point } | null>(null);
  const clipId = useClipId();
  const minRadius = tokenMinRadius(displayScale);
  // Where each is drawn, the dragged one where it would be dropped
  const shown = arrangeTokens(
    tokens.map((token) => (dragged?.id === token.id ? { ...token, ...dragged.center } : token)),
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
    // From where it is kept, not where it is drawn: a small drag of a token
    // sharing its spot then snaps back onto the same spot
    drag.begin(event, pressed.token, pressed.token);
  };

  const handlePointerUp = (event: React.PointerEvent<SVGSVGElement>) => {
    const remove = removeRef.current;
    removeRef.current = null;
    if (remove && event.button === 2 && event.type === 'pointerup') {
      if (!slipped(remove.from, { x: event.clientX, y: event.clientY })) edits.remove(remove.id);
      return;
    }
    drag.end(event);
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
      onPointerMove={editable ? drag.move : undefined}
      onPointerUp={editable ? handlePointerUp : undefined}
      onPointerCancel={editable ? handlePointerUp : undefined}
      onLostPointerCapture={drag.end}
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
