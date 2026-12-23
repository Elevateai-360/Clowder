/**
 * Tasks: owned work that agents carry to done. Assigning a task, commenting
 * on it, a blocker clearing or a review asking for changes wakes the owner;
 * each run ends with a STATUS line the runner reads. A watchdog retries
 * brief failures, stops stalled or looping runs, and hands the task back
 * with the reason it stopped.
 */
import { isTransient, nextKey, openBlockers, parsePlan, parseReview, parseStatus, planBrief, reviewBrief, stripStatus, taskBrief, type PlanItem } from "../lib/tasks";
import { claimJob, releaseJob, shouldRunHere } from "../lib/devices";
import { learnFromJob } from "./learning";
import type { Goal, Task, TaskEvent, TaskStatus } from "../types";
import { append, dropLastError, newThread, runAgent, stopThread, toast, uid, type RunOutcome } from "./actions";
import { getState, setState } from "./store";
import { raiseTaskChanged } from "./outgoingEvents";

const RUNS_PER_WAKE = 3;
const REVIEW_ROUNDS = 3;
const STALL_MS = 5 * 60_000;

const working = new Map<string, Promise<void>>();
const pending = new Map<string, string[]>();
/** stopped by voice mid-run: that run's end must not retry, review or finish the task */
const halted = new Set<string>();
const over = (id: string) => halted.has(id) || task(id)?.status === "cancelled";

const task = (id: string) => getState().tasks.find((t) => t.id === id);
const botName = (id: string) => (id === "user" ? "You" : (getState().bots.find((b) => b.id === id)?.name ?? "An agent"));

/**
 * Every local change to a task goes through here, so this is where other apps hear about a status
 * move (outgoing events). Changes synced from another device, a restored workspace or a reset
 * replace the list wholesale and never pass here, so they raise nothing.
 */
function patchTask(id: string, patch: Partial<Task>, event?: Omit<TaskEvent, "at">): void {
  const before = task(id);
  setState((s) => ({
    tasks: s.tasks.map((t) =>
      t.id === id ? { ...t, ...patch, updatedAt: Date.now(), activity: event ? [...t.activity, { ...event, at: Date.now() }].slice(-200) : t.activity } : t,
    ),
  }));
  const after = task(id);
  if (before && after && before.status !== after.status && !after.proposed) raiseTaskChanged(after, before.status);
}

export function isTaskWorking(id: string): boolean {
  return working.has(id);
}

/* ------------------------------------------------------------- create */

export interface TaskInput {
  meetingSource?: Task["meetingSource"];
  title: string;
  description?: string;
  ownerId: string;
  parentId?: string;
  blockedBy?: string[];
  goalId?: string;
  reviewerId?: string;
  approver?: boolean;
  voiceFrom?: string;
}

export function createTask(input: TaskInput, opts: { start?: boolean; by?: string; proposedBy?: string } = {}): Task {
  const now = Date.now();
  const by = opts.by ?? "user";
  const t: Task = {
    meetingSource: input.meetingSource,
    id: uid("task"),
    key: nextKey(getState().tasks),
    title: input.title.trim(),
    description: (input.description ?? "").trim(),
    // a proposed task belongs to you until you accept it; the owner it was meant for waits in `proposed`
    ownerId: opts.proposedBy ? "user" : input.ownerId,
    status: "todo",
    parentId: input.parentId,
    blockedBy: input.blockedBy ?? [],
    goalId: input.goalId,
    reviewerId: input.reviewerId && input.reviewerId !== input.ownerId ? input.reviewerId : undefined,
    approver: input.approver,
    ...(input.voiceFrom ? { voiceFrom: input.voiceFrom } : {}),
    reviewRounds: 0,
    createdAt: now,
    updatedAt: now,
    createdBy: by,
    activity: [{ at: now, by, text: opts.proposedBy ? `Proposed by ${opts.proposedBy} for ${botName(input.ownerId)}` : `Created and assigned to ${botName(input.ownerId)}`, kind: "status" }],
    ...(opts.proposedBy ? { proposed: { by: opts.proposedBy, at: now, ownerId: input.ownerId } } : {}),
  };
  setState((s) => ({ tasks: [...s.tasks, t] }));
  if (opts.start && !t.proposed) wakeTask(t.id);
  return t;
}

