// The Settings dialog: every setting in one place, in sections, as the GNOME,
// Apple and Microsoft guidelines put preferences in a window of their own
// rather than in a menu. On the left what the players see and what comes into
// the library (player screen, new maps, slideshow); on the right this window
// and the rules (tools, rules, opacity). Changes apply at once, so there is no Save button;
// the two number fields save on Enter, when left, or when the dialog closes.
// The backdrop is only lightly dimmed, so an opacity change shows on the map.

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Dialog } from '../ui/Dialog';
import { Button, ButtonGroup, Slider, inputClass } from '../ui/controls';
import { SquareCheckControls } from './SquareCheck';
import type { Size } from '../lib/geometry';
import { FRAME_COLORS, FRAME_COLOR_STYLES } from '../lib/frameColors';
import { MOVEMENT_LABELS, MOVEMENT_RULES, MOVEMENT_TITLES } from '../lib/grid';
import { OPACITY_MAX, OPACITY_MIN, OPTIONAL_TOOLS } from '../lib/settings';
import type { OptionalTool } from '../types/map';
import { SLIDESHOW_SECONDS } from '../lib/slideshow';
import type { GmApp, GmSettings, OpacityLayer } from '../hooks/useGmController';
import { keyLabel } from '../lib/platform';

interface SettingsDialogProps {
  settings: GmSettings;
  /** Choosing and opening the slideshow folder */
  app: GmApp;
  /** The player window's size, to show the screen's size; null while it is closed */
  viewportSize: Size | null;
  /** Whether players see the squares that check the size */
  squareCheck: boolean;
  setSquareCheck: (on: boolean) => void;
  onClose: () => void;
}

/** Physical width and height of a screen with this diagonal and aspect ratio. */
export function screenDimensions(diagonal: number, viewport: Size) {
  const aspect = viewport.w / viewport.h;
  const norm = Math.sqrt(aspect * aspect + 1);
  return { width: (diagonal * aspect) / norm, height: diagonal / norm };
}

const PORTRAIT_CHOICES = [
  { rotation: 0, label: 'Don’t rotate' },
  { rotation: 90, label: 'Rotate right' },
  { rotation: 270, label: 'Rotate left' },
];

const OPACITY_SLIDERS: { layer: OpacityLayer; label: string; note: string }[] = [
  { layer: 'markerOpacity', label: 'Markers', note: 'Only you see markers.' },
  { layer: 'effectOpacity', label: 'Painted effects', note: 'On the player screen too.' },
  { layer: 'areaOpacity', label: 'Spell areas', note: 'On the player screen too.' },
  {
    layer: 'squareOpacity',
    label: 'Affected squares',
    note: 'The squares a spell area covers, with Affected squares on in the Spells tool. On the player screen too.',
  },
];

/** The tools' names, as the rail shows them */
const TOOL_NAMES: Record<OptionalTool, string> = {
  effect: 'Effects',
  shapes: 'Spells',
  measure: 'Measure',
  markers: 'Markers',
  tokens: 'Tokens',
  grid: 'Grid',
  walls: 'Walls',
};

/** How long the slideshow shows a picture: “20 seconds”, “1 minute”. */
const slideshowTime = (seconds: number) => (seconds === 60 ? '1 minute' : `${seconds} seconds`);

const heading = 'border-b border-line pb-1 text-[14px] font-semibold text-ink';
const note = 'mt-1 text-xs leading-relaxed text-muted';

export function SettingsDialog({
  settings,
  app,
  viewportSize,
  squareCheck,
  setSquareCheck,
  onClose,
}: SettingsDialogProps) {
  return (
    <Dialog title="Settings" onClose={onClose} dim={false} width="w-[26rem] min-[1000px]:w-[56rem]">
      {/* Focus starts on the settings as a whole, not in the first field, which would look as if it wanted typing */}
      <div
        tabIndex={-1}
        data-autofocus
        className="grid gap-x-8 gap-y-6 outline-hidden min-[1000px]:grid-cols-2"
      >
        {/* Left: what the players see and what comes into the library; right: this window and the rules */}
        <div className="flex flex-col gap-6">
          <PlayerScreenSection
            settings={settings}
            viewportSize={viewportSize}
            squareCheck={squareCheck}
            setSquareCheck={setSquareCheck}
          />
          <NewMapsSection settings={settings} />
          <SlideshowSection settings={settings} app={app} />
        </div>
        <div className="flex flex-col gap-6">
          <ToolsSection settings={settings} />
          <RulesSection settings={settings} />
          <OpacitySection settings={settings} />
        </div>
      </div>
    </Dialog>
  );
}

