# Public-repo housekeeping — design

Sellbird item 11 in `docs/todo.md`. Calls marked "(call)" were made by Claude under
the user's "just dive in, go in that order".

## Why

The public repo (Elevateai-360/Clowder) is a copy of this one, minus `docs/todo.md`,
made by `npm run publish:public` (`scripts/publish-public.mjs`) at each release.
People who find it there have no way to tell a bug from a setup problem, no private
way to report a security hole, and no sign that the code builds anywhere but the
owner's PC. Our own checks only run through a script that is hardcoded to one folder
on one PC and isn't in git.

## Goals

1. **A symptom-first troubleshooting page**, `docs/troubleshooting.md`. Each entry is
   the thing the person sees (the exact message, or "nothing happens when…"), then
   what to do, shortest fix first. Start from README's Troubleshooting section (move
   its entries there and leave a short pointer in README) and add the problems we
   already know of: port 5211 busy under `npm run desktop`; the data folder can't be
   written when the dev app is started from some terminals (use Windows Terminal or
   the installed app); Mac "can't be opened" on unsigned builds (Open Anyway);
   This PC on Mac needs Accessibility permission (granted to the terminal under
   `npm run desktop`); voice models still downloading / microphone permission;
   Stop pressed but a CLI agent keeps going (press Esc twice); agents answer with a
   demo message; sign-in waits forever; port 53682 busy; shared agent missing.
   Only describe behaviour the code really has — read the code for each message.
2. **Issue templates** in `.github/ISSUE_TEMPLATE/`: `bug.yml` (issue form: what
   happened, what you expected, steps, Clowder version, OS, and a required checkbox
   "I checked the troubleshooting page", linking to it), `feature.yml` (the problem,
   what you'd like, anything you tried), and `config.yml` with blank issues off and
   contact links to the troubleshooting page and to private security reporting.
   Links use the public repo's URLs (`https://github.com/Elevateai-360/Clowder/...`).
3. **`SECURITY.md`** at the root: what's in scope (the app, its local servers, the
   MCP server and bridge, the install into other apps, the Supabase backend rules),
   how to report (GitHub's private vulnerability reporting on the public repo:
   Security → Report a vulnerability), what not to do (no public issue, no testing
   against other people's accounts), and that only the latest release gets fixes.
   No email address and no names (call: keeps personal details out of a public file;
   the owner turns on private reporting in the repo settings — note this in the
   report to the user).
4. **A portable check runner**, `scripts/run-checks.mjs`, plus `npm run checks`.
   Node only (no bash), works from any folder on Windows, Mac and Linux. It does what
   `.superpowers/all.sh` does for the `*.check.*` files tracked in git: bundle
   `.ts`/`.tsx` checks with esbuild (same flags, including the per-file flags read
   from the first 12 lines), run them with a 120-second limit, print one line per
   failure and a total, and exit non-zero on any failure. Optional name filters as
   arguments, same as all.sh. Bundles go under `node_modules/.cache/clowder-checks/`.
   Checks that need hardware or a desktop session (voice models, the Electron speech
   worker, key watching, real screen input) are skipped by default with a printed
   reason; list them in one place in the script with the reason, and allow running
   them with `--all`. Add per-OS skips only for checks that are genuinely Windows-
   only (they call PowerShell, Windows APIs or Windows paths); read each check to
   decide, don't guess from the name. (call: esbuild comes in through vite already;
   if it isn't a direct dependency, add it to devDependencies at the version vite
   uses.) `.superpowers/all.sh` stays as it is.
5. **CI on Windows, Mac and Linux**, `.github/workflows/ci.yml`: on push to main and
   on pull requests; matrix `windows-latest`, `macos-15`, `ubuntu-latest`; Node 22
   with the npm cache; `npm ci`; `npm run typecheck`; `npx vite build`;
   `node scripts/build-host.mjs`; `npm run checks`. `permissions: contents: read`, no
   secrets, no `pull_request_target`, a 30-minute timeout, and
   `concurrency` that cancels older runs on the same ref. It runs only in the public
   repo: every job has `if: github.repository == 'Elevateai-360/Clowder'` (call:
   CI runs in the public repo; the release workflows stay where they are). Also
   `fail-fast: false` so one OS's failure doesn't hide the others.
6. **Say plainly what isn't verified.** A section in `docs/troubleshooting.md` (or
   README's Features, whichever reads better) titled "Not tested on real hardware
   yet", listing features that shipped without a live test: Mac This PC and its
   Swift helper, Mac signing (builds are unsigned), the phone app, Slack replies,
   nightly memory review, talking over Chief in calls, and the Linux build if it has
   no test record. Keep it short and factual; no dates or plans. Do not mention
   pricing, plans or anything from `docs/todo.md`.
7. README: link the troubleshooting page, SECURITY.md and `npm run checks` (in
   Useful scripts). `docs/contributing.md`: say to run `npm run checks` before a PR
   and that CI runs it on all three systems.

## Non-goals

- A `CLAUDE.md` setup guide at the root (call: skipped; a root CLAUDE.md is also
  loaded into every development session in this repo, so it needs its own thought).
- Changing `publish-public.mjs`, the release workflows, or what gets published.
- Making every check pass on Mac and Linux by changing product code. If a check fails
  there for a reason that's only about the check (a Windows path in the test), the
  skip list or a small test fix is fine; product behaviour doesn't change here.
- Code signing, release changes, a CLA, a code of conduct.

## Anti-goals

- Any secret, token, personal email, name or private plan in the new files.
- A workflow that can run with write access or secrets on code from a fork.
- A troubleshooting entry that describes behaviour the app doesn't have.

## Constraints

- No push, PR or publish: the user decides when. CI can't be run for real until
  then; say so in the report.
- Typecheck only with `npx tsc -p tsconfig.json --noEmit`.
- Line endings LF.
- `npm run checks` must give the same result on this PC as `.superpowers/all.sh`
  apart from the skipped checks (today: 1 known failure, `speechWorker.check.cjs`,
  which goes in the skip list as needing Electron).

## Left to the builder

Wording, order of entries, template field ids, how the runner prints, and which
checks go on the skip lists (with the reasons written next to them).