/** A proposed task becomes a normal To do task. Nothing starts until you start it. */
export function acceptProposedTask(id: string): void {
  const t = task(id);
  if (!t?.proposed) return;
  // the intended owner only now: assigning doesn't start anything (To do waits for a start)
  const meant = t.proposed.ownerId ?? "user";
  const owner = meant === "user" || getState().bots.some((b) => b.id === meant) ? meant : "user";
  patchTask(id, { proposed: undefined, ownerId: owner }, { by: "user", text: `Accepted (proposed by ${t.proposed.by}) and assigned to ${botName(owner)}`, kind: "status" });
}

/** A proposed task you don't want: it's removed. */
export function dismissProposedTask(id: string): void {
  if (!task(id)?.proposed) return;
  deleteTask(id);
}

/** A proposed task is only touched by the user (Accept, Dismiss), never by an agent. */
const offLimits = (t: Task | undefined, byUser: boolean) => !!t?.proposed && !byUser;

export function updateTask(id: string, patch: Partial<Pick<Task, "title" | "description" | "goalId" | "reviewerId" | "approver" | "blockedBy" | "parentId" | "runOn" | "voiceFrom">>, byUser = false): void {
  if (offLimits(task(id), byUser)) return;
  patchTask(id, patch);
}

/** Hand a task to someone else; the new owner starts in a fresh thread. */
export function reassignTask(id: string, ownerId: string, byUser = false): void {
  const t = task(id);
  if (!t || t.ownerId === ownerId || offLimits(t, byUser)) return;
  if (t.threadId) stopThread(t.threadId);
  patchTask(id, { ownerId, threadId: undefined, reviewerId: t.reviewerId === ownerId ? undefined : t.reviewerId }, { by: "user", text: `Reassigned to ${botName(ownerId)}`, kind: "status" });
  if (t.status === "in_progress" || t.status === "blocked") wakeTask(id);
}

export function cancelTask(id: string, byUser = false): void {
  const t = task(id);
  if (!t || offLimits(t, byUser)) return;
  if (t.threadId) stopThread(t.threadId);
  if (t.reviewThreadId) stopThread(t.reviewThreadId);
  pending.delete(id);
  patchTask(id, { status: "cancelled", reviewStage: undefined }, { by: "user", text: "Cancelled", kind: "status" });
  cascade(id);
}

/** "Hey Chief, stop": tasks its requests have running wait where they are. The caller stops the runs. */
export function haltVoiceTasks(voiceId: string): void {
  for (const t of getState().tasks) {
    if (t.voiceFrom !== voiceId || !working.has(t.id)) continue;
    halted.add(t.id);
    pending.delete(t.id);
    patchTask(t.id, { status: "blocked", reviewStage: undefined, blocker: "Stopped by you. Press Continue to pick it back up" }, { by: "user", text: "Stopped by voice", kind: "status" });
  }
}

export function reopenTask(id: string): void {
  patchTask(id, { status: "todo", reviewStage: undefined, blocker: undefined }, { by: "user", text: "Reopened", kind: "status" });
}

export function deleteTask(id: string): void {
  const t = task(id);
  if (t?.threadId) stopThread(t.threadId);
  setState((s) => ({
    tasks: s.tasks
      .filter((x) => x.id !== id)
      .map((x) => ({ ...x, blockedBy: x.blockedBy.filter((b) => b !== id), parentId: x.parentId === id ? t?.parentId : x.parentId })),
  }));
}

