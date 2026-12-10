// The bar shown above the map while the GM sets the map's grid, in one of
// three ways chosen at its left, and then moves it to line it up:
//
// Click corners. Step 1: click one corner of a grid square. Step 2: click the
// opposite corner of the same square, or of a block of squares for better
// accuracy. The grid is then previewed over the map while the square count
// and feet are adjusted.
//
// Fit to image size: the grids of whole squares that fit the image both ways
// are stepped through (the arrow keys, or the bar's buttons) with the grid
// previewed over the map, until it lines up. A click on the map goes back to
// clicking corners.
//
// Type size: the squares across the map, or the pixels per square, as a map's
// maker often gives them. The grid starts at the map's top-left corner; a
// click on the map lines it up on a corner of a square instead.
//
// Offset: the grid shown, or the map's own, is moved to line up with the
// map's squares: dragged on the map, nudged with the arrow keys, or moved by
// typing in map pixels, right and down as the GM sees the map.

import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { MapGrid, Point } from '../types/map';
import { typedCell, type GridFit, type TypedSize } from '../lib/grid';
import type { Size } from '../lib/geometry';
import { Button, ButtonGroup, inputClass } from '../ui/controls';
import { HelpButton } from './HelpButton';

export type GridMethod = 'corners' | 'fit' | 'size' | 'offset';

export interface Calibration {
  method: GridMethod;
  /**
   * Corners clicked so far (map natural pixels): the two corners when
   * clicking corners, the corner the grid lines up on with a typed size
   */
  points: Point[];
  /** Squares between the two corners, as typed */
  squares: string;
  /** Feet per square, as typed */
  feet: string;
  /** The fit to the image size shown, an index into the map's fits */
  fit: number;
  /** The square size, as typed */
  size: TypedSize;
  /** The grid being moved (map natural pixels), in Offset */
  moved: { cell: number; offsetX: number; offsetY: number } | null;
  /** The offset, as typed (right and down as the GM sees the map), or null for where the grid was moved */
  offset: { x: string; y: string } | null;
}

interface GridCalibrationBarProps {
  calibration: Calibration;
  preview: MapGrid | null;
  hasGrid: boolean;
  /** The grids of whole squares that fit the map, fewest squares first */
  fits: readonly GridFit[];
  /** The map's size as the GM sees it, turned with the map */
  mapSize: Size;
  /** Whether the map is turned a quarter, so the fits' across and down swap */
  turned: boolean;
  /** Where a grid line lies (0..cell, right and down as the GM sees the map) before an offset is typed; null until there is a grid */
  placedOffset: Point | null;
  /** Whether there is a grid to move: one shown, or the map's own */
  canOffset: boolean;
  onChange: (calibration: Calibration) => void;
  /** Change how the grid is set */
  onMethod: (method: GridMethod) => void;
  /** Show the fit with larger (-1) or smaller (1) squares; the first time, the likeliest one */
  onStepFit: (direction: 1 | -1) => void;
  onSave: () => void;
  onRemove: () => void;
  onCancel: () => void;
}

/** A number to a tenth, without a trailing .0 */
const tenths = (value: number) => String(Math.round(value * 10) / 10);
const sizeText = (cell: number) => `${tenths(cell)} px`;

const METHODS: { method: GridMethod; label: string; title: string }[] = [
  {
    method: 'corners',
    label: 'Click corners',
    title: 'Click two corners of a square, or of a block of squares, on the map',
  },
  {
    method: 'fit',
    label: 'Fit to image size',
    title:
      'Try the grids with a whole number of squares across and down the map, and step through them (← →) until one lines up',
  },
  {
    method: 'size',
    label: 'Type size',
    title: 'Type the squares across the map, or the pixels per square, as the map’s maker gives them',
  },
  {
    method: 'offset',
    label: 'Offset',
    title: 'Move the grid to line it up with the map’s squares: drag it on the map, or use the arrow keys',
  },
];

