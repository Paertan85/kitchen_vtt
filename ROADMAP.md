# Roadmap

Where Kitchen VTT might go next. Nothing here is a promise. **Next** is what is planned, **Ideas** collects thoughts that haven't been decided on, and **Decided against** keeps the reasons something was turned down, so it doesn't have to be argued again. Finished work moves to the [changelog](CHANGELOG.md).

Have an idea? Open an [issue](https://github.com/Paertan85/kitchen_vtt/issues).

## Next

- **Your own text on the player screen:** title cards (“Chapter 3: The Sunken Keep”), “Short rest”, or your own lines for the kill screen, shown the way the kill screen is.
- **Tokens** (asked for in December 2026), for groups that put some or all of their figures on the screen instead of the table. Its own tool in the tool rail, one of those Settings can hide, and a **Tokens** tab in the library beside Maps and Handouts, shown only while the tool is. No grid needed:
  - The library keeps each token picture once, for use on any map, added, pasted or dropped like handouts, and renamed or removed there. Each map saves where its tokens stand, as it does markers, and project export takes them along. A picture is shrunk to a capped size when it is added, and every copy on a map shares it.
  - Tokens are dragged from the library onto the map and moved by dragging. On a map with a grid they snap to it by default, and the Tokens tool's bar at the top turns snapping off; without a grid they move freely.
  - Size from Tiny to Gargantuan on a map with a grid, and with a handle on one without. Each library token remembers the size it was last used at.
  - Plain tokens without a picture, a colour and a letter or number drawn as markers are, so tokens work with no art at all. A round crop and a ring colour (friend or foe) for tokens with one.
  - Hidden from players, to place an ambush ahead of time and show it when it springs. A new token starts shown; the GM hides it while preparing. A token under fog is hidden from players anyway: the player screen draws tokens beneath the fog.
  - A name the GM always sees, shown to players when the GM chooses. Copies of a token are numbered ("Goblin 3"), to match the GM's notes.
  - **Defeated:** a token shown greyed and crossed out.
  - Rotate, remove and undo, as in the other tools.
  - Players see a move when the token is let go, as with fog strokes. A setting shows the token moving while it is dragged.
- **Tests the test-suite review asked for** (December 2026). Each closes a gap where a fault put in on purpose passed every test:
  - Lighting on the player screen, and a door opened in the GM window that is saved and lets light through. Seed one map's `scene.json` with a door, a light and darkness; leave Beta in daylight.
  - Mirror horizontally reaching the player screen.
  - While the player screen is held, settings (such as the grid's look) and Blackout still reach players.
  - The kill screen turning with the portrait setting (fold it into the Rotate right step).
  - The long-wall lighting check also asking for the point (60, 18), so it catches the corner ray it was written for.
  - One check over every setting rule: each refuses values of the wrong kind and takes its own, so a new setting is covered by itself. Needs `src/lib/settings.ts` in `test:build`.
  - Grid from a file or folder name: one check whose cases each need a different rule (nearer name wins, squares over PPI, PPI range, 1000 px limit, a little off still fits, `px`).
  - Forged player-screen messages for the parts `main.ts` cleans that no test sends: the grid's look, spell area squares, lighting, viewport size, the slideshow picture and the screen to open on.
  - Removing a wall segment, and picking a wall or a door, in the library test.
  - Cmd (meta) in one key press and one pointer drag, besides the Ctrl ones, so the Mac's paths run on macOS CI.
  - Project export and import from the menu, with the save and open dialogs stubbed: one round trip, maps, handouts and fog back, and a map loads.

## Ideas

### Maps and areas

- **View bookmarks:** saved framings of the player view for each map (one per room, say) to jump between.
- **GM notes:** pins on the map that only the GM sees.
- **Smaller copies of very large maps** (maybe): when a map much larger than the screens can show is added, offer to keep a smaller copy, as the app already suggests for videos too large to play smoothly. A 318-megapixel map uses 3 GB or more while it is shown (see Known limitations in the manual), and on the game laptop (integrated graphics, player screen on a 4K TV) dragging the view lags with it, though play with a still view is fine.
- **PDF handouts:** show a page of a PDF as a handout, with Chromium's built-in PDF viewer, which Electron has on every platform. For now, export the page as an image.
- **Folders in the library**, so a long campaign's maps don't crowd the panel. For now, a session's maps can be kept in a saved setup (export) and loaded from files.

### Player screen

- **Mirrored handouts:** two copies of a handout side by side, one turned 180°, so both ends of the table can read it. Both copies show the same image, so it costs almost nothing.

### Tokens

Once tokens are in (under **Next**):

- **Lock a token**, so a drag meant for the map doesn't move it.
- **Bring to front and send back**, for tokens that overlap.
- **Select and move several tokens at once.**
- **Conditions** as short text or coloured dots on a token. Icons for them would be art, to be supplied by the user.
- **A spell area that moves with a token**, as an aura. The emanation shape covers most of this already.
- **The distance a dragged token moves**, measured as the Measure tool does.
- **Cropping a token picture** in the app. Until then, pictures are prepared before they are added.

### Grid and measuring

- **Metres:** distances in metres (1.5 m squares), as in many translated rulebooks, instead of feet, for the ruler, spell areas and the grid.
- **Hex grids** (not likely to be added unless someone asks for it): for hexcrawls and games played on hexes. Drawing the grid, measuring, snapping and true scale would all need a hex version.

### Platforms

- **Touch on the Steam Deck.** The Linux build runs on a Deck, and touch works, but not well enough to recommend: for now a keyboard and mouse are needed. Find what gets in the way (such as a finger dragged over the map scrolling the page instead of painting) and tune it.
- **GM window on a small screen, such as the Steam Deck's.** Make the most of the map area on a small screen. Ctrl+Shift+B already hides the whole interface, and the toolbar fits on one line at the Deck's 1280 × 800. Look for other places the interface takes more room than it needs at that size, such as the library panel's width.
- **A Steam Deck without keyboard and mouse:** controller and trackpad bindings for the tools.
- **Flatpak** for the Steam Deck's Discover store. The AppImage covers the Deck for now.
- **Code-signed builds**, so Windows SmartScreen and macOS Gatekeeper stop warning on first launch. Needs paid certificates (Apple's costs $99 a year).

### Under the hood

- **The brush circle as the system cursor.** In the Fog and Effects tools the brush circle is drawn by the page and follows the mouse, so every mouse move redraws the GM window: just moving the mouse over the map costs about 60% of a core there, against about 30% in the View tool (measured with `npm run cpu`). A cursor image the size of the brush is drawn by the system instead, with no redraw. Chromium takes cursor images up to about 128 px, so larger brushes would keep the drawn circle.
- **Effects on very large maps:** after an effect stroke on the 318-megapixel map, the GM window keeps a whole core busy for about 2 seconds; after a fog stroke on the same map it takes about a tenth of that. Find what the effects layer does after a stroke (the size it works at, or how it is saved and sent) and bring it closer to the fog's cost.
- **VP8 video maps:** a VP8 video map (Obsidian Chamber in the test files) uses about 40% of a core in the player window the whole time it is shown, against about 8% for a VP9 one, likely because VP8 is decoded without the graphics hardware. If so, suggest a VP9 copy when one is added, as the app already suggests a smaller copy of a video too large to decode in hardware.
- **A Content-Security-Policy** for the packaged app, as Electron recommends. The app only ever shows its own files, so this is extra hardening rather than a fix.
- **No hidden menu on Windows and Linux.** The application menu is hidden there, but it is still what makes F11, Ctrl+R and Ctrl+Shift+I (and Ctrl+Q on Linux) work in both windows, and on Windows letting go of Alt used to give it keyboard focus without showing it. Remove it on Windows and Linux (the Mac keeps it: it is the menu bar at the top of the screen, and its Edit menu makes copy and paste work in text fields), handle those keys in each window's own key handler, and drop the Alt workaround in `hideMenuBar` together with the `window:altReleased` message.
- **Only if the app grows much larger** (low priority; with the app close to feature complete, maybe never):
  - Mouse actions in a table like the keys in `src/lib/shortcuts.ts`. Drags, wheel steps and held keys (Shift, Alt, Ctrl) are now written into MapStage, AreaHandles and MeasureLayer. Only needed for user-set mouse bindings or another input method (touch, pen, controller).
  - Shared state through React context or a small store (Zustand, say), if one controller hook still means passing a lot through props. Check the re-render cost on low-resource laptops first.
  - Vitest for `src/lib/` and Playwright for the app test, instead of the custom test scripts, if those become hard to maintain or new contributors join.

## Decided against

- **Showing fog strokes to players while they are painted.** Players see a stroke when the mouse is released, so a room is revealed all at once, and the mask is encoded once per stroke rather than continuously.
- **Areas snapping to the grid by default.** Some spells start in the middle of a square and others anywhere at all, so areas move freely; holding Ctrl snaps them.
- **Line of sight, vision and light from tokens** (what a token can see, how far, and light it carries). These are for online play, where the app has to work out what each player may see; at the table the GM reveals it with the fog tools. Walls, doors and lighting (from Universal VTT files, or drawn in the Walls tool) keep working without them: the walls keep the GM's fog tools inside a room, but nothing reveals what a figure could see.
- **Online token features:** players moving their own tokens, hit point and resource bars, character sheets, an initiative tracker, targeting and dice rolls. Players move their own minis, and the GM keeps track on paper, as without tokens.
- **Animated (video) tokens.** Each would keep a video decoder running the whole time it is shown.
- **Following real minis on the screen**, as some tabletop displays do. It needs a touch screen and tracking that never stops.
- **“Explored” fog** (areas the party has left shown dimmed) **and weather overlays** (rain, snow or mist over the map). Explored fog needs a second fog mask for every map, and an overlay a second video playing on top of the map, which costs on a low-end laptop. Not planned for Kitchen VTT; a fork is welcome to add them.
- **A crossfade between maps.** It would hold both maps in the player window at once: twice the memory for a very large map, and two video decoders for video maps. The fade through black holds one at a time.
- **Drawing on the player screen.** The ruler with **Show players**, and Ping, cover pointing things out.
- **Controlling the app from a phone.** It would need a server on the local network, and the app stays offline with nothing running in the background.
- **Music and ambient sound for each map.** Not planned.
- **Moving from Electron to Tauri.** A spike on the game laptop found the same memory and CPU in use (Windows' web view, WebView2, is Chromium too), a much smaller Windows download (2.6 MB against 115 MB) but a larger Linux one, and a slower start. On Linux and the Steam Deck, WebKitGTK would not play video from the app's media protocol and has no canvas blur. Not worth rewriting the main process and the tests in Rust. The numbers, and when to look again, are in [docs/TAURI-DECISION.md](docs/TAURI-DECISION.md).
- **Answering large images whole instead of streaming them**, to lower the memory peak while a very large map loads, as it did in the Tauri spike. Measured in Electron on the game laptop with the 318-megapixel map: the peak was not lower (3.4 GB streamed, 3.6 GB whole), and the main process used about 170 MB more while it held the file. The memory is the GPU's copy of the map and the decode in the player window, which don't depend on how the file arrives. Smaller copies of very large maps (under **Ideas**) would lower both the peak and the memory in use. See [docs/TAURI-DECISION.md](docs/TAURI-DECISION.md).
- **Cones never skipping a square further along.** The house rule **Cones catch the square at their tip** makes sure a cone catches the square right in front of the caster. A square further along can still be under half covered while the one behind it counts (C skipped between B and D, say); that is left to the GM to decide at the table. The same goes for a cone whose point is placed without Ctrl a little inside a square: that square counts as the caster's, so the rule can pick a square beside it. The GM places the cone and sees which squares it catches, so it won't be missed; Ctrl snaps the point onto a corner.
- **Right-click to leave a tool.** In the fog tools left click reveals and right click covers, as in many other map and fog tools, so right click stays a drawing button. Esc goes back to View.
