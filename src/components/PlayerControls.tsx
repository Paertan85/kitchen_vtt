// What the players see, at the right of the toolbar: in one place that never
// moves, whatever the tool. The tools' options are the GM's own; these are the
// player screen's, much as a presenter view keeps the audience's controls
// apart from the speaker's. In order: the player screen (open or close it, and
// beside it a menu of the screens to put it on), Blackout, Slideshow, Text and Hold,
// then the map's time of day, True scale, Fill screen, the zoom lock, the
// player view's zoom, and ? for their help.
//
// They sit together in one dark track, each with an icon, so they read apart
// from the tool's options. The toolbar gives them the room its options leave,
// as a size container: with less room, the buttons show their icons only (the
// names stay for screen readers and in the tooltips), Player screen, Blackout,
// Slideshow and Hold last. The zoom is always just its percentage, to type in; the
// + and − keys and the mouse wheel step it. Pure CSS, so nothing runs on
// resize.
//
// While players see something other than the map (the kill screen or your
// own text, the slideshow, a blackout or a handout), the group turns crimson and says what
// they see and how to go back. In the toolbar, not a banner above the map, so
// the map area keeps its size and the map doesn't jump. With the interface
// hidden (Ctrl+Shift+B) only that message stays, in PlayerStatusBar, so the GM
// still sees that the players don't see the map.

import { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  Expand,
  Grid3x3,
  Images,
  Lock,
  LockOpen,
  Monitor,
  MonitorOff,
  Moon,
  Pause,
  Skull,
  Sun,
  Sunrise,
  Sunset,
  Type,
  X,
} from 'lucide-react';
import { Button, Divider, Slider, inputClass } from '../ui/controls';
import { HelpButton } from './HelpButton';
import { Menu, type MenuItem } from '../ui/Menu';
import { Popover } from '../ui/Popover';
import { clampZoom, MAX_ZOOM, MIN_ZOOM } from '../lib/geometry';
import { keyLabel } from '../lib/platform';
import { MAX_SCREEN_TEXT } from '../lib/textScreen';
import type { GmPlayerScreen, GmPlayerView, TrueScaleNeed } from '../hooks/useGmController';
import type { PlayerScreenOption } from '../types/map';
import {
  isPlainDaylight,
  MAX_BRIGHTNESS,
  MIN_BRIGHTNESS,
  TIME_OF_DAY_LABELS,
  TIMES_OF_DAY,
  type TimeOfDay,
} from '../lib/timeOfDay';

interface PlayerControlsProps {
  playerView: GmPlayerView;
  playerScreen: GmPlayerScreen;
  hasMap: boolean;
  /** Where True scale sends the GM when the player screen's size isn't set */
  openSettings: () => void;
}

/**
 * What players see instead of the map: a short line for the bar, the whole
 * sentence for its tooltip, and the button that brings the map back.
 */
interface PlayerStatus {
  text: string;
  detail: string;
  action?: {
    label: string;
    onClick: () => void;
    /** The bar's own crimson button does the same, so only the bare status line needs it */
    inBar?: false;
  };
}

function playerStatus(playerScreen: GmPlayerScreen): PlayerStatus | null {
  const { textScreen, slideshow, blackout, activeHandoutId, held } = playerScreen;
  if (textScreen?.kill) {
    return {
      text: keyLabel('Players see the kill screen (Ctrl+K hides it)'),
      detail: keyLabel('Players see the kill screen. Ctrl+K hides it.'),
      action: { label: 'Hide', onClick: playerScreen.hideText, inBar: false },
    };
  }
  if (textScreen) {
    return {
      text: `Players see your text “${textScreen.text}”`,
      detail: keyLabel(`Players see your text “${textScreen.text}”. Ctrl+K, or Hide, hides it.`),
      action: { label: 'Hide', onClick: playerScreen.hideText, inBar: false },
    };
  }
  if (slideshow) {
    const pictures = slideshow.count === 1 ? 'one picture' : `${slideshow.count} pictures`;
    return {
      text: `Players see the slideshow: ${pictures} from “${slideshow.folderName}”`,
      detail: `Players see the slideshow: ${pictures} from “${slideshow.folderName}”. Get the next map ready; they see it when you show the map (Slideshow, or Shift+B).`,
      action: { label: 'Show the map', onClick: playerScreen.toggleSlideshow, inBar: false },
    };
  }
  if (blackout) {
    return {
      text: 'Players see black',
      detail: 'The player screen is blacked out. Blackout, or B, shows the map again.',
      action: { label: 'Show the map', onClick: playerScreen.toggleBlackout, inBar: false },
    };
  }
  if (activeHandoutId) {
    const name = playerScreen.activeHandoutName ?? 'Handout';
    return {
      text: `Players see the handout “${name}”`,
      detail: `Players are looking at the handout “${name}”.`,
      action: { label: 'Hide handout', onClick: playerScreen.hideHandout },
    };
  }
  if (held) {
    return {
      text: `Players still see “${held.name}” (H shows them this map)`,
      detail: `The player screen is held on “${held.name}” as it was, while you get a map ready. Hold, or H, shows players what you see.`,
      action: { label: 'Show players', onClick: playerScreen.toggleHold, inBar: false },
    };
  }
  return null;
}

