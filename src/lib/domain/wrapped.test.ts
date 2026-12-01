import { describe, expect, it } from 'vitest';
import type { List, Priority, Task } from './types';
import { daysUntilWrapped, wrappedIsOpen, yearWrapped } from './wrapped';

const NOW = new Date('2026-12-15T12:00:00');
const at = (iso: string) => new Date(iso).getTime();

let n = 0;
const done = (over: Partial<Task> & { completedAt: number }): Task => ({
  id: `t${n++}`, listId: 'L1', name: `win-${n}`, notes: '', tagIds: [],
  priority: 'medium' as Priority, inProgress: false,
  createdAt: at('2026-01-05T10:00:00'), updatedAt: 0, deleted: false, ...over,
});
const list = (id: string, title: string): List => ({
  id, title, sortMode: 'priority', createdAt: 0, updatedAt: 0, deleted: false,
});

describe('yearWrapped', () => {
  it('buckets the app-year by month and finds the busiest day and month', () => {
    const r = yearWrapped([
      done({ completedAt: at('2026-03-10T10:00:00') }),
      done({ completedAt: at('2026-03-10T18:00:00') }),
      done({ completedAt: at('2026-03-12T10:00:00') }),
      done({ completedAt: at('2026-07-01T10:00:00') }),
      done({ completedAt: at('2025-12-30T10:00:00') }), // last year — out
    ], [], NOW, 4);
    expect(r.year).toBe(2026);
    expect(r.completions).toBe(4);
    expect(r.byMonth[2]).toBe(3); // March
    expect(r.byMonth[6]).toBe(1); // July
    expect(r.busiestDay).toEqual({ key: '2026-03-10', count: 2 });
    expect(r.busiestMonth).toEqual({ month: 2, count: 3 });
    expect(r.activeDays).toBe(3);
  });

  it('respects the rollover at the year boundary: 2am Jan 1 is still last year', () => {
    const r = yearWrapped(
      [done({ completedAt: at('2026-01-01T02:00:00'), createdAt: 0 })], [], NOW, 4);
    expect(r.completions).toBe(0);
  });

  it('counts creations, tracked time, and ranks the top lists by completions', () => {
    const lists = [list('L1', 'Work'), list('L2', 'Home')];
    const r = yearWrapped([
      done({ completedAt: at('2026-02-01T10:00:00'), listId: 'L1', activeMs: 3_600_000 }),
      done({ completedAt: at('2026-02-02T10:00:00'), listId: 'L2' }),
      done({ completedAt: at('2026-02-03T10:00:00'), listId: 'L2', activeMs: 1_800_000 }),
    ], lists, NOW, 4);
    expect(r.created).toBe(3); // all created 2026-01-05
    expect(r.trackedMs).toBe(5_400_000);
    expect(r.headliners.map(({ title, count }) => ({ title, count }))).toEqual([
      { title: 'Home', count: 2 },
      { title: 'Work', count: 1 },
    ]);
  });

  it('crowns the longest haul: completed this year, created longest ago', () => {
    const r = yearWrapped([
      done({ completedAt: at('2026-06-01T10:00:00'), createdAt: at('2024-06-01T10:00:00'), name: 'the ancient one' }),
      done({ completedAt: at('2026-06-02T10:00:00'), createdAt: at('2026-05-30T10:00:00') }),
    ], [], NOW, 4);
    expect(r.longestHaul!.task.name).toBe('the ancient one');
    expect(r.longestHaul!.waitDays).toBe(730);
  });

  it('an empty year reports honest zeroes', () => {
    const r = yearWrapped([], [], NOW, 4);
    expect(r.completions).toBe(0);
    expect(r.busiestDay).toBeNull();
    expect(r.busiestMonth).toBeNull();
    expect(r.longestHaul).toBeNull();
    expect(r.headliners).toEqual([]);
    expect(r.onRepeat).toEqual([]);
    expect(r.words).toEqual([]);
    expect(r.busiestWeekday).toBeNull();
    expect(r.powerHour).toBeNull();
    expect(r.firstWin).toBeNull();
  });

  it('headlines each busy list with different things, one-offs ahead of repeats (2026-12-01 ask)', () => {
    const lists = [list('L1', 'Home'), list('L2', 'Hobbies')];
    const water = [1, 2, 3, 4, 5].map((d) => done({
      completedAt: at(`2026-03-0${d}T10:00:00`), listId: 'L1', priority: 'max', name: 'Drink water' }));
    const r = yearWrapped([
      ...water,
      done({ completedAt: at('2026-02-01T10:00:00'), listId: 'L1', name: 'fixed the sink', priority: 'low' }),
      done({ completedAt: at('2026-02-02T10:00:00'), listId: 'L1', name: 'repainted the door', priority: 'high' }),
      done({ completedAt: at('2026-02-03T10:00:00'), listId: 'L2', name: 'learned a song' }),
    ], lists, NOW, 4);
    expect(r.headliners.map((h) => h.title)).toEqual(['Home', 'Hobbies']);
    expect(r.headliners[0]!.count).toBe(7);
    expect(r.headliners[0]!.wins.map((t) => t.name), 'one-offs by priority, then the habit once')
      .toEqual(['repainted the door', 'fixed the sink', 'Drink water']);
    expect(r.headliners[1]!.wins.map((t) => t.name)).toEqual(['learned a song']);
  });

  it('shows at most four lists of at most three headlines each', () => {
    const lists = ['A', 'B', 'C', 'D', 'E'].map((id) => list(id, `list ${id}`));
    const tasks = lists.flatMap((l, i) => Array.from({ length: 6 - i }, (_, k) =>
      done({ completedAt: at('2026-04-01T10:00:00') + k, listId: l.id, name: `${l.id} thing ${k}` })));
    const r = yearWrapped(tasks, lists, NOW, 4);
    expect(r.headliners.map((h) => h.title)).toEqual(['list A', 'list B', 'list C', 'list D']);
    expect(r.headliners.every((h) => h.wins.length === 3)).toBe(true);
  });

  it('puts the habits on repeat, matching names loosely and across lists', () => {
    const r = yearWrapped([
      ...[1, 2, 3].map((d) => done({ completedAt: at(`2026-05-0${d}T10:00:00`), listId: 'L1', name: 'walk the dog' })),
      done({ completedAt: at('2026-05-09T10:00:00'), listId: 'L2', name: '  Walk  the dog ' }),
      ...[1, 2].map((d) => done({ completedAt: at(`2026-05-1${d}T10:00:00`), name: 'only twice' })),
    ], [], NOW, 4);
    expect(r.onRepeat).toEqual([{ name: 'Walk  the dog', count: 4 }]);
  });

  it('finds the words shared by one-off tasks, filler and repeats left out', () => {
    const r = yearWrapped([
      done({ completedAt: at('2026-06-01T10:00:00'), name: 'Fix the guitar amp' }),
      done({ completedAt: at('2026-06-02T10:00:00'), name: 'restring guitar' }),
      done({ completedAt: at('2026-06-03T10:00:00'), name: 'fix bike chain' }),
      done({ completedAt: at('2026-06-04T10:00:00'), name: 'Guitar: learn a new song' }),
      // A repeated name is a habit, not a trend: its words stay out.
      ...[1, 2, 3].map((d) => done({ completedAt: at(`2026-06-1${d}T10:00:00`), name: 'practice guitar' })),
      // "the", "for" and "new" are filler; "2026" is a bare number.
      done({ completedAt: at('2026-06-05T10:00:00'), name: 'the plan for 2026' }),
      done({ completedAt: at('2026-06-06T10:00:00'), name: 'the new list for 2026' }),
      done({ completedAt: at('2026-06-07T10:00:00'), name: 'new shoes' }),
    ], [], NOW, 4);
    expect(r.words).toEqual([{ word: 'guitar', count: 3 }, { word: 'fix', count: 2 }]);
  });

  it('finds the busiest weekday by app-day and the power hour', () => {
    const r = yearWrapped([
      // Two on Tuesday 2026-03-03 (one at 1am Wednesday, still Tuesday's app-day).
      done({ completedAt: at('2026-03-03T21:00:00') }),
      done({ completedAt: at('2026-03-04T01:00:00') }),
      done({ completedAt: at('2026-03-06T21:30:00') }), // a Friday
    ], [], NOW, 4);
    expect(r.busiestWeekday).toEqual({ day: 2, count: 2 });
    expect(r.powerHour).toEqual({ hour: 21, count: 2 });
  });

  it('remembers the year\'s first one-off finish, skipping habits', () => {
    const r = yearWrapped([
      done({ completedAt: at('2026-02-01T10:00:00'), name: 'second' }),
      done({ completedAt: at('2026-01-03T10:00:00'), name: 'opening act' }),
      done({ completedAt: at('2025-12-31T10:00:00'), name: 'last year' }),
      done({ completedAt: at('2026-01-01T10:00:00'), name: 'vitamins' }),
      done({ completedAt: at('2026-01-02T10:00:00'), name: 'vitamins' }),
    ], [], NOW, 4);
    expect(r.firstWin!.name).toBe('opening act');
  });

  it('falls back to the first finish of all when everything repeated', () => {
    const r = yearWrapped([
      done({ completedAt: at('2026-01-02T10:00:00'), name: 'vitamins' }),
      done({ completedAt: at('2026-01-01T10:00:00'), name: 'vitamins' }),
    ], [], NOW, 4);
    expect(r.firstWin!.completedAt).toBe(at('2026-01-01T10:00:00'));
  });
});

describe('the reveal gate', () => {
  it('opens for December app-days and no sooner', () => {
    expect(wrappedIsOpen(new Date('2026-11-30T12:00:00'), 4)).toBe(false);
    expect(wrappedIsOpen(new Date('2026-12-01T12:00:00'), 4)).toBe(true);
    // 2am Dec 1 is app-day Nov 30 — the door opens at 4am, like every day here.
    expect(wrappedIsOpen(new Date('2026-12-01T02:00:00'), 4)).toBe(false);
    expect(wrappedIsOpen(NOW, 4)).toBe(true);
  });

  it('counts down by app-days and reads 0 once open', () => {
    expect(daysUntilWrapped(new Date('2026-11-29T12:00:00'), 4)).toBe(2);
    expect(daysUntilWrapped(new Date('2026-12-15T12:00:00'), 4)).toBe(0);
  });
});
