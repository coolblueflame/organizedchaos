/**
 * Organized Chaos domain types (spec §3).
 *
 * Conventions used across every entity:
 * - timestamps (`createdAt`, `updatedAt`, `notTodayUntil`, ...) are ms-epoch numbers
 * - calendar dates (`deadline`) are LOCAL 'YYYY-MM-DD' strings — deadlines are dates, not moments
 * - deletes are tombstones (`deleted: true`) so the future sync layer can merge them;
 *   `updatedAt` is stamped on every write and is the newest-wins merge key
 */

export type Priority = 'someday' | 'low' | 'medium' | 'high' | 'max';

/** Ascending order — index doubles as the comparable rank. */
export const PRIORITIES = ['someday', 'low', 'medium', 'high', 'max'] as const satisfies readonly Priority[];

/** someday=0 … max=4; higher wins everywhere priorities are compared. */
export function priorityRank(p: Priority): number {
  return PRIORITIES.indexOf(p);
}

export type SortMode = 'priority' | 'date' | 'tag' | 'custom';

/**
 * "Tell me if this isn't done by then": a push at a local time on every day
 * the task is owed, or once on a chosen app-day (see domain/alertSchedule.ts).
 */
export interface TaskAlert {
  /** Local wall-clock time, 'HH:MM'. */
  at: string;
  /** App-day 'YYYY-MM-DD' for a one-time alert; absent = daily. */
  on?: string;
  /** The user's own words for the notification; absent = a plain default. */
  text?: string;
}

/** Alerts a task or rule may carry. */
export const MAX_ALERTS = 3;

/** How tasks are ordered WITHIN a group (the group order itself is fixed). */
export type SubSort = 'smart' | 'alpha' | 'created' | 'newest';

interface Base {
  id: string;
  createdAt: number;
  updatedAt: number;
  /**
   * True wall-clock time of the last edit. `updatedAt` is the merge KEY, but
   * it is clamped upward (`max(now, current+1)`) — rows that came through the
   * import-timestamp repair sit decades in the future, so two devices editing
   * such a row from the same base both land on exactly `current+1` and TIE.
   * The 2026-07-29 max→medium reverts were this: Ben's phone re-priority tied
   * the repair's own stamp and half his edits lost the arbitrary content
   * tiebreak. This field carries the honest time so ties break on actual
   * recency instead. Optional: rows written before it existed lack it, and a
   * side with an editedAt beats one without (an edit under current code is
   * by definition more recent than one from before the field shipped).
   */
  editedAt?: number;
  deleted: boolean;
}

export interface List extends Base {
  title: string;
  /** Display grouping label on the home screen (imported from Things areas). */
  areaGroup?: string;
  /**
   * Manual position on the home screen, low to high, within its group
   * (2026-07-28 request: pin the important list up top, sink the cruft).
   * Absent on anything never dragged — those keep their existing order, which
   * is why the comparator has to treat "no order" as "stay put" rather than
   * as zero.
   */
  order?: number;
  /**
   * Born from an accepted bonus draw rather than typed by a person. Generated
   * lists live in their own trailing group on home, styled apart, and appear
   * only while they hold open work — a vessel, not a commitment.
   */
  generated?: boolean;
  /**
   * Archived: off the home screen, out of the randomizer, skipped by the
   * sweep and the sort views — but never deleted. Still searchable, still in
   * completed history, one tap to revive. The shape cruft should take when
   * deleting history feels wrong.
   */
  archived?: boolean;
  /** Behind the PIN (2026-08-01): contents hidden and undrawable while the
      app is locked. A privacy SCREEN, not encryption — the data itself is
      stored exactly like everything else. */
  locked?: boolean;
  /** Last sort mode used in this list's view (spec §6: remembered per list). */
  sortMode: SortMode;
  /** Last order used within this list's groups; absent = 'smart'. */
  subSort?: SubSort;
  /**
   * Optional local-time window ('HH:MM') during which the randomizer may draw
   * from this list; may wrap past midnight. Both must be set to take effect.
   */
  activeFrom?: string;
  activeTo?: string;
  /**
   * Weekday-aware windows (supersedes activeFrom/activeTo, which is still read
   * for older data). Each rule covers a set of weekdays and a time range.
   */
  hours?: import('./schedule').HoursRule[];
  /**
   * When the list is outside its window, let its MAX-priority tasks through
   * anyway — "off the clock, unless something's on fire."
   */
  urgentOverridesHours?: boolean;
  /**
   * Project deadline: the whole list should be finished by this local date.
   * Escalates every task in the list based on the list's TOTAL remaining
   * estimate rather than each task's own (spec §4, project escalation).
   */
  deadline?: string;
  /** Source Things project/area uuid — makes re-imports idempotent (spec §9). */
  thingsUuid?: string;
}

