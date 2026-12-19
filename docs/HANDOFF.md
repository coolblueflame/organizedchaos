# Organized Chaos: handoff

Everything needed to pick the project up on a new computer or in a new Claude session.
Claude Code session history and Claude's local memory files don't travel; this repo does.
Read `CLAUDE.md` (working agreement) and `docs/LESSONS.md` (invariants and lessons) next.

## Where everything lives

| Piece | Where | Runs on |
|---|---|---|
| The app | this repo, `coolblueflame/organizedchaos` (public), branch `main` | GitHub Pages, deployed by `.github/workflows/deploy.yml` on every push to `main` |
| Live site | https://coolblueflame.github.io/organizedchaos/ | GitHub Pages |
| Sync data | `coolblueflame/organizedchaos-data` (private, never make it public) | GitHub Contents API, with a fine-grained token stored in the app (`docs/BEN-PAT-SETUP.md`) |
| Morning reminder digest | the data repo's `.github/workflows/reminders.yml` (daily, early morning), running `tools/reminders/send.mjs` from this repo | GitHub Actions; VAPID private key in the data repo's Action secrets |
| Timebox alarms | `tools/alarm-worker`, a Cloudflare Worker named `organizedchaos-alarms` on Ben's Cloudflare account (setup in its README) | Cloudflare; last deployed 2026-08-23, nothing under `tools/alarm-worker` has changed since |
| Design spec and phase plans | `docs/superpowers/specs/`, `docs/superpowers/plans/` | |
| Things import | `tools/extract_things_from_backup.py`, `docs/BEN-IMPORT-SETUP.md` | |
| Delight plans (spoilers) | outside this repo by design; see "Claude's notes" below | |

Nothing about the app, its sync, its reminders or its alarms depends on a particular computer
or Claude account.

## Setting up a new computer

1. `gh auth login` (pushing to `main` and checking CI by SHA both use `gh`).
2. Clone: `git clone git@github.com:coolblueflame/organizedchaos.git`
3. `npm ci` (CI uses Node 22; Node 26 also works locally).
4. `npx playwright install chromium webkit` (the e2e suite runs Chromium and WebKit as
   iPhone 15).
5. Run the gates once to confirm a clean baseline (see `CLAUDE.md`): no failures, on macOS or
   Windows.
6. Only when the alarm Worker needs a deploy: `cd tools/alarm-worker && npm ci && npx wrangler
   login`, then `npx wrangler deploy --name organizedchaos-alarms`. Ben runs this on his
   Cloudflare account.
7. Only when working on the data repo's workflows: clone it over SSH (the app's token can't
   write workflow files).

## Current state (2026-12-17)

- Development moved to Windows; the full gates pass there (Chromium + WebKit iPhone 15).
- Latest work (all at Ben's request):
  - 2026-12-17: the order within a list's groups is remembered per list and synced, like its main
    sort. Fixed on the way: a repeat's schedule could be lost if the app closed right after the
    tick; the first letters of a new task could vanish on a busy phone; a Things re-import could
    drop a list's lock.
  - 2026-12-10: the elapsed readout counts seconds up to 59s, then floors minutes like a
    stopwatch (the estimate verdict compares the minutes shown, so the numbers add up);
    self-care bonus draws that name a length arrive with that timebox.
  - 2026-12-01: winter scarf position; trivia a little more often with a bigger deck; no em
    dashes in player-facing lines; Wrapped headliners per list and more sections.

## Open items

Waiting on Ben:
- **Effects cut off at the bottom on iOS** (reported 2026-11-05, Home Screen app). Not
  reproduced: replaying the effect after launch and after keyboard open/close covered the
  screen. Needs a screenshot plus what was happening when it fired (just launched? keyboard
  just closed? mid-scroll?). Lead, unverified: iOS 26 standalone apps can leave the viewport
  shifted after the keyboard. Candidate fix: oversize the moment overlay past the edges.
- **Feature ideas proposed, not built** (they change the workflow, so they need a yes first):
  a "hide until" date for one-off tasks; a nudge when a repeat keeps getting skipped; an
  upcoming-repeats view.
- **Missed-task alerts** (built 2026-12-19 from
  `docs/superpowers/plans/2026-12-18-missed-task-alerts.md`, decisions at its top): the editor's
  alert rows, the sync to the Worker, and the in-app fallback are in place. Before shipping, Ben
  approves the wording (`ALERT_TITLE`, `ALERT_PRESETS`, `alertBody` in
  `src/lib/domain/taskAlerts.ts`, and the editor's labels) and redeploys the Worker, which gains
  the `TaskAlert` class.
- **Another delight pass** may be requested; the plans for past passes are in Claude's notes.

Only checkable on a real device (not confirmed; silence counts as working):
- the checklist's first letter capitalising on the iPhone keyboard (`4ec2c3b`; if still
  lowercase, next ideas are blur + refocus, or keeping one input across chained items);
- the date input showing empty on real iOS;
- the timebox notification permission prompt (also asked when accepting a timed self-care card).

Paused:
- **Memory growth of the installed Safari web app** (2026-10-06). Big baseline (~1.2GB at
  launch with the full library), no idle growth reproduced in Chromium or WebKit. Next step if
  it comes back: sample the WebContent process's memory over hours
  (`ps -o pid=,rss= -p <pid>`; it's the WebContent process started right after the "Web App"
  process for the installed app) and get a Web Inspector memory timeline.

Noted, not changed:
- `runSpawnSweep` drops a sweep requested while one is in flight instead of coalescing it.
  Self-heals on the next trigger.
- Per-list UI state (completed shelf open) survives follow-the-move list switches.

## Claude's notes

Claude kept local notes in `~/.claude/projects/<project path>/memory/` on Ben's Mac. Everything
in them that is safe for a public repo has been folded into `CLAUDE.md`, this file and
`docs/LESSONS.md`. What stayed out on purpose: the delight pass plans (story arc, secrets,
what has and hasn't been built), which are spoilers, and personal notes.

Ben copies that folder by hand to the new machine, into the memory folder of the project's new
path: Claude Code names it after the absolute path with `/` replaced by `-` (on the old Mac,
`/Users/ben/Noodlevault/organizedchaos` became `-Users-ben-Noodlevault-organizedchaos`). The
delight plans are `delight-pass-*.md` there; read the latest one before a new delight pass.
The large `organized-chaos-project.md` in that folder is a chronological log; where it and the
repo docs disagree, the repo docs are current. A cloud session can't see that folder.