/** Which tools the rail offers, the hint line, the mouse wheel and the frame's colour: how this window works. */
function ToolsSection({ settings }: { settings: GmSettings }) {
  return (
    <section aria-label="Tools">
      <h3 className={heading}>Tools</h3>
      <div className="mt-3">
        <p className="text-[13px] text-ink">Show in the tool rail</p>
        <div
          role="group"
          aria-label="Show in the tool rail"
          className="mt-1.5 grid grid-cols-3 gap-x-3 gap-y-1.5"
        >
          {OPTIONAL_TOOLS.map((tool) => (
            <label key={tool} className="flex items-center gap-2 text-[13px] text-ink">
              <input
                type="checkbox"
                aria-label={TOOL_NAMES[tool]}
                checked={!settings.hiddenTools.includes(tool)}
                onChange={() => settings.toggleToolShown(tool)}
                className="h-4 w-4 shrink-0 accent-accent"
              />
              {TOOL_NAMES[tool]}
            </label>
          ))}
        </div>
        <p className={note}>
          Untick the tools you don’t use; their keys turn off too. What they already put on your maps stays.
          View and Fog are always there.
        </p>
      </div>
      <div className="mt-4 flex flex-col gap-3">
        <Check
          label="Show tool hints"
          note="A line at the bottom of the map says how the current tool works."
          checked={settings.showToolHints}
          onChange={(showToolHints) => settings.change({ showToolHints })}
        />
        <Check
          label="Mouse wheel zooms your view"
          note={keyLabel(
            'Ctrl + wheel over the frame then zooms the player view instead. The wheel still sizes brushes, markers and spell areas.',
          )}
          checked={settings.wheelZoomsView}
          onChange={(wheelZoomsView) => settings.change({ wheelZoomsView })}
        />
        {!settings.hiddenTools.includes('tokens') && (
          <Check
            label="Show tokens moving as you drag them"
            note="Players see a token you drag move with the mouse. Off, they see it once you let go, so they don’t see where you try it first."
            checked={settings.liveTokenDrag}
            onChange={(liveTokenDrag) => settings.change({ liveTokenDrag })}
          />
        )}
      </div>
      <FrameColorSetting settings={settings} />
    </section>
  );
}

/** Choices about the game itself: how movement is counted, and what spell areas and the fog catch. */
function RulesSection({ settings }: { settings: GmSettings }) {
  return (
    <section aria-label="Rules">
      <h3 className={heading}>Rules</h3>
      <div className="mt-3 flex flex-col gap-3">
        <div>
          <p className="text-[13px] text-ink">Movement ruler</p>
          <div className="mt-1.5">
            <ButtonGroup label="Movement ruler">
              {MOVEMENT_RULES.map((rule) => (
                <Button
                  key={rule}
                  tone={settings.diagonalRule === rule ? 'on' : 'default'}
                  aria-pressed={settings.diagonalRule === rule}
                  onClick={() => settings.change({ diagonalRule: rule })}
                  title={`${MOVEMENT_LABELS[rule]}: ${MOVEMENT_TITLES[rule]}`}
                >
                  {MOVEMENT_LABELS[rule]}
                </Button>
              ))}
            </ButtonGroup>
          </div>
          <p className={note}>
            How diagonal squares count, in the Measure tool’s Movement and for emanations.
          </p>
        </div>
        <Check
          label="Cones catch the square at their tip"
          note="A house rule for Affected squares: a cone always catches the square right in front of the caster, even when less than half of it is covered. Off: only squares at least half covered count, as the rules say."
          checked={settings.coneTipSquare}
          onChange={(coneTipSquare) => settings.change({ coneTipSquare })}
        />
        <Check
          label="Fog passes through windows"
          note="On maps with walls, the fog tools stop at walls, closed doors and windows. Turned on, they reveal and cover through windows too. Light passes through windows either way."
          checked={settings.fogThroughWindows}
          onChange={(fogThroughWindows) => settings.change({ fogThroughWindows })}
        />
      </div>
    </section>
  );
}

