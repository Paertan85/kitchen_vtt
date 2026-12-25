// What the app does when something goes wrong around it: started twice, a
// screen that goes away and comes back, a window that crashes or hangs. And
// what helps after that: the backups, the problem report, the check of the
// square size and walls from a file. Drives the built app, like test-app.mjs, in a run of
// its own.
//
//   npm run test:recovery       (Linux CI: part of npm run test:app)
//
// There is one screen on most computers this runs on, so the screens here are
// made up: the app is told there is a laptop and a TV, and where each window
// is on them. Uses a scratch userData directory, so your real library is untouched.

import { app, BrowserWindow, dialog, ipcMain, screen } from 'electron';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yauzl from 'yauzl';
import { checks } from './checks.mjs';
import { driver, makePng, sleep, waitFor } from './app-driver.mjs';
import { scratchDir } from './scratch-dir.mjs';

// ─── A second start of the app, on the same folder (run by this script) ───────

const second = process.argv.indexOf('--second');
if (second !== -1) {
  app.setPath('userData', process.argv[second + 1]);
  app.on('browser-window-created', () => console.log('OPENED A WINDOW'));
  setTimeout(() => {
    console.log('STILL RUNNING');
    app.exit(3);
  }, 15000);
  await import('../dist-electron/main.js');
  // It has been told to end; nothing below is for it
  await new Promise(() => {});
}

const { check, section, summary } = checks('Recovery test failed');

// An error the app doesn't catch ends the run, where Electron would show a box and wait
process.on('uncaughtException', (err) => {
  console.log(`FAIL  the app threw: ${err?.stack ?? err}`);
  app.exit(1);
});

// ─── Seed a library: two plain grey maps, Beta with a wall ────────────────────

const userData = scratchDir('recovery-test');
app.setPath('userData', userData);
const libraryDir = path.join(userData, 'library');
const readIndex = () => JSON.parse(fs.readFileSync(path.join(libraryDir, 'index.json'), 'utf8'));
const mapEntry = (id, name) => ({
  id,
  name,
  mediaType: 'image',
  width: 800,
  height: 600,
  zoom: 1,
  pan: { x: 0, y: 0 },
  rotation: 0,
  hasFog: false,
  addedAt: Date.now(),
});
for (const id of ['m_alpha', 'm_beta']) {
  fs.mkdirSync(path.join(libraryDir, id), { recursive: true });
  fs.writeFileSync(path.join(libraryDir, id, 'image.png'), makePng(800, 600));
}
fs.writeFileSync(
  path.join(libraryDir, 'm_beta', 'scene.json'),
  JSON.stringify({
    walls: [[400, 0, 400, 600]],
    // Named as a Universal VTT file's first door is
    doors: [{ id: 'door1', a: { x: 200, y: 100 }, b: { x: 200, y: 200 }, open: true }],
    lights: [],
    ambient: '#ffffff',
  }),
);
fs.writeFileSync(
  path.join(libraryDir, 'index.json'),
  JSON.stringify({
    settings: { currentMapId: 'm_alpha', showWelcome: false, playerScreenDiagonal: 40, gridSize: 1 },
    maps: [mapEntry('m_alpha', 'Alpha'), { ...mapEntry('m_beta', 'Beta'), hasScene: true }],
    handouts: [],
  }),
);

// ─── Made-up screens, and windows that say they are on them ───────────────────

const display = (id, x, width, height) => ({
  id,
  label: '',
  bounds: { x, y: 0, width, height },
  workArea: { x, y: 0, width, height: height - 40 },
  size: { width, height },
  scaleFactor: 1,
  displayFrequency: 60,
});
const laptop = display(101, 0, 1920, 1080);
const tv = display(102, 1920, 3840, 2160);
let connected = [laptop, tv];
const middleOf = ({ x, y, width, height }) => ({ x: x + width / 2, y: y + height / 2 });
const inside = ({ x, y }, { bounds }) =>
  x >= bounds.x && x < bounds.x + bounds.width && y >= bounds.y && y < bounds.y + bounds.height;

