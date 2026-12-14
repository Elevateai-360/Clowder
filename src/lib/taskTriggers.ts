import type { Automation, Task, TaskStatus } from "../types";
import { STATUS_LABEL } from "./tasks";
import { describeSchedule, nextRunAfter } from "./schedule";
import { describeExternal } from "./externalEvents";

export const isScheduled = (a: Pick<Automation, "trigger">): boolean => !a.trigger || a.trigger === "schedule";
export const isTaskStatus = (value: unknown): value is TaskStatus => typeof value === "string" && Object.hasOwn(STATUS_LABEL, value);

/** Older synced clients don't recognize task-status; keep it out of their due-run queue too. */
export const nextAutomationRun = (a: Pick<Automation, "trigger" | "schedule">, after: number): number =>
  a.trigger === "task-status" || a.trigger === "external" ? Number.MAX_SAFE_INTEGER : nextRunAfter(a.schedule, after);

export function describeTrigger(a: Automation): string {
  if (a.trigger === "external") return describeExternal(a.externalWatch);
  if (a.trigger === "task-status") return isTaskStatus(a.taskStatus) ? `When a task moves to ${STATUS_LABEL[a.taskStatus]}` : "Choose a task status";
  return a.trigger === "webhook" ? "When another app calls its webhook" : describeSchedule(a.schedule);
}

export interface TaskStatusEvent {
  id: string;
  task: Pick<Task, "id" | "key" | "title" | "description" | "ownerId">;
  from: TaskStatus;
  to: TaskStatus;
  at: number;
}

/** Existing tasks only: loading, creating and importing tasks aren't status transitions. */
export function taskStatusChanges(before: Task[], after: Task[]): TaskStatusEvent[] {
  const previous = new Map(before.map((t) => [t.id, t]));
  return after.flatMap((t) => {
    const old = previous.get(t.id);
    if (!old || old.status === t.status || !isTaskStatus(t.status)) return [];
    return [{
      id: `${t.id}:${t.updatedAt}:${old.status}:${t.status}`,
      task: { id: t.id, key: t.key, title: t.title.slice(0, 500), description: t.description.slice(0, 20_000), ownerId: t.ownerId },
      from: old.status, to: t.status, at: t.updatedAt,
    }];
  });
}

export function matchesTaskTrigger(a: Automation | undefined, event: TaskStatusEvent): a is Automation {
  return !!a?.enabled && a.trigger === "task-status" && isTaskStatus(a.taskStatus) && a.taskStatus === event.to;
}

interface TriggerDeps {
  read: () => { tasks: Task[]; automations: Automation[]; taskEventEpoch?: number };
  subscribe: (listener: () => void) => () => void;
  busy: (id: string) => boolean;
  allowed: (a: Automation) => Promise<boolean>;
  claim: (a: Automation, e: TaskStatusEvent) => Promise<boolean>;
  run: (a: Automation, e: TaskStatusEvent) => Promise<void>;
  pause: (id: string, reason: string) => void;
  failed: (a: Automation) => void;
}

/** Live transitions only. Queued work is local and discarded when the app closes. */
export function watchTaskStatusTriggers(deps: TriggerDeps): () => void {
  let tasks = deps.read().tasks;
  let epoch = deps.read().taskEventEpoch;
  let active = true;
  const queues = new Map<string, { event: TaskStatusEvent; claimed?: boolean }[]>();
  const draining = new Set<string>();
  const recent = new Map<string, number[]>();
  const find = (id: string) => deps.read().automations.find((a) => a.id === id);

  async function drain(id: string): Promise<void> {
    if (!active || draining.has(id) || deps.busy(id)) return;
    draining.add(id);
    const queue = queues.get(id)!;
    let pending: (typeof queue)[number] | undefined;
    try {
      while (active && queues.get(id) === queue && queue.length) {
        const item = pending = queue[0]!;
        const a = find(id);
        if (!matchesTaskTrigger(a, item.event)) { queue.shift(); continue; }
        if (deps.busy(id)) break;
        if (!(await deps.allowed(a))) { queue.shift(); continue; }
        if (!active || queues.get(id) !== queue || !matchesTaskTrigger(find(id), item.event)) break;
        if (!item.claimed) {
          if (!(await deps.claim(a, item.event))) { queue.shift(); continue; }
          item.claimed = true;
        }
        if (!active || queues.get(id) !== queue || !matchesTaskTrigger(find(id), item.event)) break;
        // A manual run may have started during the device claim. Keep this event queued.
        if (deps.busy(id)) break;
        queue.shift();
        pending = undefined;
        await deps.run(find(id)!, item.event);
      }
    } catch {
      if (pending && queue[0] === pending) queue.shift();
      // A failed run is not replayed automatically (it may have performed writes).
      const a = find(id);
      if (a) deps.failed(a);
    } finally {
      draining.delete(id);
      if (!queue.length && queues.get(id) === queue) queues.delete(id);
    }
  }

  function tick(): void {
    for (const id of queues.keys()) {
      const a = find(id);
      if (!a?.enabled || a.trigger !== "task-status") { queues.delete(id); continue; }
      void drain(id);
    }
  }

  const unsubscribe = deps.subscribe(() => {
    const next = deps.read();
    if (next.taskEventEpoch !== epoch) {
      tasks = next.tasks;
      epoch = next.taskEventEpoch;
      queues.clear();
      recent.clear();
      return;
    }
    const changes = next.tasks === tasks ? [] : taskStatusChanges(tasks, next.tasks);
    tasks = next.tasks; // Update before any callback can change the store again.
    for (const a of next.automations) {
      if (!a.enabled || a.trigger !== "task-status") { recent.delete(a.id); queues.delete(a.id); continue; }
      for (const event of changes) {
        if (!matchesTaskTrigger(a, event)) continue;
        const now = Date.now();
        const times = [...(recent.get(a.id) ?? []).filter((at) => now - at < 60_000), now];
        recent.set(a.id, times);
        if (times.length > 10) {
          queues.delete(a.id);
          deps.pause(a.id, "Paused after more than 10 task events in a minute. Check for a task-update loop, then turn it on again.");
          break;
        }
        const queue = queues.get(a.id) ?? [];
        queue.push({ event });
        queues.set(a.id, queue);
      }
    }
    if (queues.size) queueMicrotask(() => { if (active) tick(); });
  });
  const timer = setInterval(tick, 1000);
  return () => { active = false; unsubscribe(); clearInterval(timer); queues.clear(); recent.clear(); };
}
