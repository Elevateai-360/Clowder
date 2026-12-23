# Background reliability: design

2026-12-23. Project 3 of 5 from the Sellbird ideas in `docs/todo.md` (items 5 and 3). The user said
"just dive in, go in that order", so the calls are mine and each is marked **(call)**.

## What already holds (checked in the code)

- **The scheduler survives sleep.** It ticks every 30 s and compares `nextRun` with the clock, so there
  are no long waits to stall. A run missed by under 12 hours happens once; older ones skip to their next
  time (`startScheduler`, `src/state/actions.ts`).
- **Automations have a time limit:** `maxMinutes`, default 180, enforced with Stop (`runRoutine`).
- **Usage is already attributed** to the agent and the automation, teammates' hand-off work included
  (`UsageRecord.automationId`).

## Gaps this project closes

1. **A run that ignores Stop holds its automation forever.** `runRoutine` awaits `runAgent`. If the host
   never finishes the run (for example, a tool that ignores the abort signal), `runningRoutines` keeps the
   routine busy, and its schedule, task triggers and external events queue behind it for good.
2. **The time limit is a single long `setTimeout`.** A sleep in the middle of a run makes it fire late or
   unpredictably.
3. **Background work can use up the user's ChatGPT plan.** An automation, the nightly review or an event
   run can spend the plan's 5-hour or weekly allowance and leave the user unable to chat.

## Goals

1. **A hard end for stuck runs.**
   - Count the time limit on the scheduler's 30 s tick, adding at most 60 s per tick. Time spent asleep
     doesn't count, and nothing depends on one long timer. **(call)**
   - When the limit passes, Stop as today. If the run hasn't ended 60 s after Stop, the page forces it
     off:
     - it marks the run "stopped: didn't respond to Stop" in the thread and the routine's last outcome;
     - it releases the routine;
     - it tells the host to forget the run (`host.cancel` plus dropping it from tracking), and late events
       for it are ignored.
   - The same 60 s force applies to the Stop button and Esc twice on any run, so a chat thread isn't
     stuck "working" either. **(call)**
   - The same rule covers runs started by task triggers and external events, which go through
     `runRoutine`, and the nightly review.
2. **No long waits anywhere else.** Audit every `setTimeout` of 5 minutes or more in the host and the
   page. Turn each into a deadline checked on a short tick, or document why it's safe.
3. **Leave room on the ChatGPT plan** **(call: ChatGPT only, since Claude runs on API keys here)**.
   - **Setting:** Settings → Spending → "Background work may use up to [80]% of my ChatGPT plan"
     (off / 50 / 70 / 80 / 90; default 80).
   - **Background work means** automations of every trigger, the nightly review, and runs started by the
     Bot API or Slack when nobody is at the PC. Chats the user starts are never limited.
   - **Where the share comes from**, in order:
     a. **Plan headers.** If the ChatGPT responses carry plan-window usage headers (Codex-style
        `x-codex-primary-used-percent` / `-secondary-used-percent` with their reset times, or any
        equivalent), record the worse of the windows per connection after every call. Verify this live
        before relying on it; the code must work without the headers.
     b. **Limit errors.** A "usage limit reached" reply (`usage_limit_reached` or the plan-limit message
        llm.ts already recognises) pauses background work on that connection until the reset time it
        gives, or for 1 hour if it gives none.
     c. **A count when nothing is readable.** No more than N background runs per rolling 5 hours on a
        ChatGPT connection, where N = setting% × 40 (80% → 32). **(call)**
   - **When over the share,** a background run doesn't start. The routine's last outcome says "Waiting:
     your ChatGPT plan is at 84% (5-hour window), background work is kept under 80%. Tries again after
     3:40 pm", and it runs at the next tick after that. It is never skipped silently. A manual Run now
     still runs.
   - **Agents with backup models:** before being skipped, a background run on a limited ChatGPT
     connection uses the first backup model whose connection isn't limited. **(call)**
   - **Where it shows:** Settings → Spending shows the current reading per ChatGPT connection (the share,
     its source, and the reset time).

## Non-goals

- Reading the Claude plan (we don't run on Claude subscriptions; Sellbird's endpoint is undocumented).
- Pausing chats the user started.

## Tests

- **Stuck runs:** a fake run that ignores Stop is released after 60 s (fake clock); its late events are
  ignored; the routine runs again on its next schedule; a sleep gap doesn't eat the time limit.
- **Plan share:**
  - parsing the headers; a limit error with and without a reset time;
  - the count fallback with its window;
  - a background run waits over the share and runs after the reset;
  - a manual run and a chat are never limited;
  - a backup model on an unlimited connection is used.
