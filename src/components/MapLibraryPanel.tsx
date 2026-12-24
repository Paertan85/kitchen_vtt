// The library sidebar: maps and handouts in two tabs, and token pictures in a
// third while the Tokens tool is shown. Cards show a thumbnail, the name and
// whether players can see it; everything else lives in the card's menu, so the
// list stays calm. Files dropped on it, or pictures pasted in the window
// (Ctrl+V), go to the open tab. Delete (or Backspace) in the panel removes the
// open tab's selected entry, after asking, instead of what is selected on the map.

import React, { memo, useEffect, useRef, useState } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { Button } from '../ui/controls';
import { Menu, type MenuItem } from '../ui/Menu';
import { HelpButton } from './HelpButton';
import { gridSquares } from '../lib/grid';
import { UVTT_EXTENSIONS } from '../lib/scene';
import { keyLabel, shortcutsPaused } from '../lib/platform';
import { drawThumbnail, toDataUrl } from '../lib/thumbnail';
import { mediaUrlOf } from '../lib/media';
import { TOKEN_PICTURE_TYPES } from '../lib/tokenPicture';
import { tokenSizeLabel } from '../lib/tokens';
import { TOKEN_DRAG_TYPE } from './TokensLayer';
import type { GmLibrary, GmPlayerScreen, GmTokens, OrientationChange } from '../hooks/useGmController';

interface MapLibraryPanelProps {
  /** The maps and handouts, which are selected, and what can be done with them */
  library: GmLibrary;
  /** The token pictures, in the Tokens tab while the Tokens tool is shown */
  tokens: GmTokens;
  /** Cards are marked Live only while the player screen is open, in Blackout's red while it is covered */
  playerScreen: GmPlayerScreen;
  /** Hidden panels keep their state (such as the open tab) */
  hidden: boolean;
}

type Tab = 'maps' | 'handouts' | 'tokens';

const TAB_NAMES: Record<Tab, string> = { maps: 'Maps', handouts: 'Handouts', tokens: 'Tokens' };

/** Whether a file's name says it is a Universal VTT file (.dd2vtt, .uvtt, .df2vtt). */
const isUvttName = (name: string) => UVTT_EXTENSIONS.includes(name.split('.').pop()?.toLowerCase() ?? '');

type ListProps = Pick<MapLibraryPanelProps, 'library' | 'playerScreen'>;