/** Move a task by hand (the board). Done runs the same follow-ups as an approval. */
export function setTaskStatus(id: string, status: TaskStatus): void {
  const t = task(id);
  // a proposed task only moves once you've accepted it
  if (!t || t.status === status || t.proposed) return;
  if (status === "done") return markDone(id, "user");
  if (status === "cancelled") return cancelTask(id);
  patchTask(
    id,
    { status, reviewStage: status === "in_review" ? "you" : undefined, blocker: status === "blocked" ? (t.blocker ?? "Set by you") : undefined },
    { by: "user", text: `Moved to ${status.replace("_", " ")}`, kind: "status" },
  );
  if (status === "in_progress") wakeTask(id);
}

/* ------------------------------------------------------------- people */

export function commentTask(id: string, text: string): void {
  const t = task(id);
  if (!t || !text.trim()) return;
  patchTask(id, {}, { by: "user", text: text.trim(), kind: "comment" });
  if (t.ownerId !== "user" && t.status !== "done" && t.status !== "cancelled") wakeTask(id, `A comment from the user on ${t.key}:\n${text.trim()}`);
}

export function approveTask(id: string): void {
  markDone(id, "user");
}

export function requestChanges(id: string, note: string): void {
  const t = task(id);
  if (!t) return;
  const rounds = (t.reviewRounds ?? 0) + 1;
  patchTask(id, { status: "in_progress", reviewStage: undefined, reviewRounds: rounds }, { by: "user", text: `Requested changes: ${note || "(no note)"}`, kind: "comment" });
  if (t.ownerId !== "user" && t.threadId) void learnFromJob(t.ownerId, t.threadId, { source: `your review of ${t.key}`, feedback: `The user asked for changes: ${note || "(no note)"}`, noPlaybook: true });
  if (t.ownerId !== "user") wakeTask(id, `The user reviewed ${t.key} and asked for changes:\n${note || "Look at it again and improve it."}`);
}

/** Pick a stopped task back up: the owner continues, or the review runs again. */
export function continueTask(id: string): void {
  wakeTask(id, "Continue where you left off.");
}

/* --------------------------------------------------------------- work */

/** Wake whoever the task is waiting on. Wakes that arrive mid-run are folded into the next one. */
export function wakeTask(id: string, reason?: string): void {
  // a proposed task waits for you to accept it; nothing works on it before that
  if (task(id)?.proposed) return;
  if (working.has(id)) {
    if (reason) pending.set(id, [...(pending.get(id) ?? []), reason]);
    return;
  }
  const run = work(id, reason)
    .catch((error: unknown) => {
      patchTask(id, { status: "blocked", blocker: `Stopped: ${error instanceof Error ? error.message : String(error)}` }, { by: "system", text: "The task runner hit an error", kind: "status" });
    })
    .finally(() => {
      working.delete(id);
      halted.delete(id);
      const next = pending.get(id);
      pending.delete(id);
      const t = task(id);
      if (next?.length && t && t.status !== "done" && t.status !== "cancelled") wakeTask(id, next.join("\n\n"));
    });
  working.set(id, run);
}

/** Work on a task here, if this device should and nobody else already is. */
async function work(id: string, reason?: string): Promise<void> {
  const t = task(id);
  if (!t || t.status === "done" || t.status === "cancelled" || t.ownerId === "user") return workHere(id, reason);
  if (!(await shouldRunHere(t.runOn ?? "any"))) return;
  const job = `task:${id}`;
  if (!(await claimJob(job, 30 * 60))) return;
  try {
    if (over(id)) return;
    await workHere(id, reason);
  } finally {
    releaseJob(job);
  }
}

