// The check of the player screen's scale, both ends of it: 3 × 3 squares on the
// player screen, and the controls for them in Settings → Player screen.

import { useEffect, useRef, useState } from 'react';
import { CHECK_SQUARES } from '../lib/squareCheck';
import { Button, Slider } from '../ui/controls';

/** Player screen: 3 × 3 squares, each `size` pixels from line to line. */
export function CheckSquares({ size, isFullScreen }: { size: number; isFullScreen: boolean }) {
  return (
    <div
      aria-label="Square size check"
      className="absolute inset-0 z-40 flex flex-col items-center justify-center gap-6 overflow-hidden bg-black text-white"
    >
      <div
        data-squares=""
        className="grid shrink-0 border-t border-l border-white/80"
        style={{ gridTemplateColumns: `repeat(${CHECK_SQUARES}, ${size}px)`, gridAutoRows: size }}
      >
        {Array.from({ length: CHECK_SQUARES ** 2 }, (_, index) => (
          <span key={index} className="border-r border-b border-white/80" />
        ))}
      </div>
      <p className="px-4 text-center text-[max(13px,1.6vmin)] text-white/70">
        Each square should be as large as your miniatures’ squares
        {!isFullScreen && '. This window isn’t full screen, so the sizes are wrong: press F11 first'}
      </p>
    </div>
  );
}

/** How far the squares can be made smaller or larger than the diagonal typed gives (percent) */
const RANGE = 15;

interface SquareCheckControlsProps {
  /** The diagonal when the check started: the slider's middle */
  diagonal: number;
  /** A new diagonal, and whether the slider was let go */
  onDiagonal: (diagonal: number, done: boolean) => void;
  onDone: () => void;
}

/** Settings: makes the squares larger or smaller, which is the screen's diagonal corrected. */
export function SquareCheckControls({ diagonal, onDiagonal, onDone }: SquareCheckControlsProps) {
  const [percent, setPercent] = useState(100);
  // Closed while the slider is still held (Esc, or the screen went away), it is
  // never let go: what it last showed is saved then
  const unsaved = useRef<number | null>(null);
  const onDiagonalRef = useRef(onDiagonal);
  onDiagonalRef.current = onDiagonal;
  useEffect(
    () => () => {
      if (unsaved.current !== null) onDiagonalRef.current(unsaved.current, true);
    },
    [],
  );
  // Larger squares mean more pixels to the inch: a smaller screen than was typed
  const resize = (next: number, done: boolean) => {
    const clean = Math.round(Math.min(100 + RANGE, Math.max(100 - RANGE, next)) * 10) / 10;
    setPercent(clean);
    const corrected = Math.round((diagonal * 100 * 100) / clean) / 100;
    unsaved.current = done ? null : corrected;
    onDiagonal(corrected, done);
  };
  return (
    <div className="mt-2 rounded-sm border border-line bg-ground px-3 py-2.5 text-[13px] text-ink">
      <p>
        Hold a miniature’s base, a battle mat or a ruler against the squares on the player screen. Move the
        slider until they match: that corrects the diagonal.
      </p>
      <div className="mt-2.5 flex items-center gap-2">
        <Button square aria-label="Smaller squares" onClick={() => resize(percent - 0.2, true)}>
          −
        </Button>
        <Slider
          label="Size of the squares"
          value={percent}
          min={100 - RANGE}
          max={100 + RANGE}
          step={0.1}
          onChange={resize}
          className="min-w-0 flex-1"
        />
        <Button square aria-label="Larger squares" onClick={() => resize(percent + 0.2, true)}>
          +
        </Button>
      </div>
      <div className="mt-2.5 flex justify-end">
        <Button tone="active" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}