// Memoized: the GM window re-renders on every frame of a drag, and the list
// of cards never depends on that
export const MapLibraryPanel = memo(function MapLibraryPanel({
  library,
  tokens,
  playerScreen,
  hidden,
}: MapLibraryPanelProps) {
  const [chosenTab, setTab] = useState<Tab>('maps');
  const [filesOver, setFilesOver] = useState(false);
  const tabs: Tab[] = tokens.shown ? ['maps', 'handouts', 'tokens'] : ['maps', 'handouts'];
  // The Tokens tab goes with the tool; the panel then shows the maps
  const tab = tabs.includes(chosenTab) ? chosenTab : 'maps';
  const isMaps = tab === 'maps';
  const pickerRef = useRef<HTMLInputElement>(null);

  const hasFiles = (event: React.DragEvent) => event.dataTransfer.types.includes('Files');

  // Ctrl+V anywhere in the window but a text field or a dialog: a screenshot,
  // a picture copied from a web page, or picture, video or Universal VTT files
  // copied in a file manager.
  // Pasting a copied fog room takes the key before this (FogRoomsLayer).
  const { pasteMaps, pasteHandouts } = library;
  const { addPictures } = tokens;
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (shortcutsPaused(event.target)) return;
      // A Universal VTT file has no picture type: its name tells
      const files = Array.from(event.clipboardData?.files ?? []).filter(
        (file) =>
          file.type.startsWith('image/') || (isMaps && (file.type === 'video/webm' || isUvttName(file.name))),
      );
      if (files.length === 0) return;
      event.preventDefault();
      if (isMaps) pasteMaps(files);
      else if (tab === 'tokens') addPictures(files);
      else pasteHandouts(files);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [isMaps, tab, pasteMaps, pasteHandouts, addPictures]);

  const count = (name: Tab) =>
    name === 'maps'
      ? library.maps.length
      : name === 'handouts'
        ? library.handouts.length
        : tokens.pictures.length;
  // The other tabs' names, which widen the panel as they would if open
  const otherNames = tabs
    .filter((name) => name !== tab)
    .flatMap((name) =>
      (name === 'maps' ? library.maps : name === 'handouts' ? library.handouts : tokens.pictures).map(
        (entry) => entry.name,
      ),
    );

  return (
    // As wide as the longest name needs, between 244 px and 288 px. 244 px fits
    // "Grid 32.5 × 32.5, Rotated" beside the thumbnail on one line: 137 px of
    // text, 56 px of thumbnail and 51 px of gap, padding, borders and scrollbar.
    // Only names widen it, those of both tabs (NameWidths), so it keeps its
    // width when the tab changes; details, the empty list's text and a name
    // being renamed take the width they are given (w-0 min-w-full).
    <aside
      id="library-panel"
      className={`${hidden ? 'hidden' : 'flex'} min-h-0 w-max min-w-[244px] max-w-72 shrink-0 flex-col border-r border-line bg-panel`}
    >
      {/* No title row: the window's title names the app, and the tabs line up
        with the toolbar. The help button sits beside the tabs, not among them */}
      <div className="flex h-12 shrink-0 items-center border-b border-line px-2">
        <div role="tablist" aria-label="Library" className="flex h-full">
          {tabs.map((name) => {
            const selected = tab === name;
            return (
              <button
                key={name}
                role="tab"
                aria-selected={selected}
                onClick={() => setTab(name)}
                // Closer together with three, so they fit the panel's width
                className={`-mb-px flex items-center border-b-2 text-[13px] font-medium transition-colors ${
                  tabs.length > 2 ? 'gap-1 px-1' : 'gap-1.5 px-3'
                } ${selected ? 'border-accent text-ink' : 'border-transparent text-muted hover:text-ink'}`}
              >
                {TAB_NAMES[name]}
                <span className="tabular-nums text-muted">{count(name)}</span>
              </button>
            );
          })}
        </div>
        <span className="ml-auto">
          <HelpButton topic={tab === 'tokens' ? 'tokenLibrary' : tab} />
        </span>
      </div>

      <div
        role="tabpanel"
        // The scrollbar's room is kept even with no scrollbar, so a long list
        // doesn't make the panel wider
        className={`min-h-0 flex-1 overflow-y-auto p-2 [scrollbar-gutter:stable] ${filesOver ? 'bg-accent/5 outline-dashed outline-2 -outline-offset-4 outline-accent' : ''}`}
        onDragOver={(event) => {
          if (!hasFiles(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
          setFilesOver(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFilesOver(false);
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Delete' && event.key !== 'Backspace') return;
          // Not while a name is renamed
          if (event.target instanceof HTMLInputElement) return;
          const id = isMaps
            ? library.selectedMapId
            : tab === 'tokens'
              ? tokens.selectedPictureId
              : library.selectedHandoutId;
          // Kept from the window's shortcuts, which would remove what is selected on the map
          event.preventDefault();
          event.stopPropagation();
          if (!id) return;
          if (isMaps) library.removeMap(id);
          else if (tab === 'tokens') tokens.removePicture(id);
          else library.removeHandout(id);
        }}
        onDrop={(event) => {
          if (!hasFiles(event)) return;
          event.preventDefault();
          setFilesOver(false);
          const files = Array.from(event.dataTransfer.files);
          if (isMaps) library.dropMaps(files);
          else if (tab === 'tokens') tokens.addPictures(files);
          else library.dropHandouts(files);
        }}
      >
        {isMaps ? (
          <MapList library={library} playerScreen={playerScreen} />
        ) : tab === 'tokens' ? (
          <TokenList tokens={tokens} hasMap={library.currentMapId !== null} />
        ) : (
          <HandoutList library={library} playerScreen={playerScreen} />
        )}
        <NameWidths names={otherNames} />
      </div>

      <div className="shrink-0 border-t border-line p-2">
        {tab === 'tokens' ? (
          <>
            <Button className="w-full" onClick={() => pickerRef.current?.click()}>
              Add tokens…
            </Button>
            {/* The pictures are read here, to shrink them before they are kept */}
            <input
              ref={pickerRef}
              type="file"
              multiple
              accept={TOKEN_PICTURE_TYPES.join(',')}
              aria-label="Token pictures"
              className="hidden"
              onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? []);
                event.currentTarget.value = '';
                if (files.length > 0) tokens.addPictures(files);
              }}
            />
          </>
        ) : (
          <Button className="w-full" onClick={isMaps ? library.addMaps : library.addHandouts}>
            {isMaps ? 'Add maps…' : 'Add handouts…'}
          </Button>
        )}
      </div>
    </aside>
  );
});

