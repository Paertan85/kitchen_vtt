# Kitchen VTT

A light, offline virtual tabletop for playing in person with miniatures: maps
and fog of war, run from a modest laptop. No accounts, no server, no internet
connection, and nothing running in the background while you're not touching
it. For Windows, macOS and Linux, including the Steam Deck.

You run Kitchen VTT on your laptop. The **GM window** stays on your screen, where you pick maps, paint fog of war and decide what the players see. The **player screen** goes on a TV, a monitor laid flat on the table, or a projector, and shows only the part of the map you've framed, with unrevealed areas in solid black.

**Quick setup:** add a map, paint away the fog, and frame what the players see.

| GM window                                                                                                                                                                                                      | Player screen                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| ![The GM window with the Fog tool: the map library on the left, a dungeon with two rooms revealed and the rest under indigo fog, and the white player-view frame with its grid](docs/screenshots/gm-quick.jpg) | ![The player screen: the two revealed rooms with the map's grid, and everything still fogged in black](docs/screenshots/player-quick.jpg) |

**At the table:** spell areas with the squares they cover, painted effects, markers only the GM sees, and a measured path shown to the players.

| GM window                                                                                                                                                                                                                                                                               | Player screen                                                                                                                                                                                           |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ![The GM window with the Spells tool: a magic emanation, a poison cone, a fire cube, a magic line and a fire sphere with the squares they cover outlined, painted poison, markers A and B, and the selected cube's size and colour toolbar](docs/screenshots/gm-window-full-spells.jpg) | ![The player screen: the same spell areas with a small dot on each one's point of origin, the painted poison and the measured 65 ft path, without the markers](docs/screenshots/player-screen-full.jpg) |
| ![The GM window with the Measure tool: a 65 ft path from marker A to marker B around the spell areas, with Show players on](docs/screenshots/gm-window-full-measure.jpg)                                                                                                                |                                                                                                                                                                                                         |

**Universal VTT maps:** a Dungeondraft map with its grid, walls, doors, windows and lights, lit at night on the player screen.

| GM window                                                                                                                                                                                                                                                                               | Player screen                                                                                                                                                                                                     |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ![The GM window with the View tool: a tavern and the street outside it, its walls outlined in cyan, closed doors in red, open doors in green and windows in violet, tokens in the street, and the white player-view frame over the main hall](docs/screenshots/gm-window-uvtt-view.jpg) | ![The player screen at night: the tavern's main hall and side rooms lit by their lamps, with the walls' shadows, the tokens dim in the dark street, and unexplored rooms black](docs/screenshots/player-uvtt.jpg) |
| ![The GM window with the Walls tool and its Light mode: every light in the tavern drawn as a dot with its dashed reach, one selected, and the bar with light kinds, reach, colours and Darkness: Night](docs/screenshots/gm-window-uvtt-walls.jpg)                                      |                                                                                                                                                                                                                   |

**Tokens:** figures on the map for the players, from your own pictures or plain numbered discs.

| GM window                                                                                                                                                                                                                                                                                                              | Player screen                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ![The GM window with the Tokens tool, zoomed in on a tavern street: the Tokens tab with three pictures, two heroes and four goblins on the map, one goblin crossed out as defeated and a hidden one faded, and the toolbar for the selected Goblin 2 with colour, size, name and Snap](docs/screenshots/gm-tokens.jpg) | ![The player screen with the tavern in daylight: the same tokens at true scale, the defeated goblin greyed and crossed out, and the hidden goblin left out](docs/screenshots/player-tokens.jpg) |

**Handouts:** a picture for the players, shown over the map with a double-click.

| GM window                                                                                                                                 | Player screen                                                                                                                             |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| ![The GM window with the Handouts tab open: the handout marked Live, and the map still loaded behind it](docs/screenshots/gm-handout.jpg) | ![The player screen showing the handout: a hand-drawn floor plan of a house with its rooms labelled](docs/screenshots/player-handout.jpg) |

**Your own text:** a title card or “Short rest” in white on black, typed or kept ready in a list.

| GM window                                                                                                                                                                                                                                | Player screen                                                                                               |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| ![The GM window with the Text panel open: four kept lines, Chapter 3: The Sunken Keep shown in crimson because players see it, The goblin chief falls marked as a kill line, and a box to type a new line](docs/screenshots/gm-text.jpg) | ![The player screen showing Chapter 3: The Sunken Keep in white on black](docs/screenshots/player-text.jpg) |

**Grid, help and settings:** the Grid tool sets how the map's grid looks in both windows; Help at the bottom of the tool rail explains the current tool; Settings is sorted into sections.

| Grid and help                                                                                                                                                                                                              | Settings                                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| ![The GM window with the Grid tool: the grid drawn in Invert, two pixels wide, over a cave with spell areas, and the bar with Show grid, the four line colours, Opacity, Width and Set grid](docs/screenshots/gm-grid.jpg) | ![The Settings dialog: Player screen, New maps and Slideshow on the left; Tools and Rules on the right](docs/screenshots/gm-settings.jpg) |
| ![The GM window with the Spells tool's help open beside the tool rail, and Affected squares showing the squares alone, without the areas' shapes](docs/screenshots/gm-help.jpg)                                            |                                                                                                                                           |

## About

Welcome to my hobby project Kitchen VTT that I created because I wanted a basic, low resource VTT that me and my friends use when we play.
We only play locally with mini figures on my kitchen table at home, hence the name. We do not need online capabilities, initiative tracker etc., so I wanted to create something that fit how we play. We usually don't use tokens either, but I added them for when I use my small portable monitor, and because another user asked for them.
First of all I have used AI to generate code for this project. But no AI art, music or other artistic assets are AI generated nor will there be any. Yes I drew the icon myself. In Paint.

I am a senior engineer but I program VHDL mostly. Or System Verilog. Even though an FPGA-based VTT sounds interesting it would be far from practical.
So while I am quite experienced in designing robust firmware I lack the skills to make something like this within any reasonable time without AI.

Also this is based upon Lazy DM Companion I found on github https://github.com/felipeabviana/lazy_dm_companion if you want an even more basic, great little program.
Not much code is still the same and I have added a lot. But still thanks to Felipe for giving me something to start from.

So this is a VTT I wanted to make because my group play locally only with a weak laptop and an OLED TV lying flat connected by HDMI.
I wanted just maps and fog of war basically. Focus of the software is low system resource usage. Features have been added but I am trying to keep it simple.

I will write more of the text myself when it is more feature complete but from here the rest of the text is mostly AI generated that gets updated as features change or gets added.

## Features

- **Fog of war.** Paint it away, draw around an area, or drag a rectangle. Mark
  out a dungeon's rooms beforehand and reveal each with a click as the party
  walks in.
- **True-scale grid.** The map's squares come out the size of your minis on the
  screen on the table.
- **Spell areas.** Spheres, cubes, cones, lines and emanations, with the
  squares they cover outlined, as in the 2024 rules.
- **Measuring.** Movement with diagonals at 5, 10, 5 ft, or a straight line,
  shown to the players when you choose.
- **Markers** only you see, to plan with, and **painted effects** (fire,
  poison, magic) the players see.
- **Tokens**, for figures you'd rather show on the screen: your own pictures
  or plain numbered discs, with or without a grid, hidden from players until
  you show them. Off until you turn the tool on.
- **Blackout, slideshow, kill screen and your own text** (title cards,
  “Short rest”), with a short 5E rules reminder on the blackout and the
  slideshow.
- **Handouts.** Letters, portraits and clues shown full screen.
- **Universal VTT maps** from Dungeondraft and other map makers, with their
  grid, walls, doors, windows and lights. The fog stops at walls, and the
  player screen is lit by the map's lights at night. The **Walls** tool draws
  walls and lights on any map, or takes them from a Foundry VTT scene.
- **Animated maps.** WebM videos alongside PNG, JPEG, GIF, WebP and BMP images.
- **Everything saved as you go.** Each map comes back with its fog, rooms,
  markers, effects and framing, with dated backups, and the whole library
  moves to another computer as one file.

Every feature and control is described in the **[manual](docs/MANUAL.md)**.

## Download

Prebuilt Windows, macOS and Linux builds are published on the [Releases](https://github.com/Paertan85/kitchen_vtt/releases) page when available. The builds are not code-signed, so Windows SmartScreen and macOS Gatekeeper will warn the first time you open them. On a Mac, right-click the app and choose **Open**; if macOS says the app is damaged, run `xattr -cr "/Applications/Kitchen VTT.app"` in Terminal once.

The macOS build needs macOS 13 (Ventura) or later. It is tested automatically but hasn't been tried on a real Mac yet; reports are welcome.

On Linux, including a Steam Deck in desktop mode, download the `.AppImage`, make it executable (right-click → Properties → Permissions, or `chmod +x`) and open it. It runs from your home folder, so SteamOS updates don't remove it. Touch works on the Deck but isn't comfortable to use yet, so connect a keyboard and mouse; they work as on a PC.

To build it yourself, see [CONTRIBUTING.md](CONTRIBUTING.md#development-setup).

## Quick start

1. Click **Add maps…** in the library, or drop image or WebM files onto it.
   New maps start without fog: cover one with **Map → Cover entire
   map** in the Fog tool, or tick **Settings → Cover new maps in fog**.
2. Click **Player screen**, at the right of the toolbar. With a second screen
   connected, such as the table TV, it opens full screen there.
3. With the **View** tool, drag the frame to choose what the players see, and
   scroll over it to zoom.
4. Switch to the **Fog** tool and paint to reveal areas as the party explores.

Everything is saved as you go. The [manual](docs/MANUAL.md#running-a-session)
has more, such as starting maps fogged and setting up a true-scale grid.

## More

- [Manual](docs/MANUAL.md): every feature and control
- [Changelog](CHANGELOG.md): what changed in each version
- [Roadmap](ROADMAP.md): what is planned, and ideas not decided on yet
- [Contributing](CONTRIBUTING.md): building from source, the code, and
  reporting bugs

## Built with

[Electron](https://www.electronjs.org/), [React](https://react.dev/), [TypeScript](https://www.typescriptlang.org/), [Vite](https://vite.dev/) and [Tailwind CSS](https://tailwindcss.com/). Typeface: [IBM Plex Sans](https://github.com/IBM/plex) (SIL Open Font License), bundled with the app.

It runs on Electron, which brings the same browser engine to every platform. I tested a move to Tauri, but on the laptops Kitchen VTT is made for it saved little memory and no CPU, so Kitchen VTT stays on Electron ([why](docs/TAURI-DECISION.md)).

## License

[MIT](LICENSE) © Paertan85

The rules reminders shown on the blackout and the slideshow are summaries of
fifth edition rules:

This work includes material from the System Reference Document 5.2.1 ("SRD 5.2.1") by Wizards of the Coast LLC, available at https://www.dndbeyond.com/srd. The SRD 5.2.1 is licensed under the Creative Commons Attribution 4.0 International License, available at https://creativecommons.org/licenses/by/4.0/legalcode.