/** The status line, cut short in the toolbar (the tooltip has all of it), and its button. */
function StatusMessage({ status, inBar }: { status: PlayerStatus; inBar: boolean }) {
  const { action } = status;
  return (
    <>
      <span
        role="status"
        className={`min-w-0 truncate px-1 text-[13px] text-ink ${inBar ? 'max-w-64' : ''}`}
        title={status.detail}
      >
        {status.text}
      </span>
      {action && (!inBar || action.inBar !== false) && (
        <Button tone="plain" className="h-7 shrink-0" onClick={action.onClick}>
          {action.label}
        </Button>
      )}
    </>
  );
}

/** What the note by True scale says, and its button, for each thing it needs. */
const TRUE_SCALE_NOTES: Record<TrueScaleNeed, { text: string; action: string }> = {
  setup: {
    text: 'True scale needs the player screen’s size, to work out how big a square is on it.',
    action: 'Open Settings',
  },
  player: {
    text: 'True scale needs the player screen open, to know its size in pixels.',
    action: 'Open player screen',
  },
  grid: {
    text: 'True scale needs this map’s grid, to know how big its squares are. Set the grid and save it, and True scale follows.',
    action: 'Set grid',
  },
};

// The container widths at which the bar changes (Tailwind needs them written
// out in each class): at 45rem Player screen, Blackout, Slideshow and Hold show their
// names; at 60rem the other buttons too; and at 72rem the line saying what
// players see instead of the map is shown too. Each is the width the names
// then take, measured with the longest time of day (Night), so a name never
// breaks onto two lines: the app test checks it at each of them. A button
// added to the bar needs them measured again.

/** A button's name: shown where the bar has room, else read out only (the icon shows). */
const Label = ({ children }: { children: string }) => (
  <span className="sr-only @min-[60rem]:not-sr-only">{children}</span>
);

/** The name of Player screen, Blackout or Slideshow, which keep theirs longest. */
const MainLabel = ({ children }: { children: string }) => (
  <span className="sr-only @min-[45rem]:not-sr-only">{children}</span>
);

/** Narrower sides for a button while it shows only its icon */
const COMPACT_PADDING = 'px-2! @min-[60rem]:px-3!';
const MAIN_COMPACT_PADDING = 'px-2! @min-[45rem]:px-3!';