// ─── Maps ─────────────────────────────────────────────────────────────────────

const MAP_DRAG_TYPE = 'application/x-kitchen-vtt-map';

function MapList({ library, playerScreen }: ListProps) {
  const { maps, currentMapId, selectedMapId } = library;
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);

  if (library.loading && maps.length === 0) return <EmptyState title="Loading library…" />;
  if (maps.length === 0) {
    return (
      <EmptyState
        title="No maps yet"
        body={keyLabel(
          'Add images or WebM videos, drop them here, or paste a picture with Ctrl+V. Each map remembers its fog, zoom and framing.',
        )}
      />
    );
  }

  const moveMap = (sourceId: string, targetId: string) => {
    const ids = maps.map((entry) => entry.id);
    const from = ids.indexOf(sourceId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0 || from === to) return;
    const [moved] = ids.splice(from, 1);
    ids.splice(to, 0, moved);
    library.reorderMaps(ids);
  };

  const endDrag = () => {
    setDraggingId(null);
    setDropTargetId(null);
  };

  return (
    <ul className="flex flex-col gap-1" aria-label="Maps">
      {maps.map((map, index) => {
        const isCurrent = map.id === currentMapId;
        const orient = (change: OrientationChange) => library.changeOrientation(map.id, change);
        const menu: MenuItem[] = [
          { label: 'Load', onSelect: () => library.loadMap(map.id), disabled: isCurrent },
          { label: 'Rename', onSelect: () => setRenamingId(map.id) },
          { label: 'Set map grid…', onSelect: () => library.measureMapGrid(map.id) },
          { label: 'Import walls…', onSelect: () => library.importMapWalls(map.id) },
          {
            label: 'Rotate left',
            separated: true,
            onSelect: () => orient({ rotation: (map.rotation + 270) % 360 }),
          },
          { label: 'Rotate right', onSelect: () => orient({ rotation: (map.rotation + 90) % 360 }) },
          {
            label: 'Mirror left to right',
            checked: map.mirrorHorizontal,
            onSelect: () => orient({ mirrorHorizontal: !map.mirrorHorizontal }),
          },
          {
            label: 'Mirror top to bottom',
            checked: map.mirrorVertical,
            onSelect: () => orient({ mirrorVertical: !map.mirrorVertical }),
          },
          { label: 'Remove…', danger: true, separated: true, onSelect: () => library.removeMap(map.id) },
        ];
        const details: Detail[] = [
          map.mediaType === 'video' ? 'Video' : null,
          // Plain like the other facts: a map without a grid isn't an error, and
          // what needs a grid says so when it is used
          map.grid ? `Grid ${gridSquares(map.grid, map.width, map.height) ?? 'set'}` : 'Grid not set',
          map.rotation ? `Rotated ${map.rotation}°` : null,
          map.mirrorHorizontal || map.mirrorVertical ? 'Mirrored' : null,
        ].filter((detail) => detail !== null);
        return (
          <li
            key={map.id}
            draggable={renamingId !== map.id}
            onDragStart={(event) => {
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData(MAP_DRAG_TYPE, map.id);
              setDraggingId(map.id);
            }}
            onDragOver={(event) => {
              if (!draggingId || draggingId === map.id) return;
              event.preventDefault();
              event.stopPropagation();
              setDropTargetId(map.id);
            }}
            onDrop={(event) => {
              const sourceId = event.dataTransfer.getData(MAP_DRAG_TYPE);
              if (!sourceId) return;
              event.preventDefault();
              event.stopPropagation();
              moveMap(sourceId, map.id);
              endDrag();
            }}
            onDragEnd={endDrag}
            // The line is where the map lands: below the card when it comes from above it
            className={`${draggingId === map.id ? 'opacity-40' : ''} ${
              dropTargetId !== map.id
                ? ''
                : maps.findIndex((entry) => entry.id === draggingId) < index
                  ? 'shadow-[0_2px_0_0_var(--color-accent)]'
                  : 'shadow-[0_-2px_0_0_var(--color-accent)]'
            }`}
          >
            <Card
              name={map.name}
              selected={map.id === selectedMapId}
              live={
                playerScreen.playerOpen &&
                (playerScreen.held ? playerScreen.held.mapId === map.id : isCurrent)
              }
              covered={playerScreen.blackout || !!playerScreen.slideshow}
              details={details}
              thumb={<Thumb id={map.id} kind="map" image={map.mediaType === 'image'} width={map.width} />}
              renaming={renamingId === map.id}
              onRename={(name) => {
                setRenamingId(null);
                if (name && name !== map.name) library.renameMap(map.id, name);
              }}
              onClick={() => library.selectMap(map.id)}
              onDoubleClick={() => library.loadMap(map.id)}
              menu={menu}
              hint={isCurrent ? null : 'Double-click to load'}
            />
          </li>
        );
      })}
    </ul>
  );
}

