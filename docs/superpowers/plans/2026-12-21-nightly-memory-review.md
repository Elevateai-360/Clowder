# Nightly Memory Review Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the agent-run nightly memory upkeep with a built-in review: one structured model call per active agent that saves facts, tidies MEMORY.md and merges/removes/promotes lessons, applied by Clowder as one undoable night with a quiet summary.

**Architecture:** Pure prompt/parse/validate logic in `src/lib/nightlyReview.ts`. The host (`src/host/nightlyReview.ts`) snapshots, applies, records and undoes, because the memory files live there. The renderer (`src/state/actions.ts`) gathers the inputs, calls the agent's own model through `sideComplete`, and hands the parsed plan to the host over IPC. The Memory section in `src/components/AgentExtras.tsx` shows the "Last night" card with Undo.

**Tech Stack:** Electron 38, React, TypeScript; checks are `*.check.ts` files run with `bash .superpowers/all.sh <name>` (esbuild + node, `node:assert/strict`).

**Spec:** `docs/superpowers/specs/2026-12-21-nightly-memory-review-design.md`

## Global Constraints

- Trigger stays as today: after 3 AM (`UPKEEP_HOUR = 3`), the first scheduler tick while the app is open, once per day per agent. Eligibility: `memory !== false`, `memoryUpkeep !== false`, not paused, `lastUpkeep` before today's 3 AM cutoff.
- "Activity" means user messages (`conversationSince`) **or** lessons with `at` after `lastUpkeep`. With no activity, stamp `lastUpkeep` and make no call.
- One `sideComplete(bot, system, prompt, "nightly memory review")` call per agent per night, on the agent's own model (`small` = false). Never a loop, never tools.
- Agents with `bot.engine`, or whose resolved connection kind is `"demo"`, are skipped with no call and shown "Not available for this agent". Cloud desktops (`window.desktop.worker`) never run it.
- Never change playbooks. Never change team (`_team`) lessons. Never change lessons with `crewId` or `shared: true`. For a crew agent (`learning.isCrewBot`), never change any lesson.
- A MEMORY.md rewrite is refused when it is empty, or when the original has 4 or more non-empty lines and the rewrite keeps fewer than half of them. Facts and lesson changes still apply.
- If MEMORY.md changed between reading the inputs and applying, skip the rewrite but still append facts and promoted notes.
- Merged lesson: union of tags (max 6), sum of `uses`, newest `at`, `source: "nightly review"`, new id.
- Only the latest night can be undone. Undo keeps lessons added after the review: those with `at` later than the review that aren't in the snapshot. Undo needs confirmation when MEMORY.md differs from what the review left. Before restoring, Undo saves the current files as normal versions, so the Undo can itself be undone.
- The snapshot lives in `memory/<botId>/.night/`, **not** in `.history/`. `memory.info()` and the 15-version pruning read every entry in `.history` as a JSON file, so a folder there would break both.
- A failed call or an unreadable reply changes nothing, still stamps `lastUpkeep`, records `failed` in `last-review.json` and posts no notice.
- The notice is quiet, with no chime and no desktop pop-up. It is posted only when something changed.
- "Tidy up now" always runs, even with no activity, and replaces the last snapshot.
- Copy: the switch label "Nightly memory review"; the card title "Last night"; the button "Undo last night"; the confirm text "This also undoes edits made since."
- Motion on the card: transitions.dev tokens (`--duration-fast`, `--ease-smooth-out`), with a reduced-motion guard. Follow the existing Memory section's look.
- Typecheck with `npx tsc -p tsconfig.json --noEmit` only (never an emitting tsc).

## Review Focus

