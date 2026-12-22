// Tests for the on-disk map library (electron/library.ts).
//
// Runs inside Electron because the library uses app.getPath and nativeImage.
// `npm test` bundles library.ts with esbuild first, then runs this file:
//
//   npm test                 (Linux CI: xvfb-run -a npm test)
//
// Each run uses a scratch userData directory, so your real library is untouched.

import { app, nativeImage } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { scratchDir } from './scratch-dir.mjs';
import yauzl from 'yauzl';
import yazl from 'yazl';
import Ajv2020 from 'ajv/dist/2020.js';

const results = [];
const check = (name, pass, detail = '') => {
  results.push({ name, pass, detail });
  const line = `${name}${detail ? ` — ${detail}` : ''}`;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${line}`);
  // On GitHub, a failed check is also named in the run's summary
  if (!pass && process.env.GITHUB_ACTIONS) {
    console.log(`::error title=Library test failed::${line.replace(/%/g, '%25').replace(/\r?\n/g, '%0A')}`);
  }
};

const exists = (p) =>
  fs.access(p).then(
    () => true,
    () => false,
  );

/** A solid-colour PNG, or a fog mask that is opaque on the left half. */
function makePng({ width = 64, height = 64, rgb = [0, 0, 0], leftHalfOnly = false } = {}) {
  const raw = Buffer.alloc(4 * width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      raw[i] = rgb[2];
      raw[i + 1] = rgb[1];
      raw[i + 2] = rgb[0]; // BGRA
      raw[i + 3] = leftHalfOnly && x >= width / 2 ? 0 : 255;
    }
  }
  return nativeImage.createFromBitmap(raw, { width, height }).toPNG();
}

app.whenReady().then(async () => {
  const tmp = scratchDir('test');
  app.setPath('userData', tmp);
  const lib = await import('../dist-electron/library.test.mjs');
  const gridLib = await import('../dist-electron/grid.test.mjs');
  const videoLib = await import('../dist-electron/video.test.mjs');
  const saveLib = await import('../dist-electron/delayedSave.test.mjs');
  const areasLib = await import('../dist-electron/areas.test.mjs');
  const roomsLib = await import('../dist-electron/rooms.test.mjs');
  const markersLib = await import('../dist-electron/markers.test.mjs');
  const tokensLib = await import('../dist-electron/tokens.test.mjs');
  const rectLib = await import('../dist-electron/rect.test.mjs');
  const geometryLib = await import('../dist-electron/geometry.test.mjs');
  const shortcutsLib = await import('../dist-electron/shortcuts.test.mjs');
  const textLib = await import('../dist-electron/textScreen.test.mjs');
  const hintsLib = await import('../dist-electron/loadingHints.test.mjs');
  const placementLib = await import('../dist-electron/playerPlacement.test.mjs');
  const lightingLib = await import('../dist-electron/lighting.test.mjs');
  const sceneLib = await import('../dist-electron/scene.test.mjs');
  const settingsLib = await import('../dist-electron/settings.test.mjs');
  const fixtures = path.join(tmp, 'fixtures');
  await fs.mkdir(fixtures, { recursive: true });
  const fixture = async (name, bytes) => {
    const p = path.join(fixtures, name);
    await fs.writeFile(p, bytes);
    return p;
  };

  try {
    // ── Import ───────────────────────────────────────────────────────────────
    // By default a new map starts revealed: it gets a fog mask that hides nothing
    check(
      'Cover new maps in fog is off until turned on',
      (await lib.loadSnapshot()).settings.fogNewMaps === false &&
        (await lib.saveSettings({ fogNewMaps: 'yes' })) === false,
    );
    check(
      'the fog tools stop at windows until Fog passes through windows is turned on',
      (await lib.loadSnapshot()).settings.fogThroughWindows === false &&
        (await lib.saveSettings({ fogThroughWindows: 1 })) === false,
    );
    const open = await lib.addMap(await fixture('open.png', makePng()));
    const openFog = await lib.loadMapFog(open.id);
    const openMask = openFog
      ? nativeImage.createFromBuffer(Buffer.from(openFog.split(',')[1], 'base64'))
      : null;
    check(
      'a new map starts revealed: its fog mask hides nothing',
      open.hasFog &&
        !!openMask &&
        !openMask.isEmpty() &&
        openMask.toBitmap().every((byte) => byte === 0) &&
        (await lib.loadSnapshot()).maps.find((m) => m.id === open.id)?.hasFog === true,
    );
    await lib.removeMap(open.id);
    // With the setting on, a new map gets no mask, so it starts fully fogged.
    // The maps below start that way.
    await lib.saveSettings({ fogNewMaps: true });

    const a = await lib.addMap(await fixture('alpha.png', makePng({ rgb: [40, 80, 160] })));
    check('addImage returns an entry', !!a, a ? `id=${a.id}` : 'null');
    check('dimensions are read', a.width === 64 && a.height === 64, `${a.width}x${a.height}`);
    check('name comes from the filename', a.name === 'alpha', a.name);
    check('a thumbnail is generated', await exists(path.join(tmp, 'library', a.id, 'thumb.png')));
    check(
      'with Cover new maps in fog on: zoom 1 and no fog mask, so it starts fully fogged',
      a.zoom === 1 && a.hasFog === false && !(await exists(path.join(tmp, 'library', a.id, 'fog.png'))),
    );

    const b = await lib.addMap(await fixture('beta.png', makePng({ rgb: [30, 110, 60] })));
    check('ids are unique', a.id !== b.id);
    check(
      'rejects files that are not images',
      (await lib.addMap(await fixture('notes.png', 'definitely not an image'))) === null,
    );

    const snap = await lib.loadSnapshot();
    check(
      'snapshot lists both maps, newest first',
      snap.maps.length === 2 && snap.maps[0].id === b.id,
      `got ${snap.maps.length}`,
    );
    // Which map is loaded is the GM window's to say: adding maps leaves it alone
    check('adding maps doesn’t change the current map', snap.settings.currentMapId === null);
    check('image file resolves on disk', !!(await lib.resolveMapMediaPath(a.id)));
    check('thumbnail reloads', !!(await lib.loadMapThumb(a.id))?.startsWith('data:image/png'));

    // ── Fog ──────────────────────────────────────────────────────────────────
    const fogUrl = `data:image/png;base64,${makePng({ rgb: [9, 9, 11], leftHalfOnly: true }).toString('base64')}`;
    check('saveMapFog succeeds', (await lib.saveMapFog(a.id, fogUrl)) === true);
    const fogBack = await lib.loadMapFog(a.id);
    const bitmap = nativeImage.createFromBuffer(Buffer.from(fogBack.split(',')[1], 'base64')).toBitmap();
    let opaqueLeft = 0;
    let clearRight = 0;
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        const alpha = bitmap[(y * 64 + x) * 4 + 3];
        if (x < 32 && alpha === 255) opaqueLeft++;
        if (x >= 32 && alpha === 0) clearRight++;
      }
    }
    check(
      'fog mask round-trips losslessly',
      opaqueLeft === 2048 && clearRight === 2048,
      `${opaqueLeft}/${clearRight}`,
    );
    check('hasFog flag is set', (await lib.loadSnapshot()).maps.find((m) => m.id === a.id).hasFog === true);
    check(
      'saveMapFog rejects data that is not a PNG',
      (await lib.saveMapFog(a.id, 'data:image/png;base64,aGVsbG8=')) === false,
    );

    // A fog file cut short (a crash or power loss while it was written) would
    // show part of the map revealed: it is treated as unreadable instead
    const fogBytes = Buffer.from(fogUrl.split(',')[1], 'base64');
    const fogFile = path.join(tmp, 'library', a.id, 'fog.png');
    check(
      'saveMapFog rejects a PNG cut short',
      (await lib.saveMapFog(
        a.id,
        `data:image/png;base64,${fogBytes.subarray(0, -20).toString('base64')}`,
      )) === false,
    );
    check(
      'saving fog leaves no temporary file behind',
      (await fs.readdir(path.join(tmp, 'library', a.id))).every((name) => !name.endsWith('.tmp')),
    );
    await fs.writeFile(fogFile, fogBytes.subarray(0, Math.floor(fogBytes.length / 2)));
    check('a fog file cut short loads as no fog', (await lib.loadMapFog(a.id)) === null);
    const zeroTail = Buffer.from(fogBytes);
    zeroTail.fill(0, Math.floor(zeroTail.length / 2));
    await fs.writeFile(fogFile, zeroTail);
    check('a fog file ending in zeros loads as no fog', (await lib.loadMapFog(a.id)) === null);
    await lib.saveMapFog(a.id, fogUrl);
    check('a complete fog file loads again', (await lib.loadMapFog(a.id)) === fogUrl);

    // ── Delayed saves ────────────────────────────────────────────────────────
    {
      const writes = [];
      let release;
      let running = 0;
      let overlapped = false;
      const saver = saveLib.delayedMapSave(
        'test',
        async (mapId, value) => {
          running += 1;
          if (running > 1) overlapped = true;
          await new Promise((resolve) => (release = resolve));
          writes.push(`${mapId}:${value}`);
          running -= 1;
          return true;
        },
        20,
      );
      saver.schedule('m1', 'a');
      await new Promise((resolve) => setTimeout(resolve, 60)); // the timer fires: 'a' is being written
      check('a save being written counts as busy', saver.isBusy() === true);
      let flushed = false;
      const flushing = saver.flushFor('m1').then(() => (flushed = true));
      await new Promise((resolve) => setTimeout(resolve, 20));
      check('flushFor waits for a save already being written', flushed === false);
      saver.schedule('m1', 'b');
      void saver.flush();
      release();
      await new Promise((resolve) => setTimeout(resolve, 10));
      release();
      await flushing;
      await saver.flush();
      check('saves are written in order, never two at once', writes.join() === 'm1:a,m1:b' && !overlapped);
      check('and the saver is idle once they are done', saver.isBusy() === false);
    }
    {
      // A fog change on one map, then on another within the delay (a quick
      // map switch): the first map's change is written, not dropped
      const writes = [];
      const saver = saveLib.delayedMapSave(
        'test',
        async (mapId, value) => {
          writes.push(`${mapId}:${value}`);
          return true;
        },
        60_000,
      );
      saver.schedule('m1', 'a');
      saver.schedule('m2', 'b');
      saver.schedule('m2', 'c');
      await saver.flush();
      check(
        'a waiting save is written when another map’s change arrives; the later map keeps only its last',
        writes.join() === 'm1:a,m2:c',
        writes.join(),
      );
    }

    {
      // A change that can't be written (a full disk, a locked file) is kept
      let full = true;
      const writes = [];
      const reported = [];
      const saver = saveLib.delayedMapSave(
        'test',
        async (mapId, value) => {
          if (full) throw new Error('the disk is full (part of the test)');
          writes.push(`${mapId}:${value}`);
          return mapId !== 'gone';
        },
        60_000,
        (mapId) => reported.push(mapId),
      );
      saver.schedule('m1', 'a');
      await saver.flush();
      check(
        'a save that fails is reported, and its change is kept',
        reported.join() === 'm1' && saver.isBusy() && saver.unsaved('m1')?.value === 'a',
      );
      await saver.flushFor('m1');
      check('failing again on a retry isn’t reported again', reported.join() === 'm1' && saver.isBusy());
      full = false;
      saver.schedule('m2', 'b');
      await saver.flush();
      check(
        'and it is written with the next save',
        writes.join() === 'm1:a,m2:b' && !saver.isBusy() && saver.unsaved('m1') === null,
        writes.join(),
      );
      full = true;
      saver.schedule('m1', 'c');
      await saver.flush();
      saver.schedule('m1', 'd');
      full = false;
      await saver.flush();
      check('a newer change takes the place of one that failed', writes.join() === 'm1:a,m2:b,m1:d');
      saver.schedule('gone', 'e');
      await saver.flush();
      check('a change to a map that is gone isn’t kept', !saver.isBusy() && saver.unsaved('gone') === null);
    }
    {
      // A folder in a file's place fails to read and to be replaced on every
      // system, as a file another program holds does
      const files = path.join(tmp, 'library', a.id);
      const throws = (promise) =>
        promise.then(
          () => false,
          () => true,
        );
      const fogFile = path.join(files, 'fog.png');
      const fogKept = await fs.readFile(fogFile);
      await fs.rm(fogFile);
      check('a map without a fog file has no fog, without an error', (await lib.loadMapFog(a.id)) === null);
      const refused = [];
      for (const [name, load] of [
        ['fog.png', lib.loadMapFog],
        ['effects.png', lib.loadMapEffects],
        ['scene.json', lib.loadMapScene],
      ]) {
        await fs.mkdir(path.join(files, name));
        if (await throws(load(a.id))) refused.push(name);
      }
      check(
        'fog, effects or walls that are there but can’t be read are an error, not “none”',
        refused.length === 3,
        refused.join(),
      );
      check('fog that can’t be written is an error', await throws(lib.saveMapFog(a.id, fogUrl)));
      for (const name of ['fog.png', 'effects.png', 'scene.json']) await fs.rmdir(path.join(files, name));
      await fs.writeFile(fogFile, fogKept);
      // Held for a moment by a virus scanner: read again
      const { readFile } = fs;
      let held = 2;
      fs.readFile = (file, ...rest) =>
        file === fogFile && held-- > 0
          ? Promise.reject(Object.assign(new Error('busy'), { code: 'EBUSY' }))
          : readFile(file, ...rest);
      try {
        const read = await lib.loadMapFog(a.id);
        check('fog another program holds for a moment is read all the same', !!read && held < 0);
      } finally {
        fs.readFile = readFile;
      }
    }

    // ── View state ───────────────────────────────────────────────────────────
    await lib.saveMapView(a.id, {
      zoom: 2.5,
      pan: { x: 123, y: 456 },
      rotation: 450,
      mirrorHorizontal: true,
      mirrorVertical: false,
    });
    let aMeta = (await lib.loadSnapshot()).maps.find((m) => m.id === a.id);
    check('zoom and pan persist', aMeta.zoom === 2.5 && aMeta.pan.x === 123 && aMeta.pan.y === 456);
    check('rotation is normalised to 0-359', aMeta.rotation === 90, String(aMeta.rotation));
    check('mirroring persists', aMeta.mirrorHorizontal === true && aMeta.mirrorVertical === false);
    await lib.saveMapView(a.id, {
      zoom: 3,
      pan: null,
      rotation: 0,
      mirrorHorizontal: false,
      mirrorVertical: false,
    });
    aMeta = (await lib.loadSnapshot()).maps.find((m) => m.id === a.id);
    check(
      'a null pan keeps the saved pan',
      aMeta.zoom === 3 && aMeta.pan.x === 123,
      JSON.stringify(aMeta.pan),
    );
    check(
      'rejects a non-finite zoom',
      (await lib.saveMapView(a.id, {
        zoom: NaN,
        pan: null,
        rotation: 0,
        mirrorHorizontal: false,
        mirrorVertical: false,
      })) === false,
    );
    check(
      "other maps' view state is untouched",
      (await lib.loadSnapshot()).maps.find((m) => m.id === b.id).zoom === 1,
    );

    // ── Concurrent writes (regression: saves used to overwrite each other) ──
    await Promise.all([
      lib.saveMapView(a.id, {
        zoom: 4,
        pan: { x: 1, y: 2 },
        rotation: 180,
        mirrorHorizontal: false,
        mirrorVertical: true,
      }),
      lib.saveSettings({ currentMapId: a.id }),
      lib.saveSettings({ playerScreenDiagonal: 32, gridSize: 2 }),
      lib.renameMap(b.id, 'Renamed concurrently'),
      lib.saveMapFog(b.id, fogUrl),
    ]);
    const conc = await lib.loadSnapshot();
    const concA = conc.maps.find((m) => m.id === a.id);
    const concB = conc.maps.find((m) => m.id === b.id);
    check('concurrent: view state kept', concA.zoom === 4 && concA.rotation === 180 && concA.mirrorVertical);
    check(
      'concurrent: both settings patches kept',
      conc.settings.currentMapId === a.id && conc.settings.playerScreenDiagonal === 32,
    );
    check('concurrent: rename kept', concB.name === 'Renamed concurrently', concB.name);
    check('concurrent: fog flag kept', concB.hasFog === true);
    const leftovers = (await fs.readdir(path.join(tmp, 'library'))).filter((f) => f.endsWith('.tmp'));
    check('no temp files left behind', leftovers.length === 0, leftovers.join(', '));

    // Quitting waits for an index write on its way: the GM window's last view
    // save arrives as it closes, and nothing else would wait for it
    {
      check('the index is idle between saves', !lib.isIndexBusy());
      const saving = lib.saveMapView(a.id, { ...concA, zoom: 3.5 });
      const busy = lib.isIndexBusy();
      await lib.whenIndexIdle();
      const onDisk = JSON.parse(await fs.readFile(path.join(tmp, 'library', 'index.json'), 'utf8'));
      check(
        'a save just sent counts as busy until it is on disk',
        busy && !lib.isIndexBusy() && onDisk.maps.find((m) => m.id === a.id)?.zoom === 3.5,
      );
      await saving;
    }

    // ── Settings whitelist ───────────────────────────────────────────────────
    await lib.saveSettings({ gridSize: 5, mapOrder: ['bogus'], somethingElse: 1 });
    const settings = (await lib.loadSnapshot()).settings;
    check('known settings are saved', settings.gridSize === 5);
    check('rejects a non-positive grid size', (await lib.saveSettings({ gridSize: -1 })) === false);
    await lib.saveSettings({ playerScreenDiagonal: null });
    check(
      'the screen diagonal can be cleared',
      (await lib.loadSnapshot()).settings.playerScreenDiagonal === null,
    );
    check('unknown keys and mapOrder are ignored', !('somethingElse' in settings) && !settings.mapOrder);
    check('rejects an unsafe currentMapId', (await lib.saveSettings({ currentMapId: '../evil' })) === false);
    {
      const before = (await lib.loadSnapshot()).settings;
      const saved = await lib.saveSettings({
        playerScreenDiagonal: '43',
        frameColor: 'plaid',
        lockZoom: 'yes',
        mapOrder: ['m_x'],
        somethingElse: 1,
      });
      const after = (await lib.loadSnapshot()).settings;
      check(
        'a settings change keeps only valid values, numbers as numbers',
        saved === true &&
          after.playerScreenDiagonal === 43 &&
          after.frameColor === before.frameColor &&
          after.lockZoom === before.lockZoom &&
          JSON.stringify(after.mapOrder) === JSON.stringify(before.mapOrder) &&
          !('somethingElse' in after),
        JSON.stringify(after),
      );
      check(
        'a change with nothing valid in it is refused',
        (await lib.saveSettings({ portraitRotation: 45, showLibrary: 'no' })) === false,
      );
      await lib.saveSettings({ playerScreenDiagonal: before.playerScreenDiagonal });
    }
    {
      // Every setting rule, a new one included: it takes its own default and
      // refuses values of another kind (a boolean only where the default is
      // one, null only where the default is null)
      const { DEFAULT_SETTINGS, cleanSettingsPatch, normalizeSettings } = settingsLib;
      const junk = [{}, ['not a tool'], 'not a setting value', NaN, Infinity, -1, true, null];
      const kind = (value) => (value === null ? 'null' : typeof value);
      const wrong = [];
      for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
        if (JSON.stringify(cleanSettingsPatch({ [key]: value })[key]) !== JSON.stringify(value)) {
          wrong.push(`${key} refuses its default`);
        }
        for (const bad of junk) {
          const takes = (kind(bad) === 'boolean' || kind(bad) === 'null') && kind(bad) === kind(value);
          if (key in cleanSettingsPatch({ [key]: bad }) !== takes) {
            wrong.push(
              `${key} ${takes ? 'refuses' : 'takes'} ${typeof bad === 'number' ? bad : JSON.stringify(bad)}`,
            );
          }
        }
        if (JSON.stringify(normalizeSettings({ [key]: junk[0] })[key]) !== JSON.stringify(value)) {
          wrong.push(`${key} is not its default when stored wrong`);
        }
      }
      check(
        'every setting takes its own default and refuses values of another kind',
        Object.keys(DEFAULT_SETTINGS).length >= 30 && wrong.length === 0,
        wrong.join('; '),
      );
    }

    // ── Slideshow ────────────────────────────────────────────────────────────
    check(
      'the slideshow shows each picture for 20 seconds until changed',
      (await lib.loadSnapshot()).settings.slideshowSeconds === 20,
    );
    check(
      'only the offered picture times are taken',
      (await lib.saveSettings({ slideshowSeconds: 15 })) === false &&
        (await lib.saveSettings({ slideshowSeconds: 60 })) === true &&
        (await lib.loadSnapshot()).settings.slideshowSeconds === 60,
    );
    check(
      'rule hints show until turned off, and only on or off is taken',
      (await lib.loadSnapshot()).settings.showRuleHints === true &&
        (await lib.saveSettings({ showRuleHints: 'no' })) === false &&
        (await lib.saveSettings({ showRuleHints: false })) === true &&
        (await lib.loadSnapshot()).settings.showRuleHints === false &&
        (await lib.saveSettings({ showRuleHints: true })) === true,
    );
    check(
      'the wheel starts zooming the player view, and only on or off is taken for the swap',
      (await lib.loadSnapshot()).settings.wheelZoomsView === false &&
        (await lib.saveSettings({ wheelZoomsView: 1 })) === false &&
        (await lib.saveSettings({ wheelZoomsView: true })) === true &&
        (await lib.loadSnapshot()).settings.wheelZoomsView === true &&
        (await lib.saveSettings({ wheelZoomsView: false })) === true,
    );
    check(
      'pings start red, and only a ping colour is taken',
      (await lib.loadSnapshot()).settings.pingColor === 'red' &&
        (await lib.saveSettings({ pingColor: 'teal' })) === false &&
        (await lib.saveSettings({ pingColor: 'cyan' })) === true &&
        (await lib.loadSnapshot()).settings.pingColor === 'cyan' &&
        (await lib.saveSettings({ pingColor: 'red' })) === true,
    );
    check(
      'the map grid starts thin, white and 35 %, and only the offered colours, opacities and widths are taken',
      (await lib.loadSnapshot()).settings.gridColor === 'white' &&
        (await lib.loadSnapshot()).settings.gridOpacity === 0.35 &&
        (await lib.loadSnapshot()).settings.gridWidth === 1 &&
        (await lib.saveSettings({ gridColor: 'teal' })) === false &&
        (await lib.saveSettings({ gridOpacity: 0 })) === false &&
        (await lib.saveSettings({ gridWidth: 5 })) === false &&
        (await lib.saveSettings({ gridWidth: 1.5 })) === false &&
        (await lib.saveSettings({ gridColor: 'invert', gridOpacity: 0.6, gridWidth: 3 })) === true &&
        (await lib.loadSnapshot()).settings.gridColor === 'invert' &&
        (await lib.loadSnapshot()).settings.gridOpacity === 0.6 &&
        (await lib.loadSnapshot()).settings.gridWidth === 3 &&
        (await lib.saveSettings({ gridColor: 'white', gridOpacity: 0.35, gridWidth: 1 })) === true,
    );
    check(
      'a window can’t set the slideshow folder',
      (await lib.saveSettings({ slideshowFolder: tmp })) === false &&
        !('slideshowFolder' in (await lib.loadSnapshot()).settings),
    );
    {
      const ownFolder = path.join(tmp, 'library', 'slideshow');
      const empty = await lib.listSlideshow();
      check(
        'the library’s own slideshow folder is made when first listed',
        empty.count === 0 && empty.folderName === 'slideshow' && (await exists(ownFolder)),
        JSON.stringify(empty),
      );
      // Images by their first bytes, in name order with numbers counted; not
      // other files, hidden ones or those in folders inside it
      await fs.writeFile(path.join(ownFolder, '10 second.png'), makePng({ rgb: [200, 40, 40] }));
      await fs.writeFile(path.join(ownFolder, '2 first.jpg'), makePng({ rgb: [40, 200, 40] }));
      await fs.writeFile(path.join(ownFolder, 'notes.txt'), 'not a picture');
      await fs.writeFile(path.join(ownFolder, '.hidden.png'), makePng());
      await fs.mkdir(path.join(ownFolder, 'inner'));
      await fs.writeFile(path.join(ownFolder, 'inner', 'deeper.png'), makePng());
      const listed = await lib.listSlideshow();
      const picture = (index) => lib.slideshowPicture(`s_${listed.listing}_${index}`);
      check(
        'the slideshow lists the pictures in its folder, in name order',
        listed.count === 2 &&
          picture(0)?.file.endsWith('2 first.jpg') &&
          picture(1)?.file.endsWith('10 second.png') &&
          picture(2) === null,
        JSON.stringify([listed, picture(0), picture(1)]),
      );
      check('a picture is served as what its bytes say it is', picture(0)?.type === 'image/png');
      check(
        'only the latest listing is served',
        lib.isCurrentListing(listed.listing, 2) &&
          !lib.isCurrentListing(listed.listing, 3) &&
          !lib.isCurrentListing(empty.listing, 0) &&
          lib.isSlideshowId(`s_${listed.listing}_0`) &&
          !lib.isSlideshowId(a.id),
      );
      const relisted = await lib.listSlideshow();
      check(
        'a new listing has a new name, and the old one is no longer served',
        relisted.listing !== listed.listing &&
          !lib.isCurrentListing(listed.listing, 2) &&
          lib.slideshowPicture(`s_${listed.listing}_0`) === null,
      );

      // A folder the GM chose is kept, and survives other settings changes
      const chosen = path.join(fixtures, 'Break pictures');
      await fs.mkdir(chosen, { recursive: true });
      await fs.writeFile(path.join(chosen, 'only.png'), makePng({ rgb: [40, 40, 200] }));
      await lib.setSlideshowFolder(chosen);
      await lib.saveSettings({ gridSize: 5 });
      const fromChosen = await lib.listSlideshow();
      check(
        'the slideshow shows the folder the GM chose',
        (await lib.slideshowFolder()) === chosen &&
          (await lib.loadSnapshot()).settings.slideshowFolder === chosen &&
          fromChosen.count === 1 &&
          fromChosen.folderName === 'Break pictures',
        JSON.stringify(fromChosen),
      );
      const gone = path.join(fixtures, 'Gone');
      await lib.setSlideshowFolder(gone);
      const fromGone = await lib.listSlideshow();
      check(
        'a chosen folder that is gone has no pictures, and isn’t made',
        fromGone.count === 0 && !(await exists(gone)),
      );
      await lib.setSlideshowFolder(chosen);
    }

    // ── Ids from the windows ─────────────────────────────────────────────────
    // An id that isn't a string is refused, not turned into one: ['m_x'] and
    // undefined would pass a pattern test as the strings "m_x" and "undefined"
    const calls = [[a.id], ['h_x'], undefined, null, 123].flatMap((id) => [
      lib.removeMap(id),
      lib.removeHandout(id),
      lib.rotateHandout(id, 90),
      lib.renameHandout(id, 'Renamed'),
      lib.renameMap(id, 'Renamed'),
      lib.saveMapView(id, { zoom: 1, pan: null, rotation: 0 }),
      lib.saveMapGrid(id, null),
      lib.loadMapFog(id),
      lib.loadMapMediaUrl(id),
      lib.loadHandoutThumb(id),
      lib.reorderMaps([id, b.id]),
    ]);
    const answers = await Promise.allSettled(calls);
    check(
      'an id that isn’t a string is refused, not read as one',
      answers.every(({ status, value }) => status === 'fulfilled' && (value === false || value === null)) &&
        (await lib.loadSnapshot()).maps.some((map) => map.id === a.id),
      answers
        .map(({ status, value, reason }) => (status === 'fulfilled' ? value : reason?.message))
        .join(', '),
    );

    // ── Rename and reorder ───────────────────────────────────────────────────
    check('rename rejects a blank name', (await lib.renameMap(a.id, '   ')) === false);
    const longName = 'Long'.repeat(30);
    const long = await lib.addMap(await fixture(`${longName}.png`, makePng()));
    check(
      'a map added from a long file name keeps 80 characters of it, as a rename does',
      long?.name === longName.slice(0, 80),
      long?.name,
    );
    await lib.removeMap(long.id);
    check('reorder accepts a full permutation', (await lib.reorderMaps([a.id, b.id])) === true);
    check('reorder is applied', (await lib.loadSnapshot()).maps[0].id === a.id);
    check('reorder rejects a partial list', (await lib.reorderMaps([a.id])) === false);

    // ── Path traversal guards ────────────────────────────────────────────────
    check(
      'traversal id rejected by resolveMapMediaPath',
      (await lib.resolveMapMediaPath('../../evil')) === null,
    );
    check('traversal id rejected by saveMapFog', (await lib.saveMapFog('../evil', fogUrl)) === false);
    check('traversal id rejected by removeMap', (await lib.removeMap('../../evil')) === false);

    // ── Delete ───────────────────────────────────────────────────────────────
    const aDir = path.join(tmp, 'library', a.id);
    check('map folder exists before delete', await exists(path.join(aDir, 'fog.png')));
    check('removeMap succeeds', (await lib.removeMap(a.id)) === true);
    check('map folder is removed', !(await exists(aDir)));
    const afterDelete = await lib.loadSnapshot();
    check('index no longer lists the map', !afterDelete.maps.some((m) => m.id === a.id));
    check('deleted map is pruned from mapOrder', !afterDelete.settings.mapOrder?.includes(a.id));
    check('deleted current map clears currentMapId', afterDelete.settings.currentMapId === null);
    check(
      'a late fog save cannot recreate a deleted map',
      (await lib.saveMapFog(a.id, fogUrl)) === false && !(await exists(aDir)),
    );

    // A folder that can't be set aside (on Windows: its video still open)
    // leaves the map exactly as it was. Something in the way of the rename
    // makes it fail on every platform.
    const stuck = await lib.addMap(await fixture('stuck.png', makePng()));
    const stuckDir = path.join(tmp, 'library', stuck.id);
    const blocker = path.join(tmp, 'library', `.removed-${stuck.id}`);
    await fs.mkdir(path.join(blocker, 'in-the-way'), { recursive: true });
    // Retries wait no real time here. Windows reads the blocker as "in use"
    // and retries; elsewhere it fails at once
    const pauses = [];
    lib.setAsidePauseForTests(async (attempt) => {
      pauses.push(attempt);
    });
    check(
      'removeMap reports a folder it can’t move',
      (await lib.removeMap(stuck.id)) === false && pauses.length === (process.platform === 'win32' ? 7 : 0),
      pauses.join(','),
    );
    if (process.platform === 'win32') {
      // A folder that frees up while removal waits (the windows let go of a video) is removed
      const retried = await lib.addMap(await fixture('retried.png', makePng()));
      const retriedDir = path.join(tmp, 'library', retried.id);
      const retriedBlocker = path.join(tmp, 'library', `.removed-${retried.id}`);
      await fs.mkdir(path.join(retriedBlocker, 'in-the-way'), { recursive: true });
      lib.setAsidePauseForTests(async (attempt) => {
        if (attempt === 2) await fs.rm(retriedBlocker, { recursive: true });
      });
      try {
        check(
          'a folder that frees up while removal retries is removed',
          (await lib.removeMap(retried.id)) === true && !(await exists(retriedDir)),
        );
      } finally {
        // Gone either way, so what follows sees the library it expects
        lib.setAsidePauseForTests(async () => {});
        await fs.rm(retriedBlocker, { recursive: true, force: true });
        if ((await lib.loadSnapshot()).maps.some((m) => m.id === retried.id)) await lib.removeMap(retried.id);
      }
    }
    check(
      'and leaves that map listed, with its files',
      (await lib.loadSnapshot()).maps.some((m) => m.id === stuck.id) &&
        (await exists(path.join(stuckDir, 'image.png'))),
    );
    await fs.rm(blocker, { recursive: true });
    check(
      'it is removed once nothing is in the way',
      (await lib.removeMap(stuck.id)) === true && !(await exists(stuckDir)),
    );

    // ── Leftover folders (cleared at startup) ────────────────────────────────
    const libraryDir = path.join(tmp, 'library');
    const anHourAgo = new Date(Date.now() - 60 * 60 * 1000);
    const leftover = async (name, { aged = true } = {}) => {
      const dir = path.join(libraryDir, name);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'image.webm'), 'x');
      if (aged) await fs.utimes(dir, anHourAgo, anHourAgo);
      return dir;
    };
    const setAside = await leftover('.removed-m_gone', { aged: false });
    const unlisted = await leftover('m_unlisted');
    const unlistedHandout = await leftover(path.join('handouts', 'h_unlisted'));
    const importing = await leftover('m_importing', { aged: false });
    const listedDir = path.join(libraryDir, b.id);
    await fs.utimes(listedDir, anHourAgo, anHourAgo);
    await lib.removeLeftovers();
    check('a folder set aside for deletion is deleted', !(await exists(setAside)));
    check(
      'old folders no entry points to are deleted',
      !(await exists(unlisted)) && !(await exists(unlistedHandout)),
    );
    check('a recent one is kept (an import may still be copying)', await exists(importing));
    check('listed maps keep their folders', await exists(path.join(listedDir, 'image.png')));
    await fs.rm(importing, { recursive: true });

    // ── Byte ranges for the media protocol ──────────────────────────────────
    // A video resumes and loops by asking for "the rest from byte N"
    const range = (header, size = 1000) => JSON.stringify(lib.byteRange(header, size));
    check('no Range header: the whole file', range(null) === 'null');
    check('the rest from a byte', range('bytes=400-') === '{"start":400,"end":999}', range('bytes=400-'));
    check('a bounded range', range('bytes=10-19') === '{"start":10,"end":19}');
    check('a range past the end is cut at the end', range('bytes=900-5000') === '{"start":900,"end":999}');
    check(
      'the last bytes',
      range('bytes=-100') === '{"start":900,"end":999}' && range('bytes=-5000') === '{"start":0,"end":999}',
    );
    check(
      'a range starting at or past the end is unsatisfiable',
      range('bytes=1000-') === '"unsatisfiable"' && range('bytes=-0') === '"unsatisfiable"',
    );
    check(
      'anything else is answered with the whole file',
      ['bytes=5-2', 'bytes=0-1,5-6', 'items=0-5', 'bytes=-', 'bytes=99999999999999999999-'].every(
        (header) => range(header) === 'null',
      ),
    );

    // ── Video codecs ─────────────────────────────────────────────────────────
    const webm = (codec) =>
      Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from(`--webm--${codec}--`)]);
    check(
      'the codec is read from a WebM header',
      lib.sniffVideoCodec(webm('V_VP9')) === 'vp9' &&
        lib.sniffVideoCodec(webm('V_AV1')) === 'av1' &&
        lib.sniffVideoCodec(webm('V_VP8')) === 'vp8' &&
        lib.sniffVideoCodec(makePng()) === null,
    );
    const clip = await lib.addMap(await fixture('clip.webm', webm('V_VP9')));
    check(
      'a video map reports its codec',
      clip?.mediaType === 'video' && (await lib.loadVideoCodec(clip.id)) === 'vp9',
    );
    check('an image map has none', (await lib.loadVideoCodec(b.id)) === null);
    await lib.removeMap(clip.id);

    // A WebM header with a frame size: EBML elements with one-byte sizes
    const el = (id, ...children) => {
      const payload = Buffer.concat(children.map((child) => Buffer.from(child)));
      return Buffer.concat([Buffer.from(id), Buffer.from([0x80 | payload.length]), payload]);
    };
    const uint16 = (n) => [n >> 8, n & 0xff];
    const webmOfSize = (width, height, { clusterFirst = false } = {}) => {
      const header = el([0x1a, 0x45, 0xdf, 0xa3], el([0x42, 0x82], 'webm'));
      const info = el([0x15, 0x49, 0xa9, 0x66], el([0x2a, 0xd7, 0xb1], [0x0f, 0x42, 0x40]));
      const video = el([0xe0], el([0xb0], uint16(width)), el([0xba], uint16(height)));
      const tracks = el([0x16, 0x54, 0xae, 0x6b], el([0xae], el([0x83], [1]), el([0x86], 'V_VP9'), video));
      const cluster = el([0x1f, 0x43, 0xb6, 0x75], el([0xe7], [0]));
      // A segment of unknown size, as streamed files have
      const segment = Buffer.from([0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
      return Buffer.concat([
        header,
        segment,
        info,
        ...(clusterFirst ? [cluster, tracks] : [tracks, cluster]),
      ]);
    };
    check(
      'a WebM header gives the video’s size',
      JSON.stringify(lib.readVideoSize(webmOfSize(1512, 2664))) ===
        JSON.stringify({ width: 1512, height: 2664 }),
      JSON.stringify(lib.readVideoSize(webmOfSize(1512, 2664))),
    );
    check(
      'but not from past the start of the video data, or from cut-off bytes',
      lib.readVideoSize(webmOfSize(1512, 2664, { clusterFirst: true })) === null &&
        lib.readVideoSize(webmOfSize(1512, 2664).subarray(0, 40)) === null,
    );

    // ── Turning new portrait maps and handouts ───────────────────────────────
    check(
      'new portrait images are turned left by default',
      (await lib.loadSnapshot()).settings.portraitRotation === 270,
    );
    check('only quarter turns are taken', (await lib.saveSettings({ portraitRotation: 45 })) === false);
    await lib.saveSettings({ portraitRotation: 90 });
    const tallMap = await lib.addMap(await fixture('tall.png', makePng({ width: 40, height: 80 })));
    const wideMap = await lib.addMap(await fixture('wide.png', makePng({ width: 80, height: 40 })));
    const squareMap = await lib.addMap(await fixture('square.png', makePng({ width: 64, height: 64 })));
    check('a map taller than wide is turned as it is added', tallMap.rotation === 90);
    check('wide and square maps are not', wideMap.rotation === 0 && squareMap.rotation === 0);
    check(
      'the turn is saved with the map',
      (await lib.loadSnapshot()).maps.find((m) => m.id === tallMap.id)?.rotation === 90,
    );
    const tallVideo = await lib.addMap(await fixture('tall.webm', webmOfSize(1512, 2664)));
    check(
      'a video map gets its size from its header, and is turned too',
      tallVideo.mediaType === 'video' &&
        tallVideo.width === 1512 &&
        tallVideo.height === 2664 &&
        tallVideo.rotation === 90,
      JSON.stringify(tallVideo),
    );
    const tallHandout = await lib.addHandout(
      await fixture('tall-letter.png', makePng({ width: 30, height: 90 })),
    );
    const wideHandout = await lib.addHandout(
      await fixture('wide-letter.png', makePng({ width: 90, height: 30 })),
    );
    check('handouts too', tallHandout.rotation === 90 && wideHandout.rotation === 0);

    // EXIF orientation: a JPEG stored on its side but shown upright
    const exifSegment = (orientation, little = true) => {
      const tiff = Buffer.alloc(26);
      const u16 = (value, at) => (little ? tiff.writeUInt16LE(value, at) : tiff.writeUInt16BE(value, at));
      const u32 = (value, at) => (little ? tiff.writeUInt32LE(value, at) : tiff.writeUInt32BE(value, at));
      tiff.write(little ? 'II' : 'MM', 0, 'latin1');
      u16(42, 2);
      u32(8, 4); // the first directory follows the header
      u16(1, 8); // one entry: Orientation, a short
      u16(0x0112, 10);
      u16(3, 12);
      u32(1, 14);
      u16(orientation, 18);
      const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
      const marker = Buffer.from([0xff, 0xe1, 0, 0]);
      marker.writeUInt16BE(payload.length + 2, 2);
      return Buffer.concat([marker, payload]);
    };
    const jpegStart = (orientation, little) =>
      Buffer.concat([
        Buffer.from([0xff, 0xd8]),
        exifSegment(orientation, little),
        Buffer.from([0xff, 0xda, 0, 2]),
      ]);
    check(
      'the EXIF orientation is read, in either byte order',
      lib.readJpegOrientation(jpegStart(8, true)) === 8 &&
        lib.readJpegOrientation(jpegStart(6, false)) === 6 &&
        lib.readJpegOrientation(Buffer.from([0xff, 0xd8, 0xff, 0xda, 0, 2])) === 1,
    );
    const turns = [2, 3, 4, 5, 6, 7, 8].every((orientation) => {
      // Every stored pixel is used exactly once, whatever the orientation
      const [w, h] = [4, 2];
      const [outW, outH] = orientation >= 5 ? [h, w] : [w, h];
      const used = new Set();
      for (let y = 0; y < outH; y++)
        for (let x = 0; x < outW; x++) {
          const from = lib.orientedSource(orientation, x, y, w, h);
          used.add(`${from.x},${from.y}`);
        }
      return used.size === w * h;
    });
    const at = (orientation, x, y) => JSON.stringify(lib.orientedSource(orientation, x, y, 4, 2));
    check(
      'turning a thumbnail upright takes the right pixels',
      turns &&
        at(6, 0, 0) === '{"x":0,"y":1}' && // turned right: the stored bottom-left becomes the top-left
        at(8, 0, 0) === '{"x":3,"y":0}' && // turned left: the stored top-right does
        at(3, 0, 0) === '{"x":3,"y":1}',
    );
    const sideways = withExif(nativeImage.createFromBuffer(makePng({ width: 80, height: 40 })).toJPEG(90), 8);
    function withExif(jpeg, orientation) {
      return Buffer.concat([jpeg.subarray(0, 2), exifSegment(orientation), jpeg.subarray(2)]);
    }
    const exifMap = await lib.addMap(await fixture('sideways.jpg', sideways));
    const exifThumb = nativeImage.createFromDataURL(await lib.loadMapThumb(exifMap.id)).getSize();
    check(
      'a JPEG stored on its side counts as shown: taller than wide, so turned',
      exifMap.width === 40 && exifMap.height === 80 && exifMap.rotation === 90,
      JSON.stringify({ width: exifMap.width, height: exifMap.height, rotation: exifMap.rotation }),
    );
    check(
      'and its thumbnail is upright',
      exifThumb.width === 40 && exifThumb.height === 80,
      JSON.stringify(exifThumb),
    );

    // GIF, WebP and BMP: sizes from their headers (this process can't decode them)
    const riff = (chunk, body) =>
      Buffer.concat([
        Buffer.from('RIFF'),
        Buffer.alloc(4),
        Buffer.from('WEBP'),
        Buffer.from(chunk),
        Buffer.alloc(4),
        body,
      ]);
    const vp8 = (w, h) => {
      const frame = Buffer.from([0, 0, 0, 0x9d, 0x01, 0x2a, 0, 0, 0, 0]);
      frame.writeUInt16LE(w, 6);
      frame.writeUInt16LE(h, 8);
      return riff('VP8 ', frame);
    };
    const vp8l = (w, h) => {
      const body = Buffer.alloc(5);
      body[0] = 0x2f;
      body.writeUInt32LE(((w - 1) | ((h - 1) << 14)) >>> 0, 1);
      return riff('VP8L', body);
    };
    const vp8x = (w, h) => {
      const body = Buffer.alloc(10);
      body.writeUIntLE(w - 1, 4, 3);
      body.writeUIntLE(h - 1, 7, 3);
      return riff('VP8X', body);
    };
    const gif = Buffer.from([...Buffer.from('GIF89a'), 30, 0, 90, 0]);
    const bmp = (w, h) => {
      const header = Buffer.alloc(26);
      header.write('BM', 0, 'latin1');
      header.writeUInt32LE(40, 14);
      header.writeInt32LE(w, 18);
      header.writeInt32LE(h, 22);
      return header;
    };
    const sizeOf = (bytes, ext) => JSON.stringify(lib.readImageSize(bytes, ext));
    check(
      'GIF, WebP and BMP sizes come from their headers',
      sizeOf(vp8(1000, 1455), 'webp') === '{"width":1000,"height":1455}' &&
        sizeOf(vp8l(1000, 1455), 'webp') === '{"width":1000,"height":1455}' &&
        sizeOf(vp8x(1000, 1455), 'webp') === '{"width":1000,"height":1455}' &&
        sizeOf(gif, 'gif') === '{"width":30,"height":90}' &&
        sizeOf(bmp(30, -90), 'bmp') === '{"width":30,"height":90}' &&
        lib.readImageSize(Buffer.from('GIF8'), 'gif') === null,
      [
        sizeOf(vp8(1000, 1455), 'webp'),
        sizeOf(vp8l(1000, 1455), 'webp'),
        sizeOf(vp8x(1000, 1455), 'webp'),
      ].join(' '),
    );
    const webpHandout = await lib.addHandout(await fixture('note.webp', vp8x(1000, 1455)));
    check(
      'a WebP handout is taken (it used to be refused) and turned',
      webpHandout?.width === 1000 && webpHandout.height === 1455 && webpHandout.rotation === 90,
      JSON.stringify(webpHandout),
    );

    // Thumbnails the GM window draws for images this process can't decode
    const drawnThumb = makePng({ width: 24, height: 35 });
    check(
      'a thumbnail drawn in the GM window is kept for an entry without one',
      (await lib.saveThumb(webpHandout.id, drawnThumb)) === true &&
        !!(await lib.loadHandoutThumb(webpHandout.id))?.startsWith('data:image/png'),
    );
    check('but never replaces one', (await lib.saveThumb(webpHandout.id, drawnThumb)) === false);
    check(
      'only small PNGs, for entries in the library, are taken',
      (await lib.saveThumb('h_unknown', drawnThumb)) === false &&
        (await lib.saveThumb('../evil', drawnThumb)) === false &&
        (await lib.saveThumb(tallVideo.id, Buffer.from('not a png'))) === false &&
        (await lib.saveThumb(tallVideo.id, 'text')) === false &&
        (await lib.saveThumb(tallVideo.id, makePng({ width: 5000, height: 4 }))) === false,
    );

    await lib.saveSettings({ portraitRotation: 270 });
    const leftMap = await lib.addMap(await fixture('tall2.png', makePng({ width: 40, height: 80 })));
    check('or turned the other way', leftMap.rotation === 270);
    for (const entry of [tallMap, wideMap, squareMap, tallVideo, exifMap, leftMap])
      await lib.removeMap(entry.id);
    for (const entry of [tallHandout, wideHandout, webpHandout]) await lib.removeHandout(entry.id);
    await lib.saveSettings({ portraitRotation: 0 });

    // ── Handouts ─────────────────────────────────────────────────────────────
    const handout = await lib.addHandout(await fixture('letter.png', makePng({ width: 300, height: 100 })));
    check('addHandout returns metadata', !!handout && handout.id.startsWith('h_'));
    check('handout image resolves', !!(await lib.resolveHandoutPath(handout.id)));
    check('handout thumbnail is generated', !!(await lib.loadHandoutThumb(handout.id)));
    await lib.rotateHandout(handout.id, -90);
    check('handout rotation is normalised', (await lib.loadSnapshot()).handouts[0].rotation === 270);
    check(
      'a handout is renamed, its name trimmed',
      (await lib.renameHandout(handout.id, '  The letter  ')) === true &&
        (await lib.loadSnapshot()).handouts[0].name === 'The letter',
    );
    check(
      'a handout rename rejects a blank name, and a map’s id',
      (await lib.renameHandout(handout.id, '   ')) === false &&
        (await lib.renameHandout(a.id, 'Not a handout')) === false &&
        (await lib.loadSnapshot()).handouts[0].name === 'The letter',
    );
    check('removeHandout succeeds', (await lib.removeHandout(handout.id)) === true);
    check('handout is gone', (await lib.resolveHandoutPath(handout.id)) === null);

    // ── Token pictures ───────────────────────────────────────────────────────
    // The GM window shrinks a picture to a PNG first; here only that is taken
    {
      const picture = await lib.addToken(
        '  Goblin  ',
        makePng({ width: 64, height: 48, rgb: [40, 160, 60] }),
      );
      check(
        'a token picture is kept with its name trimmed and its size read from the PNG',
        !!picture &&
          picture.id.startsWith('t_') &&
          picture.name === 'Goblin' &&
          picture.width === 64 &&
          picture.height === 48,
        JSON.stringify(picture),
      );
      check(
        'it is listed, and its file is found by its id',
        (await lib.loadSnapshot()).tokens.some((entry) => entry.id === picture.id) &&
          !!(await lib.resolveTokenPath(picture.id)),
      );
      check(
        'a picture without a name is called Token',
        (await lib.addToken('   ', makePng({ width: 8, height: 8 })))?.name === 'Token',
      );
      const jpeg = nativeImage.createFromBuffer(makePng({ width: 8, height: 8 })).toJPEG(90);
      const png = makePng({ width: 8, height: 8 });
      check(
        'a picture that isn’t a complete PNG of at most 512 pixels across is refused',
        (await lib.addToken('Wide', makePng({ width: 600, height: 10 }))) === null &&
          (await lib.addToken('JPEG', new Uint8Array(jpeg))) === null &&
          (await lib.addToken('Cut', new Uint8Array(png.subarray(0, png.length - 8)))) === null &&
          (await lib.addToken('Text', 'not bytes')) === null &&
          (await lib.addToken('Empty', new Uint8Array(0))) === null,
      );
      check(
        'a token picture is renamed, its name trimmed; a blank name or another kind’s id is refused',
        (await lib.renameToken(picture.id, ' Goblin boss ')) === true &&
          (await lib.renameToken(picture.id, '  ')) === false &&
          (await lib.renameToken(a.id, 'Not a token')) === false &&
          (await lib.loadSnapshot()).tokens.find((entry) => entry.id === picture.id)?.name === 'Goblin boss',
      );
      check(
        'it keeps the size last given: a creature size on a grid, a radius in the brush’s range without',
        (await lib.setTokenSize(picture.id, { squares: 2 })) === true &&
          (await lib.setTokenSize(picture.id, { radius: 80 })) === true &&
          (await lib.setTokenSize(picture.id, { squares: 1.5 })) === false &&
          (await lib.setTokenSize(picture.id, { radius: 5 })) === false &&
          (await lib.setTokenSize(picture.id, { squares: 2, radius: 80 })) === false &&
          (await lib.setTokenSize(a.id, { squares: 2 })) === false &&
          JSON.stringify(
            (await lib.loadSnapshot()).tokens
              .filter((entry) => entry.id === picture.id)
              .map(({ squares, radius }) => ({ squares, radius })),
          ) === '[{"squares":2,"radius":80}]',
      );
      check(
        'a token picture is removed with its folder',
        (await lib.removeToken(picture.id)) === true &&
          (await lib.resolveTokenPath(picture.id)) === null &&
          !(await lib.loadSnapshot()).tokens.some((entry) => entry.id === picture.id) &&
          !(await exists(path.join(tmp, 'library', 'tokens', picture.id))),
      );
      check(
        'removing is refused for an id that isn’t a token picture’s',
        (await lib.removeToken(a.id)) === false && (await lib.removeToken('t_../x')) === false,
      );

      // A version from before tokens saves the index without them. Going back
      // to it and forward again must keep the pictures: listed again, named
      // after their tokens on the maps, never deleted as leftovers.
      const kept = await lib.addToken('Orc', makePng({ width: 16, height: 16, rgb: [120, 40, 40] }));
      const indexPath = path.join(tmp, 'library', 'index.json');
      const editIndex = async (change) => {
        const raw = JSON.parse(await fs.readFile(indexPath, 'utf8'));
        change(raw);
        await fs.writeFile(indexPath, JSON.stringify(raw));
      };
      const onMap = { id: 'orc2', tokenId: kept.id, x: 10, y: 10, radius: 20, name: 'Orc 2', color: 'red' };
      await editIndex((raw) => {
        delete raw.tokens;
        raw.maps.find((map) => map.id === b.id).tokens = [onMap];
      });
      const junk = path.join(tmp, 'library', 'tokens', 't_junk_abc');
      await fs.mkdir(junk, { recursive: true });
      await fs.writeFile(path.join(junk, 'image.png'), 'not a png');
      const anHourAgoToo = new Date(Date.now() - 60 * 60 * 1000);
      for (const dir of [junk, path.join(tmp, 'library', 'tokens', kept.id)]) {
        await fs.utimes(dir, anHourAgoToo, anHourAgoToo);
      }
      await lib.removeLeftovers();
      const relisted = (await lib.loadSnapshot()).tokens.find((entry) => entry.id === kept.id);
      check(
        'a token picture an older version left out of the index is listed again, named after its tokens',
        relisted?.name === 'Orc' &&
          relisted.width === 16 &&
          relisted.height === 16 &&
          !!(await lib.resolveTokenPath(kept.id)),
        JSON.stringify(relisted),
      );
      // Any save writes the index with this version's token list
      await lib.saveSettings({ gridSize: (await lib.loadSnapshot()).settings.gridSize });
      await lib.removeLeftovers();
      check(
        'and is still there after the next save and start',
        (await lib.loadSnapshot()).tokens.some((entry) => entry.id === kept.id) &&
          !!(await lib.resolveTokenPath(kept.id)),
      );
      check('an unlisted token folder without a token picture is deleted', !(await exists(junk)));
      await editIndex((raw) => {
        raw.maps.find((map) => map.id === b.id).tokens = [];
      });
      for (const entry of (await lib.loadSnapshot()).tokens) await lib.removeToken(entry.id);
    }

    // ── Project files ────────────────────────────────────────────────────────
    // Library now holds map b (renamed, with fog). Add a second map, a handout,
    // view state and settings, then export, empty the library and import.
    const c = await lib.addMap(await fixture('gamma.png', makePng({ width: 80, height: 40 })));
    await lib.reorderMaps([b.id, c.id]);
    check(
      'a new map is plain day at full brightness',
      (await lib.loadSnapshot()).maps.find((map) => map.id === c.id)?.timeOfDay === 'day' &&
        (await lib.loadSnapshot()).maps.find((map) => map.id === c.id)?.brightness === 1,
    );
    await lib.saveMapView(b.id, {
      zoom: 1.75,
      pan: { x: 10, y: 20 },
      rotation: 270,
      mirrorHorizontal: true,
      mirrorVertical: false,
      timeOfDay: 'night',
      brightness: 0.6,
    });
    {
      const saved = (await lib.loadSnapshot()).maps.find((map) => map.id === b.id);
      check(
        'the time of day and brightness are saved with the view',
        saved?.timeOfDay === 'night' && saved.brightness === 0.6,
        JSON.stringify({ timeOfDay: saved?.timeOfDay, brightness: saved?.brightness }),
      );
      await lib.saveMapView(b.id, { ...saved, timeOfDay: 'noon', brightness: 0.05 });
      const kept = (await lib.loadSnapshot()).maps.find((map) => map.id === b.id);
      check(
        'an unknown time of day or a brightness out of range is not saved',
        kept?.timeOfDay === 'night' && kept.brightness === 0.6,
        JSON.stringify({ timeOfDay: kept?.timeOfDay, brightness: kept?.brightness }),
      );
    }
    const letter = await lib.addHandout(await fixture('letter2.png', makePng({ width: 120, height: 60 })));
    await lib.rotateHandout(letter.id, 90);
    await lib.saveSettings({ playerScreenDiagonal: 43, gridSize: 2.5, portraitRotation: 270 });
    // ── Grid calibration and circles ─────────────────────────────────────────
    const measured = gridLib.gridFromCorners({ x: 110, y: 60 }, { x: 410, y: 360 }, 3, 5);
    check(
      'a grid is measured from two diagonal corners',
      measured?.cell === 100 && measured.offsetX === 10 && measured.offsetY === 60,
      JSON.stringify(measured),
    );
    {
      const black = gridLib.gridStroke({ color: 'black', opacity: 0.2, width: 2 });
      const invert = gridLib.gridStroke({ color: 'invert', opacity: 0.5, width: 1 });
      check(
        'grid lines take their colour and opacity, and Invert draws white lines blended by difference',
        black.stroke === 'rgb(0 0 0 / 0.2)' &&
          black.blend === undefined &&
          invert.stroke === 'rgb(255 255 255 / 0.5)' &&
          invert.blend === 'difference',
        JSON.stringify({ black, invert }),
      );
      check(
        'a wider grid line starts on the grid line and runs right and down',
        gridLib.gridTilePath(50, 1) === 'M0 0.5H50M0.5 0V50' &&
          gridLib.gridTilePath(50, 4) === 'M0 2H50M2 0V50',
      );
    }
    check(
      'a grid is measured from corners along one line',
      gridLib.gridFromCorners({ x: 0, y: 5 }, { x: 250, y: 8 }, 5, 5)?.cell === 50,
    );
    check(
      'a typed size gives the square: squares across, or pixels per square',
      gridLib.typedCell({ field: 'across', value: '16' }, 800) === 50 &&
        gridLib.typedCell({ field: 'cell', value: '37.5' }, 800) === 37.5 &&
        !(gridLib.typedCell({ field: 'across', value: '' }, 800) > 0) &&
        !(gridLib.typedCell({ field: 'across', value: '0' }, 800) < Infinity),
    );
    const typedGrid = gridLib.gridFromSize(50, { x: 130, y: 20 }, 5);
    check(
      'a typed size lines up on the clicked corner, or the top-left one',
      typedGrid?.cell === 50 &&
        typedGrid.offsetX === 30 &&
        typedGrid.offsetY === 20 &&
        gridLib.gridFromSize(50, null, 5)?.offsetX === 0 &&
        gridLib.gridFromSize(Infinity, null, 5) === null &&
        gridLib.gridFromSize(50, null, 0) === null,
      JSON.stringify(typedGrid),
    );
    check(
      'snapping lands on the centre of the square',
      JSON.stringify(gridLib.snapToCell({ x: 130, y: 99 }, measured)) === JSON.stringify({ x: 160, y: 110 }),
    );
    check('feet convert to pixels', gridLib.feetToPixels(15, measured) === 300);
    check('a zero-size grid is rejected', gridLib.normalizeGrid({ cell: 0, feetPerCell: 5 }) === null);

    // ── Grids that fit the image size ────────────────────────────────────────
    {
      const fits = gridLib.gridFits(3000, 2000);
      const counts = fits.map((fit) => `${fit.across}x${fit.down}`);
      check(
        'the grids of whole squares that fit an image are found, fewest squares first',
        counts[0] === '3x2' &&
          counts.includes('30x20') &&
          counts.includes('60x40') &&
          !counts.includes('31x21'),
        counts.join(' '),
      );
      check(
        'each fit is whole squares both ways',
        fits.every(
          (fit) => Math.abs(fit.across * fit.cell - 3000) <= 1 && Math.abs(fit.down * fit.cell - 2000) <= 1,
        ),
      );
      // A 30 × 20 map scaled to 4000 px wide is 2667 px high, not 2666.67
      const scaled = gridLib.gridFits(4000, 2667).find((fit) => fit.across === 30);
      check('a map scaled to a fractional square still fits', scaled?.down === 20, JSON.stringify(scaled));
      check(
        'no fit has squares smaller than 16 pixels',
        gridLib.gridFits(1000, 1000).every((fit) => fit.cell >= 16),
      );
      check('an image without a size has no fits', gridLib.gridFits(0, 100).length === 0);
      check(
        'the fit nearest a square size is picked by ratio',
        fits[gridLib.nearestFit(fits, 98)]?.across === 30 && gridLib.nearestFit([], 100) === -1,
      );
      const fitted = gridLib.gridFromFit({ across: 30, down: 20, cell: 100 }, 5);
      check(
        'a fit gives a grid from the top-left corner',
        fitted?.cell === 100 &&
          fitted.offsetX === 0 &&
          fitted.offsetY === 0 &&
          fitted.feetPerCell === 5 &&
          gridLib.gridFromFit({ across: 30, down: 20, cell: 100 }, 0) === null,
      );
    }

    // ── Grid size from file and folder names (the same cases as Mini Gridder) ─
    const cellOf = (names, w, h) => gridLib.cellFromNames(names, w, h);
    check('a folder name gives the grid', cellOf(['forest_map', 'forest_32x32', 'maps'], 3200, 3200) === 100);
    check(
      'the file name wins over its folder',
      cellOf(['forest_map_20x15', 'forest_32x32'], 2000, 1500) === 100,
    );
    check(
      'spaced, bracketed and glued sizes are read',
      cellOf(['Main Deck', 'Airship [27 x 19]'], 12000, 8444) === 12000 / 27 &&
        cellOf(['Mansion_Attic (40 x 40)'], 4000, 4000) === 100 &&
        cellOf(['TreeTrapGrid_Small60x60'], 4725, 4725) === 78.75 &&
        cellOf(['map 20×15'], 2000, 1500) === 100 &&
        cellOf(['map 22.5x15'], 2250, 1500) === 100,
    );
    check('a size given down × across is read', cellOf(['Saltmarsh (170x140)  (Free)'], 9800, 11900) === 70);
    check(
      "the image's own pixel size and px-marked sizes are skipped",
      cellOf(['Courier-Exterior-Grid-Lights-140ppi-30x34-4200x4760'], 4200, 4760) === 140 &&
        cellOf(['Floor 1', 'images', 'Ravenloft [4k] [90x68 sq][44x33][80x60] [6144x4608px]'], 6144, 4608) ===
          6144 / 80,
    );
    check(
      'squares win over PPI, which is used without them',
      cellOf(['ButterskullRanchBasementGrid_300PPI8x12'], 2400, 3600) === 300 &&
        cellOf(['ClanHQ2FloorGrid300PPI', 'ClanHQ MP'], 10500, 8700) === 300,
    );
    check(
      'a size that fits neither way, or no size, gives no grid',
      cellOf(['Winters Feast - Lit - Grid 5x7'], 3072, 4096) === null &&
        cellOf(['Grid 1 Jungle Encounter'], 2000, 2000) === null &&
        cellOf(['forest_70px'], 2000, 2000) === null &&
        cellOf(['v1.2x3'], 2000, 2000) === null &&
        cellOf(['thumb', 'pack_300x300'], 1080, 1080) === null &&
        cellOf(['forest_32x32'], 0, 0) === null,
    );
    check(
      'names are searched three folders up only',
      cellOf(['map', 'c', 'b', 'a_20x20'], 2000, 2000) === 100 &&
        cellOf(['map', 'd', 'c', 'b', 'a_20x20'], 2000, 2000) === null,
    );
    {
      // Each case gives a different answer if its one rule is broken
      const cases = [
        ['the nearer name wins when both fit', ['cave_20x20', 'caves_10x10'], 2000, 2000, 100],
        [
          'squares in a farther name win over PPI in a nearer one',
          ['cave_150ppi', 'caves_20x20'],
          2000,
          2000,
          100,
        ],
        ['squares win over PPI in the same name', ['cave 150PPI 20x20'], 2000, 2000, 100],
        ['PPI under 8 is not used', ['cave_5ppi'], 2000, 2000, null],
        ['PPI over 1000 is not used', ['cave_1200ppi'], 2000, 2000, null],
        ['PPI of 1000 is used', ['cave_1000ppi'], 2000, 2000, 1000],
        ['squares over 1000 px are not used', ['cave_2x2'], 2400, 2400, null],
        ['squares of 1000 px are used', ['cave_2x2'], 2000, 2000, 1000],
        ['squares under 8 px are not used', ['cave_100x100'], 700, 700, null],
        ['squares a little off (2%) still fit', ['cave_20x15'], 2000, 1530, 100],
        ['squares further off do not fit', ['cave_20x15'], 2000, 1540, null],
        ['a size marked px is not squares', ['cave_20x20 px'], 2000, 2000, null],
        ['a px size is passed over for the squares', ['cave_20x20_100x100px'], 2000, 2000, 100],
      ];
      const wrong = cases.filter(([, names, w, h, cell]) => cellOf(names, w, h) !== cell);
      check(
        'each rule for a grid from names decides its own case',
        wrong.length === 0,
        wrong.map(([name, names, w, h]) => `${name}: ${cellOf(names, w, h)}`).join('; '),
      );
    }
    const sizedDir = path.join(fixtures, 'cellar_4x2');
    await fs.mkdir(sizedDir, { recursive: true });
    await fs.writeFile(path.join(sizedDir, 'cellar.png'), makePng({ width: 80, height: 40 }));
    const sized = await lib.addMap(path.join(sizedDir, 'cellar.png'));
    check(
      'a map gets its grid from its folder name as it is added',
      sized?.grid?.cell === 20 && sized.grid.offsetX === 0 && sized.grid.feetPerCell === 5,
      JSON.stringify(sized?.grid),
    );
    check(
      'and keeps it in the library',
      (await lib.loadSnapshot()).maps.find((m) => m.id === sized.id)?.grid?.cell === 20,
    );
    check('a map without a size in its names has no grid', c.grid === null);
    await lib.removeMap(sized.id);
    await lib.saveSettings({ currentMapId: c.id });

    // Measuring: squares counted from the start square to the end square
    const along = (rule, to) => gridLib.measurePathFeet([{ x: 160, y: 110 }, to], measured, rule);
    check(
      'three squares diagonally: 5/10 diagonals 20 ft, every square 15 ft',
      along('alternate', { x: 460, y: 410 }) === 20 && along('uniform', { x: 460, y: 410 }) === 15,
    );
    check(
      'four across and two down: 5/10 diagonals 25 ft, every square 20 ft',
      along('alternate', { x: 560, y: 310 }) === 25 && along('uniform', { x: 560, y: 310 }) === 20,
    );
    check('anywhere in the end square counts the same', along('alternate', { x: 499, y: 360 }) === 20);
    check('a straight line is the distance as the crow flies', along('straight', { x: 460, y: 510 }) === 25);
    const zigzag = [
      { x: 160, y: 110 },
      { x: 260, y: 210 },
      { x: 360, y: 110 },
    ];
    check(
      'a path counts 5/10 diagonals across its legs: 5 + 10 ft',
      gridLib.measurePathFeet(zigzag, measured, 'alternate') === 15 &&
        gridLib.measurePathFeet(zigzag, measured, 'uniform') === 10,
    );
    check(
      'a path round a corner adds its legs',
      gridLib.measurePathFeet(
        [
          { x: 160, y: 110 },
          { x: 460, y: 110 },
          { x: 460, y: 410 },
        ],
        measured,
        'alternate',
      ) === 30 && gridLib.measurePathFeet(zigzag, measured, 'straight') === 14,
    );
    check(
      'movement is a setting, counting 5/10 diagonals until changed',
      (await lib.loadSnapshot()).settings.diagonalRule === 'alternate' &&
        (await lib.saveSettings({ diagonalRule: 'straight' })) === false &&
        (await lib.saveSettings({ diagonalRule: 'uniform' })) === true &&
        (await lib.loadSnapshot()).settings.diagonalRule === 'uniform',
    );
    check(
      'players see the ruler only once it is shown to them',
      (await lib.loadSnapshot()).settings.showRulerToPlayers === false &&
        (await lib.saveSettings({ showRulerToPlayers: 'yes' })) === false &&
        (await lib.saveSettings({ showRulerToPlayers: true })) === true &&
        (await lib.loadSnapshot()).settings.showRulerToPlayers === true,
    );
    check(
      'the player view zoom is unlocked until locked',
      (await lib.loadSnapshot()).settings.lockZoom === false &&
        (await lib.saveSettings({ lockZoom: 1 })) === false &&
        (await lib.saveSettings({ lockZoom: true })) === true &&
        (await lib.loadSnapshot()).settings.lockZoom === true,
    );
    check(
      'the player view frame is white until another listed colour is chosen',
      (await lib.loadSnapshot()).settings.frameColor === 'white' &&
        (await lib.saveSettings({ frameColor: 'indigo' })) === false &&
        (await lib.saveSettings({ frameColor: 'sky' })) === true &&
        (await lib.loadSnapshot()).settings.frameColor === 'sky',
    );
    {
      const { markerOpacity, effectOpacity, areaOpacity, squareOpacity } = (await lib.loadSnapshot())
        .settings;
      check(
        'markers, effects, spell areas and their squares start at 55, 35, 35 and 20 % opacity',
        markerOpacity === 0.55 && effectOpacity === 0.35 && areaOpacity === 0.35 && squareOpacity === 0.2,
      );
    }
    check(
      'an opacity is kept between 10 and 100 %',
      (await lib.saveSettings({ effectOpacity: 0 })) === false &&
        (await lib.saveSettings({ areaOpacity: 1.5 })) === false &&
        (await lib.saveSettings({ markerOpacity: '0.5' })) === false &&
        (await lib.saveSettings({ squareOpacity: 0.05 })) === false &&
        (await lib.saveSettings({ effectOpacity: 0.6, areaOpacity: 1, markerOpacity: 0.1 })) === true &&
        (await lib.loadSnapshot()).settings.effectOpacity === 0.6 &&
        (await lib.loadSnapshot()).settings.areaOpacity === 1 &&
        (await lib.loadSnapshot()).settings.markerOpacity === 0.1 &&
        (await lib.saveSettings({ squareOpacity: 0.5 })) === true &&
        (await lib.loadSnapshot()).settings.squareOpacity === 0.5,
    );

    // Area templates: old circles load unchanged, shapes have the D&D outlines
    const discs = areasLib.normalizeDrawnAreas([
      { x: 1, y: 2, radius: 30, kind: 'fire', shape: 'cone', angle: 90, width: 10 },
      { x: 1, y: 2, radius: -5, kind: 'fire', shape: 'circle', angle: 0, width: 0 },
      { x: 1, y: 2, radius: 5, kind: 'acid', shape: 'circle', angle: 0, width: 0 },
      { x: 'a', y: 2, radius: 5, kind: 'fire', shape: 'circle', angle: 0, width: 0 },
    ]);
    check(
      'templates for the player screen are validated',
      discs.length === 1 && discs[0].shape === 'cone' && areasLib.normalizeDrawnAreas('nope').length === 0,
      JSON.stringify(discs),
    );

    // Video maps too large for this computer's hardware decoder
    const decodesUpTo = (edge) => async (_codec, size) => Math.max(size.w, size.h) <= edge;
    check(
      'a video decoded in hardware needs no advice',
      (await videoLib.smallerVideoSize('vp9', { w: 5550, h: 3150 }, decodesUpTo(8192))) === null,
    );
    const advice = await videoLib.smallerVideoSize('vp9', { w: 5550, h: 3150 }, decodesUpTo(4096));
    check(
      'too large for the decoder: the largest common size it handles',
      advice?.w === 3840 && advice?.h === 2180,
      JSON.stringify(advice),
    );
    const noDecoder = await videoLib.smallerVideoSize('vp8', { w: 5550, h: 3150 }, async () => false);
    check(
      'no hardware decoder at all: Full HD',
      noDecoder?.w === 1920 && noDecoder?.h === 1090,
      JSON.stringify(noDecoder),
    );
    let asked = false;
    const small = await videoLib.smallerVideoSize('vp8', { w: 1920, h: 1080 }, async () => {
      asked = true;
      return false;
    });
    check('Full HD videos are never questioned', small === null && !asked);

    const [old, cone] = areasLib.normalizeAreas([
      { id: 'old', x: 1, y: 2, radiusFt: 15, kind: 'fire' },
      { id: 'cone', x: 0, y: 0, radiusFt: 15, kind: 'magic', shape: 'cone', angle: -90, widthFt: 0.2 },
    ]);
    check(
      'templates saved before shapes are circles',
      old.shape === 'circle' && old.angle === 0 && old.widthFt === 5,
      JSON.stringify(old),
    );
    check('angles are wrapped into 0..360', cone.shape === 'cone' && cone.angle === 270);
    // Areas from a newer version or a fork
    const area = (id, extra) => ({ id, x: 0, y: 0, radiusFt: 5, kind: 'fire', ...extra });
    const report = { leftOut: 0, restyled: 0 };
    const foreign = areasLib.normalizeAreas(
      [
        area('moon', { shape: 'halfmoon' }),
        area('ice', { kind: 'ice', color: '#9be7ff' }),
        area('acid', { kind: 'acid', color: '#7fff00' }),
        area('spark', { kind: 'lightning', color: '#ffd400' }),
        area('plain', { kind: 'shadow' }),
        area('kept', { shape: 'cone' }),
      ],
      report,
    );
    check(
      'an area of an unknown shape is left out, not guessed',
      !foreign.some((c) => c.id === 'moon') && report.leftOut === 1,
      JSON.stringify(report),
    );
    check(
      'an area of an unknown kind is kept in the nearest colour',
      foreign.find((c) => c.id === 'ice')?.kind === 'magic' &&
        foreign.find((c) => c.id === 'acid')?.kind === 'poison' &&
        foreign.find((c) => c.id === 'spark')?.kind === 'fire' &&
        report.restyled === 4,
      JSON.stringify(foreign.map((c) => c.kind)),
    );
    check(
      'an unknown kind without a colour is shown as magic',
      foreign.find((c) => c.id === 'plain')?.kind === 'magic',
    );
    check(
      'known areas next to unknown ones are kept',
      foreign.find((c) => c.id === 'kept')?.shape === 'cone',
    );
    const crowded = { leftOut: 0, restyled: 0 };
    const capped = areasLib.normalizeAreas(
      Array.from({ length: 60 }, (_, i) => area(`a${i}`)),
      crowded,
    );
    check(
      'areas over the limit are counted as left out',
      capped.length === 50 && crowded.leftOut === 10,
      JSON.stringify(crowded),
    );
    const disc = (shape, extra = {}) => ({
      x: 0,
      y: 0,
      radius: 10,
      kind: 'fire',
      shape,
      angle: 0,
      width: 2,
      ...extra,
    });
    check(
      'a cone is as wide at its end as it is long',
      JSON.stringify(areasLib.areaOutline(disc('cone'))) ===
        JSON.stringify([
          { x: 0, y: 0 },
          { x: 10, y: 5 },
          { x: 10, y: -5 },
        ]),
      JSON.stringify(areasLib.areaOutline(disc('cone'))),
    );
    check(
      'a line is centred on its direction',
      JSON.stringify(areasLib.areaOutline(disc('line'))) ===
        JSON.stringify([
          { x: 0, y: 1 },
          { x: 10, y: 1 },
          { x: 10, y: -1 },
          { x: 0, y: -1 },
        ]),
    );
    {
      // A 10 px square turned 45 degrees: corners on the axes, about the centre
      const turned = areasLib.areaOutline(disc('square', { angle: 45 }));
      const round = (points) =>
        points.map(({ x, y }) => [Math.round(x * 100) / 100, Math.round(y * 100) / 100]);
      const axisAligned = round(areasLib.areaOutline(disc('square')));
      const r = Math.round(Math.SQRT1_2 * 10 * 100) / 100;
      check(
        'a square turns about its centre',
        JSON.stringify(axisAligned) ===
          JSON.stringify([
            [-5, -5],
            [5, -5],
            [5, 5],
            [-5, 5],
          ]) &&
          JSON.stringify(round(turned)) ===
            JSON.stringify([
              [0, -r],
              [r, 0],
              [0, r],
              [-r, 0],
            ]),
        JSON.stringify(round(turned)),
      );
      check(
        "a square's handle is the middle of its front edge",
        JSON.stringify(areasLib.areaHandle(disc('square'))) === JSON.stringify({ x: 5, y: 0 }),
      );
    }
    check(
      'points inside a cone are found, outside are not',
      areasLib.areaContains(disc('cone'), { x: 8, y: 3 }, 0) &&
        !areasLib.areaContains(disc('cone'), { x: 2, y: 3 }, 0),
    );
    const square = (radiusFt) => ({
      id: 's',
      x: 0,
      y: 0,
      radiusFt,
      kind: 'fire',
      shape: 'square',
      angle: 0,
      widthFt: 5,
    });
    check(
      'a 10 ft square snaps to a grid corner, a 15 ft one to a square centre',
      JSON.stringify(areasLib.snapArea({ x: 130, y: 99 }, square(10), measured)) ===
        JSON.stringify({ x: 110, y: 60 }) &&
        JSON.stringify(areasLib.snapArea({ x: 130, y: 99 }, square(15), measured)) ===
          JSON.stringify({ x: 160, y: 110 }),
      JSON.stringify(areasLib.snapArea({ x: 130, y: 99 }, square(10), measured)),
    );
    {
      const shaped = (shape) => ({ ...square(15), shape });
      check(
        "a circle snaps to a grid corner, its point of origin; an emanation to the middle of its creature's square",
        JSON.stringify(areasLib.snapArea({ x: 130, y: 99 }, shaped('circle'), measured)) ===
          JSON.stringify({ x: 110, y: 60 }) &&
          JSON.stringify(areasLib.snapArea({ x: 130, y: 99 }, shaped('emanation'), measured)) ===
            JSON.stringify({ x: 160, y: 110 }),
      );
      check(
        'an emanation is always placed in the middle of a square; other areas where they are put',
        JSON.stringify(areasLib.placeArea({ x: 130, y: 99 }, 'emanation', measured)) ===
          JSON.stringify({ x: 160, y: 110 }) &&
          JSON.stringify(areasLib.placeArea({ x: 130, y: 99 }, 'circle', measured)) ===
            JSON.stringify({ x: 130, y: 99 }),
      );
      // Saved off the middle of a square, it is still drawn round the square: 15 ft = 300 px out from each edge
      const [drawn] = areasLib.toDrawnAreas([{ ...shaped('emanation'), x: 130, y: 99 }], measured);
      const outline = areasLib.areaOutline(drawn);
      const xs = outline.map((point) => Math.round(point.x));
      const ys = outline.map((point) => Math.round(point.y));
      check(
        "an emanation is drawn its distance out from every edge of its creature's square, with rounded corners",
        drawn.x === 160 &&
          drawn.y === 110 &&
          drawn.width === 100 &&
          Math.min(...xs) === 110 - 300 &&
          Math.max(...xs) === 210 + 300 &&
          Math.min(...ys) === 60 - 300 &&
          Math.max(...ys) === 160 + 300 &&
          !areasLib.areaContains(drawn, { x: 110 - 290, y: 60 - 290 }, 0) &&
          areasLib.areaContains(drawn, { x: 110 - 200, y: 60 - 200 }, 0) &&
          areasLib.areaHandle(drawn) === null,
        JSON.stringify({ xs: [Math.min(...xs), Math.max(...xs)], ys: [Math.min(...ys), Math.max(...ys)] }),
      );
    }

    // Editing steps (the GM window's wheel, aim handle and new shapes)
    {
      check(
        'the wheel steps sizes to the next 5 ft, and never below 5 ft',
        areasLib.stepSize(12, 1) === 15 &&
          areasLib.stepSize(15, 2) === 25 &&
          areasLib.stepSize(12, -1) === 10 &&
          areasLib.stepSize(5, -3) === 5 &&
          areasLib.stepSize(498, 1) === areasLib.MAX_RADIUS_FT,
      );
      const line = { ...square(30), shape: 'line', widthFt: 5 };
      check(
        'the wheel over a line changes its width, over anything else its size',
        areasLib.resizeArea(line, 1).widthFt === 10 &&
          areasLib.resizeArea(line, 1).radiusFt === 30 &&
          areasLib.resizeArea(square(10), 1).radiusFt === 15,
      );
      const cone = { ...square(15), shape: 'cone', x: 0, y: 0 };
      const cell = measured.cell / measured.feetPerCell; // pixels per foot
      const aimed = areasLib.aimArea(cone, { x: 0, y: 23 * cell }, measured, false);
      const snapped = areasLib.aimArea(cone, { x: 20 * cell, y: 8 * cell }, measured, true);
      check(
        'aiming points a cone at the handle, its length in 5 ft steps; Ctrl keeps to 45°',
        aimed.angle === 90 && aimed.radiusFt === 25 && snapped.angle === 0,
        JSON.stringify({ aimed: [aimed.angle, aimed.radiusFt], snapped: snapped.angle }),
      );
      const length = (from, toFt) =>
        areasLib.aimArea({ ...cone, radiusFt: from }, { x: toFt * cell, y: 0 }, measured, false).radiusFt;
      check(
        'an aimed length holds until dragged 4 ft past it: 10 ft grows at 14, 15 ft shrinks at 11',
        length(10, 13.9) === 10 &&
          length(10, 14.1) === 15 &&
          length(15, 11.1) === 15 &&
          length(15, 10.9) === 10 &&
          length(10, 6.1) === 10 &&
          length(10, 5.9) === 5,
      );
      check(
        'a square near a right angle settles onto the grid',
        areasLib.aimArea(square(10), { x: 100, y: 4 }, measured, false).angle === 0 &&
          Math.round(areasLib.aimArea(square(10), { x: 100, y: 50 }, measured, false).angle) === 27,
      );
      check(
        "a square's side follows its handle in 5 ft steps, never below 5 ft",
        areasLib.aimArea(square(10), { x: 11 * cell, y: 0 }, measured, false).radiusFt === 20 &&
          areasLib.aimArea(square(10), { x: 0, y: -4 * cell }, measured, false).radiusFt === 10 &&
          areasLib.aimArea(square(10), { x: 0.5 * cell, y: 0 }, measured, false).radiusFt === 5,
      );
      const added = areasLib.newArea('line', { x: 5, y: 6 }, 'magic', { x: 0, y: -1 });
      check(
        'a new area takes its default size and points along the direction given',
        added.radiusFt === areasLib.DEFAULT_AREA_FT.line &&
          added.angle === 270 &&
          added.x === 5 &&
          added.kind === 'magic',
        JSON.stringify(added),
      );
      const spot = (taken) =>
        JSON.stringify(areasLib.freeSpot({ x: 500, y: 500 }, { x: 100, y: 100 }, taken));
      check(
        'a new area goes where it is asked, or steps on past the areas already there',
        spot([]) === '{"x":500,"y":500}' &&
          spot([{ x: 900, y: 100 }]) === '{"x":500,"y":500}' &&
          spot([{ x: 520, y: 490 }]) === '{"x":600,"y":600}' &&
          spot([{ x: 600, y: 600 }]) === '{"x":500,"y":500}' &&
          spot([
            { x: 600, y: 600 },
            { x: 500, y: 500 },
          ]) === '{"x":700,"y":700}',
        spot([{ x: 520, y: 490 }]),
      );
      // On a 1000 × 800 map, a row of new areas never leaves it
      const mapSize = { w: 1000, h: 800 };
      const row = [];
      for (let i = 0; i < 40; i++) {
        row.push(areasLib.freeSpot({ x: 500, y: 500 }, { x: 100, y: 100 }, row, mapSize));
      }
      const offMap = row.filter((p) => p.x < 0 || p.y < 0 || p.x > mapSize.w || p.y > mapSize.h);
      const wrapped = areasLib.freeSpot(
        { x: 500, y: 500 },
        { x: 100, y: 100 },
        [
          { x: 500, y: 500 },
          { x: 600, y: 600 },
          { x: 700, y: 700 },
          { x: 800, y: 800 },
        ],
        mapSize,
      );
      check(
        'new areas stay on the map: a row that runs past an edge goes on from the other side',
        offMap.length === 0 && wrapped.x === 900 && wrapped.y === 100,
        JSON.stringify({ offMap, wrapped }),
      );
      const outside = areasLib.freeSpot({ x: -50, y: 900 }, { x: 100, y: 100 }, [], mapSize);
      check(
        'a new area asked for off the map is put on its edge',
        outside.x === 0 && outside.y === 800,
        JSON.stringify(outside),
      );
      const upright = { rotation: 0, mirrorHorizontal: false, mirrorVertical: false };
      const step = (orientation, displayScale) =>
        JSON.stringify(areasLib.newAreaStep(measured, orientation, displayScale));
      check(
        'areas added one after another step down and to the right on screen, whole squares far enough apart to grab',
        step(upright, 1) === '{"x":100,"y":100}' &&
          step(upright, 0.1) === '{"x":400,"y":400}' &&
          step({ ...upright, rotation: 90 }, 1) === '{"x":100,"y":-100}',
        step(upright, 0.1),
      );
    }

    // The text screen: kill phrases are random and never the same twice in a
    // row; the GM's own lines are one line of plain text
    {
      const {
        KILL_PHRASES,
        MAX_SCREEN_TEXT,
        cleanScreenText,
        isScreenText,
        parseScreenTexts,
        pickKillPhrase,
      } = textLib;
      check(
        'a kill screen phrase is never the one just shown',
        KILL_PHRASES.every((previous) =>
          [0, 0.5, 0.999999].every((r) => {
            const next = pickKillPhrase(previous, [], () => r);
            return next !== previous && KILL_PHRASES.includes(next);
          }),
        ),
      );
      check(
        'the first kill screen can be any phrase',
        KILL_PHRASES.every((phrase, i) => pickKillPhrase(null, [], () => i / KILL_PHRASES.length) === phrase),
      );
      const own = ['Bones crack', 'FINISH IT!'];
      const picked = new Set([0, 0.3, 0.6, 0.9].map((r) => pickKillPhrase(null, own, () => r)));
      check(
        'the GM’s own kill lines join the pick, each once',
        picked.size === 3 &&
          picked.has('Bones crack') &&
          [...picked].every((p) => [...KILL_PHRASES, ...own].includes(p)),
        JSON.stringify([...picked]),
      );
      const long = 'x'.repeat(MAX_SCREEN_TEXT);
      check(
        'a line is tidied: its ends trimmed and spaces run together',
        cleanScreenText('  Chapter 3:   The Sunken Keep ') === 'Chapter 3: The Sunken Keep' &&
          cleanScreenText(long) === long &&
          isScreenText('Short rest') &&
          !isScreenText(' Short rest'),
      );
      check(
        'and refused when empty, too long, of two lines, turned around, or not text',
        [
          '',
          '   ',
          long + 'x',
          'Line one\nline two',
          'tab\there',
          '\u202eesrever',
          null,
          5,
          ['Short rest'],
        ].every((value) => cleanScreenText(value) === null && !isScreenText(value)),
      );
      check(
        'the kept lines are a list of clean lines, each once, marked kill or not',
        JSON.stringify(parseScreenTexts([{ text: 'Short rest', kill: false }])) ===
          '[{"text":"Short rest","kill":false}]' &&
          parseScreenTexts([{ text: 'Short rest' }]) === undefined &&
          parseScreenTexts([{ text: ' Short rest', kill: false }]) === undefined &&
          parseScreenTexts([
            { text: 'Short rest', kill: false },
            { text: 'Short rest', kill: true },
          ]) === undefined &&
          parseScreenTexts(Array.from({ length: 51 }, (_, i) => ({ text: `Line ${i}`, kill: false }))) ===
            undefined &&
          parseScreenTexts('Short rest') === undefined,
      );
      check(
        'and saved with the settings, none until one is kept',
        (await lib.loadSnapshot()).settings.screenTexts.length === 0 &&
          (await lib.saveSettings({ screenTexts: [{ text: '<b>Bold</b>', kill: 'yes' }] })) === false &&
          (await lib.saveSettings({ screenTexts: [{ text: 'Chapter 3', kill: false }] })) === true &&
          (await lib.loadSnapshot()).settings.screenTexts[0]?.text === 'Chapter 3' &&
          (await lib.saveSettings({ screenTexts: [] })) === true,
      );
    }

    // Rule hints, the same way: random, never twice in a row, and only known ones pass
    {
      const { LOADING_HINTS, isLoadingHint, pickLoadingHint } = hintsLib;
      check(
        'a rule hint is never the one just shown',
        LOADING_HINTS.every((previous) =>
          [0, 0.5, 0.999999].every((r) => {
            const next = pickLoadingHint(previous, () => r);
            return next !== previous && LOADING_HINTS.includes(next);
          }),
        ),
      );
      check(
        'the first rule hint can be any of them',
        LOADING_HINTS.every(
          (hint, i) => pickLoadingHint(null, () => (i + 0.5) / LOADING_HINTS.length) === hint,
        ),
      );
      check(
        'only known hints count',
        isLoadingHint(LOADING_HINTS[0]) &&
          !isLoadingHint(`${LOADING_HINTS[0]} `) &&
          !isLoadingHint('<b>hi</b>') &&
          !isLoadingHint(null),
      );
    }

    // The squares a spell area covers: circles counted as movement, other shapes by half a square
    {
      const { coveredSquares, squaresPaths, MAX_AREA_SQUARES } = areasLib;
      const grid = { cell: 50, offsetX: 0, offsetY: 0, rule: 'alternate' };
      const disc = (shape, x, y, feet, extra = {}) => ({
        x,
        y,
        radius: (feet / 5) * 50,
        kind: 'fire',
        shape,
        angle: 0,
        width: 50,
        ...extra,
      });
      const count = (area, g = grid) => coveredSquares(area, g)?.length ?? null;
      const has = (area, col, row) => coveredSquares(area, grid).some((s) => s.col === col && s.row === row);
      // Spirit Guardians from a creature's square: 15 ft, 5-10-5 diagonals
      const guardians = disc('emanation', 125, 125, 15);
      check(
        'a 15 ft emanation counts diagonals 5, 10, 5: 36 squares round the creature',
        count(guardians) === 37 - 1,
        String(count(guardians)),
      );
      check(
        "it reaches 3 squares straight out and 2 diagonally, not 3, and leaves out the creature's own square",
        has(guardians, 5, 2) &&
          has(guardians, 4, 4) &&
          !has(guardians, 5, 5) &&
          !has(guardians, 5, 4) &&
          !has(guardians, 2, 2),
      );
      check(
        'with every square counted the same, it is a 7 × 7 square with a hole for the creature',
        count(guardians, { ...grid, rule: 'uniform' }) === 48,
      );
      check("a 5 ft emanation is the creature's 8 neighbours", count(disc('emanation', 125, 125, 5)) === 8);
      check(
        'a 15 ft circle centred in a square is a sphere, not an emanation: 29 squares at least half covered, its middle one too',
        count(disc('circle', 125, 125, 15)) === 29 &&
          has(disc('circle', 125, 125, 15), 2, 2) &&
          count(disc('circle', 125, 125, 15), { ...grid, rule: 'uniform' }) === 29,
        String(count(disc('circle', 125, 125, 15))),
      );
      // Fireball from a grid intersection: 20 ft, every square at least half covered
      check(
        'a 20 ft sphere from a grid corner covers the 52 squares it covers at least half of',
        count(disc('circle', 100, 100, 20)) === 52,
        String(count(disc('circle', 100, 100, 20))),
      );
      check(
        'a sphere counts a square two thirds covered, not one a sixth covered',
        has(disc('circle', 100, 100, 20), 5, 3) && !has(disc('circle', 100, 100, 20), 5, 4),
      );
      check(
        'a sphere is the same under either Movement rule',
        count(disc('circle', 100, 100, 20), { ...grid, rule: 'uniform' }) === 52,
      );
      check(
        'a 5 ft sphere from a corner covers the 4 squares round it',
        count(disc('circle', 100, 100, 5)) === 4,
      );
      check(
        'a 10 ft cube on the grid covers its 4 squares',
        count(disc('square', 100, 100, 10)) === 4,
        String(count(disc('square', 100, 100, 10))),
      );
      check(
        'a 30 ft line along a grid line covers half of the rows either side: both count',
        count(disc('line', 0, 100, 30)) === 12,
        String(count(disc('line', 0, 100, 30))),
      );
      check(
        'a 30 ft line through the middle of a row covers that row',
        count(disc('line', 0, 125, 30)) === 6 && has(disc('line', 0, 125, 30), 0, 2),
      );
      const cone = disc('cone', 100, 100, 15);
      const coneSquares = coveredSquares(cone, grid);
      check(
        'a 15 ft cone from a grid corner covers the 4 squares it covers at least half of',
        coneSquares.length === 4 &&
          coneSquares.every((s) => s.col >= 3 && s.col <= 4 && s.row >= 1 && s.row <= 2),
        JSON.stringify(coneSquares),
      );
      // Its edges cut squares exactly in half, whichever way it is aimed
      const aimed = [15, 30, 60].map((feet) =>
        [45, 135, 225, 315].map((angle) =>
          count(disc('cone', 1013, 1013, feet, { angle }), {
            ...grid,
            offsetX: 13,
            offsetY: 13,
          }),
        ),
      );
      check(
        'a cone aimed at 45° covers the squares it covers exactly half of, the same in all four directions',
        JSON.stringify(aimed) === JSON.stringify([Array(4).fill(6), Array(4).fill(20), Array(4).fill(72)]),
        JSON.stringify(aimed),
      );
      // House rule (Settings: Cones catch the square at their tip): of the
      // squares at a cone's tip, the one it covers most counts even under half
      {
        const tipGrid = { ...grid, coneTip: true };
        const steep = disc('cone', 100, 100, 15, { angle: -75 });
        const hasIn = (area, g, col, row) =>
          coveredSquares(area, g).some((s) => s.col === col && s.row === row);
        check(
          'by the rules, a cone aimed steeply can skip the square in front of its tip but catch the one behind',
          !hasIn(steep, grid, 2, 1) && hasIn(steep, grid, 2, 0),
        );
        check(
          'with the house rule, it catches the square in front of its tip too, and nothing else',
          hasIn(steep, tipGrid, 2, 1) && count(steep, tipGrid) === count(steep) + 1,
          `${count(steep)} → ${count(steep, tipGrid)}`,
        );
        check(
          'a cone along a grid line covers the two squares at its tip alike: both count',
          count(cone, tipGrid) === 6 && hasIn(cone, tipGrid, 2, 1) && hasIn(cone, tipGrid, 2, 2),
          String(count(cone, tipGrid)),
        );
        // From just inside the caster's square (2, 2), near its top edge,
        // aimed up and to the left: the square in front, not the caster's own
        const fromInside = disc('cone', 110, 108, 15, { angle: -108 });
        check(
          'a cone starting inside the caster’s square catches the square in front of it, not the caster’s',
          !hasIn(fromInside, grid, 2, 1) &&
            hasIn(fromInside, tipGrid, 2, 1) &&
            !hasIn(fromInside, tipGrid, 2, 2) &&
            count(fromInside, tipGrid) === count(fromInside) + 1,
          JSON.stringify(coveredSquares(fromInside, tipGrid)),
        );
        const diagonal = disc('cone', 100, 100, 15, { angle: -45 });
        check(
          'where the square at its tip is half covered already, the house rule changes nothing',
          count(diagonal, tipGrid) === count(diagonal),
        );
        check(
          'other shapes are counted by the rules alone',
          count(disc('line', 0, 100, 30), tipGrid) === 12 &&
            count(disc('circle', 100, 100, 20), tipGrid) === 52,
        );
      }
      check('a huge area shows no squares', coveredSquares(disc('circle', 0, 0, 500), grid) === null);
      // Squares only draws the shape of an area whose squares aren't worked out
      const sizes = [
        ['circle', 245],
        ['circle', 255],
        ['emanation', 240],
        ['emanation', 255],
        ['square', 490],
        ['square', 510],
        ['cone', 500],
        ['line', 500, { angle: 45 }],
        ['circle', 20],
      ];
      const disagree = sizes.filter(
        ([shape, feet, extra]) =>
          areasLib.tooLargeForSquares(disc(shape, 1000, 1000, feet, extra), grid) !==
          (coveredSquares(disc(shape, 1000, 1000, feet, extra), grid) === null),
      );
      check(
        'an area is too large for its squares exactly when none are worked out, of each shape',
        disagree.length === 0 &&
          areasLib.tooLargeForSquares(disc('circle', 0, 0, 255), grid) &&
          !areasLib.tooLargeForSquares(disc('circle', 0, 0, 245), grid),
        disagree.map(([shape, feet]) => `${shape} ${feet} ft`).join(', '),
      );
      check(
        'the limit leaves room for a 120 ft radius',
        coveredSquares(disc('circle', 0, 0, 120), grid) !== null && MAX_AREA_SQUARES >= 2500,
      );
      const paths = squaresPaths(
        [
          { col: 0, row: 0 },
          { col: 1, row: 0 },
        ],
        grid,
      );
      check(
        'two squares side by side are outlined as one shape',
        paths.edge.split('M').length - 1 === 6 && paths.fill.split('Z').length - 1 === 2,
        paths.edge,
      );
    }

    // ── Lighting (Universal VTT maps) ───────────────────────────────────────
    {
      const { lightingFrom, lightReaches, normalizeLighting, placeOffWalls, visibilityPolygon } = lightingLib;
      const light = { x: 0, y: 0, range: 100, color: '#ffcc88', intensity: 1 };
      // A wall from (50, -20) to (50, 20), between the light and (80, 0)
      const wall = [50, -20, 50, 20];
      check(
        'a light reaches a point within its range with nothing between',
        lightReaches(light, 80, 0, []) && !lightReaches(light, 120, 0, []),
      );
      check(
        'a wall between a light and a point casts a shadow over it',
        !lightReaches(light, 80, 0, wall) &&
          lightReaches(light, 80, 40, wall) &&
          lightReaches(light, 30, 0, wall),
      );
      const scene = (open) => ({
        walls: [],
        doors: [{ id: 'd1', a: { x: 50, y: -20 }, b: { x: 50, y: 20 }, open }],
        lights: [light],
        ambient: '#202020',
        bakedLighting: false,
      });
      const closed = lightingFrom('m_lit', scene(false));
      const opened = lightingFrom('m_lit', scene(true));
      check(
        'a closed door casts a shadow, an open one lets the light through',
        !lightReaches(light, 80, 0, closed.segments) && lightReaches(light, 80, 0, opened.segments),
      );
      {
        // A room 0 to 50 across, -20 to 20 down, inside open ground: a torch
        // exactly on its right wall, and one in its top-left corner
        const roomWalls = [0, -20, 50, -20, 50, -20, 50, 20, 50, 20, 0, 20, 0, 20, 0, -20];
        const onWall = { ...light, x: 50, y: 0 };
        const inCorner = { ...light, x: 0, y: -20 };
        check(
          'a light exactly on a wall lights the smaller side of it (the room), not both',
          lightReaches(onWall, 20, 0, roomWalls) &&
            !lightReaches(onWall, 80, 0, roomWalls) &&
            lightReaches(inCorner, 10, -10, roomWalls) &&
            !lightReaches(inCorner, -10, -30, roomWalls) &&
            !lightReaches(inCorner, 10, -30, roomWalls),
        );
        const moved = placeOffWalls(onWall, roomWalls);
        check(
          'a light on a wall is moved just off it, into the room; one off the walls stays as it is',
          moved.x === 49.5 && moved.y === 0 && placeOffWalls({ ...light, x: 25 }, roomWalls).x === 25,
          JSON.stringify(moved),
        );
        // At the free end of a wall the light goes every way, as it did
        check(
          'a light at the free end of a wall lights both sides of it',
          lightReaches({ ...light, x: 50, y: 20 }, 30, 0, wall) &&
            lightReaches({ ...light, x: 50, y: 20 }, 70, 0, wall),
        );
      }
      const withWindow = lightingFrom('m_lit', {
        ...scene(false),
        doors: [{ id: 'w1', a: { x: 50, y: -20 }, b: { x: 50, y: 20 }, open: false, window: true }],
      });
      check('light passes through a window', lightReaches(light, 80, 0, withWindow.segments));
      {
        const { blockingSegments, setDoorOpen } = sceneLib;
        const windowed = {
          walls: [[0, 0, 10, 0]],
          doors: [
            { id: 'shut', a: { x: 0, y: 5 }, b: { x: 5, y: 5 }, open: false },
            { id: 'ajar', a: { x: 0, y: 6 }, b: { x: 5, y: 6 }, open: true },
            { id: 'pane', a: { x: 0, y: 7 }, b: { x: 5, y: 7 }, open: false, window: true },
          ],
          lights: [],
          ambient: '#ffffff',
          bakedLighting: false,
        };
        check(
          'walls and closed doors block; windows only when the fog tools stop at them',
          JSON.stringify(Array.from(blockingSegments(windowed))) === '[0,0,10,0,0,5,5,5]' &&
            JSON.stringify(Array.from(blockingSegments(windowed, true))) === '[0,0,10,0,0,5,5,5,0,7,5,7]',
          JSON.stringify(Array.from(blockingSegments(windowed, true))),
        );
        check(
          'a window doesn’t open',
          setDoorOpen(windowed, 'pane', true).doors[2].open === false &&
            setDoorOpen(windowed, 'shut', true).doors[0].open === true,
        );
      }
      check(
        'a scene without darkness sends no lighting, lights or not: they can’t brighten the map',
        lightingFrom('m_lit', { ...scene(false), ambient: '#ffffff' }) === null &&
          lightingFrom('m_lit', { ...scene(false), lights: [], ambient: '#ffffff' }) === null,
      );
      check(
        'lights painted into the image are still drawn once the map is dark',
        lightingFrom('m_lit', { ...scene(false), bakedLighting: true }).lights.length === 1,
      );
      // A torch 20 px from one long wall that runs far past its reach: along
      // the lit side of the wall, the light reaches (the wall leaves the
      // light's square, a corner of the lit area)
      const longWall = [-1000, 20, 1000, 20];
      check(
        'a long wall past a light’s reach doesn’t darken its lit side',
        lightReaches(light, 60, 10, longWall) &&
          lightReaches(light, -60, 10, longWall) &&
          lightReaches(light, 60, 18, longWall) &&
          !lightReaches(light, 0, 40, longWall),
      );
      // Two walls crossing in front of a light, as an X: the light reaches up to them
      const cross = [40, -30, 80, 30, 40, 30, 80, -30];
      check(
        'walls that cross don’t cut off light in front of the crossing',
        lightReaches(light, 55, 0, cross) && !lightReaches(light, 90, 0, cross),
      );
      check(
        'lighting sent over IPC is checked',
        normalizeLighting(closed)?.segments.length === 4 &&
          normalizeLighting({ ...closed, mapId: '../x' }) === null &&
          normalizeLighting({ ...closed, segments: [1, 2, 3] }) === null &&
          normalizeLighting({ ...closed, segments: [1, 2, 3, Infinity] }) === null &&
          normalizeLighting({ ...closed, lights: [{ ...light, color: 'red' }] }) === null &&
          normalizeLighting({ ...closed, segments: new Array(52_000 * 4).fill(0) }) === null,
      );
      // About what a large Dungeondraft map has: 2000 wall segments on a
      // 40 × 40 square map (256 px a square), 20 lights reaching 6 squares
      const cell = 256;
      const segments = [];
      let seed = 1;
      const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      for (let i = 0; i < 2000; i++) {
        const x = random() * 40 * cell;
        const y = random() * 40 * cell;
        segments.push(x, y, x + (random() - 0.5) * cell * 2, y + (random() - 0.5) * cell * 2);
      }
      const lights = Array.from({ length: 20 }, () => ({
        x: random() * 40 * cell,
        y: random() * 40 * cell,
        range: 6 * cell,
      }));
      const started = performance.now();
      let points = 0;
      for (const each of lights) points += visibilityPolygon(each.x, each.y, each.range, segments).length / 2;
      const ms = performance.now() - started;
      check(
        '20 lights among 2000 walls take well under a second to work out',
        ms < 1000,
        `${ms.toFixed(1)} ms, ${points} points`,
      );
    }

    // Player window placement: full screen on a display the GM window isn't on
    {
      const { pickPlayerDisplay, centredIn } = placementLib;
      const display = (id, x, width, height) => ({
        id,
        bounds: { x, y: 0, width, height },
        workArea: { x, y: 0, width, height: height - 40 },
      });
      const laptop = display(1, 0, 1920, 1080);
      const tv = display(2, 1920, 3840, 2160);
      const monitor = display(3, -1920, 1920, 1080);
      check(
        'with one display the player window opens in a window',
        pickPlayerDisplay([laptop], 1, null) === null,
      );
      check(
        'with one display, the last one used makes no difference',
        pickPlayerDisplay([laptop], 1, 1) === null,
      );
      check(
        'with a TV beside the laptop it opens on the TV',
        pickPlayerDisplay([laptop, tv], 1, null) === tv,
      );
      check(
        'with several others it opens on the largest',
        pickPlayerDisplay([monitor, laptop, tv], 1, null) === tv,
      );
      check(
        'it opens on the display it was last on',
        pickPlayerDisplay([monitor, laptop, tv], 1, 3) === monitor,
      );
      check(
        'but never on the GM window’s display, nor on one no longer connected',
        pickPlayerDisplay([laptop, tv], 1, 1) === tv && pickPlayerDisplay([laptop, tv], 1, 3) === tv,
      );
      check(
        'with the GM window gone, any display will do',
        pickPlayerDisplay([laptop], null, null) === laptop,
      );
      const placed = centredIn(tv.workArea);
      check(
        'the window is centred on its display',
        placed.x === 1920 + (3840 - 1024) / 2 && placed.y === (2120 - 768) / 2 && placed.width === 1024,
        JSON.stringify(placed),
      );
      const small = centredIn({ x: 0, y: 0, width: 800, height: 600 });
      check(
        'and shrunk to fit a small one',
        small.x === 0 && small.y === 0 && small.width === 800 && small.height === 600,
        JSON.stringify(small),
      );

      // The menu beside Player screen
      const { screenOptions, placementOn } = placementLib;
      const named = { ...tv, label: ' Living room TV ', scaleFactor: 1.5 };
      const listed = screenOptions([named, laptop, monitor], 1, null, null);
      check(
        'the screens are numbered left to right',
        listed.map((option) => `${option.name}=${option.id}`).join(',') ===
          'Screen 1=3,Screen 2=1,Screen 3=2',
        JSON.stringify(listed),
      );
      check(
        'with their names and sizes in pixels',
        listed[2].label === 'Living room TV' && listed[2].width === 5760 && listed[2].height === 3240,
        JSON.stringify(listed[2]),
      );
      check(
        'the GM window’s screen is marked, and the one the player window would open on ticked',
        listed[1].gm &&
          !listed[2].gm &&
          listed
            .filter((option) => option.current)
            .map((o) => o.id)
            .join() === '2',
      );
      check(
        'an open player window is ticked where it is',
        screenOptions([tv, laptop, monitor], 1, 3, 2).find((option) => option.current)?.id === 3,
      );
      check('on a single screen it is the GM window’s', screenOptions([laptop], 1, null, null)[0].current);
      check(
        'the player window is full screen on another screen, in a window on the GM window’s',
        placementOn(tv, 1).fullscreen && !placementOn(laptop, 1).fullscreen,
      );
    }

    // Keyboard shortcuts: one table for the key handler and the shortcuts list
    {
      const press = (key, modifiers = {}) =>
        shortcutsLib.bindingFor({
          key,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          ...modifiers,
        })?.command ?? null;
      check(
        'held, only undo, redo, the zooms, the brush size and the arrow keys repeat',
        [...new Set(shortcutsLib.KEY_BINDINGS.filter((b) => b.repeats).map((b) => b.command))]
          .sort()
          .join() === 'brushSize,nudgeArea,redo,undo,viewZoomIn,viewZoomOut,zoomIn,zoomOut' &&
          shortcutsLib.KEY_BINDINGS.every((b) =>
            shortcutsLib.KEY_BINDINGS.every(
              (other) => other.command !== b.command || other.repeats === b.repeats,
            ),
          ),
      );
      check(
        'keys find their commands, with and without modifiers',
        press('z', { ctrlKey: true }) === 'undo' &&
          press('Z', { ctrlKey: true, shiftKey: true }) === 'redo' &&
          press('y', { metaKey: true }) === 'redo' &&
          press('b') === 'blackout' &&
          press('B', { shiftKey: true }) === 'slideshow' &&
          press('p') === 'pingCircle' &&
          press('d') === 'pingDot' &&
          press('b', { ctrlKey: true }) === 'toggleLibrary' &&
          press('k', { ctrlKey: true }) === 'killScreen' &&
          press('K', { ctrlKey: true, shiftKey: true }) === 'textPanel' &&
          // Plain K picks the Markers tool; only Ctrl+K shows the kill screen
          press('k') === 'markersTool' &&
          press('V', { shiftKey: true }) === 'viewTool' &&
          press('?', { shiftKey: true }) === 'showShortcuts' &&
          press('ArrowUp', { shiftKey: true }) === 'nudgeArea',
      );
      check(
        'AltGr still sizes the brush, but Alt keeps plain keys from acting',
        press(']', { ctrlKey: true, altKey: true }) === 'brushSize' &&
          press('v', { altKey: true }) === null &&
          press('q') === null,
      );
      const listed = new Set(
        shortcutsLib.SHORTCUT_GROUPS.flatMap((group) =>
          group.shortcuts.flatMap(([, ways]) =>
            ways.filter((way) => typeof way !== 'string').map((way) => way.keys),
          ),
        ),
      );
      const labelled = new Set(
        shortcutsLib.KEY_BINDINGS.filter((binding) => binding.label).map((binding) => binding.command),
      );
      const commands = new Set(shortcutsLib.KEY_BINDINGS.map((binding) => binding.command));
      check(
        'the shortcuts list shows every command, each with its keys',
        [...commands].every((command) => listed.has(command) && labelled.has(command)) &&
          [...listed].every((command) => commands.has(command)),
        [...commands].filter((command) => !listed.has(command) || !labelled.has(command)).join(', '),
      );
    }

    // Rotation and mirroring: each way round undoes the other, for every orientation
    {
      let roundTrips = true;
      for (const rotation of [0, 90, 180, 270]) {
        for (const mirrorHorizontal of [false, true]) {
          for (const mirrorVertical of [false, true]) {
            const orientation = { rotation, mirrorHorizontal, mirrorVertical };
            const media = { w: 400, h: 300 };
            const point = { x: 37, y: 251 };
            const back = geometryLib.orientedToMap(
              geometryLib.mapToOriented(point, media, orientation),
              media,
              orientation,
            );
            const direction = geometryLib.screenToMapDirection(
              geometryLib.mapToScreenDirection({ x: 3, y: -7 }, orientation),
              orientation,
            );
            if (Math.abs(back.x - point.x) > 1e-9 || Math.abs(back.y - point.y) > 1e-9) roundTrips = false;
            if (direction.x !== 3 || direction.y !== -7) roundTrips = false;
          }
        }
      }
      const turned = geometryLib.mapToOriented(
        { x: 0, y: 0 },
        { w: 400, h: 300 },
        {
          rotation: 90,
          mirrorHorizontal: false,
          mirrorVertical: false,
        },
      );
      check(
        'map and screen coordinates convert both ways in every orientation',
        roundTrips && turned.x === 300 && turned.y === 0,
        JSON.stringify(turned),
      );
      // Ctrl + drag on the player frame: its corner (on the turned map) goes
      // to the nearest corner of the grid's squares, in every orientation
      const gridMedia = { w: 1000, h: 800 };
      const pan = { x: 333, y: 257 };
      const onLine = (value, offset) => {
        const squares = (value - offset) / measured.cell;
        return Math.abs(squares - Math.round(squares)) < 1e-9;
      };
      let panOnGrid = true;
      for (const rotation of [0, 90, 180, 270]) {
        for (const mirrorHorizontal of [false, true]) {
          const orientation = { rotation, mirrorHorizontal, mirrorVertical: false };
          const snapped = geometryLib.snapPanToGrid(pan, measured, gridMedia, orientation);
          const corner = geometryLib.orientedToMap(snapped, gridMedia, orientation);
          if (!onLine(corner.x, measured.offsetX) || !onLine(corner.y, measured.offsetY)) panOnGrid = false;
          if (Math.hypot(snapped.x - pan.x, snapped.y - pan.y) > measured.cell / Math.SQRT2 + 1e-9) {
            panOnGrid = false;
          }
        }
      }
      const uprightPan = geometryLib.snapPanToGrid(pan, measured, gridMedia, {
        rotation: 0,
        mirrorHorizontal: false,
        mirrorVertical: false,
      });
      check(
        'Ctrl puts the player view’s corner on the nearest grid corner, however the map is turned',
        panOnGrid && uprightPan.x === 310 && uprightPan.y === 260,
        JSON.stringify(uprightPan),
      );
    }

    check('a new map has no grid or circles', c.grid === null && c.circles.length === 0);
    check('saveMapGrid stores the grid', (await lib.saveMapGrid(c.id, measured)) === true);
    check(
      'saveMapGrid rejects an invalid grid',
      (await lib.saveMapGrid(c.id, { cell: -4, offsetX: 0, offsetY: 0, feetPerCell: 5 })) === false,
    );
    const goodCircle = { id: 'c1', x: 160, y: 110, radiusFt: 15, kind: 'magic' };
    const goblin = await lib.addToken('Goblin', makePng({ width: 32, height: 32, rgb: [40, 160, 60] }));
    await lib.saveMapView(c.id, {
      zoom: 1,
      pan: null,
      rotation: 0,
      mirrorHorizontal: false,
      mirrorVertical: false,
      circles: [
        goodCircle,
        { id: 'c1', x: 1, y: 1, radiusFt: 5, kind: 'fire' }, // duplicate id
        { id: '../x', x: 1, y: 1, radiusFt: 5, kind: 'fire' }, // unsafe id
        { id: 'c2', x: 1, y: 1, radiusFt: 5, kind: 'lava' }, // unknown kind: kept as magic
        { id: 'c3', x: 1, y: 1, radiusFt: 9999, kind: 'poison' }, // clamped
      ],
      rooms: [
        { id: 'r1', x: 10, y: 20, width: 100, height: 50, name: '  Throne room  ' },
        { id: 'r1', x: 0, y: 0, width: 5, height: 5 }, // duplicate id
        { id: 'r2', x: 0, y: 0, width: 0, height: 5 }, // no area
        { id: 'r3', x: 0, y: 0, width: Infinity, height: 5 }, // not finite
        { id: '../r', x: 0, y: 0, width: 5, height: 5 }, // unsafe id
        { id: 'r4', x: 200, y: 0, width: 40, height: 40, name: 42 }, // a name that isn't text
      ],
      markers: [
        { id: 'k1', x: 150, y: 150, radius: 50, color: 'blue', letter: 'G' },
        { id: 'k1', x: 0, y: 0, radius: 5, color: 'red' }, // duplicate id
        { id: 'k2', x: 0, y: 0, radius: 0, color: 'red' }, // no size
        { id: 'k3', x: NaN, y: 0, radius: 5, color: 'red' }, // not finite
        { id: '../k', x: 0, y: 0, radius: 5, color: 'red' }, // unsafe id
        // An unknown colour is kept as red; a letter that isn't one is left out
        { id: 'k4', x: 10, y: 10, radius: 20, color: 'purple', letter: 'gg' },
      ],
      tokens: [
        {
          id: 'o1',
          tokenId: goblin.id,
          x: 150,
          y: 150,
          radius: 50,
          name: 'Goblin',
          color: 'red',
          rotation: 90,
        },
        { id: 'o1', x: 0, y: 0, radius: 5, name: 'Twin', color: 'red', rotation: 0 }, // duplicate id
        { id: 'o2', x: 0, y: 0, radius: 0, name: '', color: 'red', rotation: 0 }, // no size
        { id: '../o', x: 0, y: 0, radius: 5, name: '', color: 'red', rotation: 0 }, // unsafe id
        // A plain token: an unknown colour shows as none, a turn is kept to 45° steps,
        // a picture id that isn't one is dropped, and only flags that are on stay
        {
          id: 'o3',
          tokenId: 'm_not-a-token',
          x: 250,
          y: 150,
          radius: 25,
          name: '  3  ',
          color: 'purple',
          rotation: 100,
          hidden: true,
          defeated: false,
          nameShown: 'yes',
        },
      ],
    });
    const calibrated = (await lib.loadSnapshot()).maps.find((m) => m.id === c.id);
    check(
      'fog rooms persist, invalid ones are dropped',
      JSON.stringify(calibrated.rooms?.map((room) => room.id)) === '["r1","r4"]' &&
        calibrated.rooms[0].width === 100,
      JSON.stringify(calibrated.rooms),
    );
    check(
      'markers persist with their letter, invalid ones are dropped, an unknown colour shows as red',
      JSON.stringify(calibrated.markers) ===
        JSON.stringify([
          { id: 'k1', x: 150, y: 150, radius: 50, color: 'blue', letter: 'G' },
          { id: 'k4', x: 10, y: 10, radius: 20, color: 'red' },
        ]),
      JSON.stringify(calibrated.markers),
    );
    check(
      'tokens persist, invalid ones are dropped, an unknown colour shows as none, turns keep to 45° steps',
      JSON.stringify(calibrated.tokens) ===
        JSON.stringify([
          {
            id: 'o1',
            tokenId: goblin.id,
            x: 150,
            y: 150,
            radius: 50,
            name: 'Goblin',
            color: 'red',
            rotation: 90,
          },
          { id: 'o3', x: 250, y: 150, radius: 25, name: '3', color: 'none', rotation: 90, hidden: true },
        ]),
      JSON.stringify(calibrated.tokens),
    );
    check(
      'room names are saved trimmed, and one that is not text is dropped',
      calibrated.rooms[0].name === 'Throne room' && !('name' in calibrated.rooms[1]),
      JSON.stringify(calibrated.rooms),
    );
    check(
      'a map has at most MAX_ROOMS rooms, and names are cut to MAX_ROOM_NAME',
      roomsLib.normalizeRooms(
        Array.from({ length: roomsLib.MAX_ROOMS + 5 }, (_, i) => ({
          id: `r${i}`,
          x: 0,
          y: 0,
          width: 1,
          height: 1,
        })),
      ).length === roomsLib.MAX_ROOMS &&
        roomsLib.normalizeRooms('nope').length === 0 &&
        roomsLib.normalizeRooms([{ id: 'a', x: 0, y: 0, width: 1, height: 1, name: 'x'.repeat(99) }])[0].name
          .length === roomsLib.MAX_ROOM_NAME,
    );

    // Markers: on a grid they cover whole squares and sit on them; without
    // one their size is a radius in map pixels, in the brush's steps
    {
      const grid = { cell: 50, offsetX: 10, offsetY: 0, feetPerCell: 5 };
      const near = (a, b) => Math.abs(a - b) < 1e-9;
      const at = (point, x, y) => near(point.x, x) && near(point.y, y);
      check(
        'a marker of one or three squares sits in the middle of a square, of two or four on a corner',
        at(markersLib.placeMarker({ x: 70, y: 70 }, markersLib.markerRadius(1, grid), grid), 85, 75) &&
          at(markersLib.placeMarker({ x: 70, y: 70 }, markersLib.markerRadius(2, grid), grid), 60, 50) &&
          at(markersLib.placeMarker({ x: 70, y: 70 }, markersLib.markerRadius(3, grid), grid), 85, 75) &&
          at(markersLib.placeMarker({ x: 70, y: 70 }, markersLib.markerRadius(4, grid), grid), 60, 50),
      );
      check(
        'without a grid a marker stays where it is put',
        at(markersLib.placeMarker({ x: 70.5, y: 71 }, 40, null), 70.5, 71),
      );
      check(
        'a marker of n squares is n squares across',
        markersLib.markerRadius(2, grid) === 50 &&
          markersLib.markerSize({ radius: 50 }, grid) === 2 &&
          markersLib.markerSize({ radius: 50 }, null) === 50,
      );
      check(
        'sizes keep to their range and steps, a square or 10 px per wheel notch',
        markersLib.stepMarkerSize(1, 1, grid) === 2 &&
          markersLib.stepMarkerSize(1, -3, grid) === markersLib.MIN_MARKER_SQUARES &&
          markersLib.stepMarkerSize(markersLib.MAX_MARKER_SQUARES, 1, grid) ===
            markersLib.MAX_MARKER_SQUARES &&
          markersLib.stepMarkerSize(40, 1, null) === 50 &&
          markersLib.stepMarkerSize(40, -10, null) === markersLib.MIN_MARKER_RADIUS &&
          markersLib.clampMarkerSize(10_000, null) === markersLib.MAX_MARKER_RADIUS &&
          markersLib.clampMarkerSize(2.4, grid) === 2,
      );
      const one = { id: 'a', x: 85, y: 75, radius: 25, color: 'green' };
      const grown = markersLib.resizeMarker(one, 2, grid);
      check(
        'a marker grown to two squares moves onto a corner, keeping its colour',
        grown.radius === 50 && at(grown, 110, 100) && grown.color === 'green' && grown.id === 'a',
        JSON.stringify(grown),
      );
      const shrunk = markersLib.resizeMarker(grown, 1, grid);
      const three = markersLib.resizeMarker(grown, 3, grid);
      const backFromFour = markersLib.resizeMarker(
        markersLib.resizeMarker(markersLib.resizeMarker(one, 4, grid), 3, grid),
        1,
        grid,
      );
      check(
        'shrunk again it goes back where it was; grown on, it stays round the square it started on',
        at(shrunk, 85, 75) &&
          shrunk.radius === 25 &&
          at(three, 85, 75) &&
          three.radius === 75 &&
          at(backFromFour, 85, 75),
        JSON.stringify({ shrunk, three, backFromFour }),
      );
      const big = { id: 'b', x: 100, y: 100, radius: 60, color: 'blue' };
      const tiny = { id: 'c', x: 300, y: 300, radius: 1, color: 'red' };
      check(
        'the topmost marker under a point is found, a small one at the size it is drawn',
        markersLib.markerAt([one, big], { x: 90, y: 80 }, 0)?.id === 'b' &&
          markersLib.markerAt([one, big], { x: 400, y: 400 }, 0) === null &&
          markersLib.markerAt([tiny], { x: 305, y: 300 }, 0) === null &&
          markersLib.markerAt([tiny], { x: 305, y: 300 }, 0, 6)?.id === 'c',
      );
      const full = Array.from({ length: markersLib.MAX_MARKERS }, (_, i) => ({ ...one, id: `m${i}` }));
      check(
        'a map has at most MAX_MARKERS markers',
        markersLib.addMarker(full, { ...one, id: 'extra' }).length === markersLib.MAX_MARKERS &&
          markersLib.normalizeMarkers([...full, { ...one, id: 'extra' }]).length === markersLib.MAX_MARKERS &&
          markersLib.normalizeMarkers('nope').length === 0,
      );
      const edited = markersLib.changeMarker([one, big], 'b', (marker) => ({ ...marker, color: 'yellow' }));
      check(
        'markers are changed and removed one at a time',
        edited[1].color === 'yellow' &&
          edited[0] === one &&
          JSON.stringify(markersLib.removeMarker(edited, 'a').map((marker) => marker.id)) === '["b"]',
      );
      const lettered = (...letters) => letters.map((letter, i) => ({ ...one, id: `l${i}`, letter }));
      check(
        'a new marker gets the first letter not yet on the map, A again once all are',
        markersLib.nextMarkerLetter([]) === 'A' &&
          markersLib.nextMarkerLetter(lettered('A', 'C')) === 'B' &&
          markersLib.nextMarkerLetter([one, ...lettered('A')]) === 'B' &&
          markersLib.nextMarkerLetter(lettered(...markersLib.MARKER_LETTERS)) === 'A',
      );
      check(
        'a typed letter is the last one typed, as a capital; anything else is ignored',
        markersLib.typedMarkerLetter('Ab') === 'B' &&
          markersLib.typedMarkerLetter('q') === 'Q' &&
          markersLib.typedMarkerLetter('') === '' &&
          markersLib.typedMarkerLetter('A7') === null &&
          markersLib.typedMarkerLetter('Å') === null,
      );
      check(
        'only one capital A to Z is kept as a letter, and an empty one removes it',
        markersLib
          .normalizeMarkers([
            { ...one, id: 'x1', letter: 'Q' },
            { ...one, id: 'x2', letter: 'q' },
            { ...one, id: 'x3', letter: 'QQ' },
            { ...one, id: 'x4', letter: 5 },
          ])
          .map((marker) => marker.letter ?? '-')
          .join('') === 'Q---' &&
          !('letter' in markersLib.withLetter({ ...one, letter: 'A' }, '')) &&
          markersLib.withLetter(one, 'Z').letter === 'Z',
      );
      check(
        'an edit that changes nothing is told apart from one that does',
        markersLib.sameMarkers([one, big], [{ ...one }, { ...big }]) &&
          !markersLib.sameMarkers([one, big], [one, { ...big, radius: 61 }]) &&
          !markersLib.sameMarkers([one, big], [big, one]) &&
          !markersLib.sameMarkers([one], [{ ...one, letter: 'A' }]) &&
          !markersLib.sameMarkers([one], []),
      );
      check(
        'the four colours are the app’s own: crimson, sky blue, poison green and gold',
        JSON.stringify(markersLib.MARKER_COLORS) === '["red","blue","green","yellow"]' &&
          markersLib.MARKER_STYLES.red.rgb === '196 58 63' &&
          markersLib.MARKER_STYLES.blue.rgb === '86 166 236' &&
          markersLib.MARKER_STYLES.green.rgb === '69 182 73' &&
          markersLib.MARKER_STYLES.yellow.rgb === '201 162 39',
      );
    }

    // Rooms are edited with pure steps; the name is kept as typed until it is saved
    const [added] = roomsLib.addRoom([], { x: 1, y: 2, width: 3, height: 4, extra: true });
    check(
      'a new room has an id and only a rectangle',
      /^r[a-z0-9]+$/.test(added.id) &&
        JSON.stringify({ ...added, id: 0 }) === '{"id":0,"x":1,"y":2,"width":3,"height":4}',
      JSON.stringify(added),
    );
    const fullMap = Array.from({ length: roomsLib.MAX_ROOMS }, (_, i) => ({ ...added, id: `f${i}` }));
    check('a full map takes no more rooms', roomsLib.addRoom(fullMap, added).length === roomsLib.MAX_ROOMS);
    const named = roomsLib.renameRoom([added], added.id, 'Hall ');
    const reshaped = roomsLib.reshapeRoom(named, added.id, { x: 5, y: 6, width: 7, height: 8 });
    check(
      'renaming keeps the name as typed, reshaping keeps the id and name, an empty name goes',
      named[0].name === 'Hall ' &&
        reshaped[0].id === added.id &&
        reshaped[0].name === 'Hall ' &&
        reshaped[0].x === 5 &&
        reshaped[0].height === 8 &&
        !('name' in roomsLib.renameRoom(named, added.id, '')[0]) &&
        roomsLib.removeRoom(reshaped, added.id).length === 0,
      JSON.stringify(reshaped),
    );
    check(
      'a room shows its name, or its number',
      roomsLib.roomLabel(named[0], 0) === 'Hall ' && roomsLib.roomLabel(added, 2) === 'Room 3',
    );

    // A room's status is read from points sampled off the fog mask
    const S = roomsLib.ROOM_SAMPLES;
    const sampleWidth = 4 * S;
    const sampleData = new Uint8ClampedArray(sampleWidth * S * 4);
    for (let row = 0; row < S; row++) {
      for (let col = 0; col < sampleWidth; col++) {
        const room = Math.floor(col / S);
        const fogged =
          room === 0 || (room === 2 && col % S < S / 2) || (room === 3 && row === 0 && col % S === 0);
        sampleData[(row * sampleWidth + col) * 4 + 3] = fogged ? 255 : 0;
      }
    }
    check(
      'rooms read as hidden, open or partly open; one stray fogged point still reads as open',
      JSON.stringify(roomsLib.roomStatuses({ data: sampleData, width: sampleWidth }, 4)) ===
        '["hidden","open","partly","open"]',
      JSON.stringify(roomsLib.roomStatuses({ data: sampleData, width: sampleWidth }, 4)),
    );

    // Rectangles: drawn from either corner, clipped to the map, moved and resized
    check(
      'a rectangle is the same from either corner, and Ctrl snaps it to grid corners',
      JSON.stringify(rectLib.rectFromCorners({ x: 50, y: 80 }, { x: 10, y: 20 })) ===
        JSON.stringify({ x: 10, y: 20, width: 40, height: 60 }) &&
        JSON.stringify(rectLib.rectFromCorners({ x: 104, y: 96 }, { x: 290, y: 160 }, measured)) ===
          JSON.stringify({ x: 110, y: 60, width: 200, height: 100 }),
      JSON.stringify(rectLib.rectFromCorners({ x: 104, y: 96 }, { x: 290, y: 160 }, measured)),
    );
    const smallMap = { w: 100, h: 100 };
    const largeMap = { w: 1000, h: 1000 };
    check(
      'a rectangle is clipped to the map',
      JSON.stringify(rectLib.clipToMap({ x: -10, y: -10, width: 50, height: 50 }, smallMap)) ===
        JSON.stringify({ x: 0, y: 0, width: 40, height: 40 }) &&
        rectLib.clipToMap({ x: 200, y: 0, width: 50, height: 50 }, smallMap).width === 0,
    );
    const box = { x: 10, y: 10, width: 30, height: 20 };
    check(
      'a moved rectangle stays on the map; with the grid its corner snaps to a grid corner',
      rectLib.moveRect(box, { x: 100, y: 0 }, smallMap).x === 70 &&
        rectLib.moveRect(box, { x: -50, y: 5 }, smallMap).x === 0 &&
        rectLib.moveRect(box, { x: -50, y: 5 }, smallMap).y === 15 &&
        JSON.stringify(
          rectLib.moveRect({ x: 12, y: 65, width: 100, height: 100 }, { x: 95, y: 2 }, largeMap, measured),
        ) === JSON.stringify({ x: 110, y: 60, width: 100, height: 100 }),
      JSON.stringify(
        rectLib.moveRect({ x: 12, y: 65, width: 100, height: 100 }, { x: 95, y: 2 }, largeMap, measured),
      ),
    );
    check(
      'resizing moves only the dragged edges, turns inside out past the other edge, and snaps to grid lines',
      JSON.stringify(rectLib.resizeRect(box, { x: 1, y: 0 }, { x: 80, y: 999 }, smallMap)) ===
        JSON.stringify({ x: 10, y: 10, width: 70, height: 20 }) &&
        JSON.stringify(rectLib.resizeRect(box, { x: -1, y: 0 }, { x: 60, y: 0 }, smallMap)) ===
          JSON.stringify({ x: 40, y: 10, width: 20, height: 20 }) &&
        JSON.stringify(
          rectLib.resizeRect(
            { x: 10, y: 60, width: 100, height: 100 },
            { x: 1, y: 1 },
            { x: 290, y: 170 },
            largeMap,
            measured,
          ),
        ) === JSON.stringify({ x: 10, y: 60, width: 300, height: 100 }),
    );
    const onGridRoom = { x: 10, y: 60, width: 200, height: 100 };
    const paste = (rect, point) => JSON.stringify(rectLib.pasteRect(rect, point, largeMap, measured));
    check(
      'a pasted copy is centred on the pointer and kept on the map; a copy of a room on the grid lands on it',
      paste(onGridRoom, { x: 437, y: 512 }) === JSON.stringify({ x: 310, y: 460, width: 200, height: 100 }) &&
        paste({ ...onGridRoom, x: 15 }, { x: 437, y: 512 }) ===
          JSON.stringify({ x: 337, y: 462, width: 200, height: 100 }) &&
        paste(onGridRoom, { x: 990, y: 990 }) ===
          JSON.stringify({ x: 800, y: 900, width: 200, height: 100 }) &&
        JSON.stringify(rectLib.pasteRect(onGridRoom, { x: 437, y: 512 }, largeMap)) ===
          JSON.stringify({ x: 337, y: 462, width: 200, height: 100 }),
      paste(onGridRoom, { x: 437, y: 512 }),
    );
    const edges = (side, rotation, mirrorHorizontal = false) =>
      JSON.stringify(rectLib.edgesOnMap(side, { rotation, mirrorHorizontal, mirrorVertical: false }));
    check(
      'a handle on screen moves the map edge that shows there, however the map is turned',
      edges({ x: 1, y: 0 }, 0) === '{"x":1,"y":0}' &&
        edges({ x: 1, y: 0 }, 90) === '{"x":0,"y":-1}' &&
        edges({ x: 1, y: 0 }, 0, true) === '{"x":-1,"y":0}' &&
        edges({ x: -1, y: -1 }, 180) === '{"x":1,"y":1}',
      edges({ x: 1, y: 0 }, 90),
    );
    check('the grid persists', calibrated.grid?.cell === 100, JSON.stringify(calibrated.grid));
    check(
      'circles persist, invalid ones are dropped and radii clamped',
      calibrated.circles.length === 3 &&
        calibrated.circles[0].id === 'c1' &&
        calibrated.circles[1].kind === 'magic' &&
        calibrated.circles[2].radiusFt === areasLib.MAX_RADIUS_FT,
      JSON.stringify(calibrated.circles),
    );
    check(
      'every tool is shown by default, and any but View and Fog can be hidden, in the rail’s order',
      (await lib.loadSnapshot()).settings.hiddenTools.length === 0 &&
        (await lib.saveSettings({ hiddenTools: ['walls', 'effect', 'walls'] })) === true &&
        JSON.stringify((await lib.loadSnapshot()).settings.hiddenTools) === '["effect","walls"]',
      JSON.stringify((await lib.loadSnapshot()).settings.hiddenTools),
    );
    check(
      'a list of tools to hide with View, Fog or anything else in it is refused',
      (await lib.saveSettings({ hiddenTools: ['measure', 'fog'] })) === false &&
        (await lib.saveSettings({ hiddenTools: ['view'] })) === false &&
        (await lib.saveSettings({ hiddenTools: 'walls' })) === false &&
        (await lib.saveSettings({ hiddenTools: [{}] })) === false &&
        JSON.stringify((await lib.loadSnapshot()).settings.hiddenTools) === '["effect","walls"]',
    );
    await lib.saveSettings({ hiddenTools: [] });
    check(
      'the library panel is shown by default and can be hidden',
      (await lib.loadSnapshot()).settings.showLibrary === true &&
        (await lib.saveSettings({ showLibrary: false })) === true &&
        (await lib.loadSnapshot()).settings.showLibrary === false,
    );
    await lib.saveSettings({ showLibrary: true });

    // Tokens: on a grid a creature size, sitting on the squares it covers
    // while Snap is on; without one a radius in map pixels
    {
      const grid = { cell: 50, offsetX: 10, offsetY: 0, feetPerCell: 5 };
      const near = (a, b) => Math.abs(a - b) < 1e-9;
      const at = (point, x, y) => near(point.x, x) && near(point.y, y);
      const radius = (squares) => tokensLib.tokenRadius(squares, grid);
      const place = (squares, snap = true) =>
        tokensLib.placeToken({ x: 70, y: 70 }, radius(squares), grid, snap);
      check(
        'a token of one or three squares sits in a square, of two or four on a corner, a Tiny one in a quarter',
        at(place(1), 85, 75) &&
          at(place(2), 60, 50) &&
          at(place(3), 85, 75) &&
          at(place(4), 60, 50) &&
          at(place(0.5), 72.5, 62.5),
        JSON.stringify([place(1), place(2), place(0.5)]),
      );
      check(
        'with Snap off, or without a grid, a token goes where it is put',
        at(place(1, false), 70, 70) && at(tokensLib.placeToken({ x: 70.5, y: 71 }, 40, null, true), 70.5, 71),
      );
      check(
        'sizes are Tiny to Gargantuan on a grid, and in the brush’s range and steps without',
        tokensLib.clampTokenSize(10_000, null) === tokensLib.MAX_TOKEN_RADIUS &&
          tokensLib.clampTokenSize(2.4, grid) === 2 &&
          tokensLib.tokenSize({ radius: 50 }, grid) === 2 &&
          tokensLib.tokenSizeLabel(3) === 'Huge',
      );
      const one = { id: 'a', x: 85, y: 75, radius: radius(1), name: 'Goblin', color: 'none', rotation: 0 };
      const grown = tokensLib.resizeToken(one, 2, grid, true);
      const back = tokensLib.resizeToken(grown, 1, grid, true);
      check(
        'grown to Large it moves onto the corner below and right; shrunk again it goes back',
        at(grown, 110, 100) && grown.radius === 50 && at(back, 85, 75) && back.radius === 25,
        JSON.stringify({ grown, back }),
      );
      // Every size to every other and back, again and again. A Tiny token's
      // quarter can't be kept by a bigger size: it may move once, within half
      // a square, and never again
      const sizes = [0.5, 1, 2, 3, 4];
      const drifts = [];
      const roundTrip = (token, to, from) =>
        tokensLib.resizeToken(tokensLib.resizeToken(token, to, grid, true), from, grid, true);
      for (const from of sizes) {
        const start = tokensLib.resizeToken({ ...one, x: 213, y: 187 }, from, grid, true);
        for (const to of sizes) {
          const once = roundTrip(start, to, from);
          const thrice = roundTrip(roundTrip(once, to, from), to, from);
          const moved = Math.max(Math.abs(once.x - start.x), Math.abs(once.y - start.y));
          const kept = from < 1 ? moved <= 25 : moved === 0;
          if (!kept || !at(thrice, once.x, once.y)) drifts.push(`${from}→${to}: ${once.x},${once.y}`);
        }
      }
      check(
        'resized to any size and back, Tiny included, a token goes back where it was, and never drifts',
        drifts.length === 0,
        drifts.join('; '),
      );
      check(
        'resized with Snap off it stays where it is',
        at(tokensLib.resizeToken(one, 2, grid, false), 85, 75),
      );
      const big = { ...one, id: 'b', x: 100, y: 100, radius: 60 };
      const tiny = { ...one, id: 'c', x: 300, y: 300, radius: 1 };
      check(
        'the topmost token under a point is found, a small one at the size it is drawn',
        tokensLib.tokenAt([one, big], { x: 90, y: 80 }, 0)?.id === 'b' &&
          tokensLib.tokenAt([one, big], { x: 400, y: 400 }, 0) === null &&
          tokensLib.tokenAt([tiny], { x: 305, y: 300 }, 0) === null &&
          tokensLib.tokenAt([tiny], { x: 305, y: 300 }, 0, 6)?.id === 'c',
      );
      // Shared squares: drawn where arrangeTokens puts them, kept where they are
      const medium = (id, x = 85, y = 75) => ({ ...one, id, x, y });
      const large = { ...one, id: 'L', x: 110, y: 100, radius: radius(2) };
      const drawn = (shown) =>
        shown.map(
          ({ token, x, y, radius: r }) => `${token.id}@${+x.toFixed(2)},${+y.toFixed(2)}/${+r.toFixed(2)}`,
        );
      const pair = tokensLib.arrangeTokens([medium('m1'), medium('m2')], true);
      const part = 25 * (2 - Math.SQRT2);
      check(
        'two tokens of one size on one square share it corner to corner, each as big as fits',
        JSON.stringify(drawn(pair)) ===
          JSON.stringify(
            drawn([
              { token: { id: 'm1' }, x: 85 - 25 + part, y: 75 - 25 + part, radius: part },
              { token: { id: 'm2' }, x: 85 + 25 - part, y: 75 + 25 - part, radius: part },
            ]),
          ) && pair.every(({ token }) => token.x === 85 && token.y === 75),
        JSON.stringify(drawn(pair)),
      );
      check(
        'without a grid tokens on one spot overlap as they were put down',
        JSON.stringify(drawn(tokensLib.arrangeTokens([medium('m1'), medium('m2')], false))) ===
          JSON.stringify(['m1@85,75/25', 'm2@85,75/25']),
      );
      const crowd = tokensLib.arrangeTokens(
        [medium('m1'), medium('m2'), large, medium('m3'), medium('m4')],
        true,
      );
      check(
        'four on one square a Large token covers: the Large one under them, one in each quarter',
        JSON.stringify(drawn(crowd)) ===
          JSON.stringify([
            'L@110,100/50',
            'm1@72.5,62.5/12.5',
            'm2@97.5,62.5/12.5',
            'm3@72.5,87.5/12.5',
            'm4@97.5,87.5/12.5',
          ]),
        JSON.stringify(drawn(crowd)),
      );
      check(
        'three share a square two above and one below; a fifth goes over the first',
        JSON.stringify(drawn(tokensLib.arrangeTokens([medium('m1'), medium('m2'), medium('m3')], true))) ===
          JSON.stringify(['m1@72.5,62.5/12.5', 'm2@97.5,62.5/12.5', 'm3@85,87.5/12.5']) &&
          drawn(
            tokensLib.arrangeTokens(
              ['m1', 'm2', 'm3', 'm4', 'm5'].map((id) => medium(id)),
              true,
            ),
          )[4] === 'm5@72.5,62.5/12.5',
      );
      const huge = { ...one, id: 'H', x: 85, y: 75, radius: radius(3) };
      check(
        'a smaller token on a larger one shares nothing and is drawn on top, whichever was put down first',
        JSON.stringify(drawn(tokensLib.arrangeTokens([medium('m1'), huge, medium('m2', 135, 75)], true))) ===
          JSON.stringify(['H@85,75/75', 'm1@85,75/25', 'm2@135,75/25']),
      );
      check(
        'a token sharing a square is hit where it is drawn',
        tokensLib.tokenAt(pair, { x: 95, y: 85 }, 0)?.token.id === 'm2' &&
          tokensLib.tokenAt(pair, { x: 75, y: 65 }, 0)?.token.id === 'm1' &&
          tokensLib.tokenAt(crowd, { x: 130, y: 120 }, 0)?.token.id === 'L',
      );
      const named = (...names) => names.map((name, i) => ({ ...one, id: `n${i}`, name }));
      check(
        'a copy of a picture is numbered from 2, the lowest free; a plain token gets the lowest free number',
        tokensLib.nextTokenName([], 'Goblin') === 'Goblin' &&
          tokensLib.nextTokenName(named('Goblin'), 'Goblin') === 'Goblin 2' &&
          tokensLib.nextTokenName(named('Goblin', 'Goblin 3'), 'Goblin') === 'Goblin 2' &&
          tokensLib.nextTokenName(named('Goblin', 'Goblin 2'), 'Goblin') === 'Goblin 3' &&
          tokensLib.nextTokenName([], '') === '1' &&
          tokensLib.nextTokenName(named('1', '3'), '') === '2',
      );
      check(
        'a short plain name is drawn inside the token, a longer one or a picture’s beneath it',
        tokensLib.nameInside({ name: '12' }, true) &&
          !tokensLib.nameInside({ name: 'Ogre' }, true) &&
          !tokensLib.nameInside({ name: '1' }, false) &&
          !tokensLib.nameInside({ name: '' }, true),
      );
      const secret = { ...big, id: 's', hidden: true, nameShown: true };
      const shown = { ...one, nameShown: true, defeated: true };
      const players = tokensLib.toPlayerTokens([one, shown, secret]);
      check(
        'players get the tokens that aren’t hidden, each name only when the GM shows it',
        JSON.stringify(players.map(({ id, name, defeated }) => [id, name, !!defeated])) ===
          JSON.stringify([
            ['a', '', false],
            ['a', 'Goblin', true],
          ]) && players.every((token) => !('hidden' in token) && !('nameShown' in token)),
        JSON.stringify(players),
      );
      check(
        'player tokens sent over IPC are checked: a hidden one is dropped',
        tokensLib.normalizePlayerTokens([one, secret, { id: '../x', x: 0, y: 0, radius: 5 }]).length === 1 &&
          tokensLib.normalizePlayerTokens('nope').length === 0,
      );
      const full = Array.from({ length: tokensLib.MAX_TOKENS }, (_, i) => ({ ...one, id: `t${i}` }));
      check(
        'a map has at most MAX_TOKENS tokens, and names are cut to MAX_TOKEN_NAME',
        tokensLib.addToken(full, { ...one, id: 'extra' }).length === tokensLib.MAX_TOKENS &&
          tokensLib.normalizeTokens([...full, { ...one, id: 'extra' }]).length === tokensLib.MAX_TOKENS &&
          tokensLib.normalizeTokens([{ ...one, name: 'x'.repeat(99) }])[0].name.length ===
            tokensLib.MAX_TOKEN_NAME,
      );
      check(
        'flags are set or left out, and turns are kept to 45° steps',
        !('hidden' in tokensLib.withFlag({ ...one, hidden: true }, 'hidden', false)) &&
          tokensLib.withFlag(one, 'defeated', true).defeated === true &&
          tokensLib.cleanTokenRotation(-45) === 315 &&
          tokensLib.cleanTokenRotation(360) === 0 &&
          tokensLib.cleanTokenRotation('x') === 0,
      );
      check(
        'an edit that changes nothing is told apart from one that does',
        tokensLib.sameTokens([one, big], [{ ...one }, { ...big }]) &&
          !tokensLib.sameTokens([one], [{ ...one, rotation: 45 }]) &&
          !tokensLib.sameTokens([one], [{ ...one, hidden: true }]) &&
          !tokensLib.sameTokens([one, big], [big, one]),
      );
    }

    // Effects: optional per-map layer, saved as PNG, removed again with null
    const effectsUrl = `data:image/png;base64,${makePng({ width: 32, height: 32, rgb: [255, 100, 20] }).toString('base64')}`;
    check('a map starts without effects', (await lib.loadMapEffects(c.id)) === null);
    check('saveMapEffects stores a PNG', (await lib.saveMapEffects(c.id, effectsUrl)) === true);
    check('effects reload losslessly', (await lib.loadMapEffects(c.id)) === effectsUrl);
    check(
      'saveMapEffects rejects data that is not a PNG',
      (await lib.saveMapEffects(c.id, 'data:image/png;base64,aGVsbG8=')) === false,
    );
    check(
      'saveMapEffects rejects a traversal id',
      (await lib.saveMapEffects('../evil', effectsUrl)) === false,
    );
    check(
      'saveMapEffects ignores a deleted map',
      (await lib.saveMapEffects(a.id, effectsUrl)) === false && !(await exists(aDir)),
    );
    await lib.saveMapEffects(b.id, effectsUrl);
    await lib.saveMapEffects(b.id, null);
    check(
      'saving null removes the effects file',
      !(await exists(path.join(tmp, 'library', b.id, 'effects.png'))),
    );

    // Everything saved with a map travels with the project, but for what a
    // copy can't keep: its id and when it was added. Compared with its keys
    // sorted, so their order doesn't count.
    // A token's picture gets a new id too: it is told by the picture's name
    const pictureNames = new Map();
    const travelling = ({ id: _id, addedAt: _addedAt, ...rest }) =>
      JSON.stringify(rest, (key, value) =>
        key === 'tokenId'
          ? `picture ${pictureNames.get(value)}`
          : value && typeof value === 'object' && !Array.isArray(value)
            ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
            : value,
      );
    for (const picture of (await lib.loadSnapshot()).tokens) pictureNames.set(picture.id, picture.name);
    const mapsBeforeExport = new Map(
      (await lib.loadSnapshot()).maps.map((map) => [map.name, travelling(map)]),
    );

    const projectPath = path.join(fixtures, 'campaign.kitchenvtt');
    const exported = await lib.exportProject(projectPath);
    check(
      'export counts maps, handouts and token pictures',
      exported.maps === 2 && exported.handouts === 1 && exported.tokens === 1,
      JSON.stringify(exported),
    );
    check('export leaves no temp file', !(await fs.readdir(fixtures)).some((f) => f.endsWith('.tmp')));

    // The export is an ordinary ZIP, so any unzip tool can open it
    const unzip = async (file) => {
      const zip = await yauzl.openPromise(file, { autoClose: false });
      const files = new Map();
      try {
        for await (const entry of zip.eachEntry()) {
          const chunks = [];
          for await (const chunk of await zip.openReadStreamPromise(entry)) chunks.push(chunk);
          files.set(entry.fileName, { method: entry.compressionMethod, bytes: Buffer.concat(chunks) });
        }
      } finally {
        zip.close();
      }
      return files;
    };
    const archive = await unzip(projectPath);
    const written = JSON.parse(archive.get('manifest.json')?.bytes.toString('utf8') ?? '{}');
    const schema = JSON.parse(
      await fs.readFile(new URL('../docs/project-manifest.schema.json', import.meta.url), 'utf8'),
    );
    const fitsSchema = new Ajv2020({ allErrors: true }).compile(schema);
    const schemaErrors = (manifest) => (fitsSchema(manifest) ? '' : JSON.stringify(fitsSchema.errors));
    const exportErrors = schemaErrors(written);
    check('the exported manifest fits the published schema', exportErrors === '', exportErrors);
    // The schema allows fields it doesn't list, so a field the export writes
    // but the schema leaves out would still fit: each must be one it describes
    const notDescribed = (where, record, definition) =>
      Object.keys(record ?? {})
        .filter((key) => !Object.hasOwn(definition?.properties ?? {}, key))
        .map((key) => `${where}.${key}`);
    const { $defs: defs } = schema;
    const notInSchema = [
      ...notDescribed('manifest', written, schema),
      ...notDescribed('settings', written.settings, defs.settings),
      ...written.maps.flatMap((map) => [
        ...notDescribed('map', map, defs.map),
        ...notDescribed('grid', map.grid, defs.grid),
        ...(map.circles ?? []).flatMap((area) => notDescribed('area', area, defs.area)),
        ...(map.rooms ?? []).flatMap((room) => notDescribed('room', room, defs.room)),
        ...(map.markers ?? []).flatMap((marker) => notDescribed('marker', marker, defs.marker)),
        ...(map.tokens ?? []).flatMap((token) => notDescribed('token', token, defs.token)),
      ]),
      ...written.handouts.flatMap((handout) => notDescribed('handout', handout, defs.handout)),
      ...(written.tokens ?? []).flatMap((picture) =>
        notDescribed('tokenPicture', picture, defs.tokenPicture),
      ),
    ];
    check(
      'every field the export writes is described in the schema',
      notInSchema.length === 0,
      [...new Set(notInSchema)].join(', '),
    );
    check('the project file is a ZIP with the manifest first', [...archive.keys()][0] === 'manifest.json');
    check(
      'files are stored uncompressed',
      [...archive.values()].every((file) => file.method === 0),
    );
    check(
      'the manifest names its format, version and maker',
      written.format === 'mini-vtt-project' &&
        written.version === 2 &&
        /^Kitchen VTT /.test(written.generator),
      JSON.stringify({ format: written.format, version: written.version, generator: written.generator }),
    );
    check(
      'every file the manifest names is in the archive',
      [...written.maps, ...written.handouts, ...(written.tokens ?? [])]
        .flatMap((record) => [record.media, record.thumb, record.fog, record.effects])
        .filter(Boolean)
        .every((name) => archive.has(name)),
    );
    check(
      'areas carry their colour for versions without their kind',
      written.maps.some((map) => map.circles.length > 0) &&
        written.maps.every((map) => map.circles.every((circle) => /^#[0-9a-f]{6}$/.test(circle.color))),
    );

    check(
      'a map’s token names its picture by its place in the manifest, not by its library id',
      JSON.stringify(written.tokens?.map(({ name, width, height }) => [name, width, height])) ===
        '[["Goblin",32,32]]' &&
        written.maps.some((map) => map.tokens?.some((token) => token.token === 1 && !('tokenId' in token))),
      JSON.stringify({ pictures: written.tokens, tokens: written.maps.map((map) => map.tokens) }),
    );

    await lib.removeMap(b.id);
    await lib.removeMap(c.id);
    await lib.removeHandout(letter.id);
    await lib.removeToken(goblin.id);
    await lib.saveSettings({ playerScreenDiagonal: null, gridSize: 1, portraitRotation: 0 });

    const imported = await lib.importProject(projectPath);
    check(
      'import adds every map, handout and token picture',
      imported.maps === 2 && imported.handouts === 1 && imported.tokens === 1 && imported.skipped === 0,
      JSON.stringify(imported),
    );
    const afterImport = await lib.loadSnapshot();
    for (const picture of afterImport.tokens) pictureNames.set(picture.id, picture.name);
    const changedInTransit = afterImport.maps
      .filter((map) => travelling(map) !== mapsBeforeExport.get(map.name))
      .map((map) => `${map.name}: ${travelling(map)} was ${mapsBeforeExport.get(map.name)}`);
    check(
      'every map comes back from the project as it was, but for its id',
      afterImport.maps.length === mapsBeforeExport.size && changedInTransit.length === 0,
      changedInTransit.join('\n'),
    );
    const [first, second] = afterImport.maps;
    check('map order is kept', first?.name === 'Renamed concurrently' && second?.name === 'gamma');
    check(
      'view state is kept',
      first.zoom === 1.75 &&
        first.pan.x === 10 &&
        first.pan.y === 20 &&
        first.rotation === 270 &&
        first.mirrorHorizontal,
    );
    check('imported maps get fresh ids', first.id !== b.id && second.id !== c.id);
    check(
      'the time of day travels with the project',
      first.timeOfDay === 'night' &&
        first.brightness === 0.6 &&
        second.timeOfDay === 'day' &&
        second.brightness === 1,
      JSON.stringify([first.timeOfDay, first.brightness, second.timeOfDay, second.brightness]),
    );
    const importedFog = await lib.loadMapFog(first.id);
    check('fog is kept', first.hasFog && importedFog === fogUrl && !second.hasFog);
    check(
      'effects travel with the project',
      (await lib.loadMapEffects(second.id)) === effectsUrl && (await lib.loadMapEffects(first.id)) === null,
    );
    check(
      'grid and circles travel with the project',
      second.grid?.cell === 100 && second.circles.length === 3 && first.grid === null,
      JSON.stringify({ grid: second.grid, circles: second.circles.length }),
    );
    check(
      'markers travel with the project',
      JSON.stringify(second.markers?.map((marker) => marker.id)) === '["k1","k4"]' &&
        first.markers.length === 0,
      JSON.stringify({ first: first.markers, second: second.markers }),
    );
    const importedGoblin = afterImport.tokens[0];
    check(
      'tokens travel with the project, naming the imported picture',
      importedGoblin?.name === 'Goblin' &&
        importedGoblin.id !== goblin.id &&
        !!(await lib.resolveTokenPath(importedGoblin.id)) &&
        JSON.stringify(second.tokens?.map((token) => [token.id, token.tokenId ?? null])) ===
          JSON.stringify([
            ['o1', importedGoblin.id],
            ['o3', null],
          ]),
      JSON.stringify({ pictures: afterImport.tokens, tokens: second.tokens }),
    );
    check(
      'fog rooms travel with the project',
      JSON.stringify(second.rooms?.map((room) => room.id)) === '["r1","r4"]' && first.rooms.length === 0,
      JSON.stringify({ first: first.rooms, second: second.rooms }),
    );
    check('map media resolves', !!(await lib.resolveMapMediaPath(second.id)));
    check('map thumbnail is kept', !!(await lib.loadMapThumb(second.id)));
    const importedHandout = afterImport.handouts[0];
    check('handout is kept', importedHandout?.name === 'letter2' && importedHandout.rotation === 90);
    check('handout media resolves', !!(await lib.resolveHandoutPath(importedHandout.id)));
    check(
      'an empty library takes the player screen settings',
      imported.settingsApplied &&
        afterImport.settings.playerScreenDiagonal === 43 &&
        afterImport.settings.gridSize === 2.5 &&
        afterImport.settings.portraitRotation === 270,
      JSON.stringify(afterImport.settings),
    );
    check('first imported map becomes current', afterImport.settings.currentMapId === first.id);

    await lib.saveSettings({ playerScreenDiagonal: 32 });
    const again = await lib.importProject(projectPath);
    const afterAgain = await lib.loadSnapshot();
    check('importing again adds copies', afterAgain.maps.length === 4 && afterAgain.handouts.length === 2);
    check(
      'a non-empty library keeps its own settings',
      !again.settingsApplied && afterAgain.settings.playerScreenDiagonal === 32,
    );
    check(
      'new imports go on top, existing order follows',
      afterAgain.maps[0].id === again.firstMap.id && afterAgain.maps[2].id === first.id,
    );
    check('the current map is not changed', afterAgain.settings.currentMapId === first.id);

    // Damaged or hostile files
    const rejects = async (name, bytes) => {
      const before = (await fs.readdir(path.join(tmp, 'library'))).length;
      let message = '';
      try {
        await lib.importProject(await fixture(name, bytes));
      } catch (err) {
        message = err instanceof lib.ProjectError ? err.message : `unexpected: ${err}`;
      }
      const after = (await fs.readdir(path.join(tmp, 'library'))).length;
      return {
        rejected: message !== '' && !message.startsWith('unexpected'),
        cleanedUp: before === after,
        message,
      };
    };
    const projectBytes = await fs.readFile(projectPath);
    const notProject = await rejects('notes.minivtt', 'just some text, not a project');
    check('rejects a file that is not a project', notProject.rejected, notProject.message);
    const truncated = await rejects('truncated.minivtt', projectBytes.subarray(0, 40));
    check('rejects a truncated header', truncated.rejected, truncated.message);
    const hostileManifest = Buffer.from(
      JSON.stringify({
        format: 'mini-vtt-project',
        version: 1,
        maps: [
          { name: '../escape', media: { offset: 0, size: 999999 } },
          { name: 'negative', media: { offset: -5, size: 4 } },
        ],
        handouts: [{ name: 'not an image', media: { offset: 0, size: 4 } }],
      }),
    );
    const hostileHeader = Buffer.alloc(12);
    Buffer.from('MVTTPRJ1').copy(hostileHeader);
    hostileHeader.writeUInt32LE(hostileManifest.length, 8);
    const hostile = await rejects(
      'hostile.minivtt',
      Buffer.concat([hostileHeader, hostileManifest, Buffer.from('nope')]),
    );
    check('rejects out-of-range blobs and non-image data', hostile.rejected, hostile.message);
    check('a rejected import leaves no folders behind', hostile.cleanedUp && notProject.cleanedUp);
    const newer = Buffer.from(
      JSON.stringify({ format: 'mini-vtt-project', version: 99, maps: [], handouts: [] }),
    );
    const newerHeader = Buffer.from(hostileHeader);
    newerHeader.writeUInt32LE(newer.length, 8);
    const fromNewer = await rejects('newer.minivtt', Buffer.concat([newerHeader, newer]));
    check(
      'rejects a project from a newer version',
      fromNewer.rejected && /newer/.test(fromNewer.message),
      fromNewer.message,
    );
    check('rejected imports do not change the library', (await lib.loadSnapshot()).maps.length === 4);

    // ── Project files from 1.1 and 1.2 ──────────────────────────────────────
    const mapPng = makePng({ rgb: [120, 120, 120] });
    const halfFog = makePng({ rgb: [9, 9, 11], leftHalfOnly: true });
    const legacyManifest = Buffer.from(
      JSON.stringify({
        format: 'mini-vtt-project',
        version: 1,
        exportedAt: 0,
        settings: {},
        maps: [
          {
            name: 'old map',
            mediaType: 'image',
            width: 64,
            height: 64,
            zoom: 2,
            pan: { x: 3, y: 4 },
            rotation: 90,
            mirrorHorizontal: false,
            mirrorVertical: false,
            circles: [{ id: 'c1', x: 5, y: 5, radiusFt: 15, kind: 'poison' }],
            media: { offset: 0, size: mapPng.length },
            fog: { offset: mapPng.length, size: halfFog.length },
          },
        ],
        handouts: [],
      }),
    );
    const legacyHeader = Buffer.alloc(12);
    Buffer.from('MVTTPRJ1').copy(legacyHeader);
    legacyHeader.writeUInt32LE(legacyManifest.length, 8);
    const fromLegacy = await lib.importProject(
      await fixture('old.minivtt', Buffer.concat([legacyHeader, legacyManifest, mapPng, halfFog])),
    );
    const oldMap = (await lib.loadSnapshot()).maps.find((map) => map.id === fromLegacy.firstMap?.id);
    check(
      'a project file from 1.1 or 1.2 still imports',
      fromLegacy.maps === 1 &&
        oldMap?.hasFog &&
        oldMap.zoom === 2 &&
        oldMap.rotation === 90 &&
        oldMap.circles[0]?.shape === 'circle' &&
        oldMap.circles[0]?.kind === 'poison',
      JSON.stringify(fromLegacy),
    );

    // ── Files from newer versions and forks ─────────────────────────────────
    const makeZip = async (files, options = {}) => {
      const zip = new yazl.ZipFile();
      for (const [name, content] of Object.entries(files)) {
        const bytes = Buffer.isBuffer(content)
          ? content
          : Buffer.from(typeof content === 'string' ? content : JSON.stringify(content));
        zip.addBuffer(bytes, name, { compress: false, ...options });
      }
      zip.end();
      const chunks = [];
      for await (const chunk of zip.outputStream) chunks.push(chunk);
      return Buffer.concat(chunks);
    };
    const forkManifest = {
      format: 'mini-vtt-project',
      version: 2,
      generator: 'Kitchen VTT Halfmoon 2.0',
      somethingNew: { anything: true },
      extensions: { halfmoon: { theme: 'dusk' } },
      settings: {},
      maps: [
        {
          name: 'From a fork',
          media: 'maps/1/media.png',
          fog: 'maps/1/fog.vec',
          grid: { cell: 64, offsetX: 0, offsetY: 0, feetPerCell: 5 },
          circles: [
            { id: 'a', x: 1, y: 1, radiusFt: 10, kind: 'fire', shape: 'circle', color: '#ff6a1a' },
            { id: 'b', x: 1, y: 1, radiusFt: 10, kind: 'fire', shape: 'halfmoon' },
            { id: 'c', x: 1, y: 1, radiusFt: 10, kind: 'ice', shape: 'square', color: '#9be7ff' },
          ],
          notes: 'a field this version has never heard of',
          extensions: { halfmoon: { pinned: true } },
        },
        { name: 'Unsupported media', media: 'maps/2/media.mp4' },
        { name: 'Missing media', media: 'maps/3/media.png' },
      ],
      handouts: [],
    };
    // Deflated, as another program's ZIP library may write it
    const fromFork = await lib.importProject(
      await fixture(
        'fork.minivtt',
        await makeZip(
          {
            'manifest.json': forkManifest,
            'maps/1/media.png': mapPng,
            'maps/1/fog.vec': 'fog in a form this version does not know',
            'maps/2/media.mp4': 'not a map Kitchen VTT can show',
            'halfmoon/settings.json': '{}',
          },
          { compress: true },
        ),
      ),
    );
    const forkMap = (await lib.loadSnapshot()).maps.find((map) => map.id === fromFork.firstMap?.id);
    check(
      'a fork’s file imports what this version understands',
      fromFork.maps === 1 && forkMap?.name === 'From a fork' && forkMap.grid?.cell === 64,
      JSON.stringify(fromFork),
    );
    check(
      'what it doesn’t understand is counted for the GM',
      fromFork.skipped === 2 &&
        fromFork.areasLeftOut === 1 &&
        fromFork.areasRestyled === 1 &&
        fromFork.fogLeftOut === 1 &&
        fromFork.effectsLeftOut === 0,
      JSON.stringify(fromFork),
    );
    check(
      'unknown areas: the half moon is left out, the ice area shown as magic',
      JSON.stringify(forkMap?.circles.map((c) => [c.id, c.kind, c.shape])) ===
        JSON.stringify([
          ['a', 'fire', 'circle'],
          ['c', 'magic', 'square'],
        ]),
      JSON.stringify(forkMap?.circles),
    );
    check('fog that can’t be read leaves the map fully fogged', forkMap?.hasFog === false);
    const cutFog = await lib.importProject(
      await fixture(
        'cut-fog.minivtt',
        await makeZip({
          'manifest.json': {
            ...forkManifest,
            maps: [{ name: 'Cut fog', media: 'maps/1/media.png', fog: 'maps/1/fog.png' }],
          },
          'maps/1/media.png': mapPng,
          'maps/1/fog.png': fogBytes.subarray(0, Math.floor(fogBytes.length / 2)),
        }),
      ),
    );
    check(
      'a fog mask cut short in a project file is left out, never half revealed',
      cutFog.fogLeftOut === 1 && cutFog.firstMap?.hasFog === false,
      JSON.stringify(cutFog),
    );

    const needsFeature = await rejects(
      'needs-feature.minivtt',
      await makeZip({
        'manifest.json': { ...forkManifest, requires: ['halfmoon-arcs'] },
        'maps/1/media.png': mapPng,
      }),
    );
    check(
      'a file requiring a feature this version lacks is refused, naming it and its maker',
      needsFeature.rejected &&
        needsFeature.message.includes('halfmoon-arcs') &&
        needsFeature.message.includes('Kitchen VTT Halfmoon 2.0'),
      needsFeature.message,
    );
    const newerZip = await rejects(
      'newer-format.minivtt',
      await makeZip({ 'manifest.json': { ...forkManifest, version: 3 }, 'maps/1/media.png': mapPng }),
    );
    check(
      'a ZIP project of a newer format version is refused',
      newerZip.rejected && /newer/.test(newerZip.message),
      newerZip.message,
    );
    const plainZip = await rejects('photos.minivtt', await makeZip({ 'photo.png': mapPng }));
    check(
      'a ZIP without a manifest is not a project',
      plainZip.rejected && plainZip.message.includes('isn’t a Kitchen VTT project'),
      plainZip.message,
    );
    const zippedFolder = await rejects(
      'zipped-folder.minivtt',
      await makeZip({ 'session/manifest.json': forkManifest, 'session/maps/1/media.png': mapPng }),
    );
    check(
      'a manifest inside a folder gets a message saying how to fix it',
      zippedFolder.rejected && zippedFolder.message.includes('inside a folder'),
      zippedFolder.message,
    );

    // A file damaged inside the archive is caught by its CRC-32
    const otherPng = makePng({ rgb: [200, 60, 60] });
    const bitrot = await makeZip({
      'manifest.json': {
        ...forkManifest,
        maps: [
          { name: 'intact', media: 'maps/1/media.png' },
          { name: 'damaged', media: 'maps/2/media.png' },
        ],
      },
      'maps/1/media.png': mapPng,
      'maps/2/media.png': otherPng,
    });
    bitrot[bitrot.indexOf(otherPng) + Math.floor(otherPng.length / 2)] ^= 0xff;
    const fromBitrot = await lib.importProject(await fixture('bitrot.minivtt', bitrot));
    check(
      'a damaged file inside the ZIP fails its checksum and is skipped',
      fromBitrot.maps === 1 && fromBitrot.skipped === 1 && fromBitrot.firstMap?.name === 'intact',
      JSON.stringify(fromBitrot),
    );

    // yazl won't write a name that climbs out of the archive, so patch one in
    const climbing = Buffer.from(
      (
        await makeZip({
          'manifest.json': { ...forkManifest, maps: [{ name: 'x', media: '../evil.png' }] },
          'aa/evil.png': mapPng,
        })
      )
        .toString('latin1')
        .replaceAll('aa/evil.png', '../evil.png'),
      'latin1',
    );
    const escape = await rejects('climbing.minivtt', climbing);
    check(
      'a ZIP with a name outside the archive is refused and writes nothing',
      escape.rejected && escape.cleanedUp && !(await exists(path.join(tmp, 'evil.png'))),
      escape.message,
    );

    // A file claiming to unpack to more than the disk holds is refused up front
    const huge = await makeZip(
      { 'manifest.json': forkManifest, 'maps/1/media.png': mapPng },
      { compress: true, forceZip64Format: true },
    );
    const CENTRAL_HEADER = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
    let claimed = false;
    for (let at = huge.indexOf(CENTRAL_HEADER); at !== -1; at = huge.indexOf(CENTRAL_HEADER, at + 4)) {
      const nameLength = huge.readUInt16LE(at + 28);
      if (huge.toString('latin1', at + 46, at + 46 + nameLength) !== 'maps/1/media.png') continue;
      const extraEnd = at + 46 + nameLength + huge.readUInt16LE(at + 30);
      for (let field = at + 46 + nameLength; field < extraEnd; field += 4 + huge.readUInt16LE(field + 2)) {
        // The ZIP64 field's first value is the uncompressed size
        if (huge.readUInt16LE(field) === 0x0001) {
          huge.writeBigUInt64LE(2n ** 50n, field + 4);
          claimed = true;
        }
      }
    }
    const tooBig = await rejects('huge.minivtt', huge);
    check(
      'a project bigger than the free disk space is refused before writing',
      claimed && tooBig.rejected && /disk space/.test(tooBig.message) && tooBig.cleanedUp,
      tooBig.message,
    );

    // A file named by many records is read for the first only: a small file
    // can't write one picture out thousands of times and fill the disk
    {
      const mapsBefore = (await lib.loadSnapshot()).maps.length;
      const reused = await lib.importProject(
        await fixture(
          'reused.minivtt',
          await makeZip({
            'manifest.json': {
              ...forkManifest,
              maps: Array.from({ length: 50 }, (_, n) => ({ name: `copy ${n}`, media: 'maps/1/media.png' })),
            },
            'maps/1/media.png': mapPng,
          }),
        ),
      );
      check(
        'a file named by many records is imported once',
        reused.maps === 1 &&
          reused.skipped === 49 &&
          (await lib.loadSnapshot()).maps.length === mapsBefore + 1,
        JSON.stringify(reused),
      );
      const shared = { offset: 0, size: mapPng.length };
      const sharedManifest = Buffer.from(
        JSON.stringify({
          format: 'mini-vtt-project',
          version: 1,
          maps: [
            { name: 'first', media: shared },
            { name: 'second', media: shared },
          ],
          handouts: [],
        }),
      );
      const sharedHeader = Buffer.from(hostileHeader);
      sharedHeader.writeUInt32LE(sharedManifest.length, 8);
      const fromShared = await lib.importProject(
        await fixture('shared.minivtt', Buffer.concat([sharedHeader, sharedManifest, mapPng])),
      );
      check(
        'and so is one that a 1.1 or 1.2 file names twice',
        fromShared.maps === 1 && fromShared.skipped === 1,
        JSON.stringify(fromShared),
      );
    }

    // ── The examples in docs/project-format.md ──────────────────────────────
    const formatDoc = await fs.readFile(new URL('../docs/project-format.md', import.meta.url), 'utf8');
    const examples = [...formatDoc.matchAll(/```json\r?\n([\s\S]*?)\r?\n\s*```/g)]
      .map(([, json]) => {
        try {
          return JSON.parse(json);
        } catch {
          return null; // a fragment, not a whole manifest
        }
      })
      .filter((example) => example?.format === 'mini-vtt-project');
    check('the format document has its two example manifests', examples.length === 2, `${examples.length}`);
    // Into an empty library whose player screen is set up already
    for (const map of (await lib.loadSnapshot()).maps) await lib.removeMap(map.id);
    for (const handout of (await lib.loadSnapshot()).handouts) await lib.removeHandout(handout.id);
    await lib.saveSettings({ playerScreenDiagonal: 32, gridSize: 1.25 });
    const effectsPng = makePng({ rgb: [255, 106, 26] });
    for (const [index, example] of examples.entries()) {
      const label = index === 0 ? 'the minimal example' : 'the complete example';
      const errors = schemaErrors(example);
      check(`${label} fits the schema`, errors === '', errors);
      // Every file it names, filled with the approved test images
      const files = { 'manifest.json': example };
      for (const record of [
        ...(example.maps ?? []),
        ...(example.handouts ?? []),
        ...(example.tokens ?? []),
      ]) {
        files[record.media] = mapPng;
        if (record.thumb) files[record.thumb] = mapPng;
        if (record.fog) files[record.fog] = halfFog;
        if (record.effects) files[record.effects] = effectsPng;
      }
      const result = await lib.importProject(await fixture(`example-${index}.minivtt`, await makeZip(files)));
      const leftOut =
        result.skipped +
        result.areasLeftOut +
        result.areasRestyled +
        result.fogLeftOut +
        result.effectsLeftOut;
      check(
        `${label} imports with nothing left out`,
        leftOut === 0 &&
          result.maps === (example.maps?.length ?? 0) &&
          result.handouts === (example.handouts?.length ?? 0) &&
          result.tokens === (example.tokens?.length ?? 0),
        JSON.stringify({ ...result, firstMap: undefined }),
      );
      if (index === 0) {
        const { settings, maps } = await lib.loadSnapshot();
        check(
          'a file without settings leaves the player screen setup alone',
          !result.settingsApplied && settings.playerScreenDiagonal === 32 && settings.gridSize === 1.25,
          JSON.stringify(settings),
        );
        check(
          'a size the file leaves out is measured from the image',
          maps[0]?.width === 64 && maps[0]?.height === 64 && !!(await lib.loadMapThumb(maps[0].id)),
          JSON.stringify(maps[0]),
        );
      }
    }
    const withMap = (map) => ({ format: 'mini-vtt-project', version: 2, maps: [map] });
    const withArea = (area) => withMap({ media: 'map.png', circles: [area] });
    const mistakes = {
      'version as a string': { ...withMap({ media: 'map.png' }), version: '2' },
      'no maps or handouts': { format: 'mini-vtt-project', version: 2 },
      'a map without media': withMap({ name: 'Crypt' }),
      'a path that climbs out': withMap({ media: 'maps/../../map.png' }),
      'a path from the root': withMap({ media: '/maps/map.png' }),
      'backslashes in a path': withMap({ media: 'maps\\1\\media.png' }),
      'an area sized in pixels': withArea({ id: 'a', x: 0, y: 0, radiusFt: 3000, kind: 'fire' }),
      'an area without an id': withArea({ x: 0, y: 0, radiusFt: 15, kind: 'fire' }),
      'an unknown shape': withArea({ id: 'a', x: 0, y: 0, radiusFt: 15, kind: 'fire', shape: 'halfmoon' }),
      'a rotation off the right angles': withMap({ media: 'map.png', rotation: 45 }),
      'a token turned off the 45° steps': withMap({
        media: 'map.png',
        tokens: [{ id: 't', x: 0, y: 0, radius: 5, rotation: 30 }],
      }),
      'a token naming its picture by a library id': withMap({
        media: 'map.png',
        tokens: [{ id: 't', x: 0, y: 0, radius: 5, token: 't_abc' }],
      }),
    };
    const missed = Object.keys(mistakes).filter((name) => fitsSchema(mistakes[name]));
    check('the schema catches the usual mistakes', missed.length === 0, missed.join(', '));

    // ── Universal VTT files (.dd2vtt, .uvtt) ─────────────────────────────────
    {
      // The image is a solid-colour PNG, as elsewhere in these tests. Its
      // base64 escapes slashes (`\/`), as some exporters write it, and a long
      // field before it puts the image across the reader's 1 MB chunks.
      const uvttImage = makePng({ width: 64, height: 32, rgb: [128, 128, 128] });
      const uvttJson = (fields, image = uvttImage.toString('base64')) => {
        const text = JSON.stringify({ format: 0.3, ...fields, image: '@IMAGE@' });
        return Buffer.from(text.replace('"@IMAGE@"', `"${image.replace(/\//g, '\\/')}"`));
      };
      const dungeon = {
        resolution: { map_origin: { x: 0, y: 0 }, map_size: { x: 2, y: 1 }, pixels_per_grid: 32 },
        notes: 'x'.repeat(1024 * 1024 + 7),
        // An "image" further in is part of the JSON, not the map's image
        objects: [{ image: 'not the map' }],
        line_of_sight: [
          [
            { x: 0, y: 0 },
            { x: 2, y: 0 },
          ],
          [
            { x: 1, y: 0 },
            { x: 1, y: 'a' },
            { x: 1, y: 1 },
          ],
        ],
        portals: [
          {
            position: { x: 1, y: 0.5 },
            bounds: [
              { x: 1, y: 0.25 },
              { x: 1, y: 0.75 },
            ],
            closed: true,
          },
          {
            position: { x: 1.5, y: 0 },
            bounds: [
              { x: 1.25, y: 0 },
              { x: 1.75, y: 0 },
            ],
            closed: false,
          },
        ],
        lights: [
          { position: { x: 0.5, y: 0.5 }, range: 2, intensity: 0.8, color: 'ffeccd8b', shadows: true },
        ],
        environment: { baked_lighting: false, ambient_light: 'ff202040' },
      };
      const uvtt = await lib.addMap(await fixture('Crypt.dd2vtt', uvttJson(dungeon)));
      check(
        'a .dd2vtt file adds its image as a map',
        uvtt?.name === 'Crypt' && uvtt.mediaType === 'image' && uvtt.width === 64 && uvtt.height === 32,
        JSON.stringify(uvtt && { name: uvtt.name, width: uvtt.width, height: uvtt.height }),
      );
      const uvttDir = path.join(tmp, 'library', uvtt.id);
      const uvttFiles = (await fs.readdir(uvttDir)).sort();
      check(
        'the image is decoded to a PNG in the map folder, beside its scene',
        (await fs.readFile(path.join(uvttDir, 'image.png'))).equals(uvttImage) &&
          ['image.png', 'scene.json', 'thumb.png'].every((name) => uvttFiles.includes(name)) &&
          !uvttFiles.some((name) => name.startsWith('image.decoding')),
        uvttFiles.join(','),
      );
      check(
        'its grid comes from the file: one square is pixels_per_grid',
        uvtt.grid?.cell === 32 &&
          uvtt.grid.offsetX === 0 &&
          uvtt.grid.offsetY === 0 &&
          uvtt.hasScene === true,
        JSON.stringify(uvtt.grid),
      );
      const scene = await lib.loadMapScene(uvtt.id);
      check(
        'walls are kept in map pixels; a point that isn’t one is left out',
        JSON.stringify(scene?.walls) ===
          JSON.stringify([
            [0, 0, 64, 0],
            [32, 0, 32, 32],
          ]),
        JSON.stringify(scene?.walls),
      );
      check(
        'a closed portal is a closed door; one that isn’t closed is a window, as Dungeondraft writes them',
        scene?.doors.length === 2 &&
          scene.doors[0].open === false &&
          scene.doors[0].window === undefined &&
          scene.doors[0].a.x === 32 &&
          scene.doors[0].a.y === 8 &&
          scene.doors[0].b.y === 24 &&
          scene.doors[1].window === true &&
          scene.doors[1].open === false,
        JSON.stringify(scene?.doors),
      );
      check(
        'lights keep their place, reach in pixels, colour and intensity; the darkness its colour',
        JSON.stringify(scene?.lights) ===
          JSON.stringify([{ x: 16, y: 16, range: 64, color: '#eccd8b', intensity: 0.8 }]) &&
          scene.ambient === '#202040' &&
          scene.bakedLighting === false,
        JSON.stringify(scene),
      );
      const imageMap = await lib.addMap(await fixture('plain.png', makePng()));
      const imageEntry = (await lib.loadSnapshot()).maps.find((m) => m.id === imageMap.id);
      check(
        'a map from a plain image has no scene',
        !!imageEntry && imageEntry.hasScene !== true && (await lib.loadMapScene(imageMap.id)) === null,
      );
      await lib.removeMap(imageMap.id);

      // An image a different size from what `resolution` says: everything fits the image
      const scaled = await lib.addMap(
        await fixture(
          'Scaled.uvtt',
          uvttJson({
            ...dungeon,
            notes: undefined,
            resolution: { ...dungeon.resolution, pixels_per_grid: 64 },
          }),
        ),
      );
      const scaledScene = await lib.loadMapScene(scaled?.id);
      check(
        'an image scaled after export keeps its grid and walls in place',
        scaled?.grid?.cell === 32 && JSON.stringify(scaledScene?.walls[0]) === '[0,0,64,0]',
        JSON.stringify({ grid: scaled?.grid, wall: scaledScene?.walls[0] }),
      );

      const dataUrl = await lib.addMap(
        await fixture(
          'Data url.uvtt',
          uvttJson(
            { resolution: dungeon.resolution },
            `data:image/png;base64,${uvttImage.toString('base64')}`,
          ),
        ),
      );
      check(
        'an image written as a data URL is read too; a file without walls has no scene',
        dataUrl?.width === 64 &&
          dataUrl.hasScene === undefined &&
          (await lib.loadMapScene(dataUrl.id)) === null,
      );

      const baked = await lib.addMap(
        await fixture(
          'Baked.dd2vtt',
          uvttJson({
            ...dungeon,
            notes: undefined,
            environment: { baked_lighting: true, ambient_light: 'ff798395' },
          }),
        ),
      );
      const bakedScene = await lib.loadMapScene(baked?.id);
      check(
        'a file with its lighting painted in starts in daylight, keeping its lights for when it gets dark',
        bakedScene?.ambient === '#ffffff' &&
          bakedScene.lights.length === 1 &&
          bakedScene.bakedLighting === true,
        JSON.stringify(bakedScene && { ambient: bakedScene.ambient, lights: bakedScene.lights.length }),
      );
      const withBom = await lib.addMap(
        await fixture(
          'Bom.dd2vtt',
          Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), uvttJson({ resolution: dungeon.resolution })]),
        ),
      );
      check('a file starting with a byte order mark is read', withBom?.width === 64);

      const folderCount = async () => (await fs.readdir(path.join(tmp, 'library'))).length;
      const before = await folderCount();
      const noImage = await lib.addMap(
        await fixture('Empty.dd2vtt', Buffer.from(JSON.stringify({ resolution: dungeon.resolution }))),
      );
      const notJson = await lib.addMap(
        await fixture('Broken.dd2vtt', Buffer.from('{"image":"iVBORw0KGgo=", oops')),
      );
      const notImage = await lib.addMap(
        await fixture(
          'Text.dd2vtt',
          uvttJson({ resolution: dungeon.resolution }, Buffer.from('hello').toString('base64')),
        ),
      );
      check(
        'a file without an image, not JSON, or with an image that isn’t one is skipped, leaving no folder',
        noImage === null && notJson === null && notImage === null && (await folderCount()) === before,
      );
      const tooMuch = await lib.addMap(
        await fixture(
          'Too much.dd2vtt',
          uvttJson({ resolution: dungeon.resolution, notes: 'x'.repeat(16 * 1024 * 1024 + 1) }),
        ),
      );
      check(
        'a file with more than 16 MB besides its image is skipped',
        tooMuch === null && (await folderCount()) === before,
      );

      // A small file can still hold many walls and lights that reach far.
      // The lights are put off the walls they sit on as the file is added,
      // in the main process, so working that out must not hold it up
      {
        let seed = 3;
        const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
        const walls = Array.from({ length: 10000 }, () => {
          const x = random() * 2;
          const y = random();
          return [
            { x, y },
            { x: x + 0.01, y: y + 0.01 },
          ];
        });
        const lights = [0, 1, 2].map(() => ({
          position: { x: random() * 2, y: random() },
          range: 1000,
          intensity: 1,
          color: 'ffffffff',
        }));
        const started = performance.now();
        const many = await lib.addMap(
          await fixture(
            'Many walls.dd2vtt',
            uvttJson({ resolution: dungeon.resolution, line_of_sight: walls, lights }),
          ),
        );
        const ms = performance.now() - started;
        check(
          'a file with 10,000 walls and lights that reach far is added within a second',
          (await lib.loadMapScene(many?.id))?.lights.length === 3 && ms < 1000,
          `${ms.toFixed(0)} ms`,
        );
        if (many) await lib.removeMap(many.id);
      }

      // Image text written in unusual ways: escaped, broken into lines or
      // pieces, or the image given twice
      const plain = uvttImage.toString('base64');
      const decodedImage = async (entry) =>
        entry ? await fs.readFile(path.join(tmp, 'library', entry.id, 'image.png')) : null;
      const sameImage = async (entry) => (await decodedImage(entry))?.equals(uvttImage) === true;
      // Every `+`, `/` and `=`, and the first character, as JSON unicode escapes
      const backslash = String.fromCharCode(92);
      const newline = String.fromCharCode(10);
      const unicodeEscape = (c) => `${backslash}u${c.charCodeAt(0).toString(16).padStart(4, '0')}`;
      const escapedText = unicodeEscape(plain[0]) + plain.slice(1).replace(/[+/=]/g, unicodeEscape);
      const rawUvtt = (imageText) =>
        Buffer.from(
          `{"format":0.3,"resolution":${JSON.stringify(dungeon.resolution)},"image":"${imageText}"}`,
        );
      const escapedMap = await lib.addMap(await fixture('Escaped.dd2vtt', rawUvtt(escapedText)));
      // Lines of 76 characters, as base64 tools write them, joined by escaped
      // line breaks, and some by line breaks as they are
      const lines = plain
        .match(/.{1,76}/g)
        .map((line, index) => (index % 2 ? `${backslash}r${backslash}n${line}` : `${newline}${line}`))
        .join('');
      const linesMap = await lib.addMap(await fixture('Lines.dd2vtt', rawUvtt(lines)));
      // Spaces in it, and the image in two pieces, each with its own padding
      const cutAt = 100;
      const pieces =
        uvttImage.subarray(0, cutAt).toString('base64') + ' ' + uvttImage.subarray(cutAt).toString('base64');
      const piecesMap = await lib.addMap(await fixture('Pieces.dd2vtt', rawUvtt(pieces)));
      check(
        'image text with unicode escapes, line breaks, spaces or padded pieces is read',
        (await sameImage(escapedMap)) && (await sameImage(linesMap)) && (await sameImage(piecesMap)),
        JSON.stringify([escapedMap?.width, linesMap?.width, piecesMap?.width]),
      );
      const twice = (first, second) =>
        Buffer.from(
          `{"format":0.3,"resolution":${JSON.stringify(dungeon.resolution)},"image":"${first}","image":"${second}"}`,
        );
      const twiceMap = await lib.addMap(
        await fixture('Twice.dd2vtt', twice(plain, Buffer.from('not the map').toString('base64'))),
      );
      const emptyFirst = await lib.addMap(await fixture('Empty first.dd2vtt', twice('', plain)));
      check(
        'an image given twice is read once: the first that has anything in it',
        (await sameImage(twiceMap)) && (await sameImage(emptyFirst)),
      );

      // A JPEG turned by its orientation tag (the sideways test image, stored
      // 80 × 40 and shown 40 × 80): the file places its walls on the stored image
      const turnedJson = (squares) =>
        Buffer.from(
          JSON.stringify({
            format: 0.3,
            resolution: { map_origin: { x: 0, y: 0 }, map_size: squares, pixels_per_grid: 40 },
            line_of_sight: [
              [
                { x: 0, y: 0 },
                { x: 2, y: 0 },
              ],
            ],
            lights: [{ position: { x: 0.5, y: 0.5 }, range: 1, intensity: 1, color: 'ffffffff' }],
            image: sideways.toString('base64'),
          }),
        );
      const turned = await lib.addMap(await fixture('Turned.dd2vtt', turnedJson({ x: 2, y: 1 })));
      const turnedScene = await lib.loadMapScene(turned?.id);
      check(
        'a JPEG turned by its orientation tag keeps its grid size, and its walls and lights turn with it',
        turned?.width === 40 &&
          turned.height === 80 &&
          turned.grid?.cell === 40 &&
          JSON.stringify(turnedScene?.walls) === '[[0,80,0,0]]' &&
          turnedScene.lights[0].x === 20 &&
          turnedScene.lights[0].y === 60,
        JSON.stringify({ grid: turned?.grid, walls: turnedScene?.walls, lights: turnedScene?.lights }),
      );
      // The same, from a file that already counts on the image as shown
      const upright = await lib.addMap(await fixture('Upright.dd2vtt', turnedJson({ x: 1, y: 2 })));
      const uprightScene = await lib.loadMapScene(upright?.id);
      check(
        'a file whose size fits the turned image as shown is left as it is',
        upright?.grid?.cell === 40 && JSON.stringify(uprightScene?.walls) === '[[0,0,80,0]]',
        JSON.stringify({ grid: upright?.grid, walls: uprightScene?.walls }),
      );

      // A torch exactly on the wall down the middle: moved just off it
      const torch = await lib.addMap(
        await fixture(
          'Torch.dd2vtt',
          uvttJson({
            ...dungeon,
            notes: undefined,
            lights: [{ position: { x: 1, y: 0.4 }, range: 2, intensity: 1, color: 'ffffffff' }],
          }),
        ),
      );
      const torchLight = (await lib.loadMapScene(torch?.id))?.lights[0];
      check(
        'a light the file puts exactly on a wall is moved just off it',
        torchLight && Math.abs(torchLight.x - 32) === 0.5 && torchLight.y === 12.8,
        JSON.stringify(torchLight),
      );

      // A door opened in the GM window, and a scene sent with junk in it
      const opened = { ...scene, doors: scene.doors.map((door) => ({ ...door, open: true })) };
      check('a changed scene is saved', (await lib.saveMapScene(uvtt.id, opened)) === true);
      const reloaded = await lib.loadMapScene(uvtt.id);
      check(
        'the door stays open; a window is never open',
        reloaded?.doors[0].open === true &&
          reloaded.doors[1].open === false &&
          reloaded.doors[1].window === true,
        JSON.stringify(reloaded?.doors),
      );
      const corner = { x: 0, y: 0 };
      const across = { x: 1, y: 1 };
      await lib.saveMapScene(uvtt.id, {
        walls: [
          [0, 0, 10],
          [0, 0, 'x', 1],
          [0, 0, 5, 5],
        ],
        doors: [
          { id: '../../x', a: corner, b: across },
          { id: 'ok', a: corner, b: across },
          { id: 'ok', a: corner, b: across },
          { id: 'pane', a: corner, b: across, open: true, window: true },
          { id: 'odd', a: corner, b: across, window: 'yes' },
        ],
        lights: [
          { x: 1, y: 1, range: -1, color: '#ffffff', intensity: 1 },
          { x: 1, y: 1, range: 5, color: 'red', intensity: 1 },
        ],
        ambient: 'black',
        bakedLighting: 'yes',
      });
      const cleaned = await lib.loadMapScene(uvtt.id);
      check(
        'a saved scene is checked: malformed walls, doors and lights are left out',
        JSON.stringify(cleaned) ===
          JSON.stringify({
            walls: [[0, 0, 5, 5]],
            doors: [
              { id: 'ok', a: corner, b: across, open: false },
              { id: 'pane', a: corner, b: across, open: false, window: true },
              { id: 'odd', a: corner, b: across, open: false },
            ],
            lights: [],
            ambient: '#ffffff',
            bakedLighting: false,
          }),
        JSON.stringify(cleaned),
      );
      check(
        'a scene is refused for a handout, a map not in the library, or a bad id',
        (await lib.saveMapScene('h_nope', opened)) === false &&
          (await lib.saveMapScene('m_missing', opened)) === false &&
          (await lib.saveMapScene('../x', opened)) === false,
      );
      await lib.saveMapScene(uvtt.id, opened);

      // Project files carry the scene
      const uvttProject = path.join(fixtures, 'uvtt.minivtt');
      await lib.exportProject(uvttProject);
      const reimported = await lib.importProject(uvttProject);
      const copy = (await lib.loadSnapshot()).maps.find((m) => m.name === 'Crypt' && m.id !== uvtt.id);
      check(
        'a project file carries a map’s walls, doors and lights',
        reimported.maps > 0 &&
          copy?.hasScene === true &&
          JSON.stringify(await lib.loadMapScene(copy.id)) === JSON.stringify(await lib.loadMapScene(uvtt.id)),
      );
      // The project brought a copy of every map (all added at one time): those go again, with these
      const known = new Set([uvtt.id, scaled?.id, dataUrl?.id, baked?.id, withBom?.id]);
      for (const map of (await lib.loadSnapshot()).maps) {
        if (known.has(map.id) || map.addedAt === copy?.addedAt) await lib.removeMap(map.id);
      }
    }

    // ── Settings from libraries written before 1.1 ──────────────────────────
    const indexPath = path.join(tmp, 'library', 'index.json');
    const stored = JSON.parse(await fs.readFile(indexPath, 'utf8'));
    stored.settings = { currentMapId: null, playerViewDiagonal: '27', gridSize: '1.5' };
    await fs.writeFile(indexPath, JSON.stringify(stored));
    const migrated = (await lib.loadSnapshot()).settings;
    check(
      'old string settings are migrated to numbers',
      migrated.playerScreenDiagonal === 27 && migrated.gridSize === 1.5 && migrated.portraitRotation === 270,
      JSON.stringify(migrated),
    );
    check('Affected squares off by default', migrated.areaSquares === 'off', migrated.areaSquares);
    check('the cone tip house rule is on by default', migrated.coneTipSquare === true);
    check(
      'every tool, Tokens too, is shown in an older library',
      migrated.hiddenTools.length === 0,
      JSON.stringify(migrated.hiddenTools),
    );
    check(
      'snapping tokens to the grid is on, and showing them moving while dragged off, by default',
      migrated.tokenSnap === true && migrated.liveTokenDrag === false,
    );
    // Before 1.9 the Effects and Spells tools were hidden together
    stored.settings = { currentMapId: null, showEffectTools: false };
    await fs.writeFile(indexPath, JSON.stringify(stored));
    check(
      'the Effects and Spells tools hidden in an older library stay hidden',
      JSON.stringify((await lib.loadSnapshot()).settings.hiddenTools) === '["effect","shapes"]',
    );
    // Before 1.9 Affected squares was on or off; on is the squares over the areas
    stored.settings = { currentMapId: null, showAreaSquares: true };
    await fs.writeFile(indexPath, JSON.stringify(stored));
    check(
      'Affected squares turned on in an older library comes back over the spell areas',
      (await lib.loadSnapshot()).settings.areaSquares === 'over',
    );
    check(
      'Affected squares takes only its three modes',
      (await lib.saveSettings({ areaSquares: 'all' })) === false &&
        (await lib.saveSettings({ areaSquares: true })) === false &&
        (await lib.saveSettings({ areaSquares: 'only' })) === true &&
        (await lib.loadSnapshot()).settings.areaSquares === 'only',
    );
    // Before 1.9 the grid was shown to players or not; shown, it stays on the player screen
    stored.settings = { currentMapId: null, showGridToPlayers: true };
    await fs.writeFile(indexPath, JSON.stringify(stored));
    check(
      'a grid shown to players in an older library stays on the player screen',
      (await lib.loadSnapshot()).settings.showGrid === 'players',
    );
    stored.settings = { currentMapId: null, showGridToPlayers: false };
    await fs.writeFile(indexPath, JSON.stringify(stored));
    check('and one not shown stays off', (await lib.loadSnapshot()).settings.showGrid === 'off');
    check(
      'Show grid takes only its three modes',
      (await lib.saveSettings({ showGrid: 'gm' })) === false &&
        (await lib.saveSettings({ showGrid: true })) === false &&
        (await lib.saveSettings({ showGrid: 'both' })) === true &&
        (await lib.loadSnapshot()).settings.showGrid === 'both',
    );

    // ── Map and handout entries from older or hand-edited libraries ──────────
    {
      const entries = JSON.parse(await fs.readFile(indexPath, 'utf8'));
      const [oldMap, editedMap] = entries.maps;
      for (const key of ['grid', 'circles', 'rooms', 'markers', 'timeOfDay', 'brightness'])
        delete oldMap[key];
      Object.assign(editedMap, { zoom: '2', pan: { x: 'left', y: 5 } });
      entries.handouts[0].rotation = 45;
      await fs.writeFile(indexPath, JSON.stringify(entries));
      const { maps, handouts } = await lib.loadSnapshot();
      const old = maps.find((map) => map.id === oldMap.id);
      const edited = maps.find((map) => map.id === editedMap.id);
      check(
        'a map from before grids, areas, rooms, markers and time of day loads with their defaults',
        old?.grid === null &&
          old.circles.length === 0 &&
          old.rooms.length === 0 &&
          old.markers.length === 0 &&
          old.timeOfDay === 'day' &&
          old.brightness === 1,
        JSON.stringify(old),
      );
      check(
        'a hand-edited map keeps its valid view values and gets defaults for the rest',
        edited?.zoom === 1 && edited.pan.x === 0 && edited.pan.y === 5,
        JSON.stringify(edited && { zoom: edited.zoom, pan: edited.pan }),
      );
      check(
        'a handout turned off the right angles by hand is shown unturned',
        handouts.find((handout) => handout.id === entries.handouts[0].id)?.rotation === 0,
        JSON.stringify(handouts.map((handout) => handout.rotation)),
      );
    }

    // ── A damaged index falls back on the one before it ──────────────────────
    const previousPath = path.join(libraryDir, 'index.json.prev');
    const dropBackups = async () => {
      for (const name of await fs.readdir(libraryDir)) {
        if (name.startsWith('index.json.corrupt-')) await fs.rm(path.join(libraryDir, name));
      }
    };
    await lib.saveSettings({ gridSize: 7 });
    const mapsBefore = (await lib.loadSnapshot()).maps.length;
    await lib.saveSettings({ gridSize: 8 });
    check(
      'each save keeps the index it replaces',
      JSON.parse(await fs.readFile(previousPath, 'utf8')).settings.gridSize === 7,
    );
    lib.takeIndexDamage();
    // What a power cut can leave of a file whose bytes never reached the disk
    await fs.writeFile(indexPath, Buffer.alloc(200));
    const fallen = await lib.loadSnapshot();
    check(
      'a damaged index falls back on the one before the last save',
      mapsBefore > 0 && fallen.maps.length === mapsBefore && fallen.settings.gridSize === 7,
      `${fallen.maps.length} of ${mapsBefore} maps, grid ${fallen.settings.gridSize}`,
    );
    check(
      'and the GM window is told so, once',
      lib.takeIndexDamage() === 'restored' && lib.takeIndexDamage() === null,
    );
    await lib.saveSettings({ gridSize: 9 });
    const afterFallback = (await lib.loadSnapshot()).settings.gridSize;
    check(
      'the damaged index never takes the place of the copy before it',
      afterFallback === 9 && JSON.parse(await fs.readFile(previousPath, 'utf8')).settings.gridSize === 7,
    );
    await dropBackups();
    // An index removed by something outside the app (a sync tool, antivirus or
    // a person) is not a first run while the copy before it is there: an empty
    // library would be saved, and the next start would delete every map folder
    {
      const before = await lib.loadSnapshot();
      const kept = JSON.parse(await fs.readFile(previousPath, 'utf8'));
      lib.takeIndexDamage();
      await fs.rm(indexPath);
      const seen = await lib.loadSnapshot();
      check(
        'a missing index falls back on the one before the last save',
        before.maps.length > 0 &&
          seen.maps.length === kept.maps.length &&
          seen.settings.gridSize === kept.settings.gridSize,
        `${seen.maps.length} maps, ${kept.maps.length} in the copy`,
      );
      check('and the GM window is told so', lib.takeIndexDamage() === 'restored');
      // The copy may lack the map the last save added: its folder stays
      const unlisted = await leftover('m_added_last');
      await lib.removeLeftovers();
      await lib.saveSettings({ gridSize: 10 });
      lib.takeIndexDamage();
      check(
        'saving then writes the index again, and leaves the copy alone',
        JSON.parse(await fs.readFile(indexPath, 'utf8')).maps.length === kept.maps.length &&
          JSON.parse(await fs.readFile(previousPath, 'utf8')).settings.gridSize === kept.settings.gridSize,
      );
      await lib.removeLeftovers();
      check(
        'and a map folder the copy doesn’t list is left alone, then and at the next start',
        await exists(unlisted),
      );
      await fs.rm(unlisted, { recursive: true, force: true });
      await dropBackups();
      await lib.saveSettings({ gridSize: before.settings.gridSize });
      check(
        'and once it is there again, it is read as before',
        (await lib.loadSnapshot()).settings.gridSize === before.settings.gridSize &&
          lib.takeIndexDamage() === null,
      );
    }

    // ── New project: every map, handout and token picture goes, the settings stay
    {
      await lib.addToken('Ogre', makePng({ width: 16, height: 16, rgb: [200, 40, 40] }));
      const before = await lib.loadSnapshot();
      const [inUse] = before.maps;
      const blocked = path.join(libraryDir, `.removed-${inUse.id}`);
      await fs.mkdir(path.join(blocked, 'in-the-way'), { recursive: true });
      const partly = await lib.clearLibrary();
      const meanwhile = await lib.loadSnapshot();
      check(
        'a new project keeps a map it can’t remove listed, with its files, and counts it',
        before.maps.length > 1 &&
          before.handouts.length > 0 &&
          partly.left === 1 &&
          meanwhile.maps.length === 1 &&
          meanwhile.maps[0].id === inUse.id &&
          meanwhile.handouts.length === 0 &&
          (await exists(path.join(libraryDir, inUse.id))),
        `${JSON.stringify(partly)}, ${meanwhile.maps.length} maps, ${meanwhile.handouts.length} handouts`,
      );
      await fs.rm(blocked, { recursive: true });
      const cleared = await lib.clearLibrary();
      const empty = await lib.loadSnapshot();
      const folders = [...before.maps.map((m) => path.join(libraryDir, m.id))];
      folders.push(...before.handouts.map((h) => path.join(libraryDir, 'handouts', h.id)));
      folders.push(...before.tokens.map((t) => path.join(libraryDir, 'tokens', t.id)));
      const gone = (await Promise.all(folders.map(exists))).every((there) => !there);
      check(
        'a new project removes every map, handout and token picture, with their folders',
        before.tokens.length > 0 &&
          cleared.left === 0 &&
          empty.maps.length === 0 &&
          empty.handouts.length === 0 &&
          empty.tokens.length === 0 &&
          gone,
      );
      check(
        'and keeps the settings, with no map current and no order left',
        empty.settings.gridSize === 9 &&
          empty.settings.currentMapId === null &&
          (empty.settings.mapOrder ?? []).length === 0,
        JSON.stringify(empty.settings),
      );
    }

    // ── Corrupt index recovery, with no copy to fall back on ────────────────
    await fs.rm(previousPath);
    await fs.writeFile(path.join(tmp, 'library', 'index.json'), '{ this is not json');
    const keptDir = await leftover('m_unlisted_again');
    await lib.removeLeftovers();
    check('with a damaged index, unlisted folders are left alone', await exists(keptDir));
    const recovered = await lib.loadSnapshot();
    check(
      'recovers from a corrupt index',
      recovered.maps.length === 0 && recovered.settings.currentMapId === null,
    );
    const backups = (await fs.readdir(path.join(tmp, 'library'))).filter((f) =>
      f.startsWith('index.json.corrupt-'),
    );
    check('the corrupt index is backed up, not discarded', backups.length === 1, backups.join(', '));
    check('the GM window is told the library was lost', lib.takeIndexDamage() === 'lost');
    // The next save writes a valid index listing none of the old maps; their
    // folders must still survive the next start's clean-up
    await lib.saveSettings({ gridSize: 10 });
    await lib.removeLeftovers();
    check('after a corrupt index, saving and restarting keeps the folders it listed', await exists(keptDir));
    // The save read the damaged index too, and backed it up again
    await dropBackups();
    await lib.removeLeftovers();
    check('without the backup, an unlisted folder is deleted again', !(await exists(keptDir)));

    // ── An index that is there but can't be read ─────────────────────────────
    // Not an empty library: a save would write that, and removeLeftovers
    // would then delete every folder. A folder in its place fails to read
    // (EISDIR) on every system, as a file another program holds can.
    const unreadable = path.join(tmp, 'library', 'index.json');
    await fs.rm(unreadable, { force: true });
    await fs.mkdir(unreadable);
    const refused = await lib.loadSnapshot().then(
      () => false,
      () => true,
    );
    check('an unreadable index is an error, not an empty library', refused);
    const saveRefused = await lib.saveSettings({ gridSize: 10 }).then(
      () => false,
      () => true,
    );
    check(
      'nothing is saved over an unreadable index',
      saveRefused && (await fs.stat(unreadable)).isDirectory(),
    );
    const stillKept = await leftover('m_unlisted_unreadable');
    await lib.removeLeftovers();
    check('with an unreadable index, unlisted folders are left alone', await exists(stillKept));
    await fs.rm(unreadable, { recursive: true, force: true });

    // ── The library moves over from Mini VTT's folder ────────────────────────
    {
      const realAppData = app.getPath('appData');
      const appData = path.join(tmp, 'appData');
      const oldLibrary = path.join(appData, 'mini-vtt', 'library');
      const newLibrary = path.join(appData, app.getName(), 'library');
      const oldIndex = {
        settings: { slideshowFolder: path.join(oldLibrary, 'slideshow') },
        maps: [],
        handouts: [],
      };
      await fs.mkdir(path.join(oldLibrary, 'slideshow'), { recursive: true });
      await fs.writeFile(path.join(oldLibrary, 'index.json'), JSON.stringify(oldIndex));
      app.setPath('appData', appData);
      try {
        app.setPath('userData', path.join(tmp, 'elsewhere'));
        await lib.moveLibraryFromOldName();
        check(
          'a library in a folder of its own (a test, a trial run) never takes over the old one',
          (await exists(oldLibrary)) && !(await exists(path.join(tmp, 'elsewhere', 'library'))),
        );
        app.setPath('userData', path.join(appData, app.getName()));
        await lib.moveLibraryFromOldName();
        check(
          'on the first start after the rename, the library moves over from Mini VTT’s folder',
          !(await exists(oldLibrary)) && (await exists(path.join(newLibrary, 'index.json'))),
        );
        check(
          'a slideshow folder chosen inside it moves with it',
          (await lib.slideshowFolder()) === path.join(newLibrary, 'slideshow'),
          await lib.slideshowFolder(),
        );
        await fs.mkdir(oldLibrary, { recursive: true });
        await fs.writeFile(path.join(oldLibrary, 'index.json'), JSON.stringify(oldIndex));
        await lib.moveLibraryFromOldName();
        check(
          'once there is a library, an old one is left where it is',
          (await exists(path.join(oldLibrary, 'index.json'))) &&
            (await lib.slideshowFolder()) === path.join(newLibrary, 'slideshow'),
        );
      } finally {
        app.setPath('appData', realAppData);
        app.setPath('userData', tmp);
      }
    }

    // ── The Walls tool (src/lib/sceneEdits.ts) ───────────────────────────────
    {
      const edits = await import('../dist-electron/sceneEdits.test.mjs');
      const empty = { walls: [], doors: [], lights: [], ambient: '#ffffff', bakedLighting: false };
      const chain = edits.addWallLine(empty, [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 50.04 },
      ]);
      check(
        'a chain of walls is one wall; a point repeating the one before is skipped',
        JSON.stringify(chain.walls) === JSON.stringify([[0, 0, 100, 0, 100, 50]]),
        JSON.stringify(chain.walls),
      );
      const room = edits.addWallLine(empty, edits.roomCorners({ x: 10, y: 10 }, { x: 50, y: 30 }), true);
      check(
        'a room is four walls, back to its first corner',
        JSON.stringify(room.walls) === JSON.stringify([[10, 10, 50, 10, 50, 30, 10, 30, 10, 10]]),
        JSON.stringify(room.walls),
      );
      check(
        'a chain of one point, or a closed chain of two, adds nothing or no loop',
        edits.addWallLine(empty, [{ x: 1, y: 1 }]) === empty &&
          JSON.stringify(
            edits.addWallLine(
              empty,
              [
                { x: 0, y: 0 },
                { x: 5, y: 0 },
              ],
              true,
            ).walls,
          ) === JSON.stringify([[0, 0, 5, 0]]),
      );
      const onWall = edits.nearestOnWall(room, { x: 30, y: 13 }, 5);
      check(
        'a point near a wall snaps onto it; one far from any does not',
        onWall?.x === 30 && onWall.y === 10 && edits.nearestOnWall(room, { x: 30, y: 20 }, 5) === null,
        JSON.stringify(onWall),
      );
      // A door drawn along the room's top wall, from right to left and a little off it
      const withDoor = edits.addDoor(room, { x: 35, y: 11 }, { x: 25, y: 9 }, 4);
      const door = withDoor.doors[0];
      check(
        'a door drawn along a wall sits in it, closed',
        withDoor.doors.length === 1 &&
          door.open === false &&
          door.a.x === 25 &&
          door.a.y === 10 &&
          door.b.x === 35 &&
          door.b.y === 10,
        JSON.stringify(withDoor.doors),
      );
      check(
        'the wall is cut where the door is, so only the door closes the gap',
        JSON.stringify(withDoor.walls) ===
          JSON.stringify([
            [10, 10, 25, 10],
            [35, 10, 50, 10, 50, 30, 10, 30, 10, 10],
          ]),
        JSON.stringify(withDoor.walls),
      );
      const corner = edits.addDoor(room, { x: 10, y: 10 }, { x: 20, y: 10 }, 4);
      check(
        'a door at the end of a wall leaves no wall of no length',
        JSON.stringify(corner.walls) === JSON.stringify([[20, 10, 50, 10, 50, 30, 10, 30, 10, 10]]),
        JSON.stringify(corner.walls),
      );
      const withWindow = edits.addDoor(room, { x: 35, y: 11 }, { x: 25, y: 9 }, 4, true);
      check(
        'a window sits in a wall as a door does, marked as a window',
        withWindow.doors[0]?.window === true &&
          withWindow.doors[0].open === false &&
          JSON.stringify(withWindow.walls) === JSON.stringify(withDoor.walls) &&
          door.window === undefined,
        JSON.stringify(withWindow.doors),
      );
      const both = { ...withWindow, doors: [...withDoor.doors, ...withWindow.doors] };
      check(
        'windows are drawn apart from doors',
        edits.doorsPath(both, false) === 'M25 10L35 10' &&
          edits.doorsPath(both, true) === '' &&
          edits.windowsPath(both) === 'M25 10L35 10' &&
          edits.windowsPath(withDoor) === '',
      );
      const past = {
        ...withDoor,
        lights: [{ x: 105, y: -3, range: 10, color: '#ffffff', intensity: 1 }],
      };
      check(
        'the Walls tool takes the mouse over the map and whatever lies past its edge',
        JSON.stringify(edits.sceneExtent(room, 100, 80)) === '{"x0":0,"y0":0,"x1":100,"y1":80}' &&
          JSON.stringify(edits.sceneExtent(past, 40, 20)) === '{"x0":0,"y0":-3,"x1":105,"y1":30}',
        JSON.stringify(edits.sceneExtent(past, 40, 20)),
      );
      const free = edits.addDoor(room, { x: 30, y: 20 }, { x: 40, y: 20 }, 4);
      check(
        'a door away from walls is added as drawn; walls stay as they were',
        free.walls === room.walls && free.doors[0]?.a.x === 30 && free.doors[0].b.x === 40,
      );
      const grid = { cell: 10, offsetX: 0, offsetY: 0, feetPerCell: 5 };
      const from = { x: 10, y: 10 };
      const flat = edits.constrainAngle(from, { x: 50, y: 14 }, null);
      const diagonal = edits.constrainAngle(from, { x: 38, y: 42 }, null);
      const up = edits.constrainAngle(from, { x: 12, y: -30 }, null);
      const onGrid = edits.constrainAngle(from, { x: 33, y: 39 }, grid);
      check(
        'Shift keeps a wall to 45° steps: across, diagonal, up; with the grid, whole squares',
        flat.x === 50 &&
          flat.y === 10 &&
          diagonal.x === 40 &&
          diagonal.y === 40 &&
          up.x === 10 &&
          up.y === -30 &&
          onGrid.x === 40 &&
          onGrid.y === 40,
        JSON.stringify({ flat, diagonal, up, onGrid }),
      );
      // A door across a bend: a straight wall drawn in two pieces, and a curve of short ones
      const bent = { ...empty, walls: [[0, 0, 100, 0, 200, 0]] };
      const acrossBend = edits.addDoor(bent, { x: 80, y: 0 }, { x: 130, y: 0 }, 4);
      check(
        'a door across a bend in a wall still cuts the wall',
        JSON.stringify(acrossBend.walls) ===
          JSON.stringify([
            [0, 0, 80, 0],
            [130, 0, 200, 0],
          ]),
        JSON.stringify(acrossBend.walls),
      );
      // Two rooms side by side share a wall, drawn twice; so may a room and a smaller one
      const walled = (...walls) => ({ ...empty, walls });
      const left = [0, 0, 100, 0, 100, 100, 0, 100, 0, 0];
      const right = [100, 0, 200, 0, 200, 100, 100, 100, 100, 0];
      const small = [200, 40, 100, 40, 100, 60, 200, 60, 200, 40];
      // Whether anything but the door stands in the way half way along it
      const blocked = ({ walls }, x, y) =>
        walls.some((line) =>
          line.some(
            (_, i) =>
              i % 2 === 0 &&
              i + 3 < line.length &&
              edits.segmentDistance({ x, y }, line[i], line[i + 1], line[i + 2], line[i + 3]) < 1,
          ),
        );
      const shared = edits.addDoor(walled(left, right), { x: 101, y: 30 }, { x: 99, y: 70 }, 4);
      check(
        'a door in a wall two rooms share is cut into both rooms’ walls',
        ![31, 50, 69].some((y) => blocked(shared, 100, y)) &&
          [29, 71].every((y) => blocked(shared, 100, y)) &&
          JSON.stringify(shared.walls) ===
            JSON.stringify([
              [0, 0, 100, 0, 100, 30],
              [100, 70, 100, 100, 0, 100, 0, 0],
              [100, 0, 200, 0, 200, 100, 100, 100, 100, 70],
              [100, 30, 100, 0],
            ]),
        JSON.stringify(shared.walls),
      );
      const overSmall = edits.addDoor(walled(left, small), { x: 100, y: 30 }, { x: 100, y: 70 }, 4);
      check(
        'and into a smaller room’s wall behind it, whose other walls stay',
        ![31, 50, 69].some((y) => blocked(overSmall, 100, y)) &&
          blocked(overSmall, 150, 40) &&
          blocked(overSmall, 150, 60) &&
          blocked(overSmall, 200, 50),
        JSON.stringify(overSmall.walls),
      );
      const joint = edits.addDoor(
        walled([0, 0, 100, 0], [100, 0, 200, 0], [100, 0, 100, 50]),
        { x: 140, y: 2 },
        { x: 60, y: -1 },
        4,
      );
      check(
        'a door over the place where two walls meet is cut into both; one that only touches it stays',
        JSON.stringify(joint.walls) ===
          JSON.stringify([
            [0, 0, 60, 0],
            [140, 0, 200, 0],
            [100, 0, 100, 50],
          ]) && joint.doors[0].a.x === 140,
        JSON.stringify(joint),
      );
      const parallel = walled([0, 0, 200, 0], [0, 40, 200, 40]);
      const onSecond = edits.addDoor(parallel, { x: 50, y: 38 }, { x: 90, y: 41 }, 60);
      check(
        'of two walls near a door, it goes into the one it was drawn on',
        onSecond.doors[0].a.y === 40 &&
          onSecond.walls[0] === parallel.walls[0] &&
          onSecond.walls.length === 3,
        JSON.stringify(onSecond),
      );
      const gap = walled([0, 0, 80, 0], [120, 0, 200, 0]);
      check(
        'a door drawn across a gap between two walls cuts neither',
        edits.addDoor(gap, { x: 60, y: 0 }, { x: 140, y: 0 }, 4).walls === gap.walls,
      );
      // A door along a wall of a room (not where its walls start), and one
      // across where a room's walls start: a loop starting mid-wall at (30, 10)
      const loop = { ...empty, walls: [[30, 10, 50, 10, 50, 30, 10, 30, 10, 10, 30, 10]] };
      const side = edits.addDoor(room, { x: 10, y: 15 }, { x: 10, y: 25 }, 4);
      const acrossStart = edits.addDoor(loop, { x: 25, y: 10 }, { x: 35, y: 10 }, 4);
      check(
        'a door in a room’s wall, or across where its walls start, leaves the rest of the room walled',
        JSON.stringify(side.walls) ===
          JSON.stringify([
            [10, 10, 50, 10, 50, 30, 10, 30, 10, 25],
            [10, 15, 10, 10],
          ]) &&
          JSON.stringify(acrossStart.walls) ===
            JSON.stringify([[35, 10, 50, 10, 50, 30, 10, 30, 10, 10, 25, 10]]),
        JSON.stringify({ side: side.walls, acrossStart: acrossStart.walls }),
      );
      check(
        'a door across a corner is not cut into the walls',
        edits.addDoor(room, { x: 10, y: 25 }, { x: 15, y: 10 }, 4).walls === room.walls,
      );
      check(
        'a door that would take the walls past their limit is refused',
        edits.addDoor(
          { ...empty, walls: [[0, 0, 100, 0], ...Array.from({ length: 24_999 }, (_, k) => [k, 50, k, 60])] },
          { x: 40, y: 0 },
          { x: 60, y: 0 },
          4,
        ).doors.length === 0,
      );
      check(
        'a flat room is not added',
        edits.addRoom(empty, { x: 0, y: 0 }, { x: 40, y: 0.5 }) === empty &&
          edits.addRoom(empty, { x: 0, y: 0 }, { x: 40, y: 20 }).walls.length === 1,
      );
      // A corner where a wall and a door meet: dragging it moves both
      const joined = {
        ...empty,
        walls: [
          [0, 0, 50, 0],
          [50, 0, 50, 40],
        ],
        doors: [{ id: 'd1', a: { x: 50, y: 0 }, b: { x: 80, y: 0 }, open: false }],
      };
      const moved = edits.moveVertices(joined, [{ x: 50, y: 0 }], 5, -5);
      check(
        'moving a corner moves every wall and door end on it, so they stay joined',
        JSON.stringify(moved.walls) ===
          JSON.stringify([
            [0, 0, 55, -5],
            [55, -5, 50, 40],
          ]) &&
          moved.doors[0].a.x === 55 &&
          moved.doors[0].a.y === -5 &&
          moved.doors[0].b.x === 80,
        JSON.stringify(moved),
      );
      check(
        'a moved corner never snaps to itself; what touches it is listed for the preview',
        edits.nearestEnd(joined, { x: 51, y: 1 }, 5, edits.isOneOf([{ x: 50, y: 0 }])) === null &&
          edits.touchingSegments(joined, [{ x: 50, y: 0 }]).length === 3,
      );
      const lit = edits.addLight(empty, { x: 10.04, y: 20, range: 100, color: '#ffa94d', intensity: 1.5 });
      const changed = edits.updateLight(lit, 0, { range: 50, color: '#d6e4ff' });
      check(
        'lights are added, changed and removed; brightness stays 0 to 1',
        lit.lights[0].x === 10 &&
          lit.lights[0].intensity === 1 &&
          changed.lights[0].range === 50 &&
          changed.lights[0].color === '#d6e4ff' &&
          edits.updateLight(lit, 0, { range: 0 }) === lit &&
          edits.removeLight(changed, 0).lights.length === 0 &&
          edits.lightAt(changed, { x: 12, y: 21 }, 5) === 0,
      );
      {
        // A room 0 to 50 by 0 to 40, with a door in its bottom wall
        const walled = {
          ...empty,
          walls: [
            [0, 0, 50, 0, 50, 40, 30, 40],
            [20, 40, 0, 40, 0, 0],
          ],
          doors: [{ id: 'd1', a: { x: 20, y: 40 }, b: { x: 30, y: 40 }, open: true }],
        };
        const torch = { range: 100, color: '#ffa94d', intensity: 1 };
        const onWall = edits.addLight(walled, { ...torch, x: 50, y: 20 });
        const onDoor = edits.addLight(walled, { ...torch, x: 25, y: 40 });
        const dragged = edits.updateLight(edits.addLight(walled, { ...torch, x: 25, y: 20 }), 0, {
          x: 0,
          y: 20,
        });
        const reach = edits.updateLight(onWall, 0, { range: 80 });
        check(
          'the Walls tool keeps a light off a wall or door it is dropped on, on the room’s side',
          onWall.lights[0].x === 49.5 &&
            onWall.lights[0].y === 20 &&
            onDoor.lights[0].y === 39.5 &&
            dragged.lights[0].x === 0.5 &&
            reach.lights[0].x === 49.5,
          JSON.stringify([onWall.lights[0], onDoor.lights[0], dragged.lights[0]]),
        );
      }
      check(
        'the darkness is set for the whole map',
        edits.setAmbient(empty, '#2f3545').ambient === '#2f3545' &&
          edits.setAmbient(empty, '#ffffff') === empty,
      );
      check(
        'a door of no length is not added',
        edits.addDoor(room, { x: 30, y: 10 }, { x: 30.2, y: 10 }, 4) === room,
      );
      {
        // Two walls: a chain of three segments, and one segment below it
        const stray = [0, 100, 100, 100];
        const walls = { ...empty, walls: [[0, 0, 100, 0, 100, 50, 0, 50], stray] };
        const middle = edits.removeWallSegment(walls, { line: 0, segment: 1 });
        const first = edits.removeWallSegment(walls, { line: 0, segment: 0 });
        const alone = edits.removeWallSegment(walls, { line: 1, segment: 0 });
        check(
          'removing a wall segment from the middle of a wall leaves two; from its end, one; a lone segment goes',
          JSON.stringify(middle.walls) === JSON.stringify([[0, 0, 100, 0], [100, 50, 0, 50], stray]) &&
            JSON.stringify(first.walls) === JSON.stringify([[100, 0, 100, 50, 0, 50], stray]) &&
            JSON.stringify(alone.walls) === JSON.stringify([[0, 0, 100, 0, 100, 50, 0, 50]]) &&
            middle.walls[2] === stray,
          JSON.stringify([middle.walls, first.walls, alone.walls]),
        );
        check(
          'a segment that isn’t there removes nothing',
          edits.removeWallSegment(walls, { line: 0, segment: 3 }) === walls &&
            edits.removeWallSegment(walls, { line: 2, segment: 0 }) === walls &&
            edits.removeWallSegment(walls, { line: 0, segment: -1 }) === walls,
        );
        const pick = (point, skip) => JSON.stringify(edits.wallAt(walls, point, 5, skip));
        check(
          'a click picks the nearest wall segment within reach, or none',
          pick({ x: 50, y: 3 }) === '{"line":0,"segment":0}' &&
            pick({ x: 97, y: 25 }) === '{"line":0,"segment":1}' &&
            pick({ x: 50, y: 53 }) === '{"line":0,"segment":2}' &&
            pick({ x: 50, y: 98 }) === '{"line":1,"segment":0}' &&
            pick({ x: 50, y: 75 }) === 'null' &&
            pick({ x: 106, y: 25 }) === 'null',
          [
            pick({ x: 50, y: 3 }),
            pick({ x: 97, y: 25 }),
            pick({ x: 50, y: 53 }),
            pick({ x: 50, y: 98 }),
          ].join(' '),
        );
        check(
          'segments with an end being moved are passed over',
          pick({ x: 97, y: 2 }, (x, y) => x === 100 && y === 0) === 'null' &&
            pick({ x: 97, y: 2 }, (x, y) => x === 0 && y === 0) === '{"line":0,"segment":1}',
        );
        const doors = {
          ...empty,
          doors: [
            { id: 'near', a: { x: 0, y: 10 }, b: { x: 20, y: 10 }, open: false },
            { id: 'far', a: { x: 0, y: 14 }, b: { x: 20, y: 14 }, open: false, window: true },
          ],
        };
        check(
          'a click picks the nearest door or window within reach, or none',
          edits.doorAt(doors, { x: 10, y: 11 }, 5)?.id === 'near' &&
            edits.doorAt(doors, { x: 10, y: 13 }, 5)?.id === 'far' &&
            edits.doorAt(doors, { x: 10, y: 20 }, 5) === null &&
            edits.doorAt(doors, { x: 26, y: 10 }, 5) === null,
        );
        check(
          'removing a door leaves the others',
          JSON.stringify(edits.removeDoor(doors, 'near').doors.map((d) => d.id)) === '["far"]',
        );
      }
    }

    // ── Fog stops at walls (src/lib/wallRegion.ts) ───────────────────────────
    {
      const wallLib = await import('../dist-electron/wallRegion.test.mjs');
      const { rasterizeWalls, floodRegion, regionPixels, pixelBox } = wallLib;
      // The whole of a mask as the box a fill stays in
      const whole = (width, height = width) => ({ x0: 0, y0: 0, x1: width, y1: height });
      {
        // A wall across a 100 × 100 mask at y = 20: a start just either side of it
        const across = rasterizeWalls([0, 20, 100, 20], 100, 100, 1, 1);
        const below = floodRegion(across, 100, whole(100), 50, 20.3);
        const above = floodRegion(across, 100, whole(100), 50, 19.7);
        const edge = floodRegion(across, 100, whole(100), 100, 60);
        const sides = {
          below: below?.[60 * 100 + 50] === 1 && below[5 * 100 + 50] === 0,
          above: above?.[5 * 100 + 50] === 1 && above[60 * 100 + 50] === 0,
          edge: edge?.[60 * 100 + 99] === 1,
        };
        check(
          'fog stops at walls: a stroke starting just past a wall fills its own side; one on the mask’s edge counts',
          sides.below && sides.above && sides.edge,
          JSON.stringify(sides),
        );
      }
      const size = 100;
      const all = whole(size);
      const at = (region, x, y) => region?.[y * size + x];
      // A square room, 20 to 60, with a doorway in its right wall from y 35 to 45
      const room = [60, 35, 60, 20, 60, 20, 20, 20, 20, 20, 20, 60, 20, 60, 60, 60, 60, 60, 60, 45];
      const door = [60, 35, 60, 45];
      const closed = rasterizeWalls([...room, ...door], size, size, 1, 1);
      let region = floodRegion(closed, size, all, 40, 40);
      check(
        'fog stops at walls: from inside a room with its door closed, only the room',
        at(region, 40, 40) === 1 && at(region, 80, 40) === 0 && at(region, 5, 5) === 0,
      );
      const open = rasterizeWalls(room, size, size, 1, 1);
      region = floodRegion(open, size, all, 40, 40);
      check(
        'fog stops at walls: an open door lets it through',
        at(region, 80, 40) === 1 && at(region, 5, 5) === 1,
      );
      const diagonal = rasterizeWalls([0, 100, 100, 0], size, size, 1, 1);
      region = floodRegion(diagonal, size, all, 10, 10);
      check(
        'fog stops at walls: a diagonal wall holds',
        at(region, 10, 10) === 1 && at(region, 90, 90) === 0,
      );
      // Walls are given in map pixels: a map twice the mask's size
      const scaled = rasterizeWalls(
        [...room, ...door].map((value) => value * 2),
        size,
        size,
        0.5,
        0.5,
      );
      region = floodRegion(scaled, size, all, 40, 40);
      check(
        'fog stops at walls: walls are scaled to the mask',
        at(region, 40, 40) === 1 && at(region, 80, 40) === 0,
      );
      check(
        'fog stops at walls: a stroke started on a wall counts from beside it',
        floodRegion(closed, size, all, 20, 40)?.some((value) => value === 1) === true,
      );
      check(
        'fog stops at walls: a stroke started off the mask finds no side, so it stays as painted',
        floodRegion(closed, size, all, -5, 40) === null,
      );
      {
        // A wall down from the top to y = 80: round its end, both sides are one
        // space, but a stroke across it near the top stays on its own side
        const stub = rasterizeWalls([50, 0, 50, 80], size, size, 1, 1);
        const stroke = { x0: 30, y0: 20, x1: 70, y1: 60 };
        const inBox = floodRegion(stub, size, stroke, 40, 40);
        const boxAt = (x, y) => inBox?.[(y - stroke.y0) * (stroke.x1 - stroke.x0) + (x - stroke.x0)];
        check(
          'fog stops at walls: the fill stays in the box a stroke covers, so a wall across it holds',
          inBox?.length === 40 * 40 &&
            boxAt(40, 40) === 1 &&
            boxAt(65, 40) === 0 &&
            at(floodRegion(stub, size, all, 40, 40), 65, 40) === 1 &&
            floodRegion(stub, size, stroke, 10, 40) === null,
        );
      }
      region = floodRegion(closed, size, all, 40, 40);
      const pixels = regionPixels(region, closed, size, all);
      const opaque = (x, y) => pixels[(y * size + x) * 4 + 3] === 255;
      check(
        'fog stops at walls: the walls along the room are revealed with it, nothing past them',
        opaque(40, 40) &&
          opaque(20, 40) &&
          opaque(21, 40) &&
          opaque(60, 40) &&
          !opaque(10, 40) &&
          !opaque(80, 40),
      );
      {
        // The same, in a box around the room's left wall: the box's own pixels
        const part = { x0: 10, y0: 30, x1: 30, y1: 50 };
        const partRegion = floodRegion(closed, size, part, 25, 40);
        const partPixels = regionPixels(partRegion, closed, size, part);
        const partOpaque = (x, y) => partPixels[((y - part.y0) * 20 + (x - part.x0)) * 4 + 3] === 255;
        check(
          'fog stops at walls: a box’s region and pixels are the box’s own',
          partPixels.length === 20 * 20 * 4 &&
            partOpaque(25, 40) &&
            partOpaque(20, 40) &&
            !partOpaque(12, 40),
        );
      }
      const cut = pixelBox([{ x: 10, y: 10 }], 30, size, size, 1, 1);
      check(
        'fog stops at walls: the box a stroke painted in stays on the mask',
        cut?.x0 === 0 &&
          cut?.y0 === 0 &&
          cut?.x1 === 42 &&
          cut?.y1 === 42 &&
          pixelBox([{ x: 500, y: 500 }], 10, size, size, 1, 1) === null,
      );

      // The cost on the largest mask: a dungeon of 30 × 30 rooms, each with a door
      const big = 1920;
      const cell = big / 30;
      const segments = [];
      for (let i = 0; i <= 30; i++) {
        for (let j = 0; j < 30; j++) {
          // A wall with a door-sized gap in each room's side, closed by a door
          segments.push(i * cell, j * cell, i * cell, j * cell + cell * 0.4);
          segments.push(i * cell, j * cell + cell * 0.6, i * cell, (j + 1) * cell);
          segments.push(i * cell, j * cell + cell * 0.4, i * cell, j * cell + cell * 0.6);
          segments.push(j * cell, i * cell, (j + 1) * cell, i * cell);
        }
      }
      let started = performance.now();
      const bigWalls = rasterizeWalls(segments, big, big, 1, 1);
      const rasterMs = performance.now() - started;
      started = performance.now();
      floodRegion(bigWalls, big, whole(big), cell * 1.5, cell * 1.5);
      const roomMs = performance.now() - started;
      // The worst case: one open area as large as the mask, a stroke over all of it
      const empty = rasterizeWalls([], big, big, 1, 1);
      started = performance.now();
      floodRegion(empty, big, whole(big), 10, 10);
      const fullMs = performance.now() - started;
      // A usual stroke: a 400 × 400 box of it
      const strokeBox = { x0: 0, y0: 0, x1: 400, y1: 400 };
      started = performance.now();
      regionPixels(floodRegion(empty, big, strokeBox, 10, 10), empty, big, strokeBox);
      const pixelsMs = performance.now() - started;
      check(
        'fog stops at walls: a 1920 × 1920 mask is worked out quickly',
        fullMs < 1000,
        `walls ${rasterMs.toFixed(1)} ms, one room ${roomMs.toFixed(1)} ms, whole mask ${fullMs.toFixed(1)} ms, a 400 × 400 stroke ${pixelsMs.toFixed(1)} ms`,
      );
    }
  } catch (err) {
    check('test run completed without throwing', false, err?.stack ?? String(err));
  }

  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  app.exit(failed.length ? 1 : 0);
});
