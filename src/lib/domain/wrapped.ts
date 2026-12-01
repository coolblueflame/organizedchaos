/**
 * Year-end Wrapped (2026-07-31, from the approved idea shortlist): the whole
 * app-year in superlatives. Days belong to the year their APP-day falls in
 * (rollover-aware, like every other time bucket here), so a 1am January 1st
 * finish still counts toward the year being toasted.
 *
 * Pure task-derived facts only. The delight half of a Wrapped — streak
 * record, discoveries, trivia score — lives in the engine's synced progress
 * and is read directly by the view, not funneled through here.
 */
import { appDayKey } from './time';
import { headlineWins, nameKey } from './headliners';
import type { List, Task } from './types';

export interface YearWrapped {
  year: number;
  completions: number;
  /** Tasks created during the year — the other side of the ledger. */
  created: number;
  /** Completions per calendar month of the app-year, Jan..Dec. */
  byMonth: number[];
  busiestDay: { key: string; count: number } | null;
  busiestMonth: { month: number; count: number } | null;
  /** Distinct app-days with at least one completion. */
  activeDays: number;
  trackedMs: number;
  /**
   * Up to four lists where the year's work happened, busiest first, each with
   * up to three headline completions from it (see headlineWins): one per
   * name, things done once ahead of repeats.
   */
  headliners: Array<{ title: string; count: number; wins: Task[] }>;
  /** The year's most patient victory: completed this year, created longest ago. */
  longestHaul: { task: Task; waitDays: number } | null;
  /** Up to three names finished the most times, each at least three times. */
  onRepeat: Array<{ name: string; count: number }>;
  /**
   * Up to six words shared by the most one-off completions (names finished
   * exactly once this year), filler words left out. Each task counts a word
   * once; a word needs at least two tasks.
   */
  words: Array<{ word: string; count: number }>;
  /** The weekday (0 = Sunday) of the most completions, by app-day. */
  busiestWeekday: { day: number; count: number } | null;
  /** The clock hour (0-23) the most completions landed in. */
  powerHour: { hour: number; count: number } | null;
  /**
   * The year's first one-off completion (a name finished once this year), or
   * its first completion of all when every name repeated: a daily habit is
   * a poor "where it started".
   */
  firstWin: Task | null;
}

/**
 * Words too common in task names to say anything about a year. Kept short on
 * purpose: verbs like "fix" or "call" are exactly the trends worth showing.
 */
const FILLER = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'to', 'for', 'of', 'in', 'on', 'at', 'by', 'with',
  'from', 'into', 'onto', 'up', 'out', 'off', 'about', 'over', 'as', 'is', 'be', 'it', 'its',
  'this', 'that', 'these', 'those', 'my', 'me', 'i', 'our', 'we', 'you', 'your', 'some',
  'all', 'any', 'more', 'get', 'do', 'go', 'via', 'vs', 'etc', 'not', 'no', 'so', 'if',
  'new', 'old', 'one', 'thing', 'things', 'stuff',
]);

/**
 * The words of a task name worth counting: lower case, letters and digits
 * only (apostrophes dropped so "mom's" is "moms"), at least three characters,
 * not filler and not a bare number.
 */
