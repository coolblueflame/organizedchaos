import { describe, expect, it } from 'vitest';
import {
  alignSpawnToRollover, nextScheduledSpawn, scheduleAfterCompletion, spawnId, startsAfterToday,
  sweepSpawns,
} from './recurrence';
import { DEFAULT_SETTINGS, type RecurrenceTemplate, type Task } from './types';

const tpl = (over: Partial<RecurrenceTemplate>): RecurrenceTemplate => ({
  id: 'r1', listId: 'L1', name: 'water plants', notes: '', tagIds: [], priority: 'medium',
  mode: { kind: 'weekly', weekdays: [1] }, paused: false,
  createdAt: 0, updatedAt: 0, deleted: false, ...over,
});

const at = (s: string) => new Date(s);

describe('scheduleAfterCompletion', () => {
  it('counts app days and arrives at the rollover, not at the same time of day', () => {
    const t = tpl({ mode: { kind: 'afterCompletion', interval: 3, unit: 'days' } });
    expect(scheduleAfterCompletion(t, at('2026-07-10T15:00:00'), 4))
      .toBe(at('2026-07-13T04:00:00').getTime());
  });

  it('a completion just after midnight still belongs to yesterday, so a daily task is back TODAY', () => {
    // 2026-09-07 report: done at 00:30, missing from the day's list — the old
    // arithmetic armed it for 00:30 tomorrow.
    const t = tpl({ mode: { kind: 'afterCompletion', interval: 1, unit: 'days' } });
    expect(scheduleAfterCompletion(t, at('2026-09-07T00:30:00'), 4))
      .toBe(at('2026-09-07T04:00:00').getTime());
  });

  it('weeks multiply days', () => {
    const t = tpl({ mode: { kind: 'afterCompletion', interval: 2, unit: 'weeks' } });
    expect(scheduleAfterCompletion(t, at('2026-07-10T15:00:00'), 4))
      .toBe(at('2026-07-24T04:00:00').getTime());
  });

  it('months clamp to month length (Jan 31 + 1mo → Feb 28 in 2027), at the rollover', () => {
    const t = tpl({ mode: { kind: 'afterCompletion', interval: 1, unit: 'months' } });
    expect(scheduleAfterCompletion(t, at('2027-01-31T09:00:00'), 4))
      .toBe(at('2027-02-28T04:00:00').getTime());
  });

  it('chance mode re-arms at the completion instant — immediacy IS the mechanic', () => {
    const t = tpl({ mode: { kind: 'chance', baseChance: 20, perRollBoost: 1 } });
    expect(scheduleAfterCompletion(t, at('2026-07-10T15:00:00'), 4))
      .toBe(at('2026-07-10T15:00:00').getTime());
  });

  it('returns null for scheduled modes', () => {
    expect(scheduleAfterCompletion(tpl({}), at('2026-07-10T15:00:00'), 4)).toBeNull();
  });
});

describe('alignSpawnToRollover', () => {
  it('snaps a moment-armed rule to the rollover of its own app day', () => {
    // Armed by the old arithmetic for 00:36 on the 8th: that moment is still
    // the 7th to the app, so the copy belongs at 04:00 on the 7th.
    expect(alignSpawnToRollover(at('2026-09-08T00:36:00').getTime(), 4))
      .toBe(at('2026-09-07T04:00:00').getTime());
    expect(alignSpawnToRollover(at('2026-09-07T18:21:00').getTime(), 4))
      .toBe(at('2026-09-07T04:00:00').getTime());
  });

  it('is the identity for anything already aligned', () => {
    const aligned = at('2026-09-07T04:00:00').getTime();
    expect(alignSpawnToRollover(aligned, 4)).toBe(aligned);
  });
});

