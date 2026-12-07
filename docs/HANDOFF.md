# Organized Chaos: handoff

State as of 2026-12-07, written before Ben's Claude account moved to a new organization.
Claude Code session history does not survive that move; everything needed to pick the
project back up is in this repo, on GitHub, and in the local files listed below.

## Where everything lives

| Piece | Where | Runs on | Affected by the Claude account move? |
|---|---|---|---|
| The app | this repo, `coolblueflame/organizedchaos` (public), branch `main` | GitHub Pages, deployed by `.github/workflows/deploy.yml` on every push to `main` | No |
| Live site | https://coolblueflame.github.io/organizedchaos/ | GitHub Pages | No |
| Sync data | `coolblueflame/organizedchaos-data` (private, never make it public) | GitHub Contents API, with a fine-grained token stored in the app | No |
| Morning reminder digest | the data repo's `.github/workflows/reminders.yml` (daily, 07:33 local), running `tools/reminders/send.mjs` from this repo | GitHub Actions | No |
| Timebox alarms | `tools/alarm-worker`, a Cloudflare Worker named `organizedchaos-alarms` on Ben's Cloudflare account | Cloudflare | No. Last deployed 2026-08-23; nothing under `tools/alarm-worker` has changed since |
| Design spec | `docs/superpowers/specs/2026-07-26-organized-chaos-design.md` | | |
| Setup guides | `docs/BEN-PAT-SETUP.md` (sync token), `docs/BEN-IMPORT-SETUP.md` (Things import) | | |
| Claude's project memory | `~/.claude/projects/-Users-ben-Noodlevault-organizedchaos/memory/` on Ben's Mac | local files | Not expected to be (they are files on disk, not account data); not verified. A cloud session cannot see them, only this file |

Nothing about the app, its sync, its reminders or its alarms depends on the Claude account.

## Current state

- `main` at `5b21072`: CI green, and the live bundle (`index-zLrj2bys.js`) matches the
  local build. Full gates passed: 813 unit tests, 306 e2e tests (Chromium + WebKit iPhone 15).
- No open branches, stashes, worktrees or unpushed commits.
- Latest work (2026-12-01, all at Ben's request):
  - the winter scarf hangs from behind the companion's chin;
  - trivia appears a little more often, with a bigger question deck, and new content now
    joins the current rotation instead of waiting for the old pool to run out;
  - no em dashes left in player-facing lines;
  - Wrapped: headliners per list (one entry per task name, one-offs first), words of the year,
    on repeat, your rhythm, where it started; the weekly review's wins no longer repeat a name.

## Open items

Waiting on Ben:
- **Effects cut off at the bottom on iOS** (reported 2026-11-05, Home Screen app). Not
  reproduced. Needs a screenshot plus what was happening when it fired (just launched?
  keyboard just closed? mid-scroll?). Lead, unverified: the viewport stays shifted after the
  keyboard in iOS 26 standalone apps. Candidate fix: oversize the moment overlay past the edges.
- **Feature ideas proposed, not built** (they change the workflow, so they need a yes first):
  a "hide until" date for one-off tasks; a nudge when a repeat keeps getting skipped; an
  upcoming-repeats view.

Only checkable on a real device (not confirmed yet):
- the checklist's first letter capitalising on the iPhone keyboard (`4ec2c3b`);
- the date input showing empty on real iOS;
- the timebox notification permission prompt.

Paused:
- **Memory growth of the installed Safari web app** (2026-10-06). Big baseline, no idle growth
  reproduced. Next step if it comes back: sample the WebContent process's memory over hours
  (`ps -o pid=,rss= -p <pid>`) and get a Web Inspector memory timeline.

## Working agreement (for the next Claude session)

- Pushing straight to `main` is authorized for this repo and the data repo.
- Full gates before every push: `npx svelte-check --threshold error`, `npx vitest run`,
  `npm run build`, `npx playwright test --workers=2`. After pushing, confirm the CI run for
  the exact SHA succeeded and that the live page serves the same `assets/index-*.js` as `dist/`.
- **No spoilers.** Delight content (story, secrets, surprises) is never described in commits,
  docs or messages to Ben. The detailed plans are in Claude's local memory files.
- Ask before building anything that changes how Ben uses the app.
- Privacy: never open Ben's private or locked lists, and never read task notes (titles only).
  Permission to browse Ben's lists was one-time; ask again before reading any.
- No em dashes in player-facing copy.
