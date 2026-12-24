// End-to-end smoke test: launches the built app against a seeded library and
// drives the real windows: per-map state across restarts and map switches,
// fog painting with undo and redo, blackout, the map menu, the player window
// and the navigation guards.
//
//   npm run test:app            (Linux CI: xvfb-run -a npm run test:app)
//
// Uses a scratch userData directory, so your real library is untouched.

import { app, BrowserWindow, dialog, ipcMain, Menu, net, screen as displays } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { checks } from './checks.mjs';
import { driver, makePng, sleep, waitFor } from './app-driver.mjs';
import { scratchDir } from './scratch-dir.mjs';
import crypto from 'node:crypto';

// By channel: run before the main process answers a request, with what came
// with it, to count one, keep one waiting or let a message overtake its answer
const beforeAnswer = {};
const handle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, handler) =>
  handle(channel, async (event, ...args) => {
    await beforeAnswer[channel]?.(...args);
    return handler(event, ...args);
  });
// Its own folder first: the app takes its one-copy lock on it as it loads
const userData = scratchDir('app-test');
app.setPath('userData', userData);
await import('../dist-electron/main.js'); // must load before `ready` (registers the media protocol)

// ─── Helpers ──────────────────────────────────────────────────────────────────

// Player-state messages from the GM window, to see what reaches the player screen
let playerStates = 0;
// The last one as sent, to send a changed copy as if from the GM window
let lastPlayerState = null;
ipcMain.on('player:state', (_event, state) => {
  playerStates += 1;
  lastPlayerState = state;
});
// The last fog and view position sent, to send them again the same way
const lastSent = {};
for (const channel of ['fog:snapshot', 'viewport:pan']) {
  ipcMain.on(channel, (event, ...args) => {
    if (event.sender) lastSent[channel] = args;
  });
}
// The size the player screen last reported, to send it again as if from there
let lastViewportSize = null;
ipcMain.on('viewport:size', (event, ...size) => {
  if (event.sender) lastViewportSize = size;
});

/**
 * What the main process passes on to `target` of a message sent as if from a
 * window: each message's arguments. The relays are synchronous, so whatever
 * gets through is sent before emit returns.
 */
function relayedTo(target, channel, ...args) {
  const contents = target.webContents;
  const send = contents.send;
  const sent = [];
  contents.send = (name, ...sentArgs) => {
    if (name === channel) sent.push(sentArgs);
    return send.call(contents, name, ...sentArgs);
  };
  try {
    ipcMain.emit(channel, {}, ...args);
  } finally {
    contents.send = send;
  }
  return sent;
}

const { check, summary } = checks('App test failed');

/** A plain grey 24-bit BMP, which the main process can't decode (so it makes no thumbnail). */
function makeBmp(width, height) {
  const row = Math.ceil((width * 3) / 4) * 4;
  const pixels = Buffer.alloc(row * height, 150);
  const header = Buffer.alloc(54);
  header.write('BM', 0, 'latin1');
  header.writeUInt32LE(54 + pixels.length, 2);
  header.writeUInt32LE(54, 10);
  header.writeUInt32LE(40, 14);
  header.writeInt32LE(width, 18);
  header.writeInt32LE(height, 22);
  header.writeUInt16LE(1, 26);
  header.writeUInt16LE(24, 28);
  header.writeUInt32LE(pixels.length, 34);
  return Buffer.concat([header, pixels]);
}

// ─── Seed a library: map A was last used at 250% with a custom pan ───────────

const libraryDir = path.join(userData, 'library');
const readIndex = () => JSON.parse(fs.readFileSync(path.join(libraryDir, 'index.json'), 'utf8'));
const mapEntry = (id, name, zoom, pan) => ({
  id,
  name,
  mediaType: 'image',
  width: 800,
  height: 600,
  zoom,
  pan,
  rotation: 0,
  mirrorHorizontal: false,
  mirrorVertical: false,
  hasFog: false,
  addedAt: Date.now(),
});
fs.mkdirSync(path.join(libraryDir, 'handouts', 'h_grey'), { recursive: true });
fs.writeFileSync(path.join(libraryDir, 'handouts', 'h_grey', 'image.bmp'), makeBmp(64, 32));
// Gamma has every value a map keeps, to check they come back when it is
// loaded and stay its own; added earlier, so it is last in the library
const gamma = {
  ...mapEntry('m_gamma', 'Gamma', 1, { x: 0, y: 0 }),
  addedAt: Date.now() - 60_000,
  rotation: 90,
  grid: { cell: 50, offsetX: 0, offsetY: 0, feetPerCell: 5 },
  circles: [{ id: 'c1', x: 300, y: 200, radiusFt: 10, kind: 'fire', shape: 'circle', angle: 0, widthFt: 5 }],
  rooms: [{ id: 'r1', x: 100, y: 100, width: 200, height: 150, name: 'Hall' }],
  markers: [{ id: 'k1', x: 500, y: 300, radius: 50, color: 'blue', letter: 'G' }],
  timeOfDay: 'night',
  brightness: 0.6,
};
// Delta is dark, with a torch left of a wall down its middle and a closed
// door in that wall; added earliest, so it is last in the library
const delta = {
  ...mapEntry('m_delta', 'Delta', 1, { x: 0, y: 0 }),
  addedAt: Date.now() - 120_000,
  hasScene: true,
};
for (const id of ['m_alpha', 'm_beta', 'm_gamma', 'm_delta']) {
  fs.mkdirSync(path.join(libraryDir, id), { recursive: true });
  fs.writeFileSync(path.join(libraryDir, id, 'image.png'), makePng(800, 600));
}
// Beta has one wall, down its middle, which the fog tools stop at; in daylight, so no lighting
fs.writeFileSync(
  path.join(libraryDir, 'm_beta', 'scene.json'),
  JSON.stringify({
    walls: [[400, 0, 400, 600]],
    doors: [],
    lights: [],
    ambient: '#ffffff',
    bakedLighting: false,
  }),
);
fs.writeFileSync(
  path.join(libraryDir, 'm_delta', 'scene.json'),
  JSON.stringify({
    walls: [
      [400, 0, 400, 250],
      [400, 350, 400, 600],
    ],
    doors: [{ id: 'd1', a: { x: 400, y: 250 }, b: { x: 400, y: 350 }, open: false }],
    lights: [{ x: 300, y: 300, range: 300, color: '#ffffff', intensity: 1 }],
    ambient: '#202020',
    bakedLighting: false,
  }),
);
fs.writeFileSync(
  path.join(libraryDir, 'index.json'),
  JSON.stringify({
    // Settings in the pre-1.1 format, to check they're migrated
    settings: { currentMapId: 'm_alpha', playerViewDiagonal: '27', gridSize: '1' },
    maps: [
      mapEntry('m_alpha', 'Alpha', 2.5, { x: 50, y: 40 }),
      { ...mapEntry('m_beta', 'Beta', 1, { x: 0, y: 0 }), hasScene: true },
      gamma,
      delta,
    ],
    handouts: [{ id: 'h_grey', name: 'Grey note', width: 64, height: 32, rotation: 0, addedAt: Date.now() }],
  }),
);

// ─── Drive the app ────────────────────────────────────────────────────────────

const fogHash = () => {
  try {
    return crypto
      .createHash('sha1')
      .update(fs.readFileSync(path.join(libraryDir, 'm_alpha', 'fog.png')))
      .digest('hex');
  } catch {
    return null;
  }
};