async function workHere(id: string, reason?: string): Promise<void> {
  const t = task(id);
  if (!t || t.status === "done" || t.status === "cancelled") return;
  if (t.status === "in_review") {
    if (t.reviewStage === "agent") await review(id);
    return;
  }
  const s = getState();
  if (t.ownerId === "user") return;
  const bot = s.bots.find((b) => b.id === t.ownerId);
  if (!bot) {
    patchTask(id, { status: "blocked", blocker: "Its owner no longer exists — reassign it" }, { by: "system", text: "Owner missing", kind: "status" });
    return;
  }
  const waiting = openBlockers(t, s.tasks);
  if (waiting.length) {
    patchTask(id, {}, { by: "system", text: `Waiting on ${waiting.map((w) => w.key).join(", ")}`, kind: "status" });
    return;
  }
  if (bot.paused) {
    patchTask(id, { status: "blocked", blocker: `${bot.name} is paused — resume it to continue` }, { by: "system", text: `Waiting: ${bot.name} is paused`, kind: "status" });
    return;
  }

  let threadId = t.threadId && s.threads[t.threadId]?.botId === bot.id ? t.threadId : undefined;
  const first = !threadId;
  if (!threadId) threadId = newThread(bot.id, { title: `${t.key} · ${t.title}`, open: false });
  const extra = reason && reason !== "Continue where you left off." ? `\n\n${reason}` : "";
  const brief = first ? taskBrief(t, bot, s.tasks) + extra : (reason ?? "Continue the task.");
  append(threadId, { id: uid("m"), author: "user", at: Date.now(), body: { kind: "text", text: brief } });
  patchTask(
    id,
    { threadId, status: "in_progress", blocker: undefined, reviewStage: undefined },
    t.status !== "in_progress" || first ? { by: bot.id, text: first ? "Started working" : "Picked it back up", kind: "status" } : undefined,
  );

  let previous = "";
  for (let run = 0; run < RUNS_PER_WAKE; run++) {
    const { outcome, error } = await attempt(id, threadId);
    if (over(id)) return;
    if (error) {
      patchTask(id, { status: "blocked", blocker: error }, { by: "system", text: `Stopped: ${error}`, kind: "status" });
      toast(`${t.key} is blocked — ${error}`);
      return;
    }
    const status = parseStatus(outcome.text);
    if (status.kind === "done") return finishWork(id, status.note);
    if (status.kind === "blocked") {
      const why = status.note || "No reason given";
      patchTask(id, { status: "blocked", blocker: why }, { by: bot.id, text: `Blocked: ${why}`, kind: "status" });
      toast(`${t.key} is blocked: ${why}`);
      return;
    }
    const body = stripStatus(outcome.text);
    if (body && body === previous) {
      patchTask(id, { status: "blocked", blocker: "It repeated the same reply — stopped by the watchdog" }, { by: "system", text: "Stopped a loop", kind: "status" });
      return;
    }
    previous = body;
    if (status.note) patchTask(id, {}, { by: bot.id, text: `Progress: ${status.note}`, kind: "status" });
    if (run < RUNS_PER_WAKE - 1) append(threadId, { id: uid("m"), author: "user", at: Date.now(), body: { kind: "text", text: "Keep going." } });
  }
  patchTask(id, {}, { by: "system", text: `Paused after ${RUNS_PER_WAKE} runs in a row — comment or press Continue to keep going`, kind: "status" });
}

/** One run with the watchdog: brief failures are retried, a stalled run is stopped and retried. */
async function attempt(id: string, threadId: string): Promise<{ outcome: RunOutcome; error?: string }> {
  for (let tryNo = 0; tryNo < 3 && !over(id); tryNo++) {
    const { outcome, stalled } = await watched(threadId, task(id)?.voiceFrom);
    if (outcome.ok && !stalled) return { outcome };
    if (outcome.refused) return { outcome, error: outcome.refused === "paused" ? "its owner is paused" : "its owner's budget is used up" };
    const error = stalled ? "stalled with no progress for 5 minutes" : lastError(threadId) || "the reply didn't finish";
    if (tryNo < 2 && isTransient(error) && !over(id)) {
      patchTask(id, {}, { by: "system", text: `Watchdog: ${error} — retrying`, kind: "status" });
      if (!stalled) dropLastError(threadId);
      await new Promise((r) => window.setTimeout(r, 4000 * (tryNo + 1)));
      continue;
    }
    return { outcome, error };
  }
  return { outcome: { ok: false, text: "" }, error: "it kept failing" };
}

