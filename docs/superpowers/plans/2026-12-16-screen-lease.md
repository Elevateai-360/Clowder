# Screen lease Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Only one agent uses This PC at a time: the first run that touches the screen holds it until it ends or has made no screen action for 60 s; other runs wait, their thread shows "Waiting for the screen (Mira is using it)", and the Chief's voice thread goes first when it's in line.

**Architecture:** A pure `ScreenLease` class (new `src/host/screenLease.ts`, injectable clock and timers) keeps the holder and a queue. `guard()` in `src/host/engine.ts` acquires the lease before any `computer.*` tool (before the permission check, so approval cards only appear once the run has the screen), touches it after each screen action, and the run's `finally` releases it. While a run waits, the engine emits a tool activity on the run's reply so the thread shows the wait.

**Tech Stack:** Electron main process, TypeScript, existing run events (`HostEvent` `type: "tool"`), React page (`MessageList.tsx` tool pills).

**Spec:** `docs/superpowers/specs/2026-12-16-hey-chief-voice-design.md` §5 "One agent on the screen at a time" (build order item 4; §10 asks for unit tests of "screen lease ordering").

## Global Constraints

- Lease scope: tools with key `computer.read` or `computer.act` (This PC only). Cloud computers (`cloud.act`), the private desktop and the built-in browser are not leased.
- Idle release: a holder that has made no screen action for 60 s (`LEASE_IDLE_MS = 60_000`) loses the lease to the next in line. It ends at once when the holder's run ends (done, error, cancelled, Esc twice).
- Order: first come, first served; a priority waiter (the Chief's voice thread, `run.voice === "chief"`) goes ahead of non-priority waiters, after any priority waiters already in line. Never pre-empts the current holder.
- Thread copy while waiting: pill label "Waiting for the screen", detail "<holder's agent name> is using it" (fallback "another agent"). After the wait: label "Waited for the screen", detail "<N>s". A wait ended by Stop: status `stopped`.
- Take-over and resume still pauses whoever holds the lease (unchanged `waitForHandsOff`); Esc twice still stops waiting runs (they're in `screenRuns`).
- After a wait, a `computer.act` call is not run: control numbers may be stale. It returns a held result telling the agent to read the window again (same pattern as the take-over hold). `computer.read` calls run normally after a wait.
- Typecheck with `npx tsc -p tsconfig.json --noEmit` (never emit). Check scripts: `npx esbuild <file> --bundle --platform=node --external:electron --external:sherpa-onnx-node --outfile=node_modules/.cache/<n>.cjs && node node_modules/.cache/<n>.cjs`. LF line endings.
- Commit only when the user has asked for commits; otherwise skip commit steps.

## Review Focus

1. A holder that crashes or hangs without ending its run must not block the screen forever. Test: Task 1 idle-release assertion (60 s with no `touch` hands the lease on).
2. A waiting run that is stopped (Stop, Esc twice, the thread's stop button) must leave the queue and never get the lease later. Test: Task 1 abort assertion; Task 2 `screenLeaseFor` test with an aborted signal returns `stopped`.
3. The same run calling several screen tools in a row (or two at once) must not wait on itself. Test: Task 1 re-entrant acquire resolves at once with `waitedMs: 0`.
4. A holder whose lease expired and who acts again must queue behind runs already waiting, not snatch the screen back. Test: Task 1 expired-holder assertion.
5. A run that waited must not click with control numbers read by the other agent. Test: Task 2 asserts a `computer.act` after a wait returns `held` and does not proceed.

---

### Task 1: The ScreenLease core

**Files:**
- Create: `src/host/screenLease.ts`
- Test: `src/host/screenLease.check.ts`

**Interfaces:**
- Produces:
  - `export const LEASE_IDLE_MS = 60_000`
  - `export interface LeaseWait { waitedMs: number; stopped: boolean }`
  - `export class ScreenLease { constructor(o?: { now?: () => number; idleMs?: number; setTimer?: (fn: () => void, ms: number) => unknown; clearTimer?: (t: unknown) => void }) }` with:
    - `acquire(runId: string, o?: { name?: string; priority?: boolean; signal?: AbortSignal; onWait?: (holderName: string) => void }): Promise<LeaseWait>`: resolves at once (`waitedMs: 0`) when free or already held by `runId`; otherwise queues, calls `onWait(holderName)` once, and resolves when granted (`waitedMs >= 1`) or when `signal` aborts (`stopped: true`, removed from the queue).
    - `touch(runId: string): void`: the holder acted; restarts its idle timer. No-op for non-holders.
    - `release(runId: string): void`: drops the holder (grants the next waiter) or removes `runId` from the queue.
    - `holder(): string | null`, `waiting(): string[]` (queue order, for the checks).

- [ ] **Step 1: Write the failing check** `src/host/screenLease.check.ts` with a fake clock and manual timers (a `make()` helper builds a `ScreenLease` whose `setTimer` pushes `{fn, at}` into an array; `advance(ms)` moves the clock and runs due timers):

```ts
// free: granted at once; the same run again: no wait (Review Focus 3)
const l = make();
assert.deepEqual(await l.acquire("a", { name: "Mira" }), { waitedMs: 0, stopped: false });
assert.deepEqual(await l.acquire("a"), { waitedMs: 0, stopped: false });
// FIFO, onWait names the holder
const seen: string[] = [];
const b = l.acquire("b", { onWait: (n) => seen.push(n) });
const c = l.acquire("c");
assert.deepEqual(seen, ["Mira"]);
assert.deepEqual(l.waiting(), ["b", "c"]);
// priority goes ahead of non-priority waiters, behind earlier priority ones
const p1 = l.acquire("p1", { priority: true });
const p2 = l.acquire("p2", { priority: true });
assert.deepEqual(l.waiting(), ["p1", "p2", "b", "c"]);
advance(5000);
l.release("a");
assert.equal(l.holder(), "p1");
assert.ok((await p1).waitedMs >= 5000);
// a stopped waiter leaves the queue and is never granted (Review Focus 2)
const ctrl = new AbortController();
const d = l.acquire("d", { signal: ctrl.signal });
ctrl.abort();
assert.deepEqual(await d, { waitedMs: 0, stopped: true });
assert.ok(!l.waiting().includes("d"));
// idle: 60 s without touch hands it on (Review Focus 1); touch restarts the count
advance(59_000); l.touch("p1"); advance(59_000);
assert.equal(l.holder(), "p1");
advance(1_001);
assert.equal(l.holder(), "p2");
// the expired holder acting again queues behind those waiting (Review Focus 4)
void l.acquire("p1");
assert.deepEqual(l.waiting(), ["b", "c", "p1"]);
// releasing a waiter just removes it
l.release("c");
assert.deepEqual(l.waiting(), ["b", "p1"]);
console.log("screenLease checks passed");
```

(Wrap in an async `main()` as the other checks do; `b`, `c`, `p2` may stay pending at the end.)

- [ ] **Step 2: Run to verify it fails**

Run: `npx esbuild src/host/screenLease.check.ts --bundle --platform=node --outfile=node_modules/.cache/screenLease.cjs && node node_modules/.cache/screenLease.cjs`
Expected: build error, `./screenLease` not found.

- [ ] **Step 3: Implement** `ScreenLease` in `src/host/screenLease.ts`. One idle timer for the holder, restarted on grant and `touch`; on expiry it behaves as `release(holder)`. The expired holder isn't remembered: a later `acquire` from it queues normally (by its own priority option).

- [ ] **Step 4: Run to verify it passes**

Run: the Step 2 command. Expected: `screenLease checks passed`.

- [ ] **Step 5: Commit** `src/host/screenLease.ts src/host/screenLease.check.ts`: "Screen lease: one agent on This PC at a time (core)".

---

### Task 2: The lease in guard(), the thread shows the wait

**Files:**
- Modify: `src/host/screenLease.ts` (new export)
- Modify: `src/host/engine.ts` (`guard()` at the `key.startsWith("computer.")` block; after the tool runs; the run's `finally` next to `screenRuns.delete`; `LiveRun`)
- Modify: `src/host/protocol.ts` (`RunRequest.botName?: string`)
- Modify: `src/state/actions.ts` (~line 596, the `host.run({...})` request: add `botName: bot.name`)
- Modify: `src/components/MessageList.tsx` (`TOOL_LABELS`)
- Modify: `docs/features.md`, `docs/code-map.md`, `docs/todo.md`, and the spec's §9 item 4 (link this plan)
- Test: `src/host/screenLease.check.ts`

**Interfaces:**
- Consumes: Task 1 `ScreenLease`, `LeaseWait`.
- Produces:
  - `export async function screenLeaseFor(lease: ScreenLease, o: { runId: string; key: string; name?: string; priority: boolean; signal: AbortSignal; emit: (a: ToolActivity) => void; seq: () => number }): Promise<{ proceed: true } | { proceed: false; outcome: ToolOutcome }>` in `src/host/screenLease.ts`: the guard step.
    - No wait → `{ proceed: true }`, emits nothing.
    - Waited, key `computer.read` → `{ proceed: true }`; key `computer.act` → `{ proceed: false, outcome: { text: <held text>, held: true } }`.
    - Stopped → `{ proceed: false, outcome: { text: "Stopped while waiting for the screen. Don't touch the screen again in this reply.", stopped: true } }`.
    - Emits `{ id: \`screen-wait-${seq()}\`, name: "screen_wait", detail: "<holder> is using it", status: "running" }` from `onWait`, then the same id with `name: "screen_waited", detail: "<N>s", status: "done"`, or `status: "stopped"` when stopped.
  - Held text: `Waited about <N>s for the screen while another agent used it, so this action was NOT run. Windows, focus and control numbers may have changed: list or read the window again (computer_windows / computer_read) before you act.`
  - Engine: module `const lease = new ScreenLease()`; `guard()` calls `screenLeaseFor` for `computer.*` keys before `permit()` (after the existing `screenRuns.add` / `touchTakeover()`), calls `forgetControls()` when the outcome is `held`, records a `kind: "tool"` audit entry with outcome `"cancelled"` and summary `<what> (waited <N>s for the screen)` when not proceeding, and calls `lease.touch(runId)` after each `computer.*` tool finishes; the run's `finally` calls `lease.release(req.runId)`.
  - `TOOL_LABELS`: `screen_wait: "Waiting for the screen"`, `screen_waited: "Waited for the screen"`.

- [ ] **Step 1: Write the failing tests** (append to `src/host/screenLease.check.ts`):

```ts
// guard step: a read after a wait runs; an act after a wait is held; a stopped wait says so
{
  const l = make();
  await l.acquire("a", { name: "Mira" });
  const acts: ToolActivity[] = [];
  let n = 0;
  const base = { priority: false, emit: (a: ToolActivity) => acts.push(a), seq: () => ++n };
  const read = screenLeaseFor(l, { ...base, runId: "b", key: "computer.read", signal: new AbortController().signal });
  assert.equal(acts[0]?.status, "running");
  assert.equal(acts[0]?.name, "screen_wait");
  assert.match(acts[0]?.detail ?? "", /Mira is using it/);
  advance(3000);
  l.release("a");
  assert.deepEqual(await read, { proceed: true });
  assert.equal(acts.at(-1)?.name, "screen_waited");
  assert.equal(acts.at(-1)?.status, "done");
  assert.equal(acts.at(-1)?.detail, "3s");
  // b holds it now; c's act waits, then is held, not run (Review Focus 5)
  const act = screenLeaseFor(l, { ...base, runId: "c", key: "computer.act", signal: new AbortController().signal });
  advance(2000);
  l.release("b");
  const r = await act;
  assert.ok(!r.proceed && r.outcome.held && /NOT run/.test(r.outcome.text));
  // no wait: proceeds, emits nothing
  const before = acts.length;
  assert.deepEqual(await screenLeaseFor(l, { ...base, runId: "c", key: "computer.act", signal: new AbortController().signal }), { proceed: true });
  assert.equal(acts.length, before);
  // stopped while waiting (Review Focus 2)
  const ctrl = new AbortController();
  const s = screenLeaseFor(l, { ...base, runId: "d", key: "computer.act", signal: ctrl.signal });
  ctrl.abort();
  const sr = await s;
  assert.ok(!sr.proceed && sr.outcome.stopped);
  assert.equal(acts.at(-1)?.status, "stopped");
}
```

Import `screenLeaseFor` from `./screenLease` and `type ToolActivity` from `../types`.

- [ ] **Step 2: Run to verify it fails**

Run: the Task 1 Step 2 command. Expected: build error, no export `screenLeaseFor`.

- [ ] **Step 3: Implement** `screenLeaseFor`, then the wiring: `RunRequest.botName`; `LiveRun.name` from `req.botName`; in `guard()` pass `name: run.name`, `priority: run.voice === "chief"`, `emit: (activity) => emit(snap, { type: "tool", runId: snap.runId, activity })`, `seq` from a module counter; touch after the tool; release in `finally`. Page: `botName: bot.name` in the run request; the two `TOOL_LABELS`.

- [ ] **Step 4: Verify**

Run: Task 1 Step 2 command → `screenLease checks passed`; the takeover and escStop checks → their passed lines; `npx tsc -p tsconfig.json --noEmit` → no output; `npm run build:host` → bundles written; `npx vite build` → exit 0.

- [ ] **Step 5: Docs.** `docs/features.md` Computer use row: one agent on This PC at a time; others wait ("Waiting for the screen"), the Chief's voice requests go first, a holder idle for 60 s hands over. `docs/code-map.md`: add `screenLease.ts`. `docs/todo.md`: Plan 4 line under the Hey Chief list, "implemented, awaiting the in-app test". Spec §9 item 4: append "Plan: `docs/superpowers/plans/2026-12-16-screen-lease.md`."

- [ ] **Step 6: In-app test (the user, `npm run desktop` from Windows Terminal).**
  1. Give two agents with This PC a screen task each, a few seconds apart (e.g. "type a paragraph in Notepad", "open Calculator and work out 12*8"). Expect the second thread to show "Waiting for the screen · <first agent> is using it", then "Waited for the screen" and carry on after the first finishes.
  2. While an agent holds the screen, start a third agent's screen task, then ask the Chief by voice for a screen task. Expect the Chief's run next after the holder, ahead of the third agent.
  3. While an agent waits, press its stop button: its pill shows stopped and the holder is unaffected.
  4. While an agent holds the screen, move the mouse: take-over still pauses it (banner), and the waiting agent keeps waiting.

- [ ] **Step 7: Commit**: "Screen lease: one agent on This PC at a time".
