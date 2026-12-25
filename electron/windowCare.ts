// A window whose page crashed or stopped answering. A crashed page is loaded
// again, up to a few times in a row (crashCount.ts). For one that hangs, the
// GM is asked, always on the GM's own screen: it may only be busy.

import { dialog, type BrowserWindow, type WebContents } from 'electron';
import { crashCount } from './crashCount';

export interface WindowCare {
  /** What the window is called in the question, and in the log */
  name: string;
  /** The window crashed: false when there is nothing to load again (it is closing) */
  crashed: () => boolean;
  /** It crashed too often to go on; call `again` for another try */
  giveUp: (again: () => void) => void;
  /** Where to ask about a window that hangs; null when that is not on the GM's screen */
  askOn: () => BrowserWindow | null;
}

/**
 * End a page that hangs. Linux can take minutes over one that crashes (seen on
 * Ubuntu, probably writing a dump of its memory), and says it is gone only
 * then; killed, it is gone at once.
 */
function endPage(page: WebContents) {
  const pid = page.getOSProcessId();
  // 0 is no page, and to kill() it means the app itself
  if (process.platform === 'linux' && pid > 0) process.kill(pid, 'SIGKILL');
  else page.forcefullyCrashRenderer();
}

export function careFor(window: BrowserWindow, care: WindowCare): void {
  const crashes = crashCount();
  let question: AbortController | null = null;
  const answered = () => {
    question?.abort();
    question = null;
  };

  const loadAgain = (delay: number) => {
    setTimeout(() => {
      // Unless it was closed, or the GM reloaded it, in the meantime
      if (!window.isDestroyed() && window.webContents.isCrashed()) window.webContents.reload();
    }, delay);
  };

  window.webContents.on('render-process-gone', (_event, details) => {
    answered();
    if (details.reason === 'clean-exit') return;
    console.error(`The ${care.name} crashed: ${details.reason} (${details.exitCode})`);
    if (!care.crashed()) return;
    const delay = crashes.crashed();
    if (delay !== null) loadAgain(delay);
    else {
      console.error(`The ${care.name} keeps crashing; it isn’t loaded again.`);
      care.giveUp(() => {
        crashes.reset();
        loadAgain(0);
      });
    }
  });

  window.on('unresponsive', () => {
    // Stopped by the developer tools, it only looks as if it hangs
    if (question || window.webContents.isDevToolsOpened()) return;
    console.error(`The ${care.name} isn’t answering.`);
    const asked = care.askOn();
    if (!asked) return;
    const asking = new AbortController();
    question = asking;
    void dialog
      .showMessageBox(asked, {
        type: 'warning',
        title: 'Kitchen VTT',
        message: `The ${care.name} isn’t answering`,
        detail:
          'It may only be busy, with a very large map for instance. Loading it again keeps your library.',
        buttons: ['Wait', 'Load it again'],
        defaultId: 0,
        cancelId: 0,
        signal: asking.signal,
      })
      .then(({ response }) => {
        if (asking.signal.aborted) return;
        question = null;
        // A page that hangs can't be asked to reload; its crash loads it again
        if (response === 1 && !window.isDestroyed()) endPage(window.webContents);
      });
  });
  window.on('responsive', answered);
  window.on('closed', answered);
}
