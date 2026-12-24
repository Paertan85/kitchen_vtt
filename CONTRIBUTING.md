# Contributing to Kitchen VTT

Thanks for your interest in improving Kitchen VTT! Bug reports, ideas and pull
requests are all welcome.

## Reporting bugs and requesting features

Open an [issue](https://github.com/Paertan85/kitchen_vtt/issues) using one of the
templates. For bugs, the most useful things to include are your operating
system, the app version, the steps to reproduce, and whether the problem is in
the GM window or on the player screen. **Menu (☰) → Report a problem…** in the
app saves a zip file with the version, your system and the log; it shows you
everything in it first.

For a feature, have a look at [ROADMAP.md](ROADMAP.md) first: it may already be
planned or listed as an idea, or have been decided against, with the reason.

## Development setup

You'll need [Node.js](https://nodejs.org/) 22 or newer.

```bash
git clone https://github.com/Paertan85/kitchen_vtt.git
cd kitchen_vtt
npm install
npm run dev
```

The other commands:

```bash
npm run dev          # start the app with hot reload
npm run typecheck    # TypeScript, strict mode
npm run lint         # ESLint
npm run format       # Prettier
npm test             # tests of src/lib, and of the library (inside Electron)
npm run test:lib     # only those of src/lib: about a second
npm run test:app     # end-to-end tests of the built app, the recovery test included
npm run test:recovery # only the recovery test: second start, lost screens, crashes
npm run audit:shipped # known high and critical problems in what the app ships
npm run check        # all of the checks: types, lint, formatting and both tests
```

To package an installer:

```bash
npm run dist:win   # Windows installer + portable .exe, written to release/
npm run dist:mac   # macOS .dmg (arm64 and x64); run this on a Mac
npm run dist:linux # Linux AppImage (x64); run this on Linux
```

Without a Mac or Linux machine, run the **CI** workflow by hand on GitHub (Actions → CI → Run workflow): it tests the app on Windows, macOS and Linux and attaches the installers for all three to the run. Pushing a version tag does the same and also drafts a GitHub release with them; see [Releasing](#releasing).

## Before opening a pull request

Please make sure these pass:

```bash
npm run typecheck
npm run lint
npm run format:check
npm test
npm run test:app
```

`npm run check` runs all five: the first four side by side, each one's output
printed in turn when it ends, then the app test alone, only once they all
pass. On Linux without a display, prefix the test commands with `xvfb-run -a`
(or run `xvfb-run -a npm run check`).

On Linux, VS Code's built-in terminal sets `ELECTRON_RUN_AS_NODE=1`, which
makes Electron start as plain Node: the tests then fail with "does not provide
an export named 'app'", and the app doesn't open. Run
`unset ELECTRON_RUN_AS_NODE` in that terminal first, or use a terminal outside
VS Code.

For changes that affect memory, `npm run memory` loads every map and shows
every handout in turn, for several rounds, and prints each process's memory
after each step (garbage collected first). Memory that keeps rising from round
to round is a leak. It uses plain grey test maps, or your own:
`npm run memory -- <folder> --rounds 3 --csv report.csv` (files in a folder
named `Handouts` become handouts). `--no-player` leaves out the player window,
`--fullscreen` puts the GM window full screen on the main display and the
player window full screen on another (a TV), `--cpu` adds the CPU each
process uses over two seconds at every step (100 is one core busy), `--peak`
adds the highest memory while each map loads, and `--switch name=value` tries
a Chromium switch. Your real library is untouched.

For changes that affect CPU, `npm run cpu -- <folder or files>` loads each map
and does what a GM does with it: moves the mouse, drags the player frame,
zooms and pans the GM view, paints fog and effects and measures, with real
mouse and key input, and prints the CPU each process uses during each action
(100 is one core busy). `--fullscreen` works as for `npm run memory`, and
`--seconds 5` makes each action longer. The mouse moves without a pause, so
compare builds and actions with each other rather than reading the numbers
as what play costs; runs vary by about a fifth. An action that had no effect
is marked, so a broken step can't pass for a cheap one.

For changes that affect how the player screen draws, connect a TV and run
`npm run frames -- <video map>`. It plays the map full screen there, once with
the player window above the GM window and once the other way round, and prints
how many frames came late or were dropped. It takes about a minute. On one
screen (`--one-screen`) it only shows that the script works.

A few guidelines:

- **Keep it light.** Kitchen VTT is meant to run well on low-end laptops. Read
  [AGENTS.md](AGENTS.md) for the design rules: event-driven work over polling,
  no per-frame JavaScript, bounded caches, and media kept out of React state.
- **Keep the main process in charge of the disk.** The renderer goes through
  the `window.electronAPI` bridge, whose type is derived from
  `electron/preload.ts`; validate anything that arrives over IPC.
- **Keep the look consistent.** Use the colour tokens in `src/index.css`
  and the controls in `src/ui/`: the cyan accent marks the active choice, crimson is only
  for things players can see change.
- **Go through the index queue.** Changes to `index.json` must use
  `mutateIndex()` from `electron/libraryStore.ts`, so concurrent saves can't
  overwrite each other.
- **Add a test** for `src/lib` in `scripts/test-lib.mjs`, for library changes in
  `scripts/test-library.mjs`, and for user-visible behaviour in
  `scripts/test-app.mjs` where practical. What happens when a window or a screen
  is lost goes in `scripts/test-recovery.mjs`.
- **Update the changelog** under "Unreleased" for anything user-facing.

## How the code is laid out

```
electron/
  main.ts           Main process: windows, IPC relays, the map-media:// protocol
  preload.ts        The window.electronAPI bridge (its type is derived from here)
  library.ts        Maps and handouts: adding, changing, removing, fog and effect files
  libraryStore.ts   The library folder and index.json (every change through mutateIndex)
  mediaFiles.ts     Reading media files: type, size, orientation, thumbnails
  project.ts        Project files: the whole library in one .kitchenvtt file
  slideshow.ts      The slideshow folder: listing its pictures, and which ones may be served
  delayedSave.ts    Saving fog and effects a moment after each change
  playerState.ts    Checks what the GM window sends for the player screen, and what Hold keeps
  screenWatch.ts    Screens that come and go: closing and reopening the player screen
  screenChanges.ts  The decisions behind it, without Electron
  windowCare.ts     Loading a crashed window again, and asking about one that hangs
  crashCount.ts     When crashes in a row are too many
  backups.ts        Dated backups of the index, fog, effects and walls
  backupRules.ts    Which backups are kept
  sceneImport.ts    Walls and lights for a map in the library, from a Foundry or Universal VTT file
  log.ts            The log file
  redact.ts         Takes names and paths out of what is logged
  report.ts         The problem report: its text and its zip file
src/
  App.tsx                      GM window layout: library panel, toolbar, tool rail, map area, dialogs
  hooks/useGmController.ts     GM window state and actions: library, loaded map, player window, shortcuts
  hooks/useLoadedMap.ts        The loaded map's state, replaced whole on load and unload
  hooks/useFog.ts              Fog mask and painting
  hooks/useFogShapeDrag.ts     Drawing a lasso or rectangle of fog
  hooks/useRoomEdits.ts        Fog rooms: adding, moving, resizing, naming, deleting
  hooks/useRoomStatus.ts       Whether each room is hidden or open, read from the fog
  hooks/useMarkers.ts          Markers: the Markers tool's colour, size and selection, and every edit
  hooks/useEffectLayer.ts      Painted effects
  hooks/useLayerHistory.ts     Undo, redo and sync, shared by fog and effects
  hooks/useItemDrag.ts         Dragging a marker, a token or a spell area on the map
  hooks/useAreas.ts            Spell areas: the list, the selection and every edit
  hooks/useSettings.ts         The GM's settings, saved as they change
  hooks/useKeepAwake.ts        Keeps the TV awake while the player screen is open
  hooks/detectGrid.ts          Reads the map's pixels, once, to look for a printed grid
  hooks/usePlayerOverlays.ts   Blackout, slideshow, kill screen and rule hints: what covers the map
  components/MapStage.tsx      Map, fog canvas, player frame and brush
  components/AreaHandles.tsx   Spell areas' handles and toolbar
  components/FogRoomsLayer.tsx Fog rooms: outlines, and in Rooms marking out and changing them (GM only)
  components/MarkersLayer.tsx  Markers: drawn over the fog, and put down and changed in the Markers tool (GM only)
  components/Toolbar.tsx       The current tool's options, the player controls and the menu (☰)
  components/ToolRail.tsx      The tools, down the left edge of the map
  components/PlayerControls.tsx The player screen, Blackout, Slideshow, True scale, Fill screen and the player view's zoom
  components/MapLibraryPanel.tsx
  components/PlayerScreen.tsx  The player window
  components/Dialogs.tsx       Welcome screen and keyboard shortcuts
  components/SettingsDialog.tsx Every setting, in one dialog
  components/SquareCheck.tsx   The square size check: 3 × 3 squares on the player screen, and its controls
  components/BackupsDialog.tsx The list of backups, and going back to one
  components/ReportDialog.tsx  Report a problem
  ui/                          Buttons, menus, dialogs, toasts and confirmations
  lib/                         Pure helpers shared by the windows and the main process:
                               grid, spell areas, rectangles, fog rooms, markers, settings, shortcuts, fog, geometry,
                               the slideshow's picture times and URLs, finding a printed grid,
                               reading Foundry scenes, the square size check,
                               and PNG encoding in a worker (png.ts)
  types/                       Types shared by all processes
scripts/            Tests and the Windows icon patch used by electron-builder
```

Both windows load the same page; the player screen is opened with `?mode=view`. The GM window owns all state and pushes it to the player screen over IPC. Fog strokes are painted in the GM window only; at the end of each stroke the GM window encodes the mask once, in a worker so the window never waits, and the main process relays that snapshot to the player screen and saves it to disk. Players therefore see a whole stroke appear at once, never the brush moving. Each fog or effects snapshot names its map and is shown only while that map is on screen, and a player window that opens or reloads gets everything it shows from the main process in one request.

Why the app stays on Electron rather than moving to Tauri is in
[docs/TAURI-DECISION.md](docs/TAURI-DECISION.md).

## Releasing

The version only changes when a release is made: minor for new features
(1.2.0), patch for a release with fixes only (1.2.1).

1. Update the screenshots in `docs/screenshots/` (shown in the README) if
   anything they show has changed since the last release.
2. Push everything that goes into the release to main first, without the
   version change, and wait for CI to pass on Windows, macOS and Linux. A
   test that fails on one of them is then fixed before there is a tag.
3. In `CHANGELOG.md`, add a heading `## X.Y.Z - YYYY-MM-DD` right under
   "Unreleased", so everything listed so far belongs to the release.
4. Set the version: `npm version X.Y.Z --no-git-tag-version`.
5. Commit as "Release X.Y.Z" and tag it: `git tag -a vX.Y.Z -m "Kitchen VTT X.Y.Z"`.
6. Push both: `git push --follow-tags`. CI tests the tag on Windows, macOS
   and Linux, builds the installers, and drafts a GitHub release with them,
   using the changelog's section as its notes.
7. On GitHub, open **Releases**, check the draft and click **Publish
   release**.

CI stops a release when something the app ships, Electron included, has a known
high or critical problem (`npm run audit:shipped` shows the same list). It also
records where each installer was built, so anyone can check a download with
`gh attestation verify <file> --repo Paertan85/kitchen_vtt`.

If a release's build fails or needs redoing, run the **CI** workflow by hand
(Actions → CI → Run workflow): choose the tag under **Use workflow from**, and
leave the version tag field empty. That way the signed record names the commit
that was built. It builds that version
again and replaces the draft's files, keeping its text. It stops if that
version is already published, so files people download never change.

## License

By contributing, you agree that your contributions will be licensed under the
[MIT License](LICENSE).
