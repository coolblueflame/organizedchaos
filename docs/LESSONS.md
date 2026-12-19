# Organized Chaos: what we learned building it

The working knowledge behind the code: invariants that aren't obvious from one file, rules
bought with real bugs, and decisions Ben has already made. Read this before changing the
draw, sync, alarms, delight engine or e2e suite. `docs/HANDOFF.md` has where everything lives
and the current state; the design spec is `docs/superpowers/specs/2026-07-26-organized-chaos-design.md`.

Spoiler-free on purpose: delight content (story, secrets, surprises) is never described here.

## 1. Process

### Gates, in this order, after the last file change
1. `npx svelte-check --threshold error` (vitest doesn't typecheck what svelte-check does; it
   also catches a missing import that a fx `try/catch` would otherwise swallow).
2. `npx vitest run`. Read the **Test Files** line too: a suite that fails to *load* (syntax
   error) doesn't show up in the "N passed" count.
3. `npm run build`. Playwright serves `dist/` through `vite preview` with
   `reuseExistingServer`, so e2e after a source edit without a rebuild tests **stale code**.
4. `npx playwright test --workers=2` (more workers gets killed by macOS memory pressure when
   Unity/Rider/browsers are open). Read the `N passed / N failed` lines. Never pipe through
   `tail` and trust the exit code: that's tail's.

If timing-sensitive tests (`scale.test`, `importScale.test`) fail, run `uptime` before
debugging: load from a Unity build once faked five failures. Don't commit on a contended run.

Known pre-existing flake: `sync.spec` "wiped device rehydrates" can fail under full-suite load;
re-run alone before suspecting a diff.

### After pushing
- Get the full SHA with `git rev-parse HEAD` (never type or extrapolate one; short SHAs match
  nothing in `gh run list --commit`).
- Find the run **for that SHA**: `gh run list --commit <full-sha>`. `--limit 1` at launch time
  grabs the previous run if the new one hasn't registered yet.
- No run registered after a few minutes? Check `gh api repos/<owner>/<repo>/commits/<sha>/check-suites`:
  empty means GitHub dropped the push event. Recover with a new push or
  `gh workflow run deploy.yml`; don't wait.
- A run CANCELLED by the next push's concurrency group isn't a failure; the later run covers it.
- Confirm the live page serves the same `assets/index-*.js` as local `dist/`
  (`curl -s https://coolblueflame.github.io/organizedchaos/ | grep -o 'assets/index-[^"]*\.js'`).
  Template literals rarely survive minification whole; grep literal chunks if you grep at all.

### Tests must have teeth
- For a fix, see the new test **fail** against the old code before trusting it. Do teeth
  surgery with exact-string replacements, verify file state between steps, and remember that a
  teeth run whose build failed ("webServer not able to start") proves nothing.
- Pair every "does not happen" assertion with a "does happen" one: a negative test can pass
  because the harness never could have fired (a stubbed `globalThis.Notification` vs a module
  that checks `'Notification' in window`).
