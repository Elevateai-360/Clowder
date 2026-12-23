// Background reliability, through the real store and actions with a fake run host that ignores Stop and a fake clock:
// stuck runs are forced off a minute after Stop, sleep doesn't eat a time limit, and background work keeps under its
// share of the ChatGPT plan (docs/superpowers/specs/2026-12-23-background-reliability-design.md).
import assert from "node:assert/strict";

type Run = { runId: string; threadId: string; botId: string; messageId: string; connection: { id: string } };
const runs: Run[] = [];
const cancels: string[] = [];
const forgets: string[] = [];
const acks: string[] = [];
const approves: [string, boolean][] = [];
let hostEvent: (e: object) => void = () => undefined;
const store = new Map<string, string>();
const g = globalThis as Record<string, unknown>;
g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
g.window = Object.assign(globalThis, {
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  setTimeout,
  clearTimeout,
  desktop: {
    platform: "win32",
    host: {
      onEvent: (cb: typeof hostEvent) => ((hostEvent = cb), () => undefined),
      run: (r: Run) => (runs.push(r), Promise.resolve({ status: "accepted" })),
      // a host whose tool ignores the abort signal: Stop is sent, nothing ends
      cancel: (id: string) => (cancels.push(id), Promise.resolve()),
      forget: (id: string) => (forgets.push(id), Promise.resolve()),
      approve: (id: string, ok: boolean) => (approves.push([id, ok]), Promise.resolve(true)),
      ack: (id: string) => (acks.push(id), Promise.resolve()),
      attach: () => Promise.resolve([]),
      complete: () => Promise.resolve({ text: "", input: 0, output: 0 }),
    },
  },
});