// Memoized: the GM window re-renders on every frame of a drag, and these
// never depend on that
export const PlayerControls = memo(function PlayerControls({
  playerView,
  playerScreen,
  hasMap,
  openSettings,
}: PlayerControlsProps) {
  const { zoom, zoomLocked, trueScaleNeeds } = playerView;
  const status = playerStatus(playerScreen);

  // The note by True scale saying what it still needs
  const trueScaleRef = useRef<HTMLButtonElement>(null);
  const [trueScaleNote, setTrueScaleNote] = useState(false);
  const closeTrueScaleNote = useCallback(() => setTrueScaleNote(false), []);
  useEffect(() => {
    if (!trueScaleNeeds) setTrueScaleNote(false);
  }, [trueScaleNeeds]);

  return (
    <div
      role="group"
      aria-label="Player screen"
      title={status?.detail}
      // An outline, not a border, so the group keeps its size when it turns crimson
      className={`flex h-8 min-w-0 items-center rounded ${
        status ? 'bg-crimson-deep outline outline-crimson' : 'bg-ground'
      }`}
    >
      {/* Only where the toolbar has room for it; the crimson still says
        players don't see the map, and the group's tooltip what they see */}
      {status && (
        <span className="hidden min-w-0 items-center gap-2 pl-1 @min-[72rem]:flex">
          <StatusMessage status={status} inBar />
        </span>
      )}
      <Button
        tone="plain"
        className={MAIN_COMPACT_PADDING}
        onClick={playerScreen.togglePlayer}
        title={
          playerScreen.playerOpen
            ? 'Close the player window. The red dot: the player screen is live.'
            : 'Open the player window'
        }
      >
        <span aria-hidden="true" className="relative">
          <Monitor className="h-4 w-4" />
          {playerScreen.playerOpen && (
            <span className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-crimson-bright ring-2 ring-ground" />
          )}
        </span>
        <MainLabel>Player screen</MainLabel>
        {playerScreen.playerOpen && <span className="sr-only">(live)</span>}
      </Button>
      <ScreenMenu playerScreen={playerScreen} />
      <Button
        tone={playerScreen.blackout ? 'live' : 'plain'}
        className={MAIN_COMPACT_PADDING}
        aria-pressed={playerScreen.blackout}
        onClick={playerScreen.toggleBlackout}
        title="Blackout (B): hide everything on the player screen."
      >
        <MonitorOff aria-hidden="true" className="h-4 w-4" />
        <MainLabel>Blackout</MainLabel>
      </Button>
      <Button
        tone={playerScreen.slideshow ? 'live' : 'plain'}
        className={MAIN_COMPACT_PADDING}
        aria-pressed={!!playerScreen.slideshow}
        onClick={playerScreen.toggleSlideshow}
        title="Slideshow (Shift+B): show the pictures in the slideshow folder in place of the map, while you get the next one ready. Choose the folder in Settings."
      >
        <Images aria-hidden="true" className="h-4 w-4" />
        <MainLabel>Slideshow</MainLabel>
      </Button>
      <TextControl playerScreen={playerScreen} />
      <Button
        tone={playerScreen.held ? 'live' : 'plain'}
        className={MAIN_COMPACT_PADDING}
        aria-pressed={!!playerScreen.held}
        onClick={playerScreen.toggleHold}
        disabled={!hasMap && !playerScreen.held}
        title="Hold (H): players keep seeing this map as it is now, while you load another one and get it ready. Handouts, Blackout and the slideshow still show. H again shows them what you see."
      >
        <Pause aria-hidden="true" className="h-4 w-4" />
        <MainLabel>Hold</MainLabel>
      </Button>
      <Divider />
      <TimeOfDayControl playerView={playerView} hasMap={hasMap} />
      <Button
        ref={trueScaleRef}
        className={COMPACT_PADDING}
        tone={playerView.atTrueScale ? 'on' : 'plain'}
        aria-pressed={playerView.atTrueScale}
        aria-haspopup={trueScaleNeeds ? 'dialog' : undefined}
        aria-expanded={trueScaleNeeds ? trueScaleNote : undefined}
        onClick={() => (trueScaleNeeds ? setTrueScaleNote((shown) => !shown) : playerView.trueScale())}
        disabled={!hasMap || zoomLocked}
        title="True scale: zoom the player view so the map’s squares are the grid square size from Settings, for miniatures. A map without a grid gets it measured first."
      >
        <Grid3x3 aria-hidden="true" className="h-4 w-4" />
        <Label>True scale</Label>
      </Button>
      <Button
        className={COMPACT_PADDING}
        tone={playerView.fillScreen ? 'on' : 'plain'}
        aria-pressed={playerView.fillScreen}
        onClick={playerView.toggleFillScreen}
        // Turning it on zooms the player view; turning it off doesn't
        disabled={!hasMap || !playerScreen.playerOpen || (zoomLocked && !playerView.fillScreen)}
        title="Fill screen: zoom the player view so the map fills the player screen with no black edges, and keep the frame on the map. A player window that isn't full screen first takes the shape of its screen."
      >
        <Expand aria-hidden="true" className="h-4 w-4" />
        <Label>Fill screen</Label>
      </Button>
      <Button
        square
        tone={zoomLocked ? 'on' : 'plain'}
        aria-pressed={zoomLocked}
        aria-label="Lock zoom"
        onClick={playerView.toggleZoomLock}
        title={
          zoomLocked
            ? 'Player view zoom is locked: the mouse wheel, the + and − keys and the zoom field leave it alone. Click or press Space to unlock.'
            : 'Lock the player view zoom (Space), so the mouse wheel or the + and − keys can’t change it by accident'
        }
      >
        {zoomLocked ? <Lock className="h-3.5 w-3.5" /> : <LockOpen className="h-3.5 w-3.5" />}
      </Button>
      <ZoomField zoom={zoom} onChange={playerView.setZoom} disabled={!hasMap || zoomLocked} />
      <HelpButton topic="player" />
      <Popover
        open={trueScaleNote && trueScaleNeeds !== null}
        onClose={closeTrueScaleNote}
        anchorRef={trueScaleRef}
        label="True scale"
      >
        {trueScaleNeeds && (
          <>
            <p>{TRUE_SCALE_NOTES[trueScaleNeeds].text}</p>
            <div className="mt-3 flex justify-end">
              <Button
                tone="active"
                onClick={() => {
                  setTrueScaleNote(false);
                  if (trueScaleNeeds === 'setup') openSettings();
                  else if (trueScaleNeeds === 'player') playerScreen.openPlayer();
                  else playerView.trueScale();
                }}
              >
                {TRUE_SCALE_NOTES[trueScaleNeeds].action}
              </Button>
            </div>
          </>
        )}
      </Popover>
    </div>
  );
});

