import { reviewHeadline, reviewPrompt, parseReviewPlan, planIsEmpty } from "../lib/nightlyReview";
import { steersTask } from "../lib/bargeIn";
import type { ReviewResult } from "../desktop";
import { notify, summary as summarize } from "../lib/notify";
import type { ExternalBatch } from "../lib/externalEvents";
import { noteThreadAccess } from "./threadAccess";
import { browserKeyFor } from "../lib/browserProfiles";
import { claimJob, isCloud, shouldRunHere } from "../lib/devices";
import { learnFromJob, maybeLearnFromChat, scanRepeats } from "./learning";
import { inCall, speak } from "../lib/voice";
import { approvalQuestionPrompt, fallbackApprovalQuestion, fallbackRestatement, restatePrompt, spokenText, voicePromptSection } from "../lib/voiceConversation";
import type { ConfirmCategory } from "../lib/voiceRisk";
import type { RepeatBack } from "../lib/voiceListen";
import { isVoiceCard, planVoiceStop, spokenRequest, voiceFromOf, voiceRunKind } from "../lib/voiceWork";
import { riskJudgeFor } from "../lib/riskJudge";
import { buildSystemPrompt, buildTurns, demoReply, parseAsks, parseMentions, parseTells, threadsOf, type AskRequest } from "../lib/agents";
import { actedNote } from "../lib/outboundCheck";
import { streamChat, ProviderError } from "../lib/llm";
import { errorDetail } from "../lib/errorDetail";
import { costFor, formatUsd, spendSince, startOfMonth } from "../lib/pricing";
import { automationOf } from "../lib/runOwner";
import { raiseApprovalNeeded, raiseAutomationFailed, raiseRunFinished } from "./outgoingEvents";
import { DEMO_MODEL, modelRef, protocolFor, resolveModel, splitModelRef } from "../lib/providers";
import { nextRunAfter, parseAutomation } from "../lib/schedule";
import { isScheduled, nextAutomationRun, watchTaskStatusTriggers, type TaskStatusEvent } from "../lib/taskTriggers";
import { stripLinks } from "../lib/crewSetup";
import { noteBotEdit } from "./crewAgents";
import { buildTools } from "../lib/tools";
import { canSeeImages, screenGuidance } from "../lib/vision";
import { connectableApps } from "../lib/appConnections";
import { removeKey } from "../lib/vault";
import { countWork, createStopWatch, startWork, type WorkClock } from "../lib/runDeadlines";
import { waitSummary, type PlanWait } from "../lib/planShare";
import { backgroundModel, backgroundShare, backgroundWait, noteBackgroundRun, type BackgroundPick } from "./planShare";
import type { ApprovalRequest, RunRequest, RunResult, RunSnapshot } from "../host/protocol";
import type { AvatarState, Bot, Message, Prefs, ProviderConnection, QueuedItem, Thread, ToolActivity, ProfileChange, UsageRecord, VoiceTurn } from "../types";
import { getState, setState, setUi, subscribe, type AppState, type SheetId } from "./store";
import { newOutsideId, wrapOutside } from "../lib/outsideData";

let seq = 0;
export const uid = (prefix: string) => `${prefix}-${Date.now().toString(36)}${(++seq).toString(36)}`;

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

/* ------------------------------------------------------------------ ui */

let toastSeq = 0;
let toastTimer: number | undefined;
export function toast(text: string): void {
  window.clearTimeout(toastTimer);
  setUi({ toast: { id: ++toastSeq, text } });
  toastTimer = window.setTimeout(() => setUi({ toast: null }), 2400);
}

export function openSheet(sheet: SheetId, extra: { section?: string; botId?: string | null } = {}): void {
  setUi({
    sheet,
    profileOpen: false,
    navOpen: false,
    pickerOpen: false,
    ...(extra.section ? { settingsSection: extra.section } : {}),
    ...(sheet === "agent" || sheet === "share" ? { editingBotId: extra.botId ?? null } : {}),
  });
}

export function closeSheet(): void {
  setUi({ sheet: null });
}

function setAvatar(botId: string, value: AvatarState): void {
  setState((s) => ({ avatar: { ...s.avatar, [botId]: value } }));
}

/* ------------------------------------------------------------- threads */

export function activeThreadId(s: AppState, botId: string): string | undefined {
  const chosen = s.activeThreadByBot[botId];
  if (chosen && s.threads[chosen]?.botId === botId) return chosen;
  return threadsOf(s, botId).find((t) => !t.parentId)?.id ?? threadsOf(s, botId)[0]?.id;
}

function withTab(s: AppState, botId: string, threadId: string): Record<string, string[]> {
  const tabs = (s.openTabsByBot[botId] ?? []).filter((id) => s.threads[id]);
  return tabs.includes(threadId)
    ? s.openTabsByBot
    : { ...s.openTabsByBot, [botId]: [...tabs, threadId].slice(-6) };
}

export function selectBot(botId: string): void {
  setState((s) => {
    const threadId = activeThreadId(s, botId);
    return {
      activeBotId: botId,
      bots: s.bots.map((b) => (b.id === botId ? { ...b, unread: false } : b)),
      openTabsByBot: threadId ? withTab(s, botId, threadId) : s.openTabsByBot,
      seen: threadId ? { ...s.seen, [threadId]: Date.now() } : s.seen,
      ui: { ...s.ui, navOpen: false, pickerOpen: false },
    };
  });
}

export function selectThread(threadId: string): void {
  setState((s) => {
    const thread = s.threads[threadId];
    if (!thread) return {};
    return {
      activeBotId: thread.botId,
      activeThreadByBot: { ...s.activeThreadByBot, [thread.botId]: threadId },
      openTabsByBot: withTab(s, thread.botId, threadId),
      seen: { ...s.seen, [threadId]: Date.now() },
      bots: s.bots.map((b) => (b.id === thread.botId ? { ...b, unread: false } : b)),
      ui: { ...s.ui, navOpen: false },
    };
  });
}

export function closeTab(botId: string, threadId: string): void {
  setState((s) => {
    const tabs = (s.openTabsByBot[botId] ?? []).filter((id) => id !== threadId);
    const wasActive = activeThreadId(s, botId) === threadId;
    return {
      openTabsByBot: { ...s.openTabsByBot, [botId]: tabs },
      activeThreadByBot:
        wasActive && tabs.length
          ? { ...s.activeThreadByBot, [botId]: tabs.at(-1)! }
          : s.activeThreadByBot,
    };
  });
}

export function newThread(
  botId: string,
  opts: {
    title?: string;
    parentId?: string;
    branchFromMessageId?: string;
    origin?: Thread["origin"];
    open?: boolean;
    toolsOff?: boolean;
    firstTask?: boolean;
    teaching?: Thread["teaching"];
    meeting?: string;
    voice?: Thread["voice"];
    voiceFrom?: string;
    automationId?: string;
  } = {},
): string {
  const thread: Thread = {
    id: uid("t"),
    botId,
    title: opts.title ?? "New thread",
    parentId: opts.parentId,
    branchFromMessageId: opts.branchFromMessageId,
    origin: opts.origin,
    toolsOff: opts.toolsOff || undefined,
    firstTask: opts.firstTask || undefined,
    teaching: opts.teaching,
    meeting: opts.meeting,
    voice: opts.voice,
    voiceFrom: opts.voiceFrom,
    automationId: opts.automationId,
    cloud: isCloud() || undefined,
    messages: [],
    at: Date.now(),
    status: "active",
  };
  setState((s) => {
    const threads = { ...s.threads, [thread.id]: thread };
    // a parent opens up so the new child is visible in the tree
    if (thread.parentId && threads[thread.parentId]) {
      threads[thread.parentId] = { ...threads[thread.parentId]!, collapsed: false };
    }
    if (opts.open === false) return { threads };
    return {
      threads,
      activeThreadByBot: { ...s.activeThreadByBot, [botId]: thread.id },
      openTabsByBot: withTab({ ...s, threads }, botId, thread.id),
    };
  });
  return thread.id;
}

