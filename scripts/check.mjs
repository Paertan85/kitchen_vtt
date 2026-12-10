// npm run check: the quick checks side by side, then the app test alone.
//
// Typecheck, lint, the format check and the library test don't depend on
// each other, so they run at once; each one's output is kept and printed in
// order when it ends, so the logs don't interleave. The app test runs last,
// by itself, and only when they all pass: it builds the app into the folder
// the library test reads, and it drives windows that other work would slow.

import { spawn } from 'node:child_process';

const QUICK = ['typecheck', 'lint', 'format:check', 'test'];

/** Run `npm run <script>`; resolves with its exit code and, unless shown live, its output. */
function run(script, live = false) {
  return new Promise((resolve) => {
    // npm is a .cmd file on Windows, which only a shell can start
    const child = spawn('npm', ['run', script], { shell: true, stdio: live ? 'inherit' : 'pipe' });
    let output = '';
    if (!live) {
      child.stdout.on('data', (chunk) => (output += chunk));
      child.stderr.on('data', (chunk) => (output += chunk));
    }
    child.on('error', (err) => resolve({ code: 1, output: `${output}${err.message}\n` }));
    child.on('close', (code) => resolve({ code: code ?? 1, output }));
  });
}

const started = Date.now();
const seconds = () => `${((Date.now() - started) / 1000).toFixed(1)} s`;

const results = await Promise.all(QUICK.map((script) => run(script)));
let failed = [];
QUICK.forEach((script, index) => {
  const { code, output } = results[index];
  process.stdout.write(output);
  console.log(`\n${code === 0 ? 'ok' : 'FAILED'}: npm run ${script}\n`);
  if (code !== 0) failed.push(script);
});

if (failed.length === 0) {
  console.log(`Quick checks passed in ${seconds()}; now the app test\n`);
  const app = await run('test:app', true);
  if (app.code !== 0) failed = ['test:app'];
} else {
  console.log('The app test was not run.');
}

console.log(
  failed.length === 0
    ? `\nAll checks passed in ${seconds()}`
    : `\nFAILED: npm run ${failed.join(', npm run ')}`,
);
process.exit(failed.length === 0 ? 0 : 1);
