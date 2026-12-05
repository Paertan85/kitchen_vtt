// The ? for a bar or panel: a popover saying what it is for, each of its
// controls, and the mouse and keys that go with them (lib/help.ts). Static
// text, rendered only while open. It follows its topic while open, so changing
// tool with a key shows the new tool's help.
//
// A quiet square button at the end of a bar, or, with `trigger`, a button of
// the caller's (the tool rail's), with the popover beside it.

import React, { memo, useCallback, useRef, useState } from 'react';
import { CircleHelp } from 'lucide-react';
import { Button } from '../ui/controls';
import { Popover } from '../ui/Popover';
import { HELP_TOPICS, type HelpTopicId } from '../lib/help';
import { keyLabel } from '../lib/platform';

interface HelpTriggerProps {
  ref: React.Ref<HTMLButtonElement>;
  onClick: () => void;
  'aria-label': string;
  'aria-haspopup': 'dialog';
  'aria-expanded': boolean;
  title: string;
}

export const HelpButton = memo(function HelpButton({
  topic,
  trigger,
}: {
  topic: HelpTopicId;
  /** Renders the button instead, with the popover beside it; spread the props onto a button */
  trigger?: (props: HelpTriggerProps) => React.ReactNode;
}) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const { title, intro, items } = HELP_TOPICS[topic];
  const triggerProps: HelpTriggerProps = {
    ref: anchorRef,
    onClick: () => setOpen((shown) => !shown),
    'aria-label': `Help: ${keyLabel(title)}`,
    'aria-haspopup': 'dialog',
    'aria-expanded': open,
    title: `Help: ${keyLabel(title)}`,
  };
  return (
    <>
      {trigger ? (
        trigger(triggerProps)
      ) : (
        <Button {...triggerProps} square tone="quiet">
          <CircleHelp className="h-4 w-4" />
        </Button>
      )}
      <Popover
        open={open}
        onClose={close}
        anchorRef={anchorRef}
        label={`Help: ${keyLabel(title)}`}
        wide
        beside={!!trigger}
      >
        <h3 className="text-[14px] font-semibold">{keyLabel(title)}</h3>
        <p className="mt-1 text-muted">{keyLabel(intro)}</p>
        <dl className="mt-2 flex flex-col gap-1.5">
          {items.map(([name, text]) => (
            <div key={name}>
              <dt className="inline font-medium">{keyLabel(name)}: </dt>
              <dd className="inline text-muted">{keyLabel(text)}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 border-t border-line pt-2 text-xs text-muted">
          Press ? for all keyboard shortcuts. Menu (☰) → Welcome… shows how to get started.
        </p>
      </Popover>
    </>
  );
});
