# Nightly memory review — design

Date: 2026-12-21. Status: approved direction (built-in job, replaces the old upkeep); this doc awaits approval.

## Why

Agents collect "next time…" lessons from corrections, reviews and finished work, and
keep notes in MEMORY.md. Over weeks the lessons pile up (up to 150 per agent) with the
same point said three ways, and nothing ever turns a repeated correction into a lasting
memory note. Skydive calls the fix "dreaming": each night the agent reviews the day and
tidies what it learned. The user wants this to happen **on its own**, with a short
summary and a one-click undo, so agents stop repeating mistakes and their memory stays
short and current.

## What exists today (being replaced)

`runMemoryUpkeep` / `nightlyUpkeep` in `src/state/actions.ts:1635-1716`:

- After 3 AM (`UPKEEP_HOUR`), on the 30 s scheduler tick, once per day, for each agent
  with memory on, `memoryUpkeep !== false`, not paused, and with user messages since
  `lastUpkeep`.
- Runs the agent itself (`runAgent`) in a hidden thread "🧠 Memory upkeep" with an
  instruction to `memory_save` lasting facts from the day's user lines
  (`conversationSince`) and `memory_rewrite` MEMORY.md (merge, de-stale, <~100 lines).
- Lessons and playbooks (`learned.json`, `src/host/learning.ts`) are not touched.
- No summary; each file change is a separate version in `.history` (15 kept).
- Manual "Tidy now" button in `src/components/AgentExtras.tsx:184`; per-agent switch
  "nightly upkeep" in the agent editor (`memoryUpkeep`); TeamMap shows "Tidied … ago".
  `docs/flows.md:93,137` describe it.

## Goals

1. Once a night, per agent that had activity, one model call reviews: the day's user
   messages, MEMORY.md, and the agent's own lessons. It returns a plan:
   - new lasting facts to save (what the old upkeep did),
   - a tidied MEMORY.md (merge duplicates, newest wins on conflict, drop stale),
   - lessons to merge (several ids → one rewritten lesson),
   - lessons to remove (stale, wrong, or now covered by memory),
   - lessons to promote into memory (a repeated correction becomes a memory note and the
     lesson is removed),
   - a one-line summary.
