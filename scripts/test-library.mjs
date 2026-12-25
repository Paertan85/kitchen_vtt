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
import { checks } from './checks.mjs';
import { scratchDir } from './scratch-dir.mjs';
import yauzl from 'yauzl';
import yazl from 'yazl';
import Ajv2020 from 'ajv/dist/2020.js';

const { check, summary } = checks('Library test failed');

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
  const areasLib = await import('../dist-electron/areas.test.mjs');
  const roomsLib = await import('../dist-electron/rooms.test.mjs');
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

    check(
      'and saved with the settings, none until one is kept',
      (await lib.loadSnapshot()).settings.screenTexts.length === 0 &&
        (await lib.saveSettings({ screenTexts: [{ text: '<b>Bold</b>', kill: 'yes' }] })) === false &&
        (await lib.saveSettings({ screenTexts: [{ text: 'Chapter 3', kill: false }] })) === true &&
        (await lib.loadSnapshot()).settings.screenTexts[0]?.text === 'Chapter 3' &&
        (await lib.saveSettings({ screenTexts: [] })) === true,
    );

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

    // Effects: optional per-map layer, saved as PNG, removed again with null
    const effectsUrl = `data:image/png;base64,${makePng({ width: 32, height: 32, rgb: [255, 100, 20] }).toString('base64')}`;
    check('a map starts without effects', (await lib.loadMapEffects(c.id)) === null);
    check(
      'and without a place for the player frame, so it opens centred',
      c.pan === null,
      JSON.stringify(c.pan),
    );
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

    const withScene = (scene) => async (name) =>
      lib.importProject(
        await fixture(
          name,
          await makeZip({
            'manifest.json': {
              ...forkManifest,
              maps: [{ name: 'Walls', media: 'maps/1/media.png', scene: 'maps/1/scene.json' }],
            },
            'maps/1/media.png': mapPng,
            'maps/1/scene.json': scene,
          }),
        ),
      );
    const cutScene = await withScene('{"walls": [[0, 0,')('cut-scene.minivtt');
    const emptyScene = await withScene({ walls: [], doors: [], lights: [] })('empty-scene.minivtt');
    check(
      'walls that can’t be read are counted for the GM; a map with none is not',
      cutScene.scenesLeftOut === 1 && !cutScene.firstMap?.hasScene && emptyScene.scenesLeftOut === 0,
      JSON.stringify({ cut: cutScene.scenesLeftOut, empty: emptyScene.scenesLeftOut }),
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
    // What was copied of a map or handout that can't be listed goes again
    const folders = async () => {
      const inLibrary = await fs.readdir(path.join(tmp, 'library'));
      const handouts = await fs.readdir(path.join(tmp, 'library', 'handouts')).catch(() => []);
      return [...inLibrary, ...handouts].filter((name) => /^[mh]_/.test(name)).length;
    };
    const foldersBefore = await folders();
    const picture = await fixture('refused.png', mapPng);
    const refusedAdds = await Promise.allSettled([lib.addMap(picture), lib.addHandout(picture)]);
    check(
      'a map or handout that can’t be listed leaves no folder behind',
      refusedAdds.every((add) => add.status === 'rejected') && (await folders()) === foldersBefore,
      JSON.stringify({ added: refusedAdds.map((add) => add.status), foldersBefore, now: await folders() }),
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

    // ── Backups ──────────────────────────────────────────────────────────────
    // In a library of its own
    {
      const backups = await import('../dist-electron/backups.test.mjs');
      const home = path.join(tmp, 'backup-test');
      app.setPath('userData', home);
      try {
        const day = 24 * 60 * 60 * 1000;
        const start = Date.now() - 40 * day;
        const stored = () => fs.readdir(path.join(home, 'backups', 'files')).catch(() => []);
        const fogOf = (rgb) => `data:image/png;base64,${makePng({ rgb }).toString('base64')}`;
        check(
          'an empty library is not backed up',
          (await backups.makeBackup(start)) === false && (await backups.listBackups()).length === 0,
        );
        const one = await lib.addMap(await fixture('one.png', makePng({ rgb: [90, 90, 90] })));
        const two = await lib.addMap(await fixture('two.png', makePng({ rgb: [60, 60, 60] })));
        await lib.saveMapFog(one.id, fogOf([1, 1, 1]));
        const walls = { walls: [[0, 0, 64, 64]], doors: [], lights: [], ambient: '#ffffff' };
        await lib.saveMapScene(one.id, walls);
        await lib.saveMapGrid(one.id, { cell: 16, offsetX: 0, offsetY: 0, feetPerCell: 5 });
        check('a library with maps is backed up', (await backups.makeBackup(start)) === true);
        check('nothing changed: no new backup', (await backups.makeBackup(start + day)) === false);
        const [first] = await backups.listBackups();
        check(
          'the list says when it was made and what is in it',
          first?.madeAt === start && first.maps === 2 && first.handouts === 0,
          JSON.stringify(first),
        );
        check(
          'a backup holds no map files',
          (await stored()).length === 3 && // one's fog and walls, and the clear fog of two
            !(
              await Promise.all(
                (await stored()).map((name) => fs.readFile(path.join(home, 'backups', 'files', name))),
              )
            ).some((bytes) => bytes.equals(makePng({ rgb: [90, 90, 90] }))),
          (await stored()).join(', '),
        );

        // Later: other fog, no walls, an effect layer, a map added and one removed
        const oldFog = await lib.loadMapFog(one.id);
        await lib.saveMapFog(one.id, fogOf([2, 2, 2]));
        await lib.saveMapEffects(one.id, fogOf([3, 3, 3]));
        await lib.saveMapScene(one.id, { ...walls, walls: [] });
        await lib.renameMap(one.id, 'Renamed');
        await lib.removeMap(two.id);
        const three = await lib.addMap(await fixture('three.png', makePng({ rgb: [30, 30, 30] })));
        await lib.saveSettings({ currentMapId: three.id });
        const result = await backups.restoreBackup(start);
        const back = await lib.loadSnapshot();
        const restored = back.maps.find((map) => map.id === one.id);
        check(
          'restoring brings back the list, the fog and the walls',
          restored?.name === 'one' &&
            restored.grid?.cell === 16 &&
            (await lib.loadMapFog(one.id)) === oldFog &&
            (await lib.loadMapScene(one.id))?.walls.length === 1,
          JSON.stringify(restored),
        );
        check('and takes away effects painted since', (await lib.loadMapEffects(one.id)) === null);
        check(
          'a map added since stays, and stays the one on screen',
          back.maps.some((map) => map.id === three.id) && back.settings.currentMapId === three.id,
        );
        check(
          'a map whose file is gone is named, not listed',
          result.missing.join() === 'two' && !back.maps.some((map) => map.id === two.id),
          JSON.stringify(result),
        );
        const now = await backups.listBackups();
        check('the library from before is backed up first', now.length === 2, JSON.stringify(now));
        await backups.restoreBackup(now[0].madeAt);
        check(
          'so restoring can be undone the same way',
          (await lib.loadSnapshot()).maps.find((map) => map.id === one.id)?.name === 'Renamed' &&
            (await lib.loadMapEffects(one.id)) !== null,
        );

        // A damaged backup changes nothing
        const before = await fs.readFile(path.join(home, 'library', 'index.json'), 'utf8');
        const manifest = JSON.parse(
          await fs.readFile(path.join(home, 'backups', `backup-${start}.json`), 'utf8'),
        );
        const fogFile = path.join(home, 'backups', 'files', manifest.files[`${one.id}/fog.png`].hash);
        const fogBytes = await fs.readFile(fogFile);
        await fs.writeFile(fogFile, 'cut short');
        const refused = await backups.restoreBackup(start).then(
          () => null,
          (err) => err,
        );
        check(
          'a damaged backup is refused, and nothing is changed',
          refused instanceof backups.BackupError &&
            (await fs.readFile(path.join(home, 'library', 'index.json'), 'utf8')) === before,
          String(refused),
        );
        await fs.writeFile(fogFile, fogBytes);
        check(
          'only a time in the list can be restored',
          (await backups.restoreBackup('../../library').catch((err) => err)) instanceof backups.BackupError &&
            (await backups.restoreBackup(12345).catch((err) => err)) instanceof backups.BackupError,
        );

        // What another program holds: the restore is all or nothing
        const folder = path.join(home, 'library', one.id);
        const contents = async () =>
          JSON.stringify([
            await fs.readFile(path.join(home, 'library', 'index.json'), 'utf8'),
            await Promise.all(
              (await fs.readdir(folder))
                .sort()
                .map(async (name) => [name, await fs.readFile(path.join(folder, name), 'base64')]),
            ),
          ]);
        const asItWas = await contents();
        const { rename, readFile } = fs;
        let stopped = 0;
        fs.rename = async (from, to) => {
          if (to !== path.join(folder, 'scene.json')) return rename(from, to);
          stopped += 1;
          throw Object.assign(new Error('EIO (part of the test)'), { code: 'EIO' });
        };
        const halfway = await backups.restoreBackup(start).catch((err) => err);
        fs.rename = rename;
        check(
          'one file that can’t be replaced puts the others back as they were',
          stopped === 1 && halfway instanceof backups.BackupError && (await contents()) === asItWas,
          String(halfway),
        );
        await lib.saveMapFog(one.id, fogOf([5, 5, 5]));
        const fogNow = path.join(folder, 'fog.png');
        fs.readFile = async (file, ...rest) => {
          if (file === fogNow) throw Object.assign(new Error('EIO (part of the test)'), { code: 'EIO' });
          return readFile(file, ...rest);
        };
        const unsafe = await backups.restoreBackup(start).catch((err) => err);
        fs.readFile = readFile;
        check(
          'and without a backup of the library as it is, nothing is restored, and that is said',
          unsafe instanceof backups.BackupError && unsafe.message.includes('nothing was changed'),
          String(unsafe),
        );
        await backups.makeBackup();
        const [latest] = await backups.listBackups();
        const written = (await fs.stat(fogNow)).mtimeMs;
        await lib.renameMap(one.id, 'Again');
        await backups.restoreBackup(latest.madeAt);
        check(
          'a file that is the same in the backup isn’t written again',
          (await fs.stat(fogNow)).mtimeMs === written &&
            (await lib.loadSnapshot()).maps.find((map) => map.id === one.id)?.name === 'Renamed',
        );

        // Twelve more on later days: the oldest go, and their files with them
        for (let i = 0; i < 12; i++) {
          await lib.saveMapFog(one.id, fogOf([10 + i, 0, 0]));
          await backups.makeBackup(Date.now() + (i + 100) * day);
        }
        const kept = await backups.listBackups();
        const needed = new Set();
        for (const { madeAt } of kept) {
          const text = await fs.readFile(path.join(home, 'backups', `backup-${madeAt}.json`), 'utf8');
          for (const file of Object.values(JSON.parse(text).files)) needed.add(file.hash);
        }
        check(
          'old backups are thinned out, and the files only they had',
          !kept.some((entry) => entry.madeAt === start) &&
            JSON.stringify([...needed].sort()) === JSON.stringify((await stored()).sort()),
          `${kept.length} kept, ${needed.size} files needed, ${(await stored()).length} there`,
        );

        // Those were made with the clock ahead; now it is right again
        const real = Date.now();
        await lib.saveMapFog(one.id, fogOf([99, 0, 0]));
        await backups.makeBackup(real);
        check(
          'a backup has the time it was made, also after the clock was ahead',
          (await backups.listBackups()).some((entry) => entry.madeAt === real) &&
            (await backups.makeBackup(real + 1)) === false,
        );
        for (const name of await fs.readdir(path.join(home, 'backups'))) {
          if (name.endsWith('.json')) await fs.writeFile(path.join(home, 'backups', name), '{');
        }
        check(
          'backups that can’t be read are an error, not an empty list',
          (await backups.listBackups().catch((err) => err)) instanceof Error,
        );
      } finally {
        app.setPath('userData', tmp);
      }
    }

    // ── Walls from a file, for a map already in the library ──────────────────
    {
      const { readSceneFile } = await import('../dist-electron/sceneImport.test.mjs');
      const foundry = {
        name: 'Cellar',
        width: 1000,
        height: 800,
        padding: 0,
        grid: { size: 100 },
        walls: [
          { c: [100, 100, 500, 100], move: 20, sight: 20, light: 20, door: 0 },
          { c: [500, 100, 500, 300], move: 20, sight: 20, light: 20, door: 1, ds: 0 },
        ],
        lights: [],
      };
      const file = await fixture('cellar.json', JSON.stringify(foundry));
      const same = await readSceneFile(file, { width: 1000, height: 800 });
      check(
        'a Foundry scene gives its walls and doors',
        same?.scene.walls.length === 1 && same.scene.doors.length === 1 && !same.otherShape,
        JSON.stringify(same),
      );
      const again = await readSceneFile(file, { width: 1000, height: 800 });
      check(
        'each import names its doors anew, so undo doesn’t take them for the map’s own',
        !!again?.scene.doors[0].id && again.scene.doors[0].id !== same?.scene.doors[0].id,
      );
      const half = await readSceneFile(file, { width: 500, height: 400 });
      check(
        'scaled to the size of the map',
        JSON.stringify(half?.scene.walls[0]) === '[50,50,250,50]' && !half.otherShape,
        JSON.stringify(half?.scene.walls),
      );
      check(
        'a map of another shape is told apart',
        (await readSceneFile(file, { width: 800, height: 1000 }))?.otherShape === true,
      );
      const floors = await readSceneFile(
        await fixture(
          'floors.json',
          JSON.stringify({
            ...foundry,
            levels: [{ _id: 'a' }, { _id: 'b' }],
            walls: [{ ...foundry.walls[0], levels: ['b'] }],
          }),
        ),
        { width: 500, height: 400 },
      );
      check(
        'each level of a scene comes on its own, scaled, even when the one it opens with is empty',
        floors?.levels.length === 2 &&
          floors.levels[0].opens &&
          floors.levels[0].scene.walls.length === 0 &&
          floors.levels[1].scene.walls[0]?.join() === '50,50,250,50' &&
          same?.levels.length === 0,
        JSON.stringify(floors),
      );
      const uvtt = {
        format: 0.3,
        resolution: { map_origin: { x: 0, y: 0 }, map_size: { x: 10, y: 8 }, pixels_per_grid: 100 },
        line_of_sight: [
          [
            { x: 1, y: 1 },
            { x: 5, y: 1 },
          ],
        ],
        portals: [],
        lights: [],
        environment: {},
      };
      const noImage = await readSceneFile(await fixture('plain.json', JSON.stringify(uvtt)), {
        width: 1000,
        height: 800,
      });
      check(
        'a Universal VTT file gives them too, whatever its name and without an image',
        JSON.stringify(noImage?.scene.walls[0]) === '[100,100,500,100]',
        JSON.stringify(noImage),
      );
      const withImage = await readSceneFile(
        await fixture('image.dd2vtt', JSON.stringify({ ...uvtt, image: makePng().toString('base64') })),
        { width: 1000, height: 800 },
      );
      check('and with one, which is passed over', withImage?.scene.walls.length === 1);
      const refused = [];
      for (const [name, text] of [
        ['none.json', JSON.stringify({ ...foundry, walls: [] })],
        ['other.json', '{"hello": "world"}'],
        ['text.json', 'not JSON at all'],
        ['list.json', '[1, 2, 3]'],
      ])
        refused.push(await readSceneFile(await fixture(name, text), { width: 100, height: 100 }));
      check(
        'other files, and one with nothing in it, give nothing',
        refused.every((result) => result === null),
        JSON.stringify(refused),
      );
    }

    // ── The log ──────────────────────────────────────────────────────────────
    {
      const log = await import('../dist-electron/log.test.mjs');
      const home = path.join(tmp, 'log-test');
      app.setPath('userData', home);
      try {
        check('nothing is written until something happens', log.readLog() === '' && !(await exists(home)));
        log.logEvent('Failed to import map "C:\\Users\\Someone\\Secret Lair.png": EACCES');
        const text = log.readLog();
        check(
          'an entry has the version, and no file name',
          text.includes(app.getVersion()) && text.includes('EACCES') && !/Someone|Secret/.test(text),
          text,
        );
        for (let i = 0; i < 50; i++) log.logEvent('The same again');
        check(
          'the same line over and over is written once',
          log.readLog().split('The same again').length === 2 && log.readLog().includes('49 more times'),
        );
        for (let i = 0; i < 500; i++) log.logEvent(`Error ${i} ${'x'.repeat(100)}`);
        check(
          'a flood is cut short',
          log.readLog().split('\n').length < 80,
          `${log.readLog().split('\n').length} lines`,
        );
        await fs.appendFile(path.join(home, 'logs', 'kitchen-vtt.log'), 'x'.repeat(300 * 1024));
        const realNow = Date.now;
        Date.now = () => realNow() + 120_000;
        try {
          log.logEvent('After the log grew too large');
          log.logEvent('And one more');
        } finally {
          Date.now = realNow;
        }
        const names = (await fs.readdir(path.join(home, 'logs'))).sort();
        const { size } = await fs.stat(path.join(home, 'logs', 'kitchen-vtt.log'));
        check(
          'a log that grew too large starts afresh, with the one before it kept',
          names.join() === 'kitchen-vtt.log,kitchen-vtt.old.log' && size < 1000,
          `${names.join()}, ${size} bytes`,
        );
      } finally {
        app.setPath('userData', tmp);
      }
    }
  } catch (err) {
    check('test run completed without throwing', false, err?.stack ?? String(err));
  }

  app.exit(summary());
});