export function nameWords(name: string): string[] {
  return name.toLowerCase().replace(/['’]/g, '').split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3 && !FILLER.has(w) && !/^\d+$/.test(w));
}

export function yearWrapped(
  tasks: Task[], lists: List[], now: Date, rolloverHour: number,
): YearWrapped {
  const year = Number(appDayKey(now, rolloverHour).slice(0, 4));
  const prefix = `${year}-`;

  const byMonth = new Array<number>(12).fill(0);
  const byDay = new Map<string, number>();
  const byList = new Map<string, Task[]>();
  const byWeekday = new Array<number>(7).fill(0);
  const byHour = new Array<number>(24).fill(0);
  const winsPool: Task[] = [];
  let created = 0;
  let trackedMs = 0;
  let longestHaul: YearWrapped['longestHaul'] = null;

  for (const t of tasks) {
    if (t.deleted) continue;
    if (t.createdAt && appDayKey(new Date(t.createdAt), rolloverHour).startsWith(prefix)) {
      created += 1;
    }
    if (t.completedAt === undefined) continue;
    const key = appDayKey(new Date(t.completedAt), rolloverHour);
    if (!key.startsWith(prefix)) continue;

    winsPool.push(t);
    byMonth[Number(key.slice(5, 7)) - 1]! += 1;
    byDay.set(key, (byDay.get(key) ?? 0) + 1);
    const inList = byList.get(t.listId);
    if (inList) inList.push(t);
    else byList.set(t.listId, [t]);
    // The app-day's weekday, so a 1am finish counts toward the evening before.
    byWeekday[new Date(`${key}T12:00:00`).getDay()]! += 1;
    byHour[new Date(t.completedAt).getHours()]! += 1;
    if (t.activeMs) trackedMs += t.activeMs;

    if (t.createdAt) {
      const waitDays = Math.floor((t.completedAt - t.createdAt) / 86_400_000);
      if (waitDays > (longestHaul?.waitDays ?? -1)) longestHaul = { task: t, waitDays };
    }
  }

  let busiestDay: YearWrapped['busiestDay'] = null;
  for (const [key, count] of byDay) {
    if (count > (busiestDay?.count ?? 0)) busiestDay = { key, count };
  }
  let busiestMonth: YearWrapped['busiestMonth'] = null;
  for (let m = 0; m < 12; m += 1) {
    if (byMonth[m]! > (busiestMonth?.count ?? 0)) busiestMonth = { month: m, count: byMonth[m]! };
  }

  const titles = new Map(lists.map((l) => [l.id, l.title]));
  const headliners = [...byList.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, 4)
    .map(([listId, done]) => ({
      title: titles.get(listId) ?? 'a lost list',
      count: done.length,
      wins: headlineWins(done, 3, true),
    }));

  // Names counted across the whole year, so a habit split over two lists is one habit.
  const byName = new Map<string, Task[]>();
  for (const t of winsPool) {
    const k = nameKey(t.name);
    if (!k) continue;
    const same = byName.get(k);
    if (same) same.push(t);
    else byName.set(k, [t]);
  }
  const onRepeat = [...byName.values()]
    .filter((done) => done.length >= 3)
    .sort((a, b) => b.length - a.length)
    .slice(0, 3)
    .map((done) => ({
      // Shown as most recently written, in case the spelling changed over the year.
      name: done.reduce((a, b) => (b.completedAt! > a.completedAt! ? b : a)).name.trim(),
      count: done.length,
    }));

  const wordCounts = new Map<string, number>();
  for (const done of byName.values()) {
    if (done.length !== 1) continue;
    for (const w of new Set(nameWords(done[0]!.name))) wordCounts.set(w, (wordCounts.get(w) ?? 0) + 1);
  }
  const words = [...wordCounts.entries()]
    .filter(([, count]) => count >= 2)
    // Ties broken alphabetically, so the same library always reads the same.
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 6)
    .map(([word, count]) => ({ word, count }));

  const peak = (counts: number[]) => {
    let best: { at: number; count: number } | null = null;
    counts.forEach((count, at) => { if (count > (best?.count ?? 0)) best = { at, count }; });
    return best as { at: number; count: number } | null;
  };
  const weekdayPeak = peak(byWeekday);
  const hourPeak = peak(byHour);

  const earliest = (pool: Task[]) => pool.reduce<Task | null>(
    (first, t) => (!first || t.completedAt! < first.completedAt! ? t : first), null);
  const oneOffs = [...byName.values()].filter((done) => done.length === 1).map((done) => done[0]!);
  const firstWin = earliest(oneOffs) ?? earliest(winsPool);

  return {
    year,
    completions: winsPool.length,
    created,
    byMonth,
    busiestDay,
    busiestMonth,
    activeDays: byDay.size,
    trackedMs,
    headliners,
    longestHaul,
    onRepeat,
    words,
    busiestWeekday: weekdayPeak && { day: weekdayPeak.at, count: weekdayPeak.count },
    powerHour: hourPeak && { hour: hourPeak.at, count: hourPeak.count },
    firstWin,
  };
}

/**
 * The reveal gate: Wrapped opens December 1st (by app-day, naturally) and
 * stays open through the year's end. Before that the screen is a teaser —
 * anticipation is most of a Wrapped's charm.
 */
export function wrappedIsOpen(now: Date, rolloverHour: number): boolean {
  return appDayKey(now, rolloverHour).slice(5, 7) === '12';
}

/** Days until the December 1st reveal, by app-day; 0 when already open. */
export function daysUntilWrapped(now: Date, rolloverHour: number): number {
  if (wrappedIsOpen(now, rolloverHour)) return 0;
  const todayKey = appDayKey(now, rolloverHour);
  const [y, m, d] = todayKey.split('-').map(Number);
  const today = new Date(y!, m! - 1, d!);
  const reveal = new Date(y!, 11, 1);
  return Math.round((reveal.getTime() - today.getTime()) / 86_400_000);
}
