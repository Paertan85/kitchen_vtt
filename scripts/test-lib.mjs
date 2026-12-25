// Tests for src/lib, and the parts of electron/ that need no Electron: pure
// functions, no files, no windows. `npm test` bundles them with esbuild first,
// then runs this file in plain node beside the library test:
//
//   npm test                 both
//   npm run test:lib         only these (about a second)
//
// Each section stands alone: one that throws doesn't stop the next.

import { format } from 'node:util';
import { checks } from './checks.mjs';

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
const screensLib = await import('../dist-electron/screenChanges.test.mjs');
const crashLib = await import('../dist-electron/crashCount.test.mjs');
const backupLib = await import('../dist-electron/backupRules.test.mjs');
const redactLib = await import('../dist-electron/redact.test.mjs');
const detectLib = await import('../dist-electron/gridDetect.test.mjs');
const foundryLib = await import('../dist-electron/foundry.test.mjs');

const { sameItems } = await import('../dist-electron/mapList.test.mjs');

const { check, section, summary } = checks('Library test failed');

// A grid as measured on a map, for the sections that need one
const measured = gridLib.gridFromCorners({ x: 110, y: 60 }, { x: 410, y: 360 }, 3, 5);

await section('Delayed saves', async () => {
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
    // A backup is put back: what couldn't be saved before mustn't land on it
    const writes = [];
    let locked = true;
    const saver = saveLib.delayedMapSave(
      'test',
      async (mapId, value) => {
        if (locked) throw new Error('in use (part of the test)');
        writes.push(`${mapId}:${value}`);
        return true;
      },
      5,
    );
    saver.schedule('a', 'failed');
    await saver.flush();
    saver.schedule('b', 'waiting');
    saver.forget();
    locked = false;
    await new Promise((resolve) => setTimeout(resolve, 20));
    await saver.flushFor('a');
    check(
      'changes that are forgotten are never written, nor taken for the map’s latest',
      writes.length === 0 && !saver.isBusy() && saver.unsaved('a') === null,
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
});

await section('Grid calibration and circles', async () => {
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
});

await section('Grids that fit the image size', async () => {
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
});

await section('Grid size from file and folder names (the same cases as Mini Gridder)', async () => {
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
});

await section('Measuring', async () => {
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
});

await section('Spell areas', async () => {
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
  check('known areas next to unknown ones are kept', foreign.find((c) => c.id === 'kept')?.shape === 'cone');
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
    const spot = (taken) => JSON.stringify(areasLib.freeSpot({ x: 500, y: 500 }, { x: 100, y: 100 }, taken));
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
});

await section('Video maps too large for the hardware decoder', async () => {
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
});

await section('The text screen', async () => {
  // The text screen: kill phrases are random and never the same twice in a
  // row; the GM's own lines are one line of plain text
  {
    const { KILL_PHRASES, MAX_SCREEN_TEXT, cleanScreenText, isScreenText, parseScreenTexts, pickKillPhrase } =
      textLib;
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
  }
});

await section('Rule hints', async () => {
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
});

await section('The squares a spell area covers', async () => {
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
});

await section('Lighting (Universal VTT maps)', async () => {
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
});

await section('Player window placement', async () => {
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
    check('with a TV beside the laptop it opens on the TV', pickPlayerDisplay([laptop, tv], 1, null) === tv);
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
    check('with the GM window gone, any display will do', pickPlayerDisplay([laptop], null, null) === laptop);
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
      listed.map((option) => `${option.name}=${option.id}`).join(',') === 'Screen 1=3,Screen 2=1,Screen 3=2',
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
});

await section('Screens that go and come back', async () => {
  const { screenActions, isNewGmHome } = screensLib;
  const display = (id) => ({
    id,
    bounds: { x: id * 2000, y: 0, width: 1920, height: 1080 },
    workArea: { x: id * 2000, y: 0, width: 1920, height: 1040 },
  });
  const [laptop, tv, third] = [display(1), display(2), display(3)];
  // The GM window on the laptop, the player window on the TV
  const usual = { displays: [laptop, tv], gmOn: 1, playerOn: 2, gmHome: 1, playerHome: 2, lost: null };
  const does = (change) =>
    screenActions({ ...usual, ...change })
      .map((action) => [action.do, action.displayId].filter(Boolean).join(' '))
      .join(', ');
  check('with both screens there and each window on its own, nothing is done', does({}) === '');
  check(
    'the laptop’s screen gone, the GM window lands on the TV: the player window covers it',
    does({ displays: [tv], gmOn: 2 }) === 'coverGm',
  );
  check(
    'and the GM window goes home when its screen is back',
    does({ gmOn: 2 }) === 'returnGm 1',
    does({ gmOn: 2 }),
  );
  check(
    'or to another screen, when its own is gone but there is a third',
    does({ displays: [tv, third], gmOn: 2 }) === 'returnGm 3',
  );
  check(
    'put on a third screen by the system, the GM window is left there',
    does({ displays: [tv, third], gmOn: 3 }) === '',
  );
  check(
    'the TV gone, the player window that landed on the laptop is closed',
    does({ displays: [laptop], playerOn: 1 }) === 'closePlayer' &&
      does({ displays: [laptop, third], playerOn: 3 }) === 'closePlayer',
  );
  check(
    'a TV that was gone for a moment gets its player window back',
    does({ playerOn: 1 }) === 'returnPlayer 2',
  );
  check(
    'both windows swapped by the system both go home',
    does({ gmOn: 2, playerOn: 1 }) === 'returnGm 1, returnPlayer 2',
  );
  const lost = { displayId: 2, remaining: [1] };
  const closed = { playerOn: null, playerHome: null, lost };
  check('while the TV is gone nothing opens', does({ ...closed, displays: [laptop] }) === '');
  check('when it is back the player window opens there', does(closed) === 'reopenPlayer 2');
  check(
    'also when the system gives it another id',
    does({ ...closed, displays: [laptop, third] }) === 'reopenPlayer 3',
  );
  check(
    'but not on a screen that was there all along',
    does({ ...closed, displays: [laptop, third], lost: { displayId: 2, remaining: [1, 3] } }) === '',
  );
  check(
    'with the GM window on the TV by then, that goes home first',
    does({ ...closed, gmOn: 2 }) === 'returnGm 1, reopenPlayer 2',
  );
  check(
    'with nowhere to send it, nothing opens over it',
    does({ ...closed, displays: [tv], gmOn: 2 }) === '',
  );
  check('nor without a GM window to control it (macOS)', does({ ...closed, gmOn: null }) === '');
  check('a player window closed by the GM stays closed', does({ playerOn: null, playerHome: null }) === '');
  check(
    'both windows on one screen are left as the GM has them',
    does({ displays: [laptop], playerOn: 1, playerHome: null }) === '' &&
      does({ displays: [laptop], playerOn: 1, playerHome: 1 }) === '',
  );

  const home = (change) => isNewGmHome({ ...usual, ...change });
  check('a GM window dragged to another screen has its home there', home({ gmOn: 2 }) && home({ gmOn: 3 }));
  check(
    'but not when the system put it on the player screen because its own is gone',
    !home({ displays: [tv], gmOn: 2 }) && home({ displays: [tv, third], gmOn: 3 }),
  );
});

await section('A window that keeps crashing', async () => {
  let now = 0;
  const count = crashLib.crashCount(() => now);
  const crashAt = (time) => {
    now = time;
    return count.crashed();
  };
  check(
    'is loaded again twice, and given up on at the third crash in a row',
    crashAt(1000) && crashAt(2000) && !crashAt(3000),
  );
  check('counts afresh once it has run for a while', crashAt(70_000) && crashAt(71_000) && !crashAt(72_000));
  count.reset();
  check('or when the GM asks for another try', crashAt(73_000));
});

await section('Which backups are kept', async () => {
  const { keptBackups } = backupLib;
  const now = new Date(2026, 11, 24, 20, 0).getTime();
  const at = (daysAgo, hour) => new Date(2026, 11, 24 - daysAgo, hour, 0).getTime();
  const tonight = Array.from({ length: 12 }, (_, i) => new Date(2026, 11, 24, 18, i).getTime());
  check(
    'of many made in one evening, the last 10',
    keptBackups(tonight, now).size === 10 && !keptBackups(tonight, now).has(tonight[1]),
  );
  // Two a day for half a year
  const daily = Array.from({ length: 180 }, (_, day) => [at(day, 12), at(day, 18)]).flat();
  const kept = keptBackups(daily, now);
  check(
    'one a day for two weeks, the day’s last',
    Array.from({ length: 14 }, (_, day) => kept.has(at(day, 18))).every(Boolean) &&
      !kept.has(at(6, 12)) &&
      !kept.has(at(13, 12)),
  );
  const older = [...kept].filter((time) => time < at(13, 0));
  check(
    'then one a week, for 12 weeks in all',
    older.length >= 9 && older.length <= 10 && Math.min(...kept) >= at(7 * 12, 0),
    `${older.length} older ones, ${kept.size} in all`,
  );
  check(
    'a library not opened for months keeps its last ones',
    keptBackups([at(300, 12), at(301, 12)], now).size === 2,
  );
  check('nothing kept is lost by keeping again', keptBackups([...kept], now).size === kept.size);
});

await section('Names left out of the log', async () => {
  const places = {
    app: 'C:\\Program Files\\Kitchen VTT\\resources\\app.asar',
    data: 'C:\\Users\\Robin Hill\\AppData\\Roaming\\kitchen-vtt',
    user: 'Robin Hill',
  };
  const clean = (text) => redactLib.redact(text, places);
  const cases = [
    [
      'Failed to import map "C:\\Users\\Robin Hill\\Maps\\Secret lair.jpg":',
      'Failed to import map "<file>.jpg":',
    ],
    [
      "ENOENT: no such file or directory, open 'C:\\Users\\Robin Hill\\AppData\\Roaming\\kitchen-vtt\\library\\m_1\\fog.png'",
      "ENOENT: no such file or directory, open '<data>\\library\\m_1\\fog.png'",
    ],
    [
      'at run (file:///C:/Program%20Files/Kitchen%20VTT/resources/app.asar/dist-electron/main.js:10:5)',
      'at run (<app>/dist-electron/main.js:10:5)',
    ],
    ['Couldn’t read \\\\server\\games\\Curse.webm', 'Couldn’t read <file>.webm'],
    ['open "/home/robin/Maps/The Crypt.png" failed', 'open "<file>.png" failed'],
    // Names with quotes and apostrophes in them, and quotes of the other kind around
    ["open 'D:\\DM's maps\\Strahd's Castle.png'", "open '<file>.png'"],
    ['open "D:\\DM\'s\\Strahd\'s, old.png": EACCES', 'open "<file>.png": EACCES'],
    ['Couldn’t open “D:\\The “Lost” Castle.png”.', 'Couldn’t open “<file>.png”.'],
    ['Not read: D:\\The “Lost” Castle.png', 'Not read: <file>.png'],
    ["  path: '\\\\\\\\nas\\\\maps\\\\Castle Ravenloft.png'", "  path: '<file>.png'"],
    ["open '/data/maps/Castle Ravenloft.png'", "open '<file>.png'"],
    ["scandir 'D:\\Maps\\1.Avernus'", "scandir '<file>'"],
    [
      "stat 'C:\\Users\\Robin Hill\\AppData\\Roaming\\kitchen-vtt\\library\\slideshow\\The Lich.png'",
      "stat '<data>\\library\\slideshow\\<file>.png'",
    ],
    ['Asked by robin hill', 'Asked by <user>'],
    [
      'Late 3/4 of the time, see https://example.org/run/1',
      'Late 3/4 of the time, see https://example.org/run/1',
    ],
  ];
  for (const [text, wanted] of cases) check(`“${wanted}”`, clean(text) === wanted, clean(text));
  // An error as it is logged: its message, and its fields printed
  const failed = Object.assign(new Error("EPERM: rename 'E:\\Tom's\\a b' -> 'E:\\x' (Tom's)"), {
    path: "E:\\Tom's\\a b",
    dest: '\\\\nas\\Curse of',
  });
  const printed = redactLib.redact(
    format('Failed:', new Error('Outer', { cause: failed })),
    places,
    redactLib.pathsIn(new Error('Outer', { cause: failed })),
  );
  check(
    'the files an error names are taken out wherever they stand in it',
    printed.includes('EPERM') && !/Tom's\\|a b|Curse|nas/.test(printed),
    printed,
  );
  let jsonError = '';
  try {
    JSON.parse('{"maps":[{"name":"Secret lair","id":x}]}');
  } catch (err) {
    jsonError = String(err);
  }
  check(
    'an error about damaged JSON doesn’t quote the file',
    jsonError.includes('air') && clean(jsonError).endsWith(', <text> is not valid JSON'),
    `${jsonError} → ${clean(jsonError)}`,
  );
  check(
    'an account name too short to tell from a word is left',
    redactLib.redact('Al dente', { ...places, user: 'al' }) === 'Al dente',
  );
});

await section('Finding the grid on a map', async () => {
  const { detectCell, shrinkFactor } = detectLib;
  // Brightness only, as numbers: a mottled ground with lines every `cell` pixels
  const ground = (width, height, { cell = 0, offset = 0, strength = 12, everyOther = 0, wide = 1 } = {}) => {
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const values = new Uint8Array(width * height);
    const line = (at) => cell > 0 && Math.abs(((at - offset + cell / 2) % cell) - cell / 2) < wide / 2;
    const strong = (at) => everyOther > 0 && Math.round((at - offset) / cell) % everyOther === 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const darker = line(x) || line(y) ? strength + (strong(x) || strong(y) ? strength : 0) : 0;
        values[y * width + x] = 120 + random() * 40 - darker;
      }
    }
    return values;
  };
  const found = (options, width = 900, height = 700) =>
    detectCell(ground(width, height, options), width, height);
  const near = (value, wanted) => value !== null && Math.abs(value / wanted - 1) < 0.01;
  check('faint lines every 50 pixels are found', near(found({ cell: 50 }), 50), String(found({ cell: 50 })));
  check(
    'also when they don’t start at the corner, or lie between pixels',
    near(found({ cell: 43.75, offset: 17 }), 43.75),
    String(found({ cell: 43.75, offset: 17 })),
  );
  check(
    'the squares are found, not the stronger lines around every third of them',
    near(found({ cell: 40, everyOther: 3 }), 40),
    String(found({ cell: 40, everyOther: 3 })),
  );
  for (const wide of [2, 3]) {
    const cell = found({ cell: 50, offset: wide === 2 ? 0.5 : 0, wide });
    check(`lines ${wide} pixels wide are found too`, near(cell, 50), String(cell));
  }
  check(
    'a map is shrunk by a whole number, or fine texture would look like a grid',
    [
      shrinkFactor(800, 600),
      shrinkFactor(2048, 900),
      shrinkFactor(2100, 1400),
      shrinkFactor(900, 8000),
    ].join() === '1,1,2,4',
  );
  check('without lines there is no grid', found({}) === null, String(found({})));
  check('nor on one plain colour', detectCell(new Uint8Array(400 * 300).fill(150), 400, 300) === null);
  check('nor on a picture too small for one', detectCell(new Uint8Array(30 * 30), 30, 30) === null);
});

