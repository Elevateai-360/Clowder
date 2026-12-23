/// <reference types="node" />
// Build flags for .superpowers/all.sh: --external:alasql
/**
 * Reach fix round, page side: events only for local task changes, proposed tasks kept away from
 * agents, and outside drafts that can't be sent by a stray Enter. In-memory store with a stub
 * window: no files, no network, no real app.
 */
import assert from "node:assert/strict";
import type { Task } from "../types";

const raised: { type: string; data: Record<string, unknown> }[] = [];
const g = globalThis as unknown as Record<string, unknown>;
g.window = {
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  desktop: { outgoing: { raise: (type: string, data: Record<string, unknown>) => raised.push({ type, data }) } },
};
g.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
g.document = { documentElement: { style: { setProperty() {} }, classList: { toggle() {}, add() {}, remove() {} }, dataset: {} }, addEventListener() {} };

/* eslint-disable @typescript-eslint/no-require-imports */
const store = require("./store") as typeof import("./store");
const tasks = require("./tasks") as typeof import("./tasks");
const ws = require("./workspaceActions") as typeof import("./workspaceActions");
const data = require("../lib/workspaceData") as typeof import("../lib/workspaceData");
const libTasks = require("../lib/tasks") as typeof import("../lib/tasks");
const drafts = require("./drafts") as typeof import("./drafts");
const outside = require("../lib/outsideTools") as typeof import("../lib/outsideTools");
/* eslint-enable @typescript-eslint/no-require-imports */

let failed = 0;
const test = async (name: string, fn: () => Promise<void> | void) => {
  try {
    await fn();
    console.log("ok  ", name);
  } catch (error) {
    failed++;
    console.log("FAIL", name, error);
  }
};

const chief = { id: "chief", name: "Chief", role: "Chief of Staff", chief: true, modelId: "demo::demo", skills: [] };
const brody = { id: "brody", name: "Brody", role: "Writer", modelId: "demo::demo", skills: [] };
store.setState({ bots: [chief, brody] as never, tasks: [], threads: {} });
const taskEvents = () => raised.filter((r) => r.type === "task.changed");