1. The model wraps its JSON in ```` ```json ```` fences or adds prose around it: the parse must still succeed (Task 1 test `parses fenced reply`).
2. The model names team, crew or shared lesson ids, or ids that don't exist: those operations are dropped silently and the rest still apply (Task 1 test `drops locked and unknown ids`).
3. The model returns an empty or heavily cut MEMORY.md: the rewrite is refused and the facts still apply (Task 1 `memoryGuard` tests, Task 2 test `guard keeps memory`).
4. A lesson added during the day after the review must survive Undo (Task 2 test `undo keeps later lessons`).
5. A fact naming an invalid topic (for example `"!!!"`) must not abort the whole apply. Only that fact is skipped (Task 2 test `bad topic skips one fact`).

---

### Task 1: Review logic (prompt, parse, guard)

**Files:**
- Create: `src/lib/nightlyReview.ts`
- Test: `src/lib/nightlyReview.check.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface ReviewLesson { id: string; text: string; tags: string[]; at: number; uses: number }
  export interface ReviewInput { botName: string; talk: string; memory: string; lessons: ReviewLesson[]; locked: string[] }
  export interface ReviewPlan {
    facts: { text: string; topic?: string }[];
    memory: string | null;
    merge: { ids: string[]; text: string }[];
    remove: string[];
    promote: { id: string; note: string }[];
    summary: string;
  }
  export function reviewPrompt(i: ReviewInput): { system: string; prompt: string }
  export function parseReviewPlan(reply: string, editableIds: ReadonlySet<string>): ReviewPlan | null
  export function memoryGuard(before: string, after: string): boolean   // true = rewrite allowed
  export function planIsEmpty(p: ReviewPlan): boolean
  ```

- [ ] **Step 1: Write the failing check** with these cases:
  - `parses fenced reply`: a reply of `"Here you go:\n```json\n{...}\n```"` parses, and `summary` comes through.
  - `drops locked and unknown ids`: editable `{a,b,c}`. Merge `[a,x]` is dropped (one valid id isn't a merge). Merge `[a,b]` is kept. Remove `[c,zz]` becomes `[c]`. Promote of `x` is dropped.
  - Each id is used once, with priority merge > promote > remove: `a` appears in both merge and remove, so the remove is dropped.
  - Caps: fact text is cut to 600 characters, lesson text to 300, note to 600, memory to 100_000, summary to 200; at most 20 facts. Empty-text items are dropped.
  - `parseReviewPlan("not json", set)` returns `null`, and so does a JSON array.
  - `memoryGuard("", "x")` is true. `memoryGuard(text with 10 lines, "")` is false. `memoryGuard(10 lines, 4 lines)` is false. `memoryGuard(10 lines, 5 lines)` is true. `memoryGuard(3 lines, 1 line)` is true (under 4 lines, so not guarded).
  - `reviewPrompt`: the prompt contains each lesson as `id · text`, the `locked` lessons under a "read-only" heading, and the talk lines. The system prompt asks for JSON only and states the "prefer lessons with 2+ uses" promotion rule.
  - `planIsEmpty` is true for a plan with nothing but a summary.
- [ ] **Step 2: Run it to see it fail.** Run `bash .superpowers/all.sh nightlyReview`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement.** Parse: take the first `{` through the matching last `}` of the reply and `JSON.parse` it; anything that isn't an object gives `null`. The system prompt asks for: lasting facts from the talk (skip anything already in memory, small talk, and soon-stale notes); a tidied MEMORY.md or `null` (merge duplicates; when a talk line contradicts a note, the talk wins; about 100 lines); merges of lessons that say the same thing; removal of stale lessons or ones already covered by memory; promotion of repeated corrections; and a one-line summary.
- [ ] **Step 4: Run it to see it pass.** Run `bash .superpowers/all.sh nightlyReview`. Expected: `checks: 1 passed, 0 failed`.
- [ ] **Step 5: Commit** `src/lib/nightlyReview.ts` and `src/lib/nightlyReview.check.ts` with the message "Nightly review: prompt, plan parsing and memory guard".

### Task 2: Host apply, record and undo

**Files:**
- Create: `src/host/nightlyReview.ts`
- Modify: `src/host/learning.ts`: add `replaceLessons`
- Test: `src/host/nightlyReview.check.ts` (uses a temp dir with `initMemory(tmp)`)

**Interfaces:**
- Consumes: `ReviewPlan` and `memoryGuard` from Task 1; `memory.save`, `memory.rewrite`, `memory.memoryDir`; `learning.load`, `learning.isCrewBot`.
- Produces:
  ```ts
  // learning.ts
  export function replaceLessons(botId: string, lessons: Lesson[], why: string): void   // store(..., trim=false), playbooks untouched
  // nightlyReview.ts
  export interface ReviewResult {
    at: number; summary: string;
    counts: { facts: number; merged: number; removed: number; promoted: number; rewrote: boolean };
    changes: string[];          // human lines, e.g. "Merged 3 lessons into: …", "Saved: …"
    failed?: string; snapshot?: boolean; memoryAfter?: string;
  }
  export function applyReview(botId: string, plan: ReviewPlan, memoryRead: string): ReviewResult
  export function recordReviewFailure(botId: string, reason: string): ReviewResult
  export function lastReview(botId: string): ReviewResult | null
  export function undoReview(botId: string, force: boolean): { ok: true } | { needsConfirm: true } | { error: string }
  ```

- [ ] **Step 1: Write the failing check** with these cases:
  - `apply saves facts, merges, removes, promotes`: seed MEMORY.md and four lessons, then apply a plan. MEMORY.md now contains the facts and the promoted note. The merged lesson has the tag union, the summed uses, the newest `at` and `source === "nightly review"`. The removed and promoted lessons are gone. Counts are correct, and `last-review.json` exists with `snapshot: true`.
  - `guard keeps memory`: a plan whose `memory` is empty leaves MEMORY.md with its old lines plus the new facts, and `rewrote` is false.
  - `memory changed since read`: when `memoryRead` differs from the file, the rewrite is skipped and the facts are still appended.
  - `crew agent lessons untouched`: with `isCrewBot` true (seed the crew links the way `crewAgents.check.ts` does, or inject it), lesson operations are ignored.
  - `locked lessons untouched`: a lesson with `shared: true` named in `remove` survives.
  - `bad topic skips one fact`: the fact with topic `"!!!"` is skipped and the other fact is saved.
  - `undo restores the night`: after an apply, `undoReview(id, false)` returns `{ ok: true }`, and MEMORY.md and the lessons match the pre-apply state.
  - `undo keeps later lessons`: after an apply, add a lesson with `at` later than the review, then undo. That lesson is still present.
  - `undo asks when memory edited`: after an apply, edit MEMORY.md. `undoReview(id, false)` returns `{ needsConfirm: true }`, and `undoReview(id, true)` returns `{ ok: true }`.
  - A second undo returns `{ error }`. After an undo, `lastReview(id).snapshot` is false.
  - `memory.info(id).versions` still loads (each entry has an `id`), which proves the snapshot isn't inside `.history`.
  - `recordReviewFailure` writes `failed` and doesn't touch any files.
- [ ] **Step 2: Run it to see it fail.** Run `bash .superpowers/all.sh nightlyReview`. Expected: the host check FAILs.
- [ ] **Step 3: Implement.** Snapshot first: copy MEMORY.md, `learned.json` and every topic file a fact will touch into `memoryDir(botId)/.night/`, replacing any older snapshot. Then apply: facts via `memory.save` (wrap each one in try/catch), promoted notes via `memory.save` with no topic, the rewrite via `memory.rewrite` when the guard allows it and the file still equals `memoryRead` (the rewrite runs before appending facts and notes), and lessons via `replaceLessons(botId, next, "nightly review")`. Write `last-review.json` next to MEMORY.md. Undo: save the current files with `writeKept`, restore from `.night/`, merge back the later lessons, delete `.night/`, and set `snapshot: false`.
- [ ] **Step 4: Run it to see it pass.** Run `bash .superpowers/all.sh nightlyReview`. Expected: both checks pass.
- [ ] **Step 5: Commit** with the message "Nightly review: host apply, snapshot and undo".

### Task 3: IPC and the renderer review run

**Files:**
- Modify: `src/host/index.ts` (next to the `memory:*` handlers, around line 868)
- Modify: `electron/preload.cjs` (the `memory:` block, around line 138)
- Modify: `src/desktop.d.ts` (the `memory` API type)
- Modify: `src/lib/notify.ts`: `notify(kind, title, body, threadId?, opts?: { quiet?: boolean })`; quiet means no chime and no desktop pop-up
- Modify: `src/state/actions.ts:1635-1716`: replace `runMemoryUpkeep` with `runNightlyReview`, and update `nightlyUpkeep`

**Interfaces:**
- Consumes: Tasks 1 and 2.
- Produces:
  - IPC: `memory:review-apply(botId, plan, memoryRead)` returns `ReviewResult`; `memory:review-failed(botId, reason)` returns `ReviewResult`; `memory:review-last(botId)` returns `ReviewResult | null`; `memory:review-undo(botId, force)` returns the undo result.
  - Preload: `memory.reviewApply`, `memory.reviewFailed`, `memory.reviewLast`, `memory.reviewUndo`.
  - `export async function runNightlyReview(botId: string, opts?: { manual?: boolean }): Promise<string>` (a one-line result for a toast), plus `export function reviewAvailable(bot: Bot): boolean`.

- [ ] **Step 1: Write the IPC handlers.** Validate `botId` with `botIdArg`, re-validate the plan inside the host by passing it through `parseReviewPlan(JSON.stringify(plan), ids)` with the editable ids from `learning.load`, and force `force` to a boolean.
- [ ] **Step 2: Write `runNightlyReview`.** If `!reviewAvailable(bot)`, return "Not available for this agent." Activity = `conversationSince(...)` or any lesson with `at > lastUpkeep`. With no activity and no `manual`, stamp `lastUpkeep` and return "Nothing new to review." Build the input: `memory.info(id).content`; editable lessons, which are none for crew agents, and otherwise those without `crewId`/`shared`; `locked` = the texts of the team and shared lessons. Call `sideComplete`, then parse. On `null`, call `reviewFailed`. Otherwise call `reviewApply`. Stamp `lastUpkeep` either way. When the plan isn't empty, call `notify("routine", "<name> tidied its memory", summary, undefined, { quiet: true })`. Return the summary. Stop creating the "🧠 Memory upkeep" thread.
- [ ] **Step 3: Update `nightlyUpkeep`.** It calls `runNightlyReview`, and stamps without calling for agents that fail `reviewAvailable`.
- [ ] **Step 4: Typecheck and rebuild the host.** Run `npx tsc -p tsconfig.json --noEmit` (expected: no output) and `node scripts/build-host.mjs` (expected: success). Then `bash .superpowers/all.sh`, where everything should pass except the known `speechWorker.check.cjs`.
- [ ] **Step 5: Commit** with the message "Nightly review replaces memory upkeep: IPC and nightly run".

### Task 4: Memory section UI, labels and docs

**Files:**
- Modify: `src/components/AgentExtras.tsx:170-195`: the switch label and hint, "Tidy up now" now calls `runNightlyReview`, and the new "Last night" card
- Modify: `src/components/AgentEditor.tsx` and `src/components/TeamMap.tsx`: rename "nightly upkeep"/"Memory upkeep" to "Nightly memory review" (the field names `memoryUpkeep` and `lastUpkeep` stay)
- Modify: `docs/flows.md:93,137`; `docs/todo.md` (Skydive item 2 becomes "built 2026-12-21, spec …")

**Interfaces:**
- Consumes: `memory.reviewLast` and `memory.reviewUndo`; `runNightlyReview`; `reviewAvailable`.

- [ ] **Step 1: Write the card.** It loads `reviewLast(bot.id)` together with the existing `load()`.
  - With no result, show nothing.
  - With `failed`, show one muted line: "Couldn't review last night: <reason>".
  - Otherwise show the "Last night" title, the summary, up to 8 `changes` lines (with "+N more" after that), and an **Undo last night** button while `snapshot` is true. Undo calls `reviewUndo(id, false)`. On `needsConfirm`, ask "This also undoes edits made since." with Undo and Cancel. Then refresh.
  - For agents where `!reviewAvailable(bot)`, replace the card and the button with "Not available for this agent".
  - The card enters with opacity + translateY(4px) → 0 over `--duration-fast` and `--ease-smooth-out`, with no motion under `prefers-reduced-motion`.
- [ ] **Step 2: New hint copy for the switch.** "Once a night it reviews the day: saves lasting facts, tidies its notes and merges repeated lessons. You'll see what changed here and can undo the whole night."
- [ ] **Step 3: Typecheck and checks.** `npx tsc -p tsconfig.json --noEmit` gives no output; `bash .superpowers/all.sh` passes everything except `speechWorker`.
- [ ] **Step 4: Live check in the dev app**, started from Windows Terminal: `Start-Process wt -ArgumentList '-d "D:\personal-projects\tombot" cmd /k npm run desktop'`.
  1. On an agent with a real provider, chat a correction twice so two lessons are saved.
  2. Press **Tidy up now**. Expected: a toast with the summary, the "Last night" card listing the changes, and a quiet notice in the bell.
  3. Press **Undo last night**. Expected: the lessons and MEMORY.md are back.
  4. Confirm the agent's memory version list still loads.
- [ ] **Step 5: Commit** with the message "Nightly review: Last night card, labels and docs".
