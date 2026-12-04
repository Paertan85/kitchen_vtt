// The bar shown above the map while the DM measures the map's grid.
//
// By hand. Step 1: click one corner of a grid square. Step 2: click the
// opposite corner of the same square, or of a block of squares for better
// accuracy. The grid is then previewed over the map while the square count
// and feet are adjusted.
//
// From the image size: the grids of whole squares that fit the image both
// ways are stepped through (the arrow keys, or the bar's buttons) with the
// grid previewed over the map, until it lines up. A click on the map goes back
// to measuring by hand.

import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { MapGrid, Point } from '../types/map';
import type { GridFit } from '../lib/grid';
import { Button, inputClass } from '../ui/controls';
import { HelpButton } from './HelpButton';

export interface Calibration {
  /** Corners clicked so far (map natural pixels) */
  points: Point[];
  /** Squares between the two corners, as typed */
  squares: string;
  /** Feet per square, as typed */
  feet: string;
  /** The fit to the image size shown (an index into the map's fits), or null while measuring by hand */
  fit: number | null;
}

interface GridCalibrationBarProps {
  calibration: Calibration;
  preview: MapGrid | null;
  hasGrid: boolean;
  /** The grids of whole squares that fit the map, fewest squares first */
  fits: readonly GridFit[];
  onChange: (calibration: Calibration) => void;
  /** Show the fit with larger (-1) or smaller (1) squares; the first time, the likeliest one */
  onStepFit: (direction: 1 | -1) => void;
  onSave: () => void;
  onRemove: () => void;
  onCancel: () => void;
}

const sizeText = (cell: number) => `${Math.round(cell * 10) / 10} px`;

export function GridCalibrationBar({
  calibration,
  preview,
  hasGrid,
  fits,
  onChange,
  onStepFit,
  onSave,
  onRemove,
  onCancel,
}: GridCalibrationBarProps) {
  const step = calibration.points.length;
  const fit = calibration.fit === null ? null : (fits[calibration.fit] ?? null);
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Enter' && preview) onSave();
    if (event.key === 'Escape') onCancel();
  };

  const feetField = (
    <label className="flex items-center gap-2 text-muted">
      Feet per square
      <input
        type="number"
        min={1}
        step={1}
        value={calibration.feet}
        onChange={(event) => onChange({ ...calibration, feet: event.target.value })}
        onKeyDown={onKeyDown}
        className={`${inputClass} w-16`}
        aria-label="Feet per square"
      />
    </label>
  );

  return (
    <div
      role="region"
      aria-label="Measure the map grid"
      className="flex min-h-10 shrink-0 flex-wrap items-center gap-3 border-b border-accent/60 bg-panel px-3 py-1.5 text-[13px]"
    >
      <span className="h-2 w-2 rounded-full bg-accent" aria-hidden="true" />
      {fit ? (
        <>
          <span role="group" aria-label="Fit to the image size" className="flex items-center gap-1">
            <Button
              square
              tone="quiet"
              className="h-7"
              aria-label="Larger squares"
              title="Larger squares (←)"
              disabled={calibration.fit === 0}
              onClick={() => onStepFit(-1)}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <span className="min-w-36 text-center text-ink" aria-live="polite">
              {fit.across} × {fit.down} squares, {sizeText(fit.cell)}
            </span>
            <Button
              square
              tone="quiet"
              className="h-7"
              aria-label="Smaller squares"
              title="Smaller squares (→)"
              disabled={calibration.fit === fits.length - 1}
              onClick={() => onStepFit(1)}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </span>
          {feetField}
          <span className="flex-1 text-muted">
            {preview
              ? 'Step with ← → until the light blue grid lines up, or click the map to measure by hand.'
              : 'Enter a positive number of feet.'}
          </span>
        </>
      ) : step < 2 ? (
        <>
          <span className="flex-1 text-ink">
            {step === 0
              ? 'Click one corner of a grid square on the map, or fit the grid to the image size (← →).'
              : 'Now click the opposite corner of the same square, or of a block of squares for more accuracy.'}
          </span>
          <Button
            tone="default"
            className="h-7"
            onClick={() => onStepFit(1)}
            disabled={fits.length === 0}
            title={
              fits.length > 0
                ? 'Try the grids with a whole number of squares across and down the map, and step through them (← →) until one lines up'
                : 'No grid of whole squares fits this map’s size; measure it by clicking two corners'
            }
          >
            Fit to image size
          </Button>
        </>
      ) : (
        <>
          <label className="flex items-center gap-2 text-muted">
            Squares between the clicks
            <input
              type="number"
              min={1}
              step={1}
              value={calibration.squares}
              onChange={(event) => onChange({ ...calibration, squares: event.target.value })}
              onKeyDown={onKeyDown}
              className={`${inputClass} w-16`}
              aria-label="Squares between the clicks"
            />
          </label>
          {feetField}
          <span className="flex-1 text-muted">
            {preview
              ? `${preview.cell.toFixed(1)} px per square. Check the light blue grid; click again to start over.`
              : 'Enter positive numbers.'}
          </span>
        </>
      )}
      <HelpButton topic="grid" />
      {hasGrid && (
        <Button tone="quiet" className="h-7" onClick={onRemove}>
          Remove grid
        </Button>
      )}
      <Button tone="quiet" className="h-7" onClick={onCancel}>
        Cancel
      </Button>
      <Button tone="active" className="h-7" onClick={onSave} disabled={!preview}>
        Save grid
      </Button>
    </div>
  );
}
