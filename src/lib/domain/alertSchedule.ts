/**
 * When a task's alerts fire. Shared by the app and the alarm Worker
 * (`tools/alarm-worker`), which re-arms daily alerts itself so they fire on
 * days the app is never opened.
 *
 * Self-contained on purpose: the Worker runs in UTC with no idea of the
 * user's clock, so every wall-clock time here is resolved through an explicit
 * IANA time zone, never through the host's local time. Day keys are app-days
 * ('YYYY-MM-DD'), which begin at the rollover hour rather than at midnight.
 */

/** One alert as the Worker holds it: a time, an optional one-off date, and what to say. */
export interface ScheduledAlert {
  /** Local wall-clock time, 'HH:MM'. */
  at: string;
  /** App-day for a one-time alert; absent = every owed app-day. */
  on?: string;
  title: string;
  body: string;
}

/** Everything needed to know when a task's alerts fire. */
export interface AlertSpec {
  alerts: ScheduledAlert[];
  timeZone: string;
  rolloverHour: number;
  /** Weekdays (0 = Sunday) whose app-days owe the task; absent = every day. */
  days?: number[];
  /** App-days already settled (done or skipped): nothing fires on them. */
  settled: string[];
  /** Nothing fires before this moment (a Not Today snooze). */
  quietUntil?: number;
}

/** How far ahead daily alerts are searched: far enough for any weekday set. */
const SEARCH_DAYS = 8;
const DAY_MS = 86_400_000;

/**
 * The wall-clock reading of a moment in a time zone, as if that reading were UTC.
 *
 * @param utcMs The moment.
 * @param timeZone IANA zone name.
 * @returns Milliseconds whose UTC fields equal the zone's local fields.
 */
function wallClockAsUtc(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23',
    year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(utcMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
}

/**
 * The moment a calendar date and wall-clock time occur in a time zone.
 *
 * @param dateKey Calendar date, 'YYYY-MM-DD'.
 * @param hhmm Wall-clock time, 'HH:MM'.
 * @param timeZone IANA zone name.
 * @returns UTC milliseconds. A time skipped by a daylight-saving jump lands an
 *   hour off rather than failing.
 */
export function zonedMoment(dateKey: string, hhmm: string, timeZone: string): number {
  const [y, m, d] = dateKey.split('-').map(Number) as [number, number, number];
  const [hh, mm] = hhmm.split(':').map(Number) as [number, number];
  const asUtc = Date.UTC(y, m - 1, d, hh, mm);
  // The zone's offset at the guess, then again at the corrected moment: the
  // second pass settles the hour either side of a daylight-saving change.
  const first = asUtc - (wallClockAsUtc(asUtc, timeZone) - asUtc);
  return asUtc - (wallClockAsUtc(first, timeZone) - first);
}

/**
 * Shift a day key by whole days.
 *
 * @param key 'YYYY-MM-DD'.
 * @param days Days to add; negative goes back.
 * @returns The shifted key.
 */
export function shiftDayKey(key: string, days: number): string {
  const [y, m, d] = key.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d) + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * The app-day a moment belongs to in a time zone.
 *
 * @param utcMs The moment.
 * @param timeZone IANA zone name.
 * @param rolloverHour Local hour at which the app-day begins.
 * @returns 'YYYY-MM-DD'.
 */
export function appDayIn(utcMs: number, timeZone: string, rolloverHour: number): string {
  return new Date(wallClockAsUtc(utcMs, timeZone) - rolloverHour * 3_600_000).toISOString().slice(0, 10);
}

/**
 * When an alert time falls on an app-day. A time before the rollover hour
 * belongs to the app-day that started the previous morning, so it sits on the
 * next calendar date.
 *
 * @param appDay 'YYYY-MM-DD'.
 * @param hhmm Wall-clock time, 'HH:MM'.
 * @param rolloverHour Local hour at which the app-day begins.
 * @param timeZone IANA zone name.
 * @returns UTC milliseconds.
 */
export function alertMoment(appDay: string, hhmm: string, rolloverHour: number, timeZone: string): number {
  const hour = Number(hhmm.split(':')[0]);
  return zonedMoment(hour < rolloverHour ? shiftDayKey(appDay, 1) : appDay, hhmm, timeZone);
}

/** Weekday of an app-day key, 0 = Sunday. */
function weekdayOf(key: string): number {
  const [y, m, d] = key.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/**
 * The first alert strictly after a moment.
 *
 * @param spec The task's alerts and the days they apply to.
 * @param after Only alerts later than this moment count.
 * @returns The moment, the alert's index in `spec.alerts` and its app-day, or
 *   null when nothing is left to fire.
 */
export function nextAlert(
  spec: AlertSpec, after: number,
): { at: number; index: number; appDay: string } | null {
  const settled = new Set(spec.settled);
  const quiet = spec.quietUntil ?? 0;
  const owed = (day: string) =>
    !settled.has(day) && (spec.days === undefined || spec.days.includes(weekdayOf(day)));
  let best: { at: number; index: number; appDay: string } | null = null;
  const consider = (index: number, appDay: string, at: number) => {
    if (at > after && at >= quiet && owed(appDay) && (best === null || at < best.at)) {
      best = { at, index, appDay };
    }
  };
  // Starting a day back catches a time after midnight that still belongs to
  // the previous app-day.
  const today = appDayIn(after, spec.timeZone, spec.rolloverHour);
  spec.alerts.forEach((alert, index) => {
    if (alert.on !== undefined) {
      consider(index, alert.on, alertMoment(alert.on, alert.at, spec.rolloverHour, spec.timeZone));
      return;
    }
    for (let i = -1; i <= SEARCH_DAYS; i += 1) {
      const day = shiftDayKey(today, i);
      consider(index, day, alertMoment(day, alert.at, spec.rolloverHour, spec.timeZone));
    }
  });
  return best;
}
