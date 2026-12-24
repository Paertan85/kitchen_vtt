// The GM window's toolbar, above the map. The tools themselves are in the rail
// beside the map (ToolRail), as in image editors and other VTTs. One bar, so
// the map gets the rest of the window. Three parts:
//   left    always the same: undo and redo (the library panel button and the
//           tool's help are in the rail)
//   middle  the current tool's options (Photoshop's options bar): brush size,
//           the fog's ways of drawing and the whole-map menu, the effect
//           colours and Clear, the spell areas to add, how the Measure tool
//           counts, the markers' colour, size, letter and Clear, the
//           tokens' (TokenControls), or how the map's grid is shown and looks
//   right   always the same: what the players see (PlayerControls), and the
//           menu (☰): Settings, the welcome screen, shortcuts, project files
//           and the window, as GNOME's guidelines put them in an app's one
//           primary menu
//
// Always one line where it can be: the options take the room they need, and the
// player controls get the rest, showing icons only when it runs short (a CSS
// container query, so nothing is measured in JavaScript). Only in a very
// narrow window do the options wrap, within their own part.
//
// Buttons are borderless and choices sit in dark tracks, so the bar is grouped
// by spacing (Fluent's command bar). Options and toggles that are on get an
// accent outline (tone "on"). Tooltips read "Name (key): what it does."

import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, Menu as MenuIcon, Redo2, Undo2 } from 'lucide-react';
import { Button, ButtonGroup, Divider, Slider, inputClass } from '../ui/controls';
import { Menu } from '../ui/Menu';
import { Popover } from '../ui/Popover';
import { PlayerControls } from './PlayerControls';
import { TokenControls } from './TokenControls';
import type { FogShape, WallMode } from './MapStage';
import { DARKNESS_LEVELS, darknessLabel, LIGHT_PRESETS, type LightStyle } from '../lib/sceneLights';
import type { AreaShape, AreaSquaresMode, EffectKind, GridColor, GridShown } from '../types/map';
import { GRID_COLOR_LABELS, GRID_COLORS, GRID_WIDTHS, MOVEMENT_TITLES } from '../lib/grid';
import { OPACITY_MAX, OPACITY_MIN } from '../lib/settings';
import { AREA_LABELS, AREA_SHAPES, DEFAULT_AREA_FT, MAX_AREAS } from '../lib/areas';
import { EFFECT_KINDS, EFFECT_STYLES } from '../lib/effects';
import { PING_COLORS, PING_COLOR_STYLES, type PingTool } from '../lib/ping';
import {
  MARKER_COLORS,
  MARKER_RADIUS_STEP,
  MARKER_STYLES,
  MAX_MARKER_RADIUS,
  MAX_MARKER_SQUARES,
  MIN_MARKER_RADIUS,
  MIN_MARKER_SQUARES,
  typedMarkerLetter,
} from '../lib/markers';
import { keyLabel } from '../lib/platform';
import {
  BRUSH_STEP,
  MAX_BRUSH,
  MIN_BRUSH,
  type GmApp,
  type GmPlayerScreen,
  type GmPlayerView,
  type GmSettings,
  type GmTokens,
  type GmTools,
} from '../hooks/useGmController';

interface ToolbarProps {
  tools: GmTools;
  /** The Tokens tool's options */
  tokens: GmTokens;
  /** The settings it shows and changes beside the tools */
  settings: GmSettings;
  /** The commands of the menu (☰) */
  app: GmApp;
  playerView: GmPlayerView;
  playerScreen: GmPlayerScreen;
}

/** The Fog tool's ways of drawing, as the toolbar offers them. */
/** The View tool's pings: each takes the left button while on */
const PING_TOOLS: { ping: PingTool; label: string; title: string }[] = [
  {
    ping: 'circle',
    label: 'Circle',
    title:
      'Ping with a circle (P): click on the map to pulse a ring there, for the players too. P again, or Esc, drags the frame again.',
  },
  {
    ping: 'dot',
    label: 'Dot',
    title:
      'Ping with a dot (D): hold the left button and move over the map; players see the dot and a short trail behind it. D again, or Esc, drags the frame again.',
  },
];

