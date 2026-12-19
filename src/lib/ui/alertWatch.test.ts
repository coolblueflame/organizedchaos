import { describe, expect, it } from 'vitest';
import { dueAlerts } from './alertWatch.svelte';
import { zonedMoment } from '../domain/alertSchedule';
import type { AlertContext } from '../domain/taskAlerts';
import type { Task } from '../domain/types';

const tz = 'America/Regina';
const at = (hhmm: string) => zonedMoment('2027-01-10', hhmm, tz);
const ctx = (now: number): AlertContext => ({
  today: '2027-01-10', now, timeZone: tz, rolloverHour: 4, lockedListIds: new Set(),
});
const task = (over: Partial<Task> = {}): Task => ({
  id: 'T', listId: 'L', name: 'feed the fish', notes: '', priority: 'medium', tagIds: [],
  inProgress: false, createdAt: 0, updatedAt: 0, deleted: false, alerts: [{ at: '18:00' }], ...over,
});

describe('dueAlerts', () => {
  it('reports an alert once its moment passes, and not before', () => {
    expect(dueAlerts([task()], ctx(at('17:59')), at('17:58'))).toEqual([]);
    expect(dueAlerts([task()], ctx(at('18:00')), at('17:59'))).toEqual([
      { taskId: 'T', at: '18:00', title: '⏰ Not done yet', body: '"feed the fish" is still open.' },
    ]);
  });

  it('catches an alert missed while the page slept', () => {
    expect(dueAlerts([task()], ctx(at('21:00')), at('12:00'))).toHaveLength(1);
  });

  it('says nothing once the moment has been checked past', () => {
    expect(dueAlerts([task()], ctx(at('18:05')), at('18:01'))).toEqual([]);
  });

  it('says nothing for a finished task', () => {
    expect(dueAlerts([task({ completedAt: 1 })], ctx(at('18:00')), at('17:59'))).toEqual([]);
  });
});