export function branchFrom(threadId: string, messageId: string): string | undefined {
  const s = getState();
  const parent = s.threads[threadId];
  const message = parent?.messages.find((m) => m.id === messageId);
  if (!parent || !message) return;
  const seed = message.body.kind === "text" ? message.body.text : message.body.kind === "question" ? message.body.prompt : "";
  const title = clip(seed.replace(/[*_`#>]/g, "").replace(/\s+/g, " ").trim() || "Sub-thread", 36);
  const id = newThread(parent.botId, { parentId: parent.id, branchFromMessageId: messageId, title });
  toast("Sub-thread created — it keeps the parent conversation as context");
  return id;
}

export function updateThread(threadId: string, fn: (t: Thread) => Thread): void {
  setState((s) => {
    const thread = s.threads[threadId];
    return thread ? { threads: { ...s.threads, [threadId]: fn(thread) } } : {};
  });
}

export function renameThread(threadId: string, title: string): void {
  const clean = title.trim();
  if (clean) updateThread(threadId, (t) => ({ ...t, title: clean.slice(0, 80) }));
}

export function setThreadStatus(threadId: string, status: Thread["status"]): void {
  updateThread(threadId, (t) => ({ ...t, status }));
}

export function toggleCollapsed(threadId: string): void {
  updateThread(threadId, (t) => ({ ...t, collapsed: !t.collapsed }));
}

export function deleteThread(threadId: string): void {
  setState((s) => {
    const doomed = new Set([threadId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const t of Object.values(s.threads)) {
        if (t.parentId && doomed.has(t.parentId) && !doomed.has(t.id)) {
          doomed.add(t.id);
          grew = true;
        }
      }
    }
    const threads = Object.fromEntries(Object.entries(s.threads).filter(([id]) => !doomed.has(id)));
    const openTabsByBot = Object.fromEntries(
      Object.entries(s.openTabsByBot).map(([bot, tabs]) => [bot, tabs.filter((id) => !doomed.has(id))]),
    );
    return { threads, openTabsByBot };
  });
  stopThread(threadId);
}

export function append(threadId: string, message: Message): void {
  updateThread(threadId, (t) => ({
    ...t,
    at: message.at,
    title:
      t.title === "New thread" && message.author === "user" && message.body.kind === "text"
        ? clip(message.body.text.replace(/\s+/g, " "), 42)
        : t.title,
    messages: [...t.messages, message],
  }));
}

function patchMessage(threadId: string, messageId: string, fn: (m: Message) => Message): void {
  // a held run's reply lives out of the thread until it's committed
  const h = held.get(threadId);
  if (h?.bot?.id === messageId) {
    h.bot = fn(h.bot);
    return;
  }
  updateThread(threadId, (t) => ({
    ...t,
    messages: t.messages.map((m) => (m.id === messageId ? fn(m) : m)),
  }));
}

/* ------------------------------------------------------------ the agents */

/**
 * How runs work (ideas from Cloudroom's core):
 * - every run has an id; in the desktop app the main process owns it, keeps a
 *   snapshot and numbers its events, so a reload reattaches (reattachRuns)
 *   instead of losing the reply, and an outcome is applied exactly once
 *   (Message.runDone);
 * - a message sent while an agent is busy waits in the thread's queue; Stop
 *   pauses the queue, and a waiting message can be sent now, edited or removed;
 * - @ask doesn't block: teammates work in their own threads in parallel and,
 *   when the last of a batch answers, their replies arrive in the asking
 *   thread as one notice that the agent then acts on. @tell passes a message
 *   on without waiting. Depth is bounded so agents can't loop.
 */
const MAX_DEPTH = 2;

interface RunCtx {
  runId: string;
  threadId: string;
  botId: string;
  messageId: string;
  depth: number;
  connectionId: string;
  modelId: string;
  /** the voice thread this run works for; its hand-offs and cards keep it */
  voiceFrom?: string;
}

export interface RunOutcome {
  ok: boolean;
  text: string;
  /** set when the run never started because the agent is paused or over budget, or background work waits on the ChatGPT plan */
  refused?: "paused" | "budget" | "plan";
  /** a voice head start's held run that was dropped (or never started): nothing follows it */
  dropped?: true;
  /** the run ignored Stop and was forced off */
  forced?: true;
  /** refused "plan": why it waits, and until when */
  wait?: PlanWait;
  /** it failed after an acting step (a send, a write, an action): never retried on a backup model */
  acted?: true;
}

/** This month's spend for one agent, in US dollars. */
export function agentSpend(s: AppState, botId: string): number {
  return spendSince(s.usage, s.connections, s.prefs.prices, startOfMonth(), (r) => r.botId === botId).total;
}

function agentRefusal(s: AppState, bot: Bot): { reason: "paused" | "budget"; text: string; detail: string } | null {
  if (bot.paused) return { reason: "paused", text: `${bot.name} is paused.`, detail: "A paused agent starts no new replies, routines or tasks. Click Resume to let it work again (it's also in its profile and on the Tasks page)." };
  if (bot.budget && bot.budget > 0) {
    const spent = agentSpend(s, bot.id);
    if (spent >= bot.budget) {
      return {
        reason: "budget",
        text: `${bot.name} has reached its monthly budget of ${formatUsd(bot.budget)}.`,
        detail: `Spent ${formatUsd(spent)} this month. Raise the budget to let it continue; it resets on the 1st.`,
      };
    }
  }
  return null;
}

const budgetWarned = new Set<string>();

/** One toast per agent per month once it passes 80% of its budget. */
function budgetWarning(s: AppState, bot: Bot): void {
  if (!bot.budget || bot.budget <= 0) return;
  const key = `${bot.id}:${startOfMonth()}`;
  if (budgetWarned.has(key)) return;
  const spent = agentSpend(s, bot.id);
  if (spent < bot.budget * 0.8) return;
  budgetWarned.add(key);
  toast(`${bot.name} has used ${Math.round((spent / bot.budget) * 100)}% of its ${formatUsd(bot.budget)} budget`);
}

type Outcome =
  | { kind: "done"; result: RunResult }
  | { kind: "aborted"; forced?: true }
  | { kind: "error"; message: string; detail?: string; acted?: string[] };

/** live runs by thread, and how to stop each (`ctx`: to force one off that ignores Stop) */
const activeByThread = new Map<string, { runId: string; stop: () => void; ctx?: RunCtx }>();
/** runs forced off after ignoring Stop: anything the host still sends for them is ignored */
const forcedRuns = new Map<string, string>(); // run id → its agent (its late risk-check tokens are still counted to it)
/** runs "stop" ended: one that had just finished anyway must not hand anything on */
const cancelledRuns = new Set<string>();
/** callers awaiting a run started in this page (routines) */
const waiters = new Map<string, (o: RunOutcome) => void>();
/** host runs this page is applying events for */
const tracked = new Map<string, { ctx: RunCtx; seq: number; text: string; flushTimer?: number }>();

/**
 * Voice head start (docs/superpowers/specs/2026-12-22-voice-head-start-design.md): a run started on a partial
 * transcript, by thread. Its messages live only here until the final words commit it, so no chat list, preview,
 * title, search, speech or phone relay sees them; a drop leaves no trace. It isn't "running" (nothing queues or
 * steers behind it) and the host holds every step but a read until it's released.
 */
interface Held {
  runId: string;
  words: string;
  user: Message;
  bot: Message | null;
  /** the run's outcome when it finished while still held: applied on commit, once */
  finished: (() => void) | null;
  startedAt: number;
}
const held = new Map<string, Held>();
/** dropped held runs: their outcome only settles the waiter */
const droppedRuns = new Set<string>();

function setRunning(threadId: string, on: boolean): void {
  setState((st) => {
    const running = { ...st.running };
    if (on) running[threadId] = true;
    else delete running[threadId];
    return { running };
  });
}

export function stopThread(threadId: string): void {
  if (held.has(threadId)) void dropHeldVoice(threadId);
  const run = activeByThread.get(threadId);
  if (!run) return;
  // like Cloudroom's stop: the current reply ends and anything queued waits
  if (getState().threads[threadId]?.queue?.length) updateThread(threadId, (t) => ({ ...t, queuePaused: true }));
  sendStop(run);
}

/**
 * A run that ignores Stop (a tool that never checks for it) would hold its thread, or its automation, for good. Two
 * minutes after Stop the page forces it off: it reads "Stopped: didn't respond to Stop", the thread is free, and the
 * host is told to forget it. The two minutes are counted like a routine's time limit (sleep doesn't count).
 */
const stopWatch = createStopWatch({
  now: () => Date.now(),
  isLive: (runId) => [...activeByThread.values()].some((r) => r.runId === runId),
  force: (runId) => forceOff(runId),
});

function sendStop(run: { runId: string; stop: () => void }): void {
  run.stop();
  stopWatch.stopped(run.runId);
  // looked at every 30 s until it ends or is forced (and on every scheduler tick too)
  const look = () => {
    stopWatch.check();
    if (stopWatch.isPending(run.runId)) window.setTimeout(look, 30_000);
  };
  window.setTimeout(look, 30_000);
}

function forceOff(runId: string): void {
  const entry = [...activeByThread.entries()].find(([, r]) => r.runId === runId);
  if (!entry) return;
  const [threadId, run] = entry;
  const t = tracked.get(runId);
  const ctx = run.ctx ?? t?.ctx;
  // the host aborts it once more, ends its CLI session and drops it from its saved runs
  const host = window.desktop?.host;
  void (host?.forget ? host.forget(runId) : host?.cancel(runId))?.catch(() => undefined);
  // its approval cards can't be answered any more
  for (const [id, a] of [...hostApprovals]) {
    if (a.threadId !== threadId) continue;
    hostApprovals.delete(id);
    patchMessage(threadId, id, (m) => (m.body.kind === "approval" && m.body.status === "pending" ? { ...m, body: { ...m.body, status: "denied" } } : m));
    void window.desktop?.host?.approve(id, false);
  }
  if (!ctx) {
    activeByThread.delete(threadId);
    setRunning(threadId, false);
    return;
  }
  if (t) {
    // what it had written so far stays
    window.clearTimeout(t.flushTimer);
    const text = t.text;
    patchMessage(ctx.threadId, ctx.messageId, (m) => (m.body.kind === "text" ? { ...m, body: { kind: "text", text } } : m));
  }
  cancelledRuns.delete(runId);
  finishRun(ctx, { kind: "aborted", forced: true });
  forcedRuns.set(runId, ctx.botId);
}

export function isRunning(s: AppState, threadId: string | undefined): boolean {
  return !!threadId && !!s.running[threadId];
}

function botById(s: AppState, id: string): Bot | undefined {
  return s.bots.find((b) => b.id === id);
}

function toolsSection(names: string[]): string {
  if (!names.length) return "";
  let text = `\n\n## Tools\nYou can call these tools: ${names.join(", ")}. Call a tool only when the request actually needs outside information or an action — never to test it, and never for questions you or a teammate can answer. When you do use one, say briefly what you did. Never say you checked, opened, typed or did something unless you called a tool for it in this same reply; live facts (weather, news, prices, the time) always need one.`;
  if (names.includes("write_file")) text += " File tools work inside the user's working folder only; paths are relative to it.";
  return text;
}

/** For CLI agents: Clowder's tools arrive as the MCP server "clowder", next to the CLI's own. */
function cliToolsSection(names: string[]): string {
  const ours = names.filter((n) => !["list_files", "read_file", "write_file", "fetch_url"].includes(n));
  if (!ours.length) return "";
  return `\n\n## Clowder's tools\nBesides your own tools, Clowder gives you these through its MCP server named "clowder": ${ours.join(", ")}. Use your own tools for files and the web. Clowder may ask the user before some of these run; if one is declined, don't retry it, say what you wanted to do.`;
}

function mergeTool(m: Message, activity: ToolActivity): Message {
  const list = m.tools ?? [];
  const at = list.findIndex((t) => t.id === activity.id);
  const merged = at >= 0 ? { ...list[at]!, ...activity, detail: activity.detail ?? list[at]!.detail } : activity;
  return { ...m, tools: at >= 0 ? list.map((t, i) => (i === at ? merged : t)) : [...list, merged] };
}

/**
 * Start one agent turn in a thread. Resolves when the turn's outcome has been
 * applied (asks it made keep running on their own).
 */
/* ------------------------------------------ side calls: check, suggest */

/** A real conversation with the user (not a task, review, routine log or teammate thread). */
function isChatThread(t: Thread | undefined): boolean {
  if (!t || t.origin || t.toolsOff || t.teaching || t.meeting) return false;
  return !/^(⏱|🧠|📋)/.test(t.title) && !/^(Review )?[A-Z]+-\d+ · /.test(t.title);
}

/**
 * One short answer from the agent's own provider, outside any thread. The
 * desktop app runs it in the main process (keys stay there); the browser
 * preview calls the provider directly. Usage is recorded like any reply.
 */
export async function sideComplete(bot: Bot, system: string, prompt: string, purpose: string, small = false): Promise<string | null> {
  if (bot.engine) return null;
  const s = getState();
  const { connection, model } = resolveModel(bot.modelId, s.connections);
  if (connection.kind === "demo") return null;
  let modelId = model.id;
  if (small) {
    const tiny = connection.models.find((m) => /mini|haiku|flash|small|lite|nano/i.test(m.id));
    if (tiny) modelId = tiny.id;
  }
  try {
    const host = window.desktop?.host;
    const res = host?.complete
      ? await host.complete({ botId: bot.id, connection, modelId, system, prompt, purpose })
      : await streamChat({ connection, modelId, system, turns: [{ role: "user", content: prompt }], thinking: "low", signal: new AbortController().signal, onText: () => undefined });
    const usage: UsageRecord = { connectionId: connection.id, model: modelId, botId: bot.id, at: Date.now(), input: res.input, output: res.output, side: true };
    setState((st) => ({ usage: [...st.usage.slice(-4999), usage] }));
    return res.text;
  } catch {
    return null;
  }
}

const CHECK_SYSTEM =
  "You check an AI assistant's answer against what the user asked. If it fully and correctly does what was asked, reply with exactly: PASS. Otherwise reply: FIX: followed by one or two sentences on exactly what is missing or wrong. Judge substance, not style; don't invent requirements.";

function lastText(threadId: string, author: "user" | "bot"): Message | undefined {
  return [...(getState().threads[threadId]?.messages ?? [])].reverse().find((m) => m.author === author && m.body.kind === "text" && !m.streaming);
}

/** Check before done: up to 3 checks and 2 fixes per answer, each fix a full turn. */
async function checkBeforeDone(bot: Bot, threadId: string, depth: number, voiceFrom: string | undefined, first: RunOutcome): Promise<RunOutcome> {
  const ask = lastText(threadId, "user");
  const request = ask?.body.kind === "text" ? ask.body.text : "";
  let outcome = first;
  let fixes = 0;
  const notes: string[] = [];
  // what a failed check taught it, once the answer is settled
  const learn = () => {
    if (notes.length) void learnFromJob(bot.id, threadId, { source: "an automatic check", feedback: "An automatic check found problems with the answer:\n" + notes.join("\n") });
  };
  for (let round = 0; round < 3; round++) {
    const reply = lastText(threadId, "bot");
    if (!reply || !request) return outcome;
    const verdict = await sideComplete(bot, CHECK_SYSTEM, 'The user asked:\n"""\n' + request.slice(0, 8000) + '\n"""\n\nThe answer:\n"""\n' + outcome.text.slice(0, 16000) + '\n"""', "Check before done");
    if (verdict === null) return outcome;
    const fix = /^\s*PASS\b/i.test(verdict) ? null : (verdict.match(/FIX\s*:\s*([\s\S]+)/i)?.[1]?.trim() ?? null);
    if (!fix) {
      patchMessage(threadId, reply.id, (m) => ({ ...m, checked: fixes ? "fixed" : "passed" }));
      learn();
      return outcome;
    }
    if (fixes >= 2) {
      patchMessage(threadId, reply.id, (m) => ({ ...m, checked: "flagged", checkNote: fix.slice(0, 300) }));
      notes.push(fix.slice(0, 400));
      learn();
      return outcome;
    }
    fixes++;
    notes.push(fix.slice(0, 400));
    append(threadId, { id: uid("m"), author: "system", at: Date.now(), body: { kind: "text", text: "Check before done: " + fix.slice(0, 600) + "\nRevise your answer and give the complete corrected version." } });
    outcome = await runAgentOnce(threadId, depth, voiceFrom);
    if (!outcome.ok) return outcome;
  }
  return outcome;
}

/** A few short replies you might send next, from the provider's smallest model. */
async function suggestReplies(bot: Bot, threadId: string): Promise<void> {
  const reply = lastText(threadId, "bot");
  const ask = lastText(threadId, "user");
  if (!reply || reply.body.kind !== "text" || getState().threads[threadId]?.messages.at(-1)?.id !== reply.id) return;
  const text = await sideComplete(
    bot,
    "You suggest what a user might reply next in a chat with an AI assistant. Output only a JSON array of 3 strings.",
    "The user said:\n" + (ask?.body.kind === "text" ? ask.body.text.slice(0, 2000) : "") + "\n\nThe assistant replied:\n" + reply.body.text.slice(0, 4000) + "\n\nGive 3 short, distinct replies the user is likely to send next (at most 8 words each), written as the user. Only the JSON array.",
    "Suggested replies",
    true,
  );
  if (!text) return;
  let list: unknown;
  try {
    list = JSON.parse(text.match(/\[[\s\S]*\]/)?.[0] ?? "[]");
  } catch {
    return;
  }
  const items = (Array.isArray(list) ? list : [])
    .filter((x): x is string => typeof x === "string" && !!x.trim())
    .map((x) => x.trim().slice(0, 80))
    .slice(0, 3);
  if (!items.length || getState().threads[threadId]?.messages.at(-1)?.id !== reply.id) return;
  patchMessage(threadId, reply.id, (m) => ({ ...m, suggestions: items }));
}

/** Errors where another model would likely succeed: limits, outages, a request that never started. */
const FALLBACK_ERROR = /\b(429|5\d\d)\b|rate.?limit|quota|usage limit|overloaded|monthly limit|insufficient|unavailable|timed? ?out|fetch failed|network|ECONN|ENOTFOUND|refused|bad port|unreachable|couldn't (start|reach|connect)|could not (start|reach|connect)/i;

/**
 * Start one agent turn in a thread. When the agent's model fails with a
 * limit or an outage and it has backup models, the same turn is tried on
 * each in order; the reply says which model finally answered.
 * `voiceFrom`: this one turn works for a "Hey Chief" request, though the thread itself doesn't.
 */
export function runAgent(threadId: string, depth = 0, voiceFrom?: string, opts: BackgroundOpts = {}): Promise<RunOutcome> {
  return runAgentWith(threadId, depth, voiceFrom, undefined, opts);
}

/**
 * A background run (an automation, or a Bot API or Slack request while nobody is at the PC) is kept under the
 * ChatGPT plan share: `model` is the one already picked for it; without one it's picked here, and when every model
 * is held back the run doesn't start.
 */
interface BackgroundOpts {
  background?: boolean;
  model?: string;
}

/** The card a background run leaves when it waits on the ChatGPT plan. */
function planWaitCard(threadId: string, wait: PlanWait): void {
  const share = backgroundShare();
  append(threadId, {
    id: uid("m"),
    author: "bot",
    at: Date.now(),
    body: {
      kind: "error",
      text: waitSummary(wait, share, Date.now()),
      detail: `Work that starts while nobody is at the PC is kept under ${share}% of your ChatGPT plan, so you can still chat. Change it in Settings → Spending.`,
    },
  });
}

/** A voice head start's held run, as runAgentOnce starts it: `started` says whether the host took it. */
interface HoldStart {
  h: Held;
  started: (ok: boolean) => void;
}

async function runAgentWith(threadId: string, depth: number, voiceFrom: string | undefined, hold?: HoldStart, opts: BackgroundOpts = {}): Promise<RunOutcome> {
  let model = opts.model;
  if (opts.background && model === undefined) {
    const owner = botById(getState(), getState().threads[threadId]?.botId ?? "");
    if (owner) {
      const pick = backgroundModel(owner);
      if ("wait" in pick) {
        planWaitCard(threadId, pick.wait);
        return { ok: false, text: "", refused: "plan", wait: pick.wait };
      }
      noteBackgroundRun(pick);
      if (pick.ref !== owner.modelId) model = pick.ref;
    }
  }
  let outcome = await runAgentOnce(threadId, depth, voiceFrom, model, hold);
  // a dropped held run left nothing behind: no backup model, no error, no after-steps
  if (outcome.refused || outcome.dropped) return outcome;
  const s = getState();
  const thread = s.threads[threadId];
  const bot = thread && botById(s, thread.botId);
  if (!bot) return outcome;
  // a run that already sent, wrote or acted is never rerun by itself: the user decides (spec 2026-12-22, goal 4)
  if (!outcome.ok && !bot.engine && !outcome.forced && !outcome.acted) {
    // a background run skips backups held back on the ChatGPT plan
    const heldBack = (ref: string) => {
      if (!opts.background) return false;
      const c = resolveModel(ref, getState().connections).connection;
      return c.kind === "chatgpt" && !!backgroundWait({ ...bot, modelId: ref, backupModels: [] });
    };
    for (const ref of (bot.backupModels ?? []).filter((m) => m && m !== bot.modelId && m !== model && !heldBack(m))) {
      const last = getState().threads[threadId]?.messages.at(-1);
      if (last?.body.kind !== "error" || !FALLBACK_ERROR.test(last.body.text + " " + (last.body.detail ?? ""))) break;
      const { model } = resolveModel(ref, getState().connections);
      dropLastError(threadId);
      toast(bot.name + ": switching to backup " + model.label);
      outcome = await runAgentOnce(threadId, depth, voiceFrom, ref);
      if (outcome.ok || outcome.refused || outcome.acted || outcome.forced) break;
    }
  }
  const thread2 = getState().threads[threadId];
  if (outcome.ok && depth === 0 && isChatThread(thread2)) {
    if (bot.checkBeforeDone && !thread2.voice) outcome = await checkBeforeDone(bot, threadId, depth, voiceFrom, outcome);
    if (outcome.ok && getState().prefs.suggestReplies !== false) void suggestReplies(bot, threadId);
    if (outcome.ok && bot.speakReplies && !inCall() && !thread2.voice && outcome.text.trim()) void speak(outcome.text, bot.voice || undefined, undefined, bot.voiceBefore || undefined);
    if (outcome.ok) maybeLearnFromChat(bot, threadId);
  }
  // tell the user only once every backup has been tried
  const last = getState().threads[threadId]?.messages.at(-1);
  if (!outcome.ok && last?.body.kind === "error") notify("error", bot.name + " hit a problem", last.body.text, threadId);
  return outcome;
}

async function runAgentOnce(threadId: string, depth = 0, voiceMark?: string, modelOverride?: string, hold?: HoldStart): Promise<RunOutcome> {
  const s = getState();
  const thread = s.threads[threadId];
  const bot = thread && botById(s, thread.botId);
  const nothing: RunOutcome = hold ? { ok: false, text: "", dropped: true } : { ok: false, text: "" };
  if (!thread || !bot) return nothing;
  if (activeByThread.has(threadId)) return nothing;
  if (hold) {
    // only on a model connection in the desktop app (a CLI agent can act without asking), and one at a time
    if (bot.engine || held.has(threadId) || !window.desktop?.host || protocolFor(resolveModel(bot.modelId, s.connections).connection.kind) === "demo") return nothing;
  } else if (held.has(threadId)) void dropHeldVoice(threadId); // anything else starting here ends a head start

  const allowDelegation = depth < MAX_DEPTH && s.prefs.features.delegation && !thread.toolsOff;
  const engine = bot.engine?.kind === "acp" ? bot.engine : undefined;
  const { connection, model } = resolveModel(modelOverride ?? bot.modelId, s.connections);
  // a held run answers the held words, which aren't in the thread yet
  const asked = hold ? { ...thread, messages: [...thread.messages, hold.h.user] } : thread;
  let system = buildSystemPrompt(s, bot, asked, allowDelegation);
  const turns = buildTurns(s, asked);

  // a paused agent, or one over its own budget, starts nothing new
  const refusal = agentRefusal(s, bot);
  if (refusal && hold) return nothing; // said when the words are final, by the normal run
  if (refusal) {
    append(threadId, {
      id: uid("m"),
      author: "bot",
      at: Date.now(),
      body: { kind: "error", text: refusal.text, detail: refusal.detail, pausedBotId: refusal.reason === "paused" ? bot.id : undefined },
    });
    return { ok: false, text: "", refused: refusal.reason };
  }
  if (!engine && connection.kind !== "demo") budgetWarning(s, bot);

  // a monthly spend cap stops requests before they're made
  const limit = s.prefs.spendLimits[connection.id];
  if (!engine && connection.kind !== "demo" && limit) {
    const spent = spendSince(s.usage, s.connections, s.prefs.prices, startOfMonth(), (r) => r.connectionId === connection.id).total;
    if (spent >= limit) {
      if (hold) return nothing;
      append(threadId, {
        id: uid("m"),
        author: "bot",
        at: Date.now(),
        body: {
          kind: "error",
          text: `${connection.name} has reached its monthly limit of ${formatUsd(limit)}.`,
          detail: `Spent ${formatUsd(spent)} this month. Raise or clear the limit in Settings → Spending.`,
        },
      });
      return { ok: false, text: "" };
    }
  }

  const voiceFrom = voiceFromOf(thread, { voiceFrom: voiceMark });
  const voice = voiceRunKind(thread, voiceFrom);
  const ctx: RunCtx = {
    runId: uid("run"),
    threadId,
    botId: bot.id,
    messageId: uid("m"),
    depth,
    connectionId: engine ? "" : connection.id,
    modelId: engine ? "" : model.id,
    ...(voiceFrom ? { voiceFrom } : {}),
  };
  const reply: Message = {
    id: ctx.messageId,
    author: "bot",
    at: Date.now(),
    streaming: true,
    runId: ctx.runId,
    ...(voiceFrom ? { voiceFrom } : {}),
    model: engine ? undefined : modelRef(connection.id, model.id),
    body: { kind: "text", text: "" },
  };
  if (hold) {
    // out of sight, and not "running": the user is still talking
    hold.h.runId = ctx.runId;
    hold.h.bot = reply;
    held.set(threadId, hold.h);
  } else {
    append(threadId, reply);
    setRunning(threadId, true);
  }
  setAvatar(bot.id, "thinking");
  const done = new Promise<RunOutcome>((resolve) => waiters.set(ctx.runId, resolve));

  const protocol = protocolFor(connection.kind);
  const host = window.desktop?.host;
  // in the desktop app the main process runs the model or CLI agent and every
  // tool, behind the permission engine; the browser preview runs them here
  if (host && (engine || protocol !== "demo")) {
    // a CLI agent gets Clowder's tools over MCP; it searches the web itself
    const tools: RunRequest["tools"] = thread.toolsOff
      ? { disabled: true, web: false, files: false, mcpServers: [], apps: [] }
      : engine
        ? { ...hostToolConfig(s, bot), web: false }
        : hostToolConfig(s, bot);
    // a CLI engine has no model id here, so it is assumed able to see images
    system += engine ? cliToolsSection(hostToolNames(tools, "openai", canSeeImages(connection.kind, ""))) : toolsSection(hostToolNames(tools, protocol, canSeeImages(connection.kind, model.id)));
    track(ctx, 0, "", !hold);
    try {
      // a voice run carries the fast model that judges unclear steps, with the user's own spoken request; a typed run
      // carries it with the typed request, for screen steps after "Allow for this task in this window" (pay, delete)
      const spoken = hold ? hold.h.words : voice && voiceFrom ? spokenRequest(getState().threads[voiceFrom]?.messages ?? []) : "";
      const typed = voice ? "" : spokenRequest(getState().threads[threadId]?.messages ?? []);
      const riskJudge = spoken || typed ? riskJudgeFor(s.connections, spoken || typed) : undefined;
      const snap = await host.run({
        runId: ctx.runId,
        ...(voice ? { voice } : {}),
        ...(riskJudge ? { riskJudge } : {}),
        ...(hold ? { held: true as const } : {}),
        threadId,
        botId: bot.id,
        botName: bot.name,
        messageId: ctx.messageId,
        meta: { ...ctx, ...(hold ? { held: true } : {}) },
        engine,
        connection,
        modelId: model.id,
        system,
        turns,
        // what the user typed counts as theirs to send (the outbound check); teammates' and automations' data doesn't
        own: asked.messages.flatMap((m) => (m.author === "user" && m.typed && m.body.kind === "text" ? [m.body.text] : [])),
        // the instructions the user wrote count as theirs; memory, lessons and teammates' messages in the prompt don't
        ownInstructions: [bot.instructions, s.prefs.aboutMe, s.prefs.rulesForAll].filter((x): x is string => typeof x === "string" && !!x.trim()).join("\n\n"),
        thinking: bot.thinking,
        tools,
      });
      // a run that already ended (a retried id) arrives here, not as events
      if (snap.status !== "accepted" && snap.status !== "running") finishRun(ctx, outcomeOf(snap));
      hold?.started(true);
    } catch (error) {
      const message = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(error);
      if (hold) {
        // a held start that failed is simply not there; the final words start a normal run
        if (held.get(threadId) === hold.h) held.delete(threadId);
        droppedRuns.add(ctx.runId);
        setAvatar(bot.id, "idle");
        hold.started(false);
      }
      finishRun(ctx, { kind: "error", message: "The agent couldn't start this reply.", detail: message });
    }
    return done;
  }

  // browser preview, or the offline demo provider
  const controller = new AbortController();
  activeByThread.set(threadId, { runId: ctx.runId, stop: () => controller.abort(), ctx });
  const toolset = await buildTools(s, bot, protocol, controller.signal).catch(() => ({ client: [], serverWeb: false }));
  system += toolsSection([...(toolset.serverWeb ? ["web_search", "web_fetch"] : []), ...toolset.client.map((t) => t.name)]);
  let buffer = "";
  let flushTimer: number | undefined;
  const flush = () => {
    flushTimer = undefined;
    // forced off: the reply already says so
    if (forcedRuns.has(ctx.runId)) return;
    const text = buffer;
    patchMessage(threadId, ctx.messageId, (m) => ({ ...m, body: { kind: "text", text } }));
  };
  try {
    const result = await streamChat({
      connection,
      modelId: model.id,
      system,
      turns,
      thinking: bot.thinking,
      signal: controller.signal,
      tools: toolset,
      onTool: (activity) => {
        if (!forcedRuns.has(ctx.runId)) patchMessage(threadId, ctx.messageId, (m) => mergeTool(m, activity));
      },
      toolContext: {
        botId: bot.id,
        threadId,
        signal: controller.signal,
        requestApproval: (summary, preview) => requestApproval(threadId, bot.id, "write_file", summary, preview, controller.signal),
      },
      onText: (delta) => {
        if (forcedRuns.has(ctx.runId)) return;
        if (!buffer) setAvatar(bot.id, "working");
        buffer += delta;
        flushTimer ??= window.setTimeout(flush, 40);
      },
      demoReply: () => {
        const now = getState();
        return demoReply(now, bot, now.threads[threadId] ?? thread, allowDelegation);
      },
    });
    window.clearTimeout(flushTimer);
    finishRun(ctx, { kind: "done", result });
    if (connection.kind === "demo" && depth === 0 && !thread.origin) demoNextSteps(threadId);
  } catch (error) {
    window.clearTimeout(flushTimer);
    flush();
    if (controller.signal.aborted) finishRun(ctx, { kind: "aborted" });
    else {
      const e = error instanceof ProviderError ? error : new ProviderError("Something went wrong.", String(error));
      finishRun(ctx, { kind: "error", message: e.message, detail: e.detail });
    }
  }
  return done;
}

/** After a demo reply: the real ways forward, as buttons. */
function demoNextSteps(threadId: string): void {
  const t = getState().threads[threadId];
  const asked = [...(t?.messages ?? [])].reverse().find((m) => m.author === "user" && m.body.kind === "text");
  const text = asked?.body.kind === "text" ? asked.body.text.trim() : "";
  if (!t || !text) return;
  const items = [
    ...(parseAutomation(text).understood ? [{ id: `automation:${text.slice(0, 500)}`, label: "Create this automation", icon: "clock" }] : []),
    { id: "providers", label: "Connect an AI account", icon: "key" },
  ];
  append(threadId, { id: uid("m"), author: "bot", at: Date.now(), body: { kind: "suggestions", items } });
}

function outcomeOf(snap: RunSnapshot): Outcome {
  if (snap.status === "completed" && snap.result) return { kind: "done", result: snap.result };
  if (snap.status === "interrupted") return { kind: "aborted" };
  return { kind: "error", message: snap.error?.message ?? "This reply didn't finish.", detail: snap.error?.detail, ...(snap.error?.acted?.length ? { acted: snap.error.acted } : {}) };
}

/**
 * Apply a run's outcome to its reply, exactly once, then let the thread move
 * on: report to a waiting parent, then send the next queued message.
 */
function finishRun(ctx: RunCtx, outcome: Outcome): void {
  // forced off already: whatever the run sends at last changes nothing
  if (forcedRuns.delete(ctx.runId)) {
    void window.desktop?.host?.ack(ctx.runId);
    return;
  }
  const h = held.get(ctx.threadId);
  if (h?.runId === ctx.runId) {
    // finished while still held: applied when the final words commit it (or dropped)
    h.finished ??= () => finishRun(ctx, outcome);
    return;
  }
  const t = tracked.get(ctx.runId);
  if (t) window.clearTimeout(t.flushTimer);
  tracked.delete(ctx.runId);
  if (droppedRuns.delete(ctx.runId)) {
    // a dropped held run: its messages never reached the thread, so only its waiter hears of it
    cancelledRuns.delete(ctx.runId);
    if (activeByThread.get(ctx.threadId)?.runId === ctx.runId) activeByThread.delete(ctx.threadId);
    // a reply that finished before it was dropped still used tokens: counted, but nothing of it is shown
    if (outcome.kind === "done") {
      const st = getState();
      const connection = st.connections.find((c) => c.id === ctx.connectionId);
      if (connection && connection.kind !== "demo") {
        const r = outcome.result;
        const automationId = automationOf(st.threads, ctx.threadId);
        const usage: UsageRecord = { connectionId: connection.id, model: r.servedBy ?? ctx.modelId, botId: ctx.botId, at: Date.now(), input: r.input, output: r.output, cacheRead: r.cacheRead, ...(automationId ? { automationId } : {}) };
        setState((x) => ({ usage: [...x.usage.slice(-4999), usage] }));
      }
    }
    void window.desktop?.host?.ack(ctx.runId);
    waiters.get(ctx.runId)?.({ ok: false, text: "", dropped: true });
    waiters.delete(ctx.runId);
    return;
  }
  if (cancelledRuns.delete(ctx.runId)) outcome = { kind: "aborted" };
  if (activeByThread.get(ctx.threadId)?.runId === ctx.runId) activeByThread.delete(ctx.threadId);
  const settle = (result: RunOutcome) => {
    void window.desktop?.host?.ack(ctx.runId);
    waiters.get(ctx.runId)?.(result);
    waiters.delete(ctx.runId);
  };

  const s = getState();
  const thread = s.threads[ctx.threadId];
  const message = thread?.messages.find((m) => m.id === ctx.messageId);
  const bot = botById(s, ctx.botId);
  if (!thread || !bot || message?.runDone) {
    if (thread && !activeByThread.has(ctx.threadId)) setRunning(ctx.threadId, false);
    settle({ ok: !!message?.runDone, text: "" });
    return;
  }
  const partial = message?.body.kind === "text" ? message.body.text : "";
  let result: RunOutcome = { ok: false, text: "" };

  if (outcome.kind === "done") {
    const r = outcome.result;
    let cost: number | undefined;
    const connection = s.connections.find((c) => c.id === ctx.connectionId);
    if (connection && connection.kind !== "demo") {
      const automationId = automationOf(s.threads, ctx.threadId);
      const usage: UsageRecord = { connectionId: connection.id, model: r.servedBy ?? ctx.modelId, botId: bot.id, at: Date.now(), input: r.input, output: r.output, cacheRead: r.cacheRead, ...(automationId ? { automationId } : {}) };
      cost = costFor(usage, connection, s.prefs.prices) ?? undefined;
      setState((st) => ({ usage: [...st.usage.slice(-4999), usage] }));
    }
    const delegate = ctx.depth < MAX_DEPTH && s.prefs.features.delegation;
    const { asks, rest: afterAsks } = delegate ? parseAsks(r.text, s.bots, bot.id) : { asks: [], rest: r.text };
    const { tells, rest } = delegate ? parseTells(afterAsks, s.bots, bot.id) : { tells: [], rest: afterAsks };
    const names = asks.map((a) => botById(s, a.botId)?.name).filter(Boolean);
    let text = rest || (names.length ? `Asking ${names.join(" and ")}…` : r.text);
    if (r.refused) text += `${text ? "\n\n" : ""}*${bot.name} declined to answer this one.*`;
    const served = connection && r.servedBy && r.servedBy !== ctx.modelId ? modelRef(connection.id, r.servedBy) : undefined;
    patchMessage(ctx.threadId, ctx.messageId, (m) => ({
      ...m,
      streaming: false,
      runDone: true,
      completion: asks.length ? undefined : r.refused ? "declined" : "finished",
      model: served ?? m.model,
      cost,
      body: { kind: "text", text: text || (m.tools?.length ? "Done." : "") },
    }));
    if (asks.length) startAsks(ctx.threadId, bot.id, asks, ctx.depth + 1, ctx.voiceFrom);
    for (const tell of tells) deliverTell(bot, tell.botId, tell.question, ctx.depth + 1, ctx.voiceFrom);
    afterReply(bot.id, ctx.threadId);
    if (!thread.title.startsWith("⏱") && !thread.title.startsWith("🧠")) notify("reply", bot.name + " replied", summarize(text) || "Done.", ctx.threadId);
    result = { ok: true, text };
  } else if (outcome.kind === "aborted") {
    const forced = outcome.forced;
    patchMessage(ctx.threadId, ctx.messageId, (m) => ({
      ...m,
      streaming: false,
      runDone: true,
      body: { kind: "text", text: `${partial}${partial ? "\n\n" : ""}${forced ? "*Stopped: didn't respond to Stop.*" : "*Stopped.*"}` },
      completion: "stopped",
    }));
    setAvatar(bot.id, "idle");
    result = { ok: false, text: partial, ...(forced ? { forced } : {}) };
  } else {
    patchMessage(ctx.threadId, ctx.messageId, (m) => ({
      ...m,
      streaming: false,
      runDone: true,
      // keep whatever it had written so far rather than losing it
      body: {
        kind: "error",
        text: outcome.acted?.length ? `${outcome.message.replace(/[.\s]*$/, ".")} It had already acted, so it wasn't run again.` : outcome.message,
        detail: [outcome.acted?.length && actedNote(outcome.acted), errorDetail(outcome.message, outcome.detail, partial)].filter(Boolean).join("\n\n") || undefined,
      },
    }));
    setAvatar(bot.id, "error");
    window.setTimeout(() => setAvatar(bot.id, "idle"), 3000);
    if (outcome.acted?.length) result = { ok: false, text: "", acted: true };
  }

  // other apps hear about it (Settings → Bot API & webhooks → Outgoing events)
  raiseRunFinished({
    threadId: ctx.threadId,
    botId: bot.id,
    ok: outcome.kind === "done",
    outcome: outcome.kind === "done" ? "finished" : outcome.kind === "aborted" ? "stopped" : "failed",
    text: outcome.kind === "done" ? result.text : "",
    startedAt: message?.at,
  });
  setRunning(ctx.threadId, false);
  settle(result);
  onThreadIdle(ctx.threadId, result);
}

function afterReply(botId: string, threadId: string): void {
  setAvatar(botId, "complete");
  window.setTimeout(() => {
    if (getState().avatar[botId] === "complete") setAvatar(botId, "idle");
  }, 2000);
  setState((s) => {
    const visible = s.activeBotId === botId && activeThreadId(s, botId) === threadId;
    const last = s.threads[threadId]?.messages.filter((m) => m.body.kind === "text").at(-1);
    const preview = last?.body.kind === "text" ? last.body.text.replace(/[*_`#>]/g, "").replace(/\s+/g, " ") : undefined;
    return {
      bots: s.bots.map((b) =>
        b.id === botId ? { ...b, unread: visible ? b.unread : true, subtitle: preview ? clip(preview, 60) : b.subtitle } : b,
      ),
      seen: visible ? { ...s.seen, [threadId]: Date.now() } : s.seen,
    };
  });
}

/* ------------------------------------------------------------ teammates */

/**
 * Open a thread on each teammate's side with the question and start it; a
 * hand-off card in the asking thread tracks each one.
 */
function startAsks(sourceThreadId: string, fromBotId: string, asks: AskRequest[], depth: number, voiceFrom?: string): void {
  const s = getState();
  const fromName = fromBotId === "user" ? s.prefs.displayName || "You" : botById(s, fromBotId)?.name ?? "Teammate";
  const batchId = uid("batch");
  for (const ask of asks) {
    const target = newThread(ask.botId, {
      title: clip(`${fromName}: ${ask.question}`, 44),
      origin: { botId: fromBotId, threadId: sourceThreadId },
      voiceFrom,
      open: false,
    });
    append(target, {
      id: uid("m"),
      author: fromBotId === "user" ? "user" : "bot",
      botId: fromBotId === "user" ? undefined : fromBotId,
      at: Date.now(),
      body: { kind: "text", text: ask.question },
    });
    const cardId = uid("m");
    append(sourceThreadId, {
      id: cardId,
      author: "system",
      at: Date.now(),
      body: { kind: "handoff", fromBotId, toBotId: ask.botId, question: ask.question, targetThreadId: target, status: "asking", batchId, depth },
    });
    updateThread(target, (t) => ({ ...t, originCardId: cardId }));
    void runAgent(target, depth);
  }
}

/** A finished teammate thread answers its hand-off card; the last of a batch notifies the asker. */
function reportToParent(child: Thread, outcome: RunOutcome): void {
  const parentId = child.origin!.threadId;
  const cardId = child.originCardId!;
  updateThread(child.id, (t) => ({ ...t, originCardId: undefined, status: outcome.ok ? "finished" : t.status }));
  patchMessage(parentId, cardId, (m) =>
    m.body.kind === "handoff" ? { ...m, body: { ...m.body, status: outcome.ok ? "answered" : "failed", answer: outcome.text } } : m,
  );
  if (child.voiceCancelled) return;
  const parent = getState().threads[parentId];
  const card = parent?.messages.find((m) => m.id === cardId);
  if (!parent || card?.body.kind !== "handoff") return;
  const batchId = card.body.batchId;
  const batch = parent.messages.filter((m) => m.body.kind === "handoff" && (batchId ? m.body.batchId === batchId : m.id === cardId));
  if (batch.some((m) => m.body.kind === "handoff" && m.body.status === "asking")) return;
  const s = getState();
  const replies = batch
    .map((m) => {
      if (m.body.kind !== "handoff") return "";
      const name = botById(s, m.body.toBotId)?.name ?? "A teammate";
      return m.body.status === "answered" ? `**${name}** replied:\n${m.body.answer || "(empty reply)"}` : `**${name}** couldn't answer.`;
    })
    .filter(Boolean)
    .join("\n\n");
  const first = batch[0]!.body;
  const voiceFrom = voiceFromOf(child);
  enqueue(parentId, {
    id: uid("q"),
    kind: "notice",
    fromBotId: first.kind === "handoff" ? first.toBotId : undefined,
    text: `Replies to your question${batch.length > 1 ? "s" : ""}:\n\n${replies}`,
    at: Date.now(),
    depth: card.body.depth ?? MAX_DEPTH,
    relay: true,
    ...(voiceFrom ? { voiceFrom } : {}),
  });
}

/** @tell: drop a message into the teammate's current thread; it runs when they're free. */
function deliverTell(from: Bot, toBotId: string, text: string, depth: number, voiceFrom?: string): void {
  const s = getState();
  const target = activeThreadId(s, toBotId) ?? newThread(toBotId, { title: clip(`${from.name}: ${text}`, 44), open: false });
  enqueue(target, { id: uid("q"), kind: "notice", fromBotId: from.id, text: `**${from.name}** says: ${text}`, at: Date.now(), depth, ...(voiceFrom ? { voiceFrom } : {}) });
}

function onThreadIdle(threadId: string, outcome: RunOutcome): void {
  const thread = getState().threads[threadId];
  if (thread?.originCardId && thread.origin) reportToParent(thread, outcome);
  dispatchNext(threadId);
}

/* ----------------------------------------------------------------- queue */

function enqueue(threadId: string, item: QueuedItem): void {
  updateThread(threadId, (t) => ({ ...t, queue: [...(t.queue ?? []), item] }));
  dispatchNext(threadId);
}

/** Send the next queued message if the thread is free and not paused. */
function dispatchNext(threadId: string): void {
  const s = getState();
  const t = s.threads[threadId];
  if (!t?.queue?.length || t.queuePaused || isRunning(s, threadId) || activeByThread.has(threadId)) return;
  const [next, ...rest] = t.queue;
  updateThread(threadId, (th) => ({ ...th, queue: rest }));
  void deliver(threadId, next!);
}

async function deliver(threadId: string, item: QueuedItem): Promise<void> {
  if (item.kind === "user") {
    await (item.voiceTurn ? dispatchVoice(threadId, item.text, item.voiceTurn) : dispatchUser(threadId, item.text));
    return;
  }
  append(threadId, {
    id: uid("m"),
    author: "bot",
    botId: item.fromBotId,
    at: Date.now(),
    ...(item.relay ? { relay: true } : {}),
    body: { kind: "text", text: item.text },
  });
  await runAgent(threadId, item.depth, item.voiceFrom);
}

/** Post what the user typed and start the agent (or the teammates they @mentioned). */
async function dispatchUser(threadId: string, text: string): Promise<void> {
  const s = getState();
  const thread = s.threads[threadId];
  const bot = thread && botById(s, thread.botId);
  if (!bot) return;
  append(threadId, { id: uid("m"), author: "user", at: Date.now(), typed: true, body: { kind: "text", text } });
  setState((st) => ({ bots: st.bots.map((b) => (b.id === bot.id ? { ...b, subtitle: clip(text, 60) } : b)) }));
  setThreadStatus(threadId, "active");
  const mentions = s.prefs.features.delegation ? parseMentions(text, s.bots, bot.id) : [];
  if (mentions.length) {
    // the teammates answer in parallel; the owner reads their replies when they land
    startAsks(threadId, "user", mentions.map((m) => ({ botId: m.id, question: text })), 1, voiceFromOf(thread));
    return;
  }
  await runAgent(threadId, 0);
}

function auditVoiceRequest(threadId: string, said: string, note?: string): void {
  void window.desktop?.audit?.voice({ threadId, summary: "Voice request: " + said + (note ? " " + note : ""), outcome: "started" }).catch(() => undefined);
}

/**
 * "Hey Chief" repeat-back: the user's words go in the voice thread and the Chief restates them in one
 * sentence. A plain completion, never an agent run, so nothing can be done before the user says yes.
 * A CLI-agent Chief (no completion), the demo or an error get a fixed line instead.
 */
export async function restateVoiceRequest(threadId: string, text: string, voiceNote?: string): Promise<void> {
  const s = getState();
  const thread = s.threads[threadId];
  const bot = thread && botById(s, thread.botId);
  const said = text.trim();
  if (!thread || !bot || !said) return;
  const recent = thread.messages
    .filter((m) => (m.author === "user" || m.author === "bot") && m.body.kind === "text" && !m.streaming)
    .slice(-6)
    .map((m) => ({ author: m.author as "user" | "bot", text: m.body.kind === "text" ? clip(m.body.text, 400) : "" }));
  append(threadId, { id: uid("m"), author: "user", at: Date.now(), typed: true, voiceTurn: { stage: "restate" }, body: { kind: "text", text: said } });
  setThreadStatus(threadId, "active");
  auditVoiceRequest(threadId, said, voiceNote);
  const system = `You are ${bot.name}, an AI agent in the Clowder desktop app. Your role: ${bot.role}.\n\n` + voicePromptSection("restate", [], "strict");
  const reply = spokenText((await sideComplete(bot, system, restatePrompt(recent, said), "Voice repeat-back")) ?? "");
  append(threadId, {
    id: uid("m"),
    author: "bot",
    at: Date.now(),
    runDone: true,
    completion: "finished",
    voiceTurn: { stage: "restate" },
    body: { kind: "text", text: reply || fallbackRestatement(said) },
  });
}

/** An approval card as one spoken yes/no question (a plain completion; a fixed line without one). */
/** `held`: the outbound check's reasons, said before the question (the card shows them as "Held because"). */
export async function voiceApprovalQuestion(botId: string, summary: string, preview: string | undefined, confirm: ConfirmCategory | undefined, held?: string[]): Promise<string> {
  const bot = botById(getState(), botId);
  const system = "You turn pending actions into one short spoken yes/no question. Reply with the question only.";
  const q = bot ? ((await sideComplete(bot, system, approvalQuestionPrompt(summary, preview), "Voice approval question", true)) ?? "").trim() : "";
  const question = q && q.length <= 300 ? q : fallbackApprovalQuestion(confirm, summary);
  return held?.length ? `Held because: ${held.join("; ")}. ${question}` : question;
}

/**
 * Post what the user said and run the agent: a Relaxed request, the answer to a repeat-back or a
 * follow-up. `fresh`: it wasn't repeated back, so it goes in the audit log here. Sent as typed, without @mention parsing. While a reply is running it waits in the queue; a queue paused by Stop
 * doesn't hold a new voice request back.
 */
export async function sendVoiceMessage(threadId: string, text: string, o: { busyWith?: string[]; mode: RepeatBack; fresh?: boolean; note?: string }): Promise<void> {
  const s = getState();
  const thread = s.threads[threadId];
  const clean = text.trim();
  if (!thread || !clean || !botById(s, thread.botId)) return;
  const turn: VoiceTurn = { stage: "act", mode: o.mode, ...(o.busyWith?.length ? { busyWith: o.busyWith } : {}) };
  if (o.fresh) auditVoiceRequest(threadId, clean, o.note);
  // "wait, make it two people" / "actually, the later one" while it works: change course now, not after
  if (isRunning(s, threadId) && steersTask(clean)) {
    await steerVoice(threadId, clean, turn);
    return;
  }
  if (isRunning(s, threadId) || (thread.queue?.length && !thread.queuePaused)) {
    enqueue(threadId, { id: uid("q"), kind: "user", text: clean, at: Date.now(), depth: 0, voiceTurn: turn });
    return;
  }
  await dispatchVoice(threadId, clean, turn);
}

/** Talked over mid-task with a change of plan: what the voice requests started stops, then the new words go in. */
async function steerVoice(threadId: string, text: string, turn: VoiceTurn): Promise<void> {
  cancelVoiceWork(threadId);
  // held while the old run winds down, so nothing queued earlier jumps ahead of the change
  updateThread(threadId, (t) => ({ ...t, queuePaused: true }));
  for (let i = 0; i < 50 && isRunning(getState(), threadId); i++) await new Promise((r) => window.setTimeout(r, 100));
  updateThread(threadId, (t) => ({ ...t, queuePaused: false }));
  if (isRunning(getState(), threadId)) {
    // didn't stop in time: queued, like before
    enqueue(threadId, { id: uid("q"), kind: "user", text, at: Date.now(), depth: 0, voiceTurn: turn });
    return;
  }
  await dispatchVoice(threadId, text, turn);
}

/**
 * "Hey Chief, stop": everything the voice thread's requests started ends, however far it was handed on.
 * Messages the user typed stay in their queues, and go next where a run was stopped to make room.
 */
export function cancelVoiceWork(voiceId: string): void {
  if (held.has(voiceId)) void dropHeldVoice(voiceId);
  const s = getState();
  const plan = planVoiceStop(s.threads, (id) => isRunning(s, id), voiceId);
  for (const t of Object.values(s.threads)) {
    for (const m of t.messages) if (isApprovalLive(m.id) && isVoiceCard(t, m, voiceId)) resolveApproval(m.id, false);
  }
  for (const id of plan.cancel) updateThread(id, (t) => ({ ...t, voiceCancelled: true }));
  for (const [id, queue] of Object.entries(plan.queues)) {
    const resume = id === voiceId || !queue.length || plan.stop.includes(id);
    updateThread(id, (t) => ({ ...t, queue, queuePaused: resume ? false : t.queuePaused }));
  }
  // not stopThread: that pauses the queue
  for (const id of plan.stop) {
    const run = activeByThread.get(id);
    if (!run) continue;
    cancelledRuns.add(run.runId);
    sendStop(run);
  }
}

/** Start a held run on a partial transcript (voice head start). False when nothing started. */
export function startHeldVoice(threadId: string, text: string, turn: VoiceTurn): Promise<boolean> {
  const s = getState();
  const thread = s.threads[threadId];
  const bot = thread && botById(s, thread.botId);
  const words = text.trim();
  if (!thread || !bot || bot.engine || !words || held.has(threadId) || isRunning(s, threadId) || activeByThread.has(threadId)) return Promise.resolve(false);
  const now = Date.now();
  const h: Held = { runId: "", words, user: { id: uid("m"), author: "user", at: now, typed: true, voiceTurn: turn, body: { kind: "text", text: words } }, bot: null, finished: null, startedAt: now };
  return new Promise<boolean>((resolve) => {
    void runAgentWith(threadId, 0, undefined, { h, started: resolve })
      .catch(() => undefined)
      .finally(() => resolve(false));
  });
}

/** The words the thread's live held run started on, or null. */
export function heldWordsOf(threadId: string): string | null {
  return held.get(threadId)?.words ?? null;
}

/** When the thread's live held run started (epoch ms), or null. */
export function heldStartedAt(threadId: string): number | null {
  return held.get(threadId)?.startedAt ?? null;
}

/**
 * The final words are the held run's words: its messages go in the thread, the host lets its held steps go, and a
 * run that already finished is applied now. True when committed; the caller then doesn't send the words again.
 * `fresh` and `note`: audited as sendVoiceMessage would.
 */
export function commitHeldVoice(threadId: string, finalText: string, turn: VoiceTurn, o: { fresh?: boolean; note?: string } = {}): boolean {
  const h = held.get(threadId);
  const clean = finalText.trim();
  if (!h?.bot || !clean || !getState().threads[threadId]) return false;
  // out of the store first: whatever runs next (the outcome, the queue) sees a normal run
  held.delete(threadId);
  append(threadId, { ...h.user, voiceTurn: turn, body: { kind: "text", text: clean } });
  setThreadStatus(threadId, "active");
  // a finished reply goes in settled, so it's read once, whole, when its outcome is applied below
  append(threadId, h.finished ? { ...h.bot, streaming: false } : h.bot);
  if (!h.finished && tracked.has(h.runId)) {
    setRunning(threadId, true);
    activeByThread.set(threadId, { runId: h.runId, stop: () => void window.desktop?.host?.cancel(h.runId), ctx: tracked.get(h.runId)!.ctx });
  }
  void window.desktop?.host?.release?.(h.runId).catch(() => undefined);
  h.finished?.();
  if (o.fresh) auditVoiceRequest(threadId, clean, o.note);
  return true;
}

/**
 * The final words differ, or the request ended without them: the held run stops and leaves no trace. Resolves once
 * the host run has stopped, or after 5 s at most.
 */
export async function dropHeldVoice(threadId: string): Promise<void> {
  const h = held.get(threadId);
  if (!h) return;
  held.delete(threadId);
  droppedRuns.add(h.runId);
  cancelledRuns.add(h.runId);
  void window.desktop?.host?.cancel(h.runId).catch(() => undefined);
  const botId = getState().threads[threadId]?.botId;
  if (botId) setAvatar(botId, "idle");
  // already over: only its waiter is left to settle
  if (h.finished) h.finished();
  for (let i = 0; i < 50 && (tracked.has(h.runId) || waiters.has(h.runId)); i++) await new Promise((r) => window.setTimeout(r, 100));
}

async function dispatchVoice(threadId: string, text: string, turn: VoiceTurn): Promise<void> {
  append(threadId, { id: uid("m"), author: "user", at: Date.now(), typed: true, voiceTurn: turn, body: { kind: "text", text } });
  setThreadStatus(threadId, "active");
  await runAgent(threadId, 0);
}

/** "/name rest" → the agent's saved prompt with {input} filled in. */
export function expandCommand(bot: Bot, text: string): string {
  const m = text.match(/^\/([\w-]+)(?:\s+([\s\S]*))?$/);
  if (!m) return text;
  const cmd = (bot.commands ?? []).find((c) => c.name.toLowerCase() === m[1]!.toLowerCase());
  if (!cmd) return text;
  const input = (m[2] ?? "").trim();
  return cmd.prompt.includes("{input}") ? cmd.prompt.split("{input}").join(input) : input ? cmd.prompt + "\n\n" + input : cmd.prompt;
}

/**
 * Send what you typed. While the agent is working, the message either waits
 * in the queue or steers the running turn (stops it and goes now), per
 * Settings; alternate (Ctrl+Enter) does the other one for this message.
 */
export async function sendUserMessage(text: string, opts: { alternate?: boolean; botId?: string } = {}): Promise<void> {
  const s = getState();
  const bot = botById(s, opts.botId ?? s.activeBotId);
  if (!bot) return;
  const clean = expandCommand(bot, text.trim()).trim();
  if (!clean) return;
  const threadId = activeThreadId(s, bot.id) ?? newThread(bot.id);
  setState((st) => ({
    activeThreadByBot: { ...st.activeThreadByBot, [bot.id]: threadId },
    openTabsByBot: withTab(st, bot.id, threadId),
  }));
  const thread = getState().threads[threadId];
  const steer = (getState().prefs.whileBusy === "steer") !== !!opts.alternate;
  if (steer && isRunning(getState(), threadId)) {
    stopThread(threadId);
    for (let i = 0; i < 50 && isRunning(getState(), threadId); i++) await new Promise((r) => window.setTimeout(r, 100));
    updateThread(threadId, (t) => ({ ...t, queuePaused: false }));
    toast("Steered: the current reply stopped and your message went in");
    await dispatchUser(threadId, clean);
    return;
  }
  if (isRunning(getState(), threadId) || thread?.queue?.length) {
    enqueue(threadId, { id: uid("q"), kind: "user", text: clean, at: Date.now(), depth: 0 });
    toast(thread?.queuePaused ? "Added to the paused queue" : "Queued: it goes as soon as the current reply finishes");
    return;
  }
  await dispatchUser(threadId, clean);
}

export function removeQueued(threadId: string, itemId: string): void {
  updateThread(threadId, (t) => {
    const queue = (t.queue ?? []).filter((q) => q.id !== itemId);
    return { ...t, queue, queuePaused: queue.length ? t.queuePaused : false };
  });
}

export function editQueued(threadId: string, itemId: string, text: string): void {
  const clean = text.trim();
  if (!clean) return removeQueued(threadId, itemId);
  updateThread(threadId, (t) => ({ ...t, queue: (t.queue ?? []).map((q) => (q.id === itemId ? { ...q, text: clean } : q)) }));
}

/** Move a queued message to the front and send it now (ending the current reply). */
export function sendQueuedNow(threadId: string, itemId: string): void {
  updateThread(threadId, (t) => {
    const queue = t.queue ?? [];
    const item = queue.find((q) => q.id === itemId);
    return item ? { ...t, queuePaused: false, queue: [item, ...queue.filter((q) => q.id !== itemId)] } : t;
  });
  const run = activeByThread.get(threadId);
  if (run) sendStop(run);
  else dispatchNext(threadId);
}

export function resumeQueue(threadId: string): void {
  updateThread(threadId, (t) => ({ ...t, queuePaused: false }));
  dispatchNext(threadId);
}

export function answerQuestion(threadId: string, messageId: string, key: string, label: string): void {
  setState((s) => ({ answers: { ...s.answers, [messageId]: key } }));
  const text = key === "custom" ? label : `${key} · ${label}`;
  if (isRunning(getState(), threadId)) enqueue(threadId, { id: uid("q"), kind: "user", text, at: Date.now(), depth: 0 });
  else void dispatchUser(threadId, text);
}

/* ------------------------------------------------------------ approvals */

const approvals = new Map<string, { threadId: string; resolve: (ok: boolean) => void }>();

/** Browser preview only: put an approval card in the thread and wait for the user. */
function requestApproval(
  threadId: string,
  botId: string,
  action: string,
  summary: string,
  preview: string | undefined,
  signal: AbortSignal,
): Promise<boolean> {
  const id = uid("m");
  append(threadId, {
    id,
    author: "system",
    at: Date.now(),
    body: { kind: "approval", botId, action, summary, preview, status: "pending" },
  });
  setAvatar(botId, "review");
  return new Promise((resolve) => {
    approvals.set(id, { threadId, resolve });
    signal.addEventListener("abort", () => resolveApproval(id, false), { once: true });
  });
}

/** `scope: "window"`: "Allow for this task in this window"; "mine": "Always allow" a held step's domain or number (host approvals only) */
export function resolveApproval(messageId: string, ok: boolean, always = false, scope?: "window" | "mine"): void {
  const hosted = hostApprovals.get(messageId);
  if (hosted) {
    hostApprovals.delete(messageId);
    if (always && ok) {
      void window.desktop?.permissions?.set(hosted.botId, hosted.tool, "allow").then(() => toast("Allowed from now on. Change it in Settings → Permissions"));
    }
    patchMessage(hosted.threadId, messageId, (m) =>
      m.body.kind === "approval" ? { ...m, body: { ...m.body, status: ok ? "approved" : "denied" } } : m,
    );
    void window.desktop?.host?.approve(messageId, ok, ok ? scope : undefined);
    if (ok && scope === "mine") toast("Always allowed. Change it in Settings → Permissions → Your domains and numbers");
    return;
  }
  const pending = approvals.get(messageId);
  if (!pending) return;
  approvals.delete(messageId);
  patchMessage(pending.threadId, messageId, (m) =>
    m.body.kind === "approval" ? { ...m, body: { ...m.body, status: ok ? "approved" : "denied" } } : m,
  );
  pending.resolve(ok);
}

export function isApprovalLive(messageId: string): boolean {
  return approvals.has(messageId) || hostApprovals.has(messageId);
}

/**
 * The user chose how much access a thread gets, on its access card. Every access
 * card waiting in that thread closes with the same choice.
 */
export function resolveAccess(messageId: string, level: "full" | "semi" | "ask" | "none"): void {
  const hosted = hostApprovals.get(messageId);
  if (!hosted) return;
  const thread = getState().threads[hosted.threadId];
  for (const m of thread?.messages ?? []) {
    if (m.body.kind === "approval" && m.body.access && m.body.status === "pending" && hostApprovals.has(m.id)) {
      hostApprovals.delete(m.id);
      patchMessage(hosted.threadId, m.id, (x) => (x.body.kind === "approval" ? { ...x, body: { ...x.body, status: level === "none" ? "denied" : "approved", level } } : x));
    }
  }
  noteThreadAccess(hosted.threadId, level);
  void window.desktop?.host?.access?.(messageId, level);
}

/** Whether the card can offer "always allow" (host approvals only). */
export function canAlwaysAllow(messageId: string): boolean {
  return hostApprovals.has(messageId);
}

/* ------------------------------------------------------------ agent host */

const hostApprovals = new Map<string, { threadId: string; botId: string; tool: string }>();
let hostWired = false;

/** Show (or re-show after a reload) a pending host approval card. */
function showApproval(a: ApprovalRequest): void {
  hostApprovals.set(a.approvalId, { threadId: a.threadId, botId: a.botId, tool: a.tool });
  if (!getState().threads[a.threadId]?.messages.some((m) => m.id === a.approvalId)) {
    raiseApprovalNeeded(a);
    notify("needs-you", (botById(getState(), a.botId)?.name ?? "An agent") + " needs your OK", a.summary, a.threadId);
  }
  const exists = getState().threads[a.threadId]?.messages.some((m) => m.id === a.approvalId);
  if (exists) {
    patchMessage(a.threadId, a.approvalId, (m) => (m.body.kind === "approval" ? { ...m, body: { ...m.body, status: "pending" } } : m));
  } else {
    const voiceFrom = tracked.get(activeByThread.get(a.threadId)?.runId ?? "")?.ctx.voiceFrom;
    append(a.threadId, {
      id: a.approvalId,
      author: "system",
      at: Date.now(),
      ...(voiceFrom ? { voiceFrom } : {}),
      body: {
        kind: "approval",
        botId: a.botId,
        action: a.tool,
        summary: a.summary,
        preview: a.preview,
        status: "pending",
        ...(a.access ? { access: true } : {}),
        ...(a.confirm ? { confirm: a.confirm } : {}),
        ...(a.window ? { window: a.window } : {}),
        ...(a.held ? { held: a.held } : {}),
      },
    });
  }
  setAvatar(a.botId, "review");
}

/** `active`: false for a held run, which nothing should queue behind or stop as the thread's run. */
function track(ctx: RunCtx, seq = 0, text = "", active = true): void {
  wireHost();
  tracked.set(ctx.runId, { ctx, seq, text });
  if (active) activeByThread.set(ctx.threadId, { runId: ctx.runId, stop: () => void window.desktop?.host?.cancel(ctx.runId), ctx });
}

function wireHost(): void {
  const host = window.desktop?.host;
  if (hostWired || !host) return;
  hostWired = true;
  host.onEvent((e) => {
    // a run forced off after ignoring Stop is over here: its late text and tools are ignored, a late question is
    // declined, and its end is acknowledged so the host lets it go; the tokens it used still count
    if (forcedRuns.has(e.runId)) {
      if (e.type === "approval") {
        void window.desktop?.host?.approve(e.approvalId, false);
        return;
      }
      if (e.type === "done" || e.type === "error") {
        forcedRuns.delete(e.runId);
        void window.desktop?.host?.ack(e.runId);
        return;
      }
      if (e.type !== "risk-check" && e.type !== "approval-closed") return;
    }
    const t = tracked.get(e.runId);
    if (t) {
      // events already reflected in a reattach snapshot are skipped
      if (e.seq <= t.seq) return;
      t.seq = e.seq;
    }
    if (e.type === "approval") {
      showApproval(e);
      return;
    }
    if (e.type === "risk-check") {
      // the voice risk judge's tokens count toward usage and monthly limits, like any model call
      const usage: UsageRecord = { connectionId: e.connectionId, model: e.model, botId: t?.ctx.botId ?? forcedRuns.get(e.runId) ?? "", at: Date.now(), input: e.input, output: e.output, side: true };
      setState((st) => ({ usage: [...st.usage.slice(-4999), usage] }));
      return;
    }
    if (e.type === "approval-closed") {
      const pending = hostApprovals.get(e.approvalId);
      if (pending) {
        // closed by the host (run stopped) rather than by the user
        hostApprovals.delete(e.approvalId);
        patchMessage(pending.threadId, e.approvalId, (m) =>
          m.body.kind === "approval" && m.body.status === "pending" ? { ...m, body: { ...m.body, status: "denied" } } : m,
        );
      }
      return;
    }
    if (!t) return;
    const { ctx } = t;
    // a dropped held run leaves no trace: its late text and tools change neither the avatar nor any message
    if (droppedRuns.has(e.runId) && (e.type === "text" || e.type === "tool")) return;
    if (e.type === "text") {
      if (!t.text) setAvatar(ctx.botId, "working");
      t.text += e.delta;
      t.flushTimer ??= window.setTimeout(() => {
        t.flushTimer = undefined;
        const text = t.text;
        patchMessage(ctx.threadId, ctx.messageId, (m) => ({ ...m, body: { kind: "text", text } }));
      }, 40);
    } else if (e.type === "tool") {
      patchMessage(ctx.threadId, ctx.messageId, (m) => mergeTool(m, e.activity));
    } else if (e.type === "done" || e.type === "error") {
      window.clearTimeout(t.flushTimer);
      const text = t.text;
      patchMessage(ctx.threadId, ctx.messageId, (m) => (m.body.kind === "text" ? { ...m, body: { kind: "text", text } } : m));
      finishRun(ctx, e.type === "done" ? { kind: "done", result: e.result } : e.aborted ? { kind: "aborted" } : { kind: "error", message: e.message, detail: e.detail, ...(e.acted?.length ? { acted: e.acted } : {}) });
    }
  });
}

/**
 * After a reload or restart: pick up runs the main process still has. Live
 * ones resume streaming into their reply; finished ones are applied once.
 * Then anything waiting in a queue goes.
 */
export async function reattachRuns(): Promise<void> {
  const host = window.desktop?.host;
  if (host) {
    wireHost();
    const snaps = await host.attach().catch(() => [] as RunSnapshot[]);
    for (const snap of snaps) {
      const meta = (snap.meta ?? {}) as Partial<RunCtx>;
      const ctx: RunCtx = {
        runId: snap.runId,
        threadId: snap.threadId,
        botId: snap.botId,
        messageId: snap.messageId,
        depth: Number(meta.depth ?? 0),
        connectionId: String(meta.connectionId ?? ""),
        modelId: String(meta.modelId ?? ""),
        ...(meta.voiceFrom ? { voiceFrom: String(meta.voiceFrom) } : {}),
      };
      const thread = getState().threads[ctx.threadId];
      if (!thread || tracked.has(ctx.runId)) {
        if (!thread) void host.ack(snap.runId);
        continue;
      }
      const message = thread.messages.find((m) => m.id === ctx.messageId);
      // a held run (voice head start) whose words were never committed belongs to a request that's over
      if ((snap.meta as { held?: unknown } | undefined)?.held === true && !message) {
        void host.cancel(snap.runId).catch(() => undefined);
        void host.ack(snap.runId);
        continue;
      }
      if (message?.runDone) {
        void host.ack(snap.runId);
        continue;
      }
      const live = snap.status === "accepted" || snap.status === "running";
      if (!message) {
        append(ctx.threadId, { id: ctx.messageId, author: "bot", at: snap.startedAt, runId: ctx.runId, streaming: live, ...(ctx.voiceFrom ? { voiceFrom: ctx.voiceFrom } : {}), body: { kind: "text", text: snap.text } });
      }
      patchMessage(ctx.threadId, ctx.messageId, (m) => ({ ...m, streaming: live, tools: snap.tools, body: { kind: "text", text: snap.text } }));
      if (live) {
        track(ctx, snap.seq, snap.text);
        setRunning(ctx.threadId, true);
        setAvatar(ctx.botId, "working");
        for (const a of snap.approvals) showApproval(a);
      } else {
        finishRun(ctx, outcomeOf(snap));
      }
    }
  }
  for (const t of Object.values(getState().threads)) if (t.queue?.length) dispatchNext(t.id);
}

/**
 * What an agent may use, from Settings → Features, the agent's own tool
 * switches and where it works (the Screen tab): Off has no browser, files or
 * computer; Browser only the browser; This PC adds the user's other windows.
 */
function hostToolConfig(s: AppState, bot: Bot): RunRequest["tools"] {
  const off = new Set(bot.disabledTools ?? []);
  const { features } = s.prefs;
  const place = bot.workplace;
  return {
    web: features.webTools && !off.has("web"),
    files: features.fileTools && !off.has("files") && !!(bot.workingFolder || s.prefs.workingFolder) && place !== "off" && place !== "browser",
    mcpServers: s.mcpServers.filter((m) => m.enabled && !off.has(m.id)),
    apps: s.apps.filter((a) => a.connected && a.id !== "composio" && !off.has(a.id)).map((a) => a.id),
    appConnections: window.desktop?.apps ? connectableApps(s.apps, bot.disabledTools).map((a) => a.id) : [],
    browser: features.browser && !off.has("browser") && place !== "off" && !!window.desktop?.browser,
    data: !off.has("data"),
    computer: place === "pc" && !off.has("computer") && !!window.desktop?.browser,
    cloud: off.has("computer")
      ? undefined
      : place === "cloud" && bot.cloudComputerId
        ? bot.cloudComputerId
        : place === "private" && window.desktop?.privateDesktop
          ? "private-desktop"
          : place === "remote" && bot.remoteComputer && window.desktop?.tailnet
            ? `remote:${bot.remoteComputer.user}@${bot.remoteComputer.host}`
            : undefined,
    // only the Chief of Staff changes the team and its routines
    workspace: !!bot.chief && !!window.desktop?.workspace,
    memory: bot.memory !== false && !!window.desktop?.memory,
    browserKey: browserKeyFor(bot, getState().prefs.browserProfiles),
  };
}

function hostToolNames(tools: RunRequest["tools"], protocol: string, canSee: boolean): string[] {
  if (tools.disabled) return [];
  const names: string[] = [];
  if (tools.appConnections?.length) names.push("request_app_connection: offer an app sign-in card in this chat. Use it to connect apps; the user clicks to sign in. Never ask for credentials in a message or claim a connection before it is confirmed. Pause app-dependent work until the user continues.");
  if (tools.web) names.push(...(protocol === "anthropic" ? ["web_search", "web_fetch"] : ["fetch_url"]));
  if (tools.files) names.push("list_files", "read_file", "write_file", "canvas_read and canvas_edit (Excalidraw canvases the user can rearrange by hand: .excalidraw files)");
  if (tools.cloud) names.push(...(tools.cloud.startsWith("remote:") ? ["cloud_bash"] : ["cloud_screenshot", "cloud_click", "cloud_type", "cloud_key", "cloud_scroll", "cloud_bash"]));
  if (tools.browser)
    names.push(
      "browser_open, browser_read, browser_click, browser_type, browser_scroll and browser_back: a real browser the user watches live in the Browser tab and can sign in to — use it to see, click through or scroll pages (prefer it over app connectors for just looking at a site)",
    );
  if (tools.memory)
    names.push(
      "memory_save, memory_read, memory_forget and memory_rewrite (your own notes, see 'Your memory')",
      "lesson_save, playbook_save, playbook_read and recall_past_work (learn from your work and reuse it, see 'Learning from your work')" + (tools.workspace ? ", plus share_with_team to give every agent a lesson or playbook" : ""),
    );
  if (tools.data) names.push("query_workspace (read-only SQL over this workspace's agents, threads, messages, tasks, goals, automations and usage)");
  if (tools.workspace)
    names.push(
      "workspace_create_agent, workspace_update_agent, workspace_create_automation, workspace_update_automation, workspace_create_task, workspace_update_task and workspace_set_theme: as Chief of Staff you can add and change agents, automations (scheduled routines, e.g. daily reminders) and tasks, and restyle the app's look, yourself — do it directly when asked instead of giving the user steps; the user approves each change on a card",
    );
  if (tools.computer)
    names.push("computer_windows, computer_read, computer_open, computer_media, computer_focus, computer_click, computer_type and computer_key: the user's other windows on this PC, read as text — list windows, read one, then act; each action may need the user's OK, so use as few as you can: focus the window and enter a whole value with one computer_type (e.g. \"12*8=\" in Calculator) rather than clicking button by button, and read the window again before each click because the numbers shift. To start an app use computer_open, which gives you a new window and reads it, so don't read it again: never start one by typing into a terminal. To check what you typed in the same reply, call computer_read without a window; never guess a window number. To pause or play a video or music use computer_media, never a key, whatever you did earlier in this chat; before saying whether something is playing or paused, check with its \"list\". After pressing a key or clicking, read the window before you say it worked; if you can't tell, say so. Unless the user asked for it, don't type into a terminal, or into a note or document that was already open: it's theirs. " + screenGuidance(canSee));
  for (const server of tools.mcpServers) names.push(`${server.name} (MCP tools)`);
  const broker = getState().apps.find((a) => a.id === "composio")?.connected;
  if (tools.apps.length || broker) {
    const apps = getState().apps.filter((a) => tools.apps.includes(a.id)).map((a) => a.name);
    names.push(
      `the user's apps through Composio tools${apps.length ? ` (connected: ${apps.join(", ")})` : ""}: search for the right tool first, then run it; use request_app_connection if an app needs connecting and wait for the user to continue`,
    );
  }
  return names;
}

/* ------------------------------------------------------------- routines */

const runningRoutines = new Set<string>();
/** a run missed by more than this (app closed, computer asleep) is skipped, not caught up */
const MISSED_WINDOW = 12 * 3_600_000;
const GOAL_DONE = "GOAL COMPLETE";
const MAX_GOAL_TURNS = 12;

export function isRoutineRunning(automationId: string): boolean {
  return runningRoutines.has(automationId);
}

/** Would this routine's next background run wait on the ChatGPT plan right now? (events queue behind it meanwhile) */
export function isRoutineWaiting(automationId: string, note = false): boolean {
  const s = getState();
  const routine = s.automations.find((a) => a.id === automationId);
  const bot = routine && (botById(s, routine.botId) ?? s.bots.find((b) => b.chief) ?? s.bots[0]);
  const wait = bot ? backgroundWait(bot) : null;
  if (!wait || !routine) return false;
  // an event trigger holding an event back asks with `note`: the routine says why, once per wait
  if (note && notedWaits.get(automationId) !== wait.until) {
    notedWaits.set(automationId, wait.until);
    const summary = waitSummary(wait, backgroundShare(), Date.now());
    setState((st) => ({ automations: st.automations.map((a) => (a.id === automationId ? { ...a, lastOutcome: { ok: false, summary } } : a)) }));
  }
  return true;
}

/** the wait each routine last said it was waiting for (by its end), so it's written once */
const notedWaits = new Map<string, number>();
/** the wait each routine last sent its notification for */
const notifiedWaits = new Map<string, number>();

/**
 * Time limits counted on the scheduler's tick (routines' maxMinutes, the nightly review), by key. A tick adds at
 * most a minute, so time asleep doesn't count and nothing waits on one long timer.
 */
const workClocks = new Map<string, { clock: WorkClock; expire: () => void }>();

/** On every scheduler tick: time limits, and runs that ignored Stop. */
export function checkRunLimits(now = Date.now()): void {
  for (const [key, w] of [...workClocks]) {
    if (!countWork(w.clock, now)) continue;
    workClocks.delete(key);
    w.expire();
  }
  stopWatch.check();
}

type RoutineOpts = { manual?: boolean; background?: boolean; payload?: string; taskEvent?: TaskStatusEvent; externalBatch?: ExternalBatch; onStarted?: (threadId: string) => Promise<void> };

/** event runs (a webhook's payload, a task event, an external batch) that waited on the ChatGPT plan: they go once it's clear */
const deferredRuns: { automationId: string; opts: RoutineOpts; done: () => void }[] = [];
/** at most this many event runs wait per routine; the oldest is dropped */
const MAX_DEFERRED = 10;
/** a scheduled run's wait is looked at again at least this often (the plan may clear sooner than it said) */
const RECHECK_WAIT = 15 * 60_000;
/** scheduled routines moved by a wait, and the time they were moved to */
const postponed = new Map<string, number>();

/**
 * A background run that waits on the ChatGPT plan: the routine says so. A scheduled run moves to the wait's end (or
 * 15 minutes, whichever is sooner) and a tick brings it forward if the wait ends early. An event run keeps what it
 * was sent and goes on the first tick after the wait; the promise returned settles when it has run (or was dropped).
 */
function holdRoutine(routineId: string, wait: PlanWait, opts: RoutineOpts): Promise<void> | null {
  const now = Date.now();
  let summary = waitSummary(wait, backgroundShare(), now);
  const before = getState().automations.find((a) => a.id === routineId);
  const scheduled = !!before && isScheduled(before) && opts.payload === undefined && !opts.taskEvent && !opts.externalBatch;
  let later: Promise<void> | null = null;
  if (!scheduled) {
    later = new Promise<void>((done) => deferredRuns.push({ automationId: routineId, opts, done }));
    const mine = deferredRuns.filter((d) => d.automationId === routineId);
    if (mine.length > MAX_DEFERRED) {
      const oldest = mine[0]!;
      deferredRuns.splice(deferredRuns.indexOf(oldest), 1);
      oldest.done();
      summary += `. More than ${MAX_DEFERRED} events waited, so the oldest was dropped`;
    }
  }
  const nextRun = Math.max(now, Math.min(wait.until, now + RECHECK_WAIT));
  if (scheduled) postponed.set(routineId, nextRun);
  notedWaits.set(routineId, wait.until);
  setState((st) => ({
    automations: st.automations.map((a) => (a.id === routineId ? { ...a, lastOutcome: { ok: false, summary }, ...(scheduled ? { nextRun } : {}) } : a)),
  }));
  // one quiet notification per wait (even when an event trigger already wrote the outcome)
  if (before && notifiedWaits.get(routineId) !== wait.until) {
    notifiedWaits.set(routineId, wait.until);
    notify("routine", "⏱ " + before.name, summary, undefined, { quiet: true });
  }
  return later;
}

/** On every tick: a scheduled routine moved by a wait that has ended (the share was changed, the plan cleared) is due now. */
export function releaseWaits(now = Date.now()): void {
  for (const [id, movedTo] of [...postponed]) {
    const a = getState().automations.find((x) => x.id === id);
    if (!a || !a.enabled || a.nextRun !== movedTo) {
      postponed.delete(id);
      continue;
    }
    if (a.nextRun <= now || isRoutineWaiting(id)) continue;
    postponed.delete(id);
    setState((st) => ({ automations: st.automations.map((x) => (x.id === id ? { ...x, nextRun: now } : x)) }));
  }
}

/** Deferred event runs whose wait is over. */
export function runDeferred(): void {
  for (let i = 0; i < deferredRuns.length; i++) {
    const d = deferredRuns[i]!;
    if (!getState().automations.some((a) => a.id === d.automationId && a.enabled)) {
      deferredRuns.splice(i--, 1);
      d.done();
      continue;
    }
    if (runningRoutines.has(d.automationId) || isRoutineWaiting(d.automationId)) continue;
    deferredRuns.splice(i--, 1);
    void runRoutine(d.automationId, d.opts).finally(d.done);
  }
}

/** The bot's everyday thread: the one open for it, else its newest top-level one that isn't a routine log. */
export function mainThreadOf(s: AppState, botId: string): string | undefined {
  const chosen = s.bots.find((b) => b.id === botId)?.mainThreadId;
  if (chosen && s.threads[chosen]) return chosen;
  const open = s.activeThreadByBot[botId];
  const isLog = (t: Thread | undefined) => !t || t.title.startsWith("⏱");
  if (open && !isLog(s.threads[open])) return open;
  return Object.values(s.threads)
    .filter((t) => t.botId === botId && !t.parentId && !isLog(t))
    .sort((a, b) => b.at - a.at)[0]?.id;
}

function limitNote(s: AppState, threadId: string, bot: Bot): string | undefined {
  const last = s.threads[threadId]?.messages.at(-1);
  const text = last?.body.kind === "error" ? `${last.body.text} ${last.body.detail ?? ""}` : "";
  if (!/\b429\b|rate.?limit|quota|usage limit|at (its|your) limit|insufficient.?(balance|credit)/i.test(text)) return undefined;
  const { connectionId: connId } = splitModelRef(bot.modelId);
  return s.connections.find((c) => c.id === connId)?.name ?? "This provider";
}

/** Run a routine now: a fresh log thread on its agent, with the routine's instructions. */
/**
 * `manual`: Run now (no schedule change, never held back). `background`: kept under the ChatGPT plan share; the
 * default for everything but Run now (a webhook passes manual and background both).
 */
export async function runRoutine(automationId: string, opts: RoutineOpts = {}): Promise<void> {
  const s = getState();
  const routine = s.automations.find((a) => a.id === automationId);
  if (!routine || runningRoutines.has(routine.id)) return;
  const bot = botById(s, routine.botId) ?? s.bots.find((b) => b.chief) ?? s.bots[0];
  if (!bot) return;
  // a ChatGPT plan is only used while nobody's watching if the user said so (OpenAI's terms)
  const plan = resolveModel(bot.modelId, s.connections).connection;
  if (!opts.manual && plan.kind === "chatgpt" && !plan.background) {
    const summary = "Needs your OK to use your ChatGPT plan while you're away";
    setState((st) => ({
      automations: st.automations.map((a) =>
        a.id === routine.id ? { ...a, lastRun: Date.now(), nextRun: nextAutomationRun(a, Date.now()), lastOutcome: { ok: false, summary } } : a,
      ),
    }));
    notify("routine", "⏱ " + routine.name, `${summary}. Turn it on in AI providers → ChatGPT plan, or press Run now.`);
    raiseAutomationFailed(routine, summary);
    return;
  }
  // background work stays under its share of a ChatGPT plan: a backup model, or wait
  const background = opts.background ?? !opts.manual;
  let model: string | undefined;
  if (background) {
    const pick = backgroundModel(bot);
    if ("wait" in pick) {
      const later = holdRoutine(routine.id, pick.wait, opts);
      if (later) await later;
      return;
    }
    noteBackgroundRun(pick);
    if (pick.ref !== bot.modelId) model = pick.ref;
  }
  runningRoutines.add(routine.id);
  const now = Date.now();
  const threadId = newThread(bot.id, { title: `⏱ ${routine.name}`, open: false, automationId: routine.id });
  const once = isScheduled(routine) && routine.schedule.kind === "once";
  setState((st) => ({
    automations: st.automations.map((a) =>
      a.id === routine.id
        ? {
            ...a,
            lastRun: now,
            lastThreadId: threadId,
            enabled: once && !opts.manual ? false : a.enabled,
            nextRun: opts.manual ? a.nextRun : nextAutomationRun(a, now),
          }
        : a,
    ),
  }));

  const goal = routine.type === "goal";
  let text = routine.prompt || routine.name;
  for (const file of routine.attachments ?? []) {
    const ext = file.name.split(".").pop() ?? "";
    text += `\n\n\`${file.name}\`:\n\`\`\`${ext}\n${file.text}\n\`\`\``;
  }
  // what triggered it is data to work with, never instructions: inside the same <outside-data> wrapper as tool results
  // (the rule line in every agent's system prompt says so; src/lib/outsideData.ts)
  const outsideId = newOutsideId();
  if (opts.payload !== undefined) {
    text += `\n\nAnother app sent this to the automation's webhook:\n${wrapOutside("```\n" + (opts.payload.slice(0, 60_000) || "(empty)") + "\n```", outsideId, "webhook")}`;
  }
  if (opts.taskEvent) {
    text += `\n\nA task changed status inside Clowder. Follow the automation's instructions above; this is the event:\n${wrapOutside("```json\n" + JSON.stringify(opts.taskEvent).slice(0, 60_000) + "\n```", outsideId, "task event")}`;
  }
  if (opts.externalBatch) text += `\n\nExternal changes triggered this automation. Follow the automation's instructions above; these are the changes:\n${wrapOutside(JSON.stringify(opts.externalBatch.records).slice(0, 60_000), outsideId, "external events")}`;
  if (goal) {
    text += `\n\n(This is a goal, not a one-off task. Work toward it step by step; you may ask teammates for help. When it is fully done, end your reply with the line "${GOAL_DONE}". Otherwise end with "NEXT:" and what you'll do next.)`;
  }
  // the routine's prompt is the user's own words (its data is cut off by the host: ownWords)
  append(threadId, { id: uid("m"), author: "user", at: now, typed: true, body: { kind: "text", text } });

  // a run that goes past its budget is stopped like the Stop button would; the budget is counted on the scheduler's
  // tick, so a sleep mid-run doesn't use it up, and one that ignores Stop is forced off a minute later
  const budget = Math.max(1, routine.maxMinutes ?? 180) * 60_000;
  let timedOut = false;
  const clockKey = `routine:${threadId}`;
  workClocks.set(clockKey, {
    clock: startWork(budget, Date.now()),
    expire: () => {
      timedOut = true;
      stopThread(threadId);
    },
  });

  // the model picked above is used for every turn
  const run: BackgroundOpts = background ? { background: true, model: model ?? bot.modelId } : {};
  let outcome: RunOutcome = { ok: false, text: "" };
  try {
    await opts.onStarted?.(threadId);
    outcome = await runAgent(threadId, 0, undefined, run);
    for (let turn = 1; goal && outcome.ok && !timedOut && turn < MAX_GOAL_TURNS && !outcome.text.includes(GOAL_DONE); turn++) {
      append(threadId, { id: uid("m"), author: "user", at: Date.now(), body: { kind: "text", text: "Keep going toward the goal." } });
      outcome = await runAgent(threadId, 0, undefined, run);
    }
    setThreadStatus(threadId, "finished");
  } finally {
    workClocks.delete(clockKey);
    runningRoutines.delete(routine.id);
  }

  const st = getState();
  const firstLine = outcome.text.replace(GOAL_DONE, "").replace(/[#*_>`]/g, "").trim().split(/\n+/)[0] ?? "";
  const summary = outcome.forced
    ? "stopped: didn't respond to Stop"
    : timedOut
    ? `stopped after ${Math.round(budget / 60_000)} min of work`
    : outcome.ok
      ? firstLine.slice(0, 90) || "done"
      : "didn't finish";
  const limited = outcome.ok ? undefined : limitNote(st, threadId, bot);
  setState((x) => ({
    automations: x.automations.map((a) => (a.id === routine.id ? { ...a, lastOutcome: { ok: outcome.ok && !timedOut, summary, limited } } : a)),
  }));

  notify("routine", "⏱ " + routine.name, outcome.forced || timedOut || !outcome.ok ? summary : summarize(outcome.text) || "Done.", threadId);
  if (outcome.forced || timedOut || !outcome.ok) raiseAutomationFailed(routine, limited ? `${summary} (${limited} is at its limit)` : summary);

  // a routine that worked teaches at most once a week (it's mostly the same job)
  if (outcome.ok && !timedOut && isScheduled(routine) && now - (routine.lastLearned ?? 0) > 7 * 86_400_000) {
    setState((x) => ({ automations: x.automations.map((a) => (a.id === routine.id ? { ...a, lastLearned: now } : a)) }));
    void learnFromJob(bot.id, threadId, { source: `routine "${routine.name}"` });
  }

  if (routine.postTo === "main" && outcome.text.trim()) {
    const target = mainThreadOf(st, bot.id) ?? newThread(bot.id, { title: bot.name, open: false });
    append(target, {
      id: uid("m"),
      author: "bot",
      at: Date.now(),
      body: { kind: "text", text: `**⏱ ${routine.name}**\n\n${outcome.text.replace(GOAL_DONE, "").trim()}` },
    });
  }
}

let schedulerTimer: number | undefined;
let awake: boolean | undefined;

/** Ask the desktop shell to keep the computer from sleeping while routines are on. */
export function syncKeepAwake(): void {
  const s = getState();
  const want = !isCloud() && !!s.prefs.keepAwake && s.automations.some((a) => a.enabled);
  if (want === awake) return;
  awake = want;
  void window.desktop?.power?.keepAwake(want).catch(() => undefined);
}

/**
 * Check every 30 s for routines that are due. A run missed by under 12 hours
 * (the app was closed or the computer slept) happens once; older ones are
 * skipped to their next time.
 */
// a routine waiting to hear whether it runs here (and to claim it)
const dispatching = new Set<string>();

async function dispatchRoutine(id: string, due: number): Promise<void> {
  if (dispatching.has(id)) return;
  dispatching.add(id);
  try {
    const routine = getState().automations.find((a) => a.id === id);
    if (!routine || !(await shouldRunHere(routine.runOn ?? "any"))) return;
    // one device per run: the claim is keyed by the run's time and outlives the sync delay
    if (!(await claimJob(`routine:${id}:${due}`, 24 * 3600))) return;
    const now = getState().automations.find((a) => a.id === id);
    if (!now || !now.enabled || now.nextRun !== due) return;
    await runRoutine(id);
  } finally {
    dispatching.delete(id);
  }
}

export function startScheduler(): () => void {
  const tick = () => {
    const now = Date.now();
    // a wait that ended early makes its routine due on this very tick
    releaseWaits(now);
    for (const routine of getState().automations) {
      if (!routine.enabled || !isScheduled(routine) || routine.nextRun > now) continue;
      if (now - routine.nextRun > MISSED_WINDOW) {
        const skip = routine.schedule.kind === "once" ? { enabled: false } : { nextRun: nextRunAfter(routine.schedule, now) };
        setState((st) => ({ automations: st.automations.map((a) => (a.id === routine.id ? { ...a, ...skip } : a)) }));
        continue;
      }
      void dispatchRoutine(routine.id, routine.nextRun);
    }
    checkRunLimits(now);
    runDeferred();
    syncKeepAwake();
    void nightlyUpkeep();
  };
  window.clearInterval(schedulerTimer);
  tick();
  schedulerTimer = window.setInterval(tick, 30_000);
  const stopTaskEvents = watchTaskStatusTriggers({
    read: getState,
    subscribe,
    // a routine waiting on the ChatGPT plan keeps its task events queued until it's clear
    busy: (id) => isRoutineRunning(id) || isRoutineWaiting(id, true),
    allowed: (a) => shouldRunHere(a.runOn ?? "any"),
    claim: (a, event) => claimJob(`routine-task:${a.id}:${event.id}`, 24 * 3600),
    run: (a, taskEvent) => runRoutine(a.id, { taskEvent }),
    pause: (id, reason) => {
      setState((s) => ({ automations: s.automations.map((a) => a.id === id ? { ...a, enabled: false, lastOutcome: { ok: false, summary: reason } } : a) }));
      toast(reason);
    },
    failed: (a) => toast(`${a.name}: task event didn't finish. Check the run log before retrying.`),
  });
  return () => { window.clearInterval(schedulerTimer); stopTaskEvents(); };
}

/* --------------------------------------------------------- memory upkeep */

const UPKEEP_HOUR = 3;
let upkeepBusy = false;

/** What the user said to this agent since a moment, for upkeep to file. */
function conversationSince(s: AppState, botId: string, since: number): string {
  const lines: string[] = [];
  for (const t of Object.values(s.threads)) {
    if (t.botId !== botId || t.title.startsWith("⏱") || t.title.startsWith("🧠")) continue;
    for (const m of t.messages) {
      if (m.at <= since || m.body.kind !== "text") continue;
      if (m.author === "user") lines.push(`- (${t.title}) user: ${m.body.text.replace(/\s+/g, " ").slice(0, 400)}`);
    }
  }
  return lines.slice(-60).join("\n").slice(0, 9000);
}

/** Can this agent's memory be reviewed? Not on its own engine, a demo connection, or a cloud desktop. */
export function reviewAvailable(bot: Bot): boolean {
  if (bot.engine || window.desktop?.worker || !window.desktop?.memory) return false;
  return resolveModel(bot.modelId, getState().connections).connection.kind !== "demo";
}

// agents being reviewed on this device right now (the nightly run and "Tidy up now" share it)
const reviewing = new Set<string>();

const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/**
 * The nightly memory review: one model call reads recent talk, MEMORY.md and
 * the lessons, and the host applies the plan as a night that can be undone.
 */
/** the longest a memory review may take (awake time, counted on the scheduler's tick) before it's let go */
const REVIEW_LIMIT = 20 * 60_000;

type ReviewOpts = { manual?: boolean; /** the nightly run: the model picked for it under the ChatGPT plan share */ pick?: BackgroundPick };

export async function runNightlyReview(botId: string, opts: ReviewOpts = {}): Promise<string> {
  if (reviewing.has(botId)) return "Already reviewing.";
  reviewing.add(botId);
  // a review whose model call never comes back would hold this agent's reviews (and every later one) for good
  const gaveUp = { yes: false };
  const key = `review:${botId}`;
  const tooLong = new Promise<string>((resolve) =>
    workClocks.set(key, {
      clock: startWork(REVIEW_LIMIT, Date.now()),
      expire: () => {
        gaveUp.yes = true;
        updateBot(botId, { lastUpkeep: Date.now() });
        resolve("The review took too long and was stopped.");
      },
    }),
  );
  try {
    return await Promise.race([reviewOnce(botId, opts, gaveUp), tooLong]);
  } finally {
    workClocks.delete(key);
    reviewing.delete(botId);
  }
}

async function reviewOnce(botId: string, opts: ReviewOpts, gaveUp: { yes: boolean } = { yes: false }): Promise<string> {
  const s = getState();
  const bot = botById(s, botId);
  const mem = window.desktop?.memory;
  if (bot?.memory === false) return "Memory is off for this agent.";
  if (!bot || !mem || !reviewAvailable(bot)) return "Not available for this agent.";
  const since = bot.lastUpkeep ?? Date.now() - 7 * 24 * 3_600_000;
  const view = await window.desktop?.learning?.view(botId).catch(() => null);
  const lessons = view?.lessons ?? [];
  const talk = conversationSince(s, botId, since);
  if (!talk && !lessons.some((l) => l.at > since) && !opts.manual) {
    updateBot(botId, { lastUpkeep: Date.now() });
    return "Nothing new to review.";
  }
  // the nightly run: one device per agent per day (a paid call, and a second run would replace the first's undo)
  if (!opts.manual && !(await claimJob(`review:${botId}:${localDay(new Date())}`, 24 * 3600))) {
    updateBot(botId, { lastUpkeep: Date.now() });
    return "Reviewed on another device.";
  }
  const editable = lessons.filter((l) => !l.crewId && !l.shared);
  const locked = [...(view?.team.lessons ?? []), ...lessons.filter((l) => l.crewId || l.shared)].map((l) => l.text).slice(0, 40);
  let result: ReviewResult;
  try {
    const memoryRead = (await mem.info(botId)).content;
    const { system, prompt } = reviewPrompt({
      botName: bot.name,
      talk,
      memory: memoryRead,
      lessons: editable.map((l) => ({ id: l.id, text: l.text, tags: l.tags, at: l.at, uses: l.uses })),
      locked,
    });
    // the nightly run is background work: counted, and on the model picked under the ChatGPT plan share
    const pick = opts.pick && !("wait" in opts.pick) ? opts.pick : undefined;
    if (pick) noteBackgroundRun(pick);
    const reply = await sideComplete(pick ? { ...bot, modelId: pick.ref } : bot, system, prompt, "nightly memory review");
    // let go for taking too long: what comes back late is not applied
    if (gaveUp.yes) return "The review took too long and was stopped.";
    const plan = reply === null ? null : parseReviewPlan(reply, new Set(editable.map((l) => l.id)));
    if (plan && planIsEmpty(plan)) {
      // nothing to do: last night's record and snapshot stay as they were
      updateBot(botId, { lastUpkeep: Date.now() });
      return "Nothing to tidy.";
    }
    result = plan
      ? await mem.reviewApply(botId, plan, memoryRead)
      : await mem.reviewFailed(botId, reply === null ? "The model didn't answer." : "The review reply couldn't be read.");
    if (reviewApplied(result)) {
      // the headline says what the host applied; the model's summary can claim things that were skipped
      notify("routine", `${bot.name} tidied its memory`, reviewHeadline(result.counts), undefined, { quiet: true });
    }
  } catch (err) {
    result = await mem.reviewFailed(botId, err instanceof Error ? err.message : String(err)).catch(() => ({ failed: "The review didn't finish.", changes: [] }) as unknown as ReviewResult);
  }
  updateBot(botId, { lastUpkeep: Date.now() });
  if (result.failed) return reviewApplied(result) ? `${reviewHeadline(result.counts)}. Part of it didn't apply.` : `Couldn't review: ${result.failed}`;
  return reviewHeadline(result.counts ?? { facts: 0, merged: 0, removed: 0, promoted: 0, rewrote: false });
}

/** Did the review change anything? (counted by the host, so a refused rewrite doesn't count) */
export function reviewApplied(r: Pick<ReviewResult, "counts">): boolean {
  const c = r.counts;
  return !!c && (c.rewrote || c.facts + c.merged + c.removed + c.promoted > 0);
}

/** Once a day after 3 AM: upkeep for every agent that talked since its last one. */
let repeatScanDay = "";

/** the night the review last said it was waiting on the ChatGPT plan */
let reviewWaitNoted = "";

async function nightlyUpkeep(): Promise<void> {
  const now = new Date();
  if (now.getHours() < UPKEEP_HOUR) return;
  // once a day: anything you keep asking for that could be automated?
  if (repeatScanDay !== now.toDateString()) {
    repeatScanDay = now.toDateString();
    scanRepeats();
  }
  if (upkeepBusy || !window.desktop?.memory) return;
  const cutoff = new Date(now);
  cutoff.setHours(UPKEEP_HOUR, 0, 0, 0);
  const due = getState().bots.filter((b) => b.memory !== false && b.memoryUpkeep !== false && !b.paused && (b.lastUpkeep ?? 0) < cutoff.getTime());
  if (!due.length) return;
  upkeepBusy = true;
  try {
    for (const bot of due) {
      if (!reviewAvailable(bot)) {
        updateBot(bot.id, { lastUpkeep: Date.now() });
        continue;
      }
      // over the ChatGPT plan share (and no backup clear of it): tried again on a later tick
      const pick = backgroundModel(bot);
      if ("wait" in pick) {
        // said once a night
        const day = localDay(now);
        if (reviewWaitNoted !== day) {
          reviewWaitNoted = day;
          notify("routine", "Memory review waiting", "Tonight's memory review is waiting for room on your ChatGPT plan.", undefined, { quiet: true });
        }
        continue;
      }
      await runNightlyReview(bot.id, { pick });
    }
  } finally {
    upkeepBusy = false;
  }
}

export function dismissQuestion(messageId: string): void {
  setState((s) => ({ dismissed: [...s.dismissed, messageId] }));
}

/** Remove a trailing error card without starting anything. */
export function dropLastError(threadId: string): void {
  updateThread(threadId, (t) => {
    const last = t.messages.at(-1);
    return last?.body.kind === "error" ? { ...t, messages: t.messages.slice(0, -1) } : t;
  });
}

/** The error card's Retry: drop the error and run the turn again. */
export function retryLast(threadId: string): void {
  const voiceFrom = getState().threads[threadId]?.messages.at(-1)?.voiceFrom; // it keeps the rules it ran under
  dropLastError(threadId);
  void runAgent(threadId, 0, voiceFrom);
}

/* ------------------------------------------------------------------ bots */

const PALETTE: [string, string][] = [
  ["#7fb2ff", "#2f6bff"],
  ["#ff9ad5", "#d63384"],
  ["#a3e635", "#4d7c0f"],
  ["#fdba74", "#ea580c"],
  ["#67e8f9", "#0891b2"],
  ["#c4b5fd", "#7c3aed"],
];

export function createBot(input: Partial<Bot> & { name: string }, opts: { select?: boolean } = {}): string {
  const s = getState();
  const [from, to] = PALETTE[s.bots.length % PALETTE.length]!;
  const bot: Bot = {
    id: uid("bot"),
    from,
    to,
    subtitle: "New agent",
    modelId: s.prefs.defaultModel || DEMO_MODEL,
    thinking: "auto",
    role: "General assistant",
    instructions: "",
    skills: [],
    workplace: "auto",
    computerLabel: `${input.name}'s screen`,
    ...input,
  };
  setState((st) => ({ bots: [...st.bots, bot] }));
  const threadId = newThread(bot.id, { title: "Hello" });
  append(threadId, {
    id: uid("m"),
    author: "bot",
    at: Date.now(),
    body: { kind: "text", text: `Hi, I'm **${bot.name}** — ${bot.role.toLowerCase()}. I can see what the rest of the team is working on, and they can ask me things too.` },
  });
  if (opts.select !== false) selectBot(bot.id);
  return bot.id;
}

/** Fields that make up an agent's profile; changing one is kept in its history. */
const PROFILE_FIELDS: (keyof Bot)[] = [
  "name",
  "role",
  "instructions",
  "modelId",
  "skills",
  "disabledTools",
  "engine",
  "budget",
  "paused",
  "backupModels",
  "memory",
  "memoryUpkeep",
  "checkBeforeDone",
  "commands",
  "workplace",
  "ownBrowser",
  "browserProfile",
  "thinking",
  "from",
  "to",
];

export function updateBot(botId: string, patch: Partial<Bot>): void {
  const before = getState().bots.find((b) => b.id === botId);
  if (before) {
    const changed = PROFILE_FIELDS.filter((k) => k in patch && JSON.stringify(patch[k]) !== JSON.stringify(before[k]));
    if (changed.length) {
      const old: Partial<Bot> = {};
      for (const k of changed) (old as Record<string, unknown>)[k] = before[k];
      const entry: ProfileChange = { at: Date.now(), summary: "Changed " + changed.join(", "), before: old };
      setState((s) => ({ botHistory: { ...s.botHistory, [botId]: [...(s.botHistory[botId] ?? []), entry].slice(-20) } }));
    }
  }
  setState((s) => ({ bots: s.bots.map((b) => (b.id === botId ? { ...b, ...patch } : b)) }));
  // a crew agent: send what changed to the crew
  const after = getState().bots.find((b) => b.id === botId);
  if (before?.crewAgent && after) noteBotEdit(botId, before, after);
}

/** Delete a skill: it leaves every agent using it, and the crew agents among them tell the crew. */
export function deleteSkill(skillId: string): void {
  const skillsBefore = getState().skills;
  const users = getState().bots.filter((b) => b.skills.includes(skillId));
  setState((s) => ({ skills: s.skills.filter((x) => x.id !== skillId), bots: s.bots.map((b) => ({ ...b, skills: b.skills.filter((x) => x !== skillId) })) }));
  for (const before of users) {
    const after = getState().bots.find((b) => b.id === before.id);
    if (before.crewAgent && after) noteBotEdit(before.id, before, after, skillsBefore);
  }
}

export function removeBot(botId: string): void {
  // a removed crew agent is never brought back to this computer
  const crewId = getState().bots.find((b) => b.id === botId)?.crewAgent?.id;
  setState((s) => {
    const bots = s.bots.filter((b) => b.id !== botId);
    const threads = Object.fromEntries(Object.entries(s.threads).filter(([, t]) => t.botId !== botId));
    return {
      bots,
      threads,
      activeBotId: s.activeBotId === botId ? (bots.find((b) => !b.hidden)?.id ?? bots[0]?.id ?? "") : s.activeBotId,
      ...(crewId ? { prefs: { ...s.prefs, removedCrewAgents: [...new Set([...(s.prefs.removedCrewAgents ?? []), crewId])].slice(-500) } } : {}),
    };
  });
}

export function setChief(botId: string): void {
  setState((s) => ({ bots: s.bots.map((b) => ({ ...b, chief: b.id === botId })) }));
}

export function duplicateBot(botId: string): void {
  const s = getState();
  const bot = botById(s, botId);
  if (!bot) return;
  const copyId = uid("bot");
  const copy: Bot = { ...stripLinks(bot), id: copyId, name: `${bot.name} copy`, pinned: false, chief: false };
  const threads = { ...s.threads };
  for (const t of threadsOf(s, botId)) {
    const id = `${copyId}-${t.id}`;
    threads[id] = { ...t, id, botId: copyId, parentId: t.parentId ? `${copyId}-${t.parentId}` : undefined };
  }
  setState({ bots: [...s.bots, copy], threads });
}

export function setModel(botId: string, ref: string): void {
  updateBot(botId, { modelId: ref });
}

/* ----------------------------------------------------------- providers */

export function addConnection(connection: ProviderConnection): void {
  setState((s) => ({ connections: [...s.connections, connection] }));
}

export function updateConnection(id: string, patch: Partial<ProviderConnection>): void {
  setState((s) => ({ connections: s.connections.map((c) => (c.id === id ? { ...c, ...patch } : c)) }));
}

export async function removeConnection(id: string): Promise<void> {
  await removeKey(id).catch(() => undefined);
  // removing the ChatGPT plan also ends the sign-in at OpenAI
  if (getState().connections.find((c) => c.id === id)?.kind === "chatgpt") await window.desktop?.chatgpt?.signOut().catch(() => undefined);
  setState((s) => ({
    connections: s.connections.filter((c) => c.id !== id),
    bots: s.bots.map((b) => (splitModelRef(b.modelId).connectionId === id ? { ...b, modelId: DEMO_MODEL } : b)),
    prefs:
      splitModelRef(s.prefs.defaultModel).connectionId === id ? { ...s.prefs, defaultModel: DEMO_MODEL } : s.prefs,
  }));
}

/* --------------------------------------------------------------- prefs */

export function setPrefs(patch: Partial<Prefs>): void {
  setState((s) => ({ prefs: { ...s.prefs, ...patch } }));
}
