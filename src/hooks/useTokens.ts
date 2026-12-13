// The tokens on the loaded map, and the Tokens tool's colour, size, selection
// and undo history. The tokens are part of the loaded map (useLoadedMap), so
// they are replaced whole when another map loads; the editing steps are
// lib/tokens.ts's. useGmController saves them with the map's view, a moment
// after each change, and sends players those they may see.
//
// Selecting a token makes its colour and size the tool's, so the toolbar
// shows them; changing either then changes the token too, and the next plain
// token is alike. The size is a creature size in squares on a map with a
// grid, else a radius in map pixels. A token of a library picture starts at
// the size the last one of that picture was given (the library keeps it).
//
// Every change goes through `commit`, which keeps the list from before it for
// undo: at most MAX_HISTORY steps, each a copy of at most MAX_TOKENS small
// objects, dropped when another map loads. Resizing or renaming one token
// again and again (wheel notches, typing its name) is one step.

import { useCallback, useMemo, useRef, useState } from 'react';
import type { MapGrid, MapToken, Point, TokenColor, TokenMeta } from '../types/map';
import {
  addToken,
  changeToken,
  clampTokenSize,
  cleanTokenRotation,
  DEFAULT_PLAIN_COLOR,
  DEFAULT_TOKEN_RADIUS,
  DEFAULT_TOKEN_SQUARES,
  MAX_TOKEN_NAME,
  MAX_TOKENS,
  newTokenId,
  nextTokenName,
  placeToken,
  removeToken,
  resizeToken,
  sameTokens,
  stepTokenSize,
  tokenRadius,
  tokenSize,
  withFlag,
} from '../lib/tokens';
import { notify } from '../ui/notify';

/** Undo steps kept for the loaded map's tokens */
const MAX_HISTORY = 50;

export type TokenFlag = 'hidden' | 'defeated' | 'nameShown';

export interface TokenEdits {
  /**
   * A token at `point` (on its squares, while snapping): of `picture`, at the
   * size its picture was last given, or a plain one of the tool's colour and
   * size. It is selected.
   */
  add: (picture: TokenMeta | null, point: Point) => void;
  /** Dropped at `center`, already placed on its squares */
  move: (id: string, center: Point) => void;
  remove: (id: string) => void;
  /** Its colour and size become the tool's; null deselects */
  select: (id: string | null) => void;
  /** Wheel notches over a token: it is selected and resized, a creature size (or 10 px) per notch */
  resize: (id: string, notches: number) => void;
  /** Wheel notches away from the tokens: the size of the next plain token */
  stepSize: (notches: number) => void;
  /** The tool's colour, and the selected token's ring (or disc) */
  setColor: (color: TokenColor) => void;
  /** The tool's size, and the selected token's */
  setSize: (size: number) => void;
  /** The selected token's name, as it is typed (the field trims it when it is left) */
  setName: (name: string) => void;
  /** Turns one of the selected token's yes-or-no fields on or off */
  setFlag: (flag: TokenFlag, on: boolean) => void;
  /** Turns the selected token 45° per step, clockwise for positive steps */
  rotate: (steps: number) => void;
}

/** Undo and redo for the tokens, shaped like the fog's and the markers' */
export interface TokenHistory {
  canUndo: boolean;
  canRedo: boolean;
  undo: () => void;
  redo: () => void;
}

interface History {
  /** The map the steps belong to */
  mapId: string | null;
  undo: MapToken[][];
  redo: MapToken[][];
  /** What the last step was, so repeating it adds no step (resizing one token); null: anything */
  lastKey: string | null;
}

