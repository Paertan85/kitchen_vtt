// What the scripts that drive the real app share (test-app.mjs, cpu-report.mjs
// and memory-report.mjs): windows that keep drawing, waiting for a result,
// and pressing buttons. It never loads the app itself: memory-report.mjs has
// something to put in place before it does.

import { app, BrowserWindow, screen } from 'electron';
import zlib from 'node:zlib';

// Keep animation frames running when other windows cover the windows driven
// (Windows otherwise marks them occluded and pauses requestAnimationFrame)
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
// A window another one covers completely is hidden, which holds back its
// animation frames and mouse moves until it shows again. On the small screen
// of a macOS runner the player window covers the GM window, so the windows
// keep rendering whatever covers them.
app.on('browser-window-created', (_event, window) => window.webContents.setBackgroundThrottling(false));

/** The files a map can be, by extension: a damaged or misnamed one is still tried */
export const MAP_FILE = /\.(png|jpe?g|gif|webp|bmp|webm|dd2vtt|uvtt|df2vtt)$/i;

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The line of the script that called into this file, as test-app.mjs:123. */
function callerLine(stack) {
  const line = stack
    .split('\n')
    .slice(1)
    .find((entry) => !entry.includes('app-driver.mjs') && /\.mjs:\d+/.test(entry));
  const found = line && /([^/\\]+\.mjs):(\d+)/.exec(line);
  return found ? `${found[1]}:${found[2]}` : 'an unknown line';
}

/**
 * Wait for `condition` to give something truthy, and return it: a slow CI
 * machine gets up to `timeoutMs`, a fast one doesn't wait at all. A condition
 * that throws (an element not drawn yet) counts as not yet. On a timeout the
 * last value is returned, and a line says where it was waited for, and why.
 */
export async function waitFor(condition, timeoutMs = 10000, everyMs = 25) {
  const { stack } = new Error();
  const end = Date.now() + timeoutMs;
  for (;;) {
    let value = null;
    let error = null;
    try {
      value = await condition();
    } catch (err) {
      error = err;
    }
    if (value) return value;
    if (Date.now() > end) {
      const why = error ? `it threw ${error.message ?? error}` : `it was ${JSON.stringify(value)}`;
      console.log(`      waited ${timeoutMs / 1000} s at ${callerLine(stack)}: ${why}`);
      return value;
    }
    await sleep(everyMs);
  }
}

/** Once `window` has loaded its page. */
export const pageLoaded = (window) =>
  window.webContents.isLoading()
    ? new Promise((resolve) => window.webContents.once('did-finish-load', resolve))
    : Promise.resolve();

/** Code run and buttons pressed in the GM window, `gm`, or another one given. */
export function driver(gm) {
  const js = (code, target = gm) => target.webContents.executeJavaScript(code);
  /** Click the element `find` (code) gives, once it is there; an error naming it if it never is. */
  const clickFound = async (find, name) => {
    const clicked = await waitFor(() =>
      js(`(() => { const el = ${find}; if (!el) return false; el.click(); return true; })()`),
    );
    if (!clicked) throw new Error(`There was no ${name} to click (${callerLine(new Error().stack)})`);
  };
  return {
    js,
    /**
     * Two animation frames in the GM window: for the result of an event sent
     * from the page itself to show. Input sent by the system takes a real pause
     */
    settle: () => js('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))'),
    click: (selector) => clickFound(`document.querySelector(${JSON.stringify(selector)})`, selector),
    clickText: (text) =>
      clickFound(
        `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)})`,
        `“${text}” button`,
      ),
  };
}

/** A solid grey RGB PNG, built by hand so it can be made before `ready`. */
export function makePng(width, height, grey = 150) {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = (bytes) => {
    let c = 0xffffffff;
    for (const byte of bytes) c = table[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  const rows = Buffer.alloc((width * 3 + 1) * height, grey);
  for (let y = 0; y < height; y++) rows[y * (width * 3 + 1)] = 0; // filter: none
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ─── For the reports ──────────────────────────────────────────────────────────

/** The options given to `script` on the command line, and `option(name)` for the value after one. */
export function commandLine(script) {
  const args = process.argv.slice(process.argv.findIndex((arg) => arg.endsWith(script)) + 1);
  const option = (name) => {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1] : undefined;
  };
  return { args, option };
}

/** The GM window, once its page can be used. */
export async function readyGmWindow() {
  await sleep(500);
  const gm = BrowserWindow.getAllWindows()[0];
  await pageLoaded(gm);
  await waitFor(() => driver(gm).js('!!window.electronAPI'), 10000, 100);
  return gm;
}

/** The player window, opened from the GM window. */
export async function openPlayerWindow(gm) {
  await driver(gm).js('window.electronAPI.openPlayerWindow()');
  const player = await waitFor(() => BrowserWindow.getAllWindows().find((window) => window !== gm));
  await pageLoaded(player);
  await sleep(1500);
  return player;
}

/** Reload the GM window, for its library to show what was imported, with no map open; returns the library. */
export async function reloadWithNothingOpen(gm) {
  const { js } = driver(gm);
  await js(`window.electronAPI.saveSettings({ showWelcome: false, currentMapId: null })`);
  gm.webContents.reload();
  await sleep(300);
  await pageLoaded(gm);
  await sleep(1500);
  return js('window.electronAPI.loadLibrary()');
}

/** As at the table: the GM window full screen, and the player window on another display if there is one. */
export async function fullScreen(gm, player) {
  const main = screen.getPrimaryDisplay();
  const other = screen.getAllDisplays().find((display) => display.id !== main.id);
  const pixels = ({ size, scaleFactor }) =>
    `${Math.round(size.width * scaleFactor)}×${Math.round(size.height * scaleFactor)}`;
  if (player && other) {
    player.setBounds(other.workArea);
    player.setFullScreen(true);
    console.log(`Player window full screen on ${pixels(other)}`);
  } else if (player) {
    console.log('Only one display: the player window stays a window');
  }
  gm.setFullScreen(true);
  console.log(`GM window full screen on ${pixels(main)}`);
  await sleep(2000);
}

/** Run a report once the app is ready, then quit it (the scratch folder goes once it has). */
export function runReport(run) {
  void app.whenReady().then(async () => {
    let failed = false;
    try {
      await run();
    } catch (err) {
      failed = true;
      console.error(err);
    }
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
    app.exit(failed ? 1 : 0);
  });
}

/** Say which files the library didn't take. */
export function reportSkipped({ skipped }) {
  if (skipped.length) console.log(`Skipped (not a map Kitchen VTT can open): ${skipped.join(', ')}`);
}