2. Clowder validates the plan and applies it itself (no tools, no agent loop).
3. The whole night is one snapshot: **Undo last night** restores every file it changed.
4. A quiet summary the next morning: a notice in the bell ("Tombot tidied its memory:
   merged 4 lessons, added 2 notes") and a "Last night" card in the agent's Memory
   section listing the changes with the Undo button.

## Non-goals

- Playbooks are not reviewed (they're named procedures; merging them is riskier).
- Team-shared lessons (`_team`) and crew lessons (`crewId` set, or `shared: true`) are
  never merged or removed — they belong to other people/agents. They can be shown to the
  model as context so it doesn't duplicate them in memory.
- No approval step (the user chose "on its own").
- No new scheduling UI; the time stays 3 AM, first chance after while the app is open.

## Anti-goals (failure even if it "works")

- Losing a fact the user told the agent. Guard: a rewrite that drops more than half of
  MEMORY.md's lines is refused (facts and lesson changes still apply); undo always works.
- Waking the user: no sound and no desktop pop-up at 3 AM; the notice waits in the bell.
- Surprise cost: one call per active agent per night, never a loop; agents with no
  activity since the last review cost nothing.

## Approaches considered

- **A. Built-in job, one structured call (chosen).** Predictable, cheap, can only touch
  memory and lessons, one undo for the night.
- B. A ready-made Automation running the agent with memory tools — what the old upkeep
  effectively is. Less predictable, costlier, many undo steps, clutters runs.
- C. Rules only (word-overlap merging, age-based pruning) — free, but can't merge
  reworded duplicates or fold lessons into memory.

The user chose A and to **replace** the old upkeep rather than run both.

## Decided

- Trigger, eligibility and the per-agent switch stay as today (3 AM, same filters,
  `memoryUpkeep`, `lastUpkeep`). The editor label becomes "Nightly memory review".
  "Activity" now means user messages **or** lessons added since `lastUpkeep`.
- Model: the agent's own model and connection through `sideComplete` (not the "small"
  model — merging lessons well needs the real one). Usage is recorded as today.
- "Tidy now" stays and runs the new review immediately.
- The hidden "🧠 Memory upkeep" thread is no longer created; existing ones are left alone.

## Calls left to the builder (marked as my calls)

- *My call:* plan format is JSON (`facts[]`, `memory` (full new MEMORY.md or null),
  `merge[{ids, text}]`, `remove[ids]`, `promote[{id, note}]`, `summary`). Unknown ids,
  crew/shared ids and over-long text are dropped silently, not failed.
- *My call:* pure logic (prompt, parse, validate, diff counts) in
  `src/lib/nightlyReview.ts` with a `.check.ts`; snapshot + apply + undo in the host
  (new IPC, e.g. `memory:review-apply`, `memory:review-undo`), since files live there.
- *My call:* the snapshot is a folder `memory/<botId>/.history/night-<stamp>/` holding
  the before-copies of MEMORY.md, any touched topic files and `learned.json`. Only the
  latest night is undoable. Undo first saves the current files as normal versions, so
  undo can itself be undone. These snapshots don't count toward the 15-version cap.
- *My call:* CLI agents (`bot.engine`, where `sideComplete` returns null) and the
  browser preview are skipped; their review line says "not available for this agent".
  Cloud desktops (`window.desktop.worker`) don't run it.
- *My call:* a failed call or unreadable reply changes nothing, still stamps
  `lastUpkeep`, and records a short "couldn't review last night" line on the card (no
  notice), so a broken provider doesn't retry every 30 s.
- Notice: a new `Notice` kind or the existing `"routine"` kind, delivered without chime
  or desktop pop-up — builder's choice.
- Copy, card layout and motion follow the app's existing Memory section (transitions.dev
  tokens for the card's appearance).

## Settled after the builder check (all my calls)

1. **What the model sees.** Each lesson goes in as `id · text · tags · added date ·
   uses`. Memory notes have no dates, so "newest wins" means: when a day's user message
   contradicts a note, the message wins; otherwise the model keeps both or asks nothing.
   Promotion is the model's judgement, guided by the prompt ("prefer lessons with 2+ uses
   or the same point made more than once").
2. **Where things go.** `facts[]` items may name a `topic`; without one they go to
   MEMORY.md, using the same append rules as `memory.save`. Promoted notes go to
   MEMORY.md. Only MEMORY.md can be rewritten (`memory`); topic files are only appended
   to. The "drops more than half" guard and the existing size cap apply to MEMORY.md;
   the prompt asks for about 100 lines but it isn't enforced.
3. **Crew agents.** For a crew agent (`isCrewBot`), lessons aren't changed at all, only
   memory. For other agents, only lessons without `crewId` and not `shared` can be merged,
   removed or promoted. A merged lesson keeps the union of tags, the sum of `uses`, the
   newest `at`, and `source: "nightly review"`.
4. **Where "last night" lives.** A host file `memory/<botId>/last-review.json`:
   `{at, summary, counts, changes[], failed?, snapshot?}`. The card reads it over IPC.
   The bell notice is a new quiet path. `notify` gets an option that skips the chime and
   the desktop pop-up, and the notice is only added when something changed.
5. **Failed vs not available.** Before calling, the review checks `bot.engine` and
   `connection.kind === "demo"`. Those agents get "not available for this agent" and no
   call is made. A `null` from `sideComplete` after that means it failed.
   `sideComplete`'s signature stays as it is.
6. **Undo.** Only the latest review can be undone, until the next one runs. Undo restores
   the snapshot but keeps lessons added after the review (by `at`). If MEMORY.md was
   edited after the review, Undo asks for confirmation first ("This also undoes edits
   made since"). The current files are saved as normal versions first.
7. **Edits during the call.** Apply re-reads the files. Lesson ids that no longer exist
   are skipped. If MEMORY.md changed since it was read, the rewrite is skipped, but facts
   are still appended.
8. **Tidy now** always runs, even with no new activity. It stamps `lastUpkeep` and
   replaces the last-night snapshot.