async function watched(threadId: string, voiceFrom?: string): Promise<{ outcome: RunOutcome; stalled: boolean }> {
  let stalled = false;
  let signature = "";
  let since = Date.now();
  const timer = window.setInterval(() => {
    const m = getState().threads[threadId]?.messages.at(-1);
    if (!m?.streaming) return;
    const sig = `${m.body.kind === "text" ? m.body.text.length : 0}:${(m.tools ?? []).map((x) => x.status).join(",")}`;
    const waitingOnTool = (m.tools ?? []).some((x) => x.status === "running");
    if (sig !== signature || waitingOnTool) {
      signature = sig;
      since = Date.now();
    } else if (Date.now() - since > STALL_MS) {
      stalled = true;
      stopThread(threadId);
    }
  }, 20_000);
  try {
    return { outcome: await runAgent(threadId, 0, voiceFrom), stalled };
  } finally {
    window.clearInterval(timer);
  }
}

function lastError(threadId: string): string {
  const m = getState().threads[threadId]?.messages.at(-1);
  return m?.body.kind === "error" ? `${m.body.text}${m.body.detail ? ` (${m.body.detail})` : ""}` : "";
}

async function finishWork(id: string, note: string): Promise<void> {
  const t = task(id);
  if (!t) return;
  patchTask(id, {}, { by: t.ownerId, text: `Says it's done${note ? `: ${note}` : ""}`, kind: "status" });
  const reviewer = t.reviewerId ? getState().bots.find((b) => b.id === t.reviewerId) : undefined;
  if (reviewer) {
    patchTask(id, { status: "in_review", reviewStage: "agent" });
    await review(id);
  } else if (t.approver) {
    patchTask(id, { status: "in_review", reviewStage: "you" });
    toast(`${t.key} is ready for your review`);
  } else {
    markDone(id, t.ownerId);
  }
}

async function review(id: string): Promise<void> {
  const t = task(id);
  const s = getState();
  const reviewer = t?.reviewerId ? s.bots.find((b) => b.id === t.reviewerId) : undefined;
  if (!t || !reviewer) return;
  const result = [...(t.threadId ? (s.threads[t.threadId]?.messages ?? []) : [])].reverse().find((m) => m.author === "bot" && m.body.kind === "text");
  const text = result?.body.kind === "text" ? stripStatus(result.body.text) : "(no result found)";
  let threadId = t.reviewThreadId && s.threads[t.reviewThreadId]?.botId === reviewer.id ? t.reviewThreadId : undefined;
  if (!threadId) threadId = newThread(reviewer.id, { title: `Review ${t.key} · ${t.title}`, open: false });
  patchTask(id, { reviewThreadId: threadId }, { by: reviewer.id, text: "Reviewing", kind: "status" });
  append(threadId, { id: uid("m"), author: "user", at: Date.now(), body: { kind: "text", text: reviewBrief(t, botName(t.ownerId), text) } });

  const { outcome, error } = await attempt(id, threadId);
  if (over(id)) return;
  const verdict = error ? null : parseReview(outcome.text);
  if (!verdict) {
    patchTask(
      id,
      { reviewStage: "you" },
      { by: "system", text: error ? `${reviewer.name} couldn't finish the review (${error}) — over to you` : `${reviewer.name} gave no clear verdict — over to you`, kind: "status" },
    );
    toast(`${t.key} needs your review`);
    return;
  }
  if (verdict.approve) {
    patchTask(id, {}, { by: reviewer.id, text: `Approved${verdict.note ? `: ${verdict.note}` : ""}`, kind: "comment" });
    if (t.approver) {
      patchTask(id, { reviewStage: "you" });
      toast(`${t.key} passed review and is waiting for your approval`);
    } else markDone(id, reviewer.id);
    return;
  }
  const rounds = (t.reviewRounds ?? 0) + 1;
  patchTask(id, { reviewRounds: rounds }, { by: reviewer.id, text: `Requested changes: ${verdict.note || "(no detail)"}`, kind: "comment" });
  if (rounds >= REVIEW_ROUNDS) {
    patchTask(id, { reviewStage: "you" }, { by: "system", text: `${REVIEW_ROUNDS} review rounds without agreement — your call`, kind: "status" });
    toast(`${t.key} needs your decision after ${REVIEW_ROUNDS} review rounds`);
    return;
  }
  patchTask(id, { status: "in_progress", reviewStage: undefined });
  if (t.threadId) void learnFromJob(t.ownerId, t.threadId, { source: `review of ${t.key}`, feedback: `${reviewer.name} asked for changes: ${verdict.note || "(no detail)"}`, noPlaybook: true });
  wakeTask(id, `${reviewer.name} reviewed your work and asked for changes (round ${rounds}):\n${verdict.note || "Improve it against the definition of done."}`);
}