describe('nextScheduledSpawn', () => {
  it('weekly: next matching weekday at rollover hour, strictly after', () => {
    expect(nextScheduledSpawn({ kind: 'weekly', weekdays: [1] }, at('2026-07-15T12:00:00'), 4))
      .toBe(at('2026-07-20T04:00:00').getTime()); // Wed → next Mon
    expect(nextScheduledSpawn({ kind: 'weekly', weekdays: [1] }, at('2026-07-20T04:00:00'), 4))
      .toBe(at('2026-07-27T04:00:00').getTime()); // exactly at spawn moment → next week
  });

  it('weekly: multiple weekdays picks the soonest', () => {
    expect(nextScheduledSpawn({ kind: 'weekly', weekdays: [1, 5] }, at('2026-07-15T12:00:00'), 4))
      .toBe(at('2026-07-17T04:00:00').getTime()); // Wed → Fri before Mon
  });

  it('monthly: clamps day 31 in short months', () => {
    expect(nextScheduledSpawn({ kind: 'monthly', dayOfMonth: 31 }, at('2026-02-05T12:00:00'), 4))
      .toBe(at('2026-02-28T04:00:00').getTime());
    expect(nextScheduledSpawn({ kind: 'monthly', dayOfMonth: 31 }, at('2026-02-28T05:00:00'), 4))
      .toBe(at('2026-03-31T04:00:00').getTime());
  });

  it('returns null for afterCompletion', () => {
    expect(nextScheduledSpawn({ kind: 'afterCompletion', interval: 1, unit: 'days' }, at('2026-07-15T12:00:00'), 4)).toBeNull();
  });

  // 2026-07-15 is a Wednesday; its Sunday-first week starts 2026-07-12.
  it('every 2 weeks: skips the off week, counted from the anchor week', () => {
    const mode = {
      kind: 'weekly' as const, weekdays: [1], everyWeeks: 2,
      anchorMs: at('2026-07-15T12:00:00').getTime(),
    };
    // Anchor week (Jul 12–18) is ON, so its Monday is gone already; the next
    // ON Monday is Jul 27 — NOT Jul 20, which sits in the off week.
    expect(nextScheduledSpawn(mode, at('2026-07-15T12:00:00'), 4))
      .toBe(at('2026-07-27T04:00:00').getTime());
    // From inside the off week it still lands on the same on-Monday.
    expect(nextScheduledSpawn(mode, at('2026-07-21T09:00:00'), 4))
      .toBe(at('2026-07-27T04:00:00').getTime());
    // And exactly at that spawn moment, the NEXT one is a fortnight on.
    expect(nextScheduledSpawn(mode, at('2026-07-27T04:00:00'), 4))
      .toBe(at('2026-08-10T04:00:00').getTime());
  });

  it('every 2 weeks with several weekdays keeps them inside the on week', () => {
    const mode = {
      kind: 'weekly' as const, weekdays: [1, 4], everyWeeks: 2,
      anchorMs: at('2026-07-15T12:00:00').getTime(),
    };
    // Thu Jul 16 is still ahead inside the anchor (on) week.
    expect(nextScheduledSpawn(mode, at('2026-07-15T12:00:00'), 4))
      .toBe(at('2026-07-16T04:00:00').getTime());
    // After it: the off week is silent, Monday of the next on week wins.
    expect(nextScheduledSpawn(mode, at('2026-07-16T04:00:00'), 4))
      .toBe(at('2026-07-27T04:00:00').getTime());
  });

  it('every-N without an anchor degrades to plain weekly, never drifts', () => {
    expect(nextScheduledSpawn({ kind: 'weekly', weekdays: [1], everyWeeks: 2 }, at('2026-07-15T12:00:00'), 4))
      .toBe(at('2026-07-20T04:00:00').getTime());
  });

  it('an anchor in the future still yields a correct on-week (negative modulo)', () => {
    const mode = {
      kind: 'weekly' as const, weekdays: [1], everyWeeks: 2,
      anchorMs: at('2026-08-12T12:00:00').getTime(), // four weeks after Jul 15's week
    };
    // Aug 12's week and Jul 15's week are exactly 4 apart — Jul 20's week is
    // 3 behind (odd) → off; Jul 27's week is 2 behind (even) → on.
    expect(nextScheduledSpawn(mode, at('2026-07-15T12:00:00'), 4))
      .toBe(at('2026-07-27T04:00:00').getTime());
  });

  it('monthly with several days picks whichever comes soonest', () => {
    const mode = { kind: 'monthly' as const, dayOfMonth: 15, days: [15, 'last'] as Array<number | 'last'> };
    expect(nextScheduledSpawn(mode, at('2026-07-10T12:00:00'), 4))
      .toBe(at('2026-07-15T04:00:00').getTime());
    expect(nextScheduledSpawn(mode, at('2026-07-15T04:00:00'), 4))
      .toBe(at('2026-07-31T04:00:00').getTime()); // "last" of July
    expect(nextScheduledSpawn(mode, at('2026-07-31T04:00:00'), 4))
      .toBe(at('2026-08-15T04:00:00').getTime());
  });

  it('"last" means the real month end, February included', () => {
    const mode = { kind: 'monthly' as const, dayOfMonth: 31, days: ['last'] as Array<number | 'last'> };
    expect(nextScheduledSpawn(mode, at('2026-02-01T12:00:00'), 4))
      .toBe(at('2026-02-28T04:00:00').getTime());
  });

  it('days supersedes dayOfMonth when both are present', () => {
    const mode = { kind: 'monthly' as const, dayOfMonth: 1, days: [20] as Array<number | 'last'> };
    expect(nextScheduledSpawn(mode, at('2026-07-02T12:00:00'), 4))
      .toBe(at('2026-07-20T04:00:00').getTime()); // NOT the 1st of August
  });

  it('two devices sweeping the same due moment mint the SAME instance id', () => {
    // The 2026-08-11 duplicate walk: each device spawned its own row at the
    // 4am rollover, blind to the other until sync. With the id derived from
    // (template, synced due moment), both rows ARE one row and the merge
    // collapses them.
    const tpl = {
      id: 'walk-tpl', listId: 'L', name: 'Go for a walk', notes: '', tagIds: [],
      priority: 'medium' as const, mode: { kind: 'afterCompletion' as const, interval: 1, unit: 'days' as const },
      paused: false, nextSpawnAt: at('2026-08-10T04:00:00').getTime(),
      createdAt: 0, updatedAt: 0, deleted: false,
    };
    const deviceA = sweepSpawns([tpl], [], at('2026-08-10T03:59:58'), DEFAULT_SETTINGS);
    const deviceB = sweepSpawns([tpl], [], at('2026-08-10T04:00:00'), DEFAULT_SETTINGS);
    expect(deviceA.drafts).toHaveLength(0); // not due yet on A's clock
    const deviceA2 = sweepSpawns([tpl], [], at('2026-08-10T04:00:02'), DEFAULT_SETTINGS);
    expect(deviceA2.drafts).toHaveLength(1);
    expect(deviceB.drafts).toHaveLength(1);
    expect(deviceA2.drafts[0]!.id).toBe(deviceB.drafts[0]!.id);
    expect(deviceA2.drafts[0]!.id).toBe(spawnId('walk-tpl', tpl.nextSpawnAt));
  });

  it("an anchor in the rollover window belongs to the APP day's week, not the calendar's", () => {
    // Saved at Sunday 00:30 with rollover 4: the user's app-day is still
    // Saturday, so Saturday's week (Aug 2–8) is the ON week — calendar
    // bucketing would flip the whole fortnight (review catch, 2026-08-06).
    const lateNight = {
      kind: 'weekly' as const, weekdays: [6], everyWeeks: 2,
      anchorMs: at('2026-08-09T00:30:00').getTime(), // Sun 00:30 ≡ app-day Sat Aug 8
    };
    const beforeMidnight = {
      ...lateNight, anchorMs: at('2026-08-08T23:50:00').getTime(), // Sat 23:50, same app-day
    };
    const nextA = nextScheduledSpawn(lateNight, at('2026-08-09T05:00:00'), 4);
    const nextB = nextScheduledSpawn(beforeMidnight, at('2026-08-09T05:00:00'), 4);
    // Forty minutes apart within ONE app-day must produce the same cadence.
    expect(nextA).toBe(nextB);
    expect(nextA).toBe(at('2026-08-22T04:00:00').getTime()); // Aug 8's week ON → next ON Sat = Aug 22
  });
});