function OpacitySection({ settings }: { settings: GmSettings }) {
  return (
    <section aria-label="Opacity">
      <h3 className={heading}>Opacity</h3>
      <div className="mt-3 grid grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-2 text-[13px]">
        {OPACITY_SLIDERS.map(({ layer, label, note: sliderNote }) => (
          <label key={layer} className="contents" title={sliderNote}>
            <span className="text-ink">{label}</span>
            <Slider
              label={label}
              value={Math.round(settings[layer] * 100)}
              min={OPACITY_MIN * 100}
              max={OPACITY_MAX * 100}
              step={5}
              onChange={(value, done) => settings.setOpacity(layer, value / 100, done)}
              className="w-full"
            />
            <span className="w-10 text-right text-xs tabular-nums text-muted">
              {Math.round(settings[layer] * 100)} %
            </span>
          </label>
        ))}
      </div>
      <p className={note}>
        How strongly each is filled. Only you see markers; effects, spell areas and their affected squares
        show on the player screen too.
      </p>
    </section>
  );
}

/** What happens to maps and handouts as they are added. */
function NewMapsSection({ settings }: { settings: GmSettings }) {
  return (
    <section aria-label="New maps">
      <h3 className={heading}>New maps</h3>
      <div className="mt-3 flex flex-col gap-4">
        <Check
          label="Cover new maps in fog"
          note="Maps you add start fully fogged."
          checked={settings.fogNewMaps}
          onChange={(fogNewMaps) => settings.change({ fogNewMaps })}
        />
        <div>
          <p className="text-[13px] text-ink">New maps and handouts taller than wide</p>
          <div className="mt-1.5">
            <ButtonGroup label="New maps and handouts taller than wide">
              {PORTRAIT_CHOICES.map((choice) => (
                <Button
                  key={choice.rotation}
                  tone={settings.portraitRotation === choice.rotation ? 'on' : 'default'}
                  aria-pressed={settings.portraitRotation === choice.rotation}
                  onClick={() => settings.change({ portraitRotation: choice.rotation })}
                >
                  {choice.label}
                </Button>
              ))}
            </ButtonGroup>
          </div>
          <p className={note}>
            Turned as they are added, so they lie along a landscape player screen: Rotate left points their
            top at the screen’s left edge, Rotate right at its right edge. Square and wide images are never
            turned.
          </p>
        </div>
      </div>
    </section>
  );
}

function SlideshowSection({ settings, app }: { settings: GmSettings; app: GmApp }) {
  return (
    <section aria-label="Slideshow">
      <h3 className={heading}>Slideshow</h3>
      <div className="mt-3 flex flex-col gap-3">
        <Check
          label="Show rule hints"
          note="A short rules reminder along the bottom of the slideshow and the blackout, a new one with each picture, or as often as the pictures change during the blackout."
          checked={settings.showRuleHints}
          onChange={(showRuleHints) => settings.change({ showRuleHints })}
        />
        <div>
          <p className="text-[13px] text-ink">Each picture shows for</p>
          <div className="mt-1.5">
            <ButtonGroup label="Each picture shows for">
              {SLIDESHOW_SECONDS.map((seconds) => (
                <Button
                  key={seconds}
                  tone={settings.slideshowSeconds === seconds ? 'on' : 'default'}
                  aria-pressed={settings.slideshowSeconds === seconds}
                  onClick={() => settings.change({ slideshowSeconds: seconds })}
                >
                  {slideshowTime(seconds)}
                </Button>
              ))}
            </ButtonGroup>
          </div>
        </div>
        <div>
          <p className="text-[13px] text-ink">Pictures</p>
          <div className="mt-1.5 flex gap-2">
            <Button onClick={app.chooseSlideshowFolder}>Choose folder…</Button>
            <Button onClick={app.revealSlideshowFolder}>Open folder</Button>
          </div>
          <p className={note}>
            PNG, JPEG, GIF, WebP or BMP files in the slideshow folder, shown in name order. The folder is read
            each time the slideshow starts, so pictures added since are in it.
          </p>
        </div>
      </div>
    </section>
  );
}