await section('Walls from a Foundry scene', async () => {
  const { foundryContent, foundryLevels } = foundryLib;
  const wall = (c, more = {}) => ({ c, move: 20, sight: 20, light: 20, sound: 20, door: 0, ds: 0, ...more });
  // 900 × 800 with a quarter around it: 300 px across (225 up to whole squares) less the shift, 200 down
  const scene = {
    name: 'Crypt',
    width: 900,
    height: 800,
    padding: 0.25,
    grid: { type: 1, size: 100, distance: 10, units: 'ft' },
    background: { src: 'x.webp', offsetX: 10, offsetY: 0 },
    walls: [
      wall([300, 200, 800, 200]),
      wall([800, 200, 800, 300], { door: 1 }),
      wall([800, 300, 800, 400], { door: 2, ds: 1 }),
      wall([300, 600, 400, 600], { sight: 0, light: 0 }),
      wall([400, 600, 500, 600], { sight: 30, light: 30 }),
      wall([400, 700, 500, 700], { sight: 40, light: 40 }),
      wall([400, 750, 500, 750], { sight: 0, light: 20 }),
      wall([300, 750, 400, 750], { door: 1, ds: 2 }),
      wall([500, 600, 600, 600], { move: 0, sight: 0, light: 0 }),
      wall([600, 600, 600, 600]),
      { c: ['a', 1, 2, 3] },
    ],
    lights: [
      { x: 400, y: 300, config: { dim: 40, bright: 20, color: '#FF9329', alpha: 0.5 } },
      { x: 500, y: 300, config: { dim: 10, bright: 0, color: 0x3366ff } },
      { x: 400, y: 300, hidden: true, config: { dim: 40, bright: 20 } },
      { x: 400, y: 300, config: { dim: 40, bright: 20, negative: true } },
    ],
    environment: { darknessLevel: 1 },
  };
  const content = foundryContent(scene);
  check(
    'walls are placed from the map’s corner, without the margin around it',
    content?.size.width === 900 && content.scene.walls[0]?.join() === '10,0,510,0',
    JSON.stringify(content?.scene.walls),
  );
  check(
    'doors, a secret one too, come with whether they are open',
    content?.scene.doors[0]?.open === false &&
      content.scene.doors[1]?.open === true &&
      content.scene.doors.find((door) => door.a.y === 550)?.open === false,
    JSON.stringify(content?.scene.doors),
  );
  check(
    'what can be seen through but not walked through is a window, and what stops nothing is left out',
    content?.scene.walls.length === 2 && content.scene.doors.filter((door) => door.window).length === 3,
  );
  const from = (coreVersion) =>
    foundryContent({ ...scene, _stats: { coreVersion } })?.scene.doors.filter((door) => door.window).length;
  check(
    'from version 11 on, a wall that only stops movement is no window and is left out',
    from('11.315') === 2 && from('14.367') === 2 && from('10.291') === 3 && from(null) === 3,
    [from('11.315'), from('14.367'), from('10.291'), from(null)].join(),
  );
  check(
    'lights get their reach in map pixels; hidden ones and darkness are left out',
    content?.scene.lights.length === 2 &&
      content.scene.lights[0].x === 110 &&
      content.scene.lights[0].range === 400 &&
      content.scene.lights[0].color === '#ff9329' &&
      content.scene.lights[1].color === '#3366ff',
    JSON.stringify(content?.scene.lights),
  );
  check('a dark scene is dark', content?.scene.ambient === '#262626', content?.scene.ambient);
  // Version 9 and before
  const old = foundryContent({
    width: 1000,
    height: 800,
    shiftX: 10,
    shiftY: -20,
    grid: 100,
    gridDistance: 5,
    walls: [
      { c: [300, 200, 800, 200], move: 1, sense: 1, door: 0 },
      { c: [300, 400, 800, 400], move: 1, sense: 0, door: 0 },
    ],
    lights: [
      { x: 400, y: 300, dim: 40, bright: 20, tintColor: '#ff0000' },
      { x: 400, y: 300, dim: 40, bright: 20, luminosity: -0.5 },
    ],
    darkness: 0.5,
  });
  check(
    'a scene from an older version, with its map shifted, lands right too',
    old?.scene.walls[0]?.join() === '10,-20,510,-20' &&
      old.scene.walls.length === 1 &&
      old.scene.doors[0]?.window === true &&
      old.scene.lights.length === 1 &&
      old.scene.lights[0].x === 110 &&
      old.scene.lights[0].color === '#ff0000' &&
      old.scene.ambient === '#939393',
    JSON.stringify(old),
  );
  // Version 14: a ground floor, an upper floor, and what is on both
  const floors = {
    ...scene,
    levels: [
      { _id: 'up', name: 'Upstairs', elevation: { bottom: 20 } },
      { _id: 'ground', name: ' ', elevation: { bottom: 0 } },
      { name: 'No id' },
    ],
    initialLevel: 'ground',
    walls: [
      wall([300, 200, 800, 200], { levels: ['ground'] }),
      wall([300, 300, 800, 300], { levels: ['up'] }),
      wall([300, 400, 800, 400], { levels: [] }),
      wall([300, 500, 800, 500]),
    ],
    lights: [{ x: 400, y: 300, levels: ['up'], config: { dim: 40 } }],
  };
  const ground = foundryContent(floors);
  const first = foundryContent({ ...floors, initialLevel: null });
  check(
    'of a scene with several levels only the one it opens with is taken, unless another is asked for',
    ground?.scene.walls.map((points) => points[1]).join() === '0,200,300' &&
      ground.scene.lights.length === 0 &&
      first?.scene.walls.map((points) => points[1]).join() === '100,200,300' &&
      foundryContent(floors, 'up')?.scene.lights.length === 1,
    JSON.stringify(ground),
  );
  check(
    'its levels are listed from the lowest up, each with a name',
    JSON.stringify(foundryLevels(floors)) ===
      JSON.stringify([
        { id: 'ground', name: 'Level 2', opens: true },
        { id: 'up', name: 'Upstairs', opens: false },
      ]) &&
      foundryLevels(scene).length === 0 &&
      foundryLevels({ ...scene, levels: [{ _id: 'only' }] }).length === 0,
    JSON.stringify(foundryLevels(floors)),
  );
  const hex = (change) => foundryContent({ ...scene, grid: { type: 2, size: 100 }, ...change })?.hexMargin;
  check(
    'a hex grid with a margin is told apart: its walls may be a little off',
    hex({}) === true &&
      hex({ padding: 0 }) === false &&
      hex({ grid: 100, gridType: 4 }) === true &&
      content?.hexMargin === false,
  );
  check(
    'anything else isn’t a scene',
    foundryContent(null) === null &&
      foundryContent({ walls: [] }) === null &&
      foundryContent({ resolution: {}, line_of_sight: [] }) === null,
  );
});

