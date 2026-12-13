/** Bundle with esbuild (platform=node), then run. No providers or user data. */
import assert from "node:assert/strict";
import type { AppState } from "../state/store";
import type { Bot, Message, ProviderConnection, TeachingWorkflow, Thread } from "../types";
import { canAcceptTeachingTest, demonstrationFrom, parseTeachingSkill, teachingApprovalValid, teachingDraftPrompt, teachingReady, teachingRunPrompt, teachingSignature } from "./teaching";
import { DEMO_MODEL } from "./providers";

const draft = { name: "Weekly recap", description: "Summarize a project's progress", instructions: "1. Read the supplied notes.\n2. Separate completed work from blockers.\n3. Summarize with references; ask for missing input." };
const bot: Bot = { id: "agent", name: "Helper", role: "Assistant", from: "#000", to: "#111", subtitle: "", modelId: "real::model", thinking: "auto", instructions: "Follow the user's request.", skills: [], workplace: "pc", computerLabel: "Computer" };
const connection: ProviderConnection = { id: "real", kind: "custom", name: "Test AI", baseUrl: "https://teaching.example.test/v1", models: [{ id: "model", label: "Test model" }], enabled: true, hasKey: false, createdAt: 0 };
const workflow: TeachingWorkflow = { id: "teach", botId: bot.id, phase: "test", name: draft.name, demonstration: "I read the notes, identify blockers, and write a weekly summary.", draft, testPrompt: "Summarize these notes: the prototype is complete, testing is blocked.", schedule: { kind: "daily", time: "09:00", start: Date.now() } };
const reply: Message = { id: "reply", author: "bot", at: 2, model: bot.modelId, runDone: true, completion: "finished", body: { kind: "text", text: "Completed: prototype. Blocked: testing." } };
const thread: Thread = { id: "test", botId: bot.id, title: "Workflow test", teaching: "test", status: "active", at: 1, messages: [
  { id: "request", author: "user", at: 1, body: { kind: "text", text: teachingRunPrompt(draft, workflow.testPrompt) } }, reply,
] };
const state = { bots: [bot], skills: [], connections: [connection], prefs: { features: {} }, threads: { test: thread }, running: {}, answers: {}, dismissed: [], apps: [] } as unknown as AppState;
workflow.test = { threadId: "test", signature: teachingSignature(workflow, state) };
const copy = () => ({ w: structuredClone(workflow), s: structuredClone(state) });

assert.deepEqual(parseTeachingSkill(JSON.stringify(draft)), draft);
assert.deepEqual(parseTeachingSkill("```json\n" + JSON.stringify(draft) + "\n```"), draft);
for (const value of ["not JSON", "[]", "null", '{"name":"X"}', JSON.stringify({ ...draft, instructions: "x".repeat(8001) }), JSON.stringify({ ...draft, name: 1 })]) assert.equal(parseTeachingSkill(value), undefined);
assert.equal(teachingReady(bot, state), true);
assert.equal(teachingReady({ ...bot, modelId: DEMO_MODEL }, state), false);
assert.equal(teachingReady({ ...bot, paused: true }, state), false);
assert.ok(teachingDraftPrompt(workflow).includes("Draft instructions only; do not perform the task"));
assert.equal(canAcceptTeachingTest(workflow, state), true);
assert.equal(teachingApprovalValid(workflow, state), false, "finishing the model turn never approves the test");

for (const completion of ["stopped", "declined"] as const) {
  const { w, s } = copy(); s.threads.test!.messages[1] = { ...reply, completion };
  assert.equal(canAcceptTeachingTest(w, s), false, `${completion} tests cannot be accepted`);
}
for (const changes of [{ streaming: true }, { runDone: false }, { model: DEMO_MODEL }, { tools: [{ id: "tool", name: "write_file", status: "error" as const }] }]) {
  const { w, s } = copy(); s.threads.test!.messages[1] = { ...reply, ...changes };
  assert.equal(canAcceptTeachingTest(w, s), false);
}
{
  const { w, s } = copy(); s.running.test = true;
  s.threads.test!.messages.push({ id: "approval", author: "system", at: 3, body: { kind: "approval", botId: bot.id, action: "write_file", summary: "Write", status: "pending" } });
  assert.equal(canAcceptTeachingTest(w, s), false, "an unresolved approval cannot pass a test");
  s.running.test = false;
  assert.equal(canAcceptTeachingTest(w, s), false, "a later interrupted turn must not reuse an older completed reply");
}
for (const change of [
  (w: TeachingWorkflow, _s: AppState) => { w.draft!.instructions += " Changed."; },
  (w: TeachingWorkflow, _s: AppState) => { w.testPrompt = "A different request"; },
  (_w: TeachingWorkflow, s: AppState) => { s.bots[0]!.instructions += " Changed."; },
  (_w: TeachingWorkflow, s: AppState) => { s.connections[0]!.baseUrl = "https://different.example.test"; },
  (_w: TeachingWorkflow, s: AppState) => { s.prefs.features.browser = false; },
]) {
  const { w, s } = copy(); change(w, s);
  assert.equal(canAcceptTeachingTest(w, s), false, "changed execution inputs invalidate the prior test");
}
{
  const { w, s } = copy(); delete s.threads.test;
  assert.equal(canAcceptTeachingTest(w, s), false, "deleted tests cannot be approved");
}
{
  const { w, s } = copy(); s.threads.test!.teaching = "draft";
  assert.equal(canAcceptTeachingTest(w, s), false, "drafting a skill is not a workflow test");
}
{
  const { w, s } = copy(); w.test!.accepted = true; w.test!.acceptedReplyId = reply.id; w.skillId = "skill";
  s.skills.push({ ...draft, id: "skill", emoji: "🧠" });
  assert.equal(teachingApprovalValid(w, s), true);
  const roundtrip = JSON.parse(JSON.stringify({ w, s }));
  assert.equal(teachingApprovalValid(roundtrip.w, roundtrip.s), true, "reviewed evidence survives JSON persistence");
  s.skills[0]!.instructions += " Edited later.";
  assert.equal(teachingApprovalValid(w, s), false, "an edited saved skill needs another approval");
}
const snapshot = teachingRunPrompt(draft, workflow.testPrompt);
assert.equal(snapshot, thread.messages[0]!.body.kind === "text" ? thread.messages[0]!.body.text : "");
const changed = { ...draft, instructions: "New instructions that were not tested." };
assert.notEqual(snapshot, teachingRunPrompt(changed, workflow.testPrompt));
const demo = demonstrationFrom(thread);
assert.ok(demo.includes("You:") && demo.includes("Agent:"));
assert.ok(demonstrationFrom({ ...thread, messages: [{ ...reply, streaming: true }] }) === "");
console.log("Teaching workflow checks passed");
