// The GM window's keyboard shortcuts, in one table: the key handler in
// useGmController looks keys up here, and the shortcuts list (Dialogs.tsx) takes its
// key labels from here, so the two can't drift apart.
//
// Not in the table: keys other parts handle themselves (the Measure tool's
// ruler, copying and pasting fog rooms, a handout on the player screen,
// dialogs and text fields) and the window's own keys (F11, Ctrl+R); the list
// names those as text.
//
// Pure data and functions, no DOM access. Keys are written for Windows and
// Linux; the list shows Mac names with keyLabel.

/** Something a shortcut does; useGmController gives each one its handler. */
export type Command =
  | 'cancel'
  | 'deleteArea'
  | 'brushSize'
  | 'undo'
  | 'redo'
  | 'viewZoomIn'
  | 'viewZoomOut'
  | 'viewFit'
  | 'duplicateArea'
  | 'addMaps'
  | 'toggleLibrary'
  | 'toggleInterface'
  | 'nudgeArea'
  | 'loadSelectedMap'
  | 'showShortcuts'
  | 'openSettings'
  | 'zoomIn'
  | 'zoomOut'
  | 'toggleZoomLock'
  | 'viewTool'
  | 'fogTool'
  | 'lasso'
  | 'rectangle'
  | 'wallsTool'
  | 'effectsTool'
  | 'shapesTool'
  | 'measureTool'
  | 'markersTool'
  | 'tokensTool'
  | 'gridTool'
  | 'blackout'
  | 'slideshow'
  | 'pingCircle'
  | 'pingDot'
  | 'hold'
  | 'killScreen'
  | 'textPanel';

export interface KeyBinding {
  command: Command;
  /** `KeyboardEvent.key`, compared without case */
  key: string;
  /** Ctrl (or Cmd) held; without it, a held Alt also keeps the binding from matching */
  ctrl?: boolean;
  /** Shift must be held (true) or not (false); either when left out */
  shift?: boolean;
  /** Matches with any modifiers held */
  anyModifiers?: boolean;
  /**
   * A held key does it again and again. Without it the first press counts
   * alone: a held Blackout would flicker on the player screen.
   */
  repeats?: true;
  /** How the shortcuts list shows it; bindings without one are alternatives it leaves out */
  label?: string;
}