export function useTokens(
  mapId: string | null,
  tokens: MapToken[],
  setTokens: (change: (current: MapToken[]) => MapToken[]) => void,
  grid: MapGrid | null,
  /** Whether tokens keep to the grid's squares (Snap, on a map with a grid) */
  snap: boolean,
  /** The library's token pictures, for a new token's name and size */
  pictures: TokenMeta[],
  /** Keep the size a token of a library picture was given, for the next one */
  rememberSize: (pictureId: string, size: number, onGrid: boolean) => void,
) {
  const [color, setColorState] = useState<TokenColor>(DEFAULT_PLAIN_COLOR);
  // Kept apart, so a map with a grid and one without each keep their own
  const [squares, setSquares] = useState(DEFAULT_TOKEN_SQUARES);
  const [radiusPx, setRadiusPx] = useState(DEFAULT_TOKEN_RADIUS);
  const [chosenId, setChosenId] = useState<string | null>(null);
  // A token removed, or one of another map, is no longer selected
  const selected = chosenId ? tokens.find((token) => token.id === chosenId) : undefined;
  const selectedId = selected ? selected.id : null;
  const size = grid ? squares : radiusPx;

  const historyRef = useRef<History>({ mapId, undo: [], redo: [], lastKey: null });
  if (historyRef.current.mapId !== mapId) historyRef.current = { mapId, undo: [], redo: [], lastKey: null };
  const [, setSteps] = useState(0);
  const counted = useCallback(() => setSteps((count) => count + 1), []);

  // Read by the edits, so they keep a fixed identity. `tokens` is updated
  // straight away by each change, so two in one frame build on each other.
  const latest = useRef({ tokens, grid, snap, color, size, selectedId, pictures, rememberSize });
  latest.current = { tokens, grid, snap, color, size, selectedId, pictures, rememberSize };

  const setSizeState = useCallback((next: number, mapGrid: MapGrid | null) => {
    if (mapGrid) setSquares(next);
    else setRadiusPx(next);
  }, []);

  /** Show `next` and save it, without a step of its own (undo and redo). */
  const show = useCallback(
    (next: MapToken[]) => {
      latest.current.tokens = next;
      setTokens(() => next);
      counted();
    },
    [setTokens, counted],
  );

  /** Change the tokens, keeping the list from before for undo. */
  const commit = useCallback(
    (change: (current: MapToken[]) => MapToken[], key: string | null = null) => {
      const before = latest.current.tokens;
      const after = change(before);
      if (sameTokens(before, after)) return;
      const history = historyRef.current;
      if (!key || key !== history.lastKey || history.undo.length === 0) {
        history.undo.push(before);
        if (history.undo.length > MAX_HISTORY) history.undo.shift();
      }
      history.lastKey = key;
      history.redo = [];
      show(after);
    },
    [show],
  );

  const edits = useMemo<TokenEdits>(() => {
    /** Change the selected token, if there is one */
    const changeSelected = (change: (token: MapToken) => MapToken, key: string | null = null) => {
      const { selectedId: id } = latest.current;
      if (id) commit((current) => changeToken(current, id, change), key);
    };
    const resizeTo = (id: string, next: number) => {
      const { grid: mapGrid, snap: snapping, tokens: current } = latest.current;
      commit(
        (list) => changeToken(list, id, (token) => resizeToken(token, next, mapGrid, snapping)),
        `size:${id}`,
      );
      const pictureId = current.find((token) => token.id === id)?.tokenId;
      if (pictureId) latest.current.rememberSize(pictureId, next, !!mapGrid);
    };
    const select = (id: string | null) => {
      const token = latest.current.tokens.find((entry) => entry.id === id);
      setChosenId(token ? token.id : null);
      if (!token) return;
      setColorState(token.color);
      setSizeState(tokenSize(token, latest.current.grid), latest.current.grid);
    };
    return {
      add: (picture, point) => {
        const {
          tokens: current,
          grid: mapGrid,
          snap: snapping,
          color: chosen,
          size: chosenSize,
        } = latest.current;
        if (current.length >= MAX_TOKENS) {
          notify(`A map can have up to ${MAX_TOKENS} tokens. Remove one to put down another.`, 'error');
          return;
        }
        const remembered = picture && (mapGrid ? picture.squares : picture.radius);
        const nextSize = picture
          ? clampTokenSize(remembered ?? (mapGrid ? 1 : DEFAULT_TOKEN_RADIUS), mapGrid)
          : chosenSize;
        const radius = tokenRadius(nextSize, mapGrid);
        const token: MapToken = {
          id: newTokenId(),
          ...(picture ? { tokenId: picture.id } : {}),
          ...placeToken(point, radius, mapGrid, snapping),
          radius,
          name: nextTokenName(current, picture?.name ?? ''),
          // A picture shows as it is until the GM gives it a ring
          color: picture ? 'none' : chosen,
          rotation: 0,
        };
        commit((list) => addToken(list, token));
        setChosenId(token.id);
        setColorState(token.color);
        setSizeState(nextSize, mapGrid);
      },
      move: (id, center) =>
        commit((current) => changeToken(current, id, (token) => ({ ...token, ...center }))),
      remove: (id) => commit((current) => removeToken(current, id)),
      select,
      resize: (id, notches) => {
        const { tokens: current, grid: mapGrid } = latest.current;
        const token = current.find((entry) => entry.id === id);
        if (!token) return;
        const next = stepTokenSize(tokenSize(token, mapGrid), notches, mapGrid);
        setChosenId(id);
        setColorState(token.color);
        setSizeState(next, mapGrid);
        resizeTo(id, next);
      },
      stepSize: (notches) => {
        const { size: current, grid: mapGrid } = latest.current;
        setSizeState(stepTokenSize(current, notches, mapGrid), mapGrid);
      },
      setColor: (next) => {
        setColorState(next);
        changeSelected((token) => ({ ...token, color: next }));
      },
      setSize: (next) => {
        const { selectedId: id, grid: mapGrid } = latest.current;
        const clean = clampTokenSize(next, mapGrid);
        setSizeState(clean, mapGrid);
        if (id) resizeTo(id, clean);
      },
      // Not trimmed while it is typed, or a space between two words couldn't be typed
      setName: (name) =>
        changeSelected(
          (token) => ({ ...token, name: name.slice(0, MAX_TOKEN_NAME) }),
          `name:${latest.current.selectedId}`,
        ),
      setFlag: (flag, on) => changeSelected((token) => withFlag(token, flag, on)),
      rotate: (steps) =>
        changeSelected((token) => ({ ...token, rotation: cleanTokenRotation(token.rotation + steps * 45) })),
    };
  }, [commit, setSizeState]);

  const undo = useCallback(() => {
    const history = historyRef.current;
    const previous = history.undo.pop();
    if (!previous) return;
    history.redo.push(latest.current.tokens);
    history.lastKey = null;
    show(previous);
  }, [show]);
  const redo = useCallback(() => {
    const history = historyRef.current;
    const next = history.redo.pop();
    if (!next) return;
    history.undo.push(latest.current.tokens);
    history.lastKey = null;
    show(next);
  }, [show]);
  const canUndo = historyRef.current.undo.length > 0;
  const canRedo = historyRef.current.redo.length > 0;
  const history = useMemo<TokenHistory>(
    () => ({ canUndo, canRedo, undo, redo }),
    [canUndo, canRedo, undo, redo],
  );

  return { color, size, radius: tokenRadius(size, grid), selected: selected ?? null, edits, history };
}