const FOG_SHAPES: { shape: FogShape; label: string; title: string }[] = [
  {
    shape: 'brush',
    label: 'Brush',
    title: 'Brush: paint fog with a round brush. Left button reveals, right button covers.',
  },
  {
    shape: 'lasso',
    label: 'Lasso',
    title: 'Lasso (L): draw around an area. Left button reveals it all at once, right button covers it.',
  },
  {
    shape: 'rect',
    label: 'Rectangle',
    title:
      'Rectangle (R): drag a rectangle. Left button reveals it, right button covers it; Ctrl snaps it to the grid.',
  },
  {
    shape: 'rooms',
    label: 'Rooms',
    title:
      'Rooms: mark out rooms ahead of time, then reveal or cover each with one click. Only you see them; Ctrl snaps to the grid.',
  },
];

/** The Walls tool's ways of drawing */
const WALL_MODES: { mode: WallMode; label: string; title: string }[] = [
  {
    mode: 'select',
    label: 'Select',
    title:
      'Select: click a wall, door, window or light to select it, then drag it to move it, or drag a square handle to move that end (walls and doors that meet there move too). Delete removes it.',
  },
  {
    mode: 'wall',
    label: 'Wall',
    title:
      'Wall: click point by point to draw walls that join. Each point snaps to the end of a wall nearby or onto a wall, Ctrl to the grid; Shift keeps it to 45° steps. Right-click, Enter or a double-click finishes; a click on the first point closes the walls round.',
  },
  {
    mode: 'room',
    label: 'Room',
    title:
      'Room: drag a rectangle to wall in a room. Its corners snap to walls nearby, Ctrl to the grid. Draw a door in it with Door.',
  },
  {
    mode: 'door',
    label: 'Door',
    title: 'Door: drag along a wall to put a closed door in it. Click the door’s handle to open or close it.',
  },
  {
    mode: 'window',
    label: 'Window',
    title:
      'Window: drag along a wall to put a window in it. Light passes through it; the fog tools stop at it unless Settings lets the fog through windows.',
  },
  {
    mode: 'light',
    label: 'Light',
    title:
      'Light: click to put down a light as chosen beside, or drag out from its middle to set its reach; Ctrl puts it in the middle of a square. Drag a light to move it, in any mode. Lights show on the player screen where the map is dark.',
  },
];

/** Affected squares' modes, as the button names them and shows them */
const AREA_SQUARES_NAMES: Record<AreaSquaresMode, string> = {
  off: 'off',
  over: 'over the spell areas',
  only: 'squares only',
};
const AREA_SQUARES_TONES: Record<AreaSquaresMode, 'plain' | 'on' | 'active'> = {
  off: 'plain',
  over: 'on',
  only: 'active',
};

/** Show grid's modes, as the button names them and shows them */
const GRID_SHOWN_NAMES: Record<GridShown, string> = {
  off: 'off',
  players: 'on the player screen',
  both: 'on the player screen and here',
};
const GRID_SHOWN_TONES: Record<GridShown, 'plain' | 'on' | 'active'> = {
  off: 'plain',
  players: 'on',
  both: 'active',
};

/** What each grid colour is for, and its swatch: Invert's half white, half black */
const GRID_COLOR_TITLES: Record<GridColor, string> = {
  white: 'White lines, for dark maps',
  black: 'Black lines, for light maps',
  gray: 'Gray lines, for maps both light and dark',
  invert:
    'Invert: each pixel under a line turns toward its opposite colour, for maps that change from light to dark from room to room. Fades on mid-gray floors.',
};
const GRID_SWATCHES: Record<GridColor, string> = {
  white: 'rgb(255 255 255)',
  black: 'rgb(0 0 0)',
  gray: 'rgb(128 128 128)',
  invert: 'linear-gradient(90deg, rgb(255 255 255) 50%, rgb(0 0 0) 50%)',
};

/** Show grid, in the View and Grid tools: steps through its three modes, grey when off, outlined on the player screen, filled there and here too */
function ShowGridButton({ settings }: { settings: GmSettings }) {
  return (
    <Button
      tone={GRID_SHOWN_TONES[settings.showGrid]}
      aria-label={`Show grid: ${GRID_SHOWN_NAMES[settings.showGrid]}`}
      onClick={settings.stepShowGrid}
      title={`Show grid: ${GRID_SHOWN_NAMES[settings.showGrid]}. A click steps through off, the player screen, and the player screen and your window. The Grid tool sets how it looks.`}
    >
      Show grid
    </Button>
  );
}

