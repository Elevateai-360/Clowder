import type { Bot, Task, TaskStatus, Thread } from "../types";

export const STATUS_LABEL: Record<TaskStatus, string> = {
  todo: "To do",
  in_progress: "In progress",
  blocked: "Blocked",
  in_review: "In review",
  done: "Done",
  cancelled: "Cancelled",
};

export const STATUS_ORDER: TaskStatus[] = ["in_review", "blocked", "in_progress", "todo", "done", "cancelled"];
export const BOARD_COLUMNS: TaskStatus[] = ["todo", "in_progress", "blocked", "in_review", "done"];

export const STATUS_TONE: Record<TaskStatus, string> = {
  todo: "#8b8b93",
  in_progress: "#1084fe",
  blocked: "#f5a524",
  in_review: "#a855f7",
  done: "#3ecf8e",
  cancelled: "#6e6e6e",
};

export const TASK_PREFIX = "CLW";

export function nextKey(tasks: Task[]): string {
  const max = tasks.reduce((n, t) => Math.max(n, Number(t.key.split("-")[1]) || 0), 0);
  return `${TASK_PREFIX}-${max + 1}`;
}

/** A task an agent should be working on (what the cloud desktop picks up). Never a proposed one. */
export function waitingOnAgent(t: Task): boolean {
  if (t.proposed || t.ownerId === "user") return false;
  return t.status === "todo" || t.status === "in_progress" || (t.status === "in_review" && t.reviewStage === "agent");
}

/** Blockers that aren't done yet. */
export function openBlockers(task: Task, tasks: Task[]): Task[] {
  return task.blockedBy
    .map((id) => tasks.find((t) => t.id === id))
    .filter((t): t is Task => !!t && t.status !== "done" && t.status !== "cancelled");
}

export function childrenOf(task: Task, tasks: Task[]): Task[] {
  return tasks.filter((t) => t.parentId === task.id);
}

export function descendants(task: Task, tasks: Task[]): Task[] {
  const out: Task[] = [];
  const seen = new Set<string>([task.id]);
  const walk = (t: Task) => {
    for (const c of childrenOf(t, tasks)) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      out.push(c);
      walk(c);
    }
  };
  walk(task);
  return out;
}

/** done / total over a task's whole subtree (excluding cancelled). */
export function rollup(task: Task, tasks: Task[]): { done: number; total: number } {
  const list = descendants(task, tasks).filter((t) => t.status !== "cancelled");
  return { done: list.filter((t) => t.status === "done").length, total: list.length };
}

/** Everything a goal covers: tasks linked to it and their subtasks. */
export function goalTasks(goalId: string, tasks: Task[]): Task[] {
  const seen = new Set<string>();
  const out: Task[] = [];
  for (const root of tasks.filter((t) => t.goalId === goalId)) {
    for (const t of [root, ...descendants(root, tasks)]) {
      if (seen.has(t.id)) continue;
      seen.add(t.id);
      out.push(t);
    }
  }
  return out;
}

/** The goal a task serves, directly or through its parents. */
export function goalOf(task: Task, tasks: Task[]): string | undefined {
  let t: Task | undefined = task;
  for (let i = 0; t && i < 20; i++) {
    if (t.goalId) return t.goalId;
    const parentId: string | undefined = t.parentId;
    t = parentId ? tasks.find((x) => x.id === parentId) : undefined;
  }
  return undefined;
}

/** Cost of the work in a task's threads, plus its subtasks'. */
export function taskCost(task: Task, tasks: Task[], threads: Record<string, Thread>): number {
  const own = (t: Task) =>
    [t.threadId, t.reviewThreadId].reduce(
      (sum, id) => sum + (id ? (threads[id]?.messages ?? []).reduce((n, m) => n + (m.cost ?? 0), 0) : 0),
      0,
    );
  return own(task) + descendants(task, tasks).reduce((n, t) => n + own(t), 0);
}

/* ---------------------------------------------------- what agents read */

function tidy(lines: string[]): string {
  return lines
    .filter((l, i, a) => l !== "" || (i > 0 && a[i - 1] !== ""))
    .join("\n")
    .trim();
}

export function taskBrief(task: Task, owner: Bot, tasks: Task[]): string {
  const parent = task.parentId ? tasks.find((t) => t.id === task.parentId) : undefined;
  const done = tasks.filter((t) => task.blockedBy.includes(t.id) && t.status === "done");
  return tidy([
    `You own task ${task.key}: ${task.title}`,
    parent ? `It is part of ${parent.key}: ${parent.title}.` : "",
    done.length ? `It builds on finished work: ${done.map((t) => `${t.key} ${t.title}`).join("; ")}.` : "",
    "",
    task.description ? `Definition of done:\n${task.description}` : "Definition of done: what the title says. Make the result concrete and checkable.",
    "",
    task.reviewerId || task.approver ? "Your work will be reviewed before it counts as done, so show the result itself (or exactly where it is), not just that you did it." : "",
    `You are ${owner.name}. Work on it now; ask teammates with @ask(Name) if you need them.`,
    "",
    "End EVERY reply with exactly one status line:",
    "STATUS: done — <one line on what you delivered>",
    "STATUS: progress — <what you did and what you'll do next>",
    "STATUS: blocked — <what is in the way and who or what can clear it>",
  ]);
}

