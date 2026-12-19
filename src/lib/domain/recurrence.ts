/**
 * Recurrence engine (spec §5).
 *
 * Templates are the durable objects; tasks are their disposable instances.
 * Two modes:
 *  - afterCompletion: completing an instance arms `nextSpawnAt` for the
 *    rollover of the app day `interval` after the completion's own app day
 *    ("come back X days after done" — the task stays gone until then).
 *  - weekly/monthly schedule: `nextSpawnAt` always holds the next cadence moment
 *    (rolloverHour on a due day).
 * The spawn sweep runs at app open/focus and at the 4am rollover, materializing
 * every template whose `nextSpawnAt` has passed.
 */
import { addDaysKey, appDayKey } from './time';
import type { List, RecurrenceMode, RecurrenceTemplate, Settings, Task, TaskDraft } from './types';

/** Month-add with clamping (Jan 31 + 1mo → Feb 28) — JS Date would overflow into March. */
function addMonthsClamped(d: Date, months: number): Date {
  const day = d.getDate();
  const target = new Date(d.getTime());
  target.setDate(1);
  target.setMonth(target.getMonth() + months);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(day, lastDay));
  return target;
}

/** The rollover moment that opens the app day `d` belongs to. */
function appDayStart(d: Date, rolloverHour: number): Date {
  const [y, m, day] = appDayKey(d, rolloverHour).split('-').map(Number);
  return new Date(y!, m! - 1, day!, rolloverHour);
}

/**
 * A spawn moment aligned to the rollover of its own app day. Identity for
 * anything this module arms now; for a rule armed by the older arithmetic
 * (completion moment + N days) it yields exactly what the current rule would
 * have produced, since adding whole days keeps the time of day — so the sweep
 * can heal an armed rule in place without knowing when it was completed.
 */
export function alignSpawnToRollover(ts: number, rolloverHour: number): number {
  return appDayStart(new Date(ts), rolloverHour).getTime();
}

/**
 * afterCompletion: the moment the next instance should appear; null for
 * scheduled modes.
 *
 * Day-granular and rollover-aligned: "N days after done" counts APP days
 * from the day the completion belongs to, and the copy arrives at that
 * day's rollover — so a daily task finished at 00:30 (still yesterday to the
 * app) is back at 04:00 today, not at 00:30 tomorrow (2026-09-07 report: a
 * task done just after midnight was missing from the day's list), and one
 * finished mid-afternoon is in tomorrow MORNING's list rather than arriving
 * mid-afternoon again. Months clamp like the scheduled modes do.
 */
export function scheduleAfterCompletion(
  tpl: RecurrenceTemplate, completedAt: Date, rolloverHour: number,
): number | null {
  const m = tpl.mode;
  // Chance mode re-arms the moment it completes — being immediately possible
  // again (at its base chance) is the whole mechanic (2026-08-20 ask).
  if (m.kind === 'chance') return completedAt.getTime();
  if (m.kind !== 'afterCompletion') return null;
  const dayStart = appDayStart(completedAt, rolloverHour);
  if (m.unit === 'months') return addMonthsClamped(dayStart, m.interval).getTime();
  const days = m.unit === 'weeks' ? m.interval * 7 : m.interval;
  dayStart.setDate(dayStart.getDate() + days);
  return dayStart.getTime();
}

/**
 * Local midnight of the Sunday starting the week of `d`'s APP day —
 * Sunday-first like every picker, and rollover-aware like every other piece
 * of day math here (review catch: bucketing the anchor by raw calendar date
 * put a Sunday-00:30 save in the wrong week — the user's clock said Sunday,
 * the app's day model still said Saturday).
 */
function weekStartOfAppDay(d: Date, rolloverHour: number): Date {
  const [y, m, day] = appDayKey(d, rolloverHour).split('-').map(Number);
  const x = new Date(y!, m! - 1, day!);
  x.setDate(x.getDate() - x.getDay());
  return x;
}

/** Whole weeks between two moments' app-day weeks. Math.round eats the ±1h a DST edge adds. */
function weeksBetween(a: Date, b: Date, rolloverHour: number): number {
  return Math.round(
    (weekStartOfAppDay(b, rolloverHour).getTime() - weekStartOfAppDay(a, rolloverHour).getTime())
      / (7 * 86_400_000),
  );
}

/**
 * The moment a weekly/monthly rule's start day begins (rolloverHour on that
 * day), or undefined when the rule has no start.
 */
export function startMoment(mode: RecurrenceMode, rolloverHour: number): number | undefined {
  if ((mode.kind !== 'weekly' && mode.kind !== 'monthly') || !mode.startDay) return undefined;
  const [y, m, d] = mode.startDay.split('-').map(Number);
  return new Date(y!, m! - 1, d!, rolloverHour).getTime();
}

/**
 * True when the rule's start day is a later app day than `now`'s: nothing
 * spawns until then, and a copy that is open now is set aside until it.
 */
export function startsAfterToday(mode: RecurrenceMode, now: Date, rolloverHour: number): boolean {
  if ((mode.kind !== 'weekly' && mode.kind !== 'monthly') || !mode.startDay) return false;
  return mode.startDay > appDayKey(now, rolloverHour);
}

/**
 * Weekly/monthly: the next spawn moment (rolloverHour on a due day), strictly
 * after `after`, and never before the rule's start day.
 */