await section('What the player screen is sent, and Hold', async () => {
  const player = await import('../dist-electron/playerState.test.mjs');
  const sent = {
    mediaUrl: 'map-media://m_a',
    mediaType: 'image',
    zoom: 1.5,
    rotation: 90,
    handoutUrl: null,
    handoutRotation: 0,
    tokens: [{ id: 'o1', x: 1, y: 2, radius: 3, name: '', color: 'red', rotation: 0 }],
  };
  const state = (change = {}) => player.normalizeMapState({ ...sent, ...change }, () => true);
  check(
    'a state the GM window sends is kept, with defaults for what it leaves out',
    state()?.zoom === 1.5 &&
      state().tokens.length === 1 &&
      state().blackout === false &&
      state().brightness === 1 &&
      state({ mirrorVertical: 'yes' }).mirrorVertical === false,
    JSON.stringify(state()),
  );
  check(
    'one with a map, size or turn that can’t be is refused whole',
    [
      { mediaUrl: 'file:///etc/hosts' },
      { mediaUrl: 'map-media://../x' },
      { handoutUrl: 5 },
      { mediaType: 'audio' },
      { zoom: 0 },
      { zoom: Infinity },
      { rotation: 45 },
      { handoutRotation: '90' },
    ].every((change) => state(change) === null) && player.normalizeMapState('state', () => true) === null,
  );
  const show = { slideshow: { listing: 'abcd', count: 2, seconds: 20, portraitRotation: 270 } };
  check(
    'a slideshow is kept only while its listing is the folder’s latest',
    player.normalizeMapState({ ...sent, ...show }, (_listing, count) => count === 2)?.slideshow?.count ===
      2 && player.normalizeMapState({ ...sent, ...show }, () => false)?.slideshow === null,
    JSON.stringify(state(show)?.slideshow),
  );
  check(
    'a dragged token needs its map, its id and a place',
    player.normalizeTokenDrag({ mapId: 'm_a', id: 'o1', x: 1, y: 2, more: 3 })?.more === undefined &&
      player.normalizeTokenDrag({ mapId: 'm_a', id: 'o1', x: 1, y: 2 })?.x === 1 &&
      [{ mapId: '../a' }, { id: '../x' }, { id: 5 }, { x: NaN }, { y: '2' }].every(
        (change) => player.normalizeTokenDrag({ mapId: 'm_a', id: 'o1', x: 1, y: 2, ...change }) === null,
      ),
  );
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  check(
    'fog must be a PNG of a map; effects may be none',
    player.normalizeFogSnapshot({ mapId: 'm_a', dataUrl: png, persist: 1 })?.persist === false &&
      player.normalizeFogSnapshot({ mapId: 'm_a', dataUrl: null }) === null &&
      player.normalizeEffectSnapshot({ mapId: 'm_a', dataUrl: null, persist: true })?.persist === true &&
      player.normalizeEffectSnapshot({ mapId: 'm_a', dataUrl: 'data:text/html,hi' }) === null &&
      player.normalizeEffectSnapshot(null) === null,
  );

  // Hold: `held` is what players keep, `latest` what the GM window has
  const sync = (change = {}) => ({
    state: state(change),
    pan: { x: 1, y: 2 },
    fog: null,
    effects: null,
    lighting: null,
  });
  const held = sync();
  const other = { mediaUrl: 'map-media://m_b', zoom: 3, tokens: [], blackout: true, effectOpacity: 0.2 };
  const shown = player.shownState(state(other), held);
  check(
    'held, players keep the map as it was, under what covers it now',
    shown.mediaUrl === 'map-media://m_a' &&
      shown.zoom === 1.5 &&
      shown.tokens.length === 1 &&
      shown.blackout === true &&
      shown.effectOpacity === 0.2,
    JSON.stringify(shown),
  );
  check('not held, they get the state as it is', player.shownState(held.state, null) === held.state);
  const fog = { mapId: 'm_a', dataUrl: png, persist: true };
  check(
    'letting go counts as a change only when the held map, its framing, fog, effects or lighting changed',
    !player.heldChanged(held, sync()) &&
      !player.heldChanged(held, sync({ blackout: true })) &&
      player.heldChanged(held, sync(other)) &&
      player.heldChanged(held, sync({ tokens: [] })) &&
      player.heldChanged(held, { ...sync(), pan: { x: 1, y: 3 } }) &&
      player.heldChanged({ ...held, fog }, { ...sync(), fog: { ...fog } }) &&
      !player.heldChanged({ ...held, fog }, { ...sync(), fog }),
  );
});

