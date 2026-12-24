// Which dated backups are kept. No files here, so tests can run it;
// backups.ts makes, lists and deletes them.

/** However close together, the newest few are kept: several starts in one evening */
const KEEP_LAST = 10;
/** Besides those, the newest of each of this many days, and of each of this many weeks */
const KEEP_DAYS = 14;
const KEEP_WEEKS = 12;

/** The local day `days` before the one `time` is in, as its midnight. */
function dayStart(time: number, days = 0): number {
  const date = new Date(time);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - days).getTime();
}
/** The Monday of the week `time` is in, `weeks` weeks earlier. */
const weekStart = (time: number, weeks = 0) =>
  dayStart(time, ((new Date(time).getDay() + 6) % 7) + weeks * 7);

/**
 * The backups to keep, of those made at `times`: the last KEEP_LAST, one a day
 * for KEEP_DAYS days and one a week for KEEP_WEEKS weeks, counted back from `now`.
 */
export function keptBackups(times: readonly number[], now: number): Set<number> {
  const newestFirst = [...times].sort((a, b) => b - a);
  const kept = new Set(newestFirst.slice(0, KEEP_LAST));
  const keepOnePer = (startOf: (time: number) => number, oldest: number) => {
    const seen = new Set<number>();
    for (const time of newestFirst) {
      const start = startOf(time);
      if (start < oldest || seen.has(start)) continue;
      seen.add(start);
      kept.add(time);
    }
  };
  keepOnePer((time) => dayStart(time), dayStart(now, KEEP_DAYS - 1));
  keepOnePer((time) => weekStart(time), weekStart(now, KEEP_WEEKS - 1));
  return kept;
}
