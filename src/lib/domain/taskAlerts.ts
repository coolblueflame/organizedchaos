/**
 * What the alarm Worker should hold for each task's alerts, and what this
 * device has to send to get it there.
 *
 * A DIFF, like alarmPlan.ts and for the same reason: completion, skipping,
 * snoozing and editing are written from many places, and comparing what
 * should be held against what this device last sent cannot miss one. Any
 * device may settle or remove a task's alerts, whoever set them, so a cancel
 * never depends on this device's own history.
 */
import type { AlertSpec } from './alertSchedule';
import { backoffMs } from './alarmPlan';
import { isPerWindow, ritualSlot, ritualWindows } from './ritual';
import type { Task } from './types';

/** Notification title for every task alert. */
export const ALERT_TITLE = '⏰ Not done yet';

/** Ready-made messages; `{task}` becomes the task's name. Wording pending Ben's approval. */
export const ALERT_PRESETS: readonly string[] = [
  'Wrap up soon: {task} is next.',
  'Did you remember {task}?',
  '{task} is still on today\'s list.',
];

/**
 * What one of this task's alerts says.
 *
 * @param task The task.
 * @param text The alert's own words, if any.
 * @param inLockedList Whether the task's list is locked: the push renders on a
 *   lock screen the PIN cannot gate, so neither the name nor the user's words
 *   (which may name it) are shown.
 * @returns The notification body.
 */
export function alertBody(task: Task, text: string | undefined, inLockedList: boolean): string {
  if (inLockedList) return 'A task in a locked list is still open.';
  const name = task.name.trim();
  const own = text?.trim();
  if (own) return own.replaceAll('{task}', name || 'this');
  return `"${name || 'A task'}" is still open.`;
}

/** Facts about the device and the day that every spec needs. */
export interface AlertContext {
  /** The current app-day, 'YYYY-MM-DD'. */
  today: string;
  now: number;
  timeZone: string;
  rolloverHour: number;
  /** Lists whose tasks must never be named. */
  lockedListIds: Set<string>;
}

/** Has a ritual been done (or skipped) for the whole of `day`? */
function ritualSettled(task: Task, day: string): boolean {
  if (!isPerWindow(task)) return task.ritualDoneDay === day;
  const slots = new Set(task.ritualDoneSlots ?? []);
  return ritualWindows(task).every((_, i) => slots.has(ritualSlot(day, i)));
}

/**
 * The spec the Worker should hold for a task, or null when it should hold nothing.
 *
 * @param task The task.
 * @param ctx Today, the clock and the device's zone.
 * @returns The spec, or null for a task with no live alerts, or one that is
 *   finished or deleted.
 */
export function alertSpecFor(task: Task, ctx: AlertContext): AlertSpec | null {
  if (!task.alerts || task.alerts.length === 0 || task.deleted) return null;
  const windows = ritualWindows(task);
  const ritual = windows.length > 0;
  // A ritual is never completed (its completions are history copies); any
  // other task is done for good once completed.
  if (!ritual && task.completedAt !== undefined) return null;
  const locked = ctx.lockedListIds.has(task.listId);
  return {
    alerts: task.alerts.map((a) => ({
      at: a.at,
      ...(a.on !== undefined ? { on: a.on } : {}),
      title: ALERT_TITLE,
      body: alertBody(task, a.text, locked),
    })),
    timeZone: ctx.timeZone,
    rolloverHour: ctx.rolloverHour,
    ...(ritual ? { days: [...new Set(windows.flatMap((w) => w.days))].sort() } : {}),
    // Only today is worth saying: the Worker keeps what earlier puts settled.
    settled: ritual && ritualSettled(task, ctx.today) ? [ctx.today] : [],
    ...(task.notTodayUntil !== undefined && task.notTodayUntil > ctx.now
      ? { quietUntil: task.notTodayUntil } : {}),
  };
}

/**
 * What this device last sent for a task. `key` identifies the spec and the
 * subscription it was sent with; null records a remove, so a finished task's
 * remove is sent once rather than on every sweep.
 */
export interface AlertRecord {
  key: string | null;
  confirmed: boolean;
  tries?: number;
  /** Not before this moment: backing off after a failure. */
  nextTryAt?: number;
  /** Last HTTP status that refused the request, for the Settings readout. */
  rejected?: number;
}

/** The requests one sweep should send. */
export interface AlertPlan {
  put: Array<{ taskId: string; spec: AlertSpec; key: string }>;
  remove: string[];
}

/**
 * The difference between what should be held and what this device has sent.
 *
 * @param tasks Every task.
 * @param told This device's ledger.
 * @param ctx Today, the clock and the device's zone.
 * @param endpoint This device's push endpoint, if it has one: a new one means
 *   the Worker must hear the spec again to add it.
 * @returns The puts and removes to send, skipping entries still backing off.
 */
export function alertPlan(
  tasks: Task[], told: Map<string, AlertRecord>, ctx: AlertContext, endpoint: string | null,
): AlertPlan {
  const plan: AlertPlan = { put: [], remove: [] };
  const resting = (r: AlertRecord | undefined) => r?.nextTryAt !== undefined && r.nextTryAt > ctx.now;
  const seen = new Set<string>();
  for (const task of tasks) {
    // Only tasks that have ever had alerts matter; everything else is skipped
    // before any work, since this runs every second over the whole library.
    if (task.alerts === undefined) continue;
    seen.add(task.id);
    const prior = told.get(task.id);
    const spec = alertSpecFor(task, ctx);
    if (spec === null) {
      if (prior?.key !== null && !resting(prior)) plan.remove.push(task.id);
      continue;
    }
    const key = `${JSON.stringify(spec)}|${endpoint ?? ''}`;
    if ((prior?.key !== key || !prior.confirmed) && !resting(prior)) {
      plan.put.push({ taskId: task.id, spec, key });
    }
  }
  // Something this device put whose task is gone entirely.
  for (const [taskId, record] of told) {
    if (!seen.has(taskId) && record.key !== null && !resting(record)) plan.remove.push(taskId);
  }
  return plan;
}

/**
 * The ledger entry after a failed request.
 *
 * @param prior The entry before the attempt.
 * @param now The clock.
 * @param status The refusing HTTP status, if the Worker answered.
 * @returns An unconfirmed entry resting before its next try.
 */
export function afterFailure(prior: AlertRecord | undefined, now: number, status?: number): AlertRecord {
  const tries = (prior?.tries ?? 0) + 1;
  return {
    // With no prior entry the Worker may hold something now, so the entry
    // must not read as removed: 'pending' matches no spec and is never null.
    key: prior === undefined ? 'pending' : prior.key,
    confirmed: false,
    tries,
    nextTryAt: now + backoffMs(tries),
    ...(status !== undefined ? { rejected: status } : {}),
  };
}