function markDone(id: string, by: string): void {
  const t = task(id);
  if (!t || t.status === "done") return;
  patchTask(id, { status: "done", reviewStage: undefined, blocker: undefined }, { by, text: by === "user" ? "Approved and closed" : "Done", kind: "status" });
  toast(`${t.key} done · ${t.title}`);
  // what the job (and any review feedback on the way) taught its owner
  if (t.ownerId !== "user" && t.threadId) {
    const feedback = t.activity
      .filter((e) => e.kind === "comment" && /^Requested changes/i.test(e.text))
      .map((e) => e.text)
      .join("\n");
    void learnFromJob(t.ownerId, t.threadId, { source: `task ${t.key}`, feedback: feedback ? `It was sent back before it passed:\n${feedback}` : undefined });
  }
  cascade(id);
}

/** A task finished (or was cancelled): start what it unblocks, and close out a parent whose children are all done. */
function cascade(id: string): void {
  const s = getState();
  for (const dep of s.tasks.filter((x) => x.blockedBy.includes(id) && (x.status === "todo" || x.status === "blocked"))) {
    if (!openBlockers(dep, s.tasks).length && dep.ownerId !== "user") {
      wakeTask(dep.id, dep.threadId ? `Everything ${dep.key} was waiting on is finished. Carry on.` : undefined);
    }
  }
  const t = s.tasks.find((x) => x.id === id);
  const parent = t?.parentId ? s.tasks.find((x) => x.id === t.parentId) : undefined;
  if (!parent || parent.status === "done" || parent.status === "cancelled") return;
  const kids = s.tasks.filter((x) => x.parentId === parent.id && x.status !== "cancelled");
  if (!kids.length || kids.some((k) => k.status !== "done")) return;
  patchTask(parent.id, {}, { by: "system", text: "All subtasks are done", kind: "status" });
  if (parent.ownerId === "user") {
    patchTask(parent.id, { status: "in_review", reviewStage: "you" });
    toast(`${parent.key}: every subtask is done — ready for you`);
    return;
  }
  const summary = kids.map((k) => `- ${k.key} ${k.title} (${botName(k.ownerId)})`).join("\n");
  wakeTask(parent.id, `All subtasks of ${parent.key} are done:\n${summary}\n\nCheck the whole thing fits together against the definition of done, then report.`);
}

/* -------------------------------------------------------------- plans */

export interface PlanDraft {
  goal: string;
  plannerId: string;
  threadId: string;
  intro: string;
  items: PlanItem[];
}

