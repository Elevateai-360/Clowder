// Run: npx esbuild src/host/screenLease.check.ts --bundle --platform=node --outfile=node_modules/.cache/screenLease.cjs && node node_modules/.cache/screenLease.cjs
// One agent on This PC at a time: order, priority, idle hand-over, stopping while waiting.
import assert from "node:assert/strict";
import type { ToolActivity } from "../types";
import { agentSteps, ScreenLease, screenLeaseFor, ScreenOwner } from "./screenLease";

let clock = 1_000_000;
let timers: { fn: () => void; at: number; id: number }[] = [];
let nextId = 0;

function make(): ScreenLease {
  return new ScreenLease({
    now: () => clock,
    setTimer: (fn, ms) => {
      const id = ++nextId;
      timers.push({ fn, at: clock + ms, id });
      return id;
    },
    clearTimer: (id) => {
      timers = timers.filter((t) => t.id !== id);
    },
  });
}

function advance(ms: number): void {
  const until = clock + ms;
  for (;;) {
    const due = timers.filter((t) => t.at <= until).sort((a, b) => a.at - b.at)[0];
    if (!due) break;
    timers = timers.filter((t) => t !== due);
    clock = due.at;
    due.fn();
  }
  clock = until;
}

async function main(): Promise<void> {
  // free: granted at once; the same run again: no wait
  const l = make();
  assert.deepEqual(await l.acquire("a", { name: "Mira" }), { waitedMs: 0, stopped: false });
  assert.deepEqual(await l.acquire("a"), { waitedMs: 0, stopped: false });
  // first come, first served; onWait names the holder
  const seen: string[] = [];
  void l.acquire("b", { onWait: (n) => seen.push(n) });
  void l.acquire("c");
  assert.deepEqual(seen, ["Mira"]);
  assert.deepEqual(l.waiting(), ["b", "c"]);
  // priority goes ahead of non-priority waiters, behind earlier priority ones
  const p1 = l.acquire("p1", { priority: true });
  void l.acquire("p2", { priority: true });
  assert.deepEqual(l.waiting(), ["p1", "p2", "b", "c"]);
  advance(5000);
  l.release("a");
  assert.equal(l.holder(), "p1");
  assert.ok((await p1).waitedMs >= 5000);
  // a stopped waiter leaves the queue and is never granted
  const ctrl = new AbortController();
  const d = l.acquire("d", { signal: ctrl.signal });
  ctrl.abort();
  assert.deepEqual(await d, { waitedMs: 0, stopped: true });
  assert.ok(!l.waiting().includes("d"));
  // idle: 60 s without a screen action hands it on; touch restarts the count
  advance(59_000);
  l.touch("p1");
  advance(59_000);
  assert.equal(l.holder(), "p1");
  advance(1_001);
  assert.equal(l.holder(), "p2");
  // the expired holder acting again queues behind those waiting
  void l.acquire("p1");
  assert.deepEqual(l.waiting(), ["b", "c", "p1"]);
  // releasing a waiter just removes it
  l.release("c");
  assert.deepEqual(l.waiting(), ["b", "p1"]);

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
    assert.equal(acts.at(-1)?.id, acts[0]?.id);
    // b holds it now; c's act waits, then is held, not run
    const act = screenLeaseFor(l, { ...base, runId: "c", key: "computer.act", signal: new AbortController().signal });
    advance(2000);
    l.release("b");
    const r = await act;
    assert.ok(!r.proceed && r.outcome.held && /NOT run/.test(r.outcome.text));
    // no wait: proceeds, emits nothing
    const before = acts.length;
    assert.deepEqual(await screenLeaseFor(l, { ...base, runId: "c", key: "computer.act", signal: new AbortController().signal }), { proceed: true });
    assert.equal(acts.length, before);
    // stopped while waiting
    const ctrl = new AbortController();
    const s = screenLeaseFor(l, { ...base, runId: "d", key: "computer.act", signal: ctrl.signal });
    ctrl.abort();
    const sr = await s;
    assert.ok(!sr.proceed && sr.outcome.stopped);
    assert.equal(acts.at(-1)?.status, "stopped");
  }

  // review C1: a run waiting with two calls at once, then stopped: both calls end
  {
    const l = make();
    await l.acquire("a");
    const ctrl = new AbortController();
    const one = l.acquire("r", { signal: ctrl.signal });
    const two = l.acquire("r", { signal: ctrl.signal });
    ctrl.abort();
    const settled = await Promise.race([Promise.all([one, two]).then(() => "both"), new Promise((r) => setTimeout(() => r("hung"), 200))]);
    assert.equal(settled, "both");
    assert.deepEqual(l.waiting(), []);
  }
  // review C2/I3/I4: the lease doesn't run out while its holder is mid-step (approval card, take-over, typing)
  {
    const l = make();
    await l.acquire("a");
    void l.acquire("b");
    l.begin("a");
    advance(120_000);
    assert.equal(l.holder(), "a", "busy: kept");
    l.end("a");
    advance(59_000);
    assert.equal(l.holder(), "a");
    advance(1_001);
    assert.equal(l.holder(), "b", "idle again after the step: handed on");
  }
  // review I1: a click sent with a read while waiting is still held after the wait
  {
    const l = make();
    await l.acquire("a", { name: "Mira" });
    const acts: ToolActivity[] = [];
    let n = 0;
    const base = { priority: false, emit: (x: ToolActivity) => acts.push(x), seq: () => ++n, signal: new AbortController().signal };
    const read = screenLeaseFor(l, { ...base, runId: "r", key: "computer.read" });
    const click = screenLeaseFor(l, { ...base, runId: "r", key: "computer.act" });
    advance(2000);
    l.release("a");
    assert.deepEqual(await read, { proceed: true });
    const c = await click;
    assert.ok(!c.proceed && c.outcome.held, "the click waited too: held");
  }
  // review I2: a click or typing from someone other than the last to use the screen is held
  {
    const o = new ScreenOwner();
    assert.equal(o.stale("mira"), false, "nobody used it yet");
    o.used("mira");
    assert.equal(o.stale("mira"), false);
    assert.equal(o.stale("rex"), true);
    o.used("rex");
    assert.equal(o.stale("mira"), true);
  }

  // the wait chips are status, not steps the agent took: learning must never see them as tools
  {
    const tools: ToolActivity[] = [
      { id: "1", name: "computer_read", status: "done" },
      { id: "screen-wait-1", name: "screen_wait", status: "running" },
      { id: "screen-wait-2", name: "screen_waited", status: "done" },
      { id: "2", name: "computer_type", status: "done" },
    ];
    assert.deepEqual(agentSteps(tools).map((t) => t.name), ["computer_read", "computer_type"]);
    assert.deepEqual(agentSteps(undefined), []);
  }

  console.log("screenLease checks passed");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
