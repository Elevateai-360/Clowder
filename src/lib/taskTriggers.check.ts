/** Bundle with esbuild (platform=node) and run the resulting module. No providers or user data. */
import assert from "node:assert/strict";
import { describeTrigger, isScheduled, isTaskStatus, nextAutomationRun, taskStatusChanges, watchTaskStatusTriggers, type TaskStatusEvent } from "./taskTriggers";
import type { Automation, Task } from "../types";
import { planImport } from "./agentImport";
import type { Prefs } from "../types";

const task = (id = "task-1", status: Task["status"] = "todo", updatedAt = 1): Task => ({
  id, key: id, title: "Test task", description: "Task details", ownerId: "user", status,
  blockedBy: [], createdAt: 1, updatedAt, createdBy: "user", activity: [],
});
const routine: Automation = { id: "routine", botId: "agent", name: "Task follow-up", prompt: "Summarize this task", enabled: true, trigger: "task-status", taskStatus: "done", schedule: { kind: "once", time: "09:00", start: 1 }, nextRun: 1 };
const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const stops: (() => void)[] = [];

function harness(initialTasks = [task()], initial = routine) {
  let state: { tasks: Task[]; automations: Automation[]; taskEventEpoch?: number } = { tasks: initialTasks, automations: [initial] };
  const listeners = new Set<() => void>();
  const runs: TaskStatusEvent[] = [];
  const claims: string[] = [];
  const failures: string[] = [];
  const paused: string[] = [];
  const control = {
    busy: false,
    allowed: true,
    claimed: true,
    run: async (_event: TaskStatusEvent) => {},
    claim: async () => control.claimed,
  };
  function update(patch: Partial<typeof state>) { state = { ...state, ...patch }; listeners.forEach((l) => l()); }
  const stop = watchTaskStatusTriggers({
    read: () => state, subscribe: (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    busy: () => control.busy, allowed: async () => control.allowed,
    claim: async (_a, e) => { claims.push(e.id); return control.claim(); },
    run: async (_a, e) => { runs.push(e); await control.run(e); },
    pause: (id, reason) => { paused.push(reason); update({ automations: state.automations.map((a) => a.id === id ? { ...a, enabled: false } : a) }); },
    failed: (a) => { failures.push(a.id); },
  });
  stops.push(stop);
  return { update, runs, claims, failures, paused, control, stop, read: () => state };
}

try {
  assert.equal(isScheduled({ trigger: undefined }), true);
  assert.equal(isScheduled(routine), false, "an old one-off time must not run task triggers");
  assert.equal(isScheduled({ trigger: "webhook" }), false);
  assert.equal(isTaskStatus("toString"), false);
  assert.equal(describeTrigger(routine), "When a task moves to Done");
  assert.equal(nextAutomationRun(routine, Date.now()), Number.MAX_SAFE_INTEGER, "older synced schedulers must never see task triggers as due");
  assert.equal(nextAutomationRun({ ...routine, trigger: "schedule" }, 0), 1, "scheduled timing stays unchanged");
  let importedId = 0;
  const imported = planImport(
    { bots: [], skills: [], connections: [], mcpServers: [], prefs: {} as Prefs },
    { format: "clowder-agent", version: 1, agent: { id: "agent", name: "Shared agent" }, automations: [routine, { ...routine, taskStatus: "bogus" }] },
    (prefix) => `${prefix}-${++importedId}`,
  );
  assert.equal(imported.automations[0]!.trigger, "task-status");
  assert.equal(imported.automations[0]!.taskStatus, "done");
  assert.equal(imported.automations[0]!.enabled, false, "a shared task trigger stays off until explicitly enabled");
  assert.equal(imported.automations[0]!.nextRun, Number.MAX_SAFE_INTEGER);
  assert.equal(imported.automations[1]!.trigger, "task-status", "invalid imports never fall back to a timed run");
  assert.equal(imported.automations[1]!.taskStatus, undefined);
  assert.deepEqual(taskStatusChanges([], [task("added", "done")]), []);
  assert.deepEqual(taskStatusChanges([task()], []), []);
  assert.deepEqual(taskStatusChanges([task()], [{ ...task(), title: "Edited" }]), []);

  const live = harness();
  await turn();
  assert.equal(live.runs.length, 0, "startup does not replay existing tasks");
  live.update({ tasks: [task("task-1", "done", 2)] });
  await turn();
  assert.equal(live.runs.length, 1);
  assert.equal(live.runs[0]!.from, "todo");
  assert.equal(live.runs[0]!.to, "done");
  assert.equal(live.runs[0]!.task.description, "Task details");
  live.update({ tasks: [{ ...task("task-1", "done", 2), title: "Edited after completion" }] });
  live.update({});
  await turn();
  assert.equal(live.runs.length, 1, "unrelated saves do not duplicate events");
  live.update({ tasks: [task("task-1", "blocked", 3)] });
  await turn();
  assert.equal(live.runs.length, 1, "other statuses do not match");

  const disabled = harness([task()], { ...routine, enabled: false });
  disabled.update({ tasks: [task("task-1", "done", 2)] });
  disabled.update({ automations: [routine] });
  await turn();
  assert.equal(disabled.runs.length, 0, "enabling does not replay transitions while off");

  const serial = harness([task("one"), task("two")]);
  let complete!: () => void;
  serial.control.run = () => new Promise<void>((resolve) => { complete = resolve; });
  serial.update({ tasks: [task("one", "done", 2), task("two")] });
  await turn();
  serial.update({ tasks: [task("one", "done", 2), task("two", "done", 3)] });
  await turn();
  assert.equal(serial.runs.length, 1, "a second event waits for the running routine");
  serial.control.run = async () => {};
  complete();
  await turn();
  assert.equal(serial.runs.length, 2, "a queued event runs once after completion");

  const manual = harness();
  manual.control.busy = true;
  manual.update({ tasks: [task("task-1", "done", 2)] });
  await turn();
  assert.equal(manual.runs.length, 0);
  manual.control.busy = false;
  manual.update({});
  await turn();
  assert.equal(manual.runs.length, 1, "manual runs do not lose matching events");

  const race = harness();
  let claim!: (value: boolean) => void;
  race.control.claim = () => new Promise<boolean>((resolve) => { claim = resolve; });
  race.update({ tasks: [task("task-1", "done", 2)] });
  await turn();
  race.control.busy = true;
  claim(true);
  await turn();
  race.control.busy = false;
  race.update({});
  await turn();
  assert.equal(race.runs.length, 1);
  assert.equal(race.claims.length, 1, "a claim is retained when a manual run starts during dispatch");

  const cancelled = harness();
  let allow!: (value: boolean) => void;
  cancelled.control.claim = () => new Promise<boolean>((resolve) => { allow = resolve; });
  cancelled.update({ tasks: [task("task-1", "done", 2)] });
  await turn();
  cancelled.update({ automations: [{ ...routine, enabled: false }] });
  cancelled.update({ automations: [routine] });
  allow(true);
  await turn();
  assert.equal(cancelled.runs.length, 0, "disable cancels queued work even if immediately reenabled");

  for (const deniedBy of ["device", "claim"] as const) {
    const denied = harness();
    if (deniedBy === "device") denied.control.allowed = false;
    else denied.control.claimed = false;
    denied.update({ tasks: [task("task-1", "done", 2)] });
    await turn();
    assert.equal(denied.runs.length, 0, `respects ${deniedBy} routing`);
  }

  const failed = harness();
  failed.control.run = async () => { throw Error("Failed after a write"); };
  failed.update({ tasks: [task("task-1", "done", 2)] });
  await turn();
  failed.update({});
  await turn();
  assert.equal(failed.runs.length, 1, "a failed run is not retried automatically");
  assert.equal(failed.failures.length, 1);

  const flood = harness(Array.from({ length: 11 }, (_, i) => task(String(i))));
  flood.update({ tasks: flood.read().tasks.map((t) => ({ ...t, status: "done", updatedAt: 2 })) });
  await turn();
  assert.equal(flood.paused.length, 1, "a burst pauses the routine before a task-update loop runs away");
  assert.equal(flood.read().automations[0]!.enabled, false);

  const stopped = harness();
  stopped.control.busy = true;
  stopped.update({ tasks: [task("task-1", "done", 2)] });
  stopped.stop();
  stopped.control.busy = false;
  stopped.update({});
  await turn();
  assert.equal(stopped.runs.length, 0, "closing the watcher discards pending events");
  const restored = harness();
  restored.control.busy = true;
  restored.update({ tasks: [task("task-1", "done", 2)] });
  restored.update({ tasks: [task("task-1", "done", 5)], taskEventEpoch: 1 });
  restored.control.busy = false;
  restored.update({});
  await turn();
  assert.equal(restored.runs.length, 0, "restoring a backup establishes a baseline and cancels queued historical work");
  restored.update({ tasks: [task("task-1", "todo", 6)] });
  restored.update({ tasks: [task("task-1", "done", 7)] });
  await turn();
  assert.equal(restored.runs.length, 1, "new transitions after restore are still watched");
  console.log("Task trigger checks passed");
} finally { stops.forEach((stop) => stop()); }
