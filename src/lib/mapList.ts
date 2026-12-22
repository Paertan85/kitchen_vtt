// What the lists kept with a map have in common: its spell areas, fog rooms,
// markers, tokens and doors. No React and no Electron: both windows and the
// main process use it.

const ITEM_ID = /^[A-Za-z0-9_-]{1,32}$/;

/** Whether `value` can be the id of something on a map: unlike a library id (isLibraryId), it never names a folder. */
export const isItemId = (value: unknown): value is string => typeof value === 'string' && ITEM_ID.test(value);

/** A new id, starting with the letter of its kind. */
export const newItemId = (kind: string) =>
  `${kind}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/** A flat item: a field that held a list or an object would need a rule of its own in sameItems. */
type Flat<T> = { [K in keyof T]: string | number | boolean | undefined };

/** Whether two items have the same fields; one left out is the same as false or undefined. */
function sameItem<T extends Flat<T>>(a: T, b: T): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof T>;
  return [...keys].every((key) => (a[key] ?? false) === (b[key] ?? false));
}

/** Whether two lists hold the same items, field for field, in the same order (an edit that changed nothing). */
export const sameItems = <T extends Flat<T>>(a: readonly T[], b: readonly T[]): boolean =>
  a === b || (a.length === b.length && a.every((item, index) => sameItem(item, b[index])));
