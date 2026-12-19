import { describe, expect, it } from 'vitest';
import { afterFailure, alertPlan, alertSpecFor, type AlertContext, type AlertRecord } from './taskAlerts';
import type { Task } from './types';

const ctx = (over: Partial<AlertContext> = {}): AlertContext => ({
  today: '2027-01-10', now: Date.UTC(2027, 0, 10, 18), timeZone: 'America/Regina',
  rolloverHour: 4, lockedListIds: new Set(), ...over,
});
const task = (over: Partial<Task> = {}): Task => ({
  id: 'T', listId: 'L', name: 'feed the fish', notes: '', priority: 'medium', tagIds: [],
  inProgress: false, createdAt: 0, updatedAt: 0, deleted: false,
  alerts: [{ at: '18:00' }], ...over,
});
const ritualWindow = { days: [1, 3], from: '07:00', to: '09:00' };

describe('alertSpecFor', () => {
  it('builds a daily spec for an open task, with a plain default line', () => {
    expect(alertSpecFor(task(), ctx())).toEqual({
      alerts: [{ at: '18:00', title: '⏰ Not done yet', body: '"feed the fish" is still open.' }],
      timeZone: 'America/Regina', rolloverHour: 4, settled: [],
    });
  });

  it("uses the user's words and a one-time date when given", () => {
    const spec = alertSpecFor(task({ alerts: [{ at: '17:00', on: '2027-01-15', text: 'Leave for the show' }] }), ctx());
    expect(spec?.alerts).toEqual([{ at: '17:00', on: '2027-01-15', title: '⏰ Not done yet', body: 'Leave for the show' }]);
  });

  it('puts the task name into a ready-made message', () => {
    const spec = alertSpecFor(task({ alerts: [{ at: '17:00', text: 'Did you remember {task}?' }] }), ctx());
    expect(spec?.alerts[0]!.body).toBe('Did you remember feed the fish?');
  });

  it('never names a locked list task, even in the user\'s own words', () => {
    const spec = alertSpecFor(task({ alerts: [{ at: '17:00', text: 'feed the fish!' }] }),
      ctx({ lockedListIds: new Set(['L']) }));
    expect(spec?.alerts[0]!.body).toBe('A task in a locked list is still open.');
  });

  it('holds nothing for a finished, deleted or alert-less task', () => {
    expect(alertSpecFor(task({ completedAt: 1 }), ctx())).toBeNull();
    expect(alertSpecFor(task({ deleted: true }), ctx())).toBeNull();
    expect(alertSpecFor(task({ alerts: [] }), ctx())).toBeNull();
  });

  it("gives a ritual its window days, and settles today once it's done", () => {
    const r = task({ ritual: ritualWindow, rituals: [ritualWindow] });
    expect(alertSpecFor(r, ctx())).toMatchObject({ days: [1, 3], settled: [] });
    expect(alertSpecFor({ ...r, ritualDoneDay: '2027-01-10' }, ctx())?.settled).toEqual(['2027-01-10']);
    expect(alertSpecFor({ ...r, completedAt: 5 }, ctx()), 'rituals are never finished').not.toBeNull();
  });

  it('settles a per-window ritual only when every window is marked', () => {
    const w2 = { days: [0], from: '18:00', to: '20:00' };
    const r = task({ rituals: [ritualWindow, w2], ritualPerWindow: true });
    expect(alertSpecFor({ ...r, ritualDoneSlots: ['2027-01-10#0'] }, ctx())?.settled).toEqual([]);
    expect(alertSpecFor({ ...r, ritualDoneSlots: ['2027-01-10#0', '2027-01-10#1'] }, ctx())?.settled)
      .toEqual(['2027-01-10']);
  });

  it('stays quiet through a Not Today snooze', () => {
    const until = ctx().now + 3_600_000;
    expect(alertSpecFor(task({ notTodayUntil: until }), ctx())?.quietUntil).toBe(until);
    expect(alertSpecFor(task({ notTodayUntil: 1 }), ctx())).not.toHaveProperty('quietUntil');
  });
});

describe('alertPlan', () => {
  const told = (entries: Record<string, AlertRecord> = {}) => new Map(Object.entries(entries));

  it('puts a new spec, then nothing once confirmed', () => {
    const tasks = [task()];
    const first = alertPlan(tasks, told(), ctx(), 'E');
    expect(first.put).toHaveLength(1);
    const ledger = told({ T: { key: first.put[0]!.key, confirmed: true } });
    expect(alertPlan(tasks, ledger, ctx(), 'E')).toEqual({ put: [], remove: [] });
    expect(alertPlan(tasks, ledger, ctx(), 'E2').put, 'a new endpoint must reach the Worker').toHaveLength(1);
  });

  it("removes a finished task's alerts even if this device never set them, once", () => {
    const done = [task({ completedAt: 1 })];
    expect(alertPlan(done, told(), ctx(), null).remove).toEqual(['T']);
    expect(alertPlan(done, told({ T: { key: null, confirmed: true } }), ctx(), null).remove).toEqual([]);
  });

  it('removes when the alerts are cleared, and when the task vanishes', () => {
    expect(alertPlan([task({ alerts: [] })], told(), ctx(), null).remove).toEqual(['T']);
    expect(alertPlan([], told({ T: { key: 'k', confirmed: true } }), ctx(), null).remove).toEqual(['T']);
  });

  it('ignores tasks that never had alerts', () => {
    expect(alertPlan([task({ alerts: undefined, completedAt: 1 })], told(), ctx(), null))
      .toEqual({ put: [], remove: [] });
  });

  it('waits out a backoff, then retries', () => {
    const failed = afterFailure(undefined, ctx().now, 500);
    expect(alertPlan([task()], told({ T: failed }), ctx(), 'E').put).toEqual([]);
    expect(alertPlan([task()], told({ T: failed }), ctx({ now: failed.nextTryAt! }), 'E').put).toHaveLength(1);
  });

  it('keeps retrying a failed remove: the Worker may still hold the alerts', () => {
    const failed = afterFailure(undefined, ctx().now);
    const later = ctx({ now: failed.nextTryAt! });
    expect(alertPlan([task({ completedAt: 1 })], told({ T: failed }), later, null).remove).toEqual(['T']);
  });
});