/** The Grid tool's options: whether the map's grid shows, and how it looks in both windows. */
function GridControls({ tools, settings }: { tools: GmTools; settings: GmSettings }) {
  if (tools.measureNeedsGrid) {
    return (
      <span className="flex items-center gap-2 text-[13px] text-muted">
        This map has no grid yet.
        <Button onClick={tools.measureGrid}>Set grid</Button>
      </span>
    );
  }
  const percent = Math.round(settings.gridOpacity * 100);
  return (
    <>
      <ShowGridButton settings={settings} />
      <ButtonGroup track label="Grid colour">
        {GRID_COLORS.map((color) => (
          <Button
            key={color}
            square
            tone={settings.gridColor === color ? 'on' : 'plain'}
            aria-pressed={settings.gridColor === color}
            aria-label={GRID_COLOR_LABELS[color]}
            onClick={() => settings.change({ gridColor: color })}
            title={GRID_COLOR_TITLES[color]}
          >
            <span
              aria-hidden="true"
              className="h-4 w-4 rounded-full border border-line"
              style={{ background: GRID_SWATCHES[color] }}
            />
          </Button>
        ))}
      </ButtonGroup>
      <label
        className="flex items-center gap-2 pl-1 text-[13px] text-muted"
        title="Opacity: how strongly the grid's lines show"
      >
        Opacity
        <Slider
          label="Grid opacity"
          value={percent}
          min={OPACITY_MIN * 100}
          max={OPACITY_MAX * 100}
          step={5}
          onChange={(value, done) => settings.setOpacity('gridOpacity', value / 100, done)}
          className="w-20"
        />
        <span className="w-9 text-right tabular-nums text-ink">{percent} %</span>
      </label>
      <span className="flex items-center gap-2 pl-1 text-[13px] text-muted">
        Width
        <ButtonGroup track label="Grid line width">
          {GRID_WIDTHS.map((width) => (
            <Button
              key={width}
              square
              tone={settings.gridWidth === width ? 'on' : 'plain'}
              aria-pressed={settings.gridWidth === width}
              aria-label={`${width} px`}
              onClick={() => settings.change({ gridWidth: width })}
              title={`Lines ${width} pixel${width === 1 ? '' : 's'} of the screen wide, at any zoom`}
            >
              {width}
            </Button>
          ))}
        </ButtonGroup>
      </span>
      <Button
        tone="plain"
        onClick={tools.measureGrid}
        title="Set grid: measure the map's squares again, or line them up (also Menu (☰) → Set map grid…)"
      >
        Set grid
      </Button>
    </>
  );
}

/** Reaches the Light controls offer, in feet */
const LIGHT_REACHES = [5, 10, 15, 20, 30, 40, 45, 60, 90, 120];

/** Light colours to pick from: warm to cool, and a few magical ones */
const LIGHT_COLORS: { color: string; label: string }[] = [
  { color: '#ffc46b', label: 'Candle yellow' },
  { color: '#ffa94d', label: 'Torch orange' },
  { color: '#ffe2a8', label: 'Lamp white' },
  { color: '#ffffff', label: 'White' },
  { color: '#d6e4ff', label: 'Moonlight blue' },
  { color: '#8fe3a0', label: 'Eerie green' },
  { color: '#c9a0ff', label: 'Arcane purple' },
  { color: '#ff7a6b', label: 'Fire red' },
];

