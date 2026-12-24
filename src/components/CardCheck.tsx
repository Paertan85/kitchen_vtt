// The bank-card check, both ends of it: the outline on the player screen, and
// the controls for it in Settings → Player screen.

import { useState } from 'react';
import { CARD, type ScreenUnit } from '../lib/cardCheck';
import { Button, ButtonGroup, Slider } from '../ui/controls';

/** The most 1-inch squares drawn in the row under the card */
const MAX_SQUARES = 12;

/** Player screen: a card's outline and a row of 1-inch squares, at `scale` pixels to the inch. */
export function CardOutline({ scale, isFullScreen }: { scale: number; isFullScreen: boolean }) {
  const squares = Math.min(MAX_SQUARES, Math.max(1, Math.floor((window.innerWidth * 0.9) / scale)));
  return (
    <div
      aria-label="Bank card check"
      className="absolute inset-0 z-40 flex flex-col items-center justify-center gap-6 overflow-hidden bg-black text-white"
    >
      {/* The outline is inside the size (border-box), so a card laid on it covers it exactly */}
      <div
        data-card=""
        className="flex shrink-0 items-center justify-center border border-white text-center text-[max(13px,1.6vmin)] text-white/70"
        style={{ width: CARD.width * scale, height: CARD.height * scale, borderRadius: CARD.corner * scale }}
      >
        Lay a bank card here
      </div>
      <div data-inches="" className="flex shrink-0 border-l border-white/80">
        {Array.from({ length: squares }, (_, index) => (
          <span
            key={index}
            className="shrink-0 border-y border-r border-white/80"
            style={{ width: scale, height: scale }}
          />
        ))}
      </div>
      <p className="px-4 text-center text-[max(13px,1.6vmin)] text-white/70">
        Each square is one inch (2.54 cm)
        {!isFullScreen && '. This window isn’t full screen, so the sizes are wrong: press F11 first'}
      </p>
    </div>
  );
}

/** How far the outline can be made smaller or larger than the diagonal typed gives (percent) */
const RANGE = 15;

interface CardCheckControlsProps {
  /** The diagonal when the check started: the slider's middle */
  diagonal: number;
  unit: ScreenUnit;
  onUnit: (unit: ScreenUnit) => void;
  /** A new diagonal, and whether the slider was let go */
  onDiagonal: (diagonal: number, done: boolean) => void;
  onDone: () => void;
}

/** Settings: makes the outline larger or smaller, which is the screen's diagonal corrected. */
export function CardCheckControls({ diagonal, unit, onUnit, onDiagonal, onDone }: CardCheckControlsProps) {
  const [percent, setPercent] = useState(100);
  // A larger outline means more pixels to the inch: a smaller screen than was typed
  const resize = (next: number, done: boolean) => {
    const clean = Math.round(Math.min(100 + RANGE, Math.max(100 - RANGE, next)) * 10) / 10;
    setPercent(clean);
    onDiagonal(Math.round((diagonal * 100 * 100) / clean) / 100, done);
  };
  return (
    <div className="mt-2 rounded-sm border border-line bg-ground px-3 py-2.5 text-[13px] text-ink">
      <p>
        Lay a bank card on the player screen, over the outline. Move the slider until the outline is as large
        as the card: that corrects the diagonal.
      </p>
      <div className="mt-2.5 flex items-center gap-2">
        <Button square aria-label="Smaller outline" onClick={() => resize(percent - 0.2, true)}>
          −
        </Button>
        <Slider
          label="Outline size"
          value={percent}
          min={100 - RANGE}
          max={100 + RANGE}
          step={0.1}
          onChange={resize}
          className="min-w-0 flex-1"
        />
        <Button square aria-label="Larger outline" onClick={() => resize(percent + 0.2, true)}>
          +
        </Button>
      </div>
      <div className="mt-2.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          The diagonal is in
          <ButtonGroup label="The diagonal is in">
            {(['in', 'cm'] as const).map((choice) => (
              <Button
                key={choice}
                tone={unit === choice ? 'on' : 'default'}
                aria-pressed={unit === choice}
                onClick={() => onUnit(choice)}
              >
                {choice === 'in' ? 'inches' : 'cm'}
              </Button>
            ))}
          </ButtonGroup>
        </div>
        <Button tone="active" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}
