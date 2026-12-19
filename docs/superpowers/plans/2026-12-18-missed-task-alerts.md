# Missed-task alerts: plan (not built)

**What this is:** a task can carry an alert time. If the task is still not done when that time
comes, a push lands on the phone: a heads-up ("this is due soon, wrap up") or a nudge late in the
day ("did you remember?"). Queued 2026-12-18 at Ben's request; build only when he says so.

**Size:** L. Roughly two to three sessions: a Worker change Ben deploys, a client diff, an
editor field, tests. Review about 45 minutes, mostly the Worker and the open decisions below.

## Decisions for Ben before building

Each has a recommendation; the plan below assumes it.

1. **Which tasks can have an alert?** Recommended: daily rituals and ordinary tasks (one-offs and
   repeating copies). A repeating rule carries the alert so every copy gets it, and the
   "make the rule match" bar (`domain/ruleDrift.ts`) covers it.
2. **What the alert says.** Recommended: an optional message Ben types per task ("Wrap up, X is
   due at 6"), falling back to a plain line built from the task name. Ben writes his own words;
   the fallback wording goes to him for approval before it ships.
3. **How many alert times per task.** Recommended: a list, so one task can have a heads-up and a
   late nudge. The editor starts with one row and an "add another" link.
4. **When an ordinary task counts as owed.** Recommended: every app-day it is open, unless it is
   snoozed (Not Today) or its deadline is still in the future and Ben ticks "only from the
   deadline day". A ritual is owed on its window days until done or skipped that day.
5. **Snooze from the notification** ("remind me in 15 minutes"): left out of v1. Whether iOS
   web push shows action buttons is unverified; check Apple's current docs before offering it.

## Why the existing timebox alarm isn't enough

The timebox Worker (`tools/alarm-worker`) holds a one-shot alarm per task, set by the device
that started the box. Missed-task alerts differ in three ways:

- **They repeat.** A daily ritual's alert must fire on a day the app was never opened, so the
  Worker re-arms itself for the next owed day rather than waiting for a client to schedule it.
  (Setting a new alarm from inside `alarm()` is how Durable Objects repeat, per Cloudflare's
  docs; confirm against the current docs before relying on it.)
- **Any device can finish the task.** The cancel must work from whichever device completes it,
  without knowing who scheduled it. So a cancel is keyed by task and app-day, not by a device's
  ledger.
- **Every device with push should hear it**, not just the one that set it. The object keeps a
  set of subscriptions, and each device adds its own.

## Design

### Data (synced, so `merge.ts` and the Things import's preserved fields must list it)
- `Task.alerts?: Array<{ at: 'HH:MM'; text?: string; fromDeadline?: boolean }>`
- `RecurrenceTemplate.alerts?`, the same shape, copied to each spawned copy and compared in
  `ruleDrift.ts`.

### Worker (`tools/alarm-worker`, a new Durable Object class `TaskAlert`, one per task)
State: the alert times, IANA time zone, rollover hour, weekdays (rituals) or "every day",
subscriptions, and the app-days already settled (done or skipped).
- `put`: replace the times and rules, and add the caller's subscription. Re-arm for the next
  owed moment.
- `settle(dayKey)`: today is done; skip today's remaining alerts.
- `remove`: drop everything (alerts removed, task deleted, or a one-off completed for good).
- `alarm()`: if the day isn't settled, push to every subscription (dropping ones that answer
  404/410), then re-arm. Notification tag `task-alert`.
- A new `[[migrations]]` entry with `new_sqlite_classes = ["TaskAlert"]`; the timebox class is
  untouched.
- Next-fire computation is a pure function (time zone, rollover hour, weekdays, settled days),
  unit-tested apart from the Worker.

### Client
- `domain/taskAlerts.ts`: pure "what should the Worker hold" from tasks, rules, settings and
  today. It's a diff against a persisted ledger, the same pattern as `domain/alarmPlan.ts`, never
  hooks on the call sites (completion is written from many places).
- `state/taskAlertPush.svelte.ts`: runs the diff after every save and sync and on
  `visibilitychange` → hidden, with `keepalive`, backoff, a terminal state and a rate cap from day
  one (the LESSONS rules from the 86k-requests incident apply as-is).
- Settling is sent by any device that sees a task done for the app-day, not only the device that
  finished it. It's idempotent, so repeats cost nothing.
- Without a Worker configured: an in-app banner, plus a system notification while the page is
  alive, as the timebox watcher does. The editor says alerts need reminders set up.
- A locked list's task is never named in the push: it renders on the lock screen. The fallback
  line says "a task in a locked list", and Ben's custom text is not used for locked lists either.

### Editor
An "alert if not done by" row in the task editor, beside the ritual and repeat rows: a time
input, an optional message, and "add another". On a repeating copy, the drift bar offers to copy
it to the rule.

## Known gap, stated up front
A repeating copy only exists after the app has run its spawn sweep that day. If the app isn't
opened on a day a new copy is due, that copy's alert can't fire. Rituals don't have this gap: the
Worker re-arms them itself. Closing it would mean the Worker knowing the repeat rules; that is a
v2 question.

## Tests
- Unit: next-fire across time zones, DST changes and the rollover hour; the owed-today rule; the
  client diff (schedule, settle, remove, and a cancel never delayed by a failed schedule).
- E2E with a stubbed Worker: set an alert, tick the task, see the settle request; remove the alert,
  see the remove; a locked list's alert payload carries no name.
- A real push from the deployed Worker to Ben's phone, before calling it done.

## Ben's steps (when built)
- Deploy the Worker: `cd tools/alarm-worker && npx wrangler deploy --name organizedchaos-alarms`.
- On the phone: open the app once after the deploy, so it registers its push subscription with
  the new alerts.