/** Where each window says it is. The real windows stay on the real screen. */
const spots = new Map();
const movedToTop = [];
function pretend(window, bounds) {
  spots.set(window, { ...bounds });
  window.getBounds = () => ({ ...spots.get(window) });
  window.getNormalBounds = window.getBounds;
  window.isMaximized = () => false;
  window.setBounds = (next) => {
    spots.set(window, { ...spots.get(window), ...next });
    window.emit('move');
  };
  window.moveTop = () => movedToTop.push(window);
}
/** The system moves a window: all it does is say where it is now. */
const systemMoves = (window, bounds) => window.setBounds(bounds);
const on = (window) => screen.getDisplayMatching(window.getBounds()).id;

const GM_SPOT = { x: 100, y: 100, width: 1280, height: 860 };
app.on('browser-window-created', (_event, window) => {
  const isGm = BrowserWindow.getAllWindows().length === 1;
  pretend(window, isGm ? GM_SPOT : tv.bounds);
});

await import('../dist-electron/main.js'); // must load before `ready` (registers the media protocol)

// ─── Dialogs the system would show ────────────────────────────────────────────

const questions = [];
let answer = 0;
dialog.showMessageBox = async (...args) => {
  questions.push({ window: args.length > 1 ? args[0] : null, ...args.at(-1) });
  return { response: answer, checkboxChecked: false };
};
let openFile = null;
dialog.showOpenDialog = async () => ({ canceled: !openFile, filePaths: openFile ? [openFile] : [] });
let saveFile = null;
dialog.showSaveDialog = async () => ({ canceled: !saveFile, filePath: saveFile ?? '' });

let fogSent = 0;
ipcMain.on('fog:snapshot', (_event, snapshot) => {
  if (snapshot?.persist) fogSent += 1;
});
let lastState = null;
ipcMain.on('player:state', (_event, state) => {
  lastState = state;
});

