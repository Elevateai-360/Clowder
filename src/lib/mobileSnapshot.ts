/**
 * Pure builder for the redacted phone snapshot and the push-event list. No I/O, no store.
 * Only titles, names, short clipped summaries and ids leave here. Never message text,
 * approval previews, instructions, model ids, folders or tool arguments.
 */
import type { Automation, Bot, Message, Notice, Task, TaskStatus, Thread } from "../types";
import { withoutWrappers } from "./outsideData";
import type { MobileAgent, MobileEvent, MobileNeed, MobileSnapshot, ReviewStamp } from "./mobileTypes";

export interface SnapshotInput {
  bots: Bot[];
  threads: Record<string, Thread>;
  tasks: Task[];
  automations: Automation[];
  answers: Record<string, string>;
  dismissed: string[];
  desktop: { name: string; version: string };
  isApprovalLive(id: string): boolean;
  busyBotIds: Set<string>;
  errorBotIds: Set<string>;
}

export interface EventCursor {
  /** false until the first newEvents call, which only seeds the cursor and emits nothing */
  seeded: boolean;
  noticeIds: Set<string>;
  /** status, plus the review stage while in review ("in_review:you" / "in_review:agent") */
  taskStatus: Map<string, string>;
  /** message ids of questions that were waiting for an answer at the last call */
  questionIds: Set<string>;
}

export const emptyCursor = (): EventCursor => ({ seeded: false, noticeIds: new Set(), taskStatus: new Map(), questionIds: new Set() });

const taskKey = (t: Task): string => (t.status === "in_review" ? `in_review:${t.reviewStage ?? "agent"}` : t.status);