// Memoized: the GM window re-renders on every frame of a drag, and the toolbar
// never depends on that
export const Toolbar = memo(function Toolbar({
  tools,
  tokens,
  settings,
  app,
  playerView,
  playerScreen,
}: ToolbarProps) {
  const { hasMap, tool, shapesNeed } = tools;
  const layerName =
    tool === 'effect'
      ? 'effects'
      : tool === 'markers'
        ? 'marker'
        : tool === 'tokens'
          ? 'token'
          : tool === 'walls'
            ? 'wall'
            : 'fog';

  // The note beneath a shape button, when shapes can't be added yet
  const shapeAnchorRef = useRef<HTMLButtonElement | null>(null);
  const [shapeNote, setShapeNote] = useState<AreaShape | null>(null);
  const closeShapeNote = useCallback(() => setShapeNote(null), []);
  useEffect(() => {
    if (!shapesNeed) setShapeNote(null);
  }, [shapesNeed]);

  return (
    // Undo, redo and the menu keep their place whatever
    // happens; the tool's options and the player controls share the middle
    <div className="flex min-h-12 shrink-0 items-start gap-2 border-b border-line bg-panel px-3 py-2">
      {/* Always here, whatever the tool */}
      <div className="flex h-8 shrink-0 items-center gap-2">
        <ButtonGroup track label="History">
          <Button
            tone="plain"
            square
            onClick={tools.undo}
            disabled={!tools.canUndo}
            title={keyLabel(`Undo ${layerName} change (Ctrl+Z)`)}
            aria-label="Undo"
          >
            <Undo2 className="h-4 w-4" />
          </Button>
          <Button
            tone="plain"
            square
            onClick={tools.redo}
            disabled={!tools.canRedo}
            title={keyLabel(`Redo ${layerName} change (Ctrl+Y or Ctrl+Shift+Z)`)}
            aria-label="Redo"
          >
            <Redo2 className="h-4 w-4" />
          </Button>
        </ButtonGroup>
        <Divider />
      </div>

      <div className="flex min-w-0 flex-1 items-start gap-2">
        {/* The current tool's options (the tools themselves are in ToolRail). As
        wide as they are; they wrap only when the player controls are down to
        their icons and there still isn't room */}
        <div
          role="group"
          aria-label="Tool options"
          className="flex min-h-8 min-w-0 flex-[0_1_auto] flex-wrap items-center gap-2"
        >
          {/* In the Effects tool, and in the Fog tool whatever its way of drawing,
          so the fog's options don't move when it changes (Shift paints fog with
          the brush from any tool). Elsewhere the wheel with Shift, or [ and ],
          still size it. No number: the brush outline on the map shows the size */}
          {(tool === 'effect' || tool === 'fog') && (
            <label
              className="flex items-center gap-2 pl-1 text-[13px] text-muted"
              title={`Brush size ${tools.brushSize}: mouse wheel in the Fog and Effects tools (or while holding Shift), or [ and ]`}
            >
              Brush
              <input
                type="range"
                min={MIN_BRUSH}
                max={MAX_BRUSH}
                step={BRUSH_STEP}
                value={tools.brushSize}
                onChange={(event) => tools.setBrushSize(Number(event.target.value))}
                aria-label="Brush size"
                className="w-24 accent-accent"
              />
            </label>
          )}

          {tool === 'effect' && (
            <>
              <EffectKindPicker
                kind={tools.effectKind}
                onChange={tools.setEffectKind}
                title={(label) => `Paint ${label}`}
              />
              <Button
                tone="plain"
                onClick={tools.clearEffects}
                disabled={!tools.canClearEffects}
                title={keyLabel('Remove all effects from this map (undo with Ctrl+Z)')}
              >
                Clear
              </Button>
            </>
          )}
          {tool === 'shapes' && (
            <>
              <EffectKindPicker
                kind={tools.effectKind}
                onChange={tools.setEffectKind}
                title={(label) => `Make new spell areas, and the selected one, ${label}`}
              />
              <ButtonGroup track label="Add a spell area">
                {AREA_SHAPES.map((shape) => (
                  <Button
                    tone="plain"
                    key={shape}
                    aria-haspopup={shapesNeed ? 'dialog' : undefined}
                    aria-expanded={shapesNeed ? shapeNote === shape : undefined}
                    onClick={(event) => {
                      if (!shapesNeed) {
                        tools.addArea(shape);
                        return;
                      }
                      shapeAnchorRef.current = event.currentTarget;
                      setShapeNote((open) => (open === shape ? null : shape));
                    }}
                    title={`Add a ${DEFAULT_AREA_FT[shape]} ft ${AREA_LABELS[shape].toLowerCase()} in the middle of the player view. Drag its dot to move it; the mouse wheel over it resizes it, or type the size.`}
                  >
                    {AREA_LABELS[shape]}
                  </Button>
                ))}
              </ButtonGroup>
              {/* Steps through its three modes: grey when off, outlined over the
                areas, filled when only the squares show */}
              <Button
                tone={AREA_SQUARES_TONES[settings.areaSquares]}
                aria-label={`Affected squares: ${AREA_SQUARES_NAMES[settings.areaSquares]}`}
                onClick={settings.stepAreaSquares}
                title={`Affected squares: ${AREA_SQUARES_NAMES[settings.areaSquares]}. A click steps through off, the squares over the spell areas, and the squares alone without the areas’ shapes; players see them too. A square counts when at least half of it is covered. An emanation counts out from its creature's square as movement is, and leaves that square out.`}
              >
                Affected squares
              </Button>
              <Popover
                open={shapeNote !== null && shapesNeed !== null}
                onClose={closeShapeNote}
                anchorRef={shapeAnchorRef}
                label="Add a spell area"
              >
                {shapeNote && shapesNeed === 'grid' && (
                  <>
                    <p>
                      Spell areas are sized in feet, so this map needs its grid first. Set the grid and save
                      it, and the {AREA_LABELS[shapeNote].toLowerCase()} is added.
                    </p>
                    <div className="mt-3 flex justify-end">
                      <Button
                        tone="active"
                        onClick={() => {
                          setShapeNote(null);
                          tools.addArea(shapeNote);
                        }}
                      >
                        Set grid
                      </Button>
                    </div>
                  </>
                )}
                {shapesNeed === 'full' && (
                  <p>A map can have at most {MAX_AREAS} spell areas. Delete one to add another.</p>
                )}
              </Popover>
            </>
          )}
          {tool === 'markers' && (
            <>
              <ButtonGroup track label="Marker colour">
                {MARKER_COLORS.map((color) => (
                  <Button
                    key={color}
                    square
                    tone={tools.markerColor === color ? 'on' : 'plain'}
                    aria-pressed={tools.markerColor === color}
                    aria-label={MARKER_STYLES[color].label}
                    onClick={() => tools.setMarkerColor(color)}
                    title={`${MARKER_STYLES[color].label}: make new markers, and the selected one, ${MARKER_STYLES[color].label.toLowerCase()}`}
                  >
                    <span
                      aria-hidden="true"
                      className="h-4 w-4 rounded-full border border-black/40"
                      style={{ backgroundColor: `rgb(${MARKER_STYLES[color].rgb})` }}
                    />
                  </Button>
                ))}
              </ButtonGroup>
              {/* Squares on a map with a grid, else pixels of the map like the fog brush */}
              <label
                className="flex items-center gap-2 pl-1 text-[13px] text-muted"
                title={
                  tools.measureNeedsGrid
                    ? 'Marker size, in pixels of the map like the fog brush, so it zooms with the map. Mouse wheel: over a marker sizes it, elsewhere the next one.'
                    : 'Marker size in squares: 1 Medium or smaller, 2 Large, 3 Huge, 4 Gargantuan. Mouse wheel: over a marker sizes it, elsewhere the next one.'
                }
              >
                Size
                <input
                  type="range"
                  min={tools.measureNeedsGrid ? MIN_MARKER_RADIUS : MIN_MARKER_SQUARES}
                  max={tools.measureNeedsGrid ? MAX_MARKER_RADIUS : MAX_MARKER_SQUARES}
                  step={tools.measureNeedsGrid ? MARKER_RADIUS_STEP : 1}
                  value={tools.markerSize}
                  onChange={(event) => tools.setMarkerSize(Number(event.target.value))}
                  aria-label="Marker size"
                  className="w-24 accent-accent"
                />
                <span className="w-8 text-right tabular-nums text-ink">
                  {tools.measureNeedsGrid ? tools.markerSize : `${tools.markerSize}×${tools.markerSize}`}
                </span>
              </label>
              <label
                className="flex items-center gap-2 pl-1 text-[13px] text-muted"
                title={
                  tools.markerSelected
                    ? 'Letter: type a capital A to Z to show in the selected marker, so you know what it stands for. Empty: no letter.'
                    : 'Letter: a new marker gets the first letter not yet on the map. Select a marker to change its letter.'
                }
              >
                Letter
                <input
                  type="text"
                  aria-label="Marker letter"
                  value={tools.markerLetter}
                  disabled={!tools.markerSelected}
                  onFocus={(event) => event.currentTarget.select()}
                  onChange={(event) => {
                    const letter = typedMarkerLetter(event.target.value);
                    if (letter !== null) tools.setMarkerLetter(letter);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur();
                  }}
                  autoComplete="off"
                  spellCheck={false}
                  className={`${inputClass} w-9 text-center font-semibold uppercase disabled:opacity-40`}
                />
              </label>
              <Button
                tone="plain"
                onClick={tools.clearMarkers}
                disabled={!tools.canClearMarkers}
                title={keyLabel('Remove all markers from this map (undo with Ctrl+Z)')}
              >
                Clear
              </Button>
            </>
          )}
          {tool === 'tokens' && <TokenControls tokens={tokens} />}
          {tool === 'measure' &&
            (tools.measureNeedsGrid ? (
              <span className="flex items-center gap-2 text-[13px] text-muted">
                Measuring needs this map’s grid.
                <Button onClick={tools.measureGrid}>Set grid</Button>
              </span>
            ) : (
              <>
                <ButtonGroup track label="Measure">
                  <Button
                    tone={tools.measureStraight ? 'plain' : 'on'}
                    aria-pressed={!tools.measureStraight}
                    onClick={() => tools.setMeasureStraight(false)}
                    title={`Movement: counted in squares, from the middle of one to the middle of another; ${MOVEMENT_TITLES[settings.diagonalRule]}. Settings switches how diagonals count.`}
                  >
                    Movement
                  </Button>
                  <Button
                    tone={tools.measureStraight ? 'on' : 'plain'}
                    aria-pressed={tools.measureStraight}
                    onClick={() => tools.setMeasureStraight(true)}
                    title={keyLabel(
                      'Straight line: the distance as the crow flies, not counted in squares. Ctrl snaps the ends to square centres.',
                    )}
                  >
                    Straight line
                  </Button>
                </ButtonGroup>
                <Button
                  tone={settings.showRulerToPlayers ? 'on' : 'plain'}
                  aria-pressed={settings.showRulerToPlayers}
                  onClick={() => settings.setShowRulerToPlayers(!settings.showRulerToPlayers)}
                  title="Show players: the ruler appears on the player screen too, as you drag it."
                >
                  Show players
                </Button>
              </>
            ))}
          {tool === 'grid' && <GridControls tools={tools} settings={settings} />}
          {tool === 'walls' && <WallControls tools={tools} />}
          {(tool === 'view' || tool === 'fog') && (
            <>
              {tool === 'view' && (
                <ButtonGroup track label="Ping">
                  {PING_TOOLS.map(({ ping, label, title }) => (
                    <Button
                      key={ping}
                      tone={tools.pingTool === ping ? 'on' : 'plain'}
                      aria-pressed={tools.pingTool === ping}
                      disabled={!hasMap}
                      onClick={() => tools.togglePingTool(ping)}
                      title={keyLabel(title)}
                    >
                      {label}
                    </Button>
                  ))}
                </ButtonGroup>
              )}
              {tool === 'view' && tools.pingTool && (
                <ButtonGroup track label="Ping colour">
                  {PING_COLORS.map((color) => (
                    <Button
                      key={color}
                      square
                      tone={tools.pingColor === color ? 'on' : 'plain'}
                      aria-pressed={tools.pingColor === color}
                      aria-label={PING_COLOR_STYLES[color].label}
                      onClick={() => tools.setPingColor(color)}
                      title={`${PING_COLOR_STYLES[color].label} pings`}
                    >
                      <span
                        aria-hidden="true"
                        className="h-4 w-4 rounded-full border border-black/40"
                        style={{ backgroundColor: `rgb(${PING_COLOR_STYLES[color].rgb})` }}
                      />
                    </Button>
                  ))}
                </ButtonGroup>
              )}
              {tool === 'fog' && (
                <ButtonGroup track label="Fog drawing">
                  {FOG_SHAPES.map(({ shape, label, title }) => (
                    <Button
                      key={shape}
                      tone={tools.fogShape === shape ? 'on' : 'plain'}
                      aria-pressed={tools.fogShape === shape}
                      onClick={() => tools.setFogShape(shape)}
                      title={keyLabel(title)}
                    >
                      {label}
                    </Button>
                  ))}
                </ButtonGroup>
              )}
              <Menu
                items={[
                  { label: 'Reveal entire map', onSelect: tools.revealAll },
                  { label: 'Cover entire map', onSelect: tools.coverAll },
                ]}
                trigger={(trigger) => (
                  <Button
                    {...trigger}
                    tone="plain"
                    disabled={!hasMap}
                    title="Map: reveal or cover all of the map’s fog at once"
                  >
                    Map
                    <ChevronDown className="h-3.5 w-3.5 text-muted" />
                  </Button>
                )}
              />
              {tool === 'view' && <ShowGridButton settings={settings} />}
            </>
          )}
        </div>

        {/* What the players see: at the right, whatever the tool, in the room
          the options leave. A size container, so PlayerControls can tell how
          much room it has; never narrower than its icons-only form */}
        <div className="@container flex h-8 min-w-[24rem] flex-[1_0_24rem] items-center justify-end">
          <PlayerControls
            playerView={playerView}
            playerScreen={playerScreen}
            hasMap={hasMap}
            openSettings={app.openSettings}
          />
        </div>
      </div>

      <div className="flex h-8 shrink-0 items-center gap-2">
        <Divider />
        <Menu
          align="right"
          items={[
            { label: 'Settings…', onSelect: app.openSettings, hint: keyLabel('Ctrl+,') },
            { label: 'Set map grid…', onSelect: tools.measureGrid, disabled: !hasMap },
            {
              label: 'Move the player view when you let go',
              checked: settings.moveViewOnRelease,
              onSelect: () => settings.change({ moveViewOnRelease: !settings.moveViewOnRelease }),
              separated: true,
            },
            { label: 'Keyboard shortcuts…', onSelect: app.openShortcuts, hint: '?', separated: true },
            { label: 'Welcome…', onSelect: app.openWelcome },
            { label: 'New project…', onSelect: app.newProject, separated: true },
            { label: 'Export project…', onSelect: app.exportProject },
            { label: 'Import project…', onSelect: app.importProject },
            { label: 'Open library folder', onSelect: app.revealLibraryFolder },
            { label: 'Backups…', onSelect: app.openBackups },
            {
              label: 'Full screen',
              onSelect: app.toggleFullScreen,
              hint: keyLabel('F11'),
              separated: true,
            },
            { label: 'Reload', onSelect: app.reload, hint: keyLabel('Ctrl+R') },
            { label: 'Report a problem…', onSelect: app.openReport },
            { label: 'Developer tools', onSelect: app.toggleDevTools, hint: keyLabel('Ctrl+Shift+I') },
            { label: 'Quit', onSelect: app.quit, separated: true },
          ]}
          trigger={(trigger) => (
            <Button
              {...trigger}
              square
              tone="quiet"
              aria-label="Menu"
              title="Menu: settings, keyboard shortcuts, the welcome screen, project files and the window"
            >
              <MenuIcon className="h-4 w-4" />
            </Button>
          )}
        />
      </div>
    </div>
  );
});

