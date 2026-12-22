// npm test: the checks of src/lib and the library test side by side, once
// `npm run test:build` has bundled what they test. Both always run, and either
// one failing fails the run.

import { spawn } from 'node:child_process';
import electron from 'electron'; // outside Electron, the path of its program

/** Run a script; resolves with its exit code and its output. */
const run = (program, script) =>
  new Promise((resolve) => {
    const child = spawn(program, [script], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('error', (err) => resolve({ code: 1, output: `${output}${err.message}\n` }));
    child.on('close', (code) => resolve({ code: code ?? 1, output }));
  });

const runs = [
  ['scripts/test-lib.mjs', run(process.execPath, 'scripts/test-lib.mjs')],
  ['scripts/test-library.mjs', run(electron, 'scripts/test-library.mjs')],
];
let failed = false;
for (const [script, done] of runs) {
  const { code, output } = await done;
  console.log(`\n── ${script}\n`);
  process.stdout.write(output);
  if (code !== 0) {
    failed = true;
    console.log(`\nFAILED: ${script}`);
  }
}
process.exit(failed ? 1 : 0);
