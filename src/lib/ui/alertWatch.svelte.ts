/**
 * Task alerts for a device with no alarm Worker: while the app is running,
 * each alert raises a system notification at its moment, and one missed while
 * the page was suspended is raised when it wakes. Nothing reaches a phone
 * whose app is fully closed; that needs the Worker. With a Worker configured
 * this stays silent, because the Worker's push owns every alert.
 */
import { nextAlert, type ScheduledAlert } from '../domain/alertSchedule';
import { alertSpecFor, type AlertContext } from '../domain/taskAlerts';
import { lockedListIds } from '../domain/lock';
import { appDayKey } from '../domain/time';
import type { List, Settings, Task } from '../domain/types';

/**
 * The alerts whose moment falls in (since, now], at most one per task.
 *
 * @param tasks Every task.
 * @param ctx The day, clock, zone and locked lists the specs are built for.
 * @param since The last moment already checked.
 * @returns The task id and notification text of each due alert.
 */
export function dueAlerts(tasks: Task[], ctx: AlertContext, since: number): Array<{ taskId: string } & ScheduledAlert> {
  const due: Array<{ taskId: string } & ScheduledAlert> = [];
  for (const task of tasks) {
    const spec = alertSpecFor(task, ctx);
    if (!spec) continue;
    const next = nextAlert(spec, since);
    if (next && next.at <= ctx.now) due.push({ taskId: task.id, ...spec.alerts[next.index]! });
  }
  return due;
}

/** The last moment checked; null until the first sweep, so opening the app replays nothing. */
let since: number | null = null;

/**
 * One sweep: notify every alert that came due since the last one.
 *
 * @param tasks Every task.
 * @param lists Every list, for the locked-list rule.
 * @param settings Holds the Worker URL and the rollover hour.
 * @param now The clock.
 */
export function checkTaskAlerts(tasks: Task[], lists: List[], settings: Settings, now = Date.now()): void {
  const from = since;
  since = now;
  if (from === null || settings.alarmWorkerUrl?.trim()) return;
  if (!tasks.some((t) => t.alerts?.length)) return;
  const due = dueAlerts(tasks, {
    today: appDayKey(new Date(now), settings.rolloverHour),
    now,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    rolloverHour: settings.rolloverHour,
    lockedListIds: lockedListIds(lists, false),
  }, from);
  for (const alert of due) show(alert.taskId, alert.title, alert.body);
}

function show(taskId: string, title: string, body: string): void {
  try {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    void navigator.serviceWorker?.getRegistration().then((reg) => {
      // Through the service worker when there is one: those survive a
      // backgrounded tab, where a page-owned Notification may not.
      if (reg) void reg.showNotification(title, { body, tag: `task-alert-${taskId}` });
      else new Notification(title, { body });
    });
  } catch { /* notifications are a bonus, never a requirement */ }
}

/** Test seam: forget the last sweep. */
export function resetAlertWatch(): void {
  since = null;
}