app.whenReady().then(async () => {
  while (!BrowserWindow.getAllWindows()[0]) await sleep(10);
  const main = BrowserWindow.getAllWindows()[0];
  if (main.webContents.isLoading())
    await new Promise((resolve) => main.webContents.once('did-finish-load', resolve));

  const { js, settle, click, clickText } = driver(main);
  const zoomText = () => js(`document.querySelector('[aria-label="Zoom percentage"]').value`);
  // The Settings dialog: Ctrl+, opens it, its × closes it (Esc would also clear the ruler)
  const openSettings = async () => {
    await press(',', { ctrlKey: true });
    await sleep(200);
  };
  const closeSettings = async () => {
    await click('[role="dialog"] [aria-label="Close"]');
    await sleep(200);
  };
  const settingsCheck = (label) => click(`[role="dialog"] input[aria-label="${label}"]`);
  // The Spells tool's buttons, one per spell area shape
  const addArea = (label) => clickText(label);
  const playerButton = `[...document.querySelectorAll('button')].find((b) => /^(Open|Close) the player window/.test(b.title))`;
  // From the page, as a real key is: a keydown sent to window itself would
  // reach its listeners in the order they were added, capture or not
  const press = (key, init = {}) =>
    js(
      `document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true, ...${JSON.stringify(init)} }))`,
    );
  // A key pressed where the focus is, as the browser sends it
  const pressFocused = (key, init = {}) =>
    js(
      `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true, ...${JSON.stringify(init)} }))`,
    );
  const loadMap = (name) =>
    js(
      `document.querySelector('button[aria-label="${name}"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`,
    );
  // Presses and moves report the held button, as a real drag does (or pointer
  // capture is never taken); `keys` are held throughout, such as ['control']
  const mouse = (type, x, y, button = 'left', keys = []) =>
    main.webContents.sendInputEvent({
      type,
      x: Math.round(x),
      y: Math.round(y),
      button,
      clickCount: 1,
      modifiers: type === 'mouseUp' ? keys : [...keys, `${button}ButtonDown`],
    });
  // The mouse moved with no button held
  const hover = (point) =>
    main.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(point.x), y: Math.round(point.y) });
  const centerOf = (selector) =>
    js(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null;
      const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  // The GM page is ready once it has drawn its toolbar
  await waitFor(() => js(`!!document.querySelector('[aria-label="Zoom percentage"]')`));
  const drag = async (from, dx, dy, button = 'left', keys = []) => {
    mouse('mouseDown', from.x, from.y, button, keys);
    for (let i = 1; i <= 5; i++) {
      mouse('mouseMove', from.x + (dx * i) / 5, from.y + (dy * i) / 5, button, keys);
      await sleep(30);
    }
    mouse('mouseUp', from.x + dx, from.y + dy, button, keys);
  };

  try {
    check(
      'sandboxed preload exposes the API',
      (await js('typeof window.electronAPI?.loadLibrary')) === 'function',
    );
    check(
      'saved zoom is restored on startup',
      await waitFor(async () => (await zoomText()) === '250'),
      `${await zoomText()}%`,
    );

    // The welcome screen opens on start-up until its checkbox turns it off,
    // and the menu (☰) brings it back
    const welcomeOpen = () =>
      js(`document.querySelector('[role="dialog"] h2')?.textContent === 'Welcome to Kitchen VTT'`);
    const welcomeBox = `[role="dialog"] input[type="checkbox"]`;
    check('the welcome screen opens on start-up', await waitFor(welcomeOpen));
    await click(welcomeBox);
    check(
      'its checkbox stops it opening on start-up',
      await waitFor(() => readIndex().settings.showWelcome === false),
    );
    await clickText('Get started');
    await sleep(200);
    check('Get started closes it', !(await js(`!!document.querySelector('[role="dialog"]')`)));
    await click('[aria-label="Menu"]');
    await sleep(100);
    await clickText('Welcome…');
    check(
      'Menu → Welcome… opens it again, with the box still ticked',
      (await waitFor(welcomeOpen)) && (await js(`document.querySelector('${welcomeBox}').checked`)),
    );
    check(
      'Tab goes round in a dialog, not on to the window behind it',
      await js(`(() => {
        const panel = document.querySelector('[role="dialog"]');
        const controls = [...panel.querySelectorAll('button, input')];
        const [first, last] = [controls[0], controls.at(-1)];
        const tab = (shiftKey) =>
          document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true }));
        last.focus();
        tab(false);
        const wrapped = document.activeElement === first;
        tab(true);
        return controls.length > 1 && wrapped && document.activeElement === last;
      })()`),
    );
    await press('Escape');
    await sleep(200);

    // The media protocol answers Range requests with exactly those bytes: a
    // video resumes and loops by asking for the rest of the file from an
    // offset, and the whole file in reply put garbage on the player screen
    const alphaDir = path.join(libraryDir, 'm_alpha');
    const alphaBytes = fs.readFileSync(
      path.join(
        alphaDir,
        fs.readdirSync(alphaDir).find((f) => f.startsWith('image.')),
      ),
    );
    const fetchMedia = async (range) => {
      const response = await net.fetch('map-media://m_alpha', range ? { headers: { Range: range } } : {});
      return {
        status: response.status,
        contentRange: response.headers.get('content-range'),
        bytes: Buffer.from(await response.arrayBuffer()),
      };
    };
    const half = Math.floor(alphaBytes.length / 2);
    const whole = await fetchMedia(null);
    check('the media protocol serves a whole file', whole.status === 200 && whole.bytes.equals(alphaBytes));
    const rest = await fetchMedia(`bytes=${half}-`);
    check(
      'asked for the rest of a file, it sends exactly that',
      rest.status === 206 &&
        rest.contentRange === `bytes ${half}-${alphaBytes.length - 1}/${alphaBytes.length}` &&
        rest.bytes.equals(alphaBytes.subarray(half)),
      `${rest.status} ${rest.contentRange} ${rest.bytes.length} bytes`,
    );
    const middle = await fetchMedia('bytes=10-19');
    check(
      'a bounded range gets just those bytes',
      middle.status === 206 && middle.bytes.equals(alphaBytes.subarray(10, 20)),
    );
    check(
      'a range past the end is refused',
      (await fetchMedia(`bytes=${alphaBytes.length}-`)).status === 416,
    );
    check(
      'pre-1.1 settings are migrated',
      (await waitFor(() => readIndex().settings.playerScreenDiagonal === 27)) === true,
    );

    // True scale before the player screen is open: a note right beneath the
    // button (it is in the toolbar) says so, with a button that opens it
    await clickText('True scale');
    await sleep(200);
    const trueScaleNote = await js(`(() => {
      const note = document.querySelector('[role="dialog"][aria-label="True scale"]');
      const button = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'True scale');
      if (!note) return null;
      const n = note.getBoundingClientRect(), b = button.getBoundingClientRect();
      return { beneath: n.top >= b.bottom && n.top - b.bottom < 12 && n.left < b.right && n.right > b.left, text: note.textContent };
    })()`);
    check(
      'True scale without the player screen shows a note right beneath it',
      !!trueScaleNote?.beneath && trueScaleNote.text.includes('Open player screen'),
      JSON.stringify(trueScaleNote),
    );
    await press('Escape');
    await sleep(100);
    check(
      'Escape closes the note',
      (await js(`!!document.querySelector('[role="dialog"][aria-label="True scale"]')`)) === false,
    );

    // The loaded map's card says Live only while there is a player screen,
    // and its tooltip gives its details rather than its name
    const liveMark = () =>
      js(`(() => { const card = document.querySelector('button[aria-label="Alpha"]');
        const live = [...card.querySelectorAll('span')].find((s) => s.textContent === 'Live');
        return { live: live ? live.className : null, title: card.title }; })()`);
    check('no Live mark before the player screen opens', (await liveMark()).live === null);
    check(
      'a card’s tooltip gives its details, not its name',
      !(await liveMark()).title.includes('Alpha'),
      (await liveMark()).title,
    );
    await js(`${playerButton}.click()`);
    await waitFor(() => BrowserWindow.getAllWindows().length === 2);
    // The GM window knows it is open once the main process answers, which on a
    // slow machine comes a moment after the window itself
    check(
      'Player screen opens the player window',
      BrowserWindow.getAllWindows().length === 2 &&
        (await waitFor(async () => (await js(`${playerButton}.title`)).startsWith('Close'))) === true,
    );
    await js(`${playerButton}.click()`);
    check(
      'clicking Player screen again closes it',
      (await waitFor(() => BrowserWindow.getAllWindows().length === 1)) === true &&
        (await waitFor(async () => (await js(`${playerButton}.title`)).startsWith('Open'))) === true,
    );
    await js(`${playerButton}.click()`);
    await waitFor(() => BrowserWindow.getAllWindows().length === 2);
    {
      const opened = BrowserWindow.getAllWindows().find((w) => w !== main);
      if (opened.webContents.isLoading())
        await new Promise((resolve) => opened.webContents.once('did-finish-load', resolve));
    }
    // The True scale note's Open player screen only opens it, or brings it to the front
    await js('window.electronAPI.openPlayerWindow()');
    // A pause, not a wait: a second window would be a failure
    await sleep(200);
    const player = BrowserWindow.getAllWindows().find((w) => w !== main);
    check('opening it again reuses the player window', BrowserWindow.getAllWindows().length === 2);
    // With a second display it opens full screen there; on one screen, in a window
    {
      const gmDisplay = displays.getDisplayMatching(main.getBounds()).id;
      const playerDisplay = displays.getDisplayMatching(player.getBounds()).id;
      const another = displays.getAllDisplays().length > 1;
      check(
        another
          ? 'the player screen opens full screen on a display the GM window isn’t on'
          : 'on a single display the player screen opens in a window',
        another
          ? (await waitFor(() => player.isFullScreen())) && playerDisplay !== gmDisplay
          : !player.isFullScreen(),
        `${displays.getAllDisplays().length} display(s), full screen: ${player.isFullScreen()}`,
      );
      // The rest of the test expects a player window in a window
      if (player.isFullScreen()) {
        player.setFullScreen(false);
        await waitFor(() => !player.isFullScreen());
        await sleep(600);
      }

      // The menu beside Player screen lists the screens and puts the player window on one
      const screenItems = `[...document.querySelectorAll('[role="menu"] [role="menuitemcheckbox"]')]`;
      await js(`document.querySelector('button[aria-label="Choose the player screen"]').click()`);
      await waitFor(async () => (await js(`${screenItems}.length`)) > 0);
      const items = await js(
        `${screenItems}.map((item) => ({ text: item.textContent.replace('✓', ''), checked: item.getAttribute('aria-checked') }))`,
      );
      check(
        'the screen menu lists every screen',
        items.length === displays.getAllDisplays().length &&
          items.every((item) => item.text.startsWith('Screen ')),
        JSON.stringify(items),
      );
      check(
        'with the one the player window is on ticked, and the GM window’s marked',
        items.filter((item) => item.checked === 'true').length === 1 &&
          items.filter((item) => item.text.includes('GM window')).length === 1,
        JSON.stringify(items),
      );
      const gmItem = items.findIndex((item) => item.text.includes('GM window'));
      await js(`${screenItems}[${gmItem}].click()`);
      check(
        'choosing the GM window’s screen puts the player window there, in a window',
        (await waitFor(() => displays.getDisplayMatching(player.getBounds()).id === gmDisplay)) === true &&
          !player.isFullScreen(),
      );
      check(
        'and the library keeps the choice',
        (await waitFor(() => readIndex().settings.playerDisplayId === gmDisplay)) === true,
        String(readIndex().settings.playerDisplayId),
      );
    }
    check(
      'the status shows the player screen is live',
      (await js(`${playerButton}.textContent`)).includes('live'),
    );
    check(
      'and the loaded map is marked Live, in the accent colour',
      (await waitFor(async () => (await liveMark()).live?.includes('text-accent'))) === true,
      String((await liveMark()).live),
    );

    // A reloaded player window (Ctrl+R on it) reports the same size as
    // before, so the GM window sends no new pan: it must still show the map
    // Shown, not just there: the map stays hidden until its fog is in place
    const playerShowsMap = () =>
      js(
        `(() => { const img = document.querySelector('main img');
          return !!img && getComputedStyle(img).visibility === 'visible'; })()`,
        player,
      );
    check('the player screen shows the map', await waitFor(playerShowsMap));
    player.webContents.reload();
    await new Promise((resolve) => player.webContents.once('did-finish-load', resolve));
    check('a reloaded player screen shows the map again', await waitFor(playerShowsMap));

    // Hold (H): players keep the map while the GM loads another and gets it ready
    {
      const playerMap = () => js(`document.querySelector('main img')?.getAttribute('src') ?? null`, player);
      const holdButton = `[...document.querySelectorAll('[aria-label="Player screen"] button')].find((b) => b.textContent.includes('Hold'))`;
      const shownBefore = await playerMap();
      await press('h');
      check(
        'H holds the player screen',
        (await waitFor(async () => (await js(`${holdButton}.getAttribute('aria-pressed')`)) === 'true')) ===
          true,
      );
      await loadMap('Beta');
      await waitFor(() => readIndex().settings.currentMapId === 'm_beta');
      // A pause, not a wait: the check is that players keep the map they had
      await sleep(1000);
      check(
        'while held, players keep the map they had when another is loaded',
        shownBefore === 'map-media://m_alpha' && (await playerMap()) === shownBefore,
        `${shownBefore} → ${await playerMap()}`,
      );
      check(
        'and the toolbar says so',
        ((await js(`document.querySelector('[aria-label="Player screen"]').title`)) ?? '').includes(
          'held on “Alpha”',
        ),
      );
      player.webContents.reload();
      await new Promise((resolve) => player.webContents.once('did-finish-load', resolve));
      await waitFor(playerShowsMap);
      check(
        'a player screen reloaded while held still shows the held map',
        (await playerMap()) === shownBefore,
      );
      // Each fade layer the player screen shows, with the map under it
      await js(
        `window.__fades = [];
        window.__fadeWatch = new MutationObserver(() => {
          const fade = document.querySelector('[data-map-fade]');
          const seen = fade && fade.dataset.mapFade + ' ' + (document.querySelector('main img')?.getAttribute('src') ?? '');
          if (seen && window.__fades.at(-1) !== seen) window.__fades.push(seen);
        });
        window.__fadeWatch.observe(document.querySelector('main'), { subtree: true, childList: true, attributes: true });`,
        player,
      );
      await press('h');
      check(
        'H again shows players the map the GM has',
        (await waitFor(async () => (await playerMap()) === 'map-media://m_beta')) === true &&
          (await waitFor(playerShowsMap)) === true,
        String(await playerMap()),
      );
      const noFade = () => js(`!document.querySelector('[data-map-fade]')`, player);
      await waitFor(noFade);
      const heldFades = await js('window.__fades.splice(0)', player);
      check(
        'letting go of Hold fades the held map to black and the new one in',
        heldFades.join() === 'out map-media://m_alpha,black map-media://m_beta,in map-media://m_beta',
        heldFades.join(' | '),
      );
      await loadMap('Alpha');
      await waitFor(() => readIndex().settings.currentMapId === 'm_alpha');
      await waitFor(async () => (await playerMap()) === 'map-media://m_alpha');
      await waitFor(playerShowsMap);
      check('and the fade ends', (await waitFor(noFade)) === true);
      const switchFades = await js('window.__fadeWatch.disconnect(); window.__fades', player);
      check(
        'switching maps fades through black too',
        switchFades[0] === 'out map-media://m_beta' && switchFades.at(-1) === 'in map-media://m_alpha',
        switchFades.join(' | '),
      );
      await sleep(600);
    }

    // The main process checks what the GM window sends for the player screen:
    // forged messages, sent as if from the GM window, never reach it
    {
      const relayed = (channel, ...args) => relayedTo(player, channel, ...args).map((sent) => sent[0]);
      const realState = lastPlayerState;
      const png = 'data:image/png;base64,iVBORw0KGgo=';
      const ruler = {
        points: [
          { x: 10, y: 10 },
          { x: 60, y: 10 },
        ],
        feet: 5,
      };
      // What the GM window really sends gets through, so the forged ones are told apart
      const tokenDrag = { mapId: 'm_alpha', id: 'k1', x: 10, y: 10 };
      const valid = [
        ['player:state', realState],
        ['ruler:update', ruler],
        ['ruler:update', null],
        ['ping:show', { x: 10, y: 10, color: 'red' }],
        ['ping:dot', { x: 10, y: 10, color: 'red' }],
        ['ping:dot', null],
        ['tokens:drag', tokenDrag],
        ['tokens:drag', null],
        ['effects:snapshot', { mapId: 'm_alpha', dataUrl: null, persist: false }],
        ['fog:snapshot', ...(lastSent['fog:snapshot'] ?? [])],
        ['viewport:pan', ...(lastSent['viewport:pan'] ?? [])],
      ];
      const stopped = valid.filter(([channel, ...args]) => relayed(channel, ...args).length !== 1);
      const passed = stopped.length === 0;
      check(
        'valid player screen messages are relayed',
        passed,
        stopped.map(([channel]) => channel).join(', '),
      );
      const forged = {
        'a map that isn’t a library file': ['player:state', { ...realState, mediaUrl: 'file:///etc/hosts' }],
        'a zoom of 0': ['player:state', { ...realState, zoom: 0 }],
        'a zoom that isn’t a number': ['player:state', { ...realState, zoom: NaN }],
        'a map turned 45°': ['player:state', { ...realState, rotation: 45 }],
        'a handout turned 45°': ['player:state', { ...realState, handoutRotation: 45 }],
        'a map of another type': ['player:state', { ...realState, mediaType: 'audio' }],
        'a state that isn’t an object': ['player:state', 'state'],
        'a ruler of one point': ['ruler:update', { points: [{ x: 0, y: 0 }], feet: 0 }],
        'a ruler of 10,000 points': [
          'ruler:update',
          { points: Array.from({ length: 10_000 }, (_, x) => ({ x, y: 0 })), feet: 5 },
        ],
        'a ruler without a distance': ['ruler:update', { ...ruler, feet: NaN }],
        'a ping of another colour': ['ping:show', { x: 10, y: 10, color: 'chartreuse' }],
        'a ping off any point': ['ping:show', { x: '10', y: 10, color: 'red' }],
        'a ping dot of another colour': ['ping:dot', { x: 10, y: 10, color: 'chartreuse' }],
        'a dragged token without a place': ['tokens:drag', { ...tokenDrag, x: NaN }],
        'a dragged token of a bad id': ['tokens:drag', { ...tokenDrag, id: '../x' }],
        'a dragged token on a map not on screen': ['tokens:drag', { ...tokenDrag, mapId: 'm_beta' }],
        'fog that isn’t a PNG': [
          'fog:snapshot',
          { mapId: 'm_alpha', dataUrl: 'data:text/html,hi', persist: false },
        ],
        'fog for a map not on screen': ['fog:snapshot', { mapId: 'm_beta', dataUrl: png, persist: false }],
        'fog without its map': ['fog:snapshot', { mapId: 5, dataUrl: png, persist: false }],
        'effects that aren’t a PNG': [
          'effects:snapshot',
          { mapId: 'm_alpha', dataUrl: 'data:image/svg+xml,<svg/>', persist: false },
        ],
        'effects for a map not on screen': [
          'effects:snapshot',
          { mapId: 'm_beta', dataUrl: png, persist: false },
        ],
      };
      const leaked = Object.entries(forged)
        .filter(([, [channel, payload]]) => relayed(channel, payload).length > 0)
        .map(([name]) => name);
      leaked.push(
        ...(relayed('viewport:pan', NaN, 0).length > 0 ? ['a view position that isn’t a number'] : []),
      );
      check(
        'forged player screen messages are never relayed',
        passed && leaked.length === 0,
        leaked.join(', '),
      );
      // The text screen takes the GM's own words, so only one line of plain text
      const textWith = (textScreen) => relayed('player:state', { ...realState, textScreen })[0]?.textScreen;
      const ownText = { text: '<b>Short</b> rest', rotation: 270, kill: false };
      check(
        'a text screen of the GM’s own words is kept as it is',
        JSON.stringify(textWith(ownText)) === JSON.stringify(ownText) &&
          textWith({ ...ownText, kill: true })?.kill === true,
        JSON.stringify(textWith(ownText)),
      );
      const forgedText = [
        { ...ownText, text: 'two\nlines' },
        { ...ownText, text: 'x'.repeat(121) },
        { ...ownText, text: ' untidy ' },
        { ...ownText, text: '' },
        { ...ownText, text: 5 },
        { ...ownText, rotation: 45 },
        'FINISH IT!',
      ].filter((forgedScreen) => textWith(forgedScreen) !== null);
      check(
        'a text screen of more than one line of text, or turned some other way, is left out of the state',
        forgedText.length === 0,
        JSON.stringify(forgedText),
      );
      // Each part of the state the main process cleans: a valid value is kept,
      // a forged one is left out or takes its default
      const stateWith = (change) => relayed('player:state', { ...realState, ...change })[0];
      const areaGrid = { cell: 50, offsetX: 0, offsetY: 0, rule: 'alternate', coneTip: true };
      const slideshow = { listing: 'zzzz', count: 1, seconds: 20, portraitRotation: 270 };
      const cleanedParts = {
        'the grid’s look': [
          JSON.stringify(stateWith({ gridStyle: { color: 'black', opacity: 0.8, width: 3 } })?.gridStyle) ===
            JSON.stringify({ color: 'black', opacity: 0.8, width: 3 }),
          JSON.stringify(stateWith({ gridStyle: { color: 'plaid', opacity: 5, width: 9 } })?.gridStyle) ===
            JSON.stringify({ color: 'white', opacity: 0.35, width: 1 }) &&
            JSON.stringify(stateWith({ gridStyle: 'invert' })?.gridStyle) ===
              JSON.stringify({ color: 'white', opacity: 0.35, width: 1 }),
        ],
        'the spell areas’ squares': [
          JSON.stringify(stateWith({ areaGrid })?.areaGrid) === JSON.stringify(areaGrid) &&
            stateWith({ areaSquaresOnly: true })?.areaSquaresOnly === true,
          stateWith({ areaGrid: { ...areaGrid, rule: 'bogus' } })?.areaGrid === null &&
            stateWith({ areaGrid: { ...areaGrid, cell: 1 } })?.areaGrid === null &&
            stateWith({ areaGrid: { ...areaGrid, offsetX: '0' } })?.areaGrid === null &&
            stateWith({ areaSquaresOnly: 'yes' })?.areaSquaresOnly === false,
        ],
        // A slideshow of a listing the main process never made (the real one is checked with the slideshow)
        'a slideshow': [true, stateWith({ slideshow })?.slideshow === null],
      };
      const lighting = {
        mapId: 'm_alpha',
        segments: [0, 0, 10, 0],
        lights: [{ x: 5, y: 5, range: 10, color: '#ffffff', intensity: 1 }],
        ambient: '#202020',
      };
      cleanedParts.lighting = [
        relayed('scene:lighting', lighting).length === 1 && relayed('scene:lighting', null).length === 1,
        [
          { ...lighting, mapId: '../x' },
          { ...lighting, segments: [0, 0, 10] },
          { ...lighting, lights: [{ ...lighting.lights[0], color: 'red' }] },
          'lighting',
        ].every((forgedLighting) => relayed('scene:lighting', forgedLighting).length === 0),
      ];
      // The player screen's size goes to the GM window
      const toGm = (...size) => relayedTo(main, 'viewport:size', ...size).length;
      cleanedParts['the player screen’s size'] = [
        !!lastViewportSize && toGm(...lastViewportSize) === 1,
        toGm(0, 600) + toGm(800, NaN) + toGm('800', 600) + toGm(-800, 600) === 0,
      ];
      // A screen to open the player window on that isn't one of the displays
      const chosenScreen = readIndex().settings.playerDisplayId;
      const playerBounds = JSON.stringify(player.getBounds());
      const openedOn = await js(
        `Promise.all(['1', 1.5, -12345, null].map((id) => window.electronAPI.openPlayerOn(id)))`,
      );
      cleanedParts['a screen that isn’t there'] = [
        true,
        openedOn.every((opened) => opened === false) &&
          readIndex().settings.playerDisplayId === chosenScreen &&
          JSON.stringify(player.getBounds()) === playerBounds,
      ];
      const kept = Object.entries(cleanedParts).filter(([, [valid]]) => !valid);
      const notCleaned = Object.entries(cleanedParts).filter(([, [, refused]]) => !refused);
      check(
        'what the GM window sends for each of these is kept',
        kept.length === 0,
        kept.map(([name]) => name).join(', '),
      );
      check(
        'and a forged value is left out',
        notCleaned.length === 0,
        notCleaned.map(([name]) => name).join(', '),
      );
      // The GM window's own state again
      relayed('player:state', realState);
    }

    // Time of day: Night tints and darkens the map on the player screen with
    // one multiply layer, and the brightness darkens it further; both are kept
    // for the map. Plain day at full brightness has no layer at all.
    {
      const layer = () =>
        js(
          `(() => { const el = document.querySelector('[aria-label="Time of day"]');
            return el ? getComputedStyle(el).mixBlendMode + ' ' + getComputedStyle(el).backgroundColor : null; })()`,
          player,
        );
      const alpha = () => readIndex().maps.find((m) => m.id === 'm_alpha');
      const openTime = () =>
        js(
          `[...document.querySelectorAll('[aria-label="Player screen"] button')].find((b) => b.title.startsWith('Time of day')).click()`,
        );
      const pickTime = (label) =>
        js(
          `[...document.querySelectorAll('[role="dialog"][aria-label="Time of day"] button')].find((b) => b.textContent.trim() === '${label}').click()`,
        );
      const setBrightness = (value) =>
        js(`(() => {
          const input = document.querySelector('[role="dialog"] input[aria-label="Brightness"]');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '${value}');
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
      check('a map in plain daylight has no layer over it', (await layer()) === null);
      await openTime();
      await sleep(200);
      await pickTime('Night');
      check(
        'Night tints the map on the player screen with a multiply layer',
        ((await waitFor(layer)) ?? '').startsWith('multiply rgb(85, 105, 170)'),
        String(await layer()),
      );
      check('and is kept for the map', (await waitFor(() => alpha().timeOfDay === 'night')) === true);
      await setBrightness(0.5);
      check(
        'the brightness darkens it further, and is kept too',
        (await waitFor(async () => (await layer())?.endsWith('rgb(43, 53, 85)'))) === true &&
          (await waitFor(() => alpha().brightness === 0.5)) === true,
        String(await layer()),
      );
      await pickTime('Day');
      await setBrightness(1);
      check(
        'back to Day at full brightness, the layer is gone',
        (await waitFor(async () => (await layer()) === null)) === true &&
          (await waitFor(() => alpha().timeOfDay === 'day' && alpha().brightness === 1)) === true,
      );
      // A popover isn't a modal dialog: the shortcuts still work while it is open
      const blackedOut = () => js(`!!document.querySelector('[aria-label="Blackout"]')`, player);
      await press('b');
      check(
        'shortcuts still work while a popover is open',
        (await js(`!!document.querySelector('[role="dialog"][aria-label="Time of day"]')`)) === true &&
          (await waitFor(blackedOut)) === true,
      );
      await press('b');
      await waitFor(async () => !(await blackedOut()));
      await openTime();
      await sleep(200);
    }

    // The View tool's pings: Circle pulses a ring where clicked, Dot follows
    // a held button with a trail, both for the players too, in the chosen colour
    {
      const pings = (win) => js(`document.querySelectorAll('[data-ping]').length`, win);
      const pingColor = (win) => js(`document.querySelector('[data-ping]')?.style.borderColor ?? null`, win);
      const trailActive = (win) => js(`!!document.querySelector('[data-ping-trail][data-active]')`, win);
      const pingButton = (label) =>
        `[...document.querySelectorAll('[aria-label="Ping"] button')].find((b) => b.textContent.trim() === '${label}')`;
      const pressed = (label) => js(`${pingButton(label)}.getAttribute('aria-pressed') === 'true'`);
      const frameBox = () =>
        js(`(() => { const r = document.querySelector('[aria-label="Player view"]').getBoundingClientRect();
          return Math.round(r.x) + ',' + Math.round(r.y); })()`);
      await press('v');
      await sleep(200);
      await press('p');
      await sleep(200);
      check('P turns the circle ping on', await pressed('Circle'));
      await click('[aria-label="Ping colour"] [aria-label="Cyan"]');
      check(
        'the ping colour is a setting',
        (await waitFor(() => readIndex().settings.pingColor === 'cyan')) === true,
      );
      const at = await centerOf('[aria-label="Player view"]');
      const boxBefore = await frameBox();
      mouse('mouseDown', at.x, at.y);
      mouse('mouseMove', at.x + 20, at.y + 10);
      mouse('mouseUp', at.x + 20, at.y + 10);
      check(
        'a click pings the spot, in the GM window and on the player screen',
        (await waitFor(async () => (await pings()) > 0 && (await pings(player)) > 0, 2000)) === true,
        `${await pings()} / ${await pings(player)}`,
      );
      check(
        'in the chosen colour',
        (await pingColor()) === 'rgb(40, 220, 240)' && (await pingColor(player)) === 'rgb(40, 220, 240)',
        `${await pingColor()} / ${await pingColor(player)}`,
      );
      check('and with a ping tool on, the frame isn’t dragged', (await frameBox()) === boxBefore);
      check(
        'the ring is gone when its animation ends',
        (await waitFor(async () => (await pings()) === 0 && (await pings(player)) === 0, 6000)) === true,
      );
      await js(`${pingButton('Dot')}.click()`);
      await sleep(200);
      check('Dot takes over from Circle', (await pressed('Dot')) && !(await pressed('Circle')));
      await press('d');
      await sleep(200);
      check('D turns it off again', !(await pressed('Dot')));
      await press('f');
      await press('d');
      check(
        'and from another tool, D goes to the View tool with the dot on',
        (await waitFor(() => pressed('Dot'), 2000)) === true,
      );
      mouse('mouseDown', at.x, at.y);
      for (let i = 1; i <= 5; i++) {
        mouse('mouseMove', at.x + 15 * i, at.y + 8 * i);
        await sleep(30);
      }
      check(
        'a held button moves the dot, with its trail, on the player screen too',
        (await waitFor(async () => (await trailActive()) && (await trailActive(player)), 2000)) === true,
      );
      mouse('mouseUp', at.x + 75, at.y + 40);
      check(
        'let go, the trail fades and its canvas is emptied',
        (await waitFor(async () => !(await trailActive()) && !(await trailActive(player)), 4000)) === true &&
          (await js(`document.querySelector('[data-ping-trail]').width`, player)) === 0,
      );
      check('and the frame stayed where it was', (await frameBox()) === boxBefore);
      await js(`${pingButton('Circle')}.click()`);
      await press('h');
      await waitFor(
        async () =>
          (await js(
            `[...document.querySelectorAll('[aria-label="Player screen"] button')].find((b) => b.textContent.includes('Hold')).getAttribute('aria-pressed')`,
          )) === 'true',
      );
      mouse('mouseDown', at.x, at.y);
      mouse('mouseUp', at.x, at.y);
      await sleep(500);
      check('while the player screen is held, players see no ping', (await pings(player)) === 0);
      await press('h');
      await waitFor(playerShowsMap);
      await press('Escape');
      await sleep(200);
      check('Esc turns the ping tool off', !(await pressed('Circle')) && !(await pressed('Dot')));
      check(
        'and stays in the View tool',
        (await js(`document.querySelector('[role="note"]')?.textContent ?? ''`)).startsWith('Drag the frame'),
      );
      await click('[aria-label="Ping"] button');
      await click('[aria-label="Ping colour"] [aria-label="Red"]');
      await press('Escape');
      await waitFor(() => readIndex().settings.pingColor === 'red');
      await sleep(300);
    }

    // The maps and handouts panel hides with its button and returns with Ctrl+B
    const panelShown = () =>
      js(`getComputedStyle(document.getElementById('library-panel')).display !== 'none'`);
    const mapWidth = () => js(`document.querySelector('main').getBoundingClientRect().width`);
    const widthWithPanel = await mapWidth();
    await js(`document.querySelector('[aria-controls="library-panel"]').click()`);
    check(
      'the panel button hides the maps and handouts',
      (await waitFor(async () => (await panelShown()) === false)) === true,
    );
    check(
      'the map gets the room',
      (await mapWidth()) > widthWithPanel,
      `${widthWithPanel} → ${await mapWidth()}`,
    );
    // Saved to disk a moment later; a slow machine can take longer than the pause above
    check(
      'hiding the panel is remembered',
      (await waitFor(() => readIndex().settings.showLibrary === false)) === true,
    );
    await press('b', { ctrlKey: true });
    check(
      'Ctrl+B shows the panel again',
      (await waitFor(panelShown)) === true &&
        (await waitFor(() => readIndex().settings.showLibrary === true)) === true,
    );
    // Cmd on a Mac: every shortcut takes Cmd for Ctrl
    await press('b', { metaKey: true });
    check('Cmd+B hides it', (await waitFor(async () => (await panelShown()) === false)) === true);
    await press('b', { metaKey: true });
    check(
      'and shows it again',
      (await waitFor(panelShown)) === true &&
        (await waitFor(() => readIndex().settings.showLibrary === true)) === true,
    );

    // The panel is as narrow as a card's details allow, and only a long name widens it
    const panelWidth = () =>
      js(`Math.round(document.getElementById('library-panel').getBoundingClientRect().width)`);
    check('short names keep the panel narrow', (await panelWidth()) === 244, `${await panelWidth()} px`);
    const detailsRoom = await js(`(() => {
      const column = document.querySelector('button[aria-label="Beta"] > span:last-child');
      const sample = document.createElement('span');
      sample.className = 'text-xs';
      sample.style.cssText = 'position: absolute; white-space: nowrap';
      sample.textContent = 'Grid 32.5 × 32.5, Rotated';
      document.body.append(sample);
      const room = [column.getBoundingClientRect().width, sample.getBoundingClientRect().width];
      sample.remove();
      return room;
    })()`);
    check(
      '"Grid 32.5 × 32.5, Rotated" fits on one line of a card',
      detailsRoom[0] >= detailsRoom[1],
      `${detailsRoom[0]} px for ${detailsRoom[1]} px`,
    );
    // The player controls show more names as their room grows (container
    // queries in PlayerControls). Just at each step, with the longest time of
    // day, they must fit on one line: a name that breaks in two means a step
    // is narrower than what it shows (a button was added or renamed).
    const playerBarAtSteps = await js(`(async () => {
      const group = document.querySelector('[role="group"][aria-label="Player screen"]');
      const box = group.parentElement;
      const time = [...group.querySelectorAll('button span')].find((s) => /^(Day|Dawn|Dusk|Night)$/.test(s.textContent));
      const shown = time?.textContent;
      if (time) time.textContent = 'Night';
      const misfits = [];
      for (const rem of [45, 60]) {
        box.style.flex = '0 0 ' + rem + 'rem';
        box.style.width = rem + 'rem';
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        // A shown name wraps inside its button, which keeps its height: a
        // name taller than two font sizes is on two lines
        const broken = [...group.querySelectorAll('button span')].some((s) => {
          const fontSize = parseFloat(getComputedStyle(s).fontSize);
          return s.getBoundingClientRect().height > fontSize * 2;
        });
        if (broken || group.scrollWidth > box.clientWidth + 0.5) misfits.push(rem);
      }
      box.style.flex = '';
      box.style.width = '';
      if (time) time.textContent = shown;
      return misfits;
    })()`);
    check(
      'the player controls fit on one line at each step of their names',
      playerBarAtSteps.length === 0,
      playerBarAtSteps.length ? `breaks at ${playerBarAtSteps.join(', ')} rem` : '',
    );
    // Through the card's menu, as the GM does it
    const renameMap = async (from, to) => {
      await click(`[aria-label="Options for ${from}"]`);
      await sleep(100);
      await js(
        `[...document.querySelectorAll('[role="menu"] button')].find((b) => b.textContent.trim() === 'Rename').click()`,
      );
      await sleep(100);
      // A double-click selects a word; it doesn't open the map
      await js(
        `document.querySelector('input[aria-label="Map name"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`,
      );
      await js(`(() => {
        const input = document.querySelector('input[aria-label="Map name"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(to)});
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      })()`);
      await waitFor(() =>
        js(
          `!!document.querySelector('button[aria-label="${to}"]') && !document.querySelector('input[aria-label="Map name"]')`,
        ),
      );
    };
    const longName = 'Beta of the very long name that no panel has room for';
    await renameMap('Beta', longName);
    await sleep(300);
    check(
      'a double-click in the name being changed doesn’t open that map',
      readIndex().settings.currentMapId === 'm_alpha',
    );
    check(
      'a long name widens the panel, but no wider than 288 px',
      (await panelWidth()) === 288 &&
        (await js(`document.querySelector('button[aria-label="${longName}"]') !== null`)),
      `${await panelWidth()} px`,
    );
    // A BMP handout has no thumbnail until the Handouts tab is first shown (see below)
    check(
      'a BMP handout starts without a thumbnail',
      !fs.existsSync(path.join(libraryDir, 'handouts', 'h_grey', 'thumb.png')),
    );
    // A name between the two widths, so a change shows whichever way it goes
    const middleName = 'Beta of a name a little long';
    await renameMap(longName, middleName);
    const mapsWidth = await panelWidth();
    await js(
      `[...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent.startsWith('Handouts')).click()`,
    );
    await sleep(200);
    const handoutsWidth = await panelWidth();
    await js(
      `[...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent.startsWith('Maps')).click()`,
    );
    await sleep(200);
    check(
      'the panel keeps its width between Maps and Handouts',
      mapsWidth > 244 && mapsWidth < 288 && handoutsWidth === mapsWidth,
      `${mapsWidth} px, ${handoutsWidth} px`,
    );
    // Back to its name, which later steps load it by
    await renameMap(middleName, 'Beta');
    check(
      'a short name again, a narrow panel again',
      (await panelWidth()) === 244,
      `${await panelWidth()} px`,
    );

    // Ctrl+Shift+B hides the toolbar too, for small screens, without saving it
    // The toolbar is hidden (Undo is in it); the tool rail, with the panel button, is taken out
    const toolbarShown = () =>
      js(
        `document.querySelector('[aria-label="Undo"]').offsetParent !== null && !!document.querySelector('[aria-controls="library-panel"]')`,
      );
    const mapHeight = () => js(`document.querySelector('main').getBoundingClientRect().height`);
    const heightWithToolbar = await mapHeight();
    await press('B', { ctrlKey: true, shiftKey: true });
    // A pause, not a wait: one of the checks below is that nothing is saved
    await sleep(600);
    check(
      'Ctrl+Shift+B hides the toolbar and the panel',
      (await toolbarShown()) === false && (await panelShown()) === false,
    );
    check('the map gets the toolbar’s room', (await mapHeight()) > heightWithToolbar);
    check('hiding everything isn’t saved', readIndex().settings.showLibrary === true);
    await press('B', { ctrlKey: true, shiftKey: true });
    check(
      'Ctrl+Shift+B shows them again',
      (await waitFor(async () => (await toolbarShown()) === true && (await panelShown()) === true)) === true,
    );
    await press('B', { ctrlKey: true, shiftKey: true });
    await waitFor(async () => (await toolbarShown()) === false);
    await press('b', { ctrlKey: true });
    check(
      'with everything hidden, Ctrl+B brings it all back',
      (await waitFor(async () => (await toolbarShown()) === true && (await panelShown()) === true)) === true,
    );

    // A double-click on the player screen toggles its full screen
    const playerDoubleClick = () =>
      js(
        `document.querySelector('main').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`,
        player,
      );
    await playerDoubleClick();
    check(
      'double-clicking the player screen makes it full screen',
      await waitFor(() => player.isFullScreen()),
    );
    await playerDoubleClick();
    check('and again leaves full screen', await waitFor(() => !player.isFullScreen()));
    await sleep(600);

    // View tool (default): dragging the frame saves the pan
    const frame = await centerOf('[aria-label="Player view"]');
    check('player frame is shown', !!frame);
    if (frame) {
      await drag(frame, 40, 30);
      await waitFor(() => {
        const p = readIndex().maps.find((m) => m.id === 'm_alpha').pan;
        return p.x !== 50 || p.y !== 40;
      });
      const { pan } = readIndex().maps.find((m) => m.id === 'm_alpha');
      check('dragging the frame saves the pan', pan.x !== 50 || pan.y !== 40, JSON.stringify(pan));
      // This map has no grid yet: Ctrl, which keeps the frame to the grid, changes nothing
      const frameCorner = () =>
        js(`(() => { const r = document.querySelector('[aria-label="Player view"]').getBoundingClientRect();
          return { x: r.x, y: r.y }; })()`);
      const beforeCtrl = await frameCorner();
      await drag(await centerOf('[aria-label="Player view"]'), 40, 30, 'left', ['control']);
      await waitFor(async () => {
        const c = await frameCorner();
        return Math.abs(c.x - beforeCtrl.x - 40) < 1 && Math.abs(c.y - beforeCtrl.y - 30) < 1;
      });
      const afterCtrl = await frameCorner();
      check(
        'without a grid, Ctrl + drag moves the frame just as a drag does',
        Math.abs(afterCtrl.x - beforeCtrl.x - 40) < 1 && Math.abs(afterCtrl.y - beforeCtrl.y - 30) < 1,
        JSON.stringify({ beforeCtrl, afterCtrl }),
      );
    }

    // Menu → Move the player view when you let go: players see a drag of the
    // frame once the mouse is let go, and a wheel zoom once the wheel rests
    {
      const playerView = () => js(`document.querySelector('main > div')?.style.transform ?? ''`, player);
      const toggleRelease = async () => {
        await click('[aria-label="Menu"]');
        await sleep(100);
        await js(
          `[...document.querySelectorAll('[role="menu"] button')].find((b) => b.textContent.includes('Move the player view when you let go')).click()`,
        );
      };
      await toggleRelease();
      check(
        'Menu → Move the player view when you let go is a setting',
        (await waitFor(() => readIndex().settings.moveViewOnRelease === true)) === true,
      );
      const before = await playerView();
      const from = await centerOf('[aria-label="Player view"]');
      mouse('mouseDown', from.x, from.y);
      for (let i = 1; i <= 5; i++) {
        mouse('mouseMove', from.x + 8 * i, from.y + 6 * i);
        await sleep(30);
      }
      await sleep(300);
      const during = await playerView();
      mouse('mouseUp', from.x + 40, from.y + 30);
      const after = await waitFor(async () => {
        const shown = await playerView();
        return shown !== before && shown;
      }, 3000);
      check(
        'while the frame is dragged, players keep their view',
        during === before,
        `${before} → ${during}`,
      );
      check('and get the new one when the mouse is let go', !!after, String(after));
      const zoomBefore = await zoomText();
      const wheelOn = await centerOf('[aria-label="Player view"]');
      await js(`document.querySelector('canvas[aria-label="Fog of war"]').dispatchEvent(new WheelEvent('wheel',
        { clientX: ${wheelOn.x}, clientY: ${wheelOn.y}, deltaY: -100, bubbles: true, cancelable: true }))`);
      await sleep(100);
      const zoomedEarly = await playerView();
      const zoomedLater = await waitFor(async () => {
        const shown = await playerView();
        return shown !== after && shown;
      }, 3000);
      check(
        'a wheel zoom of the frame reaches players once the wheel rests',
        (await zoomText()) !== zoomBefore && zoomedEarly === after && !!zoomedLater,
        `${after} → ${zoomedEarly} → ${zoomedLater}`,
      );
      // Alt + drag, which moves the frame from any tool, waits for the mouse too
      const beforeAlt = await playerView();
      const altFrom = await centerOf('[aria-label="Player view"]');
      mouse('mouseDown', altFrom.x, altFrom.y, 'left', ['alt']);
      for (let i = 1; i <= 5; i++) {
        mouse('mouseMove', altFrom.x - 8 * i, altFrom.y - 6 * i, 'left', ['alt']);
        await sleep(30);
      }
      await sleep(300);
      const duringAlt = await playerView();
      mouse('mouseUp', altFrom.x - 40, altFrom.y - 30, 'left', ['alt']);
      const afterAlt = await waitFor(async () => {
        const shown = await playerView();
        return shown !== beforeAlt && shown;
      }, 3000);
      check(
        'an Alt + drag of the frame reaches players when let go too',
        duringAlt === beforeAlt && !!afterAlt,
        `${beforeAlt} → ${duringAlt} → ${afterAlt}`,
      );
      await press('-');
      await toggleRelease();
      await waitFor(() => readIndex().settings.moveViewOnRelease === false);
      await waitFor(() => js(`!document.querySelector('[role="menu"]')`));
    }

    // Fog tool: paint, then undo restores the previous mask (on disk too)
    const fogBefore = fogHash();
    check('a fresh map is saved fully fogged', !!fogBefore);
    await press('f');
    await sleep(100);
    const canvas = await centerOf('canvas[aria-label="Fog of war"]');
    await drag({ x: canvas.x - 60, y: canvas.y }, 120, 0);
    await waitFor(() => fogHash() !== fogBefore);
    const fogAfter = fogHash();
    check('painting changes the saved fog', fogAfter && fogAfter !== fogBefore);
    check(
      'undo becomes available',
      (await js(`!document.querySelector('[aria-label="Undo"]').disabled`)) === true,
    );
    await press('z', { ctrlKey: true });
    check('undo restores the previous fog', (await waitFor(() => fogHash() === fogBefore)) === true);
    await press('z', { ctrlKey: true, shiftKey: true });
    check('redo re-applies the stroke', (await waitFor(() => fogHash() === fogAfter)) === true);

    // The ? at the end of the tool's options explains the tool, and follows it
    const helpTitle = () =>
      js(`document.querySelector('[role="dialog"][aria-label^="Help:"] h3')?.textContent ?? null`);
    const currentTool = () =>
      js(`document.querySelector('[aria-label="Tool"] button[aria-pressed="true"]')?.textContent.trim()`);
    // In the tool rail, beside the tools it explains
    await js(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Help').click()`);
    check(
      'Help in the tool rail opens the tool’s help',
      (await waitFor(async () => (await helpTitle()) === 'Fog tool (F)', 2000)) === true,
      `${await helpTitle()}`,
    );
    await press('m');
    check(
      'changing tool while it is open shows the new tool’s help',
      (await waitFor(async () => (await helpTitle()) === 'Measure tool (M)', 2000)) === true,
      `${await helpTitle()}`,
    );
    // Opened on the shortest help, it must still fit once a longer one takes its place
    {
      const outside = [];
      for (const key of ['v', 'w', 's', 'f']) {
        const before = await helpTitle();
        await press(key);
        await waitFor(async () => (await helpTitle()) !== before, 2000);
        await settle();
        const box = await js(
          `(() => { const { top, bottom, right } = document.querySelector('[role="dialog"][aria-label^="Help:"]').getBoundingClientRect(); return { top, bottom, right, height: innerHeight, width: innerWidth }; })()`,
        );
        if (box.top < 0 || box.bottom > box.height || box.right > box.width)
          outside.push([await helpTitle(), box]);
      }
      check('and it stays inside the window', outside.length === 0, JSON.stringify(outside));
    }
    await waitFor(async () => (await helpTitle()) === 'Fog tool (F)', 2000);
    await press('?');
    const shortcutsOpen = () => js(`!!document.querySelector('[role="dialog"][aria-modal="true"]')`);
    const overHelp = await waitFor(shortcutsOpen);
    await press('Escape');
    check(
      'Esc closes a dialog opened over the help first',
      overHelp === true &&
        (await waitFor(async () => !(await shortcutsOpen()))) === true &&
        (await helpTitle()) === 'Fog tool (F)',
      `${overHelp}, ${await helpTitle()}`,
    );
    await press('Escape');
    await sleep(100);
    check(
      'Esc closes the help, and leaves the tool as it was',
      (await helpTitle()) === null && (await currentTool()) === 'Fog',
      `${await helpTitle()}, ${await currentTool()}`,
    );
    check(
      'the player controls and the library have their own help',
      (await js(
        `['[aria-label="Player screen"] [aria-label="Help: Player controls"]', '#library-panel [aria-label="Help: Maps"]'].every((s) => document.querySelector(s))`,
      )) === true,
    );

    // An undo still decoding when a stroke is painted is dropped whole: the
    // history keeps matching the canvas, so the next undo takes that stroke
    // back. The stroke runs a few microtasks after the key, once the undo has
    // started, and an image never decodes before the next task.
    await js(`(async () => {
      const canvas = document.querySelector('canvas[aria-label="Fog of war"]');
      const r = canvas.getBoundingClientRect();
      const at = (type, dx) => canvas.dispatchEvent(new PointerEvent(type, {
        pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1,
        clientX: r.x + r.width / 2 + dx, clientY: r.y + r.height * 0.3, bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }));
      for (let i = 0; i < 10; i++) await Promise.resolve();
      at('pointerdown', -40);
      at('pointermove', 0);
      at('pointermove', 40);
      at('pointerup', 40);
    })()`);
    const raced = () => ![fogAfter, fogBefore, null].includes(fogHash());
    check('a stroke painted while an undo decodes is kept', (await waitFor(raced)) === true);
    await press('z', { ctrlKey: true });
    check(
      'and the next undo takes that stroke back, not the one before',
      (await waitFor(() => fogHash() === fogAfter)) === true,
    );

    // Players see a stroke only when it ends, so a room is revealed at once
    const playerFog = () =>
      js(`[...document.querySelectorAll('canvas:not([data-ping-trail])')].at(-1).toDataURL()`, player);
    const playerFogBefore = await playerFog();
    const start = { x: canvas.x - 60, y: canvas.y + 40 };
    mouse('mouseDown', start.x, start.y);
    for (let i = 1; i <= 5; i++) {
      mouse('mouseMove', start.x + i * 24, start.y);
      await sleep(30);
    }
    await sleep(500);
    check('the player screen waits while fog is painted', (await playerFog()) === playerFogBefore);
    mouse('mouseUp', start.x + 120, start.y);
    check(
      'releasing the mouse reveals the stroke to players',
      (await waitFor(async () => (await playerFog()) !== playerFogBefore)) === true,
    );
    await press('z', { ctrlKey: true });
    await waitFor(() => fogHash() === fogAfter);

    // Lasso (L): draw around an area; its whole inside is revealed on release
    const fogAlphaAt = (fx, fy) =>
      js(`(() => { const c = document.querySelector('canvas[aria-label="Fog of war"]');
        return c.getContext('2d').getImageData(Math.round(c.width * ${fx}), Math.round(c.height * ${fy}), 1, 1).data[3]; })()`);
    // The same point of the player screen's fog: mask-sized, never mirrored
    // itself (a mirrored map turns the whole stage)
    const playerFogAt = (fx, fy) =>
      js(
        `(() => { const c = document.querySelector('canvas[data-layer="fog"]');
        return c.getContext('2d').getImageData(Math.round(c.width * ${fx}), Math.round(c.height * ${fy}), 1, 1).data[3]; })()`,
        player,
      );
    await press('l');
    await sleep(200);
    check(
      'L switches the Fog tool to the lasso',
      (await js(
        `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Lasso').getAttribute('aria-pressed')`,
      )) === 'true',
    );
    const area =
      await js(`(() => { const r = document.querySelector('canvas[aria-label="Fog of war"]').getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
    const at = (fx, fy) => ({ x: area.x + area.w * fx, y: area.y + area.h * fy });
    check('the area starts fogged', (await fogAlphaAt(0.75, 0.75)) > 0 && (await fogAlphaAt(0.95, 0.95)) > 0);
    const playerBeforeShape = await playerFog();
    const corners = [at(0.65, 0.65), at(0.85, 0.65), at(0.85, 0.85), at(0.65, 0.85)];
    mouse('mouseDown', corners[0].x, corners[0].y);
    for (const [from, to] of [
      [0, 1],
      [1, 2],
      [2, 3],
    ]) {
      for (let i = 1; i <= 6; i++) {
        const a = corners[from];
        const b = corners[to];
        mouse('mouseMove', a.x + ((b.x - a.x) * i) / 6, a.y + ((b.y - a.y) * i) / 6);
        await sleep(15);
      }
    }
    await sleep(300);
    check(
      'a shape changes nothing while it is drawn',
      (await fogAlphaAt(0.75, 0.75)) > 0 && (await playerFog()) === playerBeforeShape,
    );
    mouse('mouseUp', corners[3].x, corners[3].y);
    check(
      'releasing reveals the whole inside',
      (await waitFor(async () => (await fogAlphaAt(0.75, 0.75)) === 0)) === true,
    );
    check('outside the shape stays fogged', (await fogAlphaAt(0.95, 0.95)) > 0);
    check(
      'players see the revealed area',
      (await waitFor(async () => (await playerFog()) !== playerBeforeShape)) === true,
    );
    // Off the middle, so fog drawn mirrored or in the wrong place shows
    check(
      'players see it where it is, and the rest stays fogged',
      (await waitFor(async () => (await playerFogAt(0.75, 0.75)) === 0)) === true &&
        (await playerFogAt(0.25, 0.75)) > 0 &&
        (await playerFogAt(0.95, 0.95)) > 0,
    );
    check(
      'and the fog is over everything else on the map, fully shown',
      await js(
        `(() => { const fog = document.querySelector('canvas[data-layer="fog"]');
          const style = getComputedStyle(fog);
          const layers = [...fog.parentElement.children];
          return layers.at(-1) === fog && style.visibility === 'visible' && style.display !== 'none' &&
            style.opacity === '1' && layers.every((layer) => getComputedStyle(layer).zIndex === 'auto'); })()`,
        player,
      ),
    );
    await press('z', { ctrlKey: true });
    check(
      'one undo removes the shape',
      (await waitFor(async () => (await fogAlphaAt(0.75, 0.75)) > 0)) === true,
    );
    await press('l');
    await sleep(100);

    // Rectangle (R): drag a rectangle; its inside is revealed on release
    const pressed = (label) =>
      js(
        `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)}).getAttribute('aria-pressed')`,
      );
    await press('r');
    await sleep(200);
    check('R switches the Fog tool to the rectangle', (await pressed('Rectangle')) === 'true');
    const playerBeforeRect = await playerFog();
    const rectFrom = at(0.65, 0.65);
    const rectTo = at(0.85, 0.85);
    mouse('mouseDown', rectFrom.x, rectFrom.y);
    for (let i = 1; i <= 5; i++) {
      mouse(
        'mouseMove',
        rectFrom.x + ((rectTo.x - rectFrom.x) * i) / 5,
        rectFrom.y + ((rectTo.y - rectFrom.y) * i) / 5,
      );
      await sleep(20);
    }
    await sleep(200);
    check('a rectangle changes nothing while it is dragged', (await fogAlphaAt(0.75, 0.75)) > 0);
    mouse('mouseUp', rectTo.x, rectTo.y);
    check(
      'releasing reveals the rectangle',
      (await waitFor(async () => (await fogAlphaAt(0.75, 0.75)) === 0)) === true,
    );
    check(
      'outside the rectangle stays fogged',
      (await fogAlphaAt(0.95, 0.95)) > 0 && (await fogAlphaAt(0.6, 0.75)) > 0,
    );
    check(
      'players see the revealed rectangle',
      (await waitFor(async () => (await playerFog()) !== playerBeforeRect)) === true,
    );
    await drag(at(0.6, 0.6), area.w * 0.3, area.h * 0.3, 'right');
    check(
      'a right-drag covers a rectangle',
      (await waitFor(async () => (await fogAlphaAt(0.75, 0.75)) > 0)) === true,
    );
    await press('z', { ctrlKey: true });
    check(
      'undo takes the cover back',
      (await waitFor(async () => (await fogAlphaAt(0.75, 0.75)) === 0)) === true,
    );
    await press('z', { ctrlKey: true });
    check(
      'undo takes rectangles back',
      (await waitFor(async () => (await fogAlphaAt(0.75, 0.75)) > 0)) === true,
    );
    await press('r');
    await sleep(100);
    check('R again goes back to the brush', (await pressed('Brush')) === 'true');
    // Rooms: marked out ahead of time, then revealed or covered with a click,
    // moved, resized and named
    await clickText('Rooms');
    await sleep(200);
    const fogBeforeRoom = fogHash();
    await drag(at(0.65, 0.65), area.w * 0.2, area.h * 0.2);
    const savedRooms = () => readIndex().maps.find((m) => m.id === 'm_alpha').rooms ?? [];
    await waitFor(() => savedRooms().length === 1);
    check(
      'dragging marks out a room, saved with the map',
      savedRooms().length === 1,
      JSON.stringify(savedRooms()),
    );
    check(
      'marking out a room leaves the fog alone',
      fogHash() === fogBeforeRoom && (await fogAlphaAt(0.75, 0.75)) > 0,
    );
    await drag(at(0.1, 0.1), 2, 2);
    // Nothing to wait for: the check is that no room is added
    await sleep(600);
    check('a click marks out no room', savedRooms().length === 1);
    const roomStatus = (label = 'Room 1') =>
      js(`document.querySelector('[role="group"][aria-label="${label}"] span')?.textContent ?? null`);
    check('a new room reads as hidden', (await roomStatus()) === 'Hidden', await roomStatus());

    // A click inside the room reveals it to the players, a right-click covers it
    const roomInside = () => centerOf('[data-room]:not([data-side])');
    const playerBeforeRoom = await playerFog();
    let inside = await roomInside();
    mouse('mouseDown', inside.x, inside.y);
    mouse('mouseUp', inside.x, inside.y);
    check(
      'a click inside a room reveals it',
      (await waitFor(async () => (await fogAlphaAt(0.75, 0.75)) === 0)) === true &&
        (await fogAlphaAt(0.95, 0.95)) > 0,
    );
    check(
      'players see the revealed room',
      (await waitFor(async () => (await playerFog()) !== playerBeforeRoom)) === true,
    );
    check(
      'its bar says it is open',
      (await waitFor(async () => (await roomStatus()) === 'Open')) === true,
      await roomStatus(),
    );
    mouse('mouseDown', inside.x, inside.y, 'right');
    mouse('mouseUp', inside.x, inside.y, 'right');
    check(
      'a right-click inside covers it again',
      (await waitFor(async () => (await fogAlphaAt(0.75, 0.75)) > 0 && (await roomStatus()) === 'Hidden')) ===
        true,
      await roomStatus(),
    );
    const roomButton = (label) => `document.querySelector('button[aria-label="${label}"]')`;
    await js(`${roomButton('Reveal Room 1')}.click()`);
    check(
      'the bar’s eye reveals it too',
      (await waitFor(async () => (await fogAlphaAt(0.75, 0.75)) === 0)) === true,
    );
    await js(`${roomButton('Cover Room 1')}.click()`);
    check(
      'and, once it is open, covers it',
      (await waitFor(async () => (await fogAlphaAt(0.75, 0.75)) > 0)) === true,
    );
    await press('z', { ctrlKey: true });
    check(
      'undo takes back a room’s cover',
      (await waitFor(async () => (await fogAlphaAt(0.75, 0.75)) === 0)) === true,
    );
    // Back to the fog from before the rooms, exactly: later tests compare with it
    for (let i = 0; i < 3; i++) {
      await press('z', { ctrlKey: true });
      // Each undo shows on the canvas: covered, revealed, covered
      const covered = i !== 1;
      await waitFor(async () => (await fogAlphaAt(0.75, 0.75)) > 0 === covered);
    }
    check('undo takes every room change back', (await waitFor(() => fogHash() === fogBeforeRoom)) === true);

    // Dragging a room moves it, dragging an edge resizes it; the fog stays
    const fogBeforeMove = fogHash();
    const beforeMove = savedRooms()[0];
    inside = await roomInside();
    // Let go further on than the last move, as a quick drag is: where it ends counts
    mouse('mouseDown', inside.x, inside.y);
    mouse('mouseMove', inside.x + area.w * 0.025, inside.y);
    await sleep(100);
    mouse('mouseUp', inside.x + area.w * 0.05, inside.y);
    await waitFor(() => savedRooms()[0].x !== beforeMove.x);
    const moved = savedRooms()[0];
    check(
      'dragging a room moves it, to where the mouse is let go',
      Math.abs(moved.x - beforeMove.x - 800 * 0.05) < 3 &&
        moved.y === beforeMove.y &&
        moved.width === beforeMove.width,
      JSON.stringify({ beforeMove, moved }),
    );
    const rightEdge = await centerOf('[data-room][data-side="1,0"]');
    await drag(rightEdge, area.w * 0.05, 0);
    await waitFor(() => savedRooms()[0].width !== moved.width);
    // A pause, not a wait: a wrong fog save would land 500 ms after the change
    await sleep(600);
    const resized = savedRooms()[0];
    check(
      'dragging its right edge widens it',
      resized.width > moved.width && resized.x === moved.x && resized.height === moved.height,
      JSON.stringify({ moved, resized }),
    );
    check('moving and resizing leave the fog alone', fogHash() === fogBeforeMove);

    // A name: saved with the room, and its bar and buttons use it; typing
    // letters into it sets off no shortcuts
    await js(`(() => {
      const input = document.querySelector('input[aria-label="Name of Room 1"]');
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Throne room');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      for (const key of ['r', 'b', 'l']) input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    })()`);
    check(
      'a room’s name is saved',
      (await waitFor(() => savedRooms()[0]?.name === 'Throne room')) === true,
      JSON.stringify(savedRooms()[0]),
    );
    check(
      'its buttons use the name',
      (await js(`!!${roomButton('Reveal Throne room')} && !!${roomButton('Delete Throne room')}`)) === true,
    );
    check(
      'typing a name sets off no shortcuts',
      (await pressed('Rooms')) === 'true' &&
        (await js(`!document.body.textContent.includes('Players see black')`)) === true,
    );
    await js(`document.activeElement.blur()`);
    check(
      'players never see the rooms',
      (await js(`!!document.querySelector('[data-room]')`)) === true &&
        (await js(`!document.querySelector('[data-room]')`, player)) === true,
    );

    // Ctrl+C over a room copies it, Ctrl+V pastes a copy centred on the mouse pointer
    const roomBox = (index) =>
      js(`(() => { const r = document.querySelectorAll('[data-room]:not([data-side])')[${index}]?.getBoundingClientRect();
        return r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null; })()`);
    const copiedBox = await roomBox(0);
    hover({ x: copiedBox.x + copiedBox.w / 2, y: copiedBox.y + copiedBox.h / 2 });
    await sleep(100);
    await press('c', { ctrlKey: true });
    await sleep(200);
    check(
      'Ctrl+C over a room copies it, and says so',
      (await js(
        `[...document.querySelectorAll('[role="status"] > div')].some((t) => t.textContent.startsWith('Throne room copied'))`,
      )) === true,
    );
    // The copy lasts while another tool is used
    await press('v');
    await sleep(200);
    await press('f');
    await sleep(200);
    const pasteAt = at(0.3, 0.3);
    hover(pasteAt);
    await sleep(100);
    await press('v', { ctrlKey: true });
    await waitFor(async () => savedRooms().length === 2 && !!(await roomBox(1)));
    const pastedBox = await roomBox(1);
    check(
      'back in Rooms after another tool, Ctrl+V pastes a copy of the same size, centred on the mouse pointer',
      savedRooms().length === 2 &&
        !!pastedBox &&
        Math.abs(pastedBox.w - copiedBox.w) < 1 &&
        Math.abs(pastedBox.h - copiedBox.h) < 1 &&
        Math.abs(pastedBox.x + pastedBox.w / 2 - Math.round(pasteAt.x)) < 1.5 &&
        Math.abs(pastedBox.y + pastedBox.h / 2 - Math.round(pasteAt.y)) < 1.5,
      JSON.stringify({ copiedBox, pastedBox, pasteAt }),
    );
    check(
      'the copy is a room of its own, with its number rather than the name',
      !savedRooms()[1]?.name && savedRooms()[1]?.id !== savedRooms()[0].id,
      JSON.stringify(savedRooms()),
    );
    await js(`${roomButton('Delete Room 2')}.click()`);
    await waitFor(() => savedRooms().length === 1);

    await js(`${roomButton('Delete Throne room')}.click()`);
    check(
      'Delete removes the room, and the fog stays',
      (await waitFor(() => savedRooms().length === 0)) === true && (await fogAlphaAt(0.75, 0.75)) > 0,
    );
    await clickText('Brush');
    await sleep(100);

    // Snapshots are encoded in the background: an undo pressed while the last
    // change is still encoding must undo that change, not the one before
    const fogBeforeCover = fogHash();
    await clickText('Map');
    await sleep(200);
    await js(`(() => {
      [...document.querySelectorAll('[role="menu"] button')].find((b) => b.textContent.trim() === 'Cover entire map').click();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }));
    })()`);
    check(
      'an undo pressed while a change is encoding undoes that change',
      (await waitFor(() => fogHash() === fogBeforeCover)) === true,
    );
    check(
      'and redo brings it back',
      await (async () => {
        await press('z', { ctrlKey: true, shiftKey: true });
        return (
          (await waitFor(async () => (await fogAlphaAt(0.75, 0.75)) > 0 && fogHash() !== fogBeforeCover)) ===
          true
        );
      })(),
    );
    await press('z', { ctrlKey: true });
    await waitFor(() => fogHash() === fogBeforeCover);

    // Ctrl + wheel zooms the GM view only, around the pointer, in any tool
    const fogRect = () =>
      js(`(() => { const r = document.querySelector('canvas[aria-label="Fog of war"]').getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
    const fitRect = await fogRect();
    const pointer = { x: fitRect.x + fitRect.w * 0.3, y: fitRect.y + fitRect.h * 0.6 };
    const playerZoomBefore = await zoomText();
    await js(`document.querySelector('canvas[aria-label="Fog of war"]').dispatchEvent(new WheelEvent('wheel',
      { deltaY: -400, ctrlKey: true, clientX: ${pointer.x}, clientY: ${pointer.y}, bubbles: true, cancelable: true }))`);
    await settle();
    const zoomedRect = await fogRect();
    check('Ctrl + wheel zooms the GM view', zoomedRect.w > fitRect.w * 1.5, `${fitRect.w} → ${zoomedRect.w}`);
    check(
      'the spot under the pointer stays put',
      Math.abs((pointer.x - zoomedRect.x) / zoomedRect.w - 0.3) < 0.01 &&
        Math.abs((pointer.y - zoomedRect.y) / zoomedRect.h - 0.6) < 0.01,
    );
    check('the player zoom is unchanged', (await zoomText()) === playerZoomBefore);
    await js(
      `[...document.querySelectorAll("button")].find((b) => b.title.startsWith("GM view only")).click()`,
    );
    await settle();
    check('the zoom badge fits the map again', (await fogRect()).w === fitRect.w);

    // Fog tool: Ctrl + wheel (and pinch) zooms the GM view, the plain wheel
    // sets the brush size, [ and ] too, + and − zoom the player view
    const brush = () => js(`Number(document.querySelector('input[type="range"]').value)`);
    const wheelAt = (point, init) =>
      js(`document.querySelector('canvas[aria-label="Fog of war"]').dispatchEvent(new WheelEvent('wheel',
        { clientX: ${point.x}, clientY: ${point.y}, bubbles: true, cancelable: true, ...${JSON.stringify(init)} }))`);
    const brushBefore = await brush();
    await wheelAt(pointer, { deltaY: -400, ctrlKey: true });
    await settle();
    check('Ctrl + wheel zooms the GM view', (await fogRect()).w > fitRect.w * 1.5);
    check('Ctrl + wheel leaves the brush alone', (await brush()) === brushBefore);
    await press('0', { ctrlKey: true });
    await settle();
    check('Ctrl+0 fits the map', (await fogRect()).w === fitRect.w);
    await wheelAt(pointer, { deltaY: -100 });
    await settle();
    check(
      'the plain wheel grows the brush',
      (await brush()) > brushBefore,
      `${brushBefore} → ${await brush()}`,
    );
    await press('[');
    await settle();
    check('[ shrinks the brush', (await brush()) === brushBefore);
    await press('+');
    await settle();
    check('+ zooms the player view', (await zoomText()) !== playerZoomBefore);
    await press('-');
    await settle();
    check('− zooms it back', (await zoomText()) === playerZoomBefore);

    // Settings → Mouse wheel zooms your view swaps the wheel and Ctrl + wheel in the View tool
    await press('v');
    await settle();
    await openSettings();
    await settingsCheck('Mouse wheel zooms your view');
    check(
      'Mouse wheel zooms your view is a setting',
      (await waitFor(() => readIndex().settings.wheelZoomsView === true)) === true,
    );
    await closeSettings();
    await wheelAt(await centerOf('[aria-label="Player view"]'), { deltaY: -400 });
    await settle();
    check(
      'turned on, the wheel over the frame zooms the GM view, not the player view',
      (await fogRect()).w > fitRect.w * 1.5 && (await zoomText()) === playerZoomBefore,
      `${(await fogRect()).w} px, ${await zoomText()}`,
    );
    await press('0', { ctrlKey: true });
    await settle();
    // Fitted in the View tool, whose toolbar can take another height than the Fog tool's
    const viewFitWidth = (await fogRect()).w;
    const swappedFrame = await centerOf('[aria-label="Player view"]');
    await wheelAt(swappedFrame, { deltaY: -100, ctrlKey: true });
    await settle();
    check(
      'and Ctrl + wheel over the frame zooms the player view, not the GM view',
      (await zoomText()) !== playerZoomBefore && (await fogRect()).w === viewFitWidth,
      `${(await fogRect()).w} px, ${await zoomText()}`,
    );
    await wheelAt(swappedFrame, { deltaY: 100, ctrlKey: true });
    await settle();
    await openSettings();
    await settingsCheck('Mouse wheel zooms your view');
    await waitFor(() => readIndex().settings.wheelZoomsView === false);
    await closeSettings();
    check('turned off again, the player view zoom is back', (await zoomText()) === playerZoomBefore);

    // Settings → Tools: a tool unticked leaves the rail, and its key does nothing
    const railTools = () =>
      js(
        `[...document.querySelectorAll('[aria-label="Tool"] button')].map((b) => b.textContent.trim()).join(',')`,
      );
    await press('w');
    await settle();
    await openSettings();
    await settingsCheck('Walls');
    check(
      'unticking Walls in Settings saves it',
      (await waitFor(() => JSON.stringify(readIndex().settings.hiddenTools) === '["walls"]')) === true,
    );
    await closeSettings();
    check(
      'the Walls tool leaves the rail, and being in it goes back to the View tool',
      (await railTools()) === 'View,Fog,Effects,Spells,Measure,Markers,Tokens,Grid' &&
        (await currentTool()) === 'View',
      `${await railTools()}, ${await currentTool()}`,
    );
    await press('w');
    await settle();
    check('W does nothing while the Walls tool is hidden', (await currentTool()) === 'View');
    await openSettings();
    await settingsCheck('Walls');
    await waitFor(() => readIndex().settings.hiddenTools.length === 0);
    await closeSettings();
    await press('w');
    await settle();
    check('ticked again, it is back, with its key', (await currentTool()) === 'Walls', await currentTool());
    await press('f');
    await settle();

    // Middle-drag pans a zoomed GM view
    await wheelAt(pointer, { deltaY: -400, ctrlKey: true });
    await settle();
    const zoomedStart = await fogRect();
    await drag(pointer, 80, 0, 'middle');
    await sleep(300);
    check('middle-drag pans the zoomed view', Math.abs((await fogRect()).x - zoomedStart.x - 80) < 2);
    // In the Fog tool's brush the right button covers; in the View tool it pans
    await press('v');
    await sleep(100);
    const rightStart = await fogRect();
    await drag(pointer, 0, 60, 'right');
    await sleep(300);
    check(
      'right-drag pans the zoomed view in the View tool',
      Math.abs((await fogRect()).y - rightStart.y - 60) < 2,
      `${rightStart.y} → ${(await fogRect()).y}`,
    );
    await press('f');
    await sleep(100);
    await press('0', { ctrlKey: true });
    await settle();

    // View tool: the wheel over the player frame zooms the player view
    await press('v');
    await sleep(100);
    const frameCenter = await centerOf('[aria-label="Player view"]');
    await wheelAt(frameCenter, { deltaY: -100 });
    await settle();
    check('the wheel over the frame zooms the player view', (await zoomText()) !== playerZoomBefore);
    await press('-');
    await settle();

    // Alt + wheel zooms the player view in 1% steps, and never the GM view
    const percent = Number(await zoomText());
    const gmViewWidth = (await fogRect()).w;
    await wheelAt(frameCenter, { deltaY: -100, altKey: true });
    await settle();
    check(
      'Alt + wheel zooms the player view by 1%',
      Number(await zoomText()) === percent + 1,
      `${percent} → ${await zoomText()}`,
    );
    await wheelAt(frameCenter, { deltaY: 100, altKey: true });
    await settle();
    check(
      'and back, leaving the GM view alone',
      Number(await zoomText()) === percent && (await fogRect()).w === gmViewWidth,
    );

    // Locking the zoom (Space): the wheel over the frame and the + key leave it alone
    await press(' ');
    await settle();
    const lockedZoom = await zoomText();
    await wheelAt(frameCenter, { deltaY: -100 });
    await wheelAt(frameCenter, { deltaY: -100, altKey: true });
    await press('+');
    await settle();
    check('a locked zoom ignores the wheel, Alt + wheel and the + key', (await zoomText()) === lockedZoom);
    check(
      'the frame shows a padlock',
      await js(`!!document.querySelector('[aria-label="Player view"] [aria-label="Zoom locked"]')`),
    );
    check(
      'the lock is saved and the zoom field is off',
      (await waitFor(() => readIndex().settings.lockZoom === true)) &&
        (await js(`document.querySelector('[aria-label="Zoom percentage"]').disabled`)) === true,
    );
    await click('[aria-label="Lock zoom"]');
    check(
      'unlocking takes the padlock away',
      (await waitFor(() => js(`!document.querySelector('[aria-label="Zoom locked"]')`))) === true,
    );
    await press('f');
    await sleep(100);

    // Fog tool, GM view zoomed in: Alt + drag moves the player frame, not
    // the view, and paints nothing
    await wheelAt(await centerOf('[aria-label="Player view"]'), { deltaY: -200, ctrlKey: true });
    await settle();
    const viewBeforeAlt = await fogRect();
    const panBeforeAlt = readIndex().maps.find((m) => m.id === 'm_alpha').pan;
    // Real key and mouse input, with Alt held throughout, as a person does it
    main.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Alt', modifiers: ['alt'] });
    await sleep(100);
    check(
      'holding Alt shows the move cursor over the frame',
      (await js(`document.querySelector('[aria-label="Player view"]').className`)).includes('cursor-move'),
    );
    const altFrame = await centerOf('[aria-label="Player view"]');
    const altMouse = (type, dx, dy) =>
      main.webContents.sendInputEvent({
        type,
        x: Math.round(altFrame.x + dx),
        y: Math.round(altFrame.y + dy),
        button: 'left',
        clickCount: 1,
        modifiers: type === 'mouseUp' ? ['alt'] : ['alt', 'leftButtonDown'],
      });
    altMouse('mouseMove', 0, 0);
    await sleep(30);
    altMouse('mouseDown', 0, 0);
    for (let i = 1; i <= 5; i++) {
      altMouse('mouseMove', -6 * i, -4 * i);
      await sleep(30);
    }
    altMouse('mouseUp', -30, -20);
    await sleep(50);
    main.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Alt' });
    await waitFor(() => {
      const p = readIndex().maps.find((m) => m.id === 'm_alpha').pan;
      return p.x !== panBeforeAlt.x || p.y !== panBeforeAlt.y;
    });
    check(
      'and letting go of Alt brings the Fog tool back',
      !(await js(`document.querySelector('[aria-label="Player view"]').className`)).includes('cursor-move'),
    );
    const panAfterAlt = readIndex().maps.find((m) => m.id === 'm_alpha').pan;
    check(
      'Alt + drag moves the player frame from the Fog tool',
      panAfterAlt.x !== panBeforeAlt.x || panAfterAlt.y !== panBeforeAlt.y,
      `${JSON.stringify(panBeforeAlt)} → ${JSON.stringify(panAfterAlt)}`,
    );
    check('and leaves the zoomed GM view where it was', (await fogRect()).x === viewBeforeAlt.x);
    await press('0', { ctrlKey: true });
    await settle();

    // A bare Alt press and release leaves the hidden menu alone: the next
    // key still reaches the page
    main.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Alt', modifiers: ['alt'] });
    await sleep(50);
    main.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Alt' });
    await sleep(200);
    main.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'V' });
    main.webContents.sendInputEvent({ type: 'char', keyCode: 'v' });
    main.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'V' });
    await sleep(200);
    check(
      'a bare Alt press leaves the keyboard on the page',
      (await js(
        `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'View').getAttribute('aria-pressed')`,
      )) === 'true',
    );
    // A Mac has no menu bar in the window (the menu is the system bar at the top)
    if (process.platform !== 'darwin') {
      check('and keeps the menu bar hidden', !main.isMenuBarVisible());
    }

    // View tool: pressing Shift shows the fog brush where the pointer already is
    await press('v');
    await sleep(100);
    const brushVisible = () =>
      js(
        `[...document.querySelectorAll('div.rounded-full.border-accent')].some((el) => el.style.visibility === 'visible')`,
      );
    const overMap = await fogRect();
    main.webContents.sendInputEvent({
      type: 'mouseMove',
      x: Math.round(overMap.x + overMap.w * 0.5),
      y: Math.round(overMap.y + overMap.h * 0.5),
    });
    await sleep(100);
    const brushBeforeShift = await brushVisible();
    await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true }))`);
    await sleep(200);
    check('Shift shows the brush without moving the mouse', !brushBeforeShift && (await brushVisible()));
    await js(`window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift' }))`);
    await sleep(200);
    check('and letting go hides it again', !(await brushVisible()));
    await press('f');
    await sleep(100);

    // Effects tool: nothing is allocated until the first stroke; painting saves
    // a layer and shows it on the player screen, undo frees it again
    const effectsFile = path.join(libraryDir, 'm_alpha', 'effects.png');
    const gmEffectsWidth = () => js(`document.querySelectorAll('canvas')[0].width`);
    const playerEffectsWidth = () => js(`document.querySelectorAll('canvas')[0].width`, player);
    check(
      'the effect layer starts unallocated',
      (await gmEffectsWidth()) === 0 && !fs.existsSync(effectsFile),
    );
    await press('e');
    await sleep(100);
    await drag({ x: canvas.x - 40, y: canvas.y + 20 }, 80, 0);
    check('painting an effect saves the layer', await waitFor(() => fs.existsSync(effectsFile)));
    check('the player screen shows the effect', await waitFor(async () => (await playerEffectsWidth()) > 0));
    // A player window starting later gets everything in one go: map, pan, fog and effects
    player.webContents.reload();
    await new Promise((resolve) => player.webContents.once('did-finish-load', resolve));
    check(
      'a reloaded player screen gets the map, its fog and its effects back',
      await waitFor(
        async () =>
          (await playerShowsMap()) &&
          (await playerEffectsWidth()) > 0 &&
          (await js(`document.querySelector('canvas[data-layer="fog"]').width > 0`, player)),
      ),
    );
    check(
      'and the fog it gets back shows what was revealed',
      (await fogAlphaAt(0.5, 0.5)) === 0 &&
        (await waitFor(async () => (await playerFogAt(0.5, 0.5)) === 0)) === true &&
        (await playerFogAt(0.95, 0.95)) > 0,
    );
    // One that arrives before the window knows which map it shows is kept for it
    {
      const [fog] = lastSent['fog:snapshot'];
      beforeAnswer['player:requestSync'] = () => player.webContents.send('fog:snapshot', fog);
      player.webContents.reload();
      await new Promise((resolve) => player.webContents.once('did-finish-load', resolve));
      await waitFor(playerShowsMap);
      check(
        'fog that arrives while a player screen starts is shown',
        fog.mapId === 'm_alpha' && (await waitFor(async () => (await playerFogAt(0.5, 0.5)) === 0)) === true,
      );
      delete beforeAnswer['player:requestSync'];
      await waitFor(async () => (await playerEffectsWidth()) > 0);
      // Another map and back before the window has drawn either
      const state = lastPlayerState;
      player.webContents.send('player:state', { ...state, blackout: true });
      await waitFor(() => js(`!!document.querySelector('[aria-label="Blackout"]')`, player));
      player.webContents.send('player:state', { ...state, blackout: true, mediaUrl: 'map-media://m_beta' });
      player.webContents.send('player:state', { ...state, blackout: true });
      player.webContents.send('player:state', state);
      check('a map left and come back to at once is shown again', await waitFor(playerShowsMap));
      check(
        'with its own fog',
        (await waitFor(async () => (await playerFogAt(0.5, 0.5)) === 0)) === true &&
          (await playerFogAt(0.95, 0.95)) > 0,
      );
    }
    check('effects leave the fog alone', fogHash() === fogAfter);
    await press('z', { ctrlKey: true });
    check(
      'undo in the Effects tool removes the effect',
      (await waitFor(
        async () =>
          !fs.existsSync(effectsFile) && (await gmEffectsWidth()) === 0 && (await playerEffectsWidth()) === 0,
      )) === true,
    );
    // A pause, not a wait: the fog saves half a second after a change
    await sleep(700);
    check('undo in the Effects tool leaves the fog alone', fogHash() === fogAfter);

    // Spell areas have their own tool, which keeps the mouse pointer
    await press('s');
    await sleep(100);
    check(
      'the Spells tool keeps the mouse pointer over the map',
      (await js(
        `document.querySelector('canvas[aria-label="Fog of war"]').classList.contains('cursor-none')`,
      )) === false,
    );

    // Circles: "Circle" without a grid starts measuring; two clicks and Save
    // store the grid, then a circle can be placed, resized and deleted
    const alpha = () => readIndex().maps.find((m) => m.id === 'm_alpha');
    await addArea('Circle');
    await sleep(200);
    const shapeNote = await js(`(() => {
      const note = document.querySelector('[role="dialog"][aria-label="Add a spell area"]');
      const button = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Circle');
      if (!note) return null;
      const n = note.getBoundingClientRect(), b = button.getBoundingClientRect();
      return { below: n.top >= b.bottom && n.top - b.bottom < 12 && n.left < b.right && n.right > b.left, text: note.textContent };
    })()`);
    check(
      'a shape on a map without a grid: a note right beneath its button says so',
      !!shapeNote?.below && shapeNote.text.includes('Set grid'),
      JSON.stringify(shapeNote),
    );
    await clickText('Set grid');
    await sleep(300);
    check(
      'its Set grid button starts setting the grid',
      (await js(`!!document.querySelector('[aria-label="Grid calibration"]')`)) === true,
    );
    for (const point of [canvas, { x: canvas.x + 60, y: canvas.y + 60 }]) {
      mouse('mouseDown', point.x, point.y);
      mouse('mouseUp', point.x, point.y);
      await sleep(150);
    }
    // Pressed with the mouse, so its message shows right beneath it
    const saveButton = await js(`(() => {
      const r = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Save grid').getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, left: r.left, bottom: r.bottom };
    })()`);
    mouse('mouseDown', saveButton.x, saveButton.y);
    mouse('mouseUp', saveButton.x, saveButton.y);
    check(
      'measuring saves the grid',
      (await waitFor(() => alpha().grid?.cell > 0)) === true,
      JSON.stringify(alpha().grid),
    );
    const savedToast = await js(`(() => {
      const toast = [...document.querySelectorAll('[role="status"] > div')].find((t) => t.textContent === 'Grid saved for this map');
      if (!toast) return null;
      const r = toast.getBoundingClientRect();
      return { top: r.top, left: r.left, right: r.right };
    })()`);
    check(
      'a message shows right beneath the button that was pressed',
      !!savedToast &&
        Math.abs(savedToast.top - (saveButton.bottom + 6)) < 3 &&
        savedToast.left <= saveButton.left + 1 &&
        savedToast.right > saveButton.left,
      JSON.stringify({ toast: savedToast, button: saveButton }),
    );
    check(
      'saving the grid adds the 15 ft circle that was asked for',
      (await waitFor(() => alpha().circles.length === 1 && alpha().circles[0].radiusFt === 15)) === true,
      JSON.stringify(alpha().circles),
    );
    check(
      'the player screen draws the circle',
      (await js(`document.querySelectorAll('svg circle:not([data-origin])').length`, player)) >= 1,
    );
    {
      const origin = await js(
        `(() => { const dot = document.querySelector('svg circle[data-origin]'); const body = document.querySelector('svg circle:not([data-origin])');
        return dot && body && { at: dot.getAttribute('cx') === body.getAttribute('cx') && dot.getAttribute('cy') === body.getAttribute('cy'), width: dot.getBoundingClientRect().width }; })()`,
        player,
      );
      check(
        'players see a 12 px dot on its point of origin, whatever the zoom',
        origin?.at === true && Math.abs(origin.width - 12) < 1.5,
        JSON.stringify(origin),
      );
    }

    // The squares a spell area covers: off until the Spells tool's Squares
    // turns them on, then outlined in both windows
    {
      const outlines = (target = main) =>
        js(`document.querySelectorAll('path[data-area-squares]').length`, target);
      await press('s');
      await sleep(200);
      check(
        'spell areas show no squares to start with',
        (await outlines()) === 0 &&
          (await outlines(player)) === 0 &&
          readIndex().settings.areaSquares === 'off',
      );
      await clickText('Affected squares');
      check(
        'Affected squares in the Spells tool outlines the squares an area covers, for players too',
        (await waitFor(async () => (await outlines()) === 1 && (await outlines(player)) === 1)) === true,
      );
      check('that is saved', (await waitFor(() => readIndex().settings.areaSquares === 'over')) === true);
      // The areas' own shapes, in the drawing the squares are in
      const shapes = (target = main) =>
        js(
          `document.querySelector('path[data-area-squares]')?.closest('svg').querySelectorAll('g [fill^="url(#aura-"], g polygon').length ?? null`,
          target,
        );
      check(
        'the squares are over the spell area: its shape still shows',
        (await shapes()) > 0 && (await shapes(player)) > 0,
        `${await shapes()}, ${await shapes(player)}`,
      );
      const squaresTone = () =>
        js(
          `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Affected squares').className`,
        );
      check(
        'the button has an outline, not a fill',
        /border-accent/.test(await squaresTone()) && !/bg-accent /.test(await squaresTone()),
      );
      await openSettings();
      check(
        'Settings doesn’t turn them on or off',
        (await js(
          `!!document.querySelector('[role="dialog"] input[type="checkbox"][aria-label="Affected squares"]')`,
        )) === false,
      );
      // But it sets how strongly they are filled, in both windows
      const squareFill = (target = main) =>
        js(
          `document.querySelector('path[data-area-squares]')?.previousElementSibling.getAttribute('fill-opacity') ?? null`,
          target,
        );
      check(
        'the squares start filled at 20 %',
        (await squareFill()) === '0.2' && (await squareFill(player)) === '0.2',
        `${await squareFill()}, ${await squareFill(player)}`,
      );
      const setSquareOpacity = (value) =>
        js(`(() => {
          const input = document.querySelector('[role="dialog"] input[aria-label="Affected squares"]');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '${value}');
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
      await setSquareOpacity(50);
      check(
        'the Affected squares slider fills them more strongly on both screens, and is saved',
        (await waitFor(
          async () =>
            (await squareFill()) === '0.5' &&
            (await squareFill(player)) === '0.5' &&
            readIndex().settings.squareOpacity === 0.5,
        )) === true,
        `${await squareFill()}, ${await squareFill(player)}`,
      );
      await setSquareOpacity(20);
      await waitFor(() => readIndex().settings.squareOpacity === 0.2);
      await closeSettings();
      await clickText('Affected squares');
      check(
        'a second click shows the squares alone, without the area’s shape, for players too',
        (await waitFor(
          async () =>
            (await shapes()) === 0 &&
            (await shapes(player)) === 0 &&
            (await outlines()) === 1 &&
            (await outlines(player)) === 1,
        )) === true,
        `${await shapes()}, ${await shapes(player)}`,
      );
      check('that is saved too', (await waitFor(() => readIndex().settings.areaSquares === 'only')) === true);
      check('and the button is filled', /bg-accent /.test(await squaresTone()));
      // An area too large for its squares to be worked out keeps its shape
      {
        const wheelCircle = (notches) =>
          js(`(() => {
            const handle = document.querySelector('button[aria-label^="Circle,"]');
            const r = handle.getBoundingClientRect();
            for (let i = 0; i < ${Math.abs(notches)}; i++) {
              handle.dispatchEvent(new WheelEvent('wheel', { deltaY: ${notches > 0 ? -100 : 100}, clientX: r.x + 8, clientY: r.y + 8, bubbles: true, cancelable: true }));
            }
          })()`);
        const circleBodies = (target = main) =>
          js(`document.querySelectorAll('svg g circle[fill^="url(#aura-"]').length`, target);
        await wheelCircle(60);
        check(
          'with Squares only, a 315 ft circle, too large for its squares, still shows its shape in both windows',
          (await waitFor(
            async () =>
              alpha().circles[0]?.radiusFt === 315 &&
              (await circleBodies()) === 1 &&
              (await circleBodies(player)) === 1 &&
              (await outlines()) === 0 &&
              (await outlines(player)) === 0,
          )) === true,
          `${alpha().circles[0]?.radiusFt} ft, ${await circleBodies()}, ${await circleBodies(player)}`,
        );
        await wheelCircle(-60);
        check(
          'back at 15 ft its squares show alone again',
          (await waitFor(
            async () =>
              alpha().circles[0]?.radiusFt === 15 &&
              (await circleBodies()) === 0 &&
              (await circleBodies(player)) === 0 &&
              (await outlines()) === 1 &&
              (await outlines(player)) === 1,
          )) === true,
          `${alpha().circles[0]?.radiusFt} ft`,
        );
      }
      await clickText('Affected squares');
      check(
        'a third click hides them in both windows',
        (await waitFor(async () => (await outlines()) === 0 && (await outlines(player)) === 0)) === true,
      );
    }

    await press('e');
    await sleep(200);
    check(
      'the Effects tool only paints: area dots are not in its way',
      (await js(`!!document.querySelector('button[aria-label^="Circle,"]')`)) === false,
    );
    await press('s');
    await sleep(200);
    const circleDot = await centerOf('button[aria-label^="Circle,"]');
    mouse('mouseDown', circleDot.x, circleDot.y);
    mouse('mouseUp', circleDot.x, circleDot.y);
    await sleep(200);
    await click('[aria-label="Effect"] [aria-label="Poison"]');
    check(
      'a colour picked in the Spells tool recolours the selected shape',
      (await waitFor(() => alpha().circles[0]?.kind === 'poison')) === true,
      JSON.stringify(alpha().circles[0]),
    );
    await js(`(() => {
      const handle = document.querySelector('button[aria-label^="Circle,"]');
      const r = handle.getBoundingClientRect();
      handle.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, clientX: r.x + 8, clientY: r.y + 8, bubbles: true, cancelable: true }));
    })()`);
    check(
      'one wheel notch grows the circle by 5 ft',
      (await waitFor(() => alpha().circles[0]?.radiusFt === 20)) === true,
    );
    check(
      'the GM sees the radius',
      (await js(`document.querySelector('button[aria-label^="Circle,"]').getAttribute('aria-label')`)) ===
        'Circle, 20 ft',
    );
    // Keys that belong to the menu or the library leave the selected area alone
    {
      const areas = JSON.stringify(alpha().circles);
      await click('[aria-label="Menu"]');
      await waitFor(() => js(`!!document.querySelector('[role="menu"]')`));
      await pressFocused('ArrowDown');
      await pressFocused('ArrowDown');
      await press('Escape');
      await sleep(700);
      check(
        'arrow keys in a menu leave the selected area where it is',
        JSON.stringify(alpha().circles) === areas,
      );
      await js(`document.querySelector('#library-panel [role="tab"]').focus()`);
      await pressFocused('Delete');
      await sleep(700);
      check(
        'Delete in the library leaves the selected area alone',
        JSON.stringify(alpha().circles) === areas,
      );
      await js('document.activeElement.blur()');
    }
    // Shift mid-drag hides the handles; the drag still ends, for players too
    {
      const playerX = () =>
        js(`Number(document.querySelector('circle[data-origin="0"]')?.getAttribute('cx'))`, player);
      const before = await playerX();
      const dot = await centerOf('button[aria-label^="Circle,"]');
      mouse('mouseDown', dot.x, dot.y);
      for (let i = 1; i <= 4; i++) {
        mouse('mouseMove', dot.x + i * 10, dot.y);
        await sleep(30);
      }
      await press('Shift', { shiftKey: true });
      await sleep(100);
      mouse('mouseUp', dot.x + 40, dot.y);
      await js(`window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift' }))`);
      check(
        'a drag cut short by Shift still reaches the player screen',
        (await waitFor(
          async () =>
            (await playerX()) !== before && Math.abs((await playerX()) - alpha().circles[0]?.x) < 0.5,
        )) === true,
        `${before} → ${await playerX()}, GM ${alpha().circles[0]?.x}`,
      );
    }
    // A click on the dot off its middle, with the mouse slipping a little
    {
      const before = JSON.stringify(alpha().circles[0]);
      const dot = await centerOf('button[aria-label^="Circle,"]');
      mouse('mouseDown', dot.x + 5, dot.y + 4);
      mouse('mouseMove', dot.x + 6, dot.y + 4);
      mouse('mouseUp', dot.x + 6, dot.y + 4);
      await sleep(700);
      check('a click on an area’s dot leaves it where it is', JSON.stringify(alpha().circles[0]) === before);
    }
    // Typing a radius, arrow nudges, Ctrl+D, and Alt + drag (no copy)
    await js(`(() => {
      const input = document.querySelector('input[aria-label="Radius in feet"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '17');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    check('a typed radius is applied', (await waitFor(() => alpha().circles[0]?.radiusFt === 17)) === true);
    const cell = alpha().grid.cell;
    const beforeNudge = alpha().circles[0];
    await press('ArrowRight');
    check(
      'an arrow key moves the circle one square',
      (await waitFor(
        () =>
          Math.abs(alpha().circles[0]?.x - beforeNudge.x - cell) < 0.01 &&
          alpha().circles[0]?.y === beforeNudge.y,
      )) === true,
    );
    await press('d', { ctrlKey: true });
    check('Ctrl+D duplicates the circle', (await waitFor(() => alpha().circles.length === 2)) === true);
    await press('Delete');
    await waitFor(() => alpha().circles.length === 1);
    const altFrom = await centerOf('button[aria-label^="Circle,"]');
    // Alt held throughout, as a real Alt + drag is, the release too
    mouse('mouseDown', altFrom.x, altFrom.y, 'left', ['alt']);
    for (let i = 1; i <= 4; i++) {
      mouse('mouseMove', altFrom.x + i * 30, altFrom.y, 'left', ['alt']);
      await sleep(30);
    }
    mouse('mouseUp', altFrom.x + 120, altFrom.y, 'left', ['alt']);
    check(
      'Alt + drag moves the circle without leaving a copy',
      (await waitFor(() => alpha().circles.length === 1 && alpha().circles[0].x > beforeNudge.x + cell)) ===
        true,
      JSON.stringify(alpha().circles),
    );
    // Its dot can be grabbed a little outside its edge, as far out as before it was made smaller
    const dotBox =
      await js(`(() => { const r = document.querySelector('button[aria-label^="Circle,"]').getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, radius: r.width / 2 }; })()`);
    const beforeEdgeGrab = alpha().circles[0];
    await drag({ x: dotBox.x + dotBox.radius + 5, y: dotBox.y }, 0, 40);
    check(
      'a dot can be grabbed just outside its edge',
      (await waitFor(() => alpha().circles[0]?.y > beforeEdgeGrab.y)) === true,
      JSON.stringify({ dotBox, before: beforeEdgeGrab, after: alpha().circles[0] }),
    );

    // A dragged circle stays put for players until it is dropped
    const playerCircleX = () =>
      js(`document.querySelector('svg circle:not([data-origin])').getAttribute('cx')`, player);
    const circleXBefore = await playerCircleX();
    const handle = await centerOf('button[aria-label^="Circle,"]');
    mouse('mouseDown', handle.x, handle.y);
    await sleep(100);
    const statesBeforeMoves = playerStates;
    for (let i = 1; i <= 5; i++) {
      mouse('mouseMove', handle.x + i * 30, handle.y);
      await sleep(30);
    }
    await sleep(400);
    check('players don’t see a circle being dragged', (await playerCircleX()) === circleXBefore);
    check(
      'and nothing is sent to the player screen meanwhile',
      playerStates === statesBeforeMoves,
      `${playerStates - statesBeforeMoves} updates`,
    );
    mouse('mouseUp', handle.x + 150, handle.y);
    check(
      'players see the circle where it is dropped',
      (await waitFor(async () => (await playerCircleX()) !== circleXBefore)) === true,
    );
    await press('Delete');
    check('Delete removes the selected circle', (await waitFor(() => alpha().circles.length === 0)) === true);
    check(
      'the player screen drops it',
      (await waitFor(
        async () => (await js(`document.querySelectorAll('svg circle').length`, player)) === 0,
      )) === true,
    );

    // Zoomed in on a corner, far from the player frame, a new shape appears
    // where the GM is looking
    const stageRect = await js(`(() => { const r = document.querySelector('main').getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; })()`);
    const cornerRect =
      await js(`(() => { const r = document.querySelector('canvas[aria-label="Fog of war"]').getBoundingClientRect();
      return { x: r.x + r.width * 0.05, y: r.y + r.height * 0.05 }; })()`);
    await js(`document.querySelector('canvas[aria-label="Fog of war"]').dispatchEvent(new WheelEvent('wheel',
      { deltaY: -800, ctrlKey: true, clientX: ${cornerRect.x}, clientY: ${cornerRect.y}, bubbles: true, cancelable: true }))`);
    await sleep(300);
    await addArea('Circle');
    const newDot = await waitFor(() => centerOf('button[aria-label^="Circle,"]'));
    check(
      'a shape added in a zoomed-in GM view appears in view',
      !!newDot &&
        newDot.x > stageRect.left &&
        newDot.x < stageRect.right &&
        newDot.y > stageRect.top &&
        newDot.y < stageRect.bottom,
      JSON.stringify({ dot: newDot, stage: stageRect }),
    );
    await press('Delete');
    await waitFor(async () => !(await centerOf('button[aria-label^="Circle,"]')));
    await press('0', { ctrlKey: true });
    await sleep(300);

    // Cones aim and stretch with the handle at their tip; a line's width follows the wheel
    await addArea('Cone');
    await waitFor(() => alpha().circles.length === 1 && alpha().circles[0].shape === 'cone');
    const cone = alpha().circles[0];
    check(
      'a 15 ft cone is added, pointing right',
      cone?.shape === 'cone' && cone.radiusFt === 15 && cone.angle === 0,
      JSON.stringify(cone),
    );
    check('players see the cone', (await js(`document.querySelectorAll('svg polygon').length`, player)) >= 1);
    const aimFrom = await centerOf('button[aria-label="Aim the cone"]');
    const coneDot = await centerOf('button[aria-label^="Cone,"]');
    mouse('mouseDown', aimFrom.x, aimFrom.y);
    for (let i = 1; i <= 5; i++) {
      // Swing the tip to straight below the origin, twice as far away
      const t = i / 5;
      mouse(
        'mouseMove',
        aimFrom.x + (coneDot.x - aimFrom.x) * t,
        aimFrom.y + (coneDot.y + 2 * (aimFrom.x - coneDot.x) - aimFrom.y) * t,
      );
      await sleep(30);
    }
    mouse('mouseUp', coneDot.x, coneDot.y + 2 * (aimFrom.x - coneDot.x));
    await waitFor(() => Math.abs(alpha().circles[0]?.angle - 90) < 1 && alpha().circles[0].radiusFt === 30);
    const aimed = alpha().circles[0];
    check('dragging the tip aims the cone', Math.abs(aimed.angle - 90) < 1, `${aimed.angle}°`);
    check('and sets its length in 5 ft steps', aimed.radiusFt === 30, `${aimed.radiusFt} ft`);
    // Aimed freely by default; with Ctrl held it keeps to 45° steps. A fresh
    // cone, so its tip is near the dot and on screen in a small window too
    await press('Delete');
    await waitFor(async () => !(await centerOf('button[aria-label^="Cone,"]')));
    await addArea('Cone');
    await waitFor(() => centerOf('button[aria-label="Aim the cone"]'));
    const aimAt = async (degrees, modifiers, expected) => {
      const from = await centerOf('button[aria-label="Aim the cone"]');
      const dot = await centerOf('button[aria-label^="Cone,"]');
      const reach = Math.hypot(from.x - dot.x, from.y - dot.y);
      const to = {
        x: Math.round(dot.x + reach * Math.cos((degrees * Math.PI) / 180)),
        y: Math.round(dot.y + reach * Math.sin((degrees * Math.PI) / 180)),
      };
      const send = (type, x, y) =>
        main.webContents.sendInputEvent({
          type,
          x: Math.round(x),
          y: Math.round(y),
          button: 'left',
          clickCount: 1,
          modifiers: type === 'mouseUp' ? modifiers : [...modifiers, 'leftButtonDown'],
        });
      send('mouseDown', from.x, from.y);
      for (let i = 1; i <= 5; i++) {
        send('mouseMove', from.x + ((to.x - from.x) * i) / 5, from.y + ((to.y - from.y) * i) / 5);
        await sleep(30);
      }
      send('mouseUp', to.x, to.y);
      await waitFor(() => Math.abs(alpha().circles[0]?.angle - expected) < 2);
      return alpha().circles[0].angle;
    };
    const freeAngle = await aimAt(65, [], 65);
    check('without Ctrl a cone aims anywhere', Math.abs(freeAngle - 65) < 2, `${freeAngle}°`);
    const snappedAngle = await aimAt(110, ['control'], 90);
    check('with Ctrl it turns in 45° steps', snappedAngle === 90, `${snappedAngle}°`);
    await press('Delete');
    await waitFor(async () => !(await centerOf('button[aria-label^="Cone,"]')));
    await addArea('Line');
    const lineDot = await waitFor(() => centerOf('button[aria-label^="Line,"]'));
    await js(`document.querySelector('canvas[aria-label="Fog of war"]').dispatchEvent(new WheelEvent('wheel',
      { deltaY: -100, clientX: ${lineDot.x + 20}, clientY: ${lineDot.y}, bubbles: true, cancelable: true }))`);
    // The new width is drawn, and then saved, on the next animation frame,
    // which may be seconds away when the window isn't being drawn
    await settle();
    await waitFor(() => alpha().circles[0]?.shape === 'line' && alpha().circles[0].widthFt === 10);
    const line = alpha().circles[0];
    check(
      'the wheel over a line widens it',
      line?.shape === 'line' && line.widthFt === 10 && line.radiusFt === 30,
      JSON.stringify(line),
    );
    check(
      'the GM sees the line size',
      (await js(`document.querySelector('button[aria-label^="Line,"]').getAttribute('aria-label')`)) ===
        'Line, 30 × 10 ft',
    );
    await press('Delete');
    await waitFor(async () => !(await centerOf('button[aria-label^="Line,"]')));
    await addArea('Cube');
    await waitFor(() => centerOf('button[aria-label="Turn the cube"]'));
    const turnSquare = async (dx, dy, expected) => {
      const from = await centerOf('button[aria-label="Turn the cube"]');
      const centre = await centerOf('button[aria-label^="Cube,"]');
      // dx, dy in handle distances from the centre, so (1, 0) keeps the size
      const reach = Math.hypot(from.x - centre.x, from.y - centre.y);
      const to = { x: centre.x + dx * reach, y: centre.y + dy * reach };
      mouse('mouseDown', from.x, from.y);
      for (let i = 1; i <= 5; i++) {
        mouse('mouseMove', from.x + ((to.x - from.x) * i) / 5, from.y + ((to.y - from.y) * i) / 5);
        await sleep(30);
      }
      mouse('mouseUp', to.x, to.y);
      await waitFor(() => alpha().circles[0]?.shape === 'square' && expected(alpha().circles[0]));
      return alpha().circles[0];
    };
    const turned = await turnSquare(
      Math.SQRT1_2,
      Math.SQRT1_2,
      (area) => Math.abs(area.angle - 45) < 1 && area.radiusFt === 10,
    );
    check(
      'dragging the handle turns the square, keeping its size',
      turned?.shape === 'square' && Math.abs(turned.angle - 45) < 1 && turned.radiusFt === 10,
      JSON.stringify(turned),
    );
    const settled = await turnSquare(1, 0.05, (area) => area.angle === 0);
    check('near a right angle the square settles onto the grid', settled?.angle === 0, `${settled?.angle}°`);
    const grown = await turnSquare(2, 0, (area) => area.radiusFt === 20);
    check('dragging the handle away doubles the square', grown?.radiusFt === 20, JSON.stringify(grown));
    await press('Delete');
    await waitFor(async () => !(await centerOf('button[aria-label^="Cube,"]')));

    // An emanation comes from a creature's square: it stays in the middle of one, even when dragged off it
    {
      const inMiddle = (area) => {
        const { cell, offsetX, offsetY } = alpha().grid;
        const fraction = (value, offset) => ((((value - offset) / cell) % 1) + 1) % 1;
        return (
          Math.abs(fraction(area.x, offsetX) - 0.5) < 0.01 && Math.abs(fraction(area.y, offsetY) - 0.5) < 0.01
        );
      };
      await addArea('Emanation');
      await waitFor(() => alpha().circles.length === 1 && alpha().circles[0].shape === 'emanation');
      const added = alpha().circles[0];
      check(
        'an emanation is added 15 ft, in the middle of a square',
        added?.shape === 'emanation' && added.radiusFt === 15 && inMiddle(added),
        JSON.stringify({ added, grid: alpha().grid }),
      );
      check(
        'it has no aiming handle, and its size is a distance',
        (await js(
          `document.querySelector('button[aria-label^="Aim the"], button[aria-label^="Turn the"]')`,
        )) === null &&
          (await js(`!!document.querySelector('input[aria-label="Distance in feet"]')`)) === true,
      );
      const dot = await centerOf('button[aria-label^="Emanation,"]');
      mouse('mouseDown', dot.x, dot.y);
      for (let i = 1; i <= 5; i++) {
        mouse('mouseMove', dot.x + i * 7, dot.y + i * 5);
        await sleep(30);
      }
      mouse('mouseUp', dot.x + 35, dot.y + 25);
      await waitFor(() => alpha().circles[0]?.x !== added.x || alpha().circles[0]?.y !== added.y);
      const dragged = alpha().circles[0];
      check('dragged, it lands in the middle of a square', inMiddle(dragged), JSON.stringify(dragged));
      await press('ArrowRight', { shiftKey: true });
      await waitFor(() => alpha().circles[0]?.x !== dragged.x);
      const nudged = alpha().circles[0];
      check(
        'Shift + arrow moves it a whole square, not 1 ft',
        inMiddle(nudged) && Math.abs(nudged.x - dragged.x - alpha().grid.cell) < 0.01,
        JSON.stringify({ dragged, nudged }),
      );
      await press('Delete');
      await waitFor(async () => !(await centerOf('button[aria-label^="Emanation,"]')));
    }

    // A shape added twice lands beside the first, far enough away to grab each
    await addArea('Circle');
    await addArea('Circle');
    await waitFor(
      async () =>
        alpha().circles.length === 2 &&
        (await js(`document.querySelectorAll('button[aria-label^="Circle,"]').length`)) === 2,
    );
    const [firstCircle, secondCircle] = alpha().circles;
    const circleDots = await js(`[...document.querySelectorAll('button[aria-label^="Circle,"]')].map((b) => {
      const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })`);
    check(
      'a shape added twice does not land on the first',
      alpha().circles.length === 2 &&
        Math.hypot(secondCircle.x - firstCircle.x, secondCircle.y - firstCircle.y) >= alpha().grid.cell &&
        circleDots.length === 2 &&
        circleDots[1].x - circleDots[0].x > 31.5 &&
        circleDots[1].y - circleDots[0].y > 31.5,
      JSON.stringify({ circles: alpha().circles, circleDots }),
    );
    await press('Delete');
    await waitFor(
      async () => (await js(`document.querySelectorAll('button[aria-label^="Circle,"]').length`)) === 1,
    );
    mouse('mouseDown', circleDots[0].x, circleDots[0].y);
    mouse('mouseUp', circleDots[0].x, circleDots[0].y);
    await sleep(200);
    await press('Delete');
    check(
      'both are gone again',
      (await waitFor(() => alpha().circles.length === 0)) === true,
      JSON.stringify(alpha().circles),
    );

    // On a map with a grid, Ctrl + drag keeps the player frame's corner on its corners
    await press('v');
    await sleep(200);
    const panBeforeCtrl = JSON.stringify(alpha().pan);
    await drag(await centerOf('[aria-label="Player view"]'), 37, 23, 'left', ['control']);
    await waitFor(() => JSON.stringify(alpha().pan) !== panBeforeCtrl);
    {
      const { pan: gridPan, grid: frameGrid } = alpha();
      const onLine = (value, offset) => {
        const squares = (value - offset) / frameGrid.cell;
        return Math.abs(squares - Math.round(squares)) < 1e-6;
      };
      check(
        'with a grid, Ctrl + drag puts the player frame’s corner on a grid corner',
        onLine(gridPan.x, frameGrid.offsetX) && onLine(gridPan.y, frameGrid.offsetY),
        JSON.stringify({ pan: gridPan, grid: frameGrid }),
      );
      // Cmd on a Mac, held with the mouse as a real drag has it
      const panBeforeCmd = JSON.stringify(alpha().pan);
      // More than a square each way, so the snapped corner is another one
      await drag(await centerOf('[aria-label="Player view"]'), 100, 90, 'left', ['meta']);
      await waitFor(() => JSON.stringify(alpha().pan) !== panBeforeCmd);
      const cmdPan = alpha().pan;
      check(
        'and so does Cmd + drag',
        JSON.stringify(cmdPan) !== panBeforeCmd &&
          onLine(cmdPan.x, frameGrid.offsetX) &&
          onLine(cmdPan.y, frameGrid.offsetY),
        JSON.stringify({ pan: cmdPan, before: panBeforeCmd }),
      );
      // Back where it was: later steps put tokens in the middle of the player view
      await drag(await centerOf('[aria-label="Player view"]'), -100, -90, 'left', ['meta']);
      await waitFor(() => JSON.stringify(alpha().pan) !== JSON.stringify(cmdPan));
    }

    // Markers (K): put down on the grid's squares, moved, resized, recoloured
    // and removed; only the GM sees them, in every tool
    {
      await press('k');
      await sleep(200);
      check('K picks the Markers tool', (await pressed('Markers')) === 'true');
      const savedMarkers = () => alpha().markers ?? [];
      const box = await js(`(() => { const r = document.querySelector('main img').getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
      const { cell, offsetX: gx, offsetY: gy } = alpha().grid;
      const scale = box.w / 800;
      const toScreen = (point) => ({ x: box.x + point.x * scale, y: box.y + point.y * scale });
      const squareMiddle = (value, offset) => offset + (Math.floor((value - offset) / cell) + 0.5) * cell;
      const near = (a, b) => Math.abs(a - b) < 1e-6;
      // A quarter of a square off the middle of one near the map's centre
      const target = { x: squareMiddle(400, gx), y: squareMiddle(300, gy) };
      const clickAt = async (point, button = 'left') => {
        const at = toScreen(point);
        mouse('mouseDown', at.x, at.y, button);
        mouse('mouseUp', at.x, at.y, button);
        await sleep(100);
      };
      await clickAt({ x: target.x + cell / 4, y: target.y - cell / 4 });
      check(
        'a click puts down a one-square red marker in the middle of the square, saved with the map',
        (await waitFor(() => savedMarkers().length === 1)) &&
          near(savedMarkers()[0].x, target.x) &&
          near(savedMarkers()[0].y, target.y) &&
          near(savedMarkers()[0].radius, cell / 2) &&
          savedMarkers()[0].color === 'red',
        JSON.stringify({ markers: savedMarkers(), target, cell }),
      );
      check(
        'a new marker shows the letter A, and the toolbar shows it',
        savedMarkers()[0].letter === 'A' &&
          (await js(`document.querySelector('[data-marker] text')?.textContent`)) === 'A' &&
          (await js(`document.querySelector('input[aria-label="Marker letter"]').value`)) === 'A',
      );
      check(
        'players never see the markers',
        (await js(`document.querySelectorAll('[data-marker]').length`)) === 1 &&
          (await js(`document.querySelectorAll('[data-marker]').length`, player)) === 0,
      );

      // While it is selected, the wheel anywhere makes it two squares, on the
      // corner of its square
      const away = toScreen({ x: 760, y: 560 });
      await wheelAt(away, { deltaY: -100 });
      check(
        'while a marker is selected, the wheel away from it makes it a square bigger, onto a corner',
        (await waitFor(() => near(savedMarkers()[0]?.radius, cell))) &&
          near((savedMarkers()[0].x - gx) / cell, Math.round((savedMarkers()[0].x - gx) / cell)) &&
          near((savedMarkers()[0].y - gy) / cell, Math.round((savedMarkers()[0].y - gy) / cell)),
        JSON.stringify(savedMarkers()),
      );
      const sizeField = () => js(`document.querySelector('input[aria-label="Marker size"]').value`);
      check('and the toolbar shows its size', (await sizeField()) === '2');
      // With none selected, the wheel away from the markers sizes the next one
      await press('Escape');
      await sleep(200);
      await wheelAt(away, { deltaY: -100 });
      check(
        'with no marker selected, the wheel away from them sizes the next one only',
        (await waitFor(async () => (await sizeField()) === '3' && near(savedMarkers()[0].radius, cell))) ===
          true,
        JSON.stringify(savedMarkers()),
      );
      await wheelAt(away, { deltaY: 100 });
      await sleep(200);

      // Dragged, it moves square by square
      const before = savedMarkers()[0];
      await drag(toScreen(before), cell * scale * 1.1, 0);
      check(
        'dragging a marker moves it a whole square',
        (await waitFor(() => near(savedMarkers()[0]?.x, before.x + cell))) &&
          near(savedMarkers()[0].y, before.y),
        JSON.stringify({ before, after: savedMarkers()[0] }),
      );

      // The colour picked goes to the selected marker and the next one
      await click('[aria-label="Marker colour"] [aria-label="Blue"]');
      check(
        'picking a colour recolours the selected marker',
        (await waitFor(() => savedMarkers()[0]?.color === 'blue')) === true,
        JSON.stringify(savedMarkers()),
      );
      const second = { x: squareMiddle(200, gx), y: squareMiddle(150, gy) };
      await clickAt(second);
      check(
        'the next marker takes the colour and size',
        (await waitFor(() => savedMarkers().length === 2)) &&
          savedMarkers()[1].color === 'blue' &&
          near(savedMarkers()[1].radius, cell),
        JSON.stringify(savedMarkers()),
      );
      check('and the first letter not yet on the map, B', savedMarkers()[1].letter === 'B');
      // Its letter is changed in the toolbar; typing it sets off no shortcuts
      const typeLetter = (text) =>
        js(`(() => {
          const input = document.querySelector('input[aria-label="Marker letter"]');
          input.focus();
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(text)});
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true }));
        })()`);
      await typeLetter('Bf');
      check(
        'typing a letter gives the selected marker that letter, as a capital',
        (await waitFor(() => savedMarkers()[1]?.letter === 'F')) === true &&
          (await pressed('Markers')) === 'true',
        JSON.stringify(savedMarkers()),
      );
      await typeLetter('F7');
      // A pause, not a wait: the check is that the letter stays
      await sleep(600);
      check('anything but a letter is ignored', savedMarkers()[1]?.letter === 'F');
      await typeLetter('');
      check(
        'an emptied field leaves the marker without a letter',
        (await waitFor(() => savedMarkers()[1] && !('letter' in savedMarkers()[1]))) === true,
        JSON.stringify(savedMarkers()),
      );
      await js(`document.activeElement.blur()`);
      await press('Delete');
      check(
        'Delete removes the selected marker',
        (await waitFor(() => savedMarkers().length === 1)) === true,
        JSON.stringify(savedMarkers()),
      );

      // Shown in the other tools too, where the mouse goes through them to the map
      await press('f');
      await sleep(200);
      check(
        'markers stay in view in another tool, without taking the mouse',
        (await js(`document.querySelectorAll('[data-marker]').length`)) === 1 &&
          (await js(
            `getComputedStyle(document.querySelector('[data-marker]').ownerSVGElement).pointerEvents`,
          )) === 'none',
      );
      await press('k');
      await sleep(200);
      // Shift mid-drag turns to painting fog: the marker is put back, and
      // doesn't follow the mouse once Shift is let go
      {
        const before = savedMarkers()[0];
        const from = toScreen(before);
        const drawnX = () => js(`Number(document.querySelector('[data-marker] circle')?.getAttribute('cx'))`);
        mouse('mouseDown', from.x, from.y);
        for (let i = 1; i <= 4; i++) {
          mouse('mouseMove', from.x + (i * cell * scale) / 2, from.y);
          await sleep(30);
        }
        check('a marker follows the mouse while it is dragged', !near(await drawnX(), before.x));
        await press('Shift', { shiftKey: true });
        await sleep(100);
        mouse('mouseUp', from.x + 2 * cell * scale, from.y);
        await js(`window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift' }))`);
        await sleep(100);
        hover({ x: from.x + 3 * cell * scale, y: from.y });
        await sleep(200);
        check(
          'a marker’s drag cut short by Shift puts it back, and lets go of it',
          near(await drawnX(), before.x) && savedMarkers().length === 1,
          `${before.x} → ${await drawnX()}`,
        );
        // The last move and the release come together, before a frame is drawn
        mouse('mouseDown', from.x, from.y);
        mouse('mouseMove', from.x + cell * scale, from.y);
        await sleep(60);
        mouse('mouseMove', from.x + 3 * cell * scale, from.y);
        mouse('mouseUp', from.x + 3 * cell * scale, from.y);
        check(
          'a marker let go while the mouse still moves lands where it was let go',
          (await waitFor(() => near(savedMarkers()[0]?.x, before.x + 3 * cell))) === true,
          `${before.x} + 3 × ${cell} → ${savedMarkers()[0]?.x}`,
        );
        await press('z', { ctrlKey: true });
        await waitFor(() => near(savedMarkers()[0]?.x, before.x));
      }
      // Zoomed in, a right-drag that starts on a marker pans instead of removing it
      const onMarker = toScreen(savedMarkers()[0]);
      const markerFog = () =>
        js(`document.querySelector('canvas[aria-label="Fog of war"]').getBoundingClientRect().x`);
      await js(`document.querySelector('svg[aria-label="Markers"]').dispatchEvent(new WheelEvent('wheel',
        { deltaY: -400, ctrlKey: true, clientX: ${onMarker.x}, clientY: ${onMarker.y}, bubbles: true, cancelable: true }))`);
      await sleep(300);
      const fogXBefore = await markerFog();
      await drag(onMarker, 50, 0, 'right');
      check(
        'a right-drag from a marker pans the zoomed view and keeps the marker',
        (await waitFor(async () => Math.abs((await markerFog()) - fogXBefore - 50) < 2)) === true &&
          savedMarkers().length === 1,
        JSON.stringify({ fogXBefore, after: await markerFog(), markers: savedMarkers().length }),
      );
      await press('0', { ctrlKey: true });
      await sleep(300);
      const beforeRemove = JSON.stringify(savedMarkers());
      await clickAt(savedMarkers()[0], 'right');
      check('a right-click removes a marker', (await waitFor(() => savedMarkers().length === 0)) === true);

      // In the Markers tool, undo and redo apply to the markers, not the fog
      const fogBeforeUndo = fogHash();
      check(
        'the Undo button offers to undo the marker change',
        (await js(`document.querySelector('[aria-label="Undo"]').disabled`)) === false &&
          (await js(`document.querySelector('[aria-label="Undo"]').title`)).startsWith('Undo marker change'),
      );
      await press('z', { ctrlKey: true });
      check(
        'Ctrl+Z brings back a removed marker, just as it was',
        (await waitFor(() => JSON.stringify(savedMarkers()) === beforeRemove)) === true,
        JSON.stringify({ beforeRemove, now: savedMarkers() }),
      );
      await press('y', { ctrlKey: true });
      check('Ctrl+Y removes it again', (await waitFor(() => savedMarkers().length === 0)) === true);
      await press('z', { ctrlKey: true });
      await waitFor(() => savedMarkers().length === 1);

      // Resizing one marker notch by notch is one step
      const radiusBefore = savedMarkers()[0].radius;
      await clickAt(savedMarkers()[0]);
      await wheelAt(away, { deltaY: -100 });
      await sleep(100);
      await wheelAt(away, { deltaY: -100 });
      await waitFor(() => near(savedMarkers()[0]?.radius, radiusBefore + cell));
      await press('z', { ctrlKey: true });
      check(
        'one undo takes back a marker resized notch by notch',
        (await waitFor(() => near(savedMarkers()[0]?.radius, radiusBefore))) === true,
        JSON.stringify({ radiusBefore, now: savedMarkers() }),
      );
      check(
        'and the toolbar shows the size it has again',
        (await waitFor(async () => near(Number(await sizeField()) * cell, 2 * radiusBefore))) === true,
        `${await sizeField()}`,
      );
      check('undoing markers leaves the fog alone', fogHash() === fogBeforeUndo);

      // Clear removes them all at once, and one undo brings them all back
      await clickAt(second);
      await waitFor(() => savedMarkers().length === 2);
      await clickText('Clear');
      check('Clear removes every marker', (await waitFor(() => savedMarkers().length === 0)) === true);
      await press('z', { ctrlKey: true });
      check('one undo brings them all back', (await waitFor(() => savedMarkers().length === 2)) === true);
      await clickText('Clear');
      await waitFor(() => savedMarkers().length === 0);
      await press('v');
      await sleep(200);
    }

    // Tokens (T): shown by default, with the Tokens tab; put down, moved,
    // changed and removed; players see those not hidden; Settings can hide it
    {
      const savedTokens = () => alpha().tokens ?? [];
      const railHas = (name) =>
        js(
          `[...document.querySelectorAll('[aria-label="Tool"] button')].some((b) => b.textContent.trim() === ${JSON.stringify(name)})`,
        );
      const tabHas = (name) =>
        js(
          `[...document.querySelectorAll('[role="tab"]')].some((t) => t.textContent.startsWith(${JSON.stringify(name)}))`,
        );
      check(
        'the Tokens tool and its library tab are shown at first',
        (await railHas('Tokens')) && (await tabHas('Tokens')),
      );
      await openSettings();
      check(
        'Settings offers to show tokens moving as they are dragged',
        (await js(
          `!!document.querySelector('[role="dialog"] input[aria-label="Show tokens moving as you drag them"]')`,
        )) === true,
      );
      await closeSettings();
      await press('t');
      await sleep(200);
      check('T picks the Tokens tool', (await currentTool()) === 'Tokens', await currentTool());

      const box = await js(`(() => { const r = document.querySelector('main img').getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
      const { cell, offsetX: gx, offsetY: gy } = alpha().grid;
      const scale = box.w / 800;
      const toScreen = (point) => ({ x: box.x + point.x * scale, y: box.y + point.y * scale });
      const near = (a, b) => Math.abs(a - b) < 1e-6;
      const inSquare = (value, offset) => near(((value - offset) / cell) % 1, 0.5);
      const playerTokens = () =>
        js(`document.querySelectorAll('[aria-label="Tokens"] [data-token]').length`, player);

      await clickText('Plain token');
      check(
        'Plain token puts down a one-square white token numbered 1, in the middle of a square',
        (await waitFor(() => savedTokens().length === 1)) &&
          savedTokens()[0].name === '1' &&
          savedTokens()[0].color === 'white' &&
          near(savedTokens()[0].radius, cell / 2) &&
          inSquare(savedTokens()[0].x, gx) &&
          inSquare(savedTokens()[0].y, gy),
        JSON.stringify({ tokens: savedTokens(), cell }),
      );
      check(
        'players see it, without its name until the GM shows it',
        (await waitFor(async () => (await playerTokens()) === 1)) &&
          (await js(`!!document.querySelector('[aria-label="Tokens"] [data-token] text')`, player)) === false,
        String(await playerTokens()),
      );
      check(
        'its layer is clipped to the map, as the fog is, so nothing shows beyond the map’s edge',
        (await js(
          `getComputedStyle(document.querySelector('svg[aria-label="Tokens"]')).overflow`,
          player,
        )) === 'hidden',
      );
      await click('[aria-label="Selected token"] [aria-label="Players see name"]');
      check(
        'Players see name shows them its name',
        (await waitFor(() => savedTokens()[0]?.nameShown === true)) &&
          (await waitFor(() =>
            js(
              `document.querySelector('[aria-label="Tokens"] [data-token] text')?.textContent === '1'`,
              player,
            ),
          )) === true,
      );
      await click('[aria-label="Selected token"] [aria-label="Hidden"]');
      check(
        'a hidden token leaves the player screen, and shows faint for the GM',
        (await waitFor(async () => (await playerTokens()) === 0)) === true &&
          (await waitFor(() => savedTokens()[0]?.hidden === true)) === true &&
          (await js(`!!document.querySelector('main [data-token][data-hidden]')`)) === true,
        JSON.stringify({
          tokens: savedTokens(),
          player: await playerTokens(),
          button: await js(
            `(() => { const b = document.querySelector('[aria-label="Selected token"] [aria-label="Hidden"]'); return b ? [b.disabled, b.getAttribute('aria-pressed')] : null; })()`,
          ),
        }),
      );
      await click('[aria-label="Selected token"] [aria-label="Hidden"]');
      await click('[aria-label="Selected token"] [aria-label="Defeated"]');
      check(
        'a defeated token is crossed out for players too',
        (await waitFor(() =>
          js(`!!document.querySelector('[aria-label="Tokens"] [data-token][data-defeated]')`, player),
        )) === true && (await waitFor(() => savedTokens()[0]?.defeated === true)) === true,
      );
      await click('[aria-label="Selected token"] [aria-label="Defeated"]');

      // Dragged, it moves square by square while Snap is on
      const before = savedTokens()[0];
      await drag(toScreen(before), cell * scale * 1.1, 0);
      check(
        'dragging a token moves it a whole square',
        (await waitFor(() => near(savedTokens()[0]?.x, before.x + cell))) &&
          near(savedTokens()[0].y, before.y),
        JSON.stringify({ before, after: savedTokens()[0] }),
      );
      // Players see it once it is let go, or as it goes with the setting on
      await openSettings();
      await settingsCheck('Show tokens moving as you drag them');
      await waitFor(() => readIndex().settings.liveTokenDrag === true);
      await closeSettings();
      const playerX = () =>
        js(
          `Number(document.querySelector('[aria-label="Tokens"] [data-token] circle')?.getAttribute('cx'))`,
          player,
        );
      const moving = savedTokens()[0];
      const from = toScreen(moving);
      mouse('mouseDown', from.x, from.y);
      for (let i = 1; i <= 5; i++) {
        mouse('mouseMove', from.x + (cell * scale * 1.1 * i) / 5, from.y);
        await sleep(30);
      }
      check(
        'with Show tokens moving as you drag them, players see a token move before it is let go',
        (await waitFor(async () => near(await playerX(), moving.x + cell))) === true &&
          near(savedTokens()[0].x, moving.x),
        `${await playerX()} (from ${moving.x})`,
      );
      // Shift cuts the drag short: players see the token back where it was
      await press('Shift', { shiftKey: true });
      check(
        'a token’s drag cut short by Shift puts it back for players too',
        (await waitFor(async () => near(await playerX(), moving.x))) === true,
        `${await playerX()} (from ${moving.x})`,
      );
      mouse('mouseUp', from.x + cell * scale * 1.1, from.y);
      await js(`window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift' }))`);
      await sleep(100);
      await drag(from, cell * scale * 1.1, 0);
      await waitFor(() => near(savedTokens()[0]?.x, moving.x + cell));
      await openSettings();
      await settingsCheck('Show tokens moving as you drag them');
      await waitFor(() => readIndex().settings.liveTokenDrag === false);
      await closeSettings();

      // With Snap off it goes where it is dropped
      await clickText('Snap');
      await waitFor(() => readIndex().settings.tokenSnap === false);
      const free = savedTokens()[0];
      await drag(toScreen(free), cell * scale * 0.3, 0);
      check(
        'with Snap off, a token goes where it is dropped, off the squares',
        (await waitFor(() => !near(savedTokens()[0]?.x, free.x))) && !inSquare(savedTokens()[0].x, gx),
        JSON.stringify({ free, after: savedTokens()[0] }),
      );
      await clickText('Snap');
      await waitFor(() => readIndex().settings.tokenSnap === true);

      // Delete, undo and right-click. A map clicked in the library first, then
      // the token on the map: Delete goes where the key really goes, and
      // removes the token, not the map
      const tabBefore = await js(
        `document.querySelector('[role="tab"][aria-selected="true"]').textContent.replace(/\\d+$/, '')`,
      );
      await js(
        `[...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent.startsWith('Maps')).click()`,
      );
      await settle();
      const mapCard = await centerOf(`button[aria-label="${alpha().name}"]`);
      mouse('mouseDown', mapCard.x, mapCard.y);
      mouse('mouseUp', mapCard.x, mapCard.y);
      await settle();
      const tokenAt = toScreen(savedTokens()[0]);
      mouse('mouseDown', tokenAt.x, tokenAt.y);
      mouse('mouseUp', tokenAt.x, tokenAt.y);
      await settle();
      await js(
        `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }))`,
      );
      check(
        'Delete removes the selected token, even after a map was clicked in the library',
        (await waitFor(() => savedTokens().length === 0)) === true &&
          !!alpha() &&
          (await js(`!document.querySelector('[role="dialog"]')`)) === true,
      );
      await js(
        `[...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent.startsWith(${JSON.stringify(tabBefore)})).click()`,
      );
      await settle();
      check(
        'the Undo button offers to undo the token change',
        (await js(`document.querySelector('[aria-label="Undo"]').title`)).startsWith('Undo token change'),
      );
      await press('z', { ctrlKey: true });
      check('Ctrl+Z brings it back', (await waitFor(() => savedTokens().length === 1)) === true);
      const onToken = toScreen(savedTokens()[0]);
      mouse('mouseDown', onToken.x, onToken.y, 'right');
      mouse('mouseUp', onToken.x, onToken.y, 'right');
      check('a right-click removes a token', (await waitFor(() => savedTokens().length === 0)) === true);

      // The Tokens tab: a picture is kept small, and tokens of it are numbered
      await js(
        `[...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent.startsWith('Tokens')).click()`,
      );
      await sleep(200);
      check(
        'the Tokens tab says how to add tokens while it has none',
        (await js(`document.querySelector('[role="tabpanel"]').textContent.includes('No tokens yet')`)) ===
          true,
      );
      const greyPicture = makePng(800, 600).toString('base64');
      await js(`(() => {
        const bytes = Uint8Array.from(atob('${greyPicture}'), (c) => c.charCodeAt(0));
        const files = new DataTransfer();
        files.items.add(new File([bytes], 'Grey token.png', { type: 'image/png' }));
        const input = document.querySelector('input[aria-label="Token pictures"]');
        input.files = files.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      const pictures = () => readIndex().tokens ?? [];
      check(
        'a picture added is kept shrunk to 512 pixels across, named after its file',
        (await waitFor(() => pictures().length === 1)) &&
          pictures()[0].name === 'Grey token' &&
          pictures()[0].width === 512 &&
          pictures()[0].height === 384,
        JSON.stringify(pictures()),
      );
      const placePicture = () =>
        js(
          `document.querySelector('button[aria-label="Grey token"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`,
        );
      await placePicture();
      await waitFor(() => savedTokens().length === 1);
      await placePicture();
      check(
        'a double-click puts a token of it on the map, a second one numbered 2',
        (await waitFor(() => savedTokens().length === 2)) &&
          savedTokens().every((token) => token.tokenId === pictures()[0].id) &&
          JSON.stringify(savedTokens().map((token) => token.name)) === '["Grey token","Grey token 2"]',
        JSON.stringify(savedTokens()),
      );
      check(
        'players see its picture',
        (await waitFor(() =>
          js(
            `[...document.querySelectorAll('[aria-label="Tokens"] [data-token] image')].filter((i) => i.getAttribute('href').startsWith('map-media://t_')).length === 2`,
            player,
          ),
        )) === true,
      );
      // Both went in the middle of the player view, so they share its square
      const pictureBoxes = (scope, target) =>
        js(
          `JSON.stringify([...document.querySelectorAll('${scope} [data-token] image')].map((i) => ['x', 'y', 'width'].map((a) => Number(i.getAttribute(a)))))`,
          target,
        ).then(JSON.parse);
      const sharesSquare = (boxes) =>
        boxes.length === 2 &&
        boxes.every(([, , width]) => near(width, (2 - Math.SQRT2) * cell)) &&
        boxes[1][0] > boxes[0][0] &&
        boxes[1][1] > boxes[0][1];
      check(
        'two tokens on one square share it, each drawn smaller, corner to corner, in both windows',
        (await waitFor(async () => sharesSquare(await pictureBoxes('[aria-label="Tokens"]', player)))) ===
          true && sharesSquare(await pictureBoxes('main', main)),
        JSON.stringify({
          gm: await pictureBoxes('main', main),
          player: await pictureBoxes('[aria-label="Tokens"]', player),
          cell,
        }),
      );
      await click('[aria-label="Selected token"] [aria-label="Rotate"]');
      check(
        'Rotate turns the selected picture an eighth of a turn',
        (await waitFor(() => savedTokens()[1]?.rotation === 45)) === true,
      );
      // Delete in the library removes the picture selected there, not the token selected on the map
      await js(`(() => {
        const card = document.querySelector('button[aria-label="Grey token"]');
        card.click();
        card.focus();
        card.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));
      })()`);
      await sleep(300);
      check(
        'Delete in the library asks before removing the selected token picture',
        (await js(
          `!!document.querySelector('[role="dialog"]')?.textContent.includes('Remove “Grey token”')`,
        )) === true && savedTokens().length === 2,
      );
      await js(
        `[...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === 'Remove').click()`,
      );
      check(
        'a picture removed from the library leaves its tokens on the map, as plain tokens with its name',
        (await waitFor(() => pictures().length === 0)) &&
          savedTokens().length === 2 &&
          (await waitFor(() =>
            js(
              `document.querySelectorAll('[aria-label="Tokens"] [data-token] image').length === 0 && document.querySelectorAll('[aria-label="Tokens"] [data-token]').length === 2`,
              player,
            ),
          )) === true,
      );
      // Cleared again, with the tool hidden, for the steps after this
      while (savedTokens().length > 0) {
        const count = savedTokens().length;
        const at = toScreen(savedTokens()[count - 1]);
        mouse('mouseDown', at.x, at.y, 'right');
        mouse('mouseUp', at.x, at.y, 'right');
        await waitFor(() => savedTokens().length < count);
      }
      await js(
        `[...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent.startsWith('Maps')).click()`,
      );
      await openSettings();
      await settingsCheck('Tokens');
      await waitFor(() => JSON.stringify(readIndex().settings.hiddenTools) === '["tokens"]');
      await closeSettings();
      check(
        'hidden in Settings, the Tokens tool and tab go, back to the View tool',
        !(await railHas('Tokens')) && !(await tabHas('Tokens')) && (await currentTool()) === 'View',
      );
      await press('t');
      await sleep(200);
      check('T does nothing while the Tokens tool is hidden', (await currentTool()) === 'View');
      await openSettings();
      await settingsCheck('Tokens');
      await waitFor(() => readIndex().settings.hiddenTools.length === 0);
      await closeSettings();
      check(
        'ticked again, the Tokens tool and tab are back',
        (await railHas('Tokens')) && (await tabHas('Tokens')),
      );
    }

    // The View tool's Show grid button steps through off, the player screen,
    // and the player screen and the GM window
    const playerGridCell = () =>
      js(`document.querySelector('[aria-label="Grid"] pattern')?.getAttribute('width') ?? null`, player);
    const gmGrid = () => js(`!!document.querySelector('main [data-layer="grid"]')`);
    const showGridMode = () =>
      js(
        `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Show grid')?.getAttribute('aria-label') ?? null`,
      );
    check(
      'the View tool offers Show grid, off at first',
      (await showGridMode()) === 'Show grid: off' && !(await gmGrid()),
    );
    await clickText('Show grid');
    check(
      'Show grid draws the map’s grid on the player screen',
      (await waitFor(async () => (await playerGridCell()) !== null)) &&
        (await waitFor(() => readIndex().settings.showGrid === 'players')) &&
        (await showGridMode()) === 'Show grid: on the player screen' &&
        !(await gmGrid()),
      String(await playerGridCell()),
    );
    await clickText('Show grid');
    check(
      'a second click draws it in the GM window too',
      (await waitFor(() => readIndex().settings.showGrid === 'both')) &&
        (await waitFor(gmGrid)) &&
        (await playerGridCell()) !== null &&
        (await showGridMode()) === 'Show grid: on the player screen and here',
    );
    await clickText('Show grid');
    check(
      'and a third takes it away from both',
      (await waitFor(async () => (await playerGridCell()) === null)) &&
        (await waitFor(() => readIndex().settings.showGrid === 'off')) &&
        !(await gmGrid()),
      String(await playerGridCell()),
    );

    // The Grid tool (G): Show grid, and how the grid looks in both windows
    const gridLook = (target) =>
      js(
        `(() => {
          const svg = document.querySelector(${JSON.stringify(target ? '[aria-label="Grid"]' : 'main [data-layer="grid"]')});
          const path = svg?.querySelector('pattern path');
          return path ? { stroke: path.getAttribute('stroke'), width: Number(path.getAttribute('stroke-width')), blend: svg.style.mixBlendMode } : null;
        })()`,
        target,
      );
    const toolNow = () =>
      js(`document.querySelector('[aria-label="Tool"] button[aria-pressed="true"]')?.textContent.trim()`);
    await press('g');
    await sleep(200);
    check(
      'G picks the Grid tool, which shows the grid in the GM window even with Show grid off',
      (await toolNow()) === 'Grid' && (await waitFor(gmGrid)) && (await playerGridCell()) === null,
      String(await toolNow()),
    );
    await clickText('Show grid');
    await waitFor(async () => (await playerGridCell()) !== null);
    const thinLook = await gridLook(player);
    check(
      'its Show grid shows players the grid: thin white lines at 35 % until changed',
      thinLook?.stroke === 'rgb(255 255 255 / 0.35)' &&
        !thinLook.blend &&
        (await gridLook())?.stroke === 'rgb(255 255 255 / 0.35)' &&
        (await gridLook())?.width === 1,
      JSON.stringify(thinLook),
    );
    await click('[aria-label="Grid colour"] [aria-label="Invert"]');
    await click('[aria-label="Grid line width"] [aria-label="3 px"]');
    await js(`(() => {
      const input = document.querySelector('input[aria-label="Grid opacity"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '60');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    check(
      'the colour, width and opacity it sets are saved',
      await waitFor(() => {
        const { gridColor, gridWidth, gridOpacity } = readIndex().settings;
        return gridColor === 'invert' && gridWidth === 3 && gridOpacity === 0.6;
      }),
      JSON.stringify(readIndex().settings),
    );
    const invertLook = await gridLook(player);
    check(
      'and players see them: Invert blends white lines, three times as wide at the same zoom',
      (await waitFor(async () => (await gridLook(player))?.blend === 'difference')) &&
        (await gridLook(player)).stroke === 'rgb(255 255 255 / 0.6)' &&
        Math.abs((await gridLook(player)).width - 3 * thinLook.width) < 1e-6,
      JSON.stringify(invertLook),
    );
    check(
      'and so does the GM window',
      JSON.stringify(await gridLook()) ===
        JSON.stringify({ stroke: 'rgb(255 255 255 / 0.6)', width: 3, blend: 'difference' }),
      JSON.stringify(await gridLook()),
    );
    // Held, the player screen keeps its map, but settings and what covers the map still reach it
    const holdPressed = () =>
      js(
        `[...document.querySelectorAll('[aria-label="Player screen"] button')].find((b) => b.textContent.includes('Hold')).getAttribute('aria-pressed') === 'true'`,
      );
    await press('h');
    await waitFor(holdPressed);
    await click('[aria-label="Grid colour"] [aria-label="Black"]');
    check(
      'Black draws black lines, without blending, on a held player screen too',
      await waitFor(async () => {
        const look = await gridLook(player);
        return look?.stroke === 'rgb(0 0 0 / 0.6)' && !look.blend;
      }),
      JSON.stringify(await gridLook(player)),
    );
    await press('b');
    check(
      'and Blackout still covers a held player screen',
      (await waitFor(() => js(`!!document.querySelector('[aria-label="Blackout"]')`, player))) === true,
    );
    await press('b');
    await waitFor(() => js(`!document.querySelector('[aria-label="Blackout"]')`, player));
    await press('h');
    await waitFor(async () => !(await holdPressed()));
    // Back as it was, and out of the tool: the grid leaves the GM window
    await click('[aria-label="Grid colour"] [aria-label="White"]');
    await click('[aria-label="Grid line width"] [aria-label="1 px"]');
    await js(`(() => {
      const input = document.querySelector('input[aria-label="Grid opacity"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '35');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await clickText('Show grid');
    await clickText('Show grid');
    await waitFor(() => {
      const { gridColor, gridWidth, gridOpacity, showGrid } = readIndex().settings;
      return gridColor === 'white' && gridWidth === 1 && gridOpacity === 0.35 && showGrid === 'off';
    });
    await press('v');
    await sleep(200);
    check(
      'leaving the Grid tool with Show grid off takes the grid away again',
      (await waitFor(async () => !(await gmGrid()))) && (await playerGridCell()) === null,
    );

    // The Measure tool: a drag shows the distance in feet. Movement counts
    // diagonals 5/10 until the settings menu says otherwise, and players only
    // see the ruler when it is shown to them
    await press('m');
    await sleep(200);
    const pressedMeasure = () =>
      js(`document.querySelector('[aria-label="Measure"] [aria-pressed="true"]')?.textContent.trim()`);
    check('M picks the Measure tool, measuring movement', (await pressedMeasure()) === 'Movement');
    const mapBox = await js(`(() => { const r = document.querySelector('main img').getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
    const { cell: measureCell, feetPerCell, offsetX, offsetY } = alpha().grid;
    const squarePx = (measureCell * mapBox.w) / 800;
    // From the middle of a square near the centre: the image centre itself can
    // fall on a square's edge, where rounding picks either side
    const middleOf = (centre, offset) =>
      offset + (Math.floor((centre - offset) / measureCell) + 0.5) * measureCell;
    const measureFrom = {
      x: mapBox.x + (middleOf(400, offsetX) * mapBox.w) / 800,
      y: mapBox.y + (middleOf((mapBox.h * 400) / mapBox.w, offsetY) * mapBox.w) / 800,
    };
    const playerRuler = () =>
      js(
        `document.querySelector('[aria-label="Ruler"] output[aria-label="Distance"]')?.textContent ?? null`,
        player,
      );
    await drag(measureFrom, 3 * squarePx, 3 * squarePx);
    await sleep(300);
    const distance = () => js(`document.querySelector('output[aria-label="Distance"]')?.textContent`);
    check(
      'three squares diagonally count 5, 10, 5',
      (await distance()) === `${4 * feetPerCell} ft`,
      `${await distance()}, ${squarePx.toFixed(1)} px squares`,
    );
    check('players don’t see the ruler unless it is shown to them', (await playerRuler()) === null);
    await openSettings();
    check(
      'Ctrl+, opens the Settings dialog',
      (await js(`document.querySelector('[role="dialog"] h2')?.textContent`)) === 'Settings',
    );
    await clickText('Every square');
    await sleep(600);
    check(
      'Settings makes every square count the same: 15 ft',
      (await distance()) === `${3 * feetPerCell} ft`,
    );
    check('that is saved', (await waitFor(() => readIndex().settings.diagonalRule === 'uniform')) === true);
    // Whether new maps start fully fogged; the main process applies it as a map is added
    check(
      'Cover new maps in fog is off until Settings says otherwise',
      readIndex().settings.fogNewMaps !== true,
    );
    await settingsCheck('Cover new maps in fog');
    check(
      'Settings has new maps start fully fogged',
      await waitFor(() => readIndex().settings.fogNewMaps === true),
    );
    await settingsCheck('Cover new maps in fog');
    check('and turns it off again', await waitFor(() => readIndex().settings.fogNewMaps === false));
    // The opacity sliders: a drag shows at once and is saved when let go
    const effectsOpacityIn = (target) =>
      js(
        `[...document.querySelectorAll('canvas')].find((c) => c.style.opacity)?.style.opacity ?? null`,
        target,
      );
    const moveSlider = (label, value, letGo) =>
      js(`(() => {
        const input = document.querySelector('[role="dialog"] input[aria-label="${label}"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '${value}');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        ${letGo ? "input.dispatchEvent(new Event('change', { bubbles: true }));" : ''}
      })()`);
    check(
      'painted effects start at 35 % in both windows',
      (await effectsOpacityIn()) === '0.35' && (await effectsOpacityIn(player)) === '0.35',
      `${await effectsOpacityIn()}, ${await effectsOpacityIn(player)}`,
    );
    await moveSlider('Painted effects', 70, false);
    check(
      'dragging the Painted effects slider changes them on both screens',
      (await waitFor(async () => (await effectsOpacityIn(player)) === '0.7')) &&
        (await effectsOpacityIn()) === '0.7',
      `${await effectsOpacityIn()}, ${await effectsOpacityIn(player)}`,
    );
    // A pause, not a wait: the check is that nothing is saved yet
    await sleep(300);
    check('but saves nothing until it is let go', readIndex().settings.effectOpacity !== 0.7);
    await moveSlider('Painted effects', 70, true);
    check('letting go saves it', await waitFor(() => readIndex().settings.effectOpacity === 0.7));
    check(
      'and Settings shows the new value',
      (await js(`document.querySelector('[role="dialog"]').textContent.includes('70 %')`)) === true,
    );
    await moveSlider('Painted effects', 35, true);
    await waitFor(() => readIndex().settings.effectOpacity === 0.35);
    await closeSettings();
    await clickText('Show players');
    check(
      'Show players puts the ruler on the player screen',
      (await waitFor(async () => (await playerRuler()) === `${3 * feetPerCell} ft`)) === true,
      String(await playerRuler()),
    );
    await drag(measureFrom, 2 * squarePx, 0);
    check(
      'it follows a new measurement',
      (await waitFor(async () => (await playerRuler()) === `${2 * feetPerCell} ft`)) === true,
      String(await playerRuler()),
    );
    check('and is saved, so it stays on after a restart', readIndex().settings.showRulerToPlayers === true);
    // Clicks build a path round a corner: three squares right, then three
    // down. From two squares above the middle, so it stays on the map however
    // large its squares came out where the window is small
    const pathFrom = { x: measureFrom.x, y: measureFrom.y - 2 * squarePx };
    const corner = { x: pathFrom.x + 3 * squarePx, y: pathFrom.y };
    const end = { x: corner.x, y: corner.y + 3 * squarePx };
    for (const at of [pathFrom, corner, end]) {
      mouse('mouseDown', at.x, at.y);
      mouse('mouseUp', at.x, at.y);
      await sleep(150);
    }
    check(
      'clicks measure a path round a corner: 6 squares',
      (await distance()) === `${6 * feetPerCell} ft`,
      String(await distance()),
    );
    await press('Enter');
    main.webContents.sendInputEvent({
      type: 'mouseMove',
      x: Math.round(pathFrom.x),
      y: Math.round(end.y),
    });
    await sleep(300);
    check(
      'Enter finishes it: the mouse no longer moves its end',
      (await distance()) === `${6 * feetPerCell} ft`,
      String(await distance()),
    );
    check('and Enter didn’t load another map', readIndex().settings.currentMapId === 'm_alpha');
    check(
      'players see the path',
      (await waitFor(async () => (await playerRuler()) === `${6 * feetPerCell} ft`)) === true,
      String(await playerRuler()),
    );
    await press('Escape');
    await sleep(200);
    check('Esc clears it', (await distance()) === undefined);
    // Right-click takes back the last point of a path
    for (const at of [pathFrom, corner, end]) {
      mouse('mouseDown', at.x, at.y);
      mouse('mouseUp', at.x, at.y);
      await sleep(150);
    }
    mouse('mouseDown', end.x, end.y, 'right');
    mouse('mouseUp', end.x, end.y, 'right');
    // The leg to the mouse now ends one square further on, off the taken-back point
    main.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(corner.x), y: Math.round(corner.y) });
    await sleep(300);
    check(
      'right-click takes back the last point',
      (await distance()) === `${3 * feetPerCell} ft`,
      String(await distance()),
    );
    await press('Backspace');
    await sleep(300);
    check('Backspace clears it', (await distance()) === undefined);
    // A new drag for the checks below
    await drag(measureFrom, 2 * squarePx, 0);
    await sleep(200);
    await press('v');
    await sleep(200);
    check('leaving the tool clears the ruler', (await distance()) === undefined);
    check('on the player screen too', (await waitFor(async () => (await playerRuler()) === null)) === true);
    await press('v');

    // A slider used last leaves the shortcuts working; a list or number field
    // gives them back once the map is pressed
    {
      const blackedOut = () => js(`!!document.querySelector('[aria-label="Blackout"]')`, player);
      await press('f');
      await sleep(200);
      await js(`document.querySelector('input[type="range"]').focus()`);
      await pressFocused('b');
      check('B works after a slider was used', (await waitFor(blackedOut)) === true);
      await pressFocused('b');
      await waitFor(async () => !(await blackedOut()));
      await js(`document.querySelector('[aria-label="Zoom percentage"]').focus()`);
      await pressFocused('b');
      await sleep(300);
      check('B typed in a number field is left to the field', (await blackedOut()) === false);
      const mapMiddle = await centerOf('canvas[aria-label="Fog of war"]');
      mouse('mouseDown', mapMiddle.x, mapMiddle.y);
      mouse('mouseUp', mapMiddle.x, mapMiddle.y);
      check(
        'a press on the map takes the keys back from the field',
        (await waitFor(() => js('document.activeElement === document.body'))) === true,
      );
      await press('z', { ctrlKey: true });
      await sleep(600);
      await press('v');
    }

    // A held B turns the blackout on once: repeats would flicker it
    await press('b');
    for (let i = 0; i < 3; i++) await press('b', { repeat: true });
    await sleep(400);
    check(
      'a held B turns the blackout on once',
      (await js(`!!document.querySelector('[aria-label="Blackout"]')`, player)) === true,
    );
    await press('b');
    await waitFor(async () => !(await js(`!!document.querySelector('[aria-label="Blackout"]')`, player)));

    // Blackout reaches the player screen
    await press('b');
    check(
      'blackout covers the player screen',
      (await waitFor(() => js(`!!document.querySelector('[aria-label="Blackout"]')`, player))) === true,
    );
    check(
      'and Live turns red',
      (await waitFor(async () => (await liveMark()).live?.includes('text-crimson-bright'))) === true,
    );
    // With a rule hint on a dark band, in the middle of the blackout, turned
    // like portrait maps and handouts (Rotate left, the default)
    const ruleHint = () =>
      js(
        `(() => { const el = document.querySelector('[aria-label="Rule hint"]'); if (!el) return null;
          const r = el.getBoundingClientRect();
          return { text: el.textContent, transform: el.parentElement.style.transform,
            background: getComputedStyle(el).backgroundColor,
            left: r.left, right: r.right, top: r.top, bottom: r.bottom,
            width: innerWidth, height: innerHeight }; })()`,
        player,
      );
    // Its middle is the screen's, and it reads across (wide) or up and down (tall)
    const centred = (hint, sideways) =>
      Math.abs((hint.left + hint.right) / 2 - hint.width / 2) < hint.width * 0.05 &&
      Math.abs((hint.top + hint.bottom) / 2 - hint.height / 2) < hint.height * 0.05 &&
      hint.bottom - hint.top > hint.right - hint.left === sideways;
    const blackoutHint = await waitFor(ruleHint);
    check(
      'the blackout shows a rule hint on a dark band in the middle, turned left',
      !!blackoutHint?.text &&
        blackoutHint.transform.includes('rotate(270deg)') &&
        centred(blackoutHint, true) &&
        // Black, partly see-through (Chromium gives Tailwind's colours as oklab)
        /^(rgba\(0, 0, 0, |oklab\(0 0 0 \/ )0\.[1-9]/.test(blackoutHint.background),
      JSON.stringify(blackoutHint),
    );
    // Turning the map leaves it as it is
    await click('[aria-label="Options for Alpha"]');
    await sleep(200);
    await clickText('Rotate right');
    await waitFor(() => readIndex().maps.find((m) => m.id === 'm_alpha').rotation === 90);
    await sleep(400);
    check(
      'turning the map doesn’t turn it',
      (await ruleHint())?.transform.includes('rotate(270deg)') === true,
      (await ruleHint())?.transform,
    );
    await click('[aria-label="Options for Alpha"]');
    await sleep(200);
    await clickText('Rotate left');
    await waitFor(() => readIndex().maps.find((m) => m.id === 'm_alpha').rotation === 0);
    // The portrait setting does
    await openSettings();
    await clickText('Don’t rotate');
    const uprightHint = await waitFor(async () => {
      const hint = await ruleHint();
      return hint?.transform.includes('rotate(0deg)') && hint;
    });
    check(
      'with Don’t rotate it reads across, still in the middle',
      !!uprightHint && centred(uprightHint, false),
      JSON.stringify(uprightHint),
    );
    await clickText('Rotate right');
    const rightHint = await waitFor(async () => {
      const hint = await ruleHint();
      return hint?.transform.includes('rotate(90deg)') && hint;
    });
    check(
      'and with Rotate right it is turned right',
      !!rightHint && centred(rightHint, true),
      JSON.stringify(rightHint),
    );
    // The kill screen turns with the setting too (Ctrl+K waits for the dialog to close)
    const killScreen = () =>
      js(
        `(() => { const el = document.querySelector('[aria-label="Kill screen"]');
          return el && { text: el.textContent, transform: el.firstElementChild.style.transform }; })()`,
        player,
      );
    await closeSettings();
    await press('k', { ctrlKey: true });
    const rightKill = await waitFor(async () => {
      const kill = await killScreen();
      return kill?.transform.includes('rotate(90deg)') && kill;
    });
    check('so is the kill screen', !!rightKill, JSON.stringify(await killScreen()));
    await press('k', { ctrlKey: true });
    await waitFor(async () => (await killScreen()) === null);
    await openSettings();
    await clickText('Rotate left');
    await waitFor(() => readIndex().settings.portraitRotation === 270);
    await closeSettings();
    await waitFor(async () => (await ruleHint())?.transform.includes('rotate(270deg)'));
    // The main process lets only a known hint through, turned a known way, and
    // only over the blackout or slideshow
    const shownHint = (await ruleHint())?.text;
    const forged = [
      [
        'a hint that isn’t one of the rule hints never reaches the player screen',
        { hint: { text: '<b>Not a rule</b>', rotation: 270 } },
      ],
      ['nor one turned some other way', { hint: { text: shownHint, rotation: 45 } }],
      ['nor a bare string', { hint: shownHint }],
    ];
    for (const [name, change] of forged) {
      ipcMain.emit('player:state', {}, { ...lastPlayerState, ...change });
      check(
        name,
        (await waitFor(async () => (await ruleHint()) === null)) === true &&
          (await js(`!!document.querySelector('[aria-label="Blackout"]')`, player)) === true,
      );
      // The GM window's own state again
      ipcMain.emit('player:state', {}, { ...lastPlayerState, hint: { text: shownHint, rotation: 270 } });
      await waitFor(ruleHint);
    }
    ipcMain.emit('player:state', {}, { ...lastPlayerState, blackout: false });
    check(
      'nor one with nothing covering the map',
      (await waitFor(() => js(`!document.querySelector('[aria-label="Blackout"]')`, player))) === true &&
        (await ruleHint()) === null,
    );
    // Show rule hints in Settings turns them off and on again (the GM window sends its state anew)
    await openSettings();
    await settingsCheck('Show rule hints');
    check(
      'Show rule hints is a setting, and turned off the blackout shows none',
      (await waitFor(() => readIndex().settings.showRuleHints === false)) === true &&
        (await waitFor(() => js(`!!document.querySelector('[aria-label="Blackout"]')`, player))) === true &&
        (await ruleHint()) === null,
    );
    await settingsCheck('Show rule hints');
    check(
      'turned on again, the hint is back',
      (await waitFor(() => readIndex().settings.showRuleHints === true)) === true &&
        (await waitFor(async () => (await ruleHint())?.text === shownHint)) === true,
    );
    await closeSettings();
    // The hint changes on a timer during the blackout, so the one last seen
    const lastSeenHint = (await ruleHint())?.text;
    await press('b');
    check(
      'blackout can be lifted',
      (await waitFor(
        async () =>
          (await js(`!document.querySelector('[aria-label="Blackout"]')`, player)) &&
          (await ruleHint()) === null,
      )) === true,
    );
    await press('b');
    const nextBlackoutHint = await waitFor(ruleHint);
    check(
      'the next blackout has another hint',
      !!nextBlackoutHint?.text && nextBlackoutHint.text !== lastSeenHint,
      JSON.stringify({ next: nextBlackoutHint?.text, lastSeen: lastSeenHint }),
    );
    await press('b');
    await waitFor(() => js(`!document.querySelector('[aria-label="Blackout"]')`, player));

    // Ctrl+K shows the kill screen with a random phrase, turned like a portrait handout
    await press('k', { ctrlKey: true });
    const shownKill = await waitFor(killScreen);
    check(
      'Ctrl+K shows the kill screen to players',
      ['How do you want to do this?', 'FINISH IT!'].includes(shownKill?.text) &&
        shownKill.transform.includes('rotate(270deg)'),
      JSON.stringify(shownKill),
    );
    check(
      'and the GM window says so',
      (await js(`document.body.textContent.includes('Players see the kill screen')`)) === true,
    );
    await press('k', { ctrlKey: true });
    check('Ctrl+K hides it again', (await waitFor(async () => (await killScreen()) === null)) === true);
    await press('k', { ctrlKey: true });
    const nextKill = await waitFor(killScreen);
    check('the next one says something else', nextKill && nextKill.text !== shownKill?.text, nextKill?.text);
    await press('k', { ctrlKey: true });
    await waitFor(async () => (await killScreen()) === null);

    // Your own text (Ctrl+Shift+K, or Text): a line typed and shown in white,
    // kept in the list, marked a kill line to show in red, hidden with Ctrl+K
    {
      const ownText = () =>
        js(
          `(() => { const el = document.querySelector('[aria-label="Your text"], [aria-label="Kill screen"]');
            const p = el?.querySelector('p');
            return p ? { kill: el.getAttribute('aria-label') === 'Kill screen', text: p.textContent,
              color: getComputedStyle(p).color, transform: el.firstElementChild.style.transform } : null; })()`,
          player,
        );
      const panel = '[role="dialog"][aria-label="Your text"]';
      const panelOpen = () => js(`!!document.querySelector('${panel}')`);
      const typeLine = (text) =>
        js(`(() => {
          const input = document.querySelector('${panel} input');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(text)});
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
      const panelButton = (selector) => js(`document.querySelector('${panel} ${selector}').click()`);
      const panelText = (text) =>
        js(
          `[...document.querySelectorAll('${panel} button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)}).click()`,
        );
      await press('B', { ctrlKey: true, shiftKey: true });
      await sleep(100);
      await press('K', { ctrlKey: true, shiftKey: true });
      check(
        'Ctrl+Shift+K opens Text, ready to type a line, with the interface back if it was hidden',
        (await waitFor(
          async () =>
            (await panelOpen()) &&
            (await js(`document.activeElement?.getAttribute('aria-label') === 'Type a line'`)),
        )) === true,
      );
      await typeLine('  Chapter 3:   The Sunken Keep ');
      await js(
        `document.querySelector('${panel} input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`,
      );
      const titleCard = await waitFor(async () => {
        const shown = await ownText();
        return shown?.text && shown;
      });
      check(
        'Enter shows players the line, tidied, in white, turned like a portrait handout',
        titleCard?.kill === false &&
          titleCard.text === 'Chapter 3: The Sunken Keep' &&
          titleCard.color === 'rgb(242, 239, 232)' &&
          titleCard.transform.includes('rotate(270deg)'),
        JSON.stringify(titleCard),
      );
      check(
        'and closes Text, while the GM window says what players see',
        !(await panelOpen()) &&
          (await js(
            `document.body.textContent.includes('Players see your text “Chapter 3: The Sunken Keep”')`,
          )),
      );
      await press('k', { ctrlKey: true });
      check('Ctrl+K hides it', (await waitFor(async () => (await ownText()) === null)) === true);
      // Kept in the list, ready for later; the typed line is still in the box
      await click('[aria-label="Player screen"] button[aria-haspopup="dialog"][title^="Text"]');
      await waitFor(panelOpen);
      await panelText('Keep');
      check(
        'Keep puts the line in the list, saved',
        (await waitFor(
          () =>
            JSON.stringify(readIndex().settings.screenTexts) ===
            '[{"text":"Chapter 3: The Sunken Keep","kill":false}]',
        )) === true && (await js(`document.querySelector('${panel} input').value`)) === '',
        JSON.stringify(readIndex().settings.screenTexts),
      );
      await panelButton('button[aria-label="Kill line: Chapter 3: The Sunken Keep"]');
      check(
        'the skull makes it a kill line',
        (await waitFor(() => readIndex().settings.screenTexts[0]?.kill === true)) === true,
      );
      await panelText('Chapter 3: The Sunken Keep');
      const killLine = await waitFor(async () => {
        const shown = await ownText();
        return shown?.kill && shown;
      });
      check(
        'a click on a kept kill line shows it in the kill screen’s red',
        killLine?.text === 'Chapter 3: The Sunken Keep' && killLine.color !== titleCard?.color,
        JSON.stringify(killLine),
      );
      await click('[aria-label="Player screen"] button[aria-haspopup="dialog"][title^="Text"]');
      await waitFor(panelOpen);
      await panelText('Chapter 3: The Sunken Keep');
      check(
        'and another click hides it, leaving Text open',
        (await waitFor(async () => (await ownText()) === null)) === true && (await panelOpen()),
      );
      await press('Escape');
      await waitFor(async () => !(await panelOpen()));
      await press('K', { ctrlKey: true, shiftKey: true });
      check(
        'with a line kept, Text still opens ready to type',
        (await waitFor(() => js(`document.activeElement?.getAttribute('aria-label') === 'Type a line'`))) ===
          true,
      );
      await panelButton('button[aria-label="Remove Chapter 3: The Sunken Keep"]');
      check(
        'and × takes it out of the list',
        (await waitFor(() => readIndex().settings.screenTexts.length === 0)) === true,
      );
      await press('Escape');
      await waitFor(async () => !(await panelOpen()));
    }

    // The slideshow: pictures from the slideshow folder in place of the map,
    // while the GM gets the next map ready
    const gmText = (text) => js(`document.body.textContent.includes(${JSON.stringify(text)})`);
    await press('B', { shiftKey: true });
    check(
      'with no pictures in the slideshow folder, Shift+B says so',
      (await waitFor(() => gmText('There are no pictures in the slideshow folder “slideshow”'))) === true &&
        (await js(`!document.querySelector('[aria-label="Slideshow"]')`, player)) === true,
    );
    // The approved plain grey images, one taller than wide
    const slideshowDir = path.join(libraryDir, 'slideshow');
    fs.writeFileSync(path.join(slideshowDir, '1 tall.png'), makePng(300, 600));
    fs.writeFileSync(path.join(slideshowDir, '2 wide.png'), makePng(800, 600));
    // Picture `index` of the listing shown (Chromium adds a slash after the host)
    const isPicture = (slide, index) => new RegExp(`^map-media://s_[a-z0-9]+_${index}/?$`).test(slide.src);
    const slides = () =>
      js(
        `[...document.querySelectorAll('[aria-label="Slideshow"] img')].map((img) => ({
          src: img.src, loaded: img.complete && img.naturalWidth > 0,
          shown: !img.classList.contains('invisible'), transform: img.style.transform }))`,
        player,
      );
    await press('b');
    await press('B', { shiftKey: true });
    const firstSlide = await waitFor(async () => {
      const shown = await slides();
      return shown.length === 1 && shown[0].loaded && shown[0].shown && shown;
    });
    check(
      'Shift+B shows the first picture, turned like a portrait handout',
      !!firstSlide && isPicture(firstSlide[0], 0) && firstSlide[0].transform.includes('rotate(270deg)'),
      JSON.stringify(firstSlide),
    );
    check(
      'it replaces a blackout',
      (await js(`!document.querySelector('[aria-label="Blackout"]')`, player)) === true,
    );
    check(
      'and the GM window says so, in Blackout’s red',
      (await gmText('Players see the slideshow: 2 pictures from “slideshow”')) &&
        (await liveMark()).live?.includes('text-crimson-bright') === true,
    );
    // Along the edge here, out of the picture's way: with Rotate left, the right edge
    const atRightEdge = (hint) =>
      !!hint?.text &&
      hint.transform.includes('rotate(270deg)') &&
      hint.left > hint.width * 0.75 &&
      hint.right <= hint.width;
    const slideHint = await waitFor(async () => {
      const hint = await ruleHint();
      return atRightEdge(hint) && hint;
    });
    const firstSlideHint = slideHint?.text;
    check(
      'the slideshow shows a rule hint too, along the right edge',
      !!slideHint,
      JSON.stringify(await ruleHint()),
    );
    // Getting the next map ready: players keep seeing the slideshow
    const playerMap = async () =>
      (await js(`document.querySelector('img[src^="map-media://m_"]')?.src ?? ''`, player)).replace(
        /\/$/,
        '',
      );
    await loadMap('Beta');
    check(
      'a map loaded during the slideshow goes to the player screen beneath it',
      (await waitFor(async () => (await playerMap()) === 'map-media://m_beta')) === true &&
        (await js(`!!document.querySelector('[aria-label="Slideshow"]')`, player)) === true,
    );
    // The shortest picture time, to see it change. The player screen's first
    // 10 s timer is let through at once, and the delay it asked for is kept
    await js(
      `(() => {
        const real = window.setTimeout;
        window.__pictureTime = null;
        window.setTimeout = function (fn, ms, ...rest) {
          if (ms === 10000) {
            window.setTimeout = real;
            window.__pictureTime = ms;
            return real.call(window, fn, 50, ...rest);
          }
          return real.call(window, fn, ms, ...rest);
        };
      })()`,
      player,
    );
    await openSettings();
    await clickText('10 seconds');
    check(
      'the picture time is a setting',
      (await waitFor(() => readIndex().settings.slideshowSeconds === 10)) === true,
    );
    await closeSettings();
    const nextSlide = await waitFor(async () => {
      const shown = await slides();
      return shown.some((slide) => isPicture(slide, 1) && slide.loaded && slide.shown) && shown;
    }, 15000);
    check(
      'the next picture comes after the picture time, not turned',
      !!nextSlide &&
        nextSlide.find((slide) => isPicture(slide, 1)).transform.includes('rotate(0deg)') &&
        (await js('window.__pictureTime', player)) === 10000,
      JSON.stringify({ nextSlide, pictureTime: await js('window.__pictureTime', player) }),
    );
    check(
      'and the one before is let go once it has faded in',
      (await waitFor(async () => (await slides()).length === 1)) === true,
    );
    const nextSlideHint = await waitFor(async () => {
      const text = (await ruleHint())?.text;
      return text && text !== firstSlideHint && text;
    });
    check(
      'the next picture brings another rule hint',
      !!nextSlideHint,
      `${firstSlideHint} → ${nextSlideHint}`,
    );
    // The main process lets through only the folder's latest listing, with a
    // known picture time and turn; and tells the GM window of a picture shown
    // only for the slideshow on screen
    {
      const realState = lastPlayerState;
      const shownSlideshow = (change) =>
        relayedTo(player, 'player:state', {
          ...realState,
          slideshow: { ...realState.slideshow, ...change },
        })[0]?.[0]?.slideshow;
      const kept = shownSlideshow({});
      check(
        'the slideshow players see is checked: its listing, picture count, time and turn',
        !!kept &&
          kept.listing === realState.slideshow.listing &&
          shownSlideshow({ listing: 'zzzz' }) === null &&
          shownSlideshow({ count: realState.slideshow.count + 1 }) === null &&
          shownSlideshow({ seconds: 15 }) === null &&
          shownSlideshow({ portraitRotation: 180 }) === null,
        JSON.stringify(realState.slideshow),
      );
      relayedTo(player, 'player:state', realState);
      check(
        'a picture shown is passed on to the GM window only for the slideshow on screen',
        relayedTo(main, 'slideshow:pictureShown', realState.slideshow.listing).length === 1 &&
          relayedTo(main, 'slideshow:pictureShown', 'zzzz').length === 0 &&
          relayedTo(main, 'slideshow:pictureShown', realState.slideshow.listing.toUpperCase()).length === 0,
      );
    }
    // A folder the GM chooses takes over at once while the slideshow is on
    const chosenSlides = path.join(userData, 'Chosen');
    fs.mkdirSync(chosenSlides, { recursive: true });
    fs.writeFileSync(path.join(chosenSlides, 'grey.png'), makePng(800, 600));
    {
      const showOpenDialog = dialog.showOpenDialog;
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosenSlides] });
      try {
        await openSettings();
        await clickText('Choose folder…');
        check(
          'a slideshow folder chosen in Settings is kept and shown at once',
          (await waitFor(() => readIndex().settings.slideshowFolder === chosenSlides)) === true &&
            (await waitFor(() => gmText('Players see the slideshow: one picture from “Chosen”'))) === true,
        );
        await closeSettings();
      } finally {
        dialog.showOpenDialog = showOpenDialog;
      }
    }
    // The toolbar's player controls say what players see, and with the
    // interface hidden that line stays, with a button to show the map
    check(
      'the player controls say the players see the slideshow',
      (await js(`document.querySelector('[aria-label="Player screen"] [role="status"]')?.textContent`)) ===
        'Players see the slideshow: one picture from “Chosen”',
    );
    await press('B', { ctrlKey: true, shiftKey: true });
    await sleep(200);
    check(
      'with the interface hidden, only that line stays',
      (await js(`!!document.querySelector('[aria-label="What players see"] [role="status"]')`)) === true &&
        (await js(`!document.querySelector('[aria-label="Zoom percentage"]')?.offsetParent`)) === true,
    );
    await clickText('Show the map');
    check(
      'its Show the map ends the slideshow, and players see the map made ready',
      (await waitFor(() => js(`!document.querySelector('[aria-label="Slideshow"]')`, player))) === true &&
        (await playerMap()) === 'map-media://m_beta',
    );
    check(
      'and the line goes once players see the map',
      (await js(`!document.querySelector('[aria-label="What players see"]')`)) === true,
    );
    await press('B', { ctrlKey: true, shiftKey: true });
    await sleep(200);
    await loadMap('Alpha');
    await waitFor(async () => (await zoomText()) === '250');

    // Zoom out to 150% on Alpha, switch to Beta and back
    for (let i = 0; i < 3; i++) await press('-');
    check('zoom steps down to 150%', (await zoomText()) === '150', `${await zoomText()}%`);
    await loadMap('Beta');
    // The zoom shows before the map has loaded, which what follows needs: wait
    // for its image, and for its fog, which is emptied on a switch and sized
    // for the map that comes
    const gmShows = (id) =>
      js(`(() => { const img = document.querySelector('main img');
        const fog = document.querySelector('canvas[aria-label="Fog of war"]');
        return img?.getAttribute('src') === 'map-media://${id}' && img.complete && img.naturalWidth > 0 &&
          fog?.width > 0; })()`);
    await waitFor(() => gmShows('m_beta'));
    check("switching maps applies that map's zoom", (await zoomText()) === '100', `${await zoomText()}%`);
    // True scale: the map's squares come out at the set grid size on the
    // player screen (27 inches diagonal, 1-inch squares here)
    const screen = await js(
      `(() => { const m = document.querySelector('main'); return { w: m.clientWidth, h: m.clientHeight }; })()`,
      player,
    );
    const aspect = screen.w / screen.h;
    const pixelsPerInch = screen.w / ((27 * aspect) / Math.sqrt(aspect * aspect + 1));
    const trueScaleButton = `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'True scale')`;
    check(
      'True scale is ready once the screen size is set',
      (await js(`${trueScaleButton}.disabled`)) === false,
    );
    // Beta has no grid: the note beneath True scale offers to measure it,
    // and true scale follows the save
    await clickText('True scale');
    await sleep(200);
    check(
      'on a map without a grid, the note beneath True scale says so',
      (
        await js(`document.querySelector('[role="dialog"][aria-label="True scale"]')?.textContent ?? ''`)
      ).includes('Set grid'),
    );
    await clickText('Set grid');
    await sleep(300);
    check(
      'its Set grid button starts setting the grid',
      (await js(`!!document.querySelector('[aria-label="Grid calibration"]')`)) === true,
    );
    const betaCentre = await centerOf('canvas[aria-label="Fog of war"]');
    for (const point of [betaCentre, { x: betaCentre.x + 60, y: betaCentre.y + 60 }]) {
      mouse('mouseDown', point.x, point.y);
      mouse('mouseUp', point.x, point.y);
      await sleep(150);
    }
    await clickText('Save grid');
    await waitFor(() => {
      const saved = readIndex().maps.find((m) => m.id === 'm_beta');
      return !!saved.grid && Math.abs(saved.zoom / (pixelsPerInch / saved.grid.cell) - 1) < 1e-6;
    });
    const beta = readIndex().maps.find((m) => m.id === 'm_beta');
    check(
      'and zooms to true scale once the grid is saved',
      !!beta.grid && Math.abs(beta.zoom / (pixelsPerInch / beta.grid.cell) - 1) < 1e-6,
      JSON.stringify({ zoom: beta.zoom, grid: beta.grid }),
    );
    // Beta's wall: a long brush stroke across it reveals only the side it
    // starts on. The stroke's copy of the mask grows as it goes, and what was
    // painted past the wall is put back when it ends.
    {
      await press('f');
      await sleep(100);
      await clickText('Brush');
      await sleep(100);
      const wallFogAt = (fx, fy) =>
        js(`(() => { const c = document.querySelector('canvas[aria-label="Fog of war"]');
          return c.getContext('2d').getImageData(Math.round(c.width * ${fx}), Math.round(c.height * ${fy}), 1, 1).data[3]; })()`);
      const rect =
        await js(`(() => { const r = document.querySelector('canvas[aria-label="Fog of war"]').getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
      const point = (fx, fy) => ({ x: rect.x + rect.w * fx, y: rect.y + rect.h * fy });
      const foggedFirst = (await wallFogAt(0.3, 0.5)) > 0 && (await wallFogAt(0.7, 0.5)) > 0;
      const start = point(0.15, 0.5);
      mouse('mouseDown', start.x, start.y);
      for (let i = 1; i <= 30; i++) {
        const next = point(0.15 + (0.75 * i) / 30, 0.5 + (i % 2 ? 0.02 : -0.02));
        mouse('mouseMove', next.x, next.y);
        await sleep(10);
      }
      const end = point(0.9, 0.5);
      mouse('mouseUp', end.x, end.y);
      const revealed = await waitFor(async () => (await wallFogAt(0.3, 0.5)) === 0);
      const results = {
        foggedFirst,
        revealed,
        pastWall: await wallFogAt(0.7, 0.5),
        aboveStroke: await wallFogAt(0.3, 0.1),
      };
      check(
        'on a map with walls, a brush stroke across a wall reveals only the side it starts on',
        foggedFirst && revealed === true && results.pastWall > 0 && results.aboveStroke > 0,
        JSON.stringify(results),
      );
      check(
        'its walls in daylight give players no light map',
        (await waitFor(
          async () =>
            (await js(`document.querySelector('main img')?.getAttribute('src')`, player)) ===
            'map-media://m_beta',
        )) === true &&
          (await js(`!document.querySelector('canvas[aria-label="Lighting"]')`, player)) === true,
      );
      await press('z', { ctrlKey: true });
      await sleep(300);
      await press('Escape');
      await sleep(100);
    }
    await loadMap('Alpha');
    await waitFor(() => gmShows('m_alpha'));
    check('switching back restores the latest zoom', (await zoomText()) === '150', `${await zoomText()}%`);
    const diskZoom = readIndex().maps.find((m) => m.id === 'm_alpha').zoom;
    check('the change was flushed to disk on switch', Math.abs(diskZoom - 1.5) < 0.01, String(diskZoom));

    // A map's saved values come back when it is loaded, and stay its own
    // when another map is loaded and saved
    {
      const kept = (id) => {
        const map = readIndex().maps.find((entry) => entry.id === id);
        return JSON.stringify({
          rotation: map.rotation,
          cell: map.grid?.cell ?? null,
          circles: (map.circles ?? []).map((area) => area.id),
          rooms: (map.rooms ?? []).map((room) => room.id),
          markers: (map.markers ?? []).map((marker) => marker.id),
          timeOfDay: map.timeOfDay ?? 'day',
          brightness: map.brightness ?? 1,
        });
      };
      const gammaSaved = JSON.stringify({
        rotation: 90,
        cell: 50,
        circles: ['c1'],
        rooms: ['r1'],
        markers: ['k1'],
        timeOfDay: 'night',
        brightness: 0.6,
      });
      const alphaBefore = kept('m_alpha');
      await loadMap('Gamma');
      await waitFor(() => readIndex().settings.currentMapId === 'm_gamma');
      await waitFor(
        async () =>
          (await js(`document.querySelector('main img')?.getAttribute('src')`, player)) ===
          'map-media://m_gamma',
      );
      await waitFor(playerShowsMap);
      await press('f');
      check(
        'a loaded map shows its saved room, marker and spell area',
        (await waitFor(() => js(`!!document.querySelector('[data-room="r1"]')`))) === true &&
          (await js(`!!document.querySelector('[data-marker="k1"]')`)) === true &&
          (await waitFor(() =>
            js(`document.querySelectorAll('svg circle:not([data-origin])').length > 0`, player),
          )) === true,
      );
      await press('v');
      check(
        'and its time of day on the player screen',
        (await waitFor(() => js(`!!document.querySelector('[aria-label="Time of day"]')`, player))) === true,
      );
      await loadMap('Alpha');
      await waitFor(() => readIndex().settings.currentMapId === 'm_alpha');
      await waitFor(async () => (await zoomText()) === '150');
      await loadMap('Gamma');
      await waitFor(() => readIndex().settings.currentMapId === 'm_gamma');
      await waitFor(playerShowsMap);
      await loadMap('Alpha');
      await waitFor(() => readIndex().settings.currentMapId === 'm_alpha');
      await waitFor(async () => (await zoomText()) === '150');
      // A pause, not a wait: a wrong save would come 400 ms after the switch
      await sleep(700);
      check(
        'switching away and back keeps each map’s own values',
        kept('m_gamma') === gammaSaved && kept('m_alpha') === alphaBefore,
        `gamma ${kept('m_gamma')}, alpha ${kept('m_alpha')} was ${alphaBefore}`,
      );
    }

    // Lighting: Delta is dark, with a torch left of its wall. Players see the
    // light map, cut off by the closed door; the GM opens the door with a
    // click, which is saved and lets the light through
    {
      const sceneFile = path.join(libraryDir, 'm_delta', 'scene.json');
      // Red of the player screen's light map at map pixel (x, y), or null without one
      const lightAt = (x, y) =>
        js(
          `(() => { const c = document.querySelector('canvas[aria-label="Lighting"]');
            if (!c || c.width === 0) return null;
            return c.getContext('2d').getImageData(Math.floor(c.width * ${x / 800}), Math.floor(c.height * ${y / 600}), 1, 1).data[0]; })()`,
          player,
        );
      await loadMap('Delta');
      await waitFor(() => readIndex().settings.currentMapId === 'm_delta');
      await waitFor(
        async () =>
          (await js(`document.querySelector('main img')?.getAttribute('src')`, player)) ===
          'map-media://m_delta',
      );
      await waitFor(playerShowsMap);
      const litBefore = await waitFor(async () => {
        const values = [await lightAt(350, 300), await lightAt(460, 300), await lightAt(460, 100)];
        return values.every((value) => value !== null) && values;
      });
      check(
        'players see a dark map lit by its torch, and nothing past the closed door',
        !!litBefore && litBefore[0] > 120 && litBefore[1] < 60 && litBefore[2] < 60,
        JSON.stringify(litBefore),
      );
      await press('v');
      await click('button[data-door="d1"]');
      const doorSaved = () => JSON.parse(fs.readFileSync(sceneFile, 'utf8')).doors[0]?.open === true;
      check(
        'a click opens the door in the GM window, and it is saved',
        (await waitFor(() =>
          js(`document.querySelector('button[data-door="d1"]')?.dataset.open === 'true'`),
        )) === true && (await waitFor(doorSaved)) === true,
      );
      const litAfter = await waitFor(async () => {
        const values = [await lightAt(460, 300), await lightAt(460, 100)];
        return values[0] > 120 && values;
      });
      check(
        'and the light reaches players through the open door, not through the wall',
        !!litAfter && litAfter[1] < 60,
        JSON.stringify(litAfter ?? [await lightAt(460, 300), await lightAt(460, 100)]),
      );
      await js(
        `window.arrived = [];
         window.stopArrivals = [
           window.electronAPI.onMapState((state) => window.arrived.push(state.mediaUrl)),
           window.electronAPI.onLighting((lighting) => window.arrived.push(lighting ? 'lit' : 'unlit')),
         ];
         undefined`,
        player,
      );
      await loadMap('Alpha');
      await waitFor(() => readIndex().settings.currentMapId === 'm_alpha');
      await waitFor(async () => (await zoomText()) === '150');
      await waitFor(playerShowsMap);
      const arrived = await js(`window.stopArrivals.forEach((stop) => stop()); window.arrived`, player);
      check(
        'leaving a dark map, players get the new map before the darkness goes, so it fades out dark',
        arrived.includes('unlit') &&
          arrived.findIndex((entry) => entry.endsWith?.('m_alpha')) < arrived.indexOf('unlit') &&
          arrived.some((entry) => entry.endsWith?.('m_alpha')),
        JSON.stringify(arrived),
      );
      check(
        'another map leaves the light map behind',
        (await waitFor(async () => (await lightAt(300, 300)) === null)) === true,
      );
    }

    // Another map picked, then the one on screen again before the other has
    // loaded: the latest pick counts, and the map on screen stays
    await js(`(() => {
      const pick = (name) =>
        document.querySelector('button[aria-label="' + name + '"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      pick('Beta');
      pick('Alpha');
    })()`);
    // A pause, not a wait: the check is that Beta never loads
    await sleep(1500);
    check(
      'picking the map on screen again while another loads keeps it',
      readIndex().settings.currentMapId === 'm_alpha' &&
        (await js(`document.querySelector('main img')?.getAttribute('src')`)) === 'map-media://m_alpha',
      readIndex().settings.currentMapId,
    );

    // While a picked map's picture is still loading, the canvas holds the fog
    // of the map before it. The picture's load is kept from the app here, as
    // for a large map on a slow disk, or one that can't be opened
    {
      await js(`(() => { window.holdLoads = (event) => event.target.closest?.('main') && event.stopPropagation();
        document.addEventListener('load', window.holdLoads, true); })()`);
      await loadMap('Beta');
      await waitFor(() => readIndex().settings.currentMapId === 'm_beta');
      await press('f');
      await sleep(200);
      const fogSaved = () => fs.statSync(path.join(libraryDir, 'm_alpha', 'fog.png')).mtimeMs;
      const alphaFog = fogSaved();
      await clickText('Map');
      await sleep(200);
      await clickText('Cover entire map');
      // A pause, not a wait: the check is that nothing is saved
      await sleep(900);
      check(
        'covering the map while another is loading leaves the last map’s fog alone',
        fogSaved() === alphaFog,
      );
      await js(`document.removeEventListener('load', window.holdLoads, true)`);
      await loadMap('Alpha');
      await waitFor(() => gmShows('m_alpha'));
      await waitFor(playerShowsMap);
      await press('v');
      await sleep(200);
    }

    // True scale on a map with a grid applies straight away
    const trueZoom = pixelsPerInch / readIndex().maps.find((m) => m.id === 'm_alpha').grid.cell;
    await clickText('True scale');
    await waitFor(
      () => Math.abs(readIndex().maps.find((m) => m.id === 'm_alpha').zoom / trueZoom - 1) < 1e-6,
    );
    const scaledZoom = readIndex().maps.find((m) => m.id === 'm_alpha').zoom;
    check(
      'True scale zooms so one map square is one inch on the player screen',
      Math.abs(scaledZoom / trueZoom - 1) < 1e-6,
      `${scaledZoom} for ${trueZoom}`,
    );
    check(
      'and the button shows the view is at true scale',
      (await js(`${trueScaleButton}.getAttribute('aria-pressed')`)) === 'true',
    );
    await js(`document.querySelector('[aria-label="Zoom percentage"]').focus()`);
    await js(`document.activeElement.blur()`);
    await sleep(600);
    check(
      'the zoom field left untouched keeps true scale',
      (await js(`${trueScaleButton}.getAttribute('aria-pressed')`)) === 'true' &&
        readIndex().maps.find((m) => m.id === 'm_alpha').zoom === scaledZoom,
    );

    // Orientation lives in the map's menu, and works for maps that aren't loaded
    await click('[aria-label="Options for Beta"]');
    await sleep(200);
    await clickText('Rotate right');
    check(
      'rotating a map from its menu is saved',
      (await waitFor(() => readIndex().maps.find((m) => m.id === 'm_beta').rotation === 90)) === true,
    );
    // Mirror left to right reaches the player screen, which turns its whole stage
    {
      const loadedId = readIndex().settings.currentMapId;
      const loadedName = readIndex().maps.find((m) => m.id === loadedId).name;
      const mirror = async () => {
        await click(`[aria-label="Options for ${loadedName}"]`);
        await sleep(200);
        await js(
          `[...document.querySelectorAll('[role="menu"] button')].find((b) => b.textContent.includes('Mirror left to right')).click()`,
        );
      };
      const playerStage = () =>
        js(
          `[...document.querySelectorAll('main div')].find((el) => el.style.transform.includes('scaleX('))?.style.transform ?? null`,
          player,
        );
      await mirror();
      check(
        'Mirror left to right is saved, and players see the map mirrored',
        (await waitFor(() => readIndex().maps.find((m) => m.id === loadedId).mirrorHorizontal === true)) &&
          (await waitFor(async () => (await playerStage())?.includes('scaleX(-1) scaleY(1)'))) === true,
        String(await playerStage()),
      );
      await mirror();
      check(
        'and again turns it back',
        (await waitFor(() => readIndex().maps.find((m) => m.id === loadedId).mirrorHorizontal === false)) &&
          (await waitFor(async () => (await playerStage())?.includes('scaleX(1) scaleY(1)'))) === true,
        String(await playerStage()),
      );
    }

    // Set map grid… in a map's menu loads that map and starts setting its grid
    const wasLoaded = readIndex().settings.currentMapId;
    const [other, otherName, loadedName] =
      wasLoaded === 'm_alpha' ? ['m_beta', 'Beta', 'Alpha'] : ['m_alpha', 'Alpha', 'Beta'];
    await click(`[aria-label="Options for ${otherName}"]`);
    await sleep(200);
    await clickText('Set map grid…');
    check(
      'Set map grid… in another map’s menu loads it and starts setting the grid',
      (await waitFor(() => readIndex().settings.currentMapId === other)) &&
        (await waitFor(() => js(`!!document.querySelector('[aria-label="Grid calibration"]')`))),
    );
    await press('Escape');
    check(
      'Esc stops measuring',
      (await waitFor(() => js(`!document.querySelector('[aria-label="Grid calibration"]')`))) === true,
    );

    // Fit to image size: → and ← step through the grids of whole squares that
    // fit the map (800 × 600 here, 600 × 800 as the GM sees it if turned), and
    // Save grid keeps the one shown
    const otherTurned = readIndex().maps.find((m) => m.id === other).rotation % 180 !== 0;
    const [shownW, shownH] = otherTurned ? [600, 800] : [800, 600];
    {
      await click('[aria-label="Menu"]');
      await sleep(100);
      await clickText('Set map grid…');
      await sleep(300);
      const fitText = () =>
        js(`document.querySelector('[aria-label="Fit to the image size"]')?.textContent ?? ''`);
      const parseFit = (text) => {
        const match = /(\d+) × (\d+) squares, ([\d.]+) px/.exec(text);
        return match && { across: Number(match[1]), down: Number(match[2]), cell: Number(match[3]) };
      };
      await press('ArrowRight');
      const first = parseFit(await waitFor(fitText));
      await press('ArrowRight');
      const second = parseFit(await waitFor(async () => (await fitText()) !== '' && (await fitText())));
      check(
        '→ fits the grid to the image size, then steps to smaller squares',
        !!first &&
          !!second &&
          // The bar shows the square to a tenth of a pixel
          Math.abs(first.across * first.cell - shownW) < first.across * 0.05 &&
          Math.abs(first.down * first.cell - shownH) < first.down * 0.05 &&
          second.across > first.across &&
          Math.abs(second.across * second.cell - shownW) < second.across * 0.05,
        JSON.stringify({ first, second }),
      );
      await press('ArrowLeft');
      check(
        '← steps back to larger squares',
        (await waitFor(async () => JSON.stringify(parseFit(await fitText())) === JSON.stringify(first))) ===
          true,
      );
      await clickText('Save grid');
      const savedFit = await waitFor(() => {
        const grid = readIndex().maps.find((m) => m.id === other)?.grid;
        return !!first && Math.abs(grid?.cell * first.across - shownW) < 1e-6 && grid;
      });
      check(
        'Save grid keeps the fit, from the top-left corner',
        !!savedFit && savedFit.offsetX === 0 && savedFit.offsetY === 0,
        JSON.stringify(savedFit),
      );
    }
    // Type size: the squares across the map (as the GM sees it), or the
    // pixels per square; each field shows what the other one gives
    {
      const typeField = (label, value) =>
        js(`(() => {
          const input = document.querySelector('[aria-label="Set the map grid"] input[aria-label="${label}"]');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '${value}');
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
      const fieldValue = (label) =>
        js(
          `document.querySelector('[aria-label="Set the map grid"] input[aria-label="${label}"]')?.value ?? null`,
        );
      await click('[aria-label="Menu"]');
      await sleep(100);
      await clickText('Set map grid…');
      await sleep(300);
      await clickText('Type size');
      await sleep(100);
      await typeField('Squares across', '16');
      await sleep(100);
      check(
        'Type size: squares across give the pixels per square',
        Number(await fieldValue('Pixels per square')) === Math.round((shownW / 16) * 10) / 10,
        String(await fieldValue('Pixels per square')),
      );
      await typeField('Pixels per square', '40');
      await sleep(100);
      check(
        'Type size: pixels per square give the squares across',
        Number(await fieldValue('Squares across')) === shownW / 40,
        String(await fieldValue('Squares across')),
      );
      // Offset moves the grid shown: dragged on the map, nudged with the
      // arrow keys, or typed
      await clickText('Offset');
      await sleep(100);
      check(
        'Offset: the fields show where the grid starts, the top-left corner',
        (await fieldValue('Offset x')) === '0' && (await fieldValue('Offset y')) === '0',
      );
      await drag(await centerOf('[aria-label="Grid calibration"]'), 30, 0);
      await sleep(150);
      const dragged = { x: await fieldValue('Offset x'), y: await fieldValue('Offset y') };
      check(
        'Offset: dragging the grid right moves it right, not down',
        Number(dragged.x) > 0 && Number(dragged.y) === 0,
        JSON.stringify(dragged),
      );
      await press('ArrowDown', { shiftKey: true });
      await sleep(100);
      check(
        'Offset: Shift + ↓ moves the grid 10 pixels down',
        (await fieldValue('Offset x')) === dragged.x && (await fieldValue('Offset y')) === '10',
        JSON.stringify({ x: await fieldValue('Offset x'), y: await fieldValue('Offset y') }),
      );
      // Right and down as the GM sees the map: on a map turned right, x runs
      // down the image from its bottom edge, and y along it
      await typeField('Offset x', '10');
      await typeField('Offset y', '5');
      await sleep(100);
      await clickText('Save grid');
      const typed = await waitFor(() => {
        const grid = readIndex().maps.find((m) => m.id === other)?.grid;
        return grid?.cell === 40 && grid;
      });
      const rotation = readIndex().maps.find((m) => m.id === other).rotation;
      const [offsetX, offsetY] = rotation === 90 ? [5, (600 - 10) % 40] : [10, 5];
      check(
        'Save grid keeps the typed size and offset, as the GM sees the map',
        [0, 90].includes(rotation) && !!typed && typed.offsetX === offsetX && typed.offsetY === offsetY,
        JSON.stringify({ rotation, typed }),
      );
    }
    await loadMap(loadedName);
    await waitFor(() => readIndex().settings.currentMapId === wasLoaded);
    await sleep(600);

    // A BMP handout has no thumbnail (the main process can't decode BMP): the GM window draws one
    const greyThumb = path.join(libraryDir, 'handouts', 'h_grey', 'thumb.png');
    const tab = (name) =>
      js(
        `[...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent.startsWith('${name}')).click()`,
      );
    await tab('Handouts');
    check(
      'the GM window draws it one, and it is kept',
      (await waitFor(
        async () =>
          fs.existsSync(greyThumb) && (await js(`!!document.querySelector('[aria-label="Handouts"] img')`)),
      )) === true,
    );

    // Ctrl+V with a picture on the clipboard (a screenshot) adds it to the open tab
    {
      const handoutsBefore = readIndex().handouts.length;
      const paste = (kind) =>
        js(`(() => {
          const bytes = Uint8Array.from(atob('${makePng(320, 200).toString('base64')}'), (c) => c.charCodeAt(0));
          const data = new DataTransfer();
          data.items.add(new File([bytes], 'image.png', { type: 'image/png' }));
          window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
          return '${kind}';
        })()`);
      await paste('handout');
      const pasted = await waitFor(() =>
        readIndex().handouts.find((entry) => entry.name.startsWith('Pasted ')),
      );
      check(
        'pasting a picture in the Handouts tab adds it as a handout',
        !!pasted && pasted.width === 320 && readIndex().handouts.length === handoutsBefore + 1,
        JSON.stringify(pasted),
      );
      check(
        'and selects it',
        (await waitFor(() =>
          js(
            `!!document.querySelector('button[aria-label="${pasted?.name}"]')?.parentElement.className.includes('border-accent/70')`,
          ),
        )) === true,
      );
      // In a text field the paste is the field's
      await js(`(() => {
        const field = document.createElement('input');
        field.id = 'paste-field';
        document.body.append(field);
        field.focus();
      })()`);
      await js(`(() => {
        const data = new DataTransfer();
        data.items.add(new File([new Uint8Array([137, 80, 78, 71])], 'image.png', { type: 'image/png' }));
        document.getElementById('paste-field').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
        document.getElementById('paste-field').remove();
      })()`);
      // A pause, not a wait: the check is that nothing more is added
      await sleep(800);
      check('a paste into a text field adds nothing', readIndex().handouts.length === handoutsBefore + 1);
      // A handout is renamed from its menu, as a map is
      if (pasted) {
        await click(`[aria-label="Options for ${pasted.name}"]`);
        await sleep(100);
        await js(
          `[...document.querySelectorAll('[role="menu"] button')].find((b) => b.textContent.trim() === 'Rename').click()`,
        );
        await sleep(100);
        await js(`(() => {
          const input = document.querySelector('input[aria-label="Handout name"]');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '  Shop sign  ');
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        })()`);
        check(
          'a handout is renamed from its ⋯ menu',
          (await waitFor(
            async () =>
              readIndex().handouts.find((entry) => entry.id === pasted.id)?.name === 'Shop sign' &&
              (await js(`!!document.querySelector('button[aria-label="Shop sign"]')`)),
          )) === true,
          readIndex().handouts.find((entry) => entry.id === pasted.id)?.name,
        );
      }
      await tab('Maps');
      const mapsBefore = readIndex().maps.length;
      const loadedBefore = readIndex().settings.currentMapId;
      await paste('map');
      const pastedMap = await waitFor(() =>
        readIndex().maps.find((entry) => entry.name.startsWith('Pasted ')),
      );
      check(
        'in the Maps tab it is added as a map, without loading it over the one players see',
        !!pastedMap &&
          readIndex().maps.length === mapsBefore + 1 &&
          readIndex().settings.currentMapId === loadedBefore,
        JSON.stringify(pastedMap),
      );
      // Removed again, so the maps later steps count on are the seeded ones
      if (pastedMap) {
        // With Delete, which removes the map selected in the library, once its card is drawn
        await waitFor(() => js(`!!document.querySelector('button[aria-label="${pastedMap.name}"]')`));
        await js(`(() => {
          const card = document.querySelector('button[aria-label="${pastedMap.name}"]');
          card.click();
          card.focus();
          card.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));
        })()`);
        await waitFor(() =>
          js(
            `[...document.querySelectorAll('[role="dialog"] button')].some((b) => b.textContent.trim() === 'Remove')`,
          ),
        );
        await js(
          `[...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === 'Remove').click()`,
        );
        check(
          'Delete in the library removes the selected map, after asking',
          (await waitFor(() => !readIndex().maps.some((entry) => entry.id === pastedMap.id))) === true,
        );
      }
      await tab('Handouts');
      await sleep(300);
    }

    // On the player screen, a handout moves with a drag and zooms around the pointer
    await js(
      `document.querySelector('button[aria-label="Grey note"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`,
    );
    const handoutBox = () =>
      js(
        `(() => { const img = document.querySelector('[aria-label="Handout"] img');
          if (!img || !img.complete || !img.naturalWidth) return null;
          const r = img.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`,
        player,
      );
    const shown = await waitFor(handoutBox);
    check('a handout shows on the player screen', !!shown, JSON.stringify(shown));
    if (shown) {
      const playerMouse = (type, x, y) =>
        player.webContents.sendInputEvent({
          type,
          x: Math.round(x),
          y: Math.round(y),
          button: 'left',
          clickCount: 1,
          modifiers: type === 'mouseUp' ? [] : ['leftButtonDown'],
        });
      const from = { x: Math.round(shown.x + shown.w / 2), y: Math.round(shown.y + shown.h / 2) };
      playerMouse('mouseDown', from.x, from.y);
      for (let i = 1; i <= 5; i++) {
        playerMouse('mouseMove', from.x + 12 * i, from.y + 6 * i);
        await sleep(30);
      }
      playerMouse('mouseUp', from.x + 60, from.y + 30);
      await waitFor(async () => Math.abs((await handoutBox()).x - shown.x - 60) < 1);
      const moved = await handoutBox();
      check(
        'dragging it moves it with the mouse',
        Math.abs(moved.x - shown.x - 60) < 1 && Math.abs(moved.y - shown.y - 30) < 1,
        `${(moved.x - shown.x).toFixed(1)}, ${(moved.y - shown.y).toFixed(1)}`,
      );

      // A quarter of the way in from its top left corner stays under the pointer
      const at = { x: moved.x + moved.w / 4, y: moved.y + moved.h / 4 };
      await js(
        `document.querySelector('[aria-label="Handout"]').dispatchEvent(new WheelEvent('wheel',
          { deltaY: -100, clientX: ${at.x}, clientY: ${at.y}, bubbles: true, cancelable: true }))`,
        player,
      );
      await waitFor(async () => (await handoutBox()).w > moved.w * 1.05);
      const zoomed = await handoutBox();
      const spot = { x: (at.x - zoomed.x) / zoomed.w, y: (at.y - zoomed.y) / zoomed.h };
      check(
        'the wheel, without Ctrl, zooms it in around the pointer',
        zoomed.w > moved.w * 1.05 && Math.abs(spot.x - 0.25) < 0.01 && Math.abs(spot.y - 0.25) < 0.01,
        `${(zoomed.w / moved.w).toFixed(2)}×, spot ${spot.x.toFixed(3)}, ${spot.y.toFixed(3)}`,
      );
    }
    await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`, player);
    check(
      'Esc on the player screen closes the handout',
      await waitFor(() => js(`!document.querySelector('[aria-label="Handout"]')`, player)),
    );
    await tab('Maps');
    await sleep(300);

    // Settings → Player screen: new maps and handouts taller than wide can be turned
    await click('[aria-label="Menu"]');
    await sleep(100);
    await js(
      `[...document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent.startsWith('Settings…')).click()`,
    );
    await sleep(200);
    check(
      'Menu → Settings… opens Settings too',
      (await js(`document.querySelector('[role="dialog"] h2')?.textContent`)) === 'Settings',
    );
    await clickText('Rotate right');
    await click('[aria-label="Magenta"]');
    // A typed diagonal is kept when the dialog closes, even without Enter
    const diagonalField = `[...document.querySelectorAll('[role="dialog"] label')].find((l) => l.textContent.startsWith('Screen diagonal')).querySelector('input')`;
    const typeDiagonal = (value) =>
      js(`(() => {
        const input = ${diagonalField};
        input.focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '${value}');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
    const savedDiagonal = readIndex().settings.playerScreenDiagonal;
    await typeDiagonal('32');
    await closeSettings();
    check(
      'a diagonal typed in Settings is saved when it closes',
      (await waitFor(() => readIndex().settings.playerScreenDiagonal === 32)) === true,
      String(readIndex().settings.playerScreenDiagonal),
    );
    await openSettings();
    await typeDiagonal(String(savedDiagonal ?? ''));
    // The test window has no focus, so blur() sends no event: send React's focusout itself
    await js(`(${diagonalField}).dispatchEvent(new FocusEvent('focusout', { bubbles: true }))`);
    check(
      'and one typed and left is saved at once',
      (await waitFor(() => readIndex().settings.playerScreenDiagonal === savedDiagonal)) === true,
      String(readIndex().settings.playerScreenDiagonal),
    );
    await closeSettings();
    check(
      'Settings saves how new portrait maps and handouts are turned',
      (await waitFor(() => readIndex().settings.portraitRotation === 90)) === true,
      JSON.stringify(readIndex().settings),
    );
    check(
      'and the colour of the player view frame',
      (await waitFor(() => readIndex().settings.frameColor === 'magenta')) === true &&
        (await js(`document.querySelector('[aria-label="Player view"]')?.style.borderColor`)) ===
          'rgb(222, 76, 200)',
      await js(`document.querySelector('[aria-label="Player view"]')?.style.borderColor`),
    );

    // ? opens the keyboard shortcuts, grouped, with the General group first
    await press('?');
    await sleep(300);
    const shortcutGroups = await js(
      `[...document.querySelectorAll('[role="dialog"] h3')].map((h) => h.textContent.trim())`,
    );
    check(
      '? opens the keyboard shortcuts, General first',
      shortcutGroups[0] === 'General' && shortcutGroups.length > 1,
      shortcutGroups.join(', '),
    );
    await press('Escape');
    await sleep(300);
    check('and Esc closes them', !(await js(`!!document.querySelector('[role="dialog"]')`)));

    // Esc leaves any other tool for the View tool
    const pressedTool = () =>
      js(`document.querySelector('[aria-label="Tool"] [aria-pressed="true"]')?.textContent.trim()`);
    await press('f');
    await sleep(200);
    const inFog = await pressedTool();
    await press('Escape');
    check(
      'Esc goes back to the View tool',
      inFog === 'Fog' && (await waitFor(async () => (await pressedTool()) === 'View')) === true,
      `${inFog} → ${await pressedTool()}`,
    );

    // In a confirmation dialog, keyboard focus stays where it is moved to
    const focusedText = () => js(`document.activeElement?.textContent.trim() ?? ''`);
    const key = (type, keyCode, modifiers = []) =>
      main.webContents.sendInputEvent({ type, keyCode, modifiers });
    await click('[aria-label="Options for Beta"]');
    await sleep(200);
    await clickText('Remove…');
    check(
      'the remove dialog opens on its Remove button',
      (await waitFor(async () => (await focusedText()) === 'Remove')) === true,
    );
    key('keyDown', 'Shift');
    key('keyDown', 'Tab', ['shift']);
    key('keyUp', 'Tab', ['shift']);
    key('keyUp', 'Shift');
    await sleep(300);
    check(
      'Shift+Tab moves the focus to Cancel, and it stays there',
      (await focusedText()) === 'Cancel',
      await focusedText(),
    );
    key('keyDown', 'Escape');
    key('keyUp', 'Escape');
    check(
      'Escape closes the dialog',
      (await waitFor(() => js(`!document.querySelector('[role="dialog"]')`))) === true,
    );
    check(
      'without removing anything',
      readIndex().maps.some((m) => m.id === 'm_beta'),
    );

    // Menu → Export project…, with the save dialog answered: the whole library
    // in one file. Imported again after New project… below, while every map's
    // file is still here (one goes missing on purpose further on)
    const projectFile = path.join(userData, 'exported.kitchenvtt');
    const fogSha = (id) => {
      const file = path.join(libraryDir, id, 'fog.png');
      return fs.existsSync(file)
        ? crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex')
        : null;
    };
    let exported = null;
    {
      const showSaveDialog = dialog.showSaveDialog;
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: projectFile });
      try {
        await click('[aria-label="Menu"]');
        await sleep(100);
        await clickText('Export project…');
        const said = await waitFor(() =>
          js(`document.body.textContent.includes('to “exported.kitchenvtt”')`),
        );
        check(
          'Menu → Export project… writes the file it is given',
          said === true && fs.existsSync(projectFile),
        );
        const index = readIndex();
        exported = {
          maps: index.maps.map((m) => ({ name: m.name, fog: m.hasFog ? fogSha(m.id) : null })),
          handouts: index.handouts.map((h) => h.name).sort(),
        };
      } finally {
        dialog.showSaveDialog = showSaveDialog;
      }
    }

    // Removing the loaded map unloads it in both windows, deletes it and loads the next
    await click('[aria-label="Options for Alpha"]');
    await sleep(200);
    await clickText('Remove…');
    await sleep(300);
    await js(
      `[...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === 'Remove').click()`,
    );
    check(
      'removing the loaded map deletes it',
      (await waitFor(
        () =>
          !readIndex().maps.some((m) => m.id === 'm_alpha') &&
          !fs.existsSync(path.join(libraryDir, 'm_alpha')),
      )) === true,
    );
    check(
      'and loads the next one',
      (await waitFor(() => readIndex().settings.currentMapId === 'm_beta')) === true,
    );

    // Add maps…: a new map starts without fog, or fully fogged with the setting
    // on. The file dialog answers with a plain grey map, like the seeded ones.
    const addedMap = path.join(userData, 'added.png');
    fs.writeFileSync(addedMap, makePng(400, 300));
    const showOpenDialog = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [addedMap] });
    const fogWidth = () => js(`document.querySelector('canvas[aria-label="Fog of war"]')?.width ?? 0`);
    const playerFogAlpha = () =>
      js(
        `(() => { const c = [...document.querySelectorAll('canvas:not([data-ping-trail])')].at(-1);
          return c?.width ? c.getContext('2d').getImageData(c.width >> 1, c.height >> 1, 1, 1).data[3] : -1; })()`,
        player,
      );
    /** Add the grey map with Add maps…; true once it is the loaded map. */
    const addFromDialog = async () => {
      const known = new Set(readIndex().maps.map((m) => m.id));
      await clickText('Add maps…');
      const added = await waitFor(() => readIndex().maps.find((m) => !known.has(m.id)));
      return (
        !!added &&
        (await waitFor(
          async () => readIndex().settings.currentMapId === added.id && (await fogWidth()) === 400,
        ))
      );
    };
    // Each map the player screen puts in place: whether it was hidden then. An
    // image is drawn as its bytes arrive, before its fog is sized and filled.
    await js(
      `window.__mapsShown = [];
       window.__mapObserver = new MutationObserver((records) => {
         for (const record of records)
           for (const node of record.addedNodes)
             for (const media of node instanceof Element ? [node, ...node.querySelectorAll('img, video')] : [])
               if (media.matches('main img, main video'))
                 window.__mapsShown.push(getComputedStyle(media).visibility);
       });
       window.__mapObserver.observe(document.querySelector('main'), { childList: true, subtree: true });`,
      player,
    );
    try {
      check('Add maps… loads the new map', await addFromDialog());
      {
        // The player screen puts it in place once the map before has faded out
        await waitFor(() => js('window.__mapsShown.length > 0', player));
        const shown = await js(`window.__mapObserver.disconnect(); window.__mapsShown`, player);
        check(
          'the player screen keeps the new map hidden until its fog is in place',
          shown.length > 0 && shown.every((visibility) => visibility === 'hidden'),
          JSON.stringify(shown),
        );
        check('and then shows it', await waitFor(playerShowsMap));
      }
      // Time for the fog to be drawn: the resized canvas is clear until it is
      await sleep(800);
      check(
        'a new map starts without fog, for players too',
        (await waitFor(async () => (await fogAlphaAt(0.5, 0.5)) === 0 && (await playerFogAlpha()) === 0)) ===
          true,
        `${await fogAlphaAt(0.5, 0.5)}, ${await playerFogAlpha()}`,
      );
      await openSettings();
      await settingsCheck('Cover new maps in fog');
      await waitFor(() => readIndex().settings.fogNewMaps === true);
      await closeSettings();
      check('Add maps… loads the next new map', await addFromDialog());
      check(
        'with Cover new maps in fog on, it starts fully fogged, for players too',
        (await waitFor(async () => (await fogAlphaAt(0.5, 0.5)) > 0 && (await playerFogAlpha()) > 0)) ===
          true,
        `${await fogAlphaAt(0.5, 0.5)}, ${await playerFogAlpha()}`,
      );
      // One file added and one refused: both messages come from the same click
      const notAMap = path.join(userData, 'notes.txt');
      fs.writeFileSync(notAMap, 'not a map');
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [addedMap, notAMap] });
      const known = new Set(readIndex().maps.map((m) => m.id));
      await clickText('Add maps…');
      const boxes = await waitFor(async () => {
        const found = await js(
          `[...document.querySelectorAll('[role="status"] > div')].filter((t) => /^(1 map added|Skipped notes)/.test(t.textContent)).map((t) => { const { top, bottom } = t.getBoundingClientRect(); return { top, bottom }; })`,
        );
        return found.length === 2 && found;
      });
      check(
        'two messages from one click show one beneath the other',
        !!boxes && (boxes[0].bottom <= boxes[1].top || boxes[1].bottom <= boxes[0].top),
        JSON.stringify(boxes),
      );
      await waitFor(() => {
        const { maps, settings } = readIndex();
        return !known.has(settings.currentMapId) && maps.some((m) => m.id === settings.currentMapId);
      });
    } finally {
      dialog.showOpenDialog = showOpenDialog;
    }

    // Loading: only what the GM changes is saved, and a map picked while
    // something still waits for the one before gets none of it
    {
      const current = () => readIndex().settings.currentMapId;
      const saved = (id) => readIndex().maps.find((m) => m.id === id);
      const shows = async (name, width) =>
        (await waitFor(async () => saved(current())?.name === name && (await fogWidth()) === width)) === true;
      /** Keep requests on a channel waiting until the function it returns is called. */
      const keepWaiting = (channel) => {
        let release;
        const gate = new Promise((resolve) => (release = resolve));
        let reached = false;
        beforeAnswer[channel] = () => {
          reached = true;
          return gate;
        };
        return {
          reached: () => waitFor(() => reached),
          release: () => {
            delete beforeAnswer[channel];
            release();
          },
        };
      };
      const newest = saved(current());
      const views = [];
      beforeAnswer['library:saveMapView'] = (id) => void views.push(id);
      const loaded = await shows(newest.name, 400);
      await loadMap('Beta');
      const beta = await shows('Beta', 800);
      await loadMap(newest.name);
      const back = await shows(newest.name, 400);
      // A pause, not a wait: the check is that nothing is saved
      await sleep(900);
      check(
        'loading maps saves nothing on them',
        loaded && beta && back && views.length === 0,
        JSON.stringify(views),
      );
      delete beforeAnswer['library:saveMapView'];
      const [panX, panY] = lastSent['viewport:pan'];
      const centre = [(400 - lastViewportSize[0]) / 2, (300 - lastViewportSize[1]) / 2];
      check(
        'an added map keeps opening with the player frame in its middle until the GM moves it',
        saved(newest.id).pan === null && Math.hypot(panX - centre[0], panY - centre[1]) < 1,
        JSON.stringify({ stored: saved(newest.id).pan, sent: [panX, panY], centre }),
      );

      // Zoomed in the step that puts the map in place, before its picture and fog are there
      const zoomBefore = saved('m_beta').zoom;
      await js(
        `new MutationObserver((records, observer) => {
          if (!document.querySelector('main img[src="map-media://m_beta"]')) return;
          observer.disconnect();
          window.__fogWidthThen = document.querySelector('canvas[aria-label="Fog of war"]')?.width ?? 0;
          document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true, cancelable: true }));
        }).observe(document.querySelector('main'), { subtree: true, childList: true, attributes: true });`,
      );
      await loadMap('Beta');
      await shows('Beta', 800);
      check(
        'a change made while a map loads is saved',
        (await waitFor(() => saved('m_beta').zoom > zoomBefore)) === true,
        JSON.stringify({ zoomBefore, zoom: saved('m_beta').zoom, fog: await js('window.__fogWidthThen') }),
      );

      // Effects from another app can be of any size: painted on at this one's
      fs.writeFileSync(path.join(libraryDir, 'm_gamma', 'effects.png'), makePng(200, 150));
      await loadMap('Gamma');
      await shows('Gamma', 800);
      const layerWidth = () =>
        js(
          `Math.max(...[...document.querySelectorAll('main canvas[aria-hidden="true"]:not([data-ping-trail])')].map((c) => c.width))`,
        );
      check(
        'an effects layer of another size is shown at the size it is painted at',
        (await waitFor(async () => (await layerWidth()) === 800)) === true,
        String(await layerWidth()),
      );
      await loadMap('Beta');
      await shows('Beta', 800);

      // A map dragged onto one further down lands below it, onto one further up above it
      const dragMap = (from, to) =>
        js(`(async () => {
          const card = (name) => document.querySelector('button[aria-label="' + name + '"]').closest('li');
          const [source, target] = [card(${JSON.stringify(from)}), card(${JSON.stringify(to)})];
          const dataTransfer = new DataTransfer();
          const send = (type, on) => on.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
          const frame = () => new Promise((resolve) => setTimeout(resolve, 50));
          send('dragstart', source);
          await frame();
          send('dragover', target);
          await frame();
          const line = / -2px /.test(getComputedStyle(target).boxShadow) ? 'above' : 'below';
          send('drop', target);
          send('dragend', source);
          return line;
        })()`);
      const place = (name) => readIndex().settings.mapOrder?.indexOf(maps[name]) ?? -1;
      const maps = Object.fromEntries(readIndex().maps.map((m) => [m.name, m.id]));
      // The seeded maps left by now, as they are listed
      const [top, middle, bottom] = await js(
        `[...document.querySelectorAll('[aria-label="Maps"] li button[aria-label]')].map((b) => b.getAttribute('aria-label')).filter((name) => ['Beta', 'Gamma', 'Delta'].includes(name))`,
      );
      const down = await dragMap(top, bottom);
      const landedBelow = await waitFor(() => place(top) === place(bottom) + 1);
      const up = await dragMap(top, middle);
      const landedAbove = await waitFor(() => place(top) === place(middle) - 1);
      check(
        'the line shown while a map is dragged is where it lands',
        down === 'below' && landedBelow === true && up === 'above' && landedAbove === true,
        JSON.stringify({ top, middle, bottom, down, landedBelow, up, landedAbove }),
      );

      // Beta's grid still being saved as another map comes up
      const gridBefore = saved('m_beta').grid;
      await click('[aria-label="Menu"]');
      await sleep(100);
      await clickText('Set map grid…');
      await waitFor(() => js(`!!document.querySelector('[aria-label="Grid calibration"]')`));
      await clickText('Type size');
      await sleep(100);
      await js(`(() => {
        const input = document.querySelector('[aria-label="Set the map grid"] input[aria-label="Squares across"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '20');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await sleep(100);
      const grid = keepWaiting('library:saveMapGrid');
      await clickText('Save grid');
      const asked = await grid.reached();
      await loadMap(newest.name);
      await shows(newest.name, 400);
      grid.release();
      await sleep(300);
      await press('g');
      check(
        'a grid saved as another map comes up isn’t shown on that one',
        !!gridBefore &&
          asked === true &&
          (await waitFor(() => js(`document.body.textContent.includes('This map has no grid yet.')`))) ===
            true,
      );
      await press('v');

      // Removed while its files are still being read
      const known = readIndex().maps.length;
      const files = keepWaiting('library:loadMapFog');
      await loadMap('Delta');
      const reading = await files.reached();
      await click(`[aria-label="Options for Delta"]`);
      await sleep(200);
      await clickText('Remove…');
      await waitFor(() => js(`!!document.querySelector('[role="dialog"]')`));
      await js(
        `[...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === 'Remove').click()`,
      );
      await waitFor(() => readIndex().maps.length === known - 1);
      files.release();
      await sleep(500);
      check(
        'a map removed while it loads doesn’t come up',
        reading === true && !saved('m_delta') && current() === newest.id && (await fogWidth()) === 400,
        JSON.stringify({ current: saved(current())?.name, fog: await fogWidth() }),
      );
    }

    // Fill screen: a player window that isn't full screen takes the shape of
    // the screen it is on, whatever that is, not always 16:9
    {
      if (player.isFullScreen()) player.setFullScreen(false);
      if (player.isMaximized()) player.unmaximize();
      player.setContentSize(800, 800);
      await waitFor(() => {
        const [width, height] = player.getContentSize();
        return !player.isFullScreen() && Math.abs(width - height) < 100;
      });
      const shape = displays.getDisplayMatching(player.getBounds()).size;
      const fillPressed = () =>
        js(
          `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Fill screen').getAttribute('aria-pressed')`,
        );
      await clickText('Fill screen');
      await waitFor(async () => (await fillPressed()) === 'true');
      await waitFor(() => {
        const [width, height] = player.getContentSize();
        return Math.abs(width / height - shape.width / shape.height) < 0.02;
      });
      const [width, height] = player.getContentSize();
      check(
        'Fill screen gives a player window in a window its screen’s shape',
        Math.abs(width / height - shape.width / shape.height) < 0.02,
        `${width}×${height} on a ${shape.width}×${shape.height} screen`,
      );
      await clickText('Fill screen');
      check(
        'and a second click turns it off',
        (await waitFor(async () => (await fillPressed()) === 'false')) === true,
      );
    }

    await js(`location.href = 'file:///'`).catch(() => {});
    await sleep(500);
    check(
      'navigating away is blocked',
      main.webContents.getURL().endsWith('index.html'),
      main.webContents.getURL(),
    );

    player.close();
    check(
      'closing the player window resets the status',
      (await waitFor(async () => (await js(`${playerButton}.title`)).startsWith('Open'))) === true,
    );

    // A map whose file is missing, picked while another is still loading,
    // leaves the one that loads saving its changes. Beta is picked the moment
    // the new map is put in place, before its picture can have loaded.
    {
      const known = new Set(readIndex().maps.map((m) => m.id));
      fs.rmSync(path.join(libraryDir, 'm_beta', 'image.png'));
      await js(
        `(() => {
          const before = document.querySelector('main img')?.getAttribute('src');
          window.__pickBeta = new MutationObserver(() => {
            const src = document.querySelector('main img')?.getAttribute('src');
            if (!src || src === before) return;
            window.__pickBeta.disconnect();
            window.__pickedBetaWhileLoading = !document.querySelector('main img').complete;
            document.querySelector('button[aria-label="Beta"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
          });
          window.__pickBeta.observe(document.querySelector('main'), { subtree: true, childList: true, attributes: true });
        })()`,
      );
      const heldMap = path.join(userData, 'held.png');
      fs.writeFileSync(heldMap, makePng(400, 300));
      const showOpenDialog = dialog.showOpenDialog;
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [heldMap] });
      try {
        await clickText('Add maps…');
        const added = await waitFor(() => readIndex().maps.find((m) => !known.has(m.id)));
        const refused = await waitFor(() =>
          js(`document.body.textContent.includes('Couldn’t find the file')`),
        );
        await waitFor(async () => (await fogWidth()) === 400);
        await sleep(600);
        await click(`[aria-label="Options for held"]`);
        await sleep(200);
        await clickText('Rotate right');
        check(
          'a map picked while another loads, its file missing, leaves the other saving its changes',
          (await js('window.__pickedBetaWhileLoading')) === true &&
            !!refused &&
            (await waitFor(() => readIndex().maps.find((m) => m.id === added?.id)?.rotation === 90)) === true,
          `rotation ${readIndex().maps.find((m) => m.id === added?.id)?.rotation}`,
        );
      } finally {
        dialog.showOpenDialog = showOpenDialog;
      }
    }

    // Menu → New project…: after asking, every map and handout goes, with the
    // loaded map; the settings stay. (The player window is closed by now:
    // removing a map already checks that both windows let go of it.)
    {
      const before = readIndex();
      const newProject = async (answer) => {
        await click('[aria-label="Menu"]');
        await sleep(100);
        await clickText('New project…');
        await sleep(300);
        await js(
          `[...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === '${answer}').click()`,
        );
      };
      await newProject('Cancel');
      await sleep(300);
      check(
        'New project… asks first, and Cancel keeps the library as it was',
        readIndex().maps.length === before.maps.length &&
          readIndex().handouts.length === before.handouts.length &&
          readIndex().settings.currentMapId === before.settings.currentMapId,
      );
      await newProject('Remove all');
      const folders = [
        ...before.maps.map((m) => path.join(libraryDir, m.id)),
        ...before.handouts.map((h) => path.join(libraryDir, 'handouts', h.id)),
      ];
      check(
        'New project… removes every map and handout, with their folders',
        before.maps.length > 0 &&
          before.handouts.length > 0 &&
          (await waitFor(() => {
            const index = readIndex();
            return index.maps.length === 0 && index.handouts.length === 0 && !folders.some(fs.existsSync);
          })) === true,
      );
      check(
        'and no map is loaded, while the settings stay',
        (await waitFor(async () => !(await js(`!!document.querySelector('main img')`)))) === true &&
          readIndex().settings.currentMapId === null &&
          readIndex().settings.gridSize === before.settings.gridSize &&
          readIndex().settings.playerScreenDiagonal === before.settings.playerScreenDiagonal,
      );

      // Menu → Import project…, with the open dialog answered: the exported
      // maps, handouts and fog come back, and a map loads
      {
        const showOpenDialog = dialog.showOpenDialog;
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [projectFile] });
        try {
          await click('[aria-label="Menu"]');
          await sleep(100);
          await clickText('Import project…');
          const imported = await waitFor(() => {
            const index = readIndex();
            return index.maps.length === exported.maps.length && index;
          });
          const lost = exported.maps.filter(
            (map) =>
              !imported?.maps.some(
                (m) => m.name === map.name && (m.hasFog ? fogSha(m.id) : null) === map.fog,
              ),
          );
          check(
            'Menu → Import project… brings back every map, with its fog, and the handouts',
            !!imported &&
              exported.maps.some((map) => map.fog) &&
              lost.length === 0 &&
              JSON.stringify(imported.handouts.map((h) => h.name).sort()) ===
                JSON.stringify(exported.handouts),
            lost.map((map) => map.name).join(', '),
          );
          check(
            'and loads a map',
            (await waitFor(() => readIndex().settings.currentMapId !== null)) === true &&
              (await waitFor(() => js(`!!document.querySelector('main img')?.complete`))) === true,
          );
        } finally {
          dialog.showOpenDialog = showOpenDialog;
        }
        await sleep(600);
        await newProject('Remove all');
        await waitFor(() => readIndex().maps.length === 0 && readIndex().handouts.length === 0);
        await waitFor(async () => !(await js(`!!document.querySelector('main img')`)));
      }

      // A map again, for the last check
      await tab('Maps');
      await sleep(300);
      const freshMap = path.join(userData, 'fresh.png');
      fs.writeFileSync(freshMap, makePng(400, 300));
      const showOpenDialog = dialog.showOpenDialog;
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [freshMap] });
      try {
        await clickText('Add maps…');
        check(
          'a map added to the new project loads',
          (await waitFor(
            () => readIndex().settings.currentMapId !== null && readIndex().maps.length === 1,
          )) === true,
        );
      } finally {
        dialog.showOpenDialog = showOpenDialog;
      }
      await sleep(600);
    }

    // Last, as it ends the app: changes made just before the GM window closes
    // reach the disk before the app exits. The files are read the moment the
    // process would exit (will-quit), and the exit is held off for the summary.
    {
      const loadedId = readIndex().settings.currentMapId;
      const loaded = readIndex().maps.find((m) => m.id === loadedId);
      const fogFile = path.join(libraryDir, loadedId, 'fog.png');
      const fogFileHash = () => {
        try {
          return crypto.createHash('sha1').update(fs.readFileSync(fogFile)).digest('hex');
        } catch {
          return null;
        }
      };
      // Ctrl+R waits for a stroke still being encoded, as closing and quitting do
      {
        const before = await waitFor(fogFileHash);
        await press('f');
        await sleep(200);
        await clickText('Brush');
        await sleep(100);
        await js(`(() => { const real = window.createImageBitmap;
          window.createImageBitmap = (...args) => new Promise((r) => setTimeout(r, 800)).then(() => real.apply(window, args)); })()`);
        await drag(await centerOf('canvas[aria-label="Fog of war"]'), 0, 40);
        const reloaded = new Promise((resolve) => main.webContents.once('did-finish-load', resolve));
        Menu.getApplicationMenu()
          .items[0].submenu.items.find((item) => item.label === 'Reload')
          .click();
        await reloaded;
        check(
          'a fog stroke still being encoded is saved before Ctrl+R reloads the window',
          !!before && (await waitFor(() => fogFileHash() !== before)) === true,
        );
        await waitFor(() =>
          js(`(document.querySelector('canvas[aria-label="Fog of war"]')?.width ?? 0) > 0`),
        );
        await sleep(600);
      }
      let fogAtExit = 'unread';
      const atExit = new Promise((resolve) =>
        app.once('will-quit', (event) => {
          event.preventDefault();
          fogAtExit = fogFileHash();
          resolve(readIndex().maps.find((m) => m.id === loadedId)?.rotation);
        }),
      );
      // The new map starts fully fogged: its first mask is saved a moment after it loads
      const fogBeforeStroke = await waitFor(fogFileHash);
      await press('f');
      await sleep(200);
      await clickText('Brush');
      await sleep(100);
      // A large mask on a slow laptop: the stroke is still being encoded when
      // the window closes, and must not be lost
      await js(`(() => { const real = window.createImageBitmap;
        window.createImageBitmap = (...args) => new Promise((r) => setTimeout(r, 1500)).then(() => real.apply(window, args)); })()`);
      await drag(await centerOf('canvas[aria-label="Fog of war"]'), 40, 0);
      await click(`[aria-label="Options for ${loaded.name}"]`);
      await sleep(200);
      await clickText('Rotate right');
      // A Mac app stays open with no windows: quit it as Cmd+Q does. Other
      // systems close the window, and the app quits by itself
      if (process.platform === 'darwin') app.quit();
      else main.close();
      // A quit that never comes fails the check instead of hanging the run
      const rotation = await Promise.race([atExit, sleep(20000).then(() => 'no quit within 20 s')]);
      check(
        'a change made as the GM window closes is saved before the app quits',
        rotation === (loaded.rotation + 90) % 360,
        `${loaded.rotation} → ${rotation}`,
      );
      check(
        'and so is a fog stroke still being encoded',
        !!fogBeforeStroke && !!fogAtExit && fogAtExit !== 'unread' && fogAtExit !== fogBeforeStroke,
        JSON.stringify({ before: fogBeforeStroke, atExit: fogAtExit }),
      );
    }
  } catch (err) {
    check('test run completed without throwing', false, err?.stack ?? String(err));
  }

  app.exit(summary());
});