const TIME_OF_DAY_ICONS: Record<TimeOfDay, typeof Sun> = {
  day: Sun,
  dawn: Sunrise,
  dusk: Sunset,
  night: Moon,
};

/**
 * The map's time of day and brightness on the player screen, kept for each
 * map: a button showing the time, which opens the choices and the slider.
 * Gold while the map isn't shown as it is.
 */
function TimeOfDayControl({ playerView, hasMap }: { playerView: GmPlayerView; hasMap: boolean }) {
  const { timeOfDay, brightness, setTimeOfDay, setBrightness } = playerView;
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  useEffect(() => {
    if (!hasMap) setOpen(false);
  }, [hasMap]);
  const Icon = TIME_OF_DAY_ICONS[timeOfDay];
  const changed = !isPlainDaylight(timeOfDay, brightness);
  const percent = Math.round(brightness * 100);
  return (
    <>
      <Button
        ref={buttonRef}
        className={COMPACT_PADDING}
        tone={changed ? 'on' : 'plain'}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((shown) => !shown)}
        disabled={!hasMap}
        title={`Time of day: ${TIME_OF_DAY_LABELS[timeOfDay]}, ${percent}% brightness. Dawn, dusk and night tint and darken this map on the player screen; the brightness darkens it further. Kept for each map.`}
      >
        <Icon aria-hidden="true" className="h-4 w-4" />
        <Label>{TIME_OF_DAY_LABELS[timeOfDay]}</Label>
      </Button>
      <Popover open={open} onClose={close} anchorRef={buttonRef} label="Time of day">
        <p className="mb-2 text-muted">On the player screen, for this map</p>
        <div role="group" aria-label="Time of day" className="flex rounded bg-ground">
          {TIMES_OF_DAY.map((time) => {
            const TimeIcon = TIME_OF_DAY_ICONS[time];
            return (
              <Button
                key={time}
                tone={time === timeOfDay ? 'on' : 'plain'}
                aria-pressed={time === timeOfDay}
                className="flex-1 px-2!"
                onClick={() => setTimeOfDay(time)}
              >
                <TimeIcon aria-hidden="true" className="h-4 w-4" />
                {TIME_OF_DAY_LABELS[time]}
              </Button>
            );
          })}
        </div>
        <label className="mt-3 flex items-center gap-3 text-muted">
          Brightness
          <Slider
            label="Brightness"
            value={brightness}
            min={MIN_BRIGHTNESS}
            max={MAX_BRIGHTNESS}
            step={0.05}
            onChange={(value) => setBrightness(value)}
            className="min-w-0 flex-1"
          />
          <span className="w-10 text-right tabular-nums text-ink">{percent}%</span>
        </label>
      </Popover>
    </>
  );
}

