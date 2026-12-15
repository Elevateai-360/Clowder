/** Run: npx esbuild src/lib/mobileCommands.check.ts --bundle --platform=node --format=cjs --outfile=.tmp/check.cjs && node .tmp/check.cjs. Not part of the app bundle. */
import assert from "node:assert/strict";
import { applyCommand, type CommandDeps } from "./mobileCommands";
import type { MobileCommand } from "./mobileTypes";
import type { Bot, Message, Task } from "../types";

const NOW = 10_000_000;
const task = (extra: Partial<Task> = {}): Task =>
  ({ id: "t1", status: "in_review", reviewStage: "you", reviewRounds: 2, updatedAt: 7, ...extra }) as Task;
const stamp = { status: "in_review", reviewStage: "you", reviewRounds: 2, updatedAt: 7 };
const msg = (body: Message["body"]): Message => ({ id: "m1", author: "bot", body, at: 1 });
const approval = (extra: object = {}) => msg({ kind: "approval", botId: "a", action: "run", summary: "s", status: "pending", ...extra } as never);
const question = () => msg({ kind: "question", title: "T", prompt: "p", options: [{ key: "y", label: "Yes" }] });

function setup(o: { task?: Task; bots?: Record<string, Bot>; msgs?: Record<string, Message>; live?: boolean; answered?: boolean; throws?: boolean } = {}) {
  const calls: unknown[][] = [];
  const rec = (name: string) => (...a: unknown[]) => {
    calls.push([name, ...a]);
    if (o.throws) throw new Error("boom");
  };
  const deps: CommandDeps = {
    task: (id) => (id === "t1" ? (o.task ?? task()) : undefined),
    bot: (id) => o.bots?.[id],
    message: (th, id) => (th === "th" ? o.msgs?.[id] : undefined),
    isApprovalLive: () => o.live ?? true,
    answered: () => o.answered ?? false,
    approveTask: rec("approveTask"),
    requestChanges: rec("requestChanges"),
    resolveApproval: rec("resolveApproval"),
    answerQuestion: rec("answerQuestion"),
    setPaused: rec("setPaused"),
  };
  return { deps, calls };
}
const cmd = (kind: string, target: string, extra: Partial<MobileCommand> = {}): MobileCommand => ({ id: "c", kind, target, createdAt: NOW - 1000, ...extra });
const bot = (extra: Partial<Bot> = {}) => ({ id: "b", ...extra }) as Bot;

function expect(c: MobileCommand, o: Parameters<typeof setup>[0], state: string, result: string, calls: unknown[][]) {
  const s = setup(o);
  assert.deepEqual(applyCommand(c, NOW, s.deps), { state, result }, c.kind);
  assert.deepEqual(s.calls, calls, `${c.kind} calls`);
}

// task.*
expect(cmd("task.approve", "t1", { expected: stamp }), {}, "done", "Approved", [["approveTask", "t1"]]);
expect(cmd("task.request_changes", "t1", { expected: stamp, note: "fix it" }), {}, "done", "Changes requested", [["requestChanges", "t1", "fix it"]]);
expect(cmd("task.request_changes", "t1", { expected: stamp }), {}, "done", "Changes requested", [["requestChanges", "t1", ""]]);
const REV = "Already reviewed on desktop";
expect(cmd("task.approve", "t1", { expected: { ...stamp, reviewRounds: 3 } }), {}, "rejected", REV, []);
expect(cmd("task.approve", "t1", { expected: { ...stamp, updatedAt: 8 } }), {}, "rejected", REV, []);
expect(cmd("task.approve", "t1", { expected: { ...stamp, status: "in_progress" } }), { task: task({ status: "in_progress" }) }, "rejected", REV, []);
expect(cmd("task.approve", "t1"), {}, "rejected", REV, []);
expect(cmd("task.approve", "t1", { expected: "junk" }), {}, "rejected", REV, []);
expect(cmd("task.approve", "t1", { expected: { ...stamp, reviewStage: "agent" } }), { task: task({ reviewStage: "agent" }) }, "rejected", REV, []);
expect(cmd("task.approve", "nope", { expected: stamp }), {}, "rejected", REV, []);
// reviewRounds default 0 on both sides
expect(cmd("task.approve", "t1", { expected: { ...stamp, reviewRounds: 0 } }), { task: task({ reviewRounds: undefined }) }, "done", "Approved", [["approveTask", "t1"]]);

