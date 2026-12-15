/**
 * Applies a command from the phone through the desktop's existing actions. Pure: the page injects the real
 * functions (CommandDeps), so this module imports no state. It never throws.
 *
 * Result strings (the phone shows them verbatim):
 *   done:     "Approved" (task.approve, approval.approve), "Changes requested", "Denied", "Answered", "Paused", "Resumed"
 *   expired:  "Desktop was offline — not applied"
 *   rejected: "Already reviewed on desktop", "This request ended on the desktop", "Already answered on desktop",
 *             "That option isn't available any more", "Crew agents are paused from the desktop",
 *             "Not supported by this desktop" (unknown kind/bot, malformed target), "Couldn't apply on the desktop" (a dep threw)
 */
import type { Bot, Message, Task } from "../types";
import { stampOf } from "./mobileSnapshot";
import type { CommandResult, MobileCommand } from "./mobileTypes";

export interface CommandDeps {
  task(id: string): Task | undefined;
  bot(id: string): Bot | undefined;
  message(threadId: string, messageId: string): Message | undefined;
  isApprovalLive(id: string): boolean;
  answered(messageId: string): boolean;
  approveTask(id: string): void;
  requestChanges(id: string, note: string): void;
  resolveApproval(id: string, ok: boolean): void;
  answerQuestion(threadId: string, messageId: string, key: string, label: string): void;
  setPaused(botId: string, paused: boolean): void;
}

const EXPIRY_MS = 30 * 60_000;
const rejected = (result: string): CommandResult => ({ state: "rejected", result });
const done = (result: string): CommandResult => ({ state: "done", result });
const UNSUPPORTED = rejected("Not supported by this desktop");
const ENDED = rejected("This request ended on the desktop");

/** `<threadId>/<messageId>`, split on the first "/". */
function splitTarget(target: string): [string, string] | undefined {
  const i = target.indexOf("/");
  if (i <= 0 || i === target.length - 1) return undefined;
  return [target.slice(0, i), target.slice(i + 1)];
}

function applyTask(cmd: MobileCommand, deps: CommandDeps): CommandResult {
  const task = deps.task(cmd.target);
  const e = cmd.expected as Record<string, unknown> | null | undefined;
  const cur = task && stampOf(task);
  const fresh =
    !!task && !!cur && !!e && typeof e === "object" &&
    task.status === "in_review" && task.reviewStage === "you" &&
    e.status === cur.status && e.reviewStage === cur.reviewStage && e.reviewRounds === cur.reviewRounds && e.updatedAt === cur.updatedAt;
  if (!fresh) return rejected("Already reviewed on desktop");
  if (cmd.kind === "task.approve") {
    deps.approveTask(cmd.target);
    return done("Approved");
  }
  deps.requestChanges(cmd.target, cmd.note ?? "");
  return done("Changes requested");
}

function applyApproval(cmd: MobileCommand, deps: CommandDeps): CommandResult {
  const t = splitTarget(cmd.target);
  if (!t) return UNSUPPORTED;
  const body = deps.message(t[0], t[1])?.body;
  if (!body || body.kind !== "approval" || body.status !== "pending" || body.access || !deps.isApprovalLive(t[1])) return ENDED;
  const ok = cmd.kind === "approval.approve";
  deps.resolveApproval(t[1], ok);
  return done(ok ? "Approved" : "Denied");
}

function applyQuestion(cmd: MobileCommand, deps: CommandDeps): CommandResult {
  const t = splitTarget(cmd.target);
  if (!t) return UNSUPPORTED;
  const body = deps.message(t[0], t[1])?.body;
  if (!body || body.kind !== "question") return ENDED;
  if (deps.answered(t[1])) return rejected("Already answered on desktop");
  const option = body.options.find((o) => o.key === cmd.note);
  if (!option) return rejected("That option isn't available any more");
  deps.answerQuestion(t[0], t[1], option.key, option.label);
  return done("Answered");
}

function applyAgent(cmd: MobileCommand, deps: CommandDeps): CommandResult {
  const bot = deps.bot(cmd.target);
  if (!bot) return UNSUPPORTED;
  if (bot.crewAgent) return rejected("Crew agents are paused from the desktop");
  const pause = cmd.kind === "agent.pause";
  if (!!bot.paused !== pause) deps.setPaused(cmd.target, pause);
  return done(pause ? "Paused" : "Resumed");
}

export function applyCommand(cmd: MobileCommand, now: number, deps: CommandDeps): CommandResult {
  if (now - cmd.createdAt > EXPIRY_MS) return { state: "expired", result: "Desktop was offline — not applied" };
  try {
    switch (cmd.kind) {
      case "task.approve":
      case "task.request_changes":
        return applyTask(cmd, deps);
      case "approval.approve":
      case "approval.deny":
        return applyApproval(cmd, deps);
      case "question.answer":
        return applyQuestion(cmd, deps);
      case "agent.pause":
      case "agent.resume":
        return applyAgent(cmd, deps);
      default:
        return UNSUPPORTED;
    }
  } catch {
    return rejected("Couldn't apply on the desktop");
  }
}
