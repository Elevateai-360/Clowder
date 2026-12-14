import { meetingSummaryPrompt, parseMeetingSummary, type Meeting } from "../lib/meetings";
import { append, newThread, runAgent, uid } from "./actions";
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
    append(threadId, { id: uid("m"), author: "user", at: Date.now(), body: { kind: "text", text: meetingSummaryPrompt(m.title, m.transcript.segments) } });
    const outcome = await runAgent(threadId);
    if (!outcome.ok) {
      const reply = getState().threads[threadId]?.messages.filter((x) => x.author === "bot").at(-1);
      await api.saveSummary(id, m.transcript.revision, threadId, reply?.id ?? "incomplete", undefined, reply?.body.kind === "error" ? reply.body.text : "Summary generation did not finish. Open the conversation for details or retry.");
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
  return createTask({ title: action.title, ownerId: "user", description: `From meeting: ${m.title}\n${action.owner ? `Stated owner: ${action.owner}\n` : ""}${action.due ? `Stated deadline: ${action.due}\n` : ""}\nTranscript evidence: “${action.evidence}”`, meetingSource: { meetingId: m.id, replyId: summary.replyId, actionIndex: index } }, { start: false });
}
