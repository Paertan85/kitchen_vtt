// Checking the player screen's scale: 3 × 3 squares of the size miniatures
// use, to hold a miniature, a battle mat or a ruler against.

/** Squares along each side of the block */
export const CHECK_SQUARES = 3;

/** Pixels a square on the player screen can sensibly be, from a projector's few to a phone's many */
export const isSquareScale = (value: unknown): value is number =>
  typeof value === 'number' && value >= 5 && value <= 2000;