/** In order: the first binding that matches a key press wins. */
export const KEY_BINDINGS: readonly KeyBinding[] = [
  { command: 'cancel', key: 'Escape', anyModifiers: true, label: 'Esc' },
  { command: 'deleteArea', key: 'Delete', anyModifiers: true, label: 'Del' },
  { command: 'deleteArea', key: 'Backspace', anyModifiers: true },
  // Any modifiers: on Nordic keyboards [ and ] are typed with AltGr (Ctrl+Alt)
  { command: 'brushSize', key: '[', anyModifiers: true, label: '[ ]', repeats: true },
  { command: 'brushSize', key: ']', anyModifiers: true, repeats: true },
  { command: 'undo', key: 'z', ctrl: true, shift: false, label: 'Ctrl+Z', repeats: true },
  { command: 'redo', key: 'y', ctrl: true, label: 'Ctrl+Y', repeats: true },
  { command: 'redo', key: 'z', ctrl: true, shift: true, label: 'Ctrl+Shift+Z', repeats: true },
  // Your own view, like a browser or Photoshop; the player view is untouched
  { command: 'viewZoomIn', key: '=', ctrl: true, label: 'Ctrl+=', repeats: true },
  { command: 'viewZoomIn', key: '+', ctrl: true, repeats: true },
  { command: 'viewZoomOut', key: '-', ctrl: true, label: 'Ctrl+−', repeats: true },
  { command: 'viewZoomOut', key: '_', ctrl: true, repeats: true },
  { command: 'viewFit', key: '0', ctrl: true, label: 'Ctrl+0' },
  { command: 'duplicateArea', key: 'd', ctrl: true, label: 'Ctrl+D' },
  { command: 'addMaps', key: 'o', ctrl: true, label: 'Ctrl+O' },
  // The sidebar toggle in editors and file browsers
  { command: 'toggleLibrary', key: 'b', ctrl: true, shift: false, label: 'Ctrl+B' },
  // Everything but the map, for small screens such as the Steam Deck's
  { command: 'toggleInterface', key: 'b', ctrl: true, shift: true, label: 'Ctrl+Shift+B' },
  { command: 'nudgeArea', key: 'ArrowLeft', label: 'Arrow keys', repeats: true },
  { command: 'nudgeArea', key: 'ArrowRight', repeats: true },
  { command: 'nudgeArea', key: 'ArrowUp', repeats: true },
  { command: 'nudgeArea', key: 'ArrowDown', repeats: true },
  { command: 'loadSelectedMap', key: 'Enter', label: 'Enter' },
  { command: 'showShortcuts', key: '?', label: '?' },
  // The settings key in browsers, editors and macOS apps
  { command: 'openSettings', key: ',', ctrl: true, label: 'Ctrl+,' },
  { command: 'zoomIn', key: '+', label: '+', repeats: true },
  { command: 'zoomIn', key: '=', repeats: true },
  { command: 'zoomOut', key: '-', label: '−', repeats: true },
  { command: 'toggleZoomLock', key: ' ', label: 'Space' },
  { command: 'viewTool', key: 'v', label: 'V' },
  { command: 'fogTool', key: 'f', label: 'F' },
  // L for lasso, as in Photoshop
  { command: 'lasso', key: 'l', label: 'L' },
  { command: 'rectangle', key: 'r', label: 'R' },
  { command: 'wallsTool', key: 'w', label: 'W' },
  { command: 'effectsTool', key: 'e', label: 'E' },
  { command: 'shapesTool', key: 's', label: 'S' },
  { command: 'measureTool', key: 'm', label: 'M' },
  // K for marKers: M is the Measure tool
  { command: 'markersTool', key: 'k', label: 'K' },
  { command: 'tokensTool', key: 't', label: 'T' },
  { command: 'gridTool', key: 'g', label: 'G' },
  { command: 'blackout', key: 'b', shift: false, label: 'B' },
  // Blackout's neighbour, which it swaps with: pictures in place of black
  { command: 'slideshow', key: 'b', shift: true, label: 'Shift+B' },
  // P for Ping
  { command: 'pingCircle', key: 'p', label: 'P' },
  { command: 'pingDot', key: 'd', label: 'D' },
  { command: 'hold', key: 'h', label: 'H' },
  { command: 'killScreen', key: 'k', ctrl: true, shift: false, label: 'Ctrl+K' },
  // The kill screen's neighbour: your own words on black
  { command: 'textPanel', key: 'k', ctrl: true, shift: true, label: 'Ctrl+Shift+K' },
];