app.whenReady().then(async () => {
  // The object behind Electron's `screen`, which only passes calls on
  screen.once('found', function () {
    this.getAllDisplays = () => connected;
    this.getDisplayMatching = (bounds) =>
      connected.find((entry) => inside(middleOf(bounds), entry)) ?? connected[0];
  });
  screen.emit('found');

  const main = await waitFor(() => BrowserWindow.getAllWindows()[0]);
  const { js, click, clickText } = driver(main);
  const ready = () =>
    waitFor(() => js(`(document.querySelector('canvas[aria-label="Fog of war"]')?.width ?? 0) > 0`));
  const press = (key, init = {}) =>
    js(
      `document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true, ...${JSON.stringify(init)} }))`,
    );
  const says = (text) => waitFor(() => js(`document.body.textContent.includes(${JSON.stringify(text)})`));
  const menu = async (label) => {
    await click('[aria-label="Menu"]');
    await sleep(100);
    await clickText(label);
  };
  const player = () => BrowserWindow.getAllWindows().find((window) => window !== main) ?? null;
  const playerJs = (code) => player().webContents.executeJavaScript(code);
  const playerReady = () => waitFor(() => player() && playerJs(`!!document.querySelector('main img')`));
  const fileHash = (...parts) => {
    try {
      return crypto
        .createHash('sha1')
        .update(fs.readFileSync(path.join(libraryDir, ...parts)))
        .digest('hex');
    } catch {
      return null;
    }
  };
  const loadedAgain = (window) =>
    new Promise((resolve) => window.webContents.once('did-finish-load', () => resolve(true)));
  /** On Linux a page that crashes can take minutes to go (see windowCare.ts), so there it is killed */
  const crash = ({ webContents }) => {
    const pid = webContents.getOSProcessId();
    if (process.platform === 'linux' && pid > 0) process.kill(pid, 'SIGKILL');
    else webContents.forcefullyCrashRenderer();
  };
  const within = (promise, ms = 15000) => Promise.race([promise, sleep(ms).then(() => false)]);
  /** A stroke of the fog brush across the middle of the map */
  const stroke = async () => {
    const at = await js(`(() => { const r = document.querySelector('canvas[aria-label="Fog of war"]')
      .getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    const mouse = (type, x) =>
      main.webContents.sendInputEvent({
        type,
        x: Math.round(x),
        y: Math.round(at.y),
        button: 'left',
        clickCount: 1,
        modifiers: type === 'mouseUp' ? [] : ['leftButtonDown'],
      });
    mouse('mouseDown', at.x);
    for (let i = 1; i <= 4; i++) {
      await sleep(30);
      mouse('mouseMove', at.x + i * 15);
    }
    mouse('mouseUp', at.x + 60);
  };
  /** How much fog the middle of the GM window's fog has, 0 to 255 */
  const fogInMiddle = () =>
    js(`(() => { const c = document.querySelector('canvas[aria-label="Fog of war"]');
      return c.getContext('2d').getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data[3]; })()`);

  await ready();

  await section('Started twice', async () => {
    const filesNow = () =>
      fs
        .readdirSync(userData, { recursive: true })
        .filter((name) => /^(library|backups|logs)/.test(name))
        .map((name) => `${name} ${fs.statSync(path.join(userData, name)).mtimeMs}`)
        .sort()
        .join('\n');
    // The backup made at the start is there first, so it isn't taken for the second copy's doing
    await waitFor(() => fs.existsSync(path.join(userData, 'backups')));
    main.minimize();
    await waitFor(() => main.isMinimized(), 3000);
    // Nor what this copy still saves from its start
    let before = filesNow();
    await waitFor(async () => {
      const last = before;
      await sleep(1000);
      before = filesNow();
      return before === last;
    });
    const child = spawn(
      process.execPath,
      [
        ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
        fileURLToPath(import.meta.url),
        '--second',
        userData,
      ],
      { stdio: 'pipe' },
    );
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    const code = await within(new Promise((resolve) => child.on('close', resolve)), 20000);
    check(
      'a second start on the same folder ends by itself, without a window',
      code === 0 && !output.includes('OPENED') && !output.includes('STILL'),
      `code ${code} ${output.trim()}`,
    );
    const after = filesNow();
    check(
      'and writes nothing there',
      after === before,
      after
        .split('\n')
        .filter((line) => !before.includes(line))
        .join('; '),
    );
    check('the first one’s window comes back up', await waitFor(() => !main.isMinimized(), 5000));
  });

  await section('Keeping the TV awake', async () => {
    await press('f');
    await click(`button[title^="Open the player window"], button[title^="Close the player window"]`);
    await playerReady();
    const { debugger: devtools } = player().webContents;
    devtools.attach();
    await devtools.sendCommand('Page.enable');
    await devtools.sendCommand('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.asked = 0; { const request = WakeLock.prototype.request;
        WakeLock.prototype.request = function (kind) { window.asked += 1;
          const lock = request.call(this, kind); lock.then((l) => { window.lock = l; }, () => {}); return lock; }; }`,
    });
    const loaded = loadedAgain(player());
    player().webContents.reload();
    await within(loaded);
    check(
      'the player screen asks for the screen to stay on',
      await waitFor(() => playerJs('window.asked > 0')),
    );
    const before = await playerJs('window.asked');
    await playerJs(`document.dispatchEvent(new Event('visibilitychange')); 0`);
    await sleep(100);
    const held = await playerJs('!!window.lock && !window.lock.released');
    check(
      'and not again while it is granted',
      !held || (await playerJs('window.asked')) === before,
      held ? '' : 'not granted on this computer',
    );
    await playerJs(`(async () => { await window.lock?.release();
      document.dispatchEvent(new Event('visibilitychange')); return 0; })()`);
    check(
      'but again when it shows after the system let go of it',
      await waitFor(async () => (await playerJs('window.asked')) > before),
    );
    devtools.detach();
    await playerReady();
  });

  await section('A screen that goes away', async () => {
    // Long enough for the app to note where both windows belong
    await sleep(1300);
    const first = player();
    connected = [laptop];
    systemMoves(first, laptop.bounds);
    screen.emit('display-removed', {}, tv);
    check('the TV gone, the player screen closes', await waitFor(() => player() === null, 8000));
    check('and the GM is told', await says('It opens there again when the display is back'));
    check('the GM window stays where it was', on(main) === laptop.id);
    await sleep(2500);
    check('nothing opens over the GM window', player() === null);
    connected = [laptop, tv];
    screen.emit('display-added', {}, tv);
    check('the TV back, so is the player screen', await waitFor(() => player() !== null, 8000));
    await playerReady();
    check(
      'with the map on it, and the GM window knowing it is open',
      await waitFor(() => js(`!!document.querySelector('button[title^="Close the player window"]')`)),
    );
    await sleep(3500);

    // The laptop's own screen goes dark (its lid), and the system puts the GM window on the TV
    movedToTop.length = 0;
    connected = [tv];
    systemMoves(main, { ...GM_SPOT, x: 2000 });
    screen.emit('display-removed', {}, laptop);
    check(
      'the GM window moved onto the TV, the player screen covers it at once',
      movedToTop.includes(player()),
    );
    questions.length = 0;
    main.emit('unresponsive');
    check('and nothing is asked on the TV', questions.length === 0);
    await sleep(3600);
    connected = [laptop, tv];
    screen.emit('display-added', {}, laptop);
    check('its own screen back, it goes home', await waitFor(() => on(main) === laptop.id, 8000));
    check(
      'to the place it had',
      JSON.stringify(main.getBounds()) === JSON.stringify(GM_SPOT),
      JSON.stringify(main.getBounds()),
    );
    check('and the player screen stays on the TV', !!player() && on(player()) === tv.id);
    await sleep(3500);
  });

  await section('A window that crashes', async () => {
    // Players see the map again after a crash of their window
    let loaded = loadedAgain(player());
    crash(player());
    check('a player screen that crashes is loaded again', await within(loaded));
    check('and the GM is told', await says('The player screen crashed'));
    await playerReady();

    // The GM window, right after a stroke, before it is on disk
    await press('f');
    await sleep(200);
    await clickText('Brush');
    await sleep(100);
    check('the map starts fogged', (await fogInMiddle()) === 255);
    const sentBefore = fogSent;
    const savedBefore = fileHash('m_alpha', 'fog.png');
    await stroke();
    await waitFor(() => fogSent > sentBefore);
    loaded = loadedAgain(main);
    crash(main);
    check('a GM window that crashes is loaded again', await within(loaded));
    await ready();
    check('and says so', await says('This window crashed and was loaded again'));
    check(
      'a fog stroke not on disk yet is kept',
      (await waitFor(async () => (await fogInMiddle()) === 0)) &&
        fileHash('m_alpha', 'fog.png') !== savedBefore,
    );
    check(
      'and it knows the player screen is open, and its size',
      await waitFor(() =>
        js(
          `!!document.querySelector('button[title^="Close the player window"]') && !!document.querySelector('[aria-label="Player view"]')`,
        ),
      ),
    );

    // While a blackout hides the map: it hangs, and the GM has it loaded again
    await press('b');
    await waitFor(() => lastState?.blackout === true);
    questions.length = 0;
    answer = 0;
    main.emit('unresponsive');
    await sleep(100);
    check(
      'a window that hangs is asked about, on the GM’s window',
      questions.length === 1 &&
        questions[0].window === main &&
        questions[0].buttons.join() === 'Wait,Load it again',
      JSON.stringify(questions.map((question) => question.message)),
    );
    const bare = [];
    const watch = (_event, state) => {
      if (state?.mediaUrl && !state.blackout) bare.push(state.mediaUrl);
    };
    ipcMain.on('player:state', watch);
    answer = 1;
    loaded = loadedAgain(main);
    main.emit('unresponsive');
    check('“Load it again” loads it again', await within(loaded));
    await ready();
    await sleep(500);
    ipcMain.removeListener('player:state', watch);
    check(
      'under a blackout it comes back under a blackout',
      bare.length === 0 &&
        lastState?.blackout === true &&
        !!lastState.mediaUrl &&
        (await playerJs(`!!document.querySelector('[aria-label="Blackout"]')`)),
      JSON.stringify({ bare, blackout: lastState?.blackout }),
    );
    await press('b');

    // The third in a row is one too many
    questions.length = 0;
    answer = 0;
    loaded = loadedAgain(main);
    crash(main);
    check(
      'after the third crash in a row it asks before another try',
      (await waitFor(() => questions.length === 1)) && questions[0].buttons.join() === 'Try again,Quit',
    );
    check('and Try again loads it', await within(loaded));
    await ready();

    for (let i = 0; i < 2 && player(); i++) {
      loaded = Promise.race([
        loadedAgain(player()),
        new Promise((resolve) => player().once('closed', () => resolve(true))),
      ]);
      crash(player());
      await within(loaded);
      await sleep(300);
    }
    check('a player screen that keeps crashing is closed', await waitFor(() => player() === null, 5000));
    check('and the GM is told why', await says('kept crashing'));
  });

  await section('The square size check', async () => {
    await click('button[title^="Open the player window"]');
    await playerReady();
    await press(',', { ctrlKey: true });
    await clickText('Check the square size…');
    const squareSize = () =>
      playerJs(`(() => { const block = document.querySelector('[data-squares]');
        const cells = [...(block?.children ?? [])].map((cell) => cell.getBoundingClientRect());
        return block && { w: cells[0].width, h: cells[0].height, count: cells.length,
          across: new Set(cells.map((cell) => cell.left)).size, down: new Set(cells.map((cell) => cell.top)).size,
          screen: [innerWidth, innerHeight] }; })()`);
    const size = await waitFor(squareSize);
    // 40 inches corner to corner
    const perInch = size && Math.hypot(...size.screen) / 40;
    check(
      '3 × 3 squares show on the player screen, each the grid square size',
      !!size &&
        size.count === 9 &&
        size.across === 3 &&
        size.down === 3 &&
        Math.abs(size.w - perInch) < 0.1 &&
        Math.abs(size.h - perInch) < 0.1,
      JSON.stringify(size),
    );
    for (let i = 0; i < 5; i++) await click('[aria-label="Larger squares"]');
    const larger = await waitFor(async () => {
      const now = await squareSize();
      return now && now.w > size.w && now;
    });
    check(
      'larger squares make the screen’s diagonal smaller, and that is saved',
      Math.abs(larger.w / size.w - 1.01) < 0.004 &&
        (await waitFor(() => Math.abs(readIndex().settings.playerScreenDiagonal - 40 / 1.01) < 0.011)),
      `${readIndex().settings.playerScreenDiagonal}`,
    );
    // Closed while the slider is still held: it never says it was let go
    await js(`(() => { const slider = document.querySelector('input[aria-label="Size of the squares"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(slider, '110');
      slider.dispatchEvent(new Event('input', { bubbles: true })); return 0; })()`);
    await waitFor(async () => (await squareSize()).w > larger.w * 1.05);
    await press('Escape');
    const heldAt = 40 / 1.01 / 1.1;
    check(
      'a slider still held as Settings closes is saved where it was',
      await waitFor(() => readIndex().settings.playerScreenDiagonal < 37),
      `${readIndex().settings.playerScreenDiagonal}, about ${heldAt.toFixed(2)} or ${(40 / 1.1).toFixed(2)}`,
    );
    await press(',', { ctrlKey: true });
    await clickText('Check the square size…');
    await waitFor(squareSize);
    // Typing the diagonal the check started from starts it over
    const typed = readIndex().settings.playerScreenDiagonal;
    await click('[aria-label="Larger squares"]');
    await waitFor(() => readIndex().settings.playerScreenDiagonal !== typed);
    await js(`(() => { const field = [...document.querySelectorAll('label')]
        .find((label) => label.textContent.includes('Screen diagonal')).querySelector('input');
      field.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '${typed}');
      field.dispatchEvent(new Event('input', { bubbles: true })); return 0; })()`);
    await sleep(100);
    // The test window has no focus, so blur() sends no event: send React's focusout itself
    await js(`document.activeElement.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))`);
    check(
      'the first diagonal typed again puts the slider back in its middle',
      await waitFor(() =>
        js(`document.querySelector('input[aria-label="Size of the squares"]')?.value === '100'`),
      ),
    );
    // Two inches to a square, typed while they are shown
    const before = (await squareSize()).w;
    await js(`(() => { const field = [...document.querySelectorAll('label')]
        .find((label) => label.textContent.includes('Grid square size')).querySelector('input');
      field.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '2');
      field.dispatchEvent(new Event('input', { bubbles: true })); return 0; })()`);
    await sleep(100);
    await js(`document.activeElement.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))`);
    check(
      'and they follow the grid square size',
      await waitFor(async () => Math.abs((await squareSize()).w / before - 2) < 0.02),
    );
    // Settings was opened with `typed` inches and squares of 1; both have been changed since
    await click('[aria-label="Larger squares"]');
    await waitFor(() => readIndex().settings.playerScreenDiagonal !== typed);
    check('the sizes from before are shown', await says(`Before: diagonal ${typed}, squares 1`));
    await clickText('Go back');
    check(
      'and Go back brings them back, on the player screen too',
      (await waitFor(
        () => readIndex().settings.playerScreenDiagonal === typed && readIndex().settings.gridSize === 1,
      )) &&
        (await waitFor(async () => Math.abs((await squareSize()).w - before) < 0.1)) &&
        !(await js(`document.body.textContent.includes('Before: diagonal')`)),
      JSON.stringify(readIndex().settings),
    );
    await click('[role="dialog"] [aria-label="Close"]');
    check(
      'closing Settings brings the map back',
      await waitFor(() => playerJs(`!document.querySelector('[data-squares]')`)),
    );
  });

  await section('A grid printed on the map', async () => {
    // The map is plain grey: the pixels read back are given lines every 40
    await js(`(() => { const real = CanvasRenderingContext2D.prototype.getImageData; window.reads = 0;
      CanvasRenderingContext2D.prototype.getImageData = function (x, y, w, h) {
        const image = real.call(this, x, y, w, h);
        if (w !== 800 || h !== 600) return image;
        window.reads += 1;
        for (let i = 0; i < w * h; i++) if ((i % w) % 40 === 0 || Math.floor(i / w) % 40 === 0)
          image.data[i * 4] = image.data[i * 4 + 1] = image.data[i * 4 + 2] = 60;
        return image; }; return 0; })()`);
    const fit = () => js(`document.querySelector('[aria-label="Fit to the image size"]')?.textContent ?? ''`);
    await menu('Set map grid…');
    await sleep(200);
    await press('ArrowRight');
    check(
      'fitting to the image size starts from the grid printed on the map',
      await waitFor(async () => /20 × 15 squares, 40 px/.test(await fit())),
      await fit(),
    );
    check('which is not saved unasked', !readIndex().maps.find((map) => map.id === 'm_alpha').grid);
    await press('Escape');
    await sleep(100);
    await menu('Set map grid…');
    await sleep(200);
    await press('ArrowRight');
    await waitFor(fit);
    check('and is looked for once', (await js('window.reads')) === 1, `${await js('window.reads')} times`);
    await press('Escape');
  });

  await section('Walls from a file', async () => {
    const sceneOf = (id) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(libraryDir, id, 'scene.json'), 'utf8'));
      } catch {
        return null;
      }
    };
    openFile = path.join(userData, 'cellar.json');
    fs.writeFileSync(
      openFile,
      JSON.stringify({
        name: 'Cellar',
        width: 1600,
        height: 1200,
        padding: 0,
        grid: { size: 100 },
        walls: [
          { c: [200, 200, 1000, 200], move: 20, sight: 20, light: 20, door: 0 },
          { c: [1000, 200, 1000, 600], move: 20, sight: 20, light: 20, door: 1, ds: 0 },
        ],
        lights: [],
      }),
    );
    await click('[aria-label="Options for Alpha"]');
    await sleep(200);
    await clickText('Import walls…');
    const imported = await waitFor(() => sceneOf('m_alpha'));
    check(
      'a map without walls takes them from a Foundry scene, at its own size',
      JSON.stringify(imported?.walls) === '[[100,100,500,100]]' && imported.doors.length === 1,
      JSON.stringify(imported),
    );
    check('and the GM is told what came', await says('1 wall, 1 door, 0 windows, 0 lights'));

    await click('[aria-label="Options for Beta"]');
    await sleep(200);
    await clickText('Import walls…');
    check(
      'a map that has walls is asked about first',
      await says('Replace the walls, doors and lights of “Beta”'),
    );
    check('and not changed before the answer', sceneOf('m_beta').walls[0].join() === '400,0,400,600');
    await clickText('Replace');
    check(
      'then its walls are replaced',
      await waitFor(() => sceneOf('m_beta').walls[0].join() === '100,100,500,100'),
    );
    await press('z', { ctrlKey: true });
    check(
      'and one undo brings the old ones back',
      await waitFor(() => sceneOf('m_beta').walls[0].join() === '400,0,400,600'),
      JSON.stringify(sceneOf('m_beta')),
    );
    check('with its door open, as it was', sceneOf('m_beta').doors[0]?.open === true);
    // A house with two floors: the GM says which one the map shows
    const floorWall = (y, level) => ({ c: [200, y, 1000, y], move: 20, sight: 20, levels: [level] });
    fs.writeFileSync(
      openFile,
      JSON.stringify({
        width: 1600,
        height: 1200,
        padding: 0,
        grid: { size: 100 },
        levels: [
          { _id: 'g', name: 'Ground floor', elevation: { bottom: 0 } },
          { _id: 'u', name: 'Upper floor', elevation: { bottom: 20 } },
        ],
        initialLevel: 'g',
        walls: [floorWall(200, 'g'), floorWall(400, 'u')],
        lights: [],
      }),
    );
    await clickText('Import…');
    check('a scene with several levels asks which one the map shows', await says('has several levels'));
    check(
      'with the focus on the one it opens with',
      await js(`document.activeElement.textContent === 'Ground floor'`),
    );
    await clickText('Upper floor');
    await says('Replace the walls, doors and lights of “Beta”');
    await clickText('Replace');
    check(
      'and only that one’s walls come',
      await waitFor(() => JSON.stringify(sceneOf('m_beta').walls) === '[[100,200,500,200]]'),
      JSON.stringify(sceneOf('m_beta')),
    );
    await press('z', { ctrlKey: true });
    await waitFor(() => sceneOf('m_beta').walls[0].join() === '400,0,400,600');
    fs.writeFileSync(openFile, '{"hello": "world"}');
    await clickText('Import…');
    check(
      'a file without walls is refused with a reason',
      await says('There are no walls, doors or lights in'),
    );
  });

  await section('Report a problem', async () => {
    console.error('Failed to import map "C:\\Users\\Someone\\Secret Lair.png": part of the test');
    await js(`window.electronAPI.importMaps(['C:\\\\nowhere\\\\Someone\\'s Secret.png'])`);
    await menu('Report a problem…');
    const shown = (label) => js(`document.querySelector('pre[aria-label="${label}"]')?.textContent ?? ''`);
    const about = await waitFor(() => shown('This computer'));
    const log = await shown('What went wrong lately');
    check('the focus is in the dialog', await js(`!!document.activeElement.closest('[aria-modal="true"]')`));
    check(
      'the report says what the app runs on',
      [app.getVersion(), process.versions.electron, 'Graphics', 'Screen 1', 'Screen 2: 3840 × 2160'].every(
        (part) => about.includes(part),
      ),
      about,
    );
    check(
      'and what went wrong, without names of files or people',
      log.includes('GM window crashed') &&
        log.includes('Failed to import map') &&
        log.includes('Failed to import a map') &&
        !/Someone|Secret/.test(log),
      log.slice(-600),
    );
    saveFile = path.join(userData, 'report.zip');
    await clickText('Save report…');
    await waitFor(() => fs.existsSync(saveFile));
    check('the GM hears it is saved', await says('Saved “report.zip”'));
    const entries = await new Promise((resolve, reject) =>
      yauzl.open(saveFile, { lazyEntries: true }, (error, zip) => {
        if (error) return reject(error);
        const found = {};
        zip.on('end', () => resolve(found));
        zip.on('entry', (entry) =>
          zip.openReadStream(entry, async (failed, stream) => {
            if (failed) return reject(failed);
            const parts = [];
            for await (const part of stream) parts.push(part);
            found[entry.fileName] = Buffer.concat(parts).toString('utf8').trim();
            zip.readEntry();
          }),
        );
        zip.readEntry();
      }),
    );
    check(
      'the zip holds exactly what was shown',
      Object.keys(entries).sort().join() === 'about.txt,log.txt' &&
        entries['about.txt'] === about.trim() &&
        entries['log.txt'] === log.trim(),
      Object.keys(entries).join(),
    );
    await press('Escape');
  });

  await section('Backups', async () => {
    // The one made at the start, before anything above
    await click('[aria-label="Options for Alpha"]');
    await sleep(200);
    await clickText('Rename');
    await sleep(200);
    await js(`window.electronAPI.renameMap('m_alpha', 'Changed since')`);
    await press('Escape');
    await menu('Backups…');
    const rows = `[...document.querySelectorAll('ul[aria-label="Backups"] li')]`;
    check('the backup made at the start is listed', await waitFor(() => js(`${rows}.length === 1`)));
    check('with what is in it', await js(`${rows}[0].textContent.includes('2 maps and 0 handouts')`));
    const loaded = loadedAgain(main);
    await clickText('Restore…');
    await says('Go back to the library as it was');
    await clickText('Restore');
    check('restoring loads the window again', await within(loaded));
    check('and says so', await says('The library is as it was in the backup'));
    await ready();
    const index = readIndex();
    check(
      'the names, the fog and the walls are as they were',
      index.maps.find((map) => map.id === 'm_alpha').name === 'Alpha' &&
        !fs.existsSync(path.join(libraryDir, 'm_alpha', 'scene.json')) &&
        (await fogInMiddle()) === 255,
    );
    await menu('Backups…');
    check('the library from before is in the list now', await waitFor(() => js(`${rows}.length === 2`)));
    await press('Escape');
  });

  await section('Starting again while something covers the map', async () => {
    answer = 0;
    if (!player()) await click('button[title^="Open the player window"]');
    await playerReady();
    /** Every state sent from now on that shows a map uncovered */
    const watchBare = () => {
      const bare = [];
      const watch = (_event, state) => {
        if (state?.mediaUrl && !state.blackout) bare.push(state.mediaUrl);
      };
      ipcMain.on('player:state', watch);
      return () => {
        ipcMain.removeListener('player:state', watch);
        return bare;
      };
    };
    const blackoutShown = () => playerJs(`!!document.querySelector('[aria-label="Blackout"]')`);
    const startAgain = async (how) => {
      const stop = watchBare();
      const loaded = loadedAgain(main);
      await how();
      await within(loaded);
      await ready();
      await waitFor(() => !!lastState?.mediaUrl);
      await sleep(500);
      return stop();
    };
    // Ctrl+R in the GM window
    const reload = () => startAgain(() => js('window.electronAPI.reloadWindow()'));
    const restore = async () => {
      await menu('Backups…');
      await clickText('Restore…');
      await says('Go back to the library as it was');
      return startAgain(() => clickText('Restore'));
    };
    if (lastState?.blackout) await press('b');
    await waitFor(() => lastState?.blackout === false);
    await reload();
    check(
      'Ctrl+R with nothing over the map leaves it on the players’ screen, and says nothing',
      lastState.blackout === false &&
        !(await blackoutShown()) &&
        !(await js(`document.body.textContent.includes('Players see a blackout')`)),
    );
    await press('b');
    await waitFor(() => lastState?.blackout === true);
    let bare = await reload();
    check(
      'Ctrl+R under a blackout leaves the players’ screen black',
      bare.length === 0 && lastState.blackout && (await blackoutShown()),
      JSON.stringify({ bare, blackout: lastState.blackout }),
    );
    check('which the GM is told', await says('Players see a blackout, as something covered their map'));
    if (!lastState.blackout) await press('b');
    await waitFor(() => lastState?.blackout === true);
    bare = await restore();
    check(
      'a backup restored under a blackout leaves the players’ screen black',
      bare.length === 0 && lastState.blackout && (await blackoutShown()),
      JSON.stringify(bare),
    );
    check('and the GM is told', await says('Players see a blackout, as something covered their map'));

    /** Held on one map, while the GM gets the other ready; the id of the one players see */
    const holdAndLoadOther = async () => {
      if (lastState?.blackout) await press('b');
      await waitFor(() => lastState?.blackout === false);
      // By id: a restored library can have either map under an earlier name
      const [heldId, nextId] = lastState.mediaUrl.includes('m_alpha')
        ? ['m_alpha', 'm_beta']
        : ['m_beta', 'm_alpha'];
      const nextName = readIndex().maps.find((map) => map.id === nextId).name;
      await press('h');
      await sleep(200);
      await click(`[aria-label="Options for ${nextName}"]`);
      await sleep(200);
      await clickText('Load');
      await waitFor(() => lastState?.mediaUrl?.includes(nextId));
      await ready();
      return heldId;
    };
    const heldId = await holdAndLoadOther();
    check(
      'while held, players still see the first map',
      await waitFor(() => playerJs(`document.querySelector('main img').src.includes('${heldId}')`)),
    );
    bare = await reload();
    check(
      'Ctrl+R under Hold doesn’t show the map got ready',
      bare.length === 0 && lastState.blackout && (await blackoutShown()),
      JSON.stringify({ bare, blackout: lastState.blackout }),
    );
    await holdAndLoadOther();
    bare = await restore();
    check(
      'nor does one restored under Hold show the map got ready',
      bare.length === 0 && lastState.blackout && (await blackoutShown()),
      JSON.stringify(bare),
    );

    // Two crashes in quick succession: at the first word from the page loaded again
    const stop = watchBare();
    let loaded = loadedAgain(main);
    ipcMain.once('player:state', () => crash(main));
    crash(main);
    await within(loaded, 5000);
    loaded = loadedAgain(main);
    await ready();
    await waitFor(() => !!lastState?.mediaUrl);
    await sleep(500);
    bare = stop();
    check(
      'a second crash before it is all back doesn’t lose the blackout',
      bare.length === 0 && lastState.blackout && (await blackoutShown()),
      JSON.stringify({ bare, blackout: lastState.blackout }),
    );
  });

  app.exit(summary());
});