/** Ask the planner (usually the Chief of Staff) to break a goal into tasks. Nothing is created until you approve. */
export async function draftPlan(goal: string, plannerId: string): Promise<PlanDraft> {
  const s = getState();
  const team = s.bots.filter((b) => !b.hidden);
  const threadId = newThread(plannerId, { title: `📋 Plan · ${goal.slice(0, 48)}`, open: false });
  append(threadId, { id: uid("m"), author: "user", at: Date.now(), body: { kind: "text", text: planBrief(goal, team) } });
  // no delegation while planning: the plan is the delegation
  const outcome = await runAgent(threadId, 2);
  const items = outcome.ok ? parsePlan(outcome.text, team, plannerId) : [];
  const intro = outcome.text.replace(/```[\s\S]*?```/g, "").trim().split(/\n+/)[0] ?? "";
  return { goal, plannerId, threadId, intro: outcome.ok ? intro : lastError(threadId) || "The planner didn't answer.", items };
}

/** Approving a plan creates the goal, an umbrella task and one child per item, then starts what's ready. */
export function approvePlan(draft: PlanDraft, opts: { reviewerId?: string; approver?: boolean; start: boolean }): Task {
  const goal: Goal = { id: uid("goal"), title: draft.goal.trim(), createdAt: Date.now(), status: "active" };
  setState((s) => ({ goals: [...s.goals, goal] }));
  const parent = createTask(
    { title: draft.goal.trim(), description: "Every subtask is done and the pieces fit together.", ownerId: draft.plannerId, goalId: goal.id },
    { by: draft.plannerId },
  );
  patchTask(parent.id, { status: "in_progress", threadId: draft.threadId }, { by: "user", text: `Plan approved with ${draft.items.length} tasks`, kind: "status" });
  const ids = new Map<string, string>();
  for (const item of draft.items) {
    const t = createTask(
      { title: item.title, description: item.description, ownerId: item.ownerId, parentId: parent.id, reviewerId: opts.reviewerId, approver: opts.approver },
      { by: draft.plannerId },
    );
    ids.set(item.ref, t.id);
  }
  for (const item of draft.items) {
    const blockedBy = item.blockedBy.map((r) => ids.get(r)).filter((x): x is string => !!x);
    if (blockedBy.length) patchTask(ids.get(item.ref)!, { blockedBy });
  }
  if (opts.start) for (const id of ids.values()) if (!openBlockers(task(id)!, getState().tasks).length) wakeTask(id);
  return parent;
}

/* -------------------------------------------------------------- goals */

export function createGoal(title: string, description?: string): Goal {
  const goal: Goal = { id: uid("goal"), title: title.trim(), description: description?.trim() || undefined, createdAt: Date.now(), status: "active" };
  setState((s) => ({ goals: [...s.goals, goal] }));
  return goal;
}

export function updateGoal(id: string, patch: Partial<Goal>): void {
  setState((s) => ({ goals: s.goals.map((g) => (g.id === id ? { ...g, ...patch } : g)) }));
}

export function deleteGoal(id: string): void {
  setState((s) => ({
    goals: s.goals.filter((g) => g.id !== id),
    tasks: s.tasks.map((t) => (t.goalId === id ? { ...t, goalId: undefined } : t)),
    automations: s.automations.map((a) => (a.goalId === id ? { ...a, goalId: undefined } : a)),
  }));
}

/* ------------------------------------------------------------- agents */

export function setPaused(botId: string, paused: boolean): void {
  setState((s) => ({ bots: s.bots.map((b) => (b.id === botId ? { ...b, paused } : b)) }));
  if (!paused) {
    // pick up whatever it was assigned while paused
    for (const t of getState().tasks) {
      if (t.ownerId === botId && (t.status === "in_progress" || (t.status === "blocked" && /paused/i.test(t.blocker ?? "")))) wakeTask(t.id, "You've been resumed. Continue.");
    }
  }
}

export function setBudget(botId: string, budget: number | undefined): void {
  setState((s) => ({ bots: s.bots.map((b) => (b.id === botId ? { ...b, budget } : b)) }));
}
