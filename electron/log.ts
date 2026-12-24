// A small log of what went wrong, for “Report a problem”. It is written only
// when something happens: an error, a crash, a screen that comes or goes.
//
//   <userData>/logs/kitchen-vtt.log       at most MAX_BYTES
//   <userData>/logs/kitchen-vtt.old.log   the one before it
//
// Names are taken out as a line is written (redact.ts), so the file itself
// never holds them. Written straight away and in one go, as the app may be
// about to end; a flood of errors is cut short so it can't slow the app down.

import { app, type WebContents } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { format } from 'node:util';
import { pathsIn, redact } from './redact';

const MAX_BYTES = 256 * 1024;
/** One entry, such as an error with its stack */
const MAX_ENTRY = 4000;
/** Entries written in one minute; the rest are only counted */
const MAX_PER_MINUTE = 60;

const LOG_DIR = () => path.join(app.getPath('userData'), 'logs');
const LOG_FILE = () => path.join(LOG_DIR(), 'kitchen-vtt.log');
const OLD_LOG_FILE = () => path.join(LOG_DIR(), 'kitchen-vtt.old.log');

function userName(): string {
  try {
    return os.userInfo().username;
  } catch {
    return '';
  }
}

export const withoutNames = (text: string, paths: readonly string[] = []) =>
  redact(text, { app: app.getAppPath(), data: app.getPath('userData'), user: userName() }, paths);

let started = false;
let last = { text: '', repeats: 0 };
let minute = { start: 0, entries: 0, dropped: 0 };

const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

function append(text: string) {
  try {
    fs.mkdirSync(LOG_DIR(), { recursive: true });
    const file = LOG_FILE();
    const size = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
    if (size > MAX_BYTES) fs.renameSync(file, OLD_LOG_FILE());
    fs.appendFileSync(file, text);
  } catch {
    // A log that can't be written is no reason to trouble the GM
  }
}

/** Write what happened to the log; `paths` are the files it is known to name. */
export function logEvent(message: string, paths: readonly string[] = []): void {
  const text = withoutNames(message, paths).slice(0, MAX_ENTRY).trimEnd();
  if (text === last.text) {
    last.repeats += 1;
    return;
  }
  const now = Date.now();
  if (now - minute.start > 60_000) {
    if (minute.dropped > 0) append(`${stamp()}  (${minute.dropped} more left out)\n`);
    minute = { start: now, entries: 0, dropped: 0 };
  }
  if (minute.entries >= MAX_PER_MINUTE) {
    minute.dropped += 1;
    return;
  }
  minute.entries += 1;
  let entry = '';
  if (!started) {
    started = true;
    entry += `\n── Kitchen VTT ${app.getVersion()}, ${process.platform} ${os.release()} ──\n`;
  }
  if (last.repeats > 0) entry += `${stamp()}  (the same ${last.repeats} more times)\n`;
  last = { text, repeats: 0 };
  append(`${entry}${stamp()}  ${text}\n`);
}

/** Keep the errors this process and its windows report. Called once, by the copy that runs. */
export function startLog(): void {
  const print = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    print(...args);
    logEvent(
      format(...args),
      args.flatMap((arg) => pathsIn(arg)),
    );
  };
  // Only listens: what the app then does about the error stays as it was
  process.on('uncaughtExceptionMonitor', (err) => logEvent(`Uncaught: ${err.stack ?? err}`, pathsIn(err)));
  app.on('child-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit') return;
    logEvent(`The ${details.name ?? details.type} process ended: ${details.reason} (${details.exitCode})`);
  });
}

/** Keep the errors a window's page writes to its console. */
export function logErrorsOf(name: string, contents: WebContents): void {
  contents.on('console-message', (event) => {
    if (event.level !== 'error') return;
    logEvent(`${name}: ${event.message} (${path.basename(event.sourceId)}:${event.lineNumber})`);
  });
}

/** The log as it stands, the older part first; empty when nothing has gone wrong. */
export function readLog(): string {
  const read = (file: string) => {
    try {
      return fs.readFileSync(file, 'utf8');
    } catch {
      return '';
    }
  };
  const repeats = last.repeats > 0 ? `(the last line ${last.repeats} more times)\n` : '';
  return (read(OLD_LOG_FILE()) + read(LOG_FILE()) + repeats).trim();
}