/** Fire / poison / magic, as colour chips named in their tooltips (poison is hatched, so it isn't told by colour alone). */
function EffectKindPicker({
  kind,
  onChange,
  title,
}: {
  kind: EffectKind;
  onChange: (kind: EffectKind) => void;
  /** The button's tooltip, from the colour's name in lower case */
  title: (label: string) => string;
}) {
  return (
    <ButtonGroup track label="Effect">
      {EFFECT_KINDS.map((option) => (
        <Button
          key={option}
          square
          tone={kind === option ? 'on' : 'plain'}
          aria-pressed={kind === option}
          aria-label={EFFECT_STYLES[option].label}
          onClick={() => onChange(option)}
          title={`${EFFECT_STYLES[option].label}: ${title(EFFECT_STYLES[option].label.toLowerCase())}`}
        >
          <EffectSwatch kind={option} />
        </Button>
      ))}
    </ButtonGroup>
  );
}

/** A small colour chip, hatched like the paint for effects that use a hatch. */
function EffectSwatch({ kind }: { kind: EffectKind }) {
  const { color, hatch } = EFFECT_STYLES[kind];
  return (
    <span
      aria-hidden="true"
      className="h-4 w-4 rounded-xs border border-black/40"
      style={{
        backgroundColor: color,
        backgroundImage: hatch
          ? `repeating-linear-gradient(-45deg, ${hatch} 0 2px, transparent 2px 5px)`
          : undefined,
      }}
    />
  );
}

