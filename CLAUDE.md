# Organized Chaos

A todo PWA whose signature feature is a random task picker with deadline-based priority
escalation. Svelte 5 (runes) + TypeScript + Vite + vite-plugin-pwa, Dexie/IndexedDB, synced
to a private GitHub repo. Live at https://coolblueflame.github.io/organizedchaos/.

Read before working:
- `docs/HANDOFF.md`: where every piece lives, current state, open items.
- `docs/LESSONS.md`: invariants, rules learned from real bugs, Ben's standing decisions.
  Check it before changing the draw, sync, alarms, the delight engine or the e2e suite.
- `docs/superpowers/specs/2026-07-26-organized-chaos-design.md`: the original design spec.

## Working agreement
- AI use: full use of this repo (read and write code, run the gates, push to `main`, check its
  CI and Pages). The data repo `coolblueflame/organizedchaos-data` is never read or written
  without Ben's explicit yes each time; ask first when reading it would help.
- Push straight to `main`. The data repo `coolblueflame/organizedchaos-data` is private and
  must never be made public; when Ben okays work there, it also goes straight to `main`.
- Gates before every push, in order: `npx svelte-check --threshold error`, `npx vitest run`,
  `npm run build` (e2e serves `dist/`), `npx playwright test --workers=2`. After pushing,
  confirm the CI run for the exact full SHA succeeded and the live page serves the same
  `assets/index-*.js` as `dist/`.
- **No spoilers.** Delight content (story, secrets, surprises, anything under
  `src/lib/eggs/content/`) is never described in commits, docs or messages to Ben. Content
  commits get generic messages.
- Ask before building anything that changes how Ben uses the app. Field reports preempt
  queued work. Shipped work is assumed good unless he reports otherwise.
- Privacy: never open Ben's private or locked lists, never read task notes (titles only), never
  echo task or template names or the settings blob (it holds a secret). This repo is public:
  nothing personal goes in it.
- No em dashes in player-facing copy.
- Investigate solo; subagent fleets have burned Ben's usage limit on this project.
- Commit messages via a file (`git commit -F`), `git -C <path>` instead of `cd`.
