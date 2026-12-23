// Tightening takes back what's queued (spec 2026-12-22-outbound-check-design, goal 3): when the user makes a rule
// stricter, every "Allow for this task in this window" grant ends at once. Stricter means voice Relaxed → Strict, a
// Permissions rule going to ask or deny, or a thread's access going down. The engine listens (src/host/engine.ts).
import type { Decision, ThreadAccess } from "./protocol";
import type { RepeatBack } from "../lib/voiceListen";

const listeners = new Set<(why: string) => void>();

export function onTightened(fn: (why: string) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function tightened(why: string): void {
  for (const fn of listeners) fn(why);
}

const DECISION_RANK: Record<Decision, number> = { allow: 0, ask: 1, deny: 2 };
/** no level yet asks (an access card) like "ask each time" */
const ACCESS_RANK: Record<ThreadAccess | "unset", number> = { full: 0, semi: 1, ask: 2, unset: 2, none: 3 };

export function tighterDecision(before: Decision, after: Decision): boolean {
  return DECISION_RANK[after] > DECISION_RANK[before];
}

export function tighterAccess(before: ThreadAccess | undefined, after: ThreadAccess | undefined): boolean {
  return ACCESS_RANK[after ?? "unset"] > ACCESS_RANK[before ?? "unset"];
}

/** Voice approvals: Strict asks before more than Relaxed does. Says so to the listeners when it got stricter. */
export function voiceModeChanged(before: RepeatBack, after: RepeatBack): void {
  if (before === "relaxed" && after === "strict") tightened("voice approvals set to Strict");
}