export function GridCalibrationBar({
  calibration,
  preview,
  hasGrid,
  fits,
  mapSize,
  turned,
  placedOffset,
  canOffset,
  onChange,
  onMethod,
  onStepFit,
  onSave,
  onRemove,
  onCancel,
}: GridCalibrationBarProps) {
  const { method } = calibration;
  const step = calibration.points.length;
  const fit = method === 'fit' ? (fits[calibration.fit] ?? null) : null;
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Enter' && preview) onSave();
    if (event.key === 'Escape') onCancel();
  };

  const numberField = (
    label: string,
    value: string,
    onValue: (value: string) => void,
    width = 'w-16',
    min = 1,
  ) => (
    <label className="flex items-center gap-2 text-muted">
      {label}
      <input
        type="number"
        min={min}
        step="any"
        value={value}
        onChange={(event) => onValue(event.target.value)}
        onKeyDown={onKeyDown}
        className={`${inputClass} ${width}`}
        aria-label={label}
      />
    </label>
  );
  const feetField = numberField('Feet per square', calibration.feet, (feet) =>
    onChange({ ...calibration, feet }),
  );

  // A typed size: the field not typed in shows what the other one gives
  const cell = typedCell(calibration.size, mapSize.w);
  const cellValid = Number.isFinite(cell) && cell > 0;
  const shown = (field: TypedSize['field']) =>
    calibration.size.field === field
      ? calibration.size.value
      : !cellValid
        ? ''
        : tenths(field === 'cell' ? cell : mapSize.w / cell);
  const typeSize = (field: TypedSize['field']) => (value: string) =>
    onChange({ ...calibration, size: { field, value } });

  // Offset: the fields show where the grid lies until one is typed in; ↑ and
  // ↓ in a field move it a pixel
  const offsetText = (axis: 'x' | 'y') =>
    calibration.offset ? calibration.offset[axis] : placedOffset ? tenths(placedOffset[axis]) : '';
  const typeOffset = (axis: 'x' | 'y') => (value: string) =>
    onChange({
      ...calibration,
      offset: { x: offsetText('x'), y: offsetText('y'), [axis]: value },
    });
  const offsetFields = placedOffset && (
    <span
      role="group"
      aria-label="Offset"
      className="flex items-center gap-2 text-muted"
      title="How far the grid is moved right (x) and down (y), in map pixels. ↑ and ↓ in a field move it a pixel."
    >
      Offset
      {(['x', 'y'] as const).map((axis) => (
        <label key={axis} className="flex items-center gap-1">
          {axis}
          <input
            type="number"
            step={1}
            value={offsetText(axis)}
            onChange={(event) => typeOffset(axis)(event.target.value)}
            onKeyDown={onKeyDown}
            className={`${inputClass} w-16`}
            aria-label={`Offset ${axis}`}
          />
        </label>
      ))}
    </span>
  );

  // Each way's controls, and the line beneath them saying what to do next
  let controls: React.ReactNode = null;
  let hint: string;
  if (method === 'fit' && fit) {
    const [across, down] = turned ? [fit.down, fit.across] : [fit.across, fit.down];
    controls = (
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
            {across} × {down} squares, {sizeText(fit.cell)}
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
      </>
    );
    hint = preview
      ? 'Step with ← → until the light blue grid lines up, or click the map to click corners instead.'
      : 'Enter a positive number of feet.';
  } else if (method === 'offset') {
    controls = (
      <>
        {offsetFields}
        {feetField}
      </>
    );
    hint = preview
      ? 'Drag the grid on the map, or press the arrow keys (Shift: 10 px), until it lines up.'
      : 'Enter a positive number of feet.';
  } else if (method === 'size') {
    controls = (
      <>
        {numberField('Squares across', shown('across'), typeSize('across'))}
        {numberField('Pixels per square', shown('cell'), typeSize('cell'), 'w-20', 2)}
        {feetField}
      </>
    );
    hint = preview
      ? `${tenths(mapSize.w / preview.cell)} × ${tenths(mapSize.h / preview.cell)} squares. ${
          step > 0
            ? 'Lined up on the corner you clicked; click again to move it.'
            : 'Click a corner of a square on the map to line the grid up with it.'
        }`
      : cellValid
        ? 'Enter a positive number of feet.'
        : 'Type the squares across the map, or the pixels per square.';
  } else if (step < 2) {
    hint =
      step === 0
        ? 'Click one corner of a grid square on the map.'
        : 'Now click the opposite corner of the same square, or of a block of squares for more accuracy.';
  } else {
    controls = (
      <>
        {numberField('Squares between the clicks', calibration.squares, (squares) =>
          onChange({ ...calibration, squares }),
        )}
        {feetField}
      </>
    );
    hint = preview
      ? `${preview.cell.toFixed(1)} px per square. Check the light blue grid; click again to start over.`
      : 'Enter positive numbers.';
  }
  // Until the corners are clicked, the hint is the only instruction
  const hintStrong = method === 'corners' && step < 2;

  // The hint has a line of its own, cut short where the bar is narrow, so the
  // bar keeps its height while the GM clicks corners and the map stays put
  return (
    <div
      role="region"
      aria-label="Set the map grid"
      className="shrink-0 border-b border-accent/60 bg-panel px-3 py-1.5 text-[13px]"
    >
      <div className="flex min-h-7 flex-wrap items-center gap-3">
        <span className="h-2 w-2 rounded-full bg-accent" aria-hidden="true" />
        <ButtonGroup label="How to set the grid">
          {METHODS.map((choice) => {
            const unavailable =
              choice.method === 'fit' && fits.length === 0
                ? 'No grid of whole squares fits this map’s size; click corners or type the size instead'
                : choice.method === 'offset' && !canOffset
                  ? 'Set the grid first, one of the other ways, then move it here'
                  : null;
            return (
              <Button
                key={choice.method}
                tone={method === choice.method ? 'on' : 'default'}
                className="h-7"
                aria-pressed={method === choice.method}
                disabled={!!unavailable}
                title={unavailable ?? choice.title}
                onClick={() => onMethod(choice.method)}
              >
                {choice.label}
              </Button>
            );
          })}
        </ButtonGroup>
        {controls}
        <span className="flex-1" aria-hidden="true" />
        <HelpButton topic="gridSetup" />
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
      <p
        className={`mt-1 truncate ${hintStrong ? 'text-ink' : 'text-muted'}`}
        title={hint}
        aria-live="polite"
      >
        {hint}
      </p>
    </div>
  );
}
