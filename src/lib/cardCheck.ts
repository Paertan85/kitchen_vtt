// Checking the player screen's scale with a bank card: every one has the same
// size (ISO/IEC 7810 ID-1), so its outline on the screen, laid against a real
// card, shows whether an inch there is an inch.

/** A bank card in inches (85.60 × 53.98 mm), and the radius of its corners */
export const CARD = { width: 85.6 / 25.4, height: 53.98 / 25.4, corner: 3.18 / 25.4 };

/** Pixels to the inch a screen can sensibly have, from a projector's few to a phone's many */
export const isCardScale = (value: unknown): value is number =>
  typeof value === 'number' && value >= 5 && value <= 2000;

/** What the screen's diagonal and the grid's squares are given in: any unit, but the card needs to know. */
export type ScreenUnit = 'in' | 'cm';
export const PER_INCH: Record<ScreenUnit, number> = { in: 1, cm: 2.54 };

/** The unit a grid square size is most likely in: a 1-inch square is 2.5 in centimetres. */
export const likelyUnit = (gridSize: number): ScreenUnit => (gridSize >= 2 ? 'cm' : 'in');

/** Pixels to the inch on a screen `widthPx` pixels and `width` units wide. */
export const cardScale = (widthPx: number, width: number, unit: ScreenUnit) =>
  (widthPx / width) * PER_INCH[unit];
