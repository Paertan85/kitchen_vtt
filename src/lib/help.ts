// What each bar and panel of the DM window is for, opened with the ? button
// at its end (HelpButton). The tooltips say what one button does and the line
// at the bottom of the map how the current tool takes the mouse; this puts a
// whole bar together, for a DM who doesn't know where to start. Keys are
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
  | 'walls'
  | 'player'
  | 'maps'
  | 'handouts'
  | 'grid';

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
      'Choose what the players see. The frame on the map is the player screen: what is inside it is what they see.',
    items: [
      [
        'Frame',
        'Drag it to move the player view, and scroll over it to zoom. Ctrl+drag moves it a whole square at a time, lined up with the grid. In any other tool, Alt+drag moves it.',
      ],
      [
        'Ping',
        'Circle (P): click the map to pulse a ring there. Dot (D): hold the left button and move, and players see a dot with a short trail. Pick its colour beside. The same key again, or Esc, turns it off.',
      ],
      ['Map', 'Reveal or cover all of the map’s fog at once.'],
      ['Show grid', 'Draw the map’s measured grid on the player screen too.'],
      [
        'Doors and spell areas',
        'Click a door’s round handle to open or close it. Drag a spell area’s dot to move it.',
      ],
      [
        'Your own view',
        'Ctrl+scroll or pinch zooms your view only, never the players’. Drag with the middle mouse button to pan it.',
      ],
    ],
  },
  fog: {
    title: 'Fog tool (F)',
    intro:
      'Reveal the map as the party explores. The left mouse button reveals, the right one covers. You see fog as a tint; players see black.',
    items: [
      ['Brush', 'Drag to paint. The slider, the mouse wheel, or [ and ] size it.'],
      ['Lasso (L)', 'Draw around an area: when you let go, all of it is revealed or covered at once.'],
      ['Rectangle (R)', 'Drag a rectangle. Ctrl snaps it to the grid.'],
      [
        'Rooms',
        'Mark out rooms before the session by dragging round them, then click inside one to reveal it, right-click to cover it. Drag a room to move it or an edge to resize it, and name it in its bar. Ctrl+C and Ctrl+V copy one. Only you see them.',
      ],
      ['Map', 'Reveal or cover all of the map at once.'],
      [
        'Walls',
        'On a map with walls, the fog stops at walls, closed doors and windows, so revealing one room doesn’t spill into the next.',
      ],
      [
        'From any tool',
        'Hold Shift to paint fog with the brush (except in the Walls tool). Ctrl+Z and Ctrl+Y undo and redo.',
      ],
    ],
  },
  effect: {
    title: 'Effects tool (E)',
    intro:
      'Paint fire, poison or magic onto the map, for burning ground or a poison cloud. Players see it too, under the fog.',
    items: [
      [
        'Brush',
        'The left button paints, the right one erases. The slider, the mouse wheel, or [ and ] size the brush.',
      ],
      ['Colour', 'Fire, poison or magic. Poison is hatched, so it can be told from fire without colour.'],
      ['Clear', 'Remove all effects from this map. Ctrl+Z brings them back.'],
      [
        'Settings',
        'Opacity sets how strongly effects show. Show the Effects and Spells tools hides this tool when you don’t use it.',
      ],
    ],
  },
  shapes: {
    title: 'Spells tool (S)',
    intro:
      'Place spell areas sized in feet, such as Fireball’s sphere or a cone of cold. They need the map’s grid; the first one asks you to measure it.',
    items: [
      ['Colour', 'The colour of new areas, and of the selected one.'],
      [
        'Circle, Cube, Cone, Line, Emanation',
        'Add one in the middle of the player view; another one lands beside it.',
      ],
      [
        'Move',
        'Drag its dot, here or in the View tool; Ctrl snaps it to the grid. The arrow keys move it a square, Shift+arrow 1 ft.',
      ],
      ['Size', 'The mouse wheel over it, in 5 ft steps, or type the size in its own bar.'],
      [
        'Aim',
        'Drag the handle at a cone’s or line’s tip to aim it and set its length (Ctrl: 45° steps). A cube’s handle turns and sizes it.',
      ],
      [
        'Affected squares',
        'The squares each area covers at least half of, on the player screen too, so it is plain which minis are caught. A click steps through off (grey), the squares over the areas (outlined), and the squares alone without the areas’ shapes (filled). A cone always catches the square at its tip, a house rule Settings can turn off. Settings → Opacity sets how strongly they are filled.',
      ],
      ['Copy and delete', 'Ctrl+D copies the selected area, Delete removes it, Esc lets go of it.'],
    ],
  },
  measure: {
    title: 'Measure tool (M)',
    intro: 'Measure distances in feet. Only you see the ruler unless you show it. Needs the map’s grid.',
    items: [
      [
        'Ruler',
        'Drag across the map, or click point by point for a path round corners. Double-click or Enter finishes it, right-click takes back a point, Esc or Backspace clears it.',
      ],
      [
        'Movement',
        'Counts squares, from the middle of one to the middle of another. Settings → Movement ruler sets how diagonals count.',
      ],
      ['Straight line', 'As the crow flies, not counted in squares. Ctrl snaps the ends to square centres.'],
      ['Show players', 'The ruler appears on the player screen too, as you drag it.'],
    ],
  },
  markers: {
    title: 'Markers tool (K)',
    intro:
      'Round markers only you see, over the fog too, to plan with: where enemies will appear, or where something invisible stands.',
    items: [
      ['Colour', 'Red, blue, green or yellow, for new markers and the selected one.'],
      [
        'Size',
        'On a map with a grid, in squares: 1 Medium, 2 Large, 3 Huge, 4 Gargantuan. Without a grid, in pixels of the map.',
      ],
      [
        'Letter',
        'Each marker shows a letter, so you know what it stands for. A new one gets the next free letter; type A to Z here to change the selected one’s.',
      ],
      ['Clear', 'Remove all markers from this map. Ctrl+Z brings them back.'],
      [
        'Mouse',
        'Click to put one down, drag to move it, right-click to remove it (or Delete for the selected one). The mouse wheel sizes it.',
      ],
    ],
  },
  walls: {
    title: 'Walls tool (W)',
    intro:
      'Walls, doors, windows and lights, drawn by hand or brought by a Universal VTT file. Only you see walls and doors: the fog tools stop at them. Lights show on the player screen where the map is dark.',
    items: [
      [
        'Select',
        'Click a wall, door, window or light to select it. Drag it to move it, or drag a square handle to move that end.',
      ],
      [
        'Wall',
        'Click point by point. Right-click, Enter or a double-click finishes; a click on the first point closes the walls round. Ctrl snaps to the grid, Shift to 45°.',
      ],
      ['Room', 'Drag a rectangle to wall in a room. Its corners snap to walls nearby.'],
      ['Door', 'Drag along a wall to put a door in it. Click its round handle to open or close it.'],
      [
        'Window',
        'Drag along a wall to put a window in it. Light passes; the fog tools stop at it unless Settings → Fog passes through windows is on.',
      ],
      [
        'Light',
        'Click to put down a light, or drag out its reach. Candle, Torch, Lamp, Lantern and Magic have their reach from the rules; Reach and the colours set your own. With a light selected, they change that light.',
      ],
      [
        'Remove',
        'Remove what is selected (Delete). Right-click removes what is under the mouse. Ctrl+Z brings it back.',
      ],
      [
        'Darkness',
        'How dark the map is on the player screen where no light reaches, from Daylight (the map as it is) to Pitch black.',
      ],
    ],
  },
  player: {
    title: 'Player controls',
    intro:
      'What the players see, whatever the tool. When this bar turns red, players see something other than the map, and it says how to go back.',
    items: [
      [
        'Player screen',
        'Open or close the player window; a red dot means it is open. The arrow beside it chooses which screen it goes on.',
      ],
      ['Blackout (B)', 'Hide everything on the player screen while you set up the next scene.'],
      [
        'Slideshow (Shift+B)',
        'Show pictures from the slideshow folder in place of the map, while you get the next one ready. Choose the folder in Settings.',
      ],
      [
        'Hold (H)',
        'Players keep seeing this map as it is now, while you load another one and get it ready. H again shows them yours.',
      ],
      ['Time of day', 'Dawn, dusk or night, and the brightness, for this map on the player screen.'],
      [
        'True scale',
        'Zoom so the map’s squares match your miniatures. Needs the screen’s size and your square size in Settings.',
      ],
      ['Fill screen', 'Zoom so the map fills the player screen with no black edges.'],
      [
        'Lock and zoom',
        'The padlock (Space) keeps the zoom from changing by accident. Type a percentage, or use the + and − keys.',
      ],
      ['Kill screen (Ctrl+K)', 'Red words on black, for the moment an enemy falls.'],
    ],
  },
  maps: {
    title: 'Maps',
    intro:
      'Your maps. Each keeps its fog, rooms, markers, effects, walls and framing, saved as you go and back when you load it again.',
    items: [
      [
        'Add maps…',
        'Images, WebM videos and Universal VTT files (.dd2vtt, .uvtt, .df2vtt). Or drop files here, press Ctrl+O, or paste a picture with Ctrl+V.',
      ],
      ['Load', 'Double-click a map, or select it and press Enter. Live marks the one the players see.'],
      ['⋯ menu', 'Rename, measure the grid, rotate, mirror or remove a map.'],
      ['Order', 'Drag a map up or down the list to move it.'],
      [
        'Grid',
        'A card says whether its map has a grid. Maps named with their size, such as forest_32x32.jpg, get one as they are added.',
      ],
      ['Panel', 'Ctrl+B hides or shows this panel, for more room for the map.'],
    ],
  },
  handouts: {
    title: 'Handouts',
    intro: 'Letters, portraits or clues to show to the players, full screen in place of the map.',
    items: [
      ['Add handouts…', 'Pictures from your computer. Or drop them here, or paste one with Ctrl+V.'],
      ['Show', 'Double-click a handout to show it on the player screen, and again to hide it.'],
      [
        'On the player screen',
        'Drag it or use the arrow keys to move it; the mouse wheel or a pinch zooms it. Esc closes it.',
      ],
      ['⋯ menu', 'Show or hide, rotate or remove a handout.'],
    ],
  },
  grid: {
    title: 'Measuring the grid',
    intro: 'Spell areas, the Measure tool and True scale need to know how big the map’s squares are.',
    items: [
      [
        'By hand',
        'Click one corner of a square, then the opposite corner of the same square, or of a block of squares for more accuracy, and type how many squares are between the clicks.',
      ],
      [
        'Fit to image size',
        'Steps through the grids of whole squares that fit the map (← and →) until the light blue grid lines up.',
      ],
      ['Feet per square', 'Usually 5.'],
      ['Save grid', 'Keep the grid shown. Cancel (Esc) leaves the map as it was.'],
      [
        'Without measuring',
        'Maps named with their size, such as forest_32x32.jpg, and Universal VTT files bring their grid with them.',
      ],
    ],
  },
};
