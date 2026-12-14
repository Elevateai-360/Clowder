import { askPlan, CONTEXT_OVERFLOW_MESSAGE, FOLLOW_UP_EMAIL_PROMPT, isContextOverflow, meetingAskContext, meetingSummaryPrompt, parseMeetingSummary, type Meeting } from "../lib/meetings";
import { append, closeSheet, newThread, runAgent, selectThread, uid } from "./actions";
import { getState } from "./store";
import { teachingReady } from "../lib/teaching";
import { createTask } from "./tasks";

const summarizing = new Set<string>();
export async function reconcileMeetingSummary(m: Meeting): Promise<void> {
  const api = window.desktop?.meetings, run = m.summaryRun;
  if (!api || !run || run.revision !== m.transcript.revision || getState().running[run.threadId]) return;
  const reply = getState().threads[run.threadId]?.messages.filter((x) => x.author === "bot").at(-1);
  if (!reply || reply.streaming || (!reply.runDone && reply.body.kind !== "error" && !reply.completion) || m.summary?.replyId === reply.id || m.summaryError) return;
  try {
    if (reply.body.kind !== "text" || reply.completion !== "finished") throw Error("The summary did not finish. Open its conversation or retry.");
    const value = parseMeetingSummary(reply.body.text, m.transcript.segments);
    await api.saveSummary(m.id, run.revision, run.threadId, reply.id, value);
  } catch (e) { await api.saveSummary(m.id, run.revision, run.threadId, reply.id, undefined, e instanceof Error ? e.message : "Couldn't read the summary."); }
}
/** This step consumes only the saved transcript; it has no capture/transcription dependency. */
export async function summarizeMeeting(id: string, botId: string): Promise<void> {
  const api = window.desktop?.meetings; if (!api || summarizing.has(id)) return;
  const m = await api.get(id), s = getState(), bot = s.bots.find((b) => b.id === botId);
  if (!teachingReady(bot, s)) throw Error("Choose an agent with a connected AI provider.");
  if (m.summaryRun && s.running[m.summaryRun.threadId]) throw Error("A summary is already being generated.");
  if (!m.transcript.segments.length || m.transcribing || m.audio?.phase === "recording") throw Error("Save a completed transcript first.");
  summarizing.add(id);
  try {
    const threadId = newThread(botId, { title: `Meeting · ${m.title}`, toolsOff: true, meeting: id, open: false });
    await api.summaryRun(id, m.transcript.revision, threadId);
    append(threadId, { id: uid("m"), author: "user", at: Date.now(), body: { kind: "text", text: meetingSummaryPrompt(m.title, m.transcript.segments, m.notes) } });
    const outcome = await runAgent(threadId);
    if (!outcome.ok) {
      const reply = getState().threads[threadId]?.messages.filter((x) => x.author === "bot").at(-1);
      const failure = reply?.body.kind === "error" ? reply.body.text : "Summary generation did not finish. Open the conversation for details or retry.";
      await api.saveSummary(id, m.transcript.revision, threadId, reply?.id ?? "incomplete", undefined, isContextOverflow(failure) ? CONTEXT_OVERFLOW_MESSAGE : failure);
      return;
    }
    await reconcileMeetingSummary(await api.get(id));
  } finally { summarizing.delete(id); }
}
export function meetingActionTask(m: Meeting, index: number) {
  const summary = m.summary;
  if (!summary || summary.revision !== m.transcript.revision) throw Error("Generate a summary of the current transcript first.");
  const action = summary.value.actions[index]; if (!action) throw Error("That action item no longer exists.");
  const existing = getState().tasks.find((t) => t.meetingSource?.meetingId === m.id && t.meetingSource.replyId === summary.replyId && t.meetingSource.actionIndex === index);
  if (existing) return existing;
  return createTask({ title: action.title, ownerId: "user", description: `From meeting: ${m.title}\n${action.owner ? `Stated owner: ${action.owner}\n` : ""}${action.due ? `Stated deadline: ${action.due}\n` : ""}${action.evidence ? `\nTranscript evidence: “${action.evidence}”${action.verified === false ? " (quote not found in transcript)" : ""}` : ""}`, meetingSource: { meetingId: m.id, replyId: summary.replyId, actionIndex: index } }, { start: false });
}
/** Questions go to the meeting's own Ask conversation (never the summary one), fresh whenever the transcript changes. */
export async function askMeeting(id: string, botId: string, question: string): Promise<string> {
  const api = window.desktop?.meetings; if (!api) throw Error("Meetings need the desktop app.");
  if (!question.trim()) throw Error("Type a question first.");
  const s = getState();
  if (!teachingReady(s.bots.find((b) => b.id === botId), s)) throw Error("Choose an agent with a connected AI provider.");
  const m = await api.get(id);
  if (!m.transcript.segments.length) throw Error("Save a transcript first.");
  let threadId = m.askRun?.threadId ?? "", text = question.trim();
  if (askPlan(m, !!(threadId && getState().threads[threadId])) === "new") {
    threadId = newThread(botId, { title: `Ask · ${m.title}`, toolsOff: true, meeting: id, open: false });
    await api.askRun(id, m.transcript.revision, threadId);
    text = `${meetingAskContext(m)}\n\nQuestion: ${text}`;
  }
  if (getState().running[threadId]) throw Error("The agent is still answering. Try again in a moment.");
  append(threadId, { id: uid("m"), author: "user", at: Date.now(), body: { kind: "text", text } });
  closeSheet(); selectThread(threadId); void runAgent(threadId);
  return threadId;
}
export const followUpEmail = (id: string, botId: string) => askMeeting(id, botId, FOLLOW_UP_EMAIL_PROMPT);
