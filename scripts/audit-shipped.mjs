// Known security problems in what people download: Electron, and the packages
// built into the app. Fails when one is high or critical, so no release goes
// out with it.
//
//   npm run audit:shipped
//
// Everything is a development dependency here (the build bundles what the app
// uses), so `npm audit --omit=dev` finds nothing, and a plain `npm audit` is
// mostly about tools that never reach anyone. This counts only the packages
// named below and what they depend on. Asks npm's registry, so it needs the network.

import { exec } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** What the app's own code imports. Electron counts alone: its npm package's dependencies only download it. */
const SHIPPED = ['react', 'react-dom', 'lucide-react', '@fontsource/ibm-plex-sans', 'yauzl', 'yazl'];
const ALONE = ['electron'];
const SERIOUS = ['high', 'critical'];

// A package the code imports but this list lacks would go unchecked
const imported = new Set();
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(file);
    else if (/\.tsx?$/.test(entry.name)) {
      const code = fs.readFileSync(file, 'utf8');
      for (const [, from] of code.matchAll(
        /^(?:import|\} from|(?:import|export) .* from) ['"]([^'"]+)['"];$/gm,
      )) {
        if (from.startsWith('node:') || from.startsWith('.')) continue;
        imported.add(from.startsWith('@') ? from.split('/').slice(0, 2).join('/') : from.split('/')[0]);
      }
    }
  }
};
walk(path.join(root, 'src'));
walk(path.join(root, 'electron'));
const unlisted = [...imported].filter((name) => !SHIPPED.includes(name) && !ALONE.includes(name));
if (unlisted.length > 0) {
  console.log(`The app imports ${unlisted.join(', ')}: add it to SHIPPED in scripts/audit-shipped.mjs`);
  process.exit(1);
}

const { packages } = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
/** Where `name` is installed for a package at `from`, as Node looks for it */
const locate = (name, from) => {
  for (let at = from; ; at = at.slice(0, Math.max(0, at.lastIndexOf('/node_modules/')))) {
    const place = `${at ? `${at}/` : ''}node_modules/${name}`;
    if (packages[place]) return place;
    if (!at) return null;
  }
};
const shipped = new Set(ALONE.map((name) => locate(name, '')));
const add = (name, from) => {
  const place = locate(name, from);
  if (!place || shipped.has(place)) return;
  shipped.add(place);
  for (const dependency of Object.keys(packages[place].dependencies ?? {})) add(dependency, place);
};
for (const name of SHIPPED) add(name, '');

const audit = await new Promise((resolve) => {
  // It exits with an error when it finds anything at all, so what it prints counts instead
  exec('npm audit --json', { cwd: root, maxBuffer: 64 * 1024 * 1024 }, (_error, stdout) => {
    try {
      resolve(JSON.parse(stdout));
    } catch {
      resolve(null);
    }
  });
});
if (!audit?.vulnerabilities) {
  console.log('npm audit gave no answer, so nothing could be checked. Try again.');
  process.exit(1);
}

let serious = 0;
let minor = 0;
for (const { nodes, via } of Object.values(audit.vulnerabilities)) {
  if (!nodes.some((place) => shipped.has(place))) continue;
  // A string names another package this one uses, which is counted by itself
  for (const problem of via.filter((entry) => typeof entry === 'object')) {
    const stops = SERIOUS.includes(problem.severity);
    if (stops) serious += 1;
    else minor += 1;
    console.log(
      `${stops ? 'STOP' : 'note'}  ${problem.name} (${problem.severity}): ${problem.title}  ${problem.url}`,
    );
  }
}
const names = [...shipped].map(
  (place) => `${place.split('node_modules/').at(-1)} ${packages[place].version}`,
);
console.log(`\nChecked ${names.length} packages: ${names.sort().join(', ')}`);
console.log(
  serious > 0
    ? `${serious} serious problem${serious === 1 ? '' : 's'}: update before a release`
    : `No high or critical problems${minor > 0 ? `, ${minor} lesser` : ''}`,
);
process.exit(serious > 0 ? 1 : 0);