/** The Walls tool's options: what it does, the look of a light, removing, and the map's darkness. */
function WallControls({ tools }: { tools: GmTools }) {
  // The selected light's look, else the next light's
  const style: LightStyle = tools.selectedLight ?? tools.lightStyle;
  const showLight = tools.wallMode === 'light' || tools.selectedLight !== null;
  const setStyle = (change: Partial<LightStyle>) => tools.setLightStyle({ ...style, ...change });
  const darkness = darknessLabel(tools.ambient) ?? 'From the map';
  return (
    <>
      <ButtonGroup track label="Walls tool">
        {WALL_MODES.map(({ mode, label, title }) => (
          <Button
            key={mode}
            tone={tools.wallMode === mode ? 'on' : 'plain'}
            aria-pressed={tools.wallMode === mode}
            onClick={() => tools.setWallMode(mode)}
            title={keyLabel(title)}
          >
            {label}
          </Button>
        ))}
      </ButtonGroup>
      {showLight && (
        <>
          <ButtonGroup track label="Light source">
            {LIGHT_PRESETS.map((preset) => {
              const on = preset.rangeFt === style.rangeFt && preset.color === style.color;
              return (
                <Button
                  key={preset.label}
                  tone={on ? 'on' : 'plain'}
                  aria-pressed={on}
                  onClick={() =>
                    tools.setLightStyle({
                      rangeFt: preset.rangeFt,
                      color: preset.color,
                      intensity: preset.intensity,
                    })
                  }
                  title={`${preset.title}${tools.selectedLight ? ' (the selected light)' : ''}`}
                >
                  {preset.label}
                </Button>
              );
            })}
          </ButtonGroup>
          <label
            className="flex items-center gap-2 pl-1 text-[13px] text-muted"
            title="Reach: how far the light goes, bright light and dim together, in feet"
          >
            Reach
            <select
              aria-label="Light reach in feet"
              value={style.rangeFt}
              onChange={(event) => setStyle({ rangeFt: Number(event.target.value) })}
              className={`${inputClass} w-20`}
            >
              {[...new Set([...LIGHT_REACHES, style.rangeFt])]
                .sort((a, b) => a - b)
                .map((feet) => (
                  <option key={feet} value={feet}>
                    {feet} ft
                  </option>
                ))}
            </select>
          </label>
          <ButtonGroup track label="Light colour">
            {LIGHT_COLORS.map(({ color, label }) => (
              <Button
                key={color}
                square
                tone={style.color === color ? 'on' : 'plain'}
                aria-pressed={style.color === color}
                aria-label={label}
                onClick={() => setStyle({ color })}
                title={label}
              >
                <span
                  aria-hidden="true"
                  className="h-4 w-4 rounded-full border border-black/40"
                  style={{ backgroundColor: color }}
                />
              </Button>
            ))}
          </ButtonGroup>
        </>
      )}
      <Button
        tone="plain"
        onClick={tools.removeSceneSelected}
        disabled={!tools.sceneSelected}
        title={keyLabel('Remove the selected wall, door or light (Delete; undo with Ctrl+Z)')}
      >
        Remove
      </Button>
      <Menu
        items={DARKNESS_LEVELS.map((level) => ({
          label: level.label,
          onSelect: () => tools.setAmbient(level.ambient),
        }))}
        trigger={(trigger) => (
          <Button
            {...trigger}
            tone="plain"
            title="Darkness: how dark the map is on the player screen where no light reaches. Daylight shows the map as it is; lights only show where it is dark."
          >
            Darkness: {darkness}
            <ChevronDown className="h-3.5 w-3.5 text-muted" />
          </Button>
        )}
      />
      <Button
        tone="plain"
        onClick={tools.importWalls}
        title="Import: take the walls, doors and lights from a scene exported from Foundry VTT, or a Universal VTT file"
      >
        Import…
      </Button>
    </>
  );
}
