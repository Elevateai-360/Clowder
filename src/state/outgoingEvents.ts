/**
 * The page's side of outgoing events: the moments other apps hear about are
 * raised here, where those changes already happen (a run finishing, an
 * approval card, a task moving, an automation failing). Only changes made on
 * this device raise anything: runs, approvals and routines are local by
 * nature, and task moves are raised from patchTask, which synced changes,
 * restores and resets never pass through. The main process
 * signs, queues and delivers them. Raising one never throws and never waits,
 * so it can't affect the run it describes.
 *
 * Message text never leaves by default: run.finished carries the first line of
 * the result, and the host keeps it only for endpoints that opted in.
 */
import type { OutgoingEventType } from "../desktop";
import { automationOf } from "../lib/runOwner";
import type { Task } from "../types";
import { getState } from "./store";

export function raiseEvent(type: OutgoingEventType, data: Record<string, unknown>): void {
  try {
    window.desktop?.outgoing?.raise(type, data);
  } catch {
    /* never affects the run */
  }
}

const botName = (id: string) => (id === "user" ? "You" : (getState().bots.find((b) => b.id === id)?.name ?? id));

/** A run's reply settled: finished, failed or stopped. */
export function raiseRunFinished(run: { threadId: string; botId: string; ok: boolean; outcome: "finished" | "failed" | "stopped"; text: string; startedAt?: number }): void {
  try {
    const s = getState();
    const automationId = automationOf(s.threads, run.threadId);
    const automation = automationId ? s.automations.find((a) => a.id === automationId) : undefined;
    const firstLine = run.text.replace(/[#*_>`]/g, "").trim().split(/\r?\n/)[0] ?? "";
    raiseEvent("run.finished", {
      threadId: run.threadId,
      agent: botName(run.botId),
      ok: run.ok,
      outcome: run.outcome,
      ...(firstLine ? { result: firstLine.slice(0, 500) } : {}),
      ...(automationId ? { automation: { id: automationId, name: automation?.name ?? "" } } : {}),
      ...(run.startedAt ? { durationMs: Math.max(0, Date.now() - run.startedAt) } : {}),
    });
  } catch {
    /* never affects the run */
  }
}

/**
 * An approval card is waiting. Only the tool and, when there's a web address,
 * its host: the card's summary can hold the action's inputs, so it isn't sent.
 */
export function raiseApprovalNeeded(a: { threadId: string; botId: string; tool: string; approvalId: string; summary?: string; preview?: string }): void {
  try {
    const url = /https?:\/\/[^\s"'<>)]+/.exec(`${a.summary ?? ""} ${a.preview ?? ""}`)?.[0];
    let target: string | undefined;
    try {
      target = url ? new URL(url).host : undefined;
    } catch {
      target = undefined;
    }
    raiseEvent("approval.needed", {
      threadId: a.threadId,
      agent: botName(a.botId),
      action: target ? `${a.tool} · ${target}` : a.tool,
      tool: a.tool,
      ...(target ? { target } : {}),
      approvalId: a.approvalId,
    });
  } catch {
    /* never affects the run */
  }
}

export function raiseAutomationFailed(automation: { id: string; name: string }, reason: string): void {
  raiseEvent("automation.failed", { automation: { id: automation.id, name: automation.name }, reason: reason.slice(0, 200) });
}

/**
 * A task's status moved here, on this device (called from the one place local task changes go
 * through). Synced changes from other devices, restores and resets never call it.
 */
export function raiseTaskChanged(t: Pick<Task, "key" | "title" | "status" | "ownerId">, from: Task["status"]): void {
  try {
    raiseEvent("task.changed", { key: t.key, title: t.title.slice(0, 300), from, to: t.status, owner: botName(t.ownerId) });
  } catch {
    /* never affects the task */
  }
}
