// Frames report: whether the player screen draws late when its window lies
// above the GM window. On Windows the two are stacked even when they are on
// different screens, and the one beneath may be held back by the one above.
// Shows a video map, moves the mouse over the GM window, and counts the
// player screen's late and dropped frames with either window on top, turn by
// turn, so a change in the computer's load doesn't pass for a difference.
//
//   npm run frames -- <video map>                 with the TV connected; about a minute
//   npm run frames -- <video map> --seconds 5     shorter turns
//
// With a single screen the player window covers the GM window, which says
// nothing about a TV: it stops, unless --one-screen is given to try the
// script itself. Uses a scratch userData directory, so your real library is
// untouched.

import { app, BrowserWindow, screen } from 'electron';
import path from 'node:path';
import { driver, sleep, waitFor } from './app-driver.mjs';
import { scratchDir } from './scratch-dir.mjs';

const args = process.argv.slice(process.argv.findIndex((arg) => arg.endsWith('frames-report.mjs')) + 1);
const secondsAt = args.indexOf('--seconds');
const SECONDS = secondsAt >= 0 ? Number(args[secondsAt + 1]) : 8;
const video = args.find((arg, index) => !arg.startsWith('--') && index !== secondsAt + 1);
/** Each order this many times, the order that starts changing each time */
const ROUNDS = 3;

// Its own folder first: the app takes its one-copy lock on it as it loads
app.setPath('userData', path.join(scratchDir('frames'), 'userData'));
await import('../dist-electron/main.js'); // must load before `ready` (registers the media protocol)

app.whenReady().then(async () => {
  try {
    await run();
  } catch (err) {
    console.error(err);
  }
  for (const window of BrowserWindow.getAllWindows()) window.destroy();
  app.exit(0);
});

async function run() {
  if (!video) return console.log('Give a WebM map: npm run frames -- <video map> [--seconds 8]');
  const displays = screen.getAllDisplays();
  if (displays.length < 2 && !args.includes('--one-screen')) {
    return console.log('Connect the TV first: this compares two windows on two screens.');
  }
  const main = await waitFor(() => BrowserWindow.getAllWindows()[0]);
  const { js } = driver(main);
  await waitFor(() => js(`!!document.querySelector('[aria-label="Zoom percentage"]')`));
  const added = await js(`window.electronAPI.importMaps([${JSON.stringify(path.resolve(video))}])`);
  if (!added.firstMap) return console.log('That file couldn’t be added as a map.');
  await js(
    `window.electronAPI.saveSettings({ currentMapId: ${JSON.stringify(added.firstMap.id)}, showWelcome: false })`,
  );
  const loaded = new Promise((resolve) => main.webContents.once('did-finish-load', resolve));
  main.webContents.reload();
  await loaded;
  await js('window.electronAPI.openPlayerWindow()');
  const player = await waitFor(() => BrowserWindow.getAllWindows().find((window) => window !== main));
  const inPlayer = (code) => player.webContents.executeJavaScript(code);
  const playing = await waitFor(
    () =>
      inPlayer(`(() => { const v = document.querySelector('video'); return !!v && v.currentTime > 0.5; })()`),
    20000,
  );
  if (!playing) return console.log('The map isn’t playing as a video on the player screen.');
  const hz = screen.getDisplayMatching(player.getBounds()).displayFrequency || 60;

  /** One turn: the player screen's frames, while the mouse moves over the GM window */
  const measure = async () => {
    await sleep(500);
    const counting = inPlayer(`new Promise((resolve) => {
      const video = document.querySelector('video');
      const before = video.getVideoPlaybackQuality();
      const gaps = []; let last = performance.now(); const end = last + ${SECONDS * 1000};
      const frame = (now) => { gaps.push(now - last); last = now;
        if (now < end) return requestAnimationFrame(frame);
        const after = video.getVideoPlaybackQuality();
        resolve({ gaps: gaps.slice(1), dropped: after.droppedVideoFrames - before.droppedVideoFrames,
          shown: after.totalVideoFrames - before.totalVideoFrames }); };
      requestAnimationFrame(frame); })`);
    let done = false;
    void counting.finally(() => (done = true));
    const [width, height] = main.getContentSize();
    for (let i = 0; !done; i++) {
      main.webContents.sendInputEvent({
        type: 'mouseMove',
        x: Math.round(width * (0.6 + 0.2 * Math.cos(i / 20))),
        y: Math.round(height * (0.5 + 0.2 * Math.sin(i / 20))),
      });
      await sleep(16);
    }
    const { gaps, dropped, shown } = await counting;
    const late = gaps.filter((gap) => gap > 1500 / hz).length;
    return {
      late: (100 * late) / gaps.length,
      dropped: (100 * dropped) / Math.max(1, shown),
      worst: Math.max(...gaps),
    };
  };

  const orders = [
    { name: 'player window on top', window: player, turns: [] },
    { name: 'GM window on top', window: main, turns: [] },
  ];
  for (let round = 0; round < ROUNDS; round++) {
    for (const order of round % 2 === 0 ? orders : [...orders].reverse()) {
      order.window.moveTop();
      order.turns.push(await measure());
    }
  }
  console.log(
    `\n${path.basename(video)}, player screen at ${Math.round(hz)} Hz, ${ROUNDS} turns of ${SECONDS} s each\n`,
  );
  const percent = (value) => `${value.toFixed(1)} %`;
  for (const { name, turns } of orders) {
    const list = (key) => turns.map((turn) => percent(turn[key])).join(', ');
    console.log(`${name}`);
    console.log(`  late frames     ${list('late')}`);
    console.log(`  dropped video   ${list('dropped')}`);
    console.log(`  longest wait    ${turns.map((turn) => `${Math.round(turn.worst)} ms`).join(', ')}\n`);
  }
  console.log(
    'Only a difference that holds in every turn, and is larger than that between turns, means anything.',
  );
}