describe('a start day (2026-11-18 ask)', () => {
  // 2026-11-18 is a Wednesday; the Tuesdays after it are 11-24, 12-01, 12-08.
  const wed = at('2026-11-18T10:00:00');
  const noon = (day: string) => at(`${day}T12:00:00`).getTime();

  it('every 2nd Tuesday starting next week: on-weeks count from the start, not from saving', () => {
    const mode = {
      kind: 'weekly' as const, weekdays: [2], everyWeeks: 2,
      anchorMs: noon('2026-11-24'), startDay: '2026-11-24',
    };
    expect(nextScheduledSpawn(mode, wed, 4)).toBe(at('2026-11-24T04:00:00').getTime());
    expect(nextScheduledSpawn(mode, at('2026-11-24T05:00:00'), 4))
      .toBe(at('2026-12-08T04:00:00').getTime());
  });

  it('nothing spawns before the start, even on a matching day', () => {
    const mode = { kind: 'weekly' as const, weekdays: [2], startDay: '2026-12-01' };
    expect(nextScheduledSpawn(mode, wed, 4)).toBe(at('2026-12-01T04:00:00').getTime());
  });

  it('a start on a non-matching day waits for the first matching day after it', () => {
    const mode = { kind: 'weekly' as const, weekdays: [2], startDay: '2026-11-26' };
    expect(nextScheduledSpawn(mode, wed, 4)).toBe(at('2026-12-01T04:00:00').getTime());
  });

  it('a past start only sets the phase', () => {
    const mode = {
      kind: 'weekly' as const, weekdays: [2], everyWeeks: 2,
      anchorMs: noon('2026-11-10'), startDay: '2026-11-10',
    };
    expect(nextScheduledSpawn(mode, wed, 4)).toBe(at('2026-11-24T04:00:00').getTime());
  });

  it('monthly: the first copy is the first wanted day on or after the start', () => {
    const mode = { kind: 'monthly' as const, dayOfMonth: 1, startDay: '2027-01-10' };
    expect(nextScheduledSpawn(mode, wed, 4)).toBe(at('2027-02-01T04:00:00').getTime());
    const onStart = { kind: 'monthly' as const, dayOfMonth: 10, startDay: '2027-01-10' };
    expect(nextScheduledSpawn(onStart, wed, 4)).toBe(at('2027-01-10T04:00:00').getTime());
  });

  it('startsAfterToday compares app days, so before the rollover the start is still ahead', () => {
    const mode = { kind: 'weekly' as const, weekdays: [2], startDay: '2026-11-24' };
    expect(startsAfterToday(mode, wed, 4)).toBe(true);
    expect(startsAfterToday(mode, at('2026-11-24T02:00:00'), 4)).toBe(true);
    expect(startsAfterToday(mode, at('2026-11-24T05:00:00'), 4)).toBe(false);
    expect(startsAfterToday({ kind: 'weekly', weekdays: [2] }, wed, 4)).toBe(false);
  });
});