/** The modifier and key fields of a KeyboardEvent. */
export interface KeyPress {
  key: string;
  /** The key's place on the keyboard, such as KeyZ, whatever it types */
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/**
 * The key pressed, in lower case. One that types a letter outside a to z
 * counts as the letter or digit in its place on a Latin keyboard: Ctrl+Я is
 * Ctrl+Z on a Russian one, and Ctrl+à is Ctrl+0 on a French one. Not with
 * AltGr (Ctrl+Alt), which types such letters on purpose.
 */
export const pressedKey = ({ key, code, altKey }: KeyPress): string => {
  const place = /^(?:Key|Digit)([A-Z0-9])$/.exec(code ?? '')?.[1];
  const outside = key.length === 1 && key > '\u007f';
  return (outside && place && !altKey ? place : key).toLowerCase();
};

const matches = (binding: KeyBinding, press: KeyPress) => {
  if (binding.key.toLowerCase() !== pressedKey(press)) return false;
  if (binding.anyModifiers) return true;
  const ctrl = press.ctrlKey || press.metaKey;
  if (ctrl !== !!binding.ctrl) return false;
  if (!ctrl && press.altKey) return false;
  return binding.shift === undefined || binding.shift === press.shiftKey;
};

/** The binding a key press matches, or null. */
export const bindingFor = (press: KeyPress): KeyBinding | null =>
  KEY_BINDINGS.find((binding) => matches(binding, press)) ?? null;

// ─── The shortcuts list ───────────────────────────────────────────────────────

/** One way to do something: words (a mouse action, or a key handled elsewhere), or a command's keys. */
export type Way = string | { keys: Command };

/** One row: what it does, the ways to do it, and an optional note. */
export type Shortcut = [action: string, ways: Way[], note?: string];

export interface ShortcutGroup {
  title: string;
  note?: string;
  shortcuts: Shortcut[];
}

/** The labels a way stands for: a command's keys are one way each. */
export const waysOf = (way: Way): string[] =>
  typeof way === 'string'
    ? [way]
    : KEY_BINDINGS.filter((binding) => binding.command === way.keys && binding.label).map(
        (binding) => binding.label as string,
      );

const keys = (command: Command): Way => ({ keys: command });

// Laid out the way GNOME's guidelines for shortcut windows suggest: a General
// group first, then groups in order of how often they come up at the table, the
// most used shortcuts first in each, 3 to 8 per group and one action per row.
// In a way written as text, " + " joins a held key to a mouse action.
export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: 'General',
    shortcuts: [
      ['View tool', [keys('viewTool'), keys('cancel')], 'Esc first deselects, or stops measuring'],
      ['Fog tool', [keys('fogTool')]],
      ['Effects tool', [keys('effectsTool')]],
      ['Spells tool', [keys('shapesTool')]],
      ['Markers tool', [keys('markersTool')]],
      ['Tokens tool', [keys('tokensTool')], 'When it is shown in Settings → Tools'],
      ['Grid tool', [keys('gridTool')]],
      ['Walls tool', [keys('wallsTool')]],
      ['Blackout the player screen', [keys('blackout')]],
      [
        'Show or hide the slideshow',
        [keys('slideshow')],
        'Pictures from the slideshow folder in place of the map, while you get the next one ready',
      ],
      [
        'Hold the player screen, or let it go',
        [keys('hold')],
        'Players keep the map as it is while you get the next one ready',
      ],
      [
        'Show or hide the kill screen',
        [keys('killScreen')],
        'Red words on black, for a kill; hides your own text too',
      ],
      [
        'Your own text on the player screen',
        [keys('textPanel')],
        'Opens the list of your lines, and a box to type one',
      ],
      ['Hide or show everything but the map', [keys('toggleInterface')], 'For small screens'],
      ['Undo', [keys('undo')], 'Fog changes; in the Effects, Markers or Tokens tool, their changes'],
      ['Redo', [keys('redo')]],
      ['Show this list', [keys('showShortcuts')]],
      ['Settings', [keys('openSettings')]],
    ],
  },
  {
    title: 'Fog',
    shortcuts: [
      ['Reveal', ['Drag']],
      ['Cover', ['Right-drag']],
      ['Lasso on or off', [keys('lasso')], 'Draw around a room to reveal or cover it all'],
      [
        'Rectangle on or off',
        [keys('rectangle')],
        'Drag a rectangle to reveal or cover; Ctrl snaps it to the grid',
      ],
      ['Brush size', ['Wheel', keys('brushSize')]],
      ['Paint fog from any tool', ['Shift + drag'], 'Not in the Walls tool, where Shift keeps a wall to 45°'],
    ],
  },
  {
    title: 'Fog rooms',
    note: 'Fog tool, Rooms; only you see the rooms',
    shortcuts: [
      ['Mark out a room', ['Drag on the map']],
      ['Reveal a room to the players', ['Click inside it']],
      ['Cover it again', ['Right-click inside it']],
      ['Move a room', ['Drag inside it']],
      ['Resize a room', ['Drag an edge or corner']],
      ['Snap to the grid', ['Ctrl + drag']],
      ['Copy a room', ['Ctrl+C'], 'With the mouse pointer over it'],
      ['Paste it at the mouse pointer', ['Ctrl+V'], 'On the grid if the room was'],
    ],
  },
  {
    title: 'Walls',
    note: 'Walls tool; only you see them. Universal VTT maps (.dd2vtt, .uvtt, .df2vtt) bring their own',
    shortcuts: [
      [
        'Draw walls',
        ['Click point by point'],
        'Wall: each point snaps to walls nearby, Ctrl to the grid; a click on the first point closes them',
      ],
      [
        'Keep a wall to 45° steps',
        ['Shift + click'],
        'As in drawing programs; with Ctrl, whole squares along',
      ],
      ['Finish the walls', ['Right-click', 'Enter', 'Double-click']],
      ['Take back a point', ['Backspace', 'Ctrl+Z']],
      ['Wall in a room', ['Drag'], 'Room: a rectangle of four walls'],
      ['Put a door in a wall', ['Drag along it'], 'Door'],
      [
        'Put a window in a wall',
        ['Drag along it'],
        'Window: light passes; the fog tools stop at it unless Settings lets the fog through',
      ],
    ],
  },
  {
    title: 'Doors, lights and changes',
    note: 'Walls tool, but doors open and close in the View tool too',
    shortcuts: [
      ['Open or close a door', ['Click its handle'], 'In the View and Walls tools'],
      [
        'Put down a light',
        ['Click', 'Drag out its reach'],
        'Light mode, with the toolbar’s settings; Ctrl centres it on a square',
      ],
      ['Move a light', ['Drag it'], 'In any mode of the Walls tool'],
      ['Select a wall, door or light', ['Click it'], 'Select'],
      [
        'Move it, or one end of it',
        ['Drag it', 'Drag a square handle'],
        'Walls and doors meeting there move too',
      ],
      ['Remove the selected one', ['Delete']],
      ['Remove a wall, door or light', ['Right-click it']],
    ],
  },
  {
    title: 'Markers',
    note: 'Markers tool; only you see the markers',
    shortcuts: [
      ['Put down a marker', ['Click on the map'], 'On a grid, on the squares it covers'],
      ['Move a marker', ['Drag it']],
      ['Remove a marker', ['Right-click it', keys('deleteArea')], 'Del removes the selected one'],
      ['Resize the selected marker', ['Wheel'], 'Anywhere; a square at a time on a grid'],
      ['Resize another marker', ['Wheel over it']],
      ['Size of the next marker', ['Wheel'], 'With none selected'],
      ['Change its letter', ['Type it in the Letter field'], 'A new marker gets the next free letter'],
      ['Undo a change, such as a marker removed', [keys('undo')]],
      ['Deselect', [keys('cancel')]],
    ],
  },
  {
    title: 'Tokens',
    note: 'Tokens tool; players see the tokens that aren’t hidden',
    shortcuts: [
      [
        'Put down a token',
        ['Drag it from the Tokens tab', 'Double-click it there'],
        'Plain token adds one with no picture',
      ],
      ['Move a token', ['Drag it'], 'On a grid, onto its squares while Snap is on; Ctrl does the opposite'],
      ['Remove a token', ['Right-click it', keys('deleteArea')], 'Del removes the selected one'],
      ['Resize the selected token', ['The Size slider in the toolbar']],
      ['Undo a change, such as a token moved', [keys('undo')]],
      ['Deselect', [keys('cancel')]],
    ],
  },
  {
    title: 'Player view',
    shortcuts: [
      ['Move it', ['Drag the frame'], 'View tool; Ctrl keeps it to the grid'],
      ['Move it from any tool', ['Alt + drag']],
      ['Zoom in', [keys('zoomIn')]],
      ['Zoom out', [keys('zoomOut')]],
      [
        'Zoom',
        ['Wheel over the frame'],
        'View tool; Ctrl + wheel with Settings → Mouse wheel zooms your view',
      ],
      ['Zoom in 1% steps', ['Alt + wheel'], 'Any tool'],
      ['Lock or unlock the zoom', [keys('toggleZoomLock')]],
      ['Ping with a circle', [keys('pingCircle')], 'Then click the map. P again, or Esc, stops it'],
      ['Ping with a dot', [keys('pingDot')], 'Then hold the button and move over the map'],
      ['Full screen', ['F11', 'Double-click the player screen']],
    ],
  },
  {
    title: 'Spell areas',
    shortcuts: [
      ['Move', ['Drag its dot']],
      ['Move and snap to the grid', ['Ctrl + drag']],
      ['Nudge one square', [keys('nudgeArea')], 'With Shift: 1 ft'],
      ['Resize in 5 ft steps', ['Wheel over it'], 'A line: its width'],
      ['Aim a cone or line', ['Drag the handle at its far end']],
      ['Aim in 45° steps', ['Ctrl + drag that handle']],
      ['Turn or resize a cube', ['Drag the handle on its edge']],
      ['Duplicate', [keys('duplicateArea')]],
      ['Delete', [keys('deleteArea')]],
      ['Deselect', [keys('cancel')], 'Also stops measuring the grid'],
    ],
  },
  {
    title: 'Measuring',
    note: 'Players see it only with Show players on',
    shortcuts: [
      ['Measure tool', [keys('measureTool')]],
      ['Measure a distance', ['Drag']],
      ['Measure a path round corners', ['Click each point']],
      ['Finish the path', ['Double-click', 'Enter']],
      ['Take back the last point', ['Right-click']],
      ['Clear the ruler', ['Esc', 'Backspace']],
      ['Snap the points to squares', ['Ctrl + click'], 'Straight line; Movement always snaps'],
      ['Step through the grids that fit the map', ['← →'], 'While setting the grid (Menu → Set map grid…)'],
      ['Move the grid a pixel', ['Arrow keys'], 'Offset, while setting the grid; with Shift: 10 pixels'],
    ],
  },
  {
    title: 'Effects',
    shortcuts: [
      ['Paint', ['Drag']],
      ['Erase', ['Right-drag']],
      ['Brush size', ['Wheel', keys('brushSize')]],
    ],
  },
  {
    title: 'Your own view',
    note: 'Players see no change',
    shortcuts: [
      ['Zoom', ['Ctrl + wheel', 'Pinch'], 'The wheel alone with Settings → Mouse wheel zooms your view'],
      ['Zoom in', [keys('viewZoomIn')]],
      ['Zoom out', [keys('viewZoomOut')]],
      ['Fit the map', [keys('viewFit')]],
      [
        'Pan when zoomed in',
        ['Middle-drag', 'Right-drag'],
        'Right-drag where the right button doesn’t paint: not in the Fog tool’s brush, lasso or rectangle, nor Effects',
      ],
    ],
  },
  {
    title: 'Maps and handouts',
    shortcuts: [
      ['Load a map', ['Double-click', keys('loadSelectedMap')]],
      ['Show or hide a handout', ['Double-click']],
      [
        'Remove the selected map, handout or token picture',
        [keys('deleteArea')],
        'In the library, after clicking it; it asks first',
      ],
      ['Add maps', [keys('addMaps')]],
      [
        'Paste a picture as a map or handout',
        ['Ctrl+V'],
        'A screenshot, or a picture or file copied elsewhere; it goes to the open tab',
      ],
      ['Hide or show their panel', [keys('toggleLibrary')]],
    ],
  },
  {
    title: 'Handout on the player screen',
    shortcuts: [
      ['Move', ['Drag', 'Arrow keys'], 'Arrow keys with Shift: bigger steps'],
      ['Zoom at the pointer', ['Wheel', 'Pinch']],
      ['Close', ['Esc']],
    ],
  },
];
