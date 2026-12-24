// What each bar and panel of the GM window is for, opened with the ? button
// at its end (HelpButton). The tooltips say what one button does and the line
// at the bottom of the map how the current tool takes the mouse; this puts a
// whole bar together, for a GM who doesn't know where to start. Keys are
// written for Windows; keyLabel turns them into a Mac's when shown.
//
// Keep it in step with the manual (docs/MANUAL.md) and the tooltips when a
// control changes.

export type HelpTopicId =
  | 'view'
  | 'fog'
  | 'effect'
  | 'shapes'
  | 'measure'
  | 'markers'
  | 'tokens'
  | 'grid'
  | 'walls'
  | 'player'
  | 'maps'
  | 'handouts'
  | 'tokenLibrary'
  | 'gridSetup';

export interface HelpTopic {
  title: string;
  /** What the bar or panel is for, in a sentence or two */
  intro: string;
  /** Its controls, and how the mouse and keys work with it: [name, what it does] */
  items: [name: string, text: string][];
}

export const HELP_TOPICS: Record<HelpTopicId, HelpTopic> = {
  view: {
    title: 'View tool (V)',
    intro:
      'Choose what the players see. The frame on the map is the player screen: whatever is inside the frame is what they see.',
    items: [
      [
        'Frame',
        'Drag the frame to move the player view. Scroll over it to zoom. Hold Ctrl while dragging to move it one square at a time, lined up with the grid. From any other tool, Alt+drag moves it.',
      ],
      [
        'Ping',
        'Point something out to the players. Circle (P): click the map to show a pulsing ring there. Dot (D): hold the left button and move the mouse; players see a dot with a short trail. The colour buttons next to them set the ping’s colour. Press the same key again, or Esc, to stop pinging.',
      ],
      ['Map', 'Reveal the whole map at once, or cover it all in fog again.'],
      [
        'Show grid',
        'Draw the map’s grid for the players. A click steps through off (grey), on the player screen (outlined), and on the player screen and in your window too (filled).',
      ],
      [
        'Doors and spell areas',
        'Click a door’s round handle to open or close it. Drag a spell area’s dot to move it.',
      ],
      [
        'Your own view',
        'Ctrl+scroll, or pinch, zooms only your view; the players’ view stays the same. Drag with the middle mouse button to move around.',
      ],
    ],
  },
  fog: {
    title: 'Fog tool (F)',
    intro:
      'Reveal the map as the party explores. The left mouse button reveals, the right button covers. You see the fog as a tint; players see solid black.',
    items: [
      ['Brush', 'Drag to paint. Set the brush size with the slider, the mouse wheel, or the [ and ] keys.'],
      ['Lasso (L)', 'Draw a line around an area. When you let go, the whole area is revealed or covered.'],
      ['Rectangle (R)', 'Drag out a rectangle to reveal or cover. Hold Ctrl to snap it to the grid.'],
      [
        'Rooms',
        'Mark out rooms before the session, then reveal each one with a single click during play. Drag on the map to mark a room. Click inside it to reveal it, right-click to cover it again. Drag a room to move it, or drag an edge to resize it. Type a name in the bar at its corner. Ctrl+C copies the room under the mouse; Ctrl+V pastes it at the mouse. Only you see rooms.',
      ],
      ['Map', 'Reveal the whole map at once, or cover it all in fog again.'],
      [
        'Walls',
        'If the map has walls, the fog stops at walls, closed doors and windows, so revealing one room doesn’t spill into the next.',
      ],
      [
        'From any tool',
        'Hold Shift and drag to paint fog with the brush (not in the Walls tool). Ctrl+Z undoes, Ctrl+Y redoes.',
      ],
    ],
  },
  effect: {
    title: 'Effects tool (E)',
    intro:
      'Paint fire, poison or magic onto the map, such as burning ground or a poison cloud. Players see it too, but only where the fog is revealed.',
    items: [
      [
        'Brush',
        'Left button paints, right button erases. Set the brush size with the slider, the mouse wheel, or the [ and ] keys.',
      ],
      [
        'Colour',
        'Fire, poison or magic. Poison is striped, so players can tell it from fire even without seeing colour.',
      ],
      ['Clear', 'Remove all effects from this map. Ctrl+Z brings them back.'],
      [
        'Settings',
        'Opacity → Painted effects sets how strongly effects show. If you never use this tool, untick it under Tools → Show in the tool rail.',
      ],
    ],
  },
  shapes: {
    title: 'Spells tool (S)',
    intro:
      'Place spell areas measured in feet, such as Fireball’s sphere or Cone of Cold. They need the map’s grid; the first time, you are asked to measure it.',
    items: [
      ['Colour', 'The colour for new areas, and for the selected one.'],
      [
        'Circle, Cube, Cone, Line, Emanation',
        'Add that shape in the middle of the player view. If you add another, it goes next to the first one, not on top.',
      ],
      [
        'Move',
        'Drag the area’s dot, here or in the View tool. Hold Ctrl to snap it to the grid. The arrow keys move the selected area one square; Shift+arrow moves it 1 ft.',
      ],
      [
        'Size',
        'Scroll over the area to resize it in 5 ft steps, or type the size in the small bar below the selected area.',
      ],
      [
        'Aim',
        'Cones and lines: drag the handle at the far end to aim and set the length (hold Ctrl for 45° steps). Cubes: drag the handle on one edge around to turn the cube, or towards or away from its centre to resize it.',
      ],
      [
        'Affected squares',
        'Highlight the squares each area covers (at least half of a square), so it’s clear which minis are hit. Players see them too. Each click switches mode: off (grey button), squares shown on top of the areas (outlined button), or only the squares, without the areas (filled button). By a house rule, a cone always hits the square right in front of the caster, even when less than half of it is covered; untick Settings → Cones catch the square at their tip to turn this off. Settings → Opacity sets how strongly the squares are filled.',
      ],
      ['Copy and delete', 'Ctrl+D copies the selected area, Delete removes it, and Esc deselects it.'],
    ],
  },
  measure: {
    title: 'Measure tool (M)',
    intro:
      'Measure distances in feet. Only you see the ruler, unless you turn on Show players. Needs the map’s grid.',
    items: [
      [
        'Ruler',
        'Drag across the map for a straight distance, or click point by point to measure a path around corners. Double-click or press Enter to finish. Right-click removes the last point. Esc or Backspace clears the ruler.',
      ],
      [
        'Movement',
        'Counts squares, as a creature moves, from the middle of one square to the middle of another. Settings → Movement ruler sets how diagonals count.',
      ],
      [
        'Straight line',
        'The exact distance as the crow flies, not counted in squares. Hold Ctrl to snap the ends to square centres.',
      ],
      ['Show players', 'Show the ruler on the player screen too, while you drag it.'],
    ],
  },
  markers: {
    title: 'Markers tool (K)',
    intro:
      'Round markers that only you see, even on top of the fog. Use them to plan: where enemies will appear, or where something invisible stands.',
    items: [
      ['Colour', 'Red, blue, green or yellow, for new markers and the selected one.'],
      [
        'Size',
        'On a map with a grid, in squares: 1 Medium, 2 Large, 3 Huge, 4 Gargantuan. On a map without one, in map pixels.',
      ],
      [
        'Letter',
        'Each marker shows a letter, so you remember what it stands for. A new marker gets the next unused letter. To change it, select the marker and type a letter from A to Z here.',
      ],
      ['Clear', 'Remove all markers from this map. Ctrl+Z brings them back.'],
      [
        'Mouse',
        'Click to place a marker, drag to move it, right-click to remove it. Delete removes the selected marker. Scroll over a marker to resize it.',
      ],
    ],
  },
  tokens: {
    title: 'Tokens tool (T)',
    intro:
      'Figures on the map that the players see, for when the table has no miniature for everyone. A token shows a picture from the Tokens tab, or is a plain disc with a number or a few letters. Tokens don’t need a grid.',
    items: [
      [
        'Put one down',
        'Drag a token from the Tokens tab onto the map, or double-click it there. Plain token adds one without a picture, in the middle of the player view.',
      ],
      [
        'Size',
        'On a map with a grid: Tiny, Medium, Large, Huge or Gargantuan. On a map without one, in map pixels. A token from the Tokens tab starts at the size you last gave one of it.',
      ],
      [
        'Colour',
        'The ring round a picture, or the colour of a plain token. A picture with None shows whole, not cut round.',
      ],
      [
        'Name',
        'You always see it. Players see it only with Players see name. A second token of the same picture gets a number: Goblin 2, Goblin 3.',
      ],
      [
        'Hidden',
        'Players don’t see the token; you see it faint. A token in a fogged part of the map is hidden from players anyway.',
      ],
      ['Defeated', 'Greys the token and crosses it out, for both windows.'],
      ['Rotate', 'Turns a picture token an eighth of a turn.'],
      [
        'One square',
        'On a map with a grid, two to four tokens of one size on the same square share it, each drawn smaller in its own part. A smaller token on a larger one is always drawn on top. Without a grid, tokens overlap as you put them.',
      ],
      [
        'Snap',
        'On a map with a grid, tokens keep to its squares. Turn it off to place them freely; holding Ctrl while dragging does the opposite of Snap.',
      ],
      [
        'Mouse',
        'Drag a token to move it, click it to select it, right-click it to remove it. Delete removes the selected token. The wheel zooms your view.',
      ],
      [
        'Players',
        'They see a token move once you let go. Settings → Tools can show it moving while you drag it.',
      ],
    ],
  },
  grid: {
    title: 'Grid tool (G)',
    intro:
      'Show the map’s grid to the players, and choose how it looks. While this tool is on, your window shows the grid too, so you can see the look you choose.',
    items: [
      [
        'Show grid',
        'A click steps through off, the player screen, and the player screen and your window too. The View tool has the same button.',
      ],
      [
        'Colour',
        'White, black or gray lines, or Invert, which turns each pixel under a line toward its opposite colour: for maps that change from light to dark from room to room. Invert fades on mid-gray floors.',
      ],
      ['Opacity', 'How strongly the lines show, from faint to solid.'],
      ['Width', 'The lines’ width, 1 to 4 pixels of the screen, at any zoom.'],
      [
        'Set grid',
        'Measure the map’s squares, or change them (also Menu (☰) → Set map grid…). A map needs its grid before one can be shown.',
      ],
      ['Both windows', 'The colour, opacity and width are the same for every map, and for both windows.'],
    ],
  },
  walls: {
    title: 'Walls tool (W)',
    intro:
      'Draw walls, doors, windows and lights, or import them. Only you see walls and doors; they stop the fog tools from revealing past them. Lights show on the player screen wherever the map is dark.',
    items: [
      [
        'Select',
        'Click a wall, door, window or light to select it. Drag it to move it, or drag one of its square handles to move just that end.',
      ],
      [
        'Wall',
        'Click point by point to draw. Right-click, press Enter or double-click to finish. Click the first point again to close the shape. Hold Ctrl to snap to the grid, Shift for 45° angles.',
      ],
      ['Room', 'Drag a rectangle to build four walls at once. Its corners snap to nearby walls.'],
      ['Door', 'Drag along a wall to put a door in it. Click the door’s round handle to open or close it.'],
      [
        'Window',
        'Drag along a wall to put a window in it. Light shines through, but the fog tools stop at it, unless Settings → Fog passes through windows is on.',
      ],
      [
        'Light',
        'Click to place a light, or drag to set how far it reaches. Candle, Torch, Lamp, Lantern and Magic use the reach from the rules; Reach and the colour buttons set your own. When a light is selected, they change that light.',
      ],
      [
        'Remove',
        'Remove the selected item (Delete). Right-click removes whatever is under the mouse. Ctrl+Z brings it back.',
      ],
      [
        'Import',
        'Take the walls, doors, windows and lights from a scene exported from Foundry VTT (Export Data), or from a Universal VTT file. They are fitted to this map. Ctrl+Z takes the import back.',
      ],
      [
        'Darkness',
        'How dark the map looks on the player screen where no light reaches, from Daylight (the map as it is) to Pitch black.',
      ],
    ],
  },
  player: {
    title: 'Player controls',
    intro:
      'Control what the players see, whichever tool you are using. When this bar turns red, the players are not seeing the map, and the bar tells you how to bring it back.',
    items: [
      [
        'Player screen',
        'Open or close the player window; a red dot means it is open. Use the arrow next to it to choose which screen it opens on.',
      ],
      ['Blackout (B)', 'Turn the player screen black while you set up the next scene.'],
      [
        'Slideshow (Shift+B)',
        'Show pictures from your slideshow folder instead of the map, while you prepare the next one. Choose the folder in Settings.',
      ],
      [
        'Hold (H)',
        'Freeze the player screen on this map while you load and prepare another one. Press H again to show players what you see.',
      ],
      [
        'Time of day',
        'Make this map look like dawn, dusk or night on the player screen, and set how bright it is.',
      ],
      [
        'True scale',
        'Zoom so the map’s squares are the same size as your miniatures’ squares. Needs the screen size and your square size in Settings, where you can check it on the player screen.',
      ],
      ['Fill screen', 'Zoom so the map fills the whole player screen, with no black edges.'],
      [
        'Lock and zoom',
        'The padlock (Space) stops the zoom from changing by accident. To zoom, type a percentage, or press + and −.',
      ],
      [
        'Text (Ctrl+Shift+K)',
        'Show your own words on black, such as a title card or “Short rest”. Keep lines ready in its list, or type one. The skull marks a kill line: red, and one Ctrl+K can pick.',
      ],
      [
        'Kill screen (Ctrl+K)',
        'Show red words on black, for the moment an enemy falls. Ctrl+K also hides your own text.',
      ],
    ],
  },
  maps: {
    title: 'Maps',
    intro:
      'Your maps. Each map remembers its own fog, rooms, markers, effects, walls and player view. Everything is saved as you go and comes back when you load the map again.',
    items: [
      [
        'Add maps…',
        'Images, WebM videos and Universal VTT files (.dd2vtt, .uvtt, .df2vtt). You can also drop files here, press Ctrl+O, or paste a picture with Ctrl+V.',
      ],
      [
        'Load',
        'Double-click a map, or select it and press Enter. While the player screen is open, Live marks the map the players see.',
      ],
      [
        '⋯ menu',
        'Rename, set the grid, import walls, rotate, mirror or remove a map. Delete removes the selected map too.',
      ],
      ['Order', 'Drag a map up or down the list.'],
      [
        'Grid',
        'Each map shows whether its grid is set. Maps with their size in the file name, such as forest_32x32.jpg, get their grid automatically.',
      ],
      ['Panel', 'Ctrl+B hides or shows this panel, to give the map more room.'],
    ],
  },
  handouts: {
    title: 'Handouts',
    intro: 'Letters, portraits or clues to show the players full screen, instead of the map.',
    items: [
      [
        'Add handouts…',
        'Pictures from your computer. You can also drop them here, or paste one with Ctrl+V.',
      ],
      ['Show', 'Double-click a handout to show it on the player screen. Double-click it again to hide it.'],
      [
        'On the player screen',
        'Drag the handout or use the arrow keys to move it. Scroll or pinch to zoom. Esc closes it.',
      ],
      [
        '⋯ menu',
        'Show or hide, rename, rotate or remove a handout. Delete removes the selected handout too.',
      ],
    ],
  },
  tokenLibrary: {
    title: 'Tokens',
    intro: 'Pictures for tokens, kept once for every map. Shown while the Tokens tool is (Settings → Tools).',
    items: [
      [
        'Add tokens…',
        'Pictures from your computer: PNG, JPEG, WebP, GIF or BMP. You can also drop them here, or paste one with Ctrl+V. Each is shrunk to a small copy when added; the original isn’t kept or changed.',
      ],
      [
        'Put one on the map',
        'Drag a token onto the map, or double-click it to put one in the middle of the player view.',
      ],
      [
        '⋯ menu',
        'Rename or remove a token. Delete removes the selected one too. Removing it leaves tokens of it on maps, as plain tokens with its name.',
      ],
    ],
  },
  gridSetup: {
    title: 'Setting the grid',
    intro:
      'Tell Kitchen VTT how big the map’s squares are. Spell areas, the Measure tool and True scale need it. Pick one of three ways at the left of the bar, then Offset to line it up if it needs it.',
    items: [
      [
        'Click corners',
        'Click one corner of a square on the map, then the opposite corner. For better accuracy, click opposite corners of a block of several squares instead. Then type how many squares lie between the clicks.',
      ],
      [
        'Fit to image size',
        'Starts from the grid printed on the map, if it can see one. Press ← and → to try each grid of whole squares that fits the map, until the light blue grid lines up with the map’s squares.',
      ],
      [
        'Type size',
        'Type the squares across the map, or the pixels per square, as the map’s maker often gives them. The grid starts at the map’s top-left corner; click a corner of a square on the map to line it up there instead.',
      ],
      [
        'Offset',
        'Move the grid shown, or the map’s own, until its lines sit on the map’s: drag it on the map, press the arrow keys (a pixel; with Shift, 10), or type how far right (x) and down (y) it starts, in map pixels.',
      ],
      ['Feet per square', 'Usually 5.'],
      ['Save grid', 'Keep the grid. Cancel (Esc) leaves the map as it was.'],
      [
        'Set by itself',
        'Maps with their size in the file name, such as forest_32x32.jpg, and Universal VTT files set their grid themselves.',
      ],
    ],
  },
};