// the fake clock: everything in the page reads Date.now
const realNow = Date.now;
let clock = new Date(2026, 11, 23, 12, 0, 0).getTime();
Date.now = () => clock;
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  const { getState, setState } = await import("./store");
  const actions = await import("./actions");
  const { checkRunLimits, isRoutineRunning, isRoutineWaiting, newThread, append, releaseWaits, runAgent, runDeferred, runRoutine, stopThread, uid } = actions;
  const plan = await import("./planShare");

  let seq = 1000;
  const event = (r: Run, type: string, more: object = {}) => hostEvent({ type, runId: r.runId, threadId: r.threadId, botId: r.botId, messageId: r.messageId, seq: ++seq, ...more });
  const finish = (r: Run, text: string) => event(r, "done", { result: { text, input: 1, output: 1, cacheRead: 0 } });
  const ticks = (n: number, step = 30_000) => {
    for (let i = 0; i < n; i++) {
      clock += step;
      checkRunLimits(clock);
    }
  };
  const message = (r: Run) => getState().threads[r.threadId]!.messages.find((m) => m.id === r.messageId)!;
  const textOf = (r: Run) => {
    const b = message(r).body;
    return b.kind === "text" ? b.text : "";
  };

  setState((s) => ({
    connections: [
      { id: "gpt", name: "ChatGPT plan", kind: "chatgpt", baseUrl: "http://127.0.0.1:1", hasKey: true, createdAt: 0, enabled: true, background: true, models: [{ id: "g", label: "G" }] },
      { id: "or", name: "OpenRouter", kind: "openai", baseUrl: "http://127.0.0.1:1", hasKey: true, createdAt: 0, enabled: true, models: [{ id: "m", label: "M" }] },
    ] as never,
    bots: s.bots.map((b, i) => ({ ...b, modelId: i === 0 ? "gpt::g" : "or::m", backupModels: [], paused: false, budget: undefined, checkBeforeDone: false })),
    prefs: { ...s.prefs, suggestReplies: false },
    automations: [],
  }));
  const bot = getState().bots[0]!;
  const other = getState().bots[1]!;
  const routine = (id: string, more: object = {}) =>
    setState((s) => ({
      automations: [...s.automations.filter((a) => a.id !== id), { id, name: id, botId: bot.id, prompt: "Do the thing", schedule: { kind: "daily", time: "09:00" }, enabled: true, nextRun: clock, trigger: "schedule", maxMinutes: 5, ...more } as never],
    }));
  const auto = (id: string) => getState().automations.find((a) => a.id === id)!;

  /* ------------------------------------------------ a run that ignores Stop */
  routine("stuck");
  const first = runRoutine("stuck");
  await wait();
  assert.equal(runs.length, 1);
  const r1 = runs[0]!;
  assert.equal(r1.connection.id, "gpt");
  assert.ok(isRoutineRunning("stuck"));
  event(r1, "text", { delta: "Working on it" });
  ticks(9);
  assert.equal(cancels.length, 0, "4.5 of 5 minutes");
  ticks(1);
  assert.deepEqual(cancels, [r1.runId], "the time limit sends Stop");
  ticks(3);
  await wait();
  assert.ok(isRoutineRunning("stuck"), "90 s after Stop it still waits");
  ticks(1);
  await first;
  assert.ok(!isRoutineRunning("stuck"), "two minutes after Stop the routine is released");
  assert.equal(auto("stuck").lastOutcome?.summary, "stopped: didn't respond to Stop");
  assert.equal(auto("stuck").lastOutcome?.ok, false);
  assert.match(textOf(r1), /^Working on it\n\n\*Stopped: didn't respond to Stop\.\*$/);
  assert.ok(!getState().running[r1.threadId], "its thread isn't working any more");
  assert.deepEqual(forgets, [r1.runId], "the host is told to forget it");
  // late events from the forced run change nothing; a late question is declined; its tokens still count; its end is acknowledged
  const usageBefore = getState().usage.length;
  event(r1, "text", { delta: " and more" });
  event(r1, "approval", { approvalId: "late-card", tool: "write_file", summary: "Write a file" });
  event(r1, "risk-check", { connectionId: "gpt", model: "g", input: 5, output: 1 });
  finish(r1, "Finally done");
  await wait(80);
  assert.deepEqual(approves.at(-1), ["late-card", false]);
  assert.ok(!getState().threads[r1.threadId]!.messages.some((m) => m.id === "late-card"), "no card shows");
  assert.equal(getState().usage.length, usageBefore + 1, "the risk check's tokens are counted");
  assert.equal(getState().usage.at(-1)!.botId, bot.id, "to the forced run's agent");
  assert.ok(acks.includes(r1.runId), "its end is acknowledged");
  assert.match(textOf(r1), /Stopped: didn't respond to Stop/);
  assert.ok(!getState().running[r1.threadId]);
  assert.equal(auto("stuck").lastOutcome?.summary, "stopped: didn't respond to Stop");
  // it runs again on its next schedule
  setState((s) => ({ automations: s.automations.map((a) => (a.id === "stuck" ? { ...a, nextRun: clock } : a)) }));
  const again = runRoutine("stuck");
  await wait();
  assert.equal(runs.length, 2, "runs again");
  finish(runs[1]!, "Done this time");
  await again;
  assert.equal(auto("stuck").lastOutcome?.ok, true);

  /* ------------------------------------- a sleep doesn't eat the time limit */
  routine("sleepy");
  const sleepy = runRoutine("sleepy");
  await wait();
  const r3 = runs.at(-1)!;
  const cancelsBefore = cancels.length;
  ticks(1);
  ticks(1, 3 * 3_600_000); // three hours asleep between two ticks
  ticks(2);
  assert.equal(cancels.length, cancelsBefore, "2.5 minutes counted, not three hours");
  finish(r3, "Slept fine");
  await sleepy;
  assert.equal(auto("sleepy").lastOutcome?.ok, true);

  /* -------------------------------- the Stop button on a chat that ignores it */
  const chat = newThread(other.id, { title: "Chat", open: false });
  append(chat, { id: uid("m"), author: "user", at: clock, body: { kind: "text", text: "hello" } });
  const chatRun = runAgent(chat, 0);
  await wait();
  const r4 = runs.at(-1)!;
  assert.equal(r4.threadId, chat);
  stopThread(chat);
  assert.equal(cancels.at(-1), r4.runId);
  ticks(3);
  assert.ok(getState().running[chat], "still working 90 s after Stop");
  ticks(1);
  const forced = await chatRun;
  assert.equal(forced.forced, true);
  assert.ok(!getState().running[chat], "a minute later the thread is free");
  finish(r4, "late");
  await wait();
  assert.match(textOf(r4), /Stopped: didn't respond to Stop/);

  /* ---------------- a CLI agent's run forced off: the chat's next message works */
  setState((s) => ({ bots: s.bots.map((b) => (b.id === other.id ? { ...b, engine: { kind: "acp", preset: "codex", command: "codex-acp" } } : b)) }));
  const cli = newThread(other.id, { title: "CLI", open: false });
  append(cli, { id: uid("m"), author: "user", at: clock, body: { kind: "text", text: "build it" } });
  const cliRun = runAgent(cli, 0);
  await wait();
  const r5 = runs.at(-1)!;
  assert.equal(r5.threadId, cli);
  stopThread(cli);
  ticks(4);
  assert.equal((await cliRun).forced, true);
  assert.ok(forgets.includes(r5.runId), "the host ends its CLI session");
  append(cli, { id: uid("m"), author: "user", at: clock, body: { kind: "text", text: "try again" } });
  const next = runAgent(cli, 0);
  await wait();
  assert.notEqual(runs.at(-1)!.runId, r5.runId, "the next message starts a new run");
  finish(runs.at(-1)!, "Built");
  assert.equal((await next).ok, true);
  setState((s) => ({ bots: s.bots.map((b) => (b.id === other.id ? { ...b, engine: undefined } : b)) }));

  /* --------------------------------------------- the ChatGPT plan share */
  plan.resetPlanShare();
  const resetAt = clock + 100 * 60_000;
  plan.notePlanSignal("gpt", { kind: "reading", windows: [{ window: "5-hour", percent: 84, resetsAt: resetAt }] }, clock);
  routine("planned");
  assert.ok(isRoutineWaiting("planned"));
  const count = runs.length;
  await runRoutine("planned");
  assert.equal(runs.length, count, "over the share: a background run doesn't start");
  const waiting = auto("planned");
  const { clockTime } = await import("../lib/planShare");
  assert.equal(waiting.lastOutcome!.summary, `Waiting: your ChatGPT plan is at 84% (5-hour window), background work is kept under 80%. Tries again after ${clockTime(resetAt, clock)}`);
  assert.equal(waiting.nextRun, clock + 15 * 60_000, "looked at again within 15 minutes, not only at the reset");
  assert.ok(!isRoutineRunning("planned"));

  // Run now still runs
  const manual = runRoutine("planned", { manual: true });
  await wait();
  assert.equal(runs.length, count + 1, "a manual run is never held back");
  assert.equal(runs.at(-1)!.connection.id, "gpt");
  finish(runs.at(-1)!, "Manual done");
  await manual;

  // a chat the user started is never held back
  const myChat = newThread(bot.id, { title: "Mine", open: false });
  append(myChat, { id: uid("m"), author: "user", at: clock, body: { kind: "text", text: "hi" } });
  const mine = runAgent(myChat, 0);
  await wait();
  assert.equal(runs.length, count + 2);
  finish(runs.at(-1)!, "Hi");
  assert.equal((await mine).ok, true);

  // a Bot API or Slack request while nobody is at the PC: it says why it waits
  const away = newThread(bot.id, { title: "🔌 API", open: false });
  append(away, { id: uid("m"), author: "user", at: clock, body: { kind: "text", text: "status?" } });
  const held = await runAgent(away, 0, undefined, { background: true });
  assert.equal(held.refused, "plan");
  assert.equal(runs.length, count + 2);
  const card = getState().threads[away]!.messages.at(-1)!.body;
  assert.ok(card.kind === "error" && card.text.startsWith("Waiting: your ChatGPT plan is at 84%"));

  // a backup model on a connection that isn't limited is used instead
  setState((s) => ({ bots: s.bots.map((b) => (b.id === bot.id ? { ...b, backupModels: ["or::m"] } : b)) }));
  assert.ok(!isRoutineWaiting("planned"));
  routine("planned");
  const backed = runRoutine("planned");
  await wait();
  assert.equal(runs.length, count + 3);
  assert.equal(runs.at(-1)!.connection.id, "or", "the backup's connection");
  finish(runs.at(-1)!, "Done on the backup");
  await backed;
  assert.equal(auto("planned").lastOutcome?.ok, true);
  setState((s) => ({ bots: s.bots.map((b) => (b.id === bot.id ? { ...b, backupModels: [] } : b)) }));

  // a webhook's payload waits and goes once it's clear; more than 10 waiting drops the oldest
  routine("hooked", { trigger: "webhook" });
  const hooks: Promise<void>[] = [];
  for (let i = 0; i < 11; i++) hooks.push(runRoutine("hooked", { manual: true, background: true, payload: `p${i}` }));
  let firstDone = false;
  void hooks[0]!.then(() => (firstDone = true));
  await wait();
  assert.equal(runs.length, count + 3, "nothing ran");
  assert.ok(firstDone, "the oldest was dropped");
  assert.match(auto("hooked").lastOutcome!.summary, /^Waiting: .*the oldest was dropped$/);

  // the share switched off: the scheduled routine is due on the next tick, and waiting payloads go
  setState((s) => ({ prefs: { ...s.prefs, backgroundPlanShare: 0 } }));
  routine("released");
  const freeRun = runRoutine("released"); // runs: the share is off
  await wait();
  finish(runs.at(-1)!, "ran");
  await freeRun;
  setState((s) => ({ prefs: { ...s.prefs, backgroundPlanShare: 80 } }));
  setState((s) => ({ automations: s.automations.map((a) => (a.id === "released" ? { ...a, nextRun: clock } : a)) }));
  const ranBefore = runs.length;
  await runRoutine("released");
  assert.equal(runs.length, ranBefore, "waits again with the share back on");
  const moved = auto("released").nextRun;
  assert.ok(moved > clock);
  releaseWaits(clock);
  assert.equal(auto("released").nextRun, moved, "still over the share: stays moved");
  setState((s) => ({ prefs: { ...s.prefs, backgroundPlanShare: 0 } }));
  releaseWaits(clock + 1);
  assert.equal(auto("released").nextRun, clock + 1, "the reason went away: due at once");
  runDeferred();
  await wait();
  assert.equal(runs.length, ranBefore + 1, "one deferred payload started (one at a time per routine)");
  for (let i = 0; i < 10; i++) {
    finish(runs.at(-1)!, `hook ${i}`);
    await wait();
    runDeferred();
    await wait();
  }
  await Promise.all(hooks);
  assert.equal(runs.length, ranBefore + 10, "the ten kept payloads all ran");
  setState((s) => ({ prefs: { ...s.prefs, backgroundPlanShare: 80 } }));

  // an event trigger asking while its routine waits: the routine says why, once per wait
  routine("events", { trigger: "task-status" });
  setState((s) => ({ automations: s.automations.map((a) => (a.id === "events" ? { ...a, lastOutcome: undefined } : a)) }));
  assert.ok(isRoutineWaiting("events", true));
  assert.match(auto("events").lastOutcome!.summary, /^Waiting: your ChatGPT plan is at 84%/);
  setState((s) => ({ automations: s.automations.map((a) => (a.id === "events" ? { ...a, lastOutcome: { ok: true, summary: "x" } } : a)) }));
  isRoutineWaiting("events", true);
  assert.equal(auto("events").lastOutcome!.summary, "x", "written once per wait");
  // the event's run itself then waits: still one quiet notification for the wait, and only one
  const notices = () => getState().notices.filter((n) => n.title === "⏱ events").length;
  const noticesBefore = notices();
  const ev = { id: "e1", taskId: "t1", from: "todo", to: "done", at: clock } as never;
  const evRun = runRoutine("events", { taskEvent: ev });
  await wait();
  assert.equal(notices(), noticesBefore + 1, "the notification goes even though the outcome was already written");
  const evRun2 = runRoutine("events", { taskEvent: ev });
  await wait();
  assert.equal(notices(), noticesBefore + 1, "once per wait");
  void evRun;
  void evRun2;

  // after the reset it runs on the plan again
  const ranSoFar = runs.length - (count + 3);
  clock = resetAt + 1;
  routine("planned");
  assert.ok(!isRoutineWaiting("planned"));
  const after = runRoutine("planned");
  await wait();
  assert.equal(runs.length, count + ranSoFar + 4);
  assert.equal(runs.at(-1)!.connection.id, "gpt");
  finish(runs.at(-1)!, "Back on the plan");
  await after;

  // a limit reply without a reset time holds background work for an hour
  plan.notePlanSignal("gpt", { kind: "limit" }, clock);
  routine("planned");
  await runRoutine("planned");
  assert.equal(runs.length, count + ranSoFar + 4);
  assert.match(auto("planned").lastOutcome!.summary, /^Waiting: your ChatGPT plan reached its usage limit/);
  assert.match(auto("planned").lastOutcome!.summary, new RegExp(`Tries again after ${clockTime(clock + 3_600_000, clock)}$`));
  assert.equal(auto("planned").nextRun, clock + 15 * 60_000, "looked at again in 15 minutes");

  // the setting off: nothing is held back
  setState((s) => ({ prefs: { ...s.prefs, backgroundPlanShare: 0 } }));
  routine("planned");
  const off = runRoutine("planned");
  await wait();
  assert.equal(runs.length, count + ranSoFar + 5);
  finish(runs.at(-1)!, "No cap");
  await off;

  // the count when ChatGPT sends nothing readable: 32 runs per 5 hours at 80%
  setState((s) => ({ prefs: { ...s.prefs, backgroundPlanShare: 80 } }));
  plan.resetPlanShare();
  for (let i = 0; i < 31; i++) plan.noteBackgroundRun({ ref: "gpt::g", connectionId: "gpt", plan: true }, clock - 60_000);
  routine("counted");
  const last = runRoutine("counted");
  await wait();
  assert.equal(runs.length, count + ranSoFar + 6, "the 32nd run goes");
  finish(runs.at(-1)!, "32");
  await last;
  routine("counted");
  await runRoutine("counted");
  assert.equal(runs.length, count + ranSoFar + 6, "the 33rd waits");
  assert.match(auto("counted").lastOutcome!.summary, /^Waiting: background work made 32 runs on your ChatGPT plan in the last 5 hours \(about 80%\)/);

  Date.now = realNow;
  console.log("backgroundReliability checks passed");
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
