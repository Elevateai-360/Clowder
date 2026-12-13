import { canAcceptTeachingTest, parseTeachingSkill, teachingApprovalValid, teachingDraftPrompt, teachingReady, teachingRunPrompt, teachingSignature, teachingTestReply, validTeachingSkill } from "../lib/teaching";
import { dateInput, joinDateTime, nextRunAfter } from "../lib/schedule";
import { append, newThread, runAgent, stopThread, uid } from "./actions";
import { saveAutomation } from "./automations";
import { getState, setState } from "./store";
import type { TeachingWorkflow } from "../types";

function current(): TeachingWorkflow {
  const w = getState().teaching;
  if (!w) throw new Error("Start a teaching session first.");
  return w;
}

function busy(w: TeachingWorkflow): boolean {
  const running = getState().running;
  return !!((w.generationThreadId && running[w.generationThreadId]) || (w.test && running[w.test.threadId]));
}

function patch(id: string, fields: Partial<TeachingWorkflow>): void {
  setState((s) => s.teaching?.id === id ? { teaching: { ...s.teaching, ...fields } } : {});
}

export function startTeaching(botId: string): void {
  const old = getState().teaching;
  if (old && old.phase !== "done") return; // Closing the panel never discards unfinished work.
  setState({ teaching: {
    id: uid("teach"), botId, phase: "teach", name: "", demonstration: "", testPrompt: "",
    schedule: { kind: "daily", time: "09:00", start: joinDateTime(dateInput(Date.now()), "09:00") },
  } });
}

export function editTeaching(fields: Partial<Pick<TeachingWorkflow, "name" | "demonstration" | "sourceThreadId" | "botId" | "draft" | "testPrompt" | "schedule">>): void {
  const w = current();
  if (busy(w)) throw new Error("Stop the current run before editing this workflow.");
  const changed = (key: keyof typeof fields) => key in fields && JSON.stringify(fields[key]) !== JSON.stringify(w[key]);
  const inputChanged = changed("name") || changed("demonstration") || changed("botId");
  patch(w.id, {
    ...fields, error: undefined,
    ...((inputChanged || changed("draft") || changed("testPrompt")) ? { test: undefined } : {}),
    ...(inputChanged ? { generationThreadId: undefined, generationProcessed: undefined } : {}),
  });
}

export function teachingStep(phase: "teach" | "review" | "test" | "schedule"): void {
  const w = current();
  if (busy(w)) throw new Error("Stop the current run before going back.");
  if ((phase === "test" || phase === "schedule") && !validTeachingSkill(w.draft)) throw new Error("Review the skill's name and instructions first.");
  if (phase === "schedule" && !teachingApprovalValid(w, getState())) throw new Error("Review and approve a successful test before scheduling.");
  patch(w.id, { phase, error: undefined });
}

export function writeTeachingDraft(): void {
  const w = current();
  if (busy(w)) throw new Error("Stop drafting before writing your own skill.");
  patch(w.id, { phase: "review", draft: w.draft ?? { name: w.name, description: "", instructions: w.demonstration }, error: undefined });
}

export function reconcileTeachingDraft(): void {
  const s = getState();
  const w = s.teaching;
  if (!w || w.phase !== "teach" || !w.generationThreadId || s.running[w.generationThreadId]) return;
  const reply = s.threads[w.generationThreadId]?.messages.filter((m) => m.author === "bot").at(-1);
  if (!reply || reply.streaming || !reply.runDone || reply.id === w.generationProcessed) return;
  const draft = reply.body.kind === "text" && reply.completion === "finished" ? parseTeachingSkill(reply.body.text) : undefined;
  patch(w.id, draft
    ? { draft, phase: "review", test: undefined, generationProcessed: reply.id, error: undefined }
    : { generationProcessed: reply.id, error: "That reply wasn't a complete skill draft. Open the conversation, retry, or write the draft yourself." });
}

