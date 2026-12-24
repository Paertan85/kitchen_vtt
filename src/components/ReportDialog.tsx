// Menu → Report a problem…: shows exactly what a report holds before it is
// saved. The app sends nothing itself.

import { useEffect, useState } from 'react';
import type { ProblemReport } from '../types/map';
import { Dialog } from '../ui/Dialog';
import { Button } from '../ui/controls';

interface ReportDialogProps {
  make: () => Promise<ProblemReport | null>;
  save: () => void;
  openIssues: () => void;
  onClose: () => void;
}

const heading = 'mt-4 text-[14px] font-semibold text-ink';
const text =
  'mt-1.5 overflow-auto whitespace-pre-wrap rounded-sm border border-line bg-ground p-2 text-xs leading-relaxed text-ink select-text break-words';

export function ReportDialog({ make, save, openIssues, onClose }: ReportDialogProps) {
  const [report, setReport] = useState<ProblemReport | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let closed = false;
    void make()
      .catch(() => null)
      .then((made) => {
        if (closed) return;
        setReport(made);
        setFailed(!made);
      });
    return () => {
      closed = true;
    };
  }, [make]);

  return (
    <Dialog
      title="Report a problem"
      onClose={onClose}
      width="w-[44rem]"
      footer={
        <>
          <Button onClick={openIssues}>Open the issues page</Button>
          <Button tone="active" onClick={save} disabled={!report}>
            Save report…
          </Button>
        </>
      }
    >
      {/* The report is still being made as this opens, so the focus can't start on Save */}
      <div tabIndex={-1} data-autofocus className="outline-hidden">
        <p className="text-[13px] leading-relaxed text-muted">
          Save this as a zip file and attach it to an issue on GitHub, with what you did and what went wrong.
          Nothing is sent by itself, and nothing but what you see here is in it: no maps, and names of files,
          folders and your account are taken out.
        </p>
        {failed && <p className="mt-4 text-[13px] text-ink">Couldn’t put the report together.</p>}
        {report && (
          <>
            <h3 className={heading}>This computer</h3>
            <pre aria-label="This computer" className={text}>
              {report.about}
            </pre>
            <h3 className={heading}>What went wrong lately</h3>
            <pre aria-label="What went wrong lately" className={`${text} max-h-72`}>
              {report.log}
            </pre>
          </>
        )}
      </div>
    </Dialog>
  );
}