/** The colour of the frame in this window that shows what the players see. */
function FrameColorSetting({ settings }: { settings: GmSettings }) {
  return (
    <div className="mt-4">
      <p className="text-[13px] text-ink">Player view frame colour</p>
      {/* Equal swatches in one row; the chosen one is ringed (not in the accent, which is a choice itself) */}
      <div role="group" aria-label="Player view frame colour" className="mt-1.5 flex gap-2">
        {FRAME_COLORS.map((choice) => (
          <button
            key={choice}
            type="button"
            aria-label={FRAME_COLOR_STYLES[choice].label}
            title={FRAME_COLOR_STYLES[choice].label}
            aria-pressed={settings.frameColor === choice}
            onClick={() => settings.change({ frameColor: choice })}
            className={`h-8 w-8 shrink-0 rounded border border-black/40 ${
              settings.frameColor === choice
                ? 'ring-2 ring-ink ring-offset-2 ring-offset-panel'
                : 'hover:brightness-110'
            }`}
            style={{ backgroundColor: `rgb(${FRAME_COLOR_STYLES[choice].rgb})` }}
          />
        ))}
      </div>
      <p className={note}>
        The frame in this window that shows what the players see. Pick one that stands out on your maps.
      </p>
    </div>
  );
}

/** The player screen's size for True scale, and what else it shows: the map's grid and its lighting. */
function PlayerScreenSection({
  settings,
  viewportSize,
  squareCheck,
  setSquareCheck,
}: Pick<SettingsDialogProps, 'settings' | 'viewportSize' | 'squareCheck' | 'setSquareCheck'>) {
  const { playerScreenDiagonal: screenDiagonal, gridSize } = settings;
  const [diagonalText, setDiagonalText] = useState(screenDiagonal === null ? '' : String(screenDiagonal));
  const [gridText, setGridText] = useState(String(gridSize));
  // The diagonal the check with squares starts from; typing another starts it over
  const [checkedFrom, setCheckedFrom] = useState({ diagonal: screenDiagonal, start: 0 });
  const latestStart = useRef(0);
  const startCheckFrom = (diagonal: number | null) => {
    latestStart.current += 1;
    setCheckedFrom({ diagonal, start: latestStart.current });
  };
  // The sizes as Settings opened (or the first diagonal ever given), to go back to
  const [before, setBefore] = useState({ diagonal: screenDiagonal, gridSize });

  const parsedDiagonal = parseFloat(diagonalText);
  const validDiagonal = Number.isFinite(parsedDiagonal) && parsedDiagonal > 0 ? parsedDiagonal : null;
  const parsedGrid = parseFloat(gridText);
  const validGrid = Number.isFinite(parsedGrid) && parsedGrid > 0 ? parsedGrid : null;
  const dimensions = validDiagonal && viewportSize ? screenDimensions(validDiagonal, viewportSize) : null;

  // An empty diagonal means no grid; anything else not a number goes back to the saved value
  const commitDiagonal = () => {
    if (diagonalText.trim() === '') {
      if (screenDiagonal !== null) settings.change({ playerScreenDiagonal: null });
    } else if (validDiagonal === null) {
      setDiagonalText(screenDiagonal === null ? '' : String(screenDiagonal));
    } else if (validDiagonal !== screenDiagonal) {
      settings.change({ playerScreenDiagonal: validDiagonal });
      startCheckFrom(validDiagonal);
      if (before.diagonal === null) setBefore({ ...before, diagonal: validDiagonal });
    }
  };
  const commitGrid = () => {
    if (validGrid === null) setGridText(String(gridSize));
    else if (validGrid !== gridSize) settings.change({ gridSize: validGrid });
  };

  const changed =
    before.diagonal !== null && (screenDiagonal !== before.diagonal || gridSize !== before.gridSize);
  const goBack = () => {
    setDiagonalText(String(before.diagonal));
    setGridText(String(before.gridSize));
    settings.change({ playerScreenDiagonal: before.diagonal, gridSize: before.gridSize });
    startCheckFrom(before.diagonal);
  };

  // Closing the dialog while typing keeps what was typed
  const commitRef = useRef(() => {});
  commitRef.current = () => {
    commitDiagonal();
    commitGrid();
  };
  useEffect(() => () => commitRef.current(), []);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') event.currentTarget.blur();
  };

  return (
    <section aria-label="Player screen">
      <h3 className={heading}>Player screen</h3>
      <p className={`${note} mt-2`}>
        With the screen size set, the player frame shows a grid that matches the physical screen, so
        miniatures line up with the map, and True scale zooms a map so its own squares are that size. Use any
        unit, as long as both values use the same one.
      </p>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1.5 text-[13px] text-ink">
          Screen diagonal
          <input
            type="number"
            min={0}
            step={0.5}
            value={diagonalText}
            placeholder="No grid"
            onChange={(event) => setDiagonalText(event.target.value)}
            onBlur={commitDiagonal}
            onKeyDown={onKeyDown}
            className={inputClass}
          />
        </label>
        <label className="flex flex-col gap-1.5 text-[13px] text-ink">
          Grid square size
          <input
            type="number"
            min={0}
            step={0.25}
            value={gridText}
            onChange={(event) => setGridText(event.target.value)}
            onBlur={commitGrid}
            onKeyDown={onKeyDown}
            className={inputClass}
          />
        </label>
      </div>
      <div className="mt-3 rounded-sm border border-line bg-ground px-3 py-2 text-[13px] text-muted">
        {!validDiagonal ? (
          'Enter the diagonal to show a grid.'
        ) : !dimensions ? (
          'Open the player screen to see its size and grid.'
        ) : (
          <span className="tabular-nums">
            Screen {dimensions.width.toFixed(1)} × {dimensions.height.toFixed(1)}
            {validGrid && (
              <>
                {', '}
                {Math.floor(dimensions.width / validGrid)} × {Math.floor(dimensions.height / validGrid)}{' '}
                squares
              </>
            )}
          </span>
        )}
      </div>

      {squareCheck && viewportSize && checkedFrom.diagonal ? (
        <SquareCheckControls
          key={checkedFrom.start}
          diagonal={checkedFrom.diagonal}
          onDiagonal={(diagonal, done) => {
            // The slider that was there before the check started over
            if (checkedFrom.start !== latestStart.current) return;
            setDiagonalText(String(diagonal));
            settings.setDiagonal(diagonal, done);
          }}
          onDone={() => setSquareCheck(false)}
        />
      ) : (
        <div className="mt-2 flex items-start gap-3">
          <Button
            className="shrink-0"
            disabled={!screenDiagonal || !viewportSize}
            onClick={() => {
              startCheckFrom(screenDiagonal);
              setSquareCheck(true);
            }}
          >
            Check the square size…
          </Button>
          <p className="text-xs leading-relaxed text-muted">
            Shows 3 × 3 squares on the player screen, to hold a miniature or a ruler against. Needs the
            diagonal, and the player screen open.
          </p>
        </div>
      )}

      {/* Below the slider, which mustn't move from under the mouse as this appears */}
      {changed && (
        <div className="mt-2 flex items-center justify-between gap-3 text-[13px] text-muted">
          <span className="tabular-nums">
            Before: diagonal {before.diagonal}, squares {before.gridSize}
          </span>
          <Button className="shrink-0" onClick={goBack}>
            Go back
          </Button>
        </div>
      )}

      <div className="mt-4">
        <Check
          label="Show lighting on the player screen"
          note="The lights, shadows and darkness from the Walls tool or a Universal VTT map. Turn off on a slower computer: nothing is drawn then."
          checked={settings.showLighting}
          onChange={(showLighting) => settings.change({ showLighting })}
        />
      </div>
    </section>
  );
}

/** A setting that is on or off, with a line saying what it does. */
function Check({
  label,
  note: checkNote,
  checked,
  onChange,
}: {
  label: string;
  note: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-start gap-2.5 text-[13px] text-ink">
      <input
        type="checkbox"
        aria-label={label}
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="mt-0.5 h-4 w-4 shrink-0 accent-accent"
      />
      <span>
        {label}
        <span className="block text-xs leading-relaxed text-muted">{checkNote}</span>
      </span>
    </label>
  );
}