await section('Keyboard shortcuts', async () => {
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
      [...new Set(shortcutsLib.KEY_BINDINGS.filter((b) => b.repeats).map((b) => b.command))].sort().join() ===
        'brushSize,nudgeArea,redo,undo,viewZoomIn,viewZoomOut,zoomIn,zoomOut' &&
        shortcutsLib.KEY_BINDINGS.every((b) =>
          shortcutsLib.KEY_BINDINGS.every(
            (other) => other.command !== b.command || other.repeats === b.repeats,
          ),
        ),
    );
    check(
      'a key that types a letter outside a to z counts by its place',
      press('я', { ctrlKey: true, code: 'KeyZ' }) === 'undo' &&
        press('И', { shiftKey: true, code: 'KeyB' }) === 'slideshow' &&
        press('à', { ctrlKey: true, code: 'Digit0' }) === 'viewFit' &&
        // Typed with AltGr, on a key of its own, or a Latin letter that moved: as it is
        press('ż', { ctrlKey: true, altKey: true, code: 'KeyZ' }) === null &&
        press('å', { code: 'BracketLeft' }) === null &&
        press('z', { ctrlKey: true, code: 'KeyW' }) === 'undo',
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
});

await section('Rotation and mirroring', async () => {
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
});

await section('Markers', async () => {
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
        markersLib.stepMarkerSize(markersLib.MAX_MARKER_SQUARES, 1, grid) === markersLib.MAX_MARKER_SQUARES &&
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
      sameItems([one, big], [{ ...one }, { ...big }]) &&
        !sameItems([one, big], [one, { ...big, radius: 61 }]) &&
        !sameItems([one, big], [big, one]) &&
        !sameItems([one], [{ ...one, letter: 'A' }]) &&
        !sameItems([one], []),
    );
    const everyField = { ...one, letter: 'A' };
    check(
      'and a change to any one of its fields counts',
      Object.keys(everyField).length === 6 &&
        Object.keys(everyField).every((key) => !sameItems([everyField], [{ ...everyField, [key]: 'other' }])),
      Object.keys(everyField).join(', '),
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
});