// ─── Handouts ─────────────────────────────────────────────────────────────────

function HandoutList({ library, playerScreen }: ListProps) {
  const { handouts, selectedHandoutId } = library;
  const { activeHandoutId } = playerScreen;
  const [renamingId, setRenamingId] = useState<string | null>(null);
  if (handouts.length === 0) {
    return (
      <EmptyState
        title="No handouts yet"
        body={keyLabel(
          'Add letters, portraits or clues, drop images here, or paste a screenshot with Ctrl+V. Double-click one to show it on the player screen.',
        )}
      />
    );
  }
  return (
    <ul className="flex flex-col gap-1" aria-label="Handouts">
      {handouts.map((handout) => {
        const isActive = handout.id === activeHandoutId;
        return (
          <li key={handout.id}>
            <Card
              name={handout.name}
              selected={handout.id === selectedHandoutId}
              live={playerScreen.playerOpen && isActive}
              covered={playerScreen.blackout || !!playerScreen.slideshow}
              details={handout.rotation ? [`Rotated ${handout.rotation}°`] : []}
              thumb={<Thumb id={handout.id} kind="handout" image width={handout.width} />}
              renaming={renamingId === handout.id}
              renameLabel="Handout name"
              onRename={(name) => {
                setRenamingId(null);
                if (name && name !== handout.name) library.renameHandout(handout.id, name);
              }}
              onClick={() => library.selectHandout(handout.id)}
              onDoubleClick={() => library.toggleHandout(handout)}
              hint={`Double-click to ${isActive ? 'hide' : 'show'}`}
              menu={[
                {
                  label: isActive ? 'Hide from player screen' : 'Show on player screen',
                  onSelect: () => library.toggleHandout(handout),
                },
                { label: 'Rename', onSelect: () => setRenamingId(handout.id) },
                { label: 'Rotate right', onSelect: () => library.rotateHandout(handout.id) },
                {
                  label: 'Remove…',
                  danger: true,
                  separated: true,
                  onSelect: () => library.removeHandout(handout.id),
                },
              ]}
            />
          </li>
        );
      })}
    </ul>
  );
}

// ─── Tokens ───────────────────────────────────────────────────────────────────