describe('sweepSpawns', () => {
  const now = at('2026-07-20T05:00:00'); // Monday, past 4am

  const openInstance = (rid: string): Task => ({
    id: 'x1', listId: 'L1', name: 'water plants', notes: '', tagIds: [], priority: 'medium',
    inProgress: false, recurrenceId: rid, createdAt: 0, updatedAt: 0, deleted: false,
  });

  it('spawns a due scheduled template and advances nextSpawnAt', () => {
    const t = tpl({ nextSpawnAt: at('2026-07-20T04:00:00').getTime(), deadlineOffsetDays: 2, estimateHours: 1 });
    const res = sweepSpawns([t], [], now, DEFAULT_SETTINGS);
    expect(res.drafts).toHaveLength(1);
    const d = res.drafts[0]!;
    expect(d.recurrenceId).toBe('r1');
    expect(d.priority).toBe('medium');
    expect(d.deadline).toBe('2026-07-22'); // spawn app-day + offset 2
    expect(d.inProgress).toBe(false);
    expect(res.updates[0]!.nextSpawnAt).toBe(at('2026-07-27T04:00:00').getTime());
  });

  it('offset 0 means due the day it spawns — 0 is a value, not "unset"', () => {
    const t = tpl({ nextSpawnAt: at('2026-07-20T04:00:00').getTime(), deadlineOffsetDays: 0 });
    const res = sweepSpawns([t], [], now, DEFAULT_SETTINGS);
    expect(res.drafts[0]!.deadline).toBe('2026-07-20');
  });

  it('no offset means no deadline on the spawn', () => {
    const t = tpl({ nextSpawnAt: at('2026-07-20T04:00:00').getTime() });
    const res = sweepSpawns([t], [], now, DEFAULT_SETTINGS);
    expect(res.drafts[0]!.deadline).toBeUndefined();
  });

  it('skip-if-open: no draft while an instance is open, but schedule still advances', () => {
    const t = tpl({ nextSpawnAt: at('2026-07-20T04:00:00').getTime() });
    const res = sweepSpawns([t], [openInstance('r1')], now, DEFAULT_SETTINGS);
    expect(res.drafts).toHaveLength(0);
    expect(res.updates[0]!.nextSpawnAt).toBe(at('2026-07-27T04:00:00').getTime());
  });

  it('afterCompletion spawns then clears nextSpawnAt', () => {
    const t = tpl({ mode: { kind: 'afterCompletion', interval: 3, unit: 'days' }, nextSpawnAt: now.getTime() - 1000 });
    const res = sweepSpawns([t], [], now, DEFAULT_SETTINGS);
    expect(res.drafts).toHaveLength(1);
    expect(res.updates[0]!.nextSpawnAt).toBeUndefined();
  });

  it('an archived or deleted list silences its rules — schedule frozen for revival', () => {
    // 2026-08-12 report: archiving a list did not stop its recurring tasks
    // coming back. Silenced means no draft AND no schedule advance, so
    // un-archiving revives the rule at its already-armed moment.
    const home = (over: Partial<import('./types').List>) => ({
      id: 'L1', title: 'chores', createdAt: 0, updatedAt: 0, deleted: false, ...over,
    } as import('./types').List);
    const t = tpl({ nextSpawnAt: at('2026-07-20T04:00:00').getTime() });

    const archived = sweepSpawns([t], [], now, DEFAULT_SETTINGS, [home({ archived: true })]);
    expect(archived.drafts).toHaveLength(0);
    expect(archived.updates).toHaveLength(0);

    const tombstoned = sweepSpawns([t], [], now, DEFAULT_SETTINGS, [home({ deleted: true })]);
    expect(tombstoned.drafts).toHaveLength(0);

    const alive = sweepSpawns([t], [], now, DEFAULT_SETTINGS, [home({})]);
    expect(alive.drafts, 'a living list spawns as before').toHaveLength(1);
  });

  it('ignores paused, deleted, not-yet-due, and unscheduled templates', () => {
    const due = at('2026-07-20T04:00:00').getTime();
    const list = [
      tpl({ id: 'p', paused: true, nextSpawnAt: due }),
      tpl({ id: 'd', deleted: true, nextSpawnAt: due }),
      tpl({ id: 'f', nextSpawnAt: now.getTime() + 60_000 }),
      tpl({ id: 'u', nextSpawnAt: undefined }),
    ];
    const res = sweepSpawns(list, [], now, DEFAULT_SETTINGS);
    expect(res.drafts).toHaveLength(0);
    expect(res.updates).toHaveLength(0);
  });
});

describe('spawned copies and alerts', () => {
  it("hands each copy its own copy of the rule's alerts", () => {
    const rule = tpl({
      nextSpawnAt: at('2026-08-10T04:00:00').getTime(),
      alerts: [{ at: '18:00', text: 'before dinner' }],
    });
    const { drafts } = sweepSpawns([rule], [], at('2026-08-10T05:00:00'), DEFAULT_SETTINGS);
    expect(drafts[0]!.alerts).toEqual([{ at: '18:00', text: 'before dinner' }]);
    expect(drafts[0]!.alerts![0], 'not shared with the rule').not.toBe(rule.alerts![0]);
  });

  it('leaves a copy without alerts when the rule has none', () => {
    const rule = tpl({ nextSpawnAt: at('2026-08-10T04:00:00').getTime() });
    const { drafts } = sweepSpawns([rule], [], at('2026-08-10T05:00:00'), DEFAULT_SETTINGS);
    expect(drafts[0]).not.toHaveProperty('alerts');
  });
});
