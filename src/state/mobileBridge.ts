/**
 * The page's side of the phone relay. The page owns the state, so it builds the redacted snapshot
 * and events (mobileSnapshot) and applies the phone's commands through the existing actions
 * (mobileCommands). The main process does the network: it throttles, heartbeats and reports results.
 *
 * Agent state for the snapshot:
 *   busy  = a thread of the agent has a run going (`running[threadId]`) or a streaming reply,
 *           or a task it owns is being worked on right now (`isTaskWorking`)
 *   error = the agent's most recently active thread ends in an error message and isn't running
 */
import { applyCommand, type CommandDeps } from "../lib/mobileCommands";
import { buildSnapshot, emptyCursor, newEvents, type EventCursor, type SnapshotInput } from "../lib/mobileSnapshot";
import type { CommandResult } from "../lib/mobileTypes";
import type { AppState } from "./store";
import { getState, subscribe } from "./store";
import { answerQuestion, isApprovalLive, resolveApproval } from "./actions";
import { approveTask, isTaskWorking, requestChanges, setPaused } from "./tasks";

const QUIET = 5_000;
/** a store that never goes quiet (a long streaming reply) still publishes this often */
const MAX_WAIT = 30_000;
const APP_VERSION = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "0.0.0";

function agentSets(s: AppState): { busy: Set<string>; error: Set<string> } {
  const busy = new Set<string>();
  const latest = new Map<string, { at: number; error: boolean; running: boolean }>();
  for (const t of Object.values(s.threads)) {
    const last = t.messages.at(-1);
    const running = !!s.running[t.id] || !!last?.streaming;
    if (running) busy.add(t.botId);
    const at = Math.max(t.at, last?.at ?? 0);
    const prev = latest.get(t.botId);
    if (!prev || at > prev.at) latest.set(t.botId, { at, error: last?.body.kind === "error", running });
  }
  for (const task of s.tasks) if (task.status === "in_progress" && isTaskWorking(task.id)) busy.add(task.ownerId);
  const error = new Set([...latest].filter(([, v]) => v.error && !v.running).map(([id]) => id));
  return { busy, error };
}

const commandDeps: CommandDeps = {
  task: (id) => getState().tasks.find((t) => t.id === id),
  bot: (id) => getState().bots.find((b) => b.id === id),
  message: (threadId, messageId) => getState().threads[threadId]?.messages.find((m) => m.id === messageId),
  isApprovalLive,
  answered: (messageId) => !!getState().answers[messageId],
  approveTask,
  requestChanges,
  resolveApproval: (id, ok) => resolveApproval(id, ok),
  answerQuestion,
  setPaused,
};

export function answerMobile(): () => void {
  const api = window.desktop?.mobile;
  if (!api || window.desktop?.worker) return () => undefined;
  let desktopName = "";
  let cursor: EventCursor = emptyCursor();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let firstChangeAt = 0;
  let stopped = false;
  /** what this page already did with each command, so a repeat delivery reports the same result */
  const handled = new Map<string, CommandResult>();

  const input = (): SnapshotInput & { notices: AppState["notices"] } => {
    const s = getState();
    const { busy, error } = agentSets(s);
    return {
      bots: s.bots,
      threads: s.threads,
      tasks: s.tasks,
      automations: s.automations,
      answers: s.answers,
      dismissed: s.dismissed,
      notices: s.notices,
      desktop: { name: desktopName, version: APP_VERSION },
      isApprovalLive,
      busyBotIds: busy,
      errorBotIds: error,
    };
  };

  const publishNow = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    firstChangeAt = 0;
    if (stopped) return;
    const data = input();
    const { events, next } = newEvents(cursor, data);
    cursor = next;
    api.publish(buildSnapshot(data), events);
  };

  const schedule = () => {
    const now = Date.now();
    if (!firstChangeAt) firstChangeAt = now;
    if (timer) clearTimeout(timer);
    timer = setTimeout(publishNow, Math.min(QUIET, Math.max(0, firstChangeAt + MAX_WAIT - now)));
  };

  void window.desktop?.device
    ?.self()
    .then((me) => {
      desktopName = me.name;
    })
    .catch(() => undefined)
    .finally(schedule);
  const offStore = subscribe(schedule);

  const offCommand = api.onCommand((cmd) => {
    let result = handled.get(cmd.id);
    if (!result) {
      result = applyCommand(cmd, Date.now(), commandDeps);
      handled.set(cmd.id, result);
    }
    api.finish(cmd.id, result);
    // the phone sees the outcome now, not after the next quiet spell
    publishNow();
  });

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    offStore();
    offCommand();
  };
}