// A directory name may hold spaces ("ANIL B") but never runs into prose: it stops before a connecting word,
// and can't hold a colon, so a second drive letter ends it.
const SEG = String.raw`(?:(?! (?:and|or|with|to|from|into|in|on|for|then|the|at|is|as) )[^\\/"'<>|,;:\r\n])+`;
const WIN_PROFILE = String.raw`(?<!\w)[A-Za-z]:[\\/]Users[\\/]` + SEG + String.raw`[\\/][^\s"'<>|,;]*`; // C:\Users\<name with spaces>\...
const WIN_SPACED = String.raw`(?<!\w)[A-Za-z]:[\\/](?:` + SEG + String.raw`[\\/])*[^\s"'<>|,;\\/]*`;
const POSIX_PROFILE = String.raw`(?<![\w:/.])\/(?:Users|home)\/` + SEG.replace(String.raw`\\/`, "/") + String.raw`\/[^\s"'<>|,;]*`;
const POSIX_SPACED = String.raw`(?<![\w:/.])\/(?:` + SEG.replace(String.raw`\\/`, "/") + String.raw`\/)*[^\s"'<>|,;/]*\.\w{1,8}\b`;
const PATH_PATTERNS: RegExp[] = [
  /\\\\[^\s\\"'<>|]+(?:\\[^\s"'<>|,;]*)*/g, // UNC
  new RegExp(WIN_PROFILE, "g"),
  /(?<!\w)[A-Za-z]:[\\/][^\s"'<>|,;]*/g, // C:\... and C:/...
  /(?<![\w])~[\\/][^\s"'<>|,;]*/g, // ~/...
  new RegExp(POSIX_PROFILE, "g"),
  /(?<![\w:/.])\/(?:Users|home|var|etc|tmp|opt|usr|root|mnt|srv|private|Volumes)\/[^\s"'<>|,;]*/g, // known unix roots
  /(?<![\w:/.])\/[\w.-]+(?:\/[\w.-]+)+/g, // any other absolute path with 2+ segments
];

/** Replaces file-path-like tokens with [path]. Applied before clipping to every text built from message, notice or activity text. */
export function scrub(text: string): string {
  // the phone shows text, not the <outside-data> wrappers the model reads (src/lib/outsideData.ts)
  return PATH_PATTERNS.reduce((out, re) => out.replace(re, "[path]"), withoutWrappers(text ?? ""));
}

// a relative path: a directory separator and a file extension ("src/secret/keys.ts"). URLs are left alone (a "/" or "." before it).
const RELATIVE_PATH = /(?<![\w:/.\\-])(?:[\w.-]+[\\/])+[\w.-]*\.\w{1,8}\b/g;

/**
 * Tools whose describe() is a fixed shape (a path, a URL, an element number, a length). Their summary
 * gets scrubArgs. Everything else (shell, typed text, keys, SQL, memory, MCP, unknown tools) echoes raw
 * input, and a denylist can't catch an unquoted secret, so the phone gets the tool name only.
 */
const SAFE_DESCRIBE = new Set([
  "fetch_url", "list_files", "read_file", "write_file", "canvas_read", "canvas_edit",
  "browser_open", "browser_read", "browser_click", "browser_scroll", "browser_back",
  "computer_windows", "computer_read", "computer_focus", "computer_click",
  "cloud_screenshot", "cloud_click", "cloud_scroll", "cloud_type",
]);

/** The stricter scrub for a tool call: quoted text, URL userinfo/query/fragment and every kind of path are removed. */
export function scrubArgs(text: string): string {
  let out = (text ?? "")
    .replace(/"[^"\r\n]*"|\u201c[^\u201d\r\n]*\u201d|`[^`\r\n]*`|(?<![\w])'[^'\r\n]*'(?!\w)/g, "[text]")
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@"'<>]*@/gi, "$1")
    .replace(/(https?:\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/gi, "$1")
    .replace(/(\b[\w-]+(?:\.[\w-]+)+(?::\d+)?(?:\/[^\s?#"'<>]*)?)[?#][^\s"'<>]*/g, "$1");
  out = out.replace(new RegExp(WIN_SPACED + String.raw`(?<=\.\w{1,8})(?=$|[\s)])`, "g"), "[path]").replace(new RegExp(POSIX_SPACED, "g"), "[path]");
  out = scrub(out);
  return out.replace(RELATIVE_PATH, "[path]");
}

/**
 * What the phone sees of an approval ("tool_name described input"): the tool name alone unless the tool
 * is known to describe itself safely, and then only after scrubArgs.
 */
export function scrubSummary(text: string): string {
  const t = (text ?? "").trim();
  const name = t.match(/^[\w.-]+/)?.[0] ?? "";
  if (SAFE_DESCRIBE.has(name)) return scrubArgs(t);
  return name || "A tool call";
}

const ACTIVITY_CAP = 120;
const TEXT_CAP = 300;
const EVENT_BODY_CAP = 200;
const TASK_ITEMS_MAX = 100;
const STATUSES: TaskStatus[] = ["todo", "in_progress", "blocked", "in_review", "done", "cancelled"];

/** Trims to at most n characters including a trailing ellipsis when cut. */
export function clip(s: string, n: number): string {
  const text = (s ?? "").replace(/\s+/g, " ").trim();
  if (text.length <= n) return text;
  return text.slice(0, Math.max(0, n - 1)).trimEnd() + "…";
}

export const stampOf = (t: Task): ReviewStamp => ({
  status: t.status,
  reviewStage: t.reviewStage,
  reviewRounds: t.reviewRounds ?? 0,
  updatedAt: t.updatedAt,
});

/** What the agent produced for a review: its last text reply in the task thread, else the latest activity line. */
function reviewResult(task: Task, threads: Record<string, Thread>): string {
  const messages = task.threadId ? (threads[task.threadId]?.messages ?? []) : [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.author === "bot" && m.body.kind === "text") return m.body.text;
  }
  const latest = [...(task.activity ?? [])].sort((a, b) => b.at - a.at)[0];
  return latest?.text ?? "";
}

/** Questions still waiting for an answer from a visible agent: unanswered, not dismissed, and after the user's last message. */
function openQuestions(input: SnapshotInput, shown: Set<string>): { thread: Thread; message: Message; body: Extract<Message["body"], { kind: "question" }> }[] {
  const gone = new Set(input.dismissed);
  const out: { thread: Thread; message: Message; body: Extract<Message["body"], { kind: "question" }> }[] = [];
  for (const thread of Object.values(input.threads)) {
    if (!shown.has(thread.botId)) continue;
    const lastUser = thread.messages.map((m) => m.author).lastIndexOf("user");
    thread.messages.forEach((message, index) => {
      const body = message.body;
      if (body.kind === "question" && !input.answers[message.id] && !gone.has(message.id) && index > lastUser) out.push({ thread, message, body });
    });
  }
  return out;
}

export function buildSnapshot(input: SnapshotInput): MobileSnapshot {
  const { bots, threads, tasks, automations } = input;
  const visible = bots.filter((b) => !b.hidden);
  const threadList = Object.values(threads);

  const agents: MobileAgent[] = visible.map((bot) => {
    const own = threadList.filter((t) => t.botId === bot.id);
    const state: MobileAgent["state"] = bot.paused ? "paused" : input.errorBotIds.has(bot.id) ? "error" : input.busyBotIds.has(bot.id) ? "working" : "idle";
    const busyThread = input.busyBotIds.has(bot.id) ? own.filter((t) => t.status === "active").sort((a, b) => b.at - a.at)[0] : undefined;
    const task = tasks.find((t) => t.ownerId === bot.id && t.status === "in_progress");
    const activity = busyThread?.title ?? task?.title ?? "";
    const lastAt = Math.max(0, ...own.map((t) => Math.max(t.at, t.messages.at(-1)?.at ?? 0)));
    return {
      id: bot.id,
      name: bot.name,
      avatar: { from: bot.from, to: bot.to },
      role: bot.role,
      chief: !!bot.chief,
      crew: !!bot.crewAgent,
      state,
      activity: clip(scrub(activity), ACTIVITY_CAP),
      lastAt,
    };
  });
  const shown = new Set(visible.map((b) => b.id));

  const needs: MobileNeed[] = [];
  for (const task of tasks) {
    if (!shown.has(task.ownerId)) continue;
    if (task.status === "in_review" && task.reviewStage === "you") {
      needs.push({ kind: "review", taskId: task.id, title: clip(task.title, ACTIVITY_CAP), agentId: task.ownerId, result: clip(scrub(reviewResult(task, threads)), TEXT_CAP), expected: stampOf(task) });
    } else if (task.status === "blocked") {
      needs.push({ kind: "blocked", taskId: task.id, title: clip(task.title, ACTIVITY_CAP), agentId: task.ownerId, blocker: clip(scrub(task.blocker ?? ""), TEXT_CAP) });
    }
  }
  const openIds = new Set(openQuestions(input, shown).map((q) => q.message.id));
  const threadNeeds: { at: number; need: MobileNeed }[] = [];
  for (const thread of threadList) {
    if (!shown.has(thread.botId)) continue;
    thread.messages.forEach((message) => {
      const body = message.body;
      if (body.kind === "question" && openIds.has(message.id)) {
        threadNeeds.push({
          at: message.at,
          need: {
            kind: "question",
            messageId: message.id,
            threadId: thread.id,
            agentId: thread.botId,
            threadTitle: clip(thread.title, ACTIVITY_CAP),
            title: clip(body.title, ACTIVITY_CAP),
            prompt: clip(scrub(body.prompt), TEXT_CAP),
            ...(body.hint ? { hint: clip(scrub(body.hint), TEXT_CAP) } : {}),
            options: body.options.map((o) => ({ key: o.key, label: clip(o.label, ACTIVITY_CAP) })),
          },
        });
      }
      // access-level cards need the full desktop UI; the phone never sees them
      if (body.kind === "approval" && body.status === "pending" && !body.access && input.isApprovalLive(message.id)) {
        threadNeeds.push({
          at: message.at,
          need: {
            kind: "approval",
            messageId: message.id,
            threadId: thread.id,
            agentId: shown.has(body.botId) ? body.botId : thread.botId,
            action: clip(body.action, ACTIVITY_CAP),
            summary: clip(scrubSummary(body.summary), TEXT_CAP),
            threadTitle: clip(thread.title, ACTIVITY_CAP),
          },
        });
      }
    });
  }
  threadNeeds.sort((a, b) => b.at - a.at);
  needs.push(...threadNeeds.map((n) => n.need));

  const counts = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<TaskStatus, number>;
  for (const t of tasks) counts[t.status] += 1;
  const items = [...tasks]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, TASK_ITEMS_MAX)
    .map((t) => ({ id: t.id, title: clip(t.title, ACTIVITY_CAP), agentId: t.ownerId, status: t.status, reviewStage: t.reviewStage, updatedAt: t.updatedAt }));

  return {
    v: 1,
    desktop: input.desktop,
    agents,
    needs,
    tasks: { counts, items },
    automations: automations.map((a) => ({
      id: a.id,
      name: clip(a.name, ACTIVITY_CAP),
      agentId: a.botId,
      enabled: a.enabled,
      // nextRun is the stored next scheduled run kept current by the scheduler
      ...(a.enabled && a.nextRun ? { nextAt: a.nextRun } : {}),
      ...(a.lastOutcome ? { lastOutcome: a.lastOutcome.ok ? ("ok" as const) : ("failed" as const) } : {}),
    })),
  };
}

export function newEvents(prev: EventCursor, input: SnapshotInput & { notices: Notice[] }): { events: MobileEvent[]; next: EventCursor } {
  const nameOf = (botId: string | undefined) => input.bots.find((b) => b.id === botId)?.name ?? "Clowder";
  const events: MobileEvent[] = [];
  const taskStatus = new Map<string, string>(input.tasks.map((t) => [t.id, taskKey(t)]));
  const open = openQuestions(input, new Set(input.bots.filter((b) => !b.hidden).map((b) => b.id)));
  const next: EventCursor = {
    seeded: true,
    noticeIds: new Set([...prev.noticeIds, ...input.notices.map((n) => n.id)]),
    taskStatus,
    questionIds: new Set(open.map((q) => q.message.id)),
  };
  // the first publish after pairing only records what exists; history is never pushed
  if (!prev.seeded) return { events, next };

  for (const n of input.notices) {
    if (prev.noticeIds.has(n.id)) continue;
    const thread = n.threadId ? input.threads[n.threadId] : undefined;
    // no thread: fall back to the chief (else first) agent, since a ref must always resolve on the phone
    const fallback = input.bots.find((b) => b.chief) ?? input.bots[0];
    events.push({
      kind: n.kind,
      agent: nameOf(thread?.botId ?? (n.threadId ? undefined : fallback?.id)),
      title: clip(n.kind === "needs-you" ? scrubArgs(n.title) : scrub(n.title), ACTIVITY_CAP),
      // error notices carry raw error text: title only
      // a needs-you notice can be an approval, whose body is a tool call and its arguments
      body: n.kind === "error" ? "" : clip(n.kind === "needs-you" ? scrubSummary(n.body) : scrub(n.body), EVENT_BODY_CAP),
      ref: n.threadId ? `thread:${n.threadId}` : `agent:${fallback?.id ?? "clowder"}`,
      at: n.at,
    });
  }

  for (const t of input.tasks) {
    const before = prev.taskStatus.get(t.id);
    const now = taskKey(t);
    if (before === undefined || before === now) continue;
    const base = { agent: nameOf(t.ownerId), ref: `task:${t.id}`, at: t.updatedAt };
    if (now === "in_review:you") events.push({ ...base, kind: "needs-you", title: "Needs your review", body: clip(scrub(t.title), EVENT_BODY_CAP) });
    else if (t.status === "done") events.push({ ...base, kind: "task", title: "Task done", body: clip(scrub(t.title), EVENT_BODY_CAP) });
    else if (t.status === "blocked") events.push({ ...base, kind: "needs-you", title: "Task blocked", body: clip(scrub(t.blocker ? `${t.title}: ${t.blocker}` : t.title), EVENT_BODY_CAP) });
  }

  // a question that wasn't waiting at the last call; only the short title goes out, never the prompt
  for (const q of open) {
    if (prev.questionIds.has(q.message.id)) continue;
    events.push({
      kind: "needs-you",
      agent: nameOf(q.thread.botId),
      title: "Has a question",
      body: clip(scrubArgs(q.body.title), EVENT_BODY_CAP),
      ref: `question:${q.message.id}`,
      at: q.message.at,
    });
  }

  return { events, next };
}