function TokenList({ tokens, hasMap }: { tokens: GmTokens; hasMap: boolean }) {
  const { pictures, selectedPictureId } = tokens;
  const [renamingId, setRenamingId] = useState<string | null>(null);
  if (pictures.length === 0) {
    return (
      <EmptyState
        title="No tokens yet"
        body={keyLabel(
          'Add pictures for tokens, drop them here, or paste one with Ctrl+V. Then drag a token onto the map. Plain tokens, with no picture, are added from the toolbar.',
        )}
      />
    );
  }
  return (
    <ul className="flex flex-col gap-1" aria-label="Tokens">
      {pictures.map((picture) => {
        const size = picture.squares ? tokenSizeLabel(picture.squares) : null;
        return (
          <li
            key={picture.id}
            draggable={renamingId !== picture.id && hasMap}
            onDragStart={(event) => {
              event.dataTransfer.effectAllowed = 'copy';
              event.dataTransfer.setData(TOKEN_DRAG_TYPE, picture.id);
              tokens.selectPicture(picture.id);
            }}
          >
            <Card
              name={picture.name}
              selected={picture.id === selectedPictureId}
              live={false}
              covered={false}
              details={size ? [size] : []}
              thumb={
                <span className="h-10 w-14 shrink-0 overflow-hidden rounded-xs border border-line bg-ground">
                  <img
                    src={mediaUrlOf(picture.id)}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    draggable={false}
                    className="h-full w-full object-contain"
                  />
                </span>
              }
              renaming={renamingId === picture.id}
              renameLabel="Token name"
              onRename={(name) => {
                setRenamingId(null);
                if (name && name !== picture.name) tokens.renamePicture(picture.id, name);
              }}
              onClick={() => tokens.selectPicture(picture.id)}
              onDoubleClick={() => tokens.placePicture(picture.id)}
              hint={
                hasMap
                  ? 'Drag onto the map, or double-click to put one in the player view'
                  : 'Load a map to put tokens on it'
              }
              menu={[
                {
                  label: 'Put on the map',
                  onSelect: () => tokens.placePicture(picture.id),
                  disabled: !hasMap,
                },
                { label: 'Rename', onSelect: () => setRenamingId(picture.id) },
                {
                  label: 'Remove…',
                  danger: true,
                  separated: true,
                  onSelect: () => tokens.removePicture(picture.id),
                },
              ]}
            />
          </li>
        );
      })}
    </ul>
  );
}

// ─── Shared pieces ────────────────────────────────────────────────────────────

/** A short fact under a card's name. */
type Detail = string;

interface CardProps {
  name: string;
  selected: boolean;
  /** Visible to players right now: marked Live */
  live: boolean;
  /** A blackout or the slideshow covers the player screen, so Live is the Blackout button's red */
  covered: boolean;
  details: Detail[];
  thumb: React.ReactNode;
  menu: MenuItem[];
  /** What a double-click does, after the details in the tooltip; null when nothing */
  hint: string | null;
  renaming?: boolean;
  /** The rename field's accessible name; Map name unless given */
  renameLabel?: string;
  onRename?: (name: string) => void;
  onClick: () => void;
  onDoubleClick: () => void;
}

function Card(props: CardProps) {
  return (
    <div
      className={`group relative flex items-center gap-2.5 rounded border p-1.5 ${
        props.selected ? 'border-accent/70 bg-raised' : 'border-transparent hover:bg-raised'
      }`}
    >
      <button
        type="button"
        onClick={props.onClick}
        onDoubleClick={props.onDoubleClick}
        // The name shows on the card; the tooltip tells the rest
        aria-label={props.name}
        title={[props.details.join(', '), props.hint].filter(Boolean).join(' · ') || undefined}
        className="flex min-w-0 flex-1 items-center gap-2.5 text-left outline-hidden"
      >
        {props.thumb}
        <span className="flex min-w-0 flex-1 flex-col">
          {props.renaming ? (
            <>
              <RenameField
                initial={props.name}
                label={props.renameLabel ?? 'Map name'}
                onDone={(name) => props.onRename?.(name)}
              />
              {/* Keeps the panel as wide as the name made it while it is renamed */}
              <span
                aria-hidden="true"
                className="invisible h-0 overflow-hidden whitespace-nowrap text-[13px] font-medium"
              >
                {props.name}
              </span>
            </>
          ) : (
            <span className="truncate text-[13px] font-medium text-ink">{props.name}</span>
          )}
          {(props.live || props.details.length > 0) && (
            // Up to two lines, so the facts aren't cut off while there is room
            // for them; they don't widen the panel, only the name does
            <span className="line-clamp-2 w-0 min-w-full text-xs text-muted">
              {/* The accent, like the border of the selected card */}
              {props.live && (
                <span className={`font-medium ${props.covered ? 'text-crimson-bright' : 'text-accent'}`}>
                  Live
                </span>
              )}
              {props.live && props.details.length > 0 && ' · '}
              {props.details.map((detail, index) => (
                <React.Fragment key={index}>
                  {index > 0 && ', '}
                  {detail}
                </React.Fragment>
              ))}
            </span>
          )}
        </span>
      </button>
      <Menu
        align="right"
        items={props.menu}
        // Over the end of the text rather than beside it, so the hidden button
        // takes no room; on the card's own background, which hides the text
        // beneath it
        trigger={(trigger) => (
          <span
            className={`absolute top-1/2 right-1 -translate-y-1/2 rounded bg-raised focus-within:opacity-100 group-hover:opacity-100 ${
              trigger['aria-expanded'] ? 'opacity-100' : 'opacity-0'
            }`}
          >
            <Button
              {...trigger}
              tone="quiet"
              square
              aria-label={`Options for ${props.name}`}
              className="h-7 w-7"
            >
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </span>
        )}
      />
    </div>
  );
}