await section('Rooms', async () => {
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
});

await section('Rectangles', async () => {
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
      paste(onGridRoom, { x: 990, y: 990 }) === JSON.stringify({ x: 800, y: 900, width: 200, height: 100 }) &&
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
});

await section('Tokens', async () => {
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
      sameItems([one, big], [{ ...one }, { ...big }]) &&
        !sameItems([one], [{ ...one, rotation: 45 }]) &&
        !sameItems([one], [{ ...one, hidden: true }]) &&
        !sameItems([one, big], [big, one]),
    );
    const everyField = { ...one, tokenId: 't_1', hidden: true, defeated: true, nameShown: true };
    check(
      'and a change to any one of its fields counts; a flag left out is the same as one that is off',
      Object.keys(everyField).length === 11 &&
        Object.keys(everyField).every(
          (key) => !sameItems([everyField], [{ ...everyField, [key]: 'other' }]),
        ) &&
        sameItems([one], [{ ...one, hidden: false }]),
      Object.keys(everyField).join(', '),
    );
  }
});

await section('The Walls tool (src/lib/sceneEdits.ts)', async () => {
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
      onSecond.doors[0].a.y === 40 && onSecond.walls[0] === parallel.walls[0] && onSecond.walls.length === 3,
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
        [pick({ x: 50, y: 3 }), pick({ x: 97, y: 25 }), pick({ x: 50, y: 53 }), pick({ x: 50, y: 98 })].join(
          ' ',
        ),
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
});

await section('Fog stops at walls (src/lib/wallRegion.ts)', async () => {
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
    check('fog stops at walls: a diagonal wall holds', at(region, 10, 10) === 1 && at(region, 90, 90) === 0);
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
        partPixels.length === 20 * 20 * 4 && partOpaque(25, 40) && partOpaque(20, 40) && !partOpaque(12, 40),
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
});

process.exit(summary());
