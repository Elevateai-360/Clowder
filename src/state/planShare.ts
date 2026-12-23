/**
 * The page's side of the ChatGPT plan share (src/lib/planShare.ts): what the plan's replies said, the count of
 * background runs, and the choice of model for a background run. Kept on this computer only (the plan's sign-in is
 * too), in its own storage key, so it never syncs.
 */
import { useSyncExternalStore } from "react";
import type { Bot } from "../types";
import { resolveModel } from "../lib/providers";
import { setPlanObserver } from "../lib/llm";
import { applySignal, EMPTY_PLAN_SHARE, noteRun, pickBackgroundModel, shareSetting, type Candidate, type PlanShareState, type PlanSignal, type PlanWait } from "../lib/planShare";
import { getState } from "./store";

const KEY = "clowder:plan-share:v1";
/** nobody has touched the keyboard or mouse for this long: nobody is at the PC */
const AWAY_AFTER_SECONDS = 5 * 60;

function load(): PlanShareState {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<PlanShareState>) : {};
    return { readings: parsed.readings ?? {}, limits: parsed.limits ?? {}, runs: parsed.runs ?? {} };
  } catch {
    return EMPTY_PLAN_SHARE;
  }
}

let state: PlanShareState = load();
const listeners = new Set<() => void>();

function set(next: PlanShareState): void {
  state = next;
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(state));
  } catch {
    /* storage full or blocked: it still works until the app restarts */
  }
  for (const fn of listeners) fn();
}

export function planShareState(): PlanShareState {
  return state;
}

export function usePlanShare(): PlanShareState {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    () => state,
  );
}

/** A ChatGPT reply said something about the plan. */
export function notePlanSignal(connectionId: string, signal: PlanSignal, now = Date.now()): void {
  set(applySignal(state, connectionId, signal, now));
}

/** Listen for what ChatGPT's replies say about the plan (the main process in the desktop app, else this page). */
export function startPlanWatch(): () => void {
  const onPlan = window.desktop?.chatgpt?.onPlan;
  if (onPlan) return onPlan((id, signal) => notePlanSignal(id, signal));
  setPlanObserver((id, signal) => notePlanSignal(id, signal));
  return () => setPlanObserver(null);
}

/** The share setting, 0 when off. */
export function backgroundShare(): number {
  return shareSetting(getState().prefs.backgroundPlanShare);
}

/** The agent's model, then its backups, as candidates for a background run. */
function candidatesOf(bot: Bot): Candidate[] {
  const { connections } = getState();
  const refs = [bot.modelId, ...(bot.backupModels ?? [])].filter((r, i, all) => r && all.indexOf(r) === i);
  return refs.flatMap((ref) => {
    const { connection } = resolveModel(ref, connections);
    const own = ref === bot.modelId;
    // a ChatGPT backup only stands in while nobody's watching if the user allowed that plan to be used then
    if (!own && connection.kind === "chatgpt" && !connection.background) return [];
    return [{ ref, connectionId: connection.id, plan: connection.kind === "chatgpt", demo: connection.kind === "demo", ...(own ? { own } : {}) }];
  });
}

export type BackgroundPick = { ref: string; connectionId: string; plan: boolean } | { wait: PlanWait; connectionId: string };

/**
 * Which model a background run of this agent uses right now, or why it waits. A CLI agent (its own engine) isn't on
 * a ChatGPT plan here, so it always goes.
 */
export function backgroundModel(bot: Bot, now = Date.now()): BackgroundPick {
  if (bot.engine) return { ref: bot.modelId, connectionId: "", plan: false };
  const cands = candidatesOf(bot);
  const pick = pickBackgroundModel(cands, state, backgroundShare(), now);
  if ("wait" in pick) return pick;
  return { ...pick, plan: !!cands.find((c) => c.ref === pick.ref)?.plan };
}

/** Would a background run of this agent wait right now? */
export function backgroundWait(bot: Bot, now = Date.now()): PlanWait | null {
  const pick = backgroundModel(bot, now);
  return "wait" in pick ? pick.wait : null;
}

/** A background run started on this connection: counted, when it's a ChatGPT plan. */
export function noteBackgroundRun(pick: BackgroundPick, now = Date.now()): void {
  if (!("wait" in pick) && pick.plan) set(noteRun(state, pick.connectionId, now));
}

/**
 * Is someone at the PC? (keyboard or mouse used in the last 5 minutes). On Linux under Wayland Electron's idle time
 * reads 0 always, so there everyone counts as at the PC and Bot API or Slack requests aren't held back.
 */
export async function someoneAtPC(): Promise<boolean> {
  const idle = window.desktop?.power?.idleSeconds;
  if (idle) {
    const seconds = await idle().catch(() => null);
    if (typeof seconds === "number") return seconds < AWAY_AFTER_SECONDS;
  }
  return typeof document !== "undefined" && document.hasFocus?.() === true;
}

/** For the check: forget everything. */
export function resetPlanShare(): void {
  set(EMPTY_PLAN_SHARE);
}