- When two mechanisms are each sufficient (app-day arming and the sweep's realignment), honest
  teeth disable both.
- Never restore a teeth experiment with `git checkout -- <file>` on a file with other
  uncommitted work.

### Investigating
- **Measure before theorising.** A slow scan was 20ms and the DOM was the whole problem
  (twice). A "story too slow" report survived three pacing retunes because the sim modelled a
  code path the app didn't have: when a sim and the field disagree, diff the sim's assumptions
  against the real code. A "started tasks never come up" report was population dilution, found
  by measuring the live library, not the plausible list-hours theory.
- **Read the real data** when stats or behaviour look wrong (`gh api` on the data repo's
  shards and commit history). Fixtures never model repaired-data oddities. Privacy rules for
  that: task titles only, never notes; never open locked or private lists; never echo the
  settings blob (it holds the alarm secret); never repeat template or task names in chat or
  commits.
- **Circumstances in Ben's reports are gold** ("app was open 10s", "one Mac, phone unused").
  They acquit theories. When a symptom survives two real fixes, re-read the whole path
  assuming those fixes work.
- When "fixed" is re-reported, the diagnosis was incomplete: go to real data or ask for a
  screenshot before theorising again.
- Probe flaky e2e state with a throwaway spec (dump `isVisible`/IndexedDB/`activeElement`)
  rather than reasoning. Attribution: stash your changes, run twice clean, unstash.
  `--repeat-each` under full parallelism reproduces what solo runs never do.
- Default to solo investigation. Two subagent fleets once burned ~5M tokens, hit Ben's limit
  and lost their results; the bug then took ten minutes reading three files. If agents are
  ever justified: at most a few, and have them write findings to files.

### Commits and communication
- Message via a file: `git commit -F <file>`; `git -C <path>` instead of `cd`.
- Generic messages for delight content ("content: the Nth harvest"). Never describe content.
- Anything shipped that needs Ben's hands (a Worker deploy, a secret, a dashboard) gets an
  explicit, repeated reminder until he confirms it; a one-time mention scrolls away.
- Device-only behaviour (iOS keyboard, permission prompts, Safari date shadow DOM) is
  "verify on your device", never claimed.

## 2. Architecture invariants

### Draw precedence (domain/randomizer.ts)
MAX-priority owed ritual > day queue > other owed rituals > peppered tasks > tiers.
Inside the winning tier: due-today-or-overdue and started > due > started > the rest, random
only among ties (`tierOrder`). The day queue is exempt from list hours, the work-period fit and
ritual windows (queueing is explicit intent); it is still gated by not-today, blockers, session
skips, locked lists and filters. A "not now" on a queued task keeps it queued; the skip is
remembered per device for the app-day (`queueSkips`). Archived, locked, blocked, off-hours and
not-today all fold into exclusions. Priority lifts (blocking, project deadlines, rituals) merge
by fixpoint relaxation; DFS+memo was order-dependent and cycles are reachable via sync.
Someday is the lowest tier, drawn only when everything above is empty.

### Domain rules
- "Not today" is a draw-only snooze until the rollover (4am by default); the sweep's "later"
  uses the same field.
- Rituals never complete: day slots are stamped and a completed copy is written as history.
- Recurrence: `afterCompletion` arms `nextSpawnAt` at the **rollover** of
  (app-day of completion + N), so a task done at 00:30 comes back in the morning list. The
  sweep self-heals dormant templates to the next rollover (deleting a rule's copy means "not
  today", not "regrow now"). Arming-if-unarmed is decided and written in one transaction
  (`armTemplateIfUnarmed`); a sweep in the mirror-patch gap once re-armed a 3-day rule for
  tomorrow. Finishing a copy saves the task and its rule's next spawn in one transaction
  (`Repo.completeTask`): as two writes, an app closed in between brought an N-day rule back the
  next morning.
- Spawn ids are deterministic (`spawnId(tplId, dueAt)`), so two devices sweeping at the same
  rollover mint the same row and the merge collapses them.
- Peppered (chance) rules are drawn only by their chance, never in tiers, except when they're
  all that's eligible. The climbing counter is synced on the template (`chanceRolls`) and ages
  once per accepted draw.
- Archived lists' templates don't spawn; unarchiving gives one catch-up spawn.
- Checklists are `- [ ]` lines in notes; the text is the storage.
- Week boundaries and day pickers are Sunday-first everywhere.
- Vocabulary: "complete" finishes a task, "done" closes a pane.
- Tracked work under 10s (`MIN_TRACKED_MS`) records nothing: a near-zero sample lies to the
  template averages. "Already did this one" completes without tracking for the same reason.
- Estimates: a bare number means hours; a bare number of 10 or more offers "meant minutes?".

### Sync (src/lib/sync)
- Files: `active.json` (lists, tags, templates, singletons), `tasks-<0..15>.json` (open tasks,
  sharded by FNV-1a of the id), `logbook-<year>-<0..7>.json`, `meta.json` (schema gate; a
  newer schema fails loudly). Contents API with sha optimistic concurrency; files over 1MB fall
  back to the git blobs endpoint (gate on empty `content`). A FileCache skips files whose sha
  didn't move. Orphaned logbook files are rewritten empty, never deleted (a wrong delete would
  take live rows). Sync lists only root-level `.json` files; folders in the data repo are
  ignored.
- Merge: entity newest-wins by `updatedAt`; tie → tombstoned/completed side → `editedAt` →
  canonical-content coin flip both sides agree on. Compare canonically everywhere (key order is
  layout, not content).
- Stamps: `max(now, current + 1)` everywhere. About 2.4k imported rows carry 2050s stamps by
  design (a repair that had to outrank stale device copies); a stamp in the future means
  "already gone" in history reconstruction.
- `replaceAll` re-runs `supersedes()` per row at write time. Any read → await → write-back over
  shared state must re-apply the merge rule at write time.
- `merge.ts` `sameAs()` enumerates fields explicitly: a new synced field must be added there or
  it never saves or pushes.
- Settings sync sparse (only explicit choices; defaults applied at read).
- Delight progress merges union + max; unlocks carry ownership clocks (`unlockGrants` /
  `unlockRevokes`, newest wins, `resolveHeldUnlocks` is the one rule). Git-reverting the data
  repo can never fix delight state; devices re-upload it.
- Ledgers that can't be wrong twice (burden snapshot): per-day earliest reading wins, and a
  synced device must have pulled since the day began before recording.
- The app mirror holds living rows only; tombstones exist on disk and in sync.
- Async-loaded stores must not save their placeholder (guard `persist()` until loaded) and UI
  that reads absence as "never happened" waits for the load.
- A max-merge ledger can't delete: a value someone may want gone lives under one key whose value
  packs stamp + answer.

### Locked lists
A privacy screen, not encryption. Every surface that renders a task name gates on the lock
(`withoutLocked`, `lockedListIds`, `lockedTaskIds`). Audit method: grep `src/lib/ui` for those
helpers and diff against files rendering `.name`. OS notifications (digest, timebox) never name
a locked list's task regardless of session state, since they render on the lock screen.

### Reminders and alarms
- Morning digest: the data repo's Action runs `tools/reminders/send.mjs` from this repo daily.
  Once real subscribers exist, manual dispatches are real sends; the dispatch input defaults to
  dry run. The Contents API can't write workflow files without `workflow` scope: push data-repo
  workflow changes over an SSH clone.
- Timebox alarms: `tools/alarm-worker` (Cloudflare Worker + Durable Object per task). Changes
  there do **not** ship with the app; Ben deploys with
  `cd tools/alarm-worker && npx wrangler deploy --name organizedchaos-alarms`. Secrets are set by
  Ben (an automated classifier blocks Claude from piping key material); hand him flat `!`
  commands.
- The client computes a diff (wanted vs what the server may hold), never per-call-site hooks:
  `timeboxEndsAt` is written from many places.
- The ledger is pessimistic and persisted: entries are written **before** the request (a
  keepalive POST can land without the client seeing the response) and survive reloads.
- Retry loops on a timer need backoff, a terminal state and a rate cap from day one: a 1 Hz
  sweep once turned one refused request into 86k Worker requests a day. A failed schedule never
  delays a cancel. Cache successes, retry failures (a cached negative is a session-long outage).
- Anything that must fire as the user leaves needs `visibilitychange` → hidden plus fetch
  `keepalive`.
- One owner per box: the in-app watcher skips its system banner when the page is visible or a
  confirmed push is booked for that exact deadline. A shared notification tag collapses the
  tray but iOS still alerts per `showNotification`.
- Task alerts ride the same Worker (`kind: 'alert'`, class `TaskAlert`) and the same diff
  posture (`state/taskAlertPush.svelte.ts`, ledger `oc-task-alerts-told`). `alerts: []` means
  "removed, every device must cancel"; absent means the task never had any. The Worker re-arms
  daily alerts itself; the app sends `settled` days, which the Worker only ever adds to. A
  remove never waits on a push subscription. Without a Worker, `ui/alertWatch.svelte.ts` raises
  alerts while the app runs. A repeating copy's alert can't fire before the app's spawn sweep
  has created that day's copy.
- No scheduled local notifications exist on the web (Notification Triggers was abandoned by
  Chrome, never in WebKit). Push delivery measured at under a second from a pocketed phone.

### Performance at Ben's scale (tens of thousands of rows with history)
- Any view rendering one component per task goes through a budget (`ui/lazyReveal.ts`; search
  capped at 50; the queue mounts 80 rows, then 80 more each time its end nears). Budgets grow
  toward a deep-linked row.
- Full-library scans in `$derived` work on `$state.snapshot(tasks)`; proxy traps cost seconds
  on a phone.
- Time-derived state rides `ui/clock.svelte.ts` (shared tick), never a frozen `new Date()`.
- When one search path is slow and another fast, diff them: debounce + a pure domain function
  + a single pass.

## 3. Svelte, layout and iOS
- `$state` proxies can't reach IndexedDB (DataCloneError): snapshot at choke points.
- The mirror mutates in place: undo closures capture fields **before** the patch. Undo arms
  **before** the mutation. Redo closures use silent primitives (no toasts, no delight).
- `autofocus` is a no-op on inserted elements: use `use:focusOnMount`. iOS opens the keyboard
  only for `focus()` in the tap's own turn: synchronous paths, `navigateNow` for
  tap → navigate → type.
- Never postpone a `select()` on a field the app focused itself: timers run late on a busy phone,
  and a select landing between two letters makes the next one replace the rest.
- Blur handlers guard "is this still mine": teardown blur fires into the next session.
- Claim a draft before any await (Enter + blur double commits).
- Any field that parses and saves on input keeps a local draft or it fights the hand. Date
  fields commit on blur: iOS writes today's date into an empty date input the moment the picker
  opens.
- `{#each}` keys must be unique (S M T W T F S throws). Parameterized screens render under
  `{#key param}`.
- Svelte delegates keydown at the root: beat document listeners with `onkeydowncapture`.
- Moving an input into a component orphans the parent's scoped styles: the component dresses
  itself, parents constrain via `.x :global(input)`.
- Every `:hover` behind `@media (hover: hover)`. Every `background: none` button sets `color`
  explicitly (UA default is black on our dark background; the dice button was invisible for
  weeks and click tests never noticed: there's a contrast e2e now).
- `@media (pointer: coarse)` inputs at 16px `!important` (prevents iOS zoom; the
  `!important` is load-bearing).
- Full-screen fixed layers: size with `inset: 0` (boxes) or `100%` (canvases), never
  vh/vw/dvh. On the installed iPhone app 100vh is short by the safe-area inset. Clear canvases
  by their own buffer size, not `innerWidth/innerHeight` at clear time.
- Never transition `filter` on an element whose content repaints (iOS composites a black
  square). Draw glows as real elements.
- A scheduled rAF is not a running loop: iOS drops queued callbacks across suspend.
- Icons are drawn glyphs (`ui/Glyph.svelte`), never emoji or typed characters in dense UI;
  adding one needs both the branch and the `GlyphName` union. Emoji are fine in content.
- Features can be unfindable two ways: unrenderable (black on black) or worded for the wrong
  platform (phone words on desktop).

## 4. E2E rulebook
- Settle, then assert, for negatives ("did not navigate", "still shows X"): a poll can pass
  before the change lands. Pin both bounds of a position (negative y is "above 150").
- `count()`/`getAttribute()`/`allTextContents()` don't wait: `waitFor()` first.
- `toBeVisible` passes for offscreen elements: assert the bounding box. `mouse.wheel` returns
  before the scroll lands: poll `scrollY`.
- Expanded-row names are input values: `toHaveValue`. Undo toasts contain task names:
  `getByText(..., { exact: true })`.
- After a batch action, wait for the toast before Ctrl+Z (the toast is the "undo armed" signal).
- The draw between N tasks is random: capture the drawn name. Wait out the scramble reveal.
- `page.goto('#/x')` doesn't reload; IndexedDB fixtures need `reload()`. A `goto('./')` from a
  hash route full-reloads on WebKit (and resets the in-memory unlock).
- Clock: `page.clock.setFixedTime` after boot needs `window.__ocTickClock()`; don't reload
  after mocking (WebKit loses mocks). The draw's accept settles behind an animation timer:
  wait for the current card before `fastForward`. Any "always" ritual window is still
  wall-clock-coupled at midnight: pin the time.
- Visibility-gated sweeps: `bringToFront()` and poll `visibilityState === 'visible'` before a
  synthetic `visibilitychange`.
- Gestures: check the product's `pointerType` guards first. `page.mouse` and a finger are
  different code paths; dispatch touch-type PointerEvents (bubbling) on the element.
- CI gates Chromium; `layout.spec` is WebKit-only (iPhone 15, zero safe-area insets), so 320px
  regressions need a local WebKit run. Playwright WebKit isn't real Safari for date inputs.
- Playwright's WebKit on Windows has no `time` input (it falls back to a text box), so a fill can
  append instead of replace: set ritual times with `setRitualTimes` (`e2e/ritualTimes.ts`), which
  also asserts the values. The Windows clipboard returns CRLF for every line break.
- A row leaving the screen means the mirror changed, not that the save landed. Before a `reload()`
  that depends on it, poll IndexedDB for the write.
- Test seams: `localStorage.OC_EGG_FORCE=<id>` (one-shot; delight is silent under webdriver
  otherwise; `selfcare` / `selfcare-timed` force a bonus draw), `OC_MOMENT`, `OC_SEASON`,
  `OC_SPARKLE`, `OC_DUEL_DICE`, `window.__ocTickClock()`, `window.__ocBurstsEmitted()`.

## 5. Delight engine mechanics (no content)
- Pools: entries at most 200 characters; minimum sizes enforced by `registry.test.ts`; exact
  duplicates fail the suite. Read pools as a user before adding: semantic restatements are what
  readers experience as repeats. Grep the topic word first.
- Text pools are dealt, not rolled (`eggs/freshPick.ts`, device-local bags): independent picks
  repeat fast even over large pools. Moments keep the plain roll.
- Content lines never open with an emoji (the card supplies the icon). No em dashes in
  player-facing copy.
- Story beats are order-bound (ids and saved stage are indices): rewrite in place, never
  insert, remove or reorder. Beats never claim the reader just did something; real events get
  their own entries. A beat needs acknowledgement (OK) to advance; an unacknowledged beat is
  re-told on boot.
- Any sole-voice event needs a cooldown or daily cap, or it becomes the register of a heavy day.
  New events need a default chance and, if bursty, a gap entry. Tests disabling the governor
  need `eventGapMs: {}, maxPerDayByEvent: {}`.
- Earned unlocks are guaranteed (never a roll); grant and show both happen. A flow-granted
  unlock goes in `DIRECT_GRANTS` in `registry.test.ts`. Every moment must be drawn by
  `DelightLayer` (a guard test checks).
- Self-care lines that name a length ("thirty seconds", "two-minute", "for a minute") arrive
  timeboxed (`domain/spokenDuration.ts`); write the unit if a line should be boxed, and keep it
  between 10 seconds and 30 minutes.
- Walking around the app never summons delight; completions, the big button and app open do.
- Telling Ben content he has already seen is fine; the rule protects unseen content.

## 6. Ben's decisions on record (don't re-propose unless he raises them)
- Assume shipped work is device-verified good unless he reports otherwise; silence is success.
  His field reports preempt queued work.
- Ask before building anything that changes how he uses the app.
- Push straight to `main` in this repo. The data repo is read or written only with his explicit
  yes each time (see `CLAUDE.md`).
- Don't touch the Things import's recurrence mapping (it drops every-N-weeks intervals): he has
  hand-tuned everything since import and doesn't want a re-import altering tasks.
- The native app wrapper is ruled out (it would break Web Push and the deploy rhythm).
- Rule-bound task edits (name, priority, estimate, tags, timebox, list, notes) nudge "make the
  rule match", never auto-push; `domain/ruleDrift.ts` holds both the check and the patch.
  Notes compare with every checkbox unticked (ticking is not drift, adding an item is), and the
  rule takes them unticked. A copy's deadline never nudges (the rule holds an offset, not a date).
- A candle emoji on ritual lines stays (frequency was the issue, now capped).
- Burden numbers are accurate to the minute; small wins are celebrated.
- Sticky route headers are the mobile "way home" (chosen over a home button).

## 7. Things import (tools/extract_things_from_backup.py, docs/BEN-IMPORT-SETUP.md)
- Dates are bit-packed (`y<<16 | m<<12 | d<<7`); timestamps are per-value dual-epoch (threshold
  1.1e9); recurrence rules are XML plists; heading-parented tasks have `project = NULL`.
- Areas, Inbox and tags floor-stamp at 1 (Things has no modification dates for them).
- Re-imports preserve app-only fields, prior completion beats incoming open, and imported
  history is reconciled every time.
- Only ever import Ben's own Things data; a Things database found on a work machine is
  read-only test data.