export interface Task extends Base {
  listId: string;
  name: string;
  /** Freeform markdown; imported Things checklists live here as `- [ ]` lines. */
  notes: string;
  /** Manual priority; deadline escalation may raise the effective value (spec §4). */
  priority: Priority;
  tagIds: string[];
  deadline?: string;
  estimateHours?: number;
  /** Set when a task is accepted from the randomizer; cleared only manually. */
  inProgress: boolean;
  /** "Not Today" snooze — excludes from the randomizer pool ONLY, until this moment. */
  notTodayUntil?: number;
  /**
   * Manual position within the list's CUSTOM sort (see domain/views.ts
   * customOrder). Absent until the first drag; new tasks join at the bottom.
   */
  order?: number;
  /**
   * A daily ritual's window (see domain/ritual.ts). Present = this task is a
   * standing daily thing rather than a one-off: it is never spawned, never
   * accumulates, and only enters the draw inside its window.
   */
  ritual?: import('./schedule').HoursRule;
  /** App-day key of the last time the ritual was done; absent = never. */
  ritualDoneDay?: string;
  /**
   * Multi-window rituals (2026-07-29): "drink water" wants several times a
   * day, "walk the dogs" has a few possible timeframes. When present this is
   * the truth and `ritual` is kept as a legacy mirror of windows[0] so a
   * not-yet-updated device still sees a ritual. Resolve via ritualWindows().
   */
  rituals?: import('./schedule').HoursRule[];
  /**
   * true = each window wants its own completion (the water). false/absent =
   * any one window satisfies the whole day (the dogs).
   */
  ritualPerWindow?: boolean;
  /** Per-window done-marks for per-window rituals: "<dayKey>#<windowIndex>". */
  ritualDoneSlots?: string[];
  /**
   * Which of today's done-marks were skips rather than completions
   * (2026-11-18 ask): a day key for a once-a-day ritual, a slot key for a
   * per-window one. A skip stamps the done-mark like a completion, so the
   * ritual stops being owed, but writes no history record. Only today's
   * entries are kept.
   */
  ritualSkips?: string[];
  completedAt?: number;
  /** The RecurrenceTemplate this task was spawned from, if any. */
  recurrenceId?: string;
  /** Original Things UUID — makes re-imports idempotent (spec §9). */
  thingsUuid?: string;
  /**
   * "Not triaged yet" flag: set on import and on manual creation, cleared the
   * moment the user deliberately opens the task or touches any field other
   * than its name. Drives the row dot and the randomizer's fill-in prompts.
   */
  needsReview?: boolean;
  /**
   * Completed work that came in from an import and shouldn't inflate the
   * scoreboard. It still lives in the app and still feeds the over-time
   * graphs — it just isn't counted as something YOU finished here.
   */
  importedHistory?: boolean;
  /**
   * Start of the CURRENT working stretch; set while in progress, cleared when
   * paused. Time only counts when you're actually working on something.
   */
  startedAt?: number;
  /** Time banked from earlier stretches, before the current one. */
  activeAccumulatedMs?: number;
  /**
   * Final tracked duration, written only when a task is completed while in
   * progress. Ticking something off the list without ever working on it (or
   * after pausing) records nothing — that time was never tracked.
   */
  activeMs?: number;
  /** Minutes to spend on it; set per task, or inherited from its template. */
  timeboxMinutes?: number;
  /**
   * Pushes if the task is still open at these times. An empty list means the
   * alerts were removed, which tells every device to cancel what the Worker
   * holds; absent means the task never had any.
   */
  alerts?: TaskAlert[];
  /** When the running timebox expires; absent when no timer is running. */
  timeboxEndsAt?: number;
  /**
   * Ids of tasks that must be finished before this one can be worked on
   * (2026-07-27 request). While any of them is still open the randomizer skips
   * this task, and each blocker is drawn at the priority of the work it is
   * holding up. See domain/blocking.ts.
   */
  blockedBy?: string[];
}

export interface Tag extends Base {
  name: string;
  /** Index into the 16-color preset swatch (spec §7). */
  colorIndex: number;
  /** Source Things tag/heading uuid — makes re-imports idempotent (spec §9). */
  thingsUuid?: string;
}