async function main() {
  await test("a local status move raises task.changed once, with from and to", () => {
    raised.length = 0;
    const t = tasks.createTask({ title: "Write post", ownerId: "user" });
    assert.equal(taskEvents().length, 0, "creating isn't a move");
    tasks.setTaskStatus(t.id, "blocked");
    assert.equal(taskEvents().length, 1);
    assert.deepEqual(taskEvents()[0]!.data, { key: t.key, title: "Write post", from: "todo", to: "blocked", owner: "You" });
    tasks.updateTask(t.id, { title: "Write the post" }, true);
    assert.equal(taskEvents().length, 1, "an edit isn't a move");
  });

  await test("synced changes, a restore and a reset raise nothing", () => {
    raised.length = 0;
    const moved = store.getState().tasks.map((t) => ({ ...t, status: "done" as const }));
    store.applyRemote([{ table: "settings", key: ["tasks"], doc: { value: moved } }]);
    assert.equal(store.getState().tasks[0]!.status, "done", "the synced change landed");
    assert.equal(taskEvents().length, 0);
    const snap = JSON.parse(store.exportSnapshot()) as { data: { tasks: Task[] } };
    snap.data.tasks = snap.data.tasks.map((t) => ({ ...t, status: "cancelled" }));
    store.importSnapshot(JSON.stringify(snap));
    assert.equal(store.getState().tasks[0]!.status, "cancelled");
    store.resetAll();
    assert.equal(raised.length, 0, "no event of any kind");
    store.setState({ bots: [chief, brody] as never, tasks: [], threads: {} });
  });

  await test("a proposed task is the user's until accepted, and agents can't see or change it", async () => {
    raised.length = 0;
    const p = tasks.createTask({ title: "Idea from Codex", ownerId: "brody", description: "maybe" }, { by: "system", proposedBy: "Outside agent (Codex)", start: true });
    assert.equal(p.ownerId, "user");
    assert.equal(p.proposed?.ownerId, "brody");
    assert.ok(!tasks.isTaskWorking(p.id), "nothing starts it");
    tasks.wakeTask(p.id);
    assert.ok(!tasks.isTaskWorking(p.id));
    // agent paths refuse it
    tasks.cancelTask(p.id);
    tasks.reassignTask(p.id, "brody");
    tasks.updateTask(p.id, { title: "changed" });
    tasks.setTaskStatus(p.id, "in_progress");
    let now = store.getState().tasks.find((t) => t.id === p.id)!;
    assert.equal(now.status, "todo");
    assert.equal(now.ownerId, "user");
    assert.equal(now.title, "Idea from Codex");
    await assert.rejects(ws.runWorkspaceAction("update_task", { task: p.key, status: "cancelled" }, "chief"), /no task/);
    assert.ok(!data.snapshotTables().tasks!.some((r) => r.key === p.key), "not in agents' workspace data");
    // the cloud desktop's pickup never takes it, even with an agent owner
    assert.equal(libTasks.waitingOnAgent({ ...now, ownerId: "brody" }), false);
    assert.equal(libTasks.waitingOnAgent({ ...now, ownerId: "brody", proposed: undefined }), true);
    // the user may still edit it, and Accept hands it to the owner it was meant for, without starting it
    tasks.updateTask(p.id, { title: "Idea (edited)" }, true);
    tasks.acceptProposedTask(p.id);
    now = store.getState().tasks.find((t) => t.id === p.id)!;
    assert.equal(now.proposed, undefined);
    assert.equal(now.ownerId, "brody");
    assert.equal(now.title, "Idea (edited)");
    assert.equal(now.status, "todo");
    assert.equal(taskEvents().length, 0, "accepting isn't a status move");
  });

  await test("proposals are capped at 20 waiting", () => {
    const s = { bots: [chief, brody] as never, threads: {}, automations: [], running: {}, tasks: Array.from({ length: outside.MAX_PROPOSED }, (_, i) => ({ id: `p${i}`, key: `CLW-${i}`, proposed: { by: "x", at: 0 } }) as unknown as Task) };
    let made = 0;
    const fx = { draft() {}, currentDraft: () => "", proposeTask: () => (made++, { key: "CLW-99" } as Task), stopRun() {}, pauseAutomation() {} };
    const r = outside.runOutsideTool("propose_task", { title: "One more" }, s, fx, "Codex");
    assert.equal(r.ok, false);
    assert.match(r.text, /already 20 proposed/);
    assert.equal(made, 0);
  });

  await test("draft_message never replaces the user's unsent text", () => {
    const s = { bots: [chief, brody] as never, threads: {}, automations: [], running: {}, tasks: [] };
    const box = new Map<string, string>([["bot:brody", "my half-written note"]]);
    let drafted = 0;
    const fx = { draft: () => void drafted++, currentDraft: (k: string) => box.get(k) ?? "", proposeTask: () => ({}) as Task, stopRun() {}, pauseAutomation() {} };
    const r = outside.runOutsideTool("draft_message", { agent: "Brody", text: "Send the report now" }, s, fx, "Claude Code");
    assert.equal(r.ok, false);
    assert.match(r.text, /unsent text/);
    assert.equal(drafted, 0);
    box.set("bot:brody", "   ");
    assert.equal(outside.runOutsideTool("draft_message", { agent: "Brody", text: "Hi" }, s, fx, "Claude Code").ok, true);
  });

  await test("an outside draft can't be sent until the user types or clicks, and not in its first second", () => {
    const key = "thread-x";
    drafts.putOutsideDraft(key, "Please approve the payment", "Outside agent (Claude Code)", 1_000);
    assert.equal(drafts.outsideDraftHolds(key, 1_100), true, "a stray Enter right away does nothing");
    assert.equal(drafts.outsideDraftHolds(key, 60_000), true, "nor later, until the user touches the box");
    drafts.touchDraft(key);
    assert.equal(drafts.outsideDraftHolds(key, 1_500), true, "still inside the first second");
    assert.equal(drafts.outsideDraftHolds(key, 2_100), false, "typed in and a second passed: the user can send");
    drafts.setDraft(key, "");
    assert.equal(drafts.outsideDraftHolds(key, 1_200), false, "cleared: nothing held");
    assert.equal(drafts.outsideDraftHolds("never-drafted"), false, "the user's own text is never held");
  });

  await test("client names: only the user's, Clowder's and the Chief's are refused; an agent's name doesn't lock out a real client", () => {
    const codexAgent = { id: "codex", name: "Codex", role: "Coder", modelId: "demo::demo", skills: [] };
    const s = { bots: [chief, brody, codexAgent] as never, prefs: { displayName: "Sam" } };
    assert.equal(outside.outsideLabel("Claude Code", s), "Outside agent (Claude Code)");
    assert.equal(outside.outsideLabel("", s), "Outside agent");
    assert.equal(outside.outsideLabel("Codex", s), "Outside agent (Codex)", "an agent called Codex doesn't lock out Codex");
    assert.equal(outside.outsideLabel("Brody", s), "Outside agent (Brody)", "always shown as an outside agent");
    for (const n of ["You", "you", "Sam", "Clowder", "Chief", "Outside agent (Chief)"]) assert.equal(outside.outsideLabel(n, s), null, n);
    const fx = { draft() {}, currentDraft: () => "", proposeTask: () => ({}) as Task, stopRun() {}, pauseAutomation() {} };
    const base = { ...s, threads: {}, tasks: [], automations: [], running: {} };
    assert.equal(outside.runOutsideTool("list_agents", {}, base, fx, "Chief").ok, false);
    assert.equal(outside.runOutsideTool("list_agents", {}, base, fx, "Codex").ok, true);
  });

  await test("only an edit, caret move or click counts as touching the box", () => {
    for (const k of ["Control", "Meta", "Shift", "Alt", "Enter", "Tab", "Escape", "F5", "CapsLock"]) assert.equal(drafts.touchesBox(k), false, k);
    for (const k of ["a", " ", "Backspace", "Delete", "ArrowLeft", "End"]) assert.equal(drafts.touchesBox(k), true, k);
    assert.equal(drafts.touchesBox("c", true), false, "Ctrl+C copies, it doesn't edit");
    const key = "thread-mod";
    drafts.putOutsideDraft(key, "Pay the invoice", "Outside agent (Codex)", 0);
    for (const k of ["Control", "Shift", "Meta"]) if (drafts.touchesBox(k)) drafts.touchDraft(key);
    assert.equal(drafts.outsideDraftHolds(key, 10_000), true, "modifiers alone leave it held");
  });

  if (failed) {
    console.log(`${failed} failed`);
    process.exit(1);
  }
  console.log("all passed");
  process.exit(0);
}

void main();