export async function generateTeachingDraft(): Promise<void> {
  const s = getState();
  const w = current();
  if (busy(w)) return;
  if (!teachingReady(s.bots.find((b) => b.id === w.botId), s)) throw new Error("Choose an agent with a connected AI provider first.");
  if (w.name.trim().length < 3 || w.demonstration.trim().length < 20) throw new Error("Give the workflow a name and describe the example's steps first.");
  const threadId = newThread(w.botId, { title: `Teach · ${w.name.trim()}`, toolsOff: true, teaching: "draft", open: false });
  patch(w.id, { generationThreadId: threadId, generationProcessed: undefined, phase: "teach", error: undefined, test: undefined });
  append(threadId, { id: uid("m"), author: "user", at: Date.now(), body: { kind: "text", text: teachingDraftPrompt(w) } });
  try { await runAgent(threadId); }
  catch { if (getState().teaching?.generationThreadId === threadId) patch(w.id, { error: "Drafting didn't finish. Review the conversation before retrying." }); }
  reconcileTeachingDraft();
}

export async function testTeachingWorkflow(): Promise<void> {
  const s = getState();
  const w = current();
  if (busy(w)) return;
  if (!validTeachingSkill(w.draft) || !w.testPrompt.trim()) throw new Error("Review the skill and enter a request for the test.");
  if (!teachingReady(s.bots.find((b) => b.id === w.botId), s)) throw new Error("Choose an agent with a connected AI provider first.");
  const threadId = newThread(w.botId, { title: `Workflow test · ${w.draft.name}`, teaching: "test", open: false });
  patch(w.id, { phase: "test", test: { threadId, signature: teachingSignature(w, s) }, error: undefined });
  append(threadId, { id: uid("m"), author: "user", at: Date.now(), body: { kind: "text", text: teachingRunPrompt(w.draft, w.testPrompt) } });
  try { await runAgent(threadId); }
  catch { if (getState().teaching?.test?.threadId === threadId) patch(w.id, { error: "The test didn't finish. Review its conversation before retrying." }); }
}

export function stopTeachingRun(): void {
  const w = current();
  for (const id of [w.generationThreadId, w.test?.threadId]) if (id) stopThread(id);
}

/** Only an explicit acceptance of the actual completed reply saves a skill. */
export function acceptTeachingTest(): void {
  const s = getState();
  const w = current();
  if (!canAcceptTeachingTest(w, s) || !w.draft || !w.test) throw new Error("This test isn't ready to approve. Complete it with a real AI provider, then review the result.");
  const existing = s.skills.find((skill) => skill.id === w.skillId);
  const reuse = existing && existing.name === w.draft.name && existing.description === w.draft.description && existing.instructions === w.draft.instructions;
  const skill = { ...w.draft, id: reuse ? existing.id : uid("skill"), emoji: "🧠" };
  setState({
    skills: reuse ? s.skills : [...s.skills, skill],
    teaching: { ...w, skillId: skill.id, phase: "schedule", error: undefined, test: { ...w.test, accepted: true, acceptedReplyId: teachingTestReply(w, s)!.id } },
  });
}

export function scheduleTeachingWorkflow(): string {
  const s = getState();
  const w = current();
  if (w.automationId && s.automations.some((a) => a.id === w.automationId)) return w.automationId;
  if (!teachingApprovalValid(w, s) || !w.draft) throw new Error("The test or agent settings changed. Review and approve a new test before scheduling.");
  const next = nextRunAfter(w.schedule, Date.now() - 1);
  if (!Number.isFinite(next) || next <= Date.now()) throw new Error("Choose a future run time.");
  const routine = saveAutomation({
    id: uid("auto"), name: w.draft.name, botId: w.botId, prompt: teachingRunPrompt(w.draft, w.testPrompt),
    schedule: w.schedule, enabled: true, trigger: "schedule", type: "task", postTo: "run", maxMinutes: 180, runOn: "any",
  });
  patch(w.id, { automationId: routine.id, phase: "done", error: undefined });
  return routine.id;
}

export function finishTeachingWithoutSchedule(): void {
  const w = current();
  if (!teachingApprovalValid(w, getState()) || !w.skillId) throw new Error("Approve the tested skill first.");
  patch(w.id, { phase: "done", error: undefined });
}