export type RecurrenceMode =
  /** "Come back X after completion" — spec §5. */
  | { kind: 'afterCompletion'; interval: number; unit: 'days' | 'weeks' | 'months' }
  /**
   * "Peppered in" (2026-08-20 ask): the task returns to the pool the moment
   * it completes, and the RANDOMIZER decides when it comes up — baseChance %
   * per roll on re-add, climbing perRollBoost % with every ACCEPTED draw
   * (see chanceRolls), resetting to base on completion. Chance-ONLY: these
   * never sit in a priority tier, so the numbers set here are the whole
   * story. Both are percent values (0–100).
   */
  | { kind: 'chance'; baseChance: number; perRollBoost: number }
  /**
   * Fixed weekly cadence; weekday numbers follow JS Date#getDay (0=Sunday …
   * 6=Saturday). `everyWeeks` stretches it to every-2nd/3rd/… week
   * (2026-08-06 ask); `anchorMs` marks a moment inside an ON week, since
   * "every 2 weeks" is meaningless without saying WHICH weeks. Both are
   * written only when everyWeeks > 1 — a plain weekly template keeps its
   * exact old shape, so unchanged rows stay canonical-stable in sync and
   * old app code degrades to plain weekly rather than misreading.
   *
   * `startDay` (weekly and monthly, 2026-11-18 ask) is an app-day key
   * ("YYYY-MM-DD") before which the rule never spawns. On an every-Nth-week
   * rule the editor also writes it into `anchorMs`, so the start's week is an
   * on-week. Written only when the user sets one.
   */
  | { kind: 'weekly'; weekdays: number[]; everyWeeks?: number; anchorMs?: number; startDay?: string }
  /**
   * Fixed monthly cadence; 1–31, clamped to the month's length when it
   * overshoots. `days` (2026-08-06 ask) supersedes dayOfMonth when present
   * and may include 'last' for the true month end; dayOfMonth is still
   * written (first numeric day, or 31 when only 'last' — which clamps to
   * roughly the same days) so old readers degrade gracefully.
   */
  | { kind: 'monthly'; dayOfMonth: number; days?: Array<number | 'last'>; startDay?: string };

export interface RecurrenceTemplate extends Base {
  listId: string;
  name: string;
  notes: string;
  tagIds: string[];
  priority: Priority;
  estimateHours?: number;
  mode: RecurrenceMode;
  /**
   * Chance mode only: how many accepted draws this template has sat through
   * since its task last completed — the "+N% per roll" climb. Lives on the
   * SYNCED row (Ben's 2026-08-20 pushback: accepting already syncs, so the
   * climb should travel too); the increment rides the accept's own push.
   * Newest-wins can drop an increment when two devices accept before
   * syncing — a rounding error for a mechanic about vibes, not ledgers.
   */
  chanceRolls?: number;
  /** When set, spawned tasks get `deadline = spawn day + offset` (spec §5). */
  deadlineOffsetDays?: number;
  paused: boolean;
  /** Default timebox handed to each spawned instance. */
  timeboxMinutes?: number;
  /** Alerts handed to each spawned instance. */
  alerts?: TaskAlert[];
  /** Rolling average of how long instances actually take, and the sample count. */
  avgActiveMs?: number;
  completedInstances?: number;
  /** Next moment the spawn sweep should materialize an instance; unset = not armed. */
  nextSpawnAt?: number;
  lastSpawnedTaskId?: string;
  /** Source Things repeating-template uuid — makes re-imports idempotent (spec §9). */
  thingsUuid?: string;
}

export interface CurrentTaskRef {
  taskId: string;
  acceptedAt: number;
}

export interface Settings {
  /** Assumed focus hours available per day per task — drives deadline escalation. */
  hoursPerDay: number;
  /** Width (in days of slack) of each escalation band below max. */
  slackBandDays: number;
  /** Local hour at which the "app day" rolls over (spec §3: the 4am rule). */
  rolloverHour: number;
  /** Completing the current task immediately draws + accepts the next one. */
  autoSelectNext: boolean;
  /** Last list used from quick add, so capture always lands where you left it. */
  quickAddListId?: string;
  /** Salted SHA-256 of the lock PIN. Synced so one PIN unlocks every device. */
  lockPin?: { salt: string; hash: string };
  /**
   * The timebox alarm scheduler (a tiny Cloudflare Worker; tools/alarm-worker).
   * Optional by design: unset, timeboxes behave exactly as they always have —
   * the app must never depend on the one hosted piece it has.
   */
  alarmWorkerUrl?: string;
  alarmWorkerSecret?: string;
  /**
   * Self-hosters only: overrides the app's built-in VAPID public key when
   * subscribing to push. Subscriptions are cryptographically bound to this
   * key, so it must match the private key on YOUR reminder workflow / alarm
   * Worker — and changing it means re-enabling reminders on every device.
   */
  vapidPublicKey?: string;
  /**
   * How the Recurring screen arranges its rules (see domain/recurringOrder).
   * Synced like any preference: an order you chose once should still be
   * there tomorrow, and on the other device.
   */
  recurringSort?: 'list' | 'alpha' | 'next' | 'kept';
  /**
   * Vacation mode (2026-08-19 ask): the randomizer ignores every list's
   * scheduled hours until this is turned back off. Synced like any setting —
   * a vacation is a fact about the person, not about one device. Off/unset =
   * hours behave as always.
   */
  ignoreListHours?: boolean;
}

export const DEFAULT_SETTINGS: Settings =
  { hoursPerDay: 1, slackBandDays: 3, rolloverHour: 4, autoSelectNext: false };

/** What callers provide to create a task; base fields are stamped by the storage layer. */
export type TaskDraft = Omit<Task, 'id' | 'createdAt' | 'updatedAt' | 'deleted'>;