export function nextScheduledSpawn(mode: RecurrenceMode, after: Date, rolloverHour: number): number | null {
  // Searching from just before the start makes the start day itself eligible.
  const start = startMoment(mode, rolloverHour);
  if (start !== undefined && start - 1 > after.getTime()) after = new Date(start - 1);
  if (mode.kind === 'weekly') {
    if (mode.weekdays.length === 0) return null;
    // Without an anchor there is no way to say WHICH weeks are on — treat as
    // plain weekly rather than let the on-week drift with the search date.
    const every = mode.anchorMs === undefined ? 1 : Math.max(1, mode.everyWeeks ?? 1);
    const anchor = new Date(mode.anchorMs ?? after.getTime());
    for (let i = 0; i <= every * 7 + 7; i++) {
      const c = new Date(after.getFullYear(), after.getMonth(), after.getDate() + i, rolloverHour);
      if (c.getTime() <= after.getTime()) continue;
      if (!mode.weekdays.includes(c.getDay())) continue;
      // ((x % n) + n) % n: weeksBetween goes negative when `after` sits
      // before the anchor week, and JS % keeps the sign.
      if (every > 1 && ((weeksBetween(anchor, c, rolloverHour) % every) + every) % every !== 0) continue;
      return c.getTime();
    }
    return null; // unreachable with a non-empty weekday set
  }
  if (mode.kind === 'monthly') {
    const wanted: Array<number | 'last'> = mode.days?.length ? mode.days : [mode.dayOfMonth];
    // Check this month and the next two — enough to skate past short-month
    // clamping — and take the EARLIEST of all wanted days that lies ahead.
    let best: number | null = null;
    for (let i = 0; i <= 2; i++) {
      const first = new Date(after.getFullYear(), after.getMonth() + i, 1);
      const lastDay = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
      for (const w of wanted) {
        const day = w === 'last' ? lastDay : Math.min(w, lastDay);
        const c = new Date(first.getFullYear(), first.getMonth(), day, rolloverHour);
        if (c.getTime() > after.getTime() && (best === null || c.getTime() < best)) best = c.getTime();
      }
    }
    return best;
  }
  return null;
}

/**
 * The identity of ONE occurrence of ONE template — deterministic, so two
 * devices sweeping the same due moment mint THE SAME row and the id-keyed
 * newest-wins merge collapses them into one. (2026-08-11 report: a daily
 * walk spawned twice, 1.7s apart, one per device at the 4am rollover —
 * skip-if-open cannot see a row the other device hasn't synced yet.)
 * dueAt comes from the SYNCED nextSpawnAt, so both devices agree on it.
 * Known residual: the dormant-template self-heal arms afterCompletion to
 * each device's own `now`, so simultaneous REGROWS can still differ — rare,
 * and bounded to that healing path.
 */
export function spawnId(tplId: string, dueAt: number): string {
  return `sp_${tplId}_${dueAt}`;
}

export interface SweepResult {
  drafts: Array<TaskDraft & { id: string }>;
  updates: Array<{ id: string; nextSpawnAt: number | undefined }>;
}

/**
 * Materialize every due template. Pure — the caller persists drafts and updates.
 *
 * `lists` gates on the template's HOME: an archived list is an abandoned one,
 * and its rules must fall silent with it (2026-08-12 report: archiving a list
 * did not stop its recurring tasks coming back). A silenced template keeps its
 * armed `nextSpawnAt` untouched, so un-archiving the list revives the rule on
 * the very next sweep — one catch-up copy, then back on cadence.
 */
export function sweepSpawns(
  templates: RecurrenceTemplate[],
  tasks: Task[],
  now: Date,
  settings: Settings,
  lists: List[] = [],
): SweepResult {
  const gone = new Set(lists.filter((l) => l.deleted || l.archived).map((l) => l.id));
  const res: SweepResult = { drafts: [], updates: [] };
  for (const tpl of templates) {
    if (tpl.paused || tpl.deleted || gone.has(tpl.listId)) continue;
    if (tpl.nextSpawnAt === undefined || tpl.nextSpawnAt > now.getTime()) continue;

    // Skip-if-open (spec §5): don't pile up "water the plants" while one is pending.
    const hasOpenInstance = tasks.some(
      (t) => t.recurrenceId === tpl.id && !t.deleted && t.completedAt === undefined,
    );
    if (!hasOpenInstance) {
      res.drafts.push({
        id: spawnId(tpl.id, tpl.nextSpawnAt),
        listId: tpl.listId,
        name: tpl.name,
        notes: tpl.notes,
        priority: tpl.priority,
        tagIds: [...tpl.tagIds],
        estimateHours: tpl.estimateHours,
        timeboxMinutes: tpl.timeboxMinutes,
        ...(tpl.alerts?.length ? { alerts: tpl.alerts.map((a) => ({ ...a })) } : {}),
        deadline:
          tpl.deadlineOffsetDays === undefined
            ? undefined
            : addDaysKey(appDayKey(now, settings.rolloverHour), tpl.deadlineOffsetDays),
        inProgress: false,
        recurrenceId: tpl.id,
      });
    }
    // Scheduled modes advance to the next cadence moment either way; afterCompletion
    // clears — completing the (existing or new) instance re-arms it.
    const next = nextScheduledSpawn(tpl.mode, now, settings.rolloverHour);
    res.updates.push({ id: tpl.id, nextSpawnAt: next ?? undefined });
  }
  return res;
}