function RenameField({
  initial,
  label,
  onDone,
}: {
  initial: string;
  label: string;
  onDone: (name: string) => void;
}) {
  const [value, setValue] = useState(initial);
  const doneRef = useRef(false);
  const finish = (name: string) => {
    if (doneRef.current) return;
    doneRef.current = true;
    onDone(name.trim());
  };
  return (
    <input
      autoFocus
      value={value}
      aria-label={label}
      onChange={(event) => setValue(event.target.value)}
      onFocus={(event) => event.currentTarget.select()}
      onBlur={() => finish(value)}
      onClick={(event) => event.stopPropagation()}
      // Selects a word; on the card it would load the map
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === 'Enter') finish(value);
        if (event.key === 'Escape') finish(initial);
      }}
      className="h-6 w-0 min-w-full rounded-sm border border-accent bg-ground px-1 text-[13px] text-ink outline-hidden"
    />
  );
}

/**
 * The other tab's names, laid out as a card lays them out but with no height,
 * so they widen the panel as they would if that tab were open. Only names:
 * no thumbnails are loaded for them.
 */
function NameWidths({ names }: { names: string[] }) {
  return (
    <div aria-hidden="true" className="invisible h-0 overflow-hidden">
      {names.map((name, index) => (
        // A card's border, padding, thumbnail (w-14) and gap, then the name
        <div key={index} className="flex gap-2.5 border p-1.5">
          <span className="w-14 shrink-0" />
          <span className="whitespace-nowrap text-[13px] font-medium">{name}</span>
        </div>
      ))}
    </div>
  );
}

function EmptyState({ title, body }: { title: string; body?: string }) {
  return (
    // Takes the panel's width rather than widening it
    <div className="w-0 min-w-full px-4 py-10 text-center">
      <p className="text-[13px] font-medium text-ink">{title}</p>
      {body && <p className="mt-1.5 text-xs leading-relaxed text-muted">{body}</p>}
    </div>
  );
}

// Thumbnails are small PNGs, cached for the session and loaded only once their
// card scrolls into view
const thumbCache = new Map<string, string | null>();

/** Drop a removed map's or handout's thumbnail from the cache. */
export const forgetThumb = (id: string) => thumbCache.delete(id);

/**
 * Draw a thumbnail the main process couldn't make (GIF, WebP and BMP
 * images), show it, and have it kept for next time.
 */
async function drawAndKeepThumb(id: string, kind: 'map' | 'handout', width: number) {
  const api = window.electronAPI;
  const media = kind === 'map' ? await api?.loadMapMedia(id) : await api?.loadHandoutMedia(id);
  const png = media ? await drawThumbnail(media, width) : null;
  if (!png) return null;
  void api?.saveThumb(id, new Uint8Array(await png.arrayBuffer()));
  return toDataUrl(png);
}

function Thumb({
  id,
  kind,
  image,
  width,
}: {
  id: string;
  kind: 'map' | 'handout';
  /** An image, which can be drawn when it has no thumbnail yet (not a video) */
  image: boolean;
  /** The image's own width, 0 when unknown */
  width: number;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [url, setUrl] = useState<string | null | undefined>(() => thumbCache.get(id));

  useEffect(() => {
    if (url !== undefined) return;
    const element = ref.current;
    if (!element) return;
    let cancelled = false;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      const api = window.electronAPI;
      const request = kind === 'map' ? api?.loadMapThumb(id) : api?.loadHandoutThumb(id);
      void request?.then(async (loaded) => {
        const thumb = loaded ?? (image ? await drawAndKeepThumb(id, kind, width) : null);
        thumbCache.set(id, thumb);
        if (!cancelled) setUrl(thumb);
      });
    });
    observer.observe(element);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [id, kind, image, width, url]);

  return (
    <span ref={ref} className="h-10 w-14 shrink-0 overflow-hidden rounded-xs border border-line bg-ground">
      {url && <img src={url} alt="" draggable={false} className="h-full w-full object-cover" />}
    </span>
  );
}