/**
 * Your own text on the player screen: a button that opens the lines kept
 * ready, each shown with a click (red if it is a kill line), and a box to
 * type a line, show it, and keep it. Crimson while players see text.
 */
function TextControl({ playerScreen }: { playerScreen: GmPlayerScreen }) {
  const { textScreen, screenTexts, textPanelOpen, setTextPanelOpen } = playerScreen;
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [typed, setTyped] = useState('');
  const close = useCallback(() => setTextPanelOpen(false), [setTextPanelOpen]);
  // Showing a line closes the popover, so the keys (Ctrl+K to hide it) go back to the map
  const show = (text: string, kill: boolean) => {
    playerScreen.showText(text, kill);
    close();
  };
  const showTyped = () => {
    if (typed.trim()) show(typed, false);
  };
  return (
    <>
      <Button
        ref={buttonRef}
        tone={textScreen ? 'live' : 'plain'}
        className={COMPACT_PADDING}
        aria-haspopup="dialog"
        aria-expanded={textPanelOpen}
        onClick={() => setTextPanelOpen(!textPanelOpen)}
        title={keyLabel(
          'Text (Ctrl+Shift+K): show your own words on black on the player screen, such as a title card or “Short rest”. Keep lines ready, or type one. Ctrl+K hides it.',
        )}
      >
        <Type aria-hidden="true" className="h-4 w-4" />
        <Label>Text</Label>
      </Button>
      <Popover open={textPanelOpen} onClose={close} anchorRef={buttonRef} label="Your text">
        <p className="mb-2 text-muted">Words on black on the player screen</p>
        {screenTexts.length === 0 ? (
          <p className="mb-2 text-muted">No lines kept yet. Type one below and Keep it to have it ready.</p>
        ) : (
          <ul aria-label="Your lines" className="mb-2 max-h-64 overflow-y-auto">
            {screenTexts.map((line) => {
              const shown = textScreen?.text === line.text && textScreen.kill === line.kill;
              return (
                <li key={line.text} className="flex items-center gap-1">
                  <Button
                    tone={shown ? 'live' : 'plain'}
                    aria-pressed={shown}
                    className={`min-w-0 flex-1 justify-start! px-2! ${line.kill ? 'text-crimson-text' : ''}`}
                    onClick={() => (shown ? playerScreen.hideText() : show(line.text, line.kill))}
                    title={
                      shown ? 'Players see this line: click to hide it' : 'Show this line to the players'
                    }
                  >
                    <span className="truncate">{line.text}</span>
                  </Button>
                  <Button
                    square
                    tone={line.kill ? 'on' : 'quiet'}
                    aria-pressed={line.kill}
                    aria-label={`Kill line: ${line.text}`}
                    onClick={() => playerScreen.setTextKill(line.text, !line.kill)}
                    title={keyLabel(
                      'Kill line: shown in the kill screen’s red, and one Ctrl+K picks from with its own phrases',
                    )}
                  >
                    <Skull className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    square
                    tone="quiet"
                    aria-label={`Remove ${line.text}`}
                    onClick={() => playerScreen.removeText(line.text)}
                    title="Remove this line from the list"
                  >
                    <X className="h-3.5 w-3.5" />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
        <input
          type="text"
          aria-label="Type a line"
          placeholder="Type a line, such as Short rest"
          maxLength={MAX_SCREEN_TEXT}
          value={typed}
          autoFocus
          onChange={(event) => setTyped(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') showTyped();
          }}
          className={`${inputClass} w-full`}
        />
        <div className="mt-2 flex justify-end gap-2">
          {textScreen && (
            <Button tone="plain" onClick={playerScreen.hideText} title={keyLabel('Hide the text (Ctrl+K)')}>
              Hide
            </Button>
          )}
          <Button
            disabled={!typed.trim()}
            onClick={() => {
              if (playerScreen.saveText(typed)) setTyped('');
            }}
            title="Keep this line in the list, ready to show"
          >
            Keep
          </Button>
          <Button
            tone="active"
            disabled={!typed.trim()}
            onClick={showTyped}
            title="Show this line to the players"
          >
            Show
          </Button>
        </div>
      </Popover>
    </>
  );
}

/** A screen as its menu item reads: “Screen 2: DELL U2415, 1920 × 1080”. */
const screenText = (option: PlayerScreenOption) =>
  `${option.name}: ${option.label ? `${option.label}, ` : ''}${option.width} × ${option.height}`;

/**
 * The menu beside Player screen: the screens to put the player window on,
 * listed afresh each time it opens, so a TV just plugged in is there. The one
 * it is on (or would open on) is ticked; on the GM window's own screen it goes
 * in a window rather than full screen.
 */
function ScreenMenu({ playerScreen }: { playerScreen: GmPlayerScreen }) {
  const [screens, setScreens] = useState<PlayerScreenOption[]>([]);
  const { listScreens, openPlayerOn } = playerScreen;
  const items: MenuItem[] = screens.map((option) => ({
    label: screenText(option),
    checked: option.current,
    hint: option.gm ? 'GM window' : undefined,
    onSelect: () => openPlayerOn(option.id),
  }));
  return (
    <Menu
      items={items}
      trigger={(trigger) => (
        <Button
          {...trigger}
          tone="plain"
          className="w-5! px-0!"
          onClick={async () => {
            if (!trigger['aria-expanded']) setScreens(await listScreens());
            trigger.onClick();
          }}
          aria-label="Choose the player screen"
          title="Choose the screen the player window goes on. It opens there from now on; on the GM window’s own screen it opens in a window."
        >
          <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 text-muted" />
        </Button>
      )}
    />
  );
}

/** With the interface hidden, a line at the top saying what players see instead of the map, if anything. */
export const PlayerStatusBar = memo(function PlayerStatusBar({
  playerScreen,
}: {
  playerScreen: GmPlayerScreen;
}) {
  const status = playerStatus(playerScreen);
  if (!status) return null;
  return (
    <div
      role="group"
      aria-label="What players see"
      className="flex min-h-12 shrink-0 items-center gap-2 border-b border-crimson bg-crimson-deep px-3 py-2"
    >
      <StatusMessage status={status} inBar={false} />
    </div>
  );
});

/**
 * The player view's zoom, as a percentage: typed in, it applies on Enter or
 * when the field is left. Left untouched, it changes nothing: the percentage
 * is rounded, and the zoom may have moved (True scale, the wheel) meanwhile.
 */
function ZoomField({
  zoom,
  onChange,
  disabled,
}: {
  zoom: number;
  onChange: (zoom: number) => void;
  disabled: boolean;
}) {
  const percentage = (value: number) => String(Math.round(value * 100));
  const [text, setText] = useState(percentage(zoom));
  const editedRef = useRef(false);

  useEffect(() => {
    if (!editedRef.current) setText(percentage(zoom));
  }, [zoom]);

  const commit = () => {
    if (!editedRef.current) return;
    editedRef.current = false;
    const parsed = parseFloat(text);
    const next = Number.isFinite(parsed) && parsed > 0 ? clampZoom(parsed / 100) : zoom;
    setText(percentage(next));
    if (next !== zoom) onChange(next);
  };

  return (
    <span
      className="relative inline-flex"
      title={keyLabel(
        'Player view zoom: type a percentage, or use the + and − keys, the mouse wheel over the player frame in the View tool (Ctrl + mouse wheel with Settings → Mouse wheel zooms your view), or Alt + mouse wheel in 1% steps',
      )}
    >
      <input
        type="number"
        aria-label="Zoom percentage"
        min={Math.round(MIN_ZOOM * 100)}
        max={Math.round(MAX_ZOOM * 100)}
        value={text}
        disabled={disabled}
        onChange={(event) => {
          editedRef.current = true;
          setText(event.target.value);
        }}
        onFocus={(event) => event.currentTarget.select()}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
        className={`${inputClass} w-16 pr-6 text-right disabled:opacity-40`}
      />
      <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[13px] text-muted">
        %
      </span>
    </span>
  );
}
