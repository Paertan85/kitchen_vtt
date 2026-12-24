// Menu → Backups…: the dated backups of the library, and putting one back.

import { useEffect, useState } from 'react';
import type { BackupInfo } from '../types/map';
import { Dialog } from '../ui/Dialog';
import { Button } from '../ui/controls';

interface BackupsDialogProps {
  list: () => Promise<BackupInfo[]>;
  /** Asks first; the window reloads when it is done. Resolves to false when nothing was restored */
  restore: (backup: BackupInfo) => Promise<boolean>;
  onClose: () => void;
}

const when = (time: number) =>
  new Date(time).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' });
const count = (number: number, word: string) => `${number} ${word}${number === 1 ? '' : 's'}`;

export function BackupsDialog({ list, restore, onClose }: BackupsDialogProps) {
  const [backups, setBackups] = useState<BackupInfo[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [restoring, setRestoring] = useState(false);
  useEffect(() => {
    let closed = false;
    void list()
      .catch(() => null)
      .then((found) => {
        if (closed) return;
        setBackups(found);
        setFailed(!found);
      });
    return () => {
      closed = true;
    };
  }, [list]);

  const handleRestore = async (backup: BackupInfo) => {
    setRestoring(true);
    if (!(await restore(backup))) setRestoring(false);
  };

  return (
    <Dialog title="Backups" onClose={() => !restoring && onClose()} width="w-136">
      <p className="text-[13px] leading-relaxed text-muted">
        Each time Kitchen VTT starts, it keeps a copy of your list of maps and handouts, the settings, and
        each map’s fog, painted effects, walls and lights, if anything changed since the last. The maps
        themselves aren’t in it: to keep those too, use Export project.
      </p>
      {failed ? (
        <p className="mt-4 text-[13px] text-ink">
          Couldn’t read the backups. If another program (a virus scanner or backup) has them open, wait a
          moment and open this again.
        </p>
      ) : backups === null ? (
        <p className="mt-4 text-[13px] text-muted">Looking for backups…</p>
      ) : backups.length === 0 ? (
        <p className="mt-4 text-[13px] text-ink">
          There are no backups yet. The first is made the next time Kitchen VTT starts with something in the
          library.
        </p>
      ) : (
        <ul aria-label="Backups" className="mt-4 flex flex-col divide-y divide-line border-y border-line">
          {backups.map((backup) => (
            <li key={backup.madeAt} className="flex items-center justify-between gap-3 py-2 text-[13px]">
              <span>
                <span className="block text-ink">{when(backup.madeAt)}</span>
                <span className="text-xs text-muted">
                  {count(backup.maps, 'map')} and {count(backup.handouts, 'handout')}
                </span>
              </span>
              <Button disabled={restoring} onClick={() => void handleRestore(backup)}>
                Restore…
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