// approvals
const END = "This request ended on the desktop";
const m = { m1: approval() };
expect(cmd("approval.approve", "th/m1"), { msgs: m }, "done", "Approved", [["resolveApproval", "m1", true]]);
expect(cmd("approval.deny", "th/m1"), { msgs: m }, "done", "Denied", [["resolveApproval", "m1", false]]);
expect(cmd("approval.approve", "th/m1"), { msgs: m, live: false }, "rejected", END, []);
expect(cmd("approval.approve", "th/m1"), { msgs: { m1: approval({ status: "approved" }) } }, "rejected", END, []);
expect(cmd("approval.approve", "th/m1"), { msgs: { m1: approval({ access: true }) } }, "rejected", END, []);
expect(cmd("approval.deny", "th/m1"), { msgs: { m1: approval({ access: true }) } }, "rejected", END, []);
expect(cmd("approval.approve", "th/zz"), { msgs: m }, "rejected", END, []);
expect(cmd("approval.approve", "th/m1"), { msgs: { m1: question() } }, "rejected", END, []);

// questions
expect(cmd("question.answer", "th/m1", { note: "y" }), { msgs: { m1: question() } }, "done", "Answered", [["answerQuestion", "th", "m1", "y", "Yes"]]);
expect(cmd("question.answer", "th/m1", { note: "zz" }), { msgs: { m1: question() } }, "rejected", "That option isn't available any more", []);
expect(cmd("question.answer", "th/m1"), { msgs: { m1: question() } }, "rejected", "That option isn't available any more", []);
expect(cmd("question.answer", "th/m1", { note: "y" }), { msgs: { m1: question() }, answered: true }, "rejected", "Already answered on desktop", []);
expect(cmd("question.answer", "th/zz", { note: "y" }), { msgs: { m1: question() } }, "rejected", END, []);
expect(cmd("question.answer", "th/m1", { note: "y" }), { msgs: { m1: approval() } }, "rejected", END, []);

// malformed targets
const NS = "Not supported by this desktop";
for (const t of ["", "th", "/m1", "th/"]) {
  expect(cmd("approval.approve", t), { msgs: m }, "rejected", NS, []);
  expect(cmd("question.answer", t, { note: "y" }), { msgs: { m1: question() } }, "rejected", NS, []);
}

// agents
expect(cmd("agent.pause", "b"), { bots: { b: bot() } }, "done", "Paused", [["setPaused", "b", true]]);
expect(cmd("agent.resume", "b"), { bots: { b: bot({ paused: true }) } }, "done", "Resumed", [["setPaused", "b", false]]);
expect(cmd("agent.pause", "b"), { bots: { b: bot({ paused: true }) } }, "done", "Paused", []);
expect(cmd("agent.resume", "b"), { bots: { b: bot() } }, "done", "Resumed", []);
const crew = bot({ crewAgent: { id: "c" } as never });
expect(cmd("agent.pause", "b"), { bots: { b: crew } }, "rejected", "Crew agents are paused from the desktop", []);
expect(cmd("agent.resume", "b"), { bots: { b: crew } }, "rejected", "Crew agents are paused from the desktop", []);
expect(cmd("agent.pause", "zz"), { bots: { b: bot() } }, "rejected", NS, []);

// expiry (checked first, even for unknown kinds) and boundary
const EXP = "Desktop was offline — not applied";
const old = NOW - (30 * 60_000 + 1000);
expect(cmd("task.approve", "t1", { expected: stamp, createdAt: old }), {}, "expired", EXP, []);
expect(cmd("approval.approve", "th/m1", { createdAt: old }), { msgs: m }, "expired", EXP, []);
expect(cmd("agent.pause", "b", { createdAt: old }), { bots: { b: bot() } }, "expired", EXP, []);
expect(cmd("bogus", "x", { createdAt: old }), {}, "expired", EXP, []);
expect(cmd("agent.pause", "b", { createdAt: NOW - 30 * 60_000 }), { bots: { b: bot() } }, "done", "Paused", [["setPaused", "b", true]]);

// unknown kind
expect(cmd("bogus", "x"), {}, "rejected", NS, []);

// a throwing dep never escapes
const FAIL = "Couldn't apply on the desktop";
expect(cmd("task.approve", "t1", { expected: stamp }), { throws: true }, "rejected", FAIL, [["approveTask", "t1"]]);
expect(cmd("approval.approve", "th/m1"), { msgs: m, throws: true }, "rejected", FAIL, [["resolveApproval", "m1", true]]);
expect(cmd("agent.pause", "b"), { bots: { b: bot() }, throws: true }, "rejected", FAIL, [["setPaused", "b", true]]);
{
  const s = setup({ msgs: m });
  s.deps.message = () => { throw new Error("boom"); };
  assert.deepEqual(applyCommand(cmd("approval.approve", "th/m1"), NOW, s.deps), { state: "rejected", result: FAIL });
}

console.log("mobileCommands checks passed");