export function reviewBrief(task: Task, owner: string, result: string): string {
  return tidy([
    `Please review task ${task.key}: ${task.title}, done by ${owner}.`,
    "",
    task.description ? `Definition of done:\n${task.description}` : "",
    "",
    `Their result:\n"""\n${result.slice(0, 12_000)}\n"""`,
    "",
    "Check the result against the definition of done. Be specific. End your reply with exactly one line:",
    "REVIEW: approve — <why it meets the bar>",
    "REVIEW: changes — <exactly what must change>",
  ]);
}

export type WorkStatus = { kind: "done" | "progress" | "blocked"; note: string };

/** The STATUS line an owner ended with; no line counts as progress. */
export function parseStatus(text: string): WorkStatus {
  const lines = text.trim().split(/\n/).reverse();
  for (const line of lines.slice(0, 6)) {
    const m = line.match(/^\W*status\W*?:[\s*_]*(done|progress|in progress|blocked)\s*[—–:-]?\s*(.*)$/i);
    if (m) {
      const word = m[1]!.toLowerCase();
      return { kind: word === "done" ? "done" : word === "blocked" ? "blocked" : "progress", note: (m[2] ?? "").replace(/\*+$/, "").trim() };
    }
  }
  return { kind: "progress", note: "" };
}

export function parseReview(text: string): { approve: boolean; note: string } | null {
  const lines = text.trim().split(/\n/).reverse();
  for (const line of lines.slice(0, 6)) {
    const m = line.match(/^\W*review\W*?:[\s*_]*(approve[sd]?|changes?|request changes)\s*[—–:-]?\s*(.*)$/i);
    if (m) return { approve: /^approve/i.test(m[1]!), note: (m[2] ?? "").replace(/\*+$/, "").trim() };
  }
  return null;
}

/** The reply without its trailing STATUS / REVIEW line. */
export function stripStatus(text: string): string {
  return text.replace(/\n?[^\n\w]*(status|review)\W*:[^\n]*\s*$/i, "").trim();
}

/* -------------------------------------------------------------- plans */

export interface PlanItem {
  ref: string;
  title: string;
  ownerId: string;
  description: string;
  blockedBy: string[];
}

export function planBrief(goal: string, team: Bot[]): string {
  const roster = team.map((b) => `- ${b.name}: ${b.role}`).join("\n");
  return [
    `Turn this goal into a plan of tasks for the team:\n"${goal}"`,
    "",
    `The team:\n${roster}`,
    "",
    "Break it into 2–8 concrete tasks. Give each one owner from the team (by name), a one-paragraph definition of done, and which earlier tasks must finish first. Tasks with no dependency between them run in parallel.",
    "Reply with one short sentence, then the plan as JSON in a ```plan code block, exactly like:",
    "```plan",
    '[{"ref":"1","title":"…","owner":"Name","done":"…","after":[]},{"ref":"2","title":"…","owner":"Name","done":"…","after":["1"]}]',
    "```",
  ].join("\n");
}

export function parsePlan(text: string, team: Bot[], fallbackOwner: string): PlanItem[] {
  const block = text.match(/```(?:plan|json)?\s*\n?([\s\S]*?)```/i)?.[1] ?? text.match(/\[[\s\S]*\]/)?.[0];
  if (!block) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(block.trim());
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const byName = (name: unknown) => {
    const n = String(name ?? "").trim().toLowerCase();
    return team.find((b) => b.name.toLowerCase() === n)?.id ?? team.find((b) => n && b.name.toLowerCase().startsWith(n))?.id ?? fallbackOwner;
  };
  const items = raw
    .filter((r): r is Record<string, unknown> => !!r && typeof r === "object")
    .slice(0, 12)
    .map((r, i) => ({
      ref: String(r.ref ?? i + 1),
      title: String(r.title ?? "").trim().slice(0, 140),
      ownerId: byName(r.owner),
      description: String(r.done ?? r.description ?? "").trim().slice(0, 2000),
      blockedBy: (Array.isArray(r.after) ? r.after : Array.isArray(r.blockedBy) ? r.blockedBy : []).map(String),
    }))
    .filter((r) => r.title);
  const refs = new Set(items.map((i) => i.ref));
  for (const item of items) item.blockedBy = item.blockedBy.filter((b) => refs.has(b) && b !== item.ref);
  return items;
}

/* ------------------------------------------------------------ watchdog */

/** Errors worth one more try: the network, a busy provider, a timeout, a stall. */
export function isTransient(text: string): boolean {
  if (/\b(401|403)\b|invalid.*key|budget|paused|monthly limit/i.test(text)) return false;
  return /network|fetch failed|ECONN|ETIMEDOUT|timed? ?out|socket|\b5\d\d\b|overloaded|temporarily|try again|stalled/i.test(text);
}
