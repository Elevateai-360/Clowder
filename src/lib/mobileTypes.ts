/**
 * Contract shared by the desktop relay bridge and the phone app (Flutter parses this JSON).
 * Everything here is already redacted: no keys, file contents or paths, tool arguments,
 * browser data or full transcripts ever appear in these shapes.
 */
import type { TaskStatus } from "../types";

export interface MobileAgent {
  id: string;
  name: string;
  avatar: { from: string; to: string };
  role: string;
  chief: boolean;
  /** linked to a crew (shared) agent */
  crew: boolean;
  state: "working" | "idle" | "paused" | "error";
  /** one clipped line (<=120): the busy thread's title or the in-progress task */
  activity: string;
  lastAt: number;
}

/**
 * The state of a task when the phone saw it; a command carries it back so stale taps are rejected.
 * `reviewRounds` is 0 when the task has none (absent on the desktop task); Task 5 must match.
 */
export interface ReviewStamp {
  status: TaskStatus;
  reviewStage?: "agent" | "you";
  reviewRounds: number;
  updatedAt: number;
}

export type MobileNeed =
  | { kind: "review"; taskId: string; title: string; agentId: string; result: string; expected: ReviewStamp }
  | { kind: "approval"; messageId: string; threadId: string; agentId: string; action: string; summary: string; threadTitle: string }
  | {
      kind: "question";
      messageId: string;
      threadId: string;
      agentId: string;
      threadTitle: string;
      title: string;
      prompt: string;
      hint?: string;
      options: { key: string; label: string }[];
    }
  | { kind: "blocked"; taskId: string; title: string; agentId: string; blocker: string };

export interface MobileSnapshot {
  v: 1;
  desktop: { name: string; version: string };
  agents: MobileAgent[];
  needs: MobileNeed[];
  tasks: {
    counts: Record<TaskStatus, number>;
    items: { id: string; title: string; agentId: string; status: TaskStatus; reviewStage?: "agent" | "you"; updatedAt: number }[];
  };
  automations: { id: string; name: string; agentId: string; enabled: boolean; nextAt?: number; lastOutcome?: "ok" | "failed" }[];
}

export interface MobileEvent {
  kind: "reply" | "needs-you" | "routine" | "error" | "task";
  /** the agent's display name; becomes the push notification title */
  agent: string;
  title: string;
  body: string;
  /** task:<id> | approval:<messageId> | question:<messageId> | agent:<id> | thread:<id> */
  ref: string;
  at: number;
}

/**
 * A command from the phone. `target` is the taskId for task.*, the botId for agent.*,
 * and `<threadId>/<messageId>` for approval.* and question.*. `question.answer` carries
 * the chosen option key in `note`. `expected` is a ReviewStamp for task.*.
 */
export interface MobileCommand {
  id: string;
  kind: string;
  target: string;
  expected?: unknown;
  note?: string;
  createdAt: number;
}

export interface CommandResult {
  state: "done" | "rejected" | "expired";
  result: string;
}
