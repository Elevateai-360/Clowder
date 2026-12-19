/**
 * Which work belongs to a "Hey Chief" request, however far it was handed on. The mark is the voice
 * thread's id (`voiceFrom`): on a thread the request opened, or on the one message and reply that a
 * teammate's own thread got from it. Everything here reads saved state, so it's right after a reload.
 */
import type { Message, QueuedItem, Thread } from "../types";

/** The voice thread this thread's next run works for: the message's own mark, else the thread's. */
export function voiceFromOf(thread: Thread, item?: { voiceFrom?: string }): string | undefined {
  return item?.voiceFrom ?? thread.voiceFrom ?? (thread.voice ? thread.id : undefined);
}

/** What a run from this thread is to the approval rules: the voice thread itself, or work it handed on. */
export function voiceRunKind(thread: Thread, voiceFrom?: string): "chief" | "teammate" | undefined {
  if (thread.voice) return "chief";
  return voiceFromOf(thread, { voiceFrom }) ? "teammate" : undefined;
}

/** The voice thread, or a thread that was opened for its request: everything in it is that work. */
function wholly(thread: Thread, voiceId: string): boolean {
  return (thread.voice && thread.id === voiceId) || thread.voiceFrom === voiceId;
}

function lastRunMark(thread: Thread): string | undefined {
  for (let i = thread.messages.length - 1; i >= 0; i--) if (thread.messages[i]!.runId) return thread.messages[i]!.voiceFrom;
  return undefined;
}

function runsFor(thread: Thread, voiceId: string): boolean {
  return wholly(thread, voiceId) || lastRunMark(thread) === voiceId;
}

/** Threads working on, or about to work on, this voice thread's requests. A paused queue isn't about to do anything. */
export function voiceWork(threads: Record<string, Thread>, running: (threadId: string) => boolean, voiceId: string): string[] {
  return Object.values(threads)
    .filter(
      (t) =>
        (running(t.id) && runsFor(t, voiceId)) ||
        (!t.queuePaused && !!t.queue?.some((q) => wholly(t, voiceId) || q.voiceFrom === voiceId)),
    )
    .map((t) => t.id);
}

/**
 * What "stop" ends: the running threads, the hand-offs whose answer is no longer wanted, and what stays in
 * each queue the request had put something in (messages the user typed themselves).
 */
export function planVoiceStop(
  threads: Record<string, Thread>,
  running: (threadId: string) => boolean,
  voiceId: string,
): { stop: string[]; cancel: string[]; queues: Record<string, QueuedItem[]> } {
  const all = Object.values(threads);
  const queues: Record<string, QueuedItem[]> = {};
  for (const t of all) {
    const mine = t.queue?.filter((q) => q.voiceFrom !== voiceId && !(q.voiceTurn && wholly(t, voiceId)));
    if (mine && mine.length !== t.queue!.length) queues[t.id] = mine;
  }
  return {
    stop: all.filter((t) => running(t.id) && runsFor(t, voiceId)).map((t) => t.id),
    cancel: all.filter((t) => t.originCardId && wholly(t, voiceId)).map((t) => t.id),
    queues,
  };
}

/** An approval card raised by this voice thread's work, so it's asked aloud. */
export function isVoiceCard(thread: Thread, m: Message, voiceId: string): boolean {
  return m.body.kind === "approval" && (m.voiceFrom === voiceId || wholly(thread, voiceId));
}

/**
 * The user's spoken request, for the voice risk judge: the latest thing said; after a repeat-back (Strict) that is the
 * "yes", so the request it confirmed comes first. Never just "yes".
 */
export function spokenRequest(messages: Message[]): string {
  const said = messages.filter((m) => m.author === "user" && m.body.kind === "text");
  const last = said.at(-1);
  if (!last || last.body.kind !== "text") return "";
  const prev = said.at(-2);
  if (last.voiceTurn?.stage === "act" && prev?.voiceTurn?.stage === "restate" && prev.body.kind === "text") return `${prev.body.text} (then said: "${last.body.text}")`;
  return last.body.text;
}
