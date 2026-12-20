/// <reference types="node" />
/**
 * The agent host: runs agent turns in the main process.
 *
 * The page assembles the context (system prompt, turns, which tools are on)
 * and the host owns everything after that: the model call or CLI agent, every
 * tool execution behind the permission engine, the audit entry, and the run's
 * own record. Borrowing Cloudroom's core design:
 *
 * - a run id is a request id: starting the same id again returns the existing
 *   run, never a second one;
 * - each run keeps a snapshot (status, text so far, tools, pending approvals)
 *   and every event carries a sequence number, so a reloaded page reattaches
 *   and catches up instead of losing the reply;
 * - snapshots are saved to disk; a run still going when the app quit or
 *   crashed becomes `unknown_after_restart` and is never resent.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { runClientTool, streamChat, ProviderError } from "../lib/llm";
import { protocolFor, usesResponses } from "../lib/providers";
import { ensureFresh } from "./chatgpt";
import type { ToolOutcome } from "../lib/tools";
import type { ToolActivity } from "../types";
import { runAcp } from "./acp";
import { record } from "./audit";
import { check, setThreadAccess, threadAccess } from "./permissions";
import { alwaysConfirm, asksInMode, unclearCase, type ConfirmCategory } from "../lib/voiceRisk";
import {
  accessDecision,
  THREAD_ACCESS,
  toolKeyFor,
  voiceDecision,
  type ApprovalRequest,
  type ThreadAccess,
  type HostEvent,
  type RunInfo,
  type RunRequest,
  type RunResult,
  type RunSnapshot,
} from "./protocol";
import { memoryPrompt } from "./memory";
import { learningPrompt } from "./learning";
import { buildHostTools, type FileApi, type HostTool } from "./tools";
import { controlWindow, forgetControls, keyTarget, openedWindow, screenNow, windowTitle } from "./computer";
import { judgeView } from "./judgeView";
import { cardWindow, grantedStep, WindowGrants } from "./windowGrants";
import { relaxedCategory, relaxedOutcome, riskAuditLine, riskCheck, riskOutcome, type RiskDeps, type RiskVerdict } from "./riskJudge";
import type { RepeatBack } from "../lib/voiceListen";
import { validRiskJudge, type JudgeView, type RiskJudgeReq } from "../lib/riskJudge";
import { voiceListenSettings } from "./voiceListen";
import { cantRun, EnterGuard, inOrder, prepareStep, readInstead, unprepared } from "./screenSteps";
import { blockedCommand, cliCommandText } from "./blockedCommands";
import { actingOnScreen, screenActionApproved, touchTakeover, waitForHandsOff } from "./takeover";
import { ScreenLease, screenLeaseFor, ScreenOwner } from "./screenLease";

interface LiveRun {
  snap: RunSnapshot;
  controller: AbortController;
  model: string;
  /** a "Hey Chief" request: see voiceDecision */
  voice?: "chief" | "teammate";
  /** the agent's name, shown to runs waiting for the screen */
  name?: string;
  /** voice runs: the fast model that judges unclear steps (src/host/riskJudge.ts) */
  riskJudge?: RiskJudgeReq;
}

/**
 * The judge's view of a click or drag at a point (PC vision mode): the working window's title, and its controls when
 * the last read of it still holds. Text only: the picture is never sent to the judge.
 */
function screenView(): JudgeView | null {
  const t = screenNow().target;
  if (!t) return null;
  return judgeView(t) ?? { title: windowTitle(t) ?? "", lines: [], typed: [] };
}

/** The real model call, setting and window view for the voice risk judge. */
function hostRiskDeps(): RiskDeps {
  return {
    enabled: () => voiceListenSettings().riskJudge !== false,
    // typing into a numbered control goes to the window that was read; keys and plain typing to the key target
    view: (c, control, screen) => (screen ? screenView() : judgeView(c === "unnamed-click" || control ? controlWindow() : keyTarget())),
    ask: async (m, system, prompt, signal) => {
      const r = await streamChat({ connection: m.connection, modelId: m.modelId, system, turns: [{ role: "user", content: prompt }], thinking: "low", reasoningEffort: "low", signal, onText: () => undefined });
      return { text: r.text, input: r.input, output: r.output };
    },
  };
}

const live = new Map<string, LiveRun>();
/** one agent on This PC at a time */
const lease = new ScreenLease();
/** who last used This PC (an agent in a thread) */
const screenOwner = new ScreenOwner();
/** This PC tools that send no keys or clicks and don't act on a window looked at before */
/** the window each run last opened with computer_open */
const openedIn = new Map<string, number>();
const OWN_TARGET = new Set(["computer_open", "computer_media"]);
/** "Allow for this task in this window": each run's window whose screen_* actions skip the card */
const grants = new WindowGrants();
/** PC vision mode's acting steps at a point: the ones a window grant covers (typing and keys are not) */
const SCREEN_ACTING = new Set(["screen_click", "screen_drag", "screen_move", "screen_scroll"]);
/** an acting screen_* step's summary: its working window, for the card's "Allow for this task in this window" */
function actingWindow(key: string, what: string): number {
  return key === "computer.act" && SCREEN_ACTING.has(what.trim().split(/\s+/)[0] ?? "") ? screenNow().target : 0;
}
/** no Enter after typing that didn't finish */
const enterGuard = new EnterGuard();
let leaseWaits = 0;
/** live runs that used This PC in their current reply (Esc twice stops these) */
const screenRuns = new Set<string>();

/** ids of live runs that used This PC in their current reply */
export function screenRunIds(): string[] {
  return [...screenRuns];
}
/** finished runs the page hasn't confirmed yet, plus the live ones' snapshots */
const snapshots = new Map<string, RunSnapshot>();
/** a pending approval; an access card resolves with the level chosen for its thread */
const approvals = new Map<string, { runId: string; threadId: string; botId: string; access: boolean; window?: number; resolve: (r: { ok: boolean; level?: ThreadAccess }) => void }>();

let journalFile = "";
let broadcast: (e: HostEvent) => void = () => undefined;
let saveTimer: NodeJS.Timeout | undefined;

const ENDED = new Set(["completed", "interrupted", "failed", "unknown_after_restart"]);

/* --------------------------------------------------------------- journal */

export function initEngine(dir: string, emit: (e: HostEvent) => void): void {
  journalFile = path.join(dir, "runs.json");
  broadcast = emit;
  try {
    const saved = JSON.parse(fs.readFileSync(journalFile, "utf8")) as RunSnapshot[];
    for (const snap of saved) {
      if (!ENDED.has(snap.status)) {
        // the process that ran it is gone: say so, never resend
        snap.status = "unknown_after_restart";
        snap.endedAt = Date.now();
        snap.approvals = [];
        snap.error = { message: "Clowder closed while this reply was being written. It wasn't sent again." };
        record({ kind: "run", runId: snap.runId, agentId: snap.botId, threadId: snap.threadId, outcome: "cancelled", summary: "Run lost to a restart (not resent)" });
      }
      snapshots.set(snap.runId, snap);
    }
    save(true);
  } catch {
    /* first run */
  }
}

function save(now = false): void {
  const write = () => {
    saveTimer = undefined;
    try {
      const keep = [...snapshots.values()].slice(-200);
      const tmp = `${journalFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(keep), { encoding: "utf8", mode: 0o600 });
      fs.renameSync(tmp, journalFile);
    } catch {
      /* the in-memory copy still serves this session */
    }
  };
  if (now) {
    clearTimeout(saveTimer);
    write();
  } else {
    saveTimer ??= setTimeout(write, 1_000);
  }
}

/** A run event before it is numbered (Omit spread over each member of the union). */
type EventInput = HostEvent extends infer E ? (E extends HostEvent ? Omit<E, "seq"> : never) : never;

/** Apply an event to the run's snapshot, then send it to every window. */
function emit(snap: RunSnapshot, event: EventInput): void {
  snap.seq += 1;
  const full = { ...event, seq: snap.seq } as HostEvent;
  switch (full.type) {
    case "text":
      snap.text += full.delta;
      break;
    case "tool": {
      const at = snap.tools.findIndex((t) => t.id === full.activity.id);
      if (at >= 0) snap.tools[at] = { ...snap.tools[at]!, ...full.activity, detail: full.activity.detail ?? snap.tools[at]!.detail };
      else snap.tools.push(full.activity);
      break;
    }
    case "approval": {
      const { seq: _seq, ...request } = full;
      snap.approvals.push(request);
      break;
    }
    case "approval-closed":
      snap.approvals = snap.approvals.filter((a) => a.approvalId !== full.approvalId);
      break;
    case "done":
      snap.status = "completed";
      snap.result = full.result;
      snap.endedAt = Date.now();
      break;
    case "error":
      snap.status = full.aborted ? "interrupted" : "failed";
      snap.error = { message: full.message, detail: full.detail };
      snap.endedAt = Date.now();
      break;
  }
  save(full.type === "done" || full.type === "error");
  broadcast(full);
}

/* ------------------------------------------------------------- queries */

export function activeRuns(): RunInfo[] {
  return [...live.values()].map((r) => ({
    runId: r.snap.runId,
    threadId: r.snap.threadId,
    botId: r.snap.botId,
    model: r.model,
    startedAt: r.snap.startedAt,
  }));
}

/** Runs the page should (re)apply: live ones and finished ones it hasn't confirmed. */
export function attach(): RunSnapshot[] {
  return [...snapshots.values()];
}

/** The page applied this run's outcome; forget it. */
export function ackRun(runId: string): void {
  const snap = snapshots.get(runId);
  if (snap && ENDED.has(snap.status)) {
    snapshots.delete(runId);
    save();
  }
}

export function cancelRun(runId: string): void {
  live.get(runId)?.controller.abort();
}

/** App is quitting: stop everything cleanly so nothing is left "unknown". */
export function cancelAll(): void {
  for (const run of live.values()) run.controller.abort();
  save(true);
}

/** `scope: "window"`: "Allow for this task in this window" — this run's next screen_* steps there skip the card */
export function resolveApproval(approvalId: string, ok: boolean, scope?: "window"): boolean {
  const pending = approvals.get(approvalId);
  if (!pending) return false;
  approvals.delete(approvalId);
  if (ok && scope === "window" && pending.window) grants.grant(pending.runId, pending.window);
  pending.resolve({ ok });
  return true;
}

/**
 * The user picked how much access this thread gets. Every access card waiting
 * in the same thread closes with that choice, and its action re-checks under it.
 */
export function resolveAccess(approvalId: string, level: unknown): boolean {
  const pending = approvals.get(approvalId);
  if (!pending || !pending.access || !THREAD_ACCESS.includes(level as ThreadAccess)) return false;
  setThreadAccess(pending.threadId, level as ThreadAccess, pending.botId);
  for (const [id, p] of [...approvals]) {
    if (p.access && p.threadId === pending.threadId) {
      approvals.delete(id);
      p.resolve({ ok: false, level: level as ThreadAccess });
    }
  }
  return true;
}

/* ------------------------------------------------------------ approvals */

function waitForUser(
  run: LiveRun,
  tool: string,
  summary: string,
  preview: string | undefined,
  access = false,
  confirm?: ConfirmCategory,
  /** an acting screen_* step's window: the card offers "Allow for this task in this window" */
  windowHandle = 0,
): Promise<{ ok: boolean; level?: ThreadAccess }> {
  const approvalId = `ap-${randomUUID()}`;
  const offer = cardWindow(windowHandle, access, confirm);
  emit(run.snap, {
    type: "approval",
    runId: run.snap.runId,
    approvalId,
    threadId: run.snap.threadId,
    botId: run.snap.botId,
    tool,
    summary,
    preview,
    ...(access ? { access: true } : {}),
    ...(confirm ? { confirm } : {}),
    ...(offer ? { window: { handle: offer, title: windowTitle(offer) ?? "" } } : {}),
  } satisfies ApprovalRequest);
  return new Promise((resolve) => {
    const done = (r: { ok: boolean; level?: ThreadAccess }) => {
      run.controller.signal.removeEventListener("abort", onAbort);
      emit(run.snap, { type: "approval-closed", runId: run.snap.runId, approvalId, ok: r.ok || (r.level !== undefined && r.level !== "none") });
      resolve(r);
    };
    const onAbort = () => {
      if (approvals.delete(approvalId)) done({ ok: false });
    };
    approvals.set(approvalId, { runId: run.snap.runId, threadId: run.snap.threadId, botId: run.snap.botId, access, ...(offer ? { window: offer } : {}), resolve: done });
    run.controller.signal.addEventListener("abort", onAbort, { once: true });
  });
}

type Decider = "rule" | "default" | "user" | "system";
/** permit's answer; `granted`: run under "Allow for this task in this window", without a card */
type Permitted = { ok: boolean; decidedBy: Decider; unattended?: boolean; thread?: ThreadAccess; asked?: boolean; granted?: boolean };

// a cloud desktop has nobody to click Approve: actions that would ask are declined, with a reason
let unattended = false;
export function setUnattended(on: boolean): void {
  unattended = on;
}

/**
 * Ask the permission engine about one action; `ask` shows an approval card.
 * Shared by model tools and CLI agents' permission requests.
 */
async function permit(run: LiveRun, key: string, what: string, preview?: string, control?: number): Promise<Permitted> {
  const verdict = check(run.snap.botId, key);
  // a "deny" in Permissions always wins, whatever the thread allows
  if (verdict.decision === "deny") return { ok: false, decidedBy: verdict.source };
  // PC vision mode: an acting screen_* step offers "Allow for this task in this window" on its card
  const handle = actingWindow(key, what);
  if (handle) grants.switched(run.snap.runId, handle);
  if (handle && grants.allows(run.snap.runId, handle)) return permitGranted(run, key, what, preview, control);
  // "Hey Chief": paying and deleting always ask; Strict also asks before sending, posting, sharing, settings
  // and buttons that commit (spec 2026-12-19-voice-approval-modes)
  const category = run.voice ? alwaysConfirm(key, what, preview) : null;
  const mode = voiceListenSettings().repeatBack;
  let forced = asksInMode(category, mode) ? category : null;
  /** ask the fast model about an Enter, a typed line or an unnamed click */
  const judgeStep = (m: RepeatBack) =>
    riskCheck({ voice: run.voice, key, what, preview, judge: run.riskJudge, control, mode: m, signal: run.controller.signal }, hostRiskDeps());
  const logJudged = (v: RiskVerdict | null, went: boolean) => logRiskCheck(run, v, went);
  // Relaxed runs an Enter, a typed line or an unnamed click without asking, unless the fast model (or a terminal
  // command's words) shows it paying or deleting; a judge that can't tell lets it run (spec 2026-12-19-voice-approval-modes).
  // Not asked when the step is refused anyway, or a teammate's access card comes first.
  let judged = false;
  const levelNow = run.voice ? threadAccess(run.snap.threadId) : undefined;
  if (run.voice && !forced && category && mode === "relaxed" && levelNow !== "none" && !unattended && !(levelNow === undefined && run.voice !== "chief")) {
    const v = await judgeStep("relaxed");
    const next = relaxedOutcome(v, run.controller.signal.aborted);
    logJudged(v, next === "go");
    if (next === "stop") return { ok: false, decidedBy: "system" };
    if (next === "ask" && v) {
      forced = relaxedCategory(v);
      judged = true;
    }
  }
  if (verdict.decision === "allow" && !forced) return { ok: true, decidedBy: verdict.source };
  if (run.voice) {
    const level = threadAccess(run.snap.threadId);
    const step = voiceDecision(level, !!forced, key, run.voice === "chief");
    // a teammate with no level yet: its access card, as any thread (below)
    if (step === "ask-thread") return permitByThread(run, key, what, preview);
    if (step !== "ask-action") return { ok: step === "allow", decidedBy: "user", thread: level };
    if (unattended) return { ok: false, decidedBy: "system", unattended: true };
    // Strict: an Enter, a typed line or an unnamed click: a fast model may settle it (anything unsure still asks)
    if (forced && !judged) {
      const v = await judgeStep(mode);
      // stopped while the judge was asked: no card after Stop (its wait would never end)
      const next = riskOutcome(v, run.controller.signal.aborted);
      logJudged(v, next === "go");
      if (next === "stop") return { ok: false, decidedBy: "system" };
      if (next === "go") return { ok: true, decidedBy: "system" };
    }
    const r = await waitForUser(run, key, what, preview, false, forced ?? undefined, handle);
    return { ok: r.ok, decidedBy: run.controller.signal.aborted ? "system" : "user", asked: r.ok };
  }
  return permitByThread(run, key, what, preview, handle);
}

/** The risk judge's verdict and what really happened go in the audit log; its tokens count as usage. */
function logRiskCheck(run: LiveRun, v: RiskVerdict | null, went: boolean, key?: string): void {
  const judge = run.riskJudge;
  if (!v || !judge) return;
  // a typed run's check (after "Allow for this task in this window") is a tool entry, not a voice one
  if (run.voice) record({ kind: "voice", source: "voice", runId: run.snap.runId, threadId: run.snap.threadId, decidedBy: "system", outcome: "ok", summary: riskAuditLine(v, went) });
  else record({ kind: "tool", runId: run.snap.runId, agentId: run.snap.botId, threadId: run.snap.threadId, ...(key ? { tool: key } : {}), decidedBy: "system", outcome: "ok", summary: riskAuditLine(v, went) });
  if (v.input || v.output) emit(run.snap, { type: "risk-check", runId: run.snap.runId, connectionId: judge.connection.id, model: judge.modelId, input: v.input, output: v.output });
}

/**
 * A screen_* step in the window the user allowed for this task: no card, unless it pays, deletes or otherwise always
 * asks by its words, the fast check (typed runs too) says it pays or deletes, or it is an unclear point nobody could
 * check (windowGrants.ts grantedStep). Then the normal card, without the window button.
 */
async function permitGranted(run: LiveRun, key: string, what: string, preview?: string, control?: number): Promise<Permitted> {
  // the thread was set to No access since: nothing runs
  const level = threadAccess(run.snap.threadId);
  if (level === "none") return { ok: false, decidedBy: "user", thread: level };
  const category = alwaysConfirm(key, what, preview);
  const verdict = category
    ? null
    : await riskCheck({ voice: run.voice, granted: true, key, what, preview, judge: run.riskJudge, control, mode: "relaxed", signal: run.controller.signal }, hostRiskDeps());
  const next = grantedStep({ category, unclear: unclearCase(key, what, preview) !== null, verdict, aborted: run.controller.signal.aborted });
  logRiskCheck(run, verdict, next.step === "run", key);
  if (next.step === "stop") return { ok: false, decidedBy: "system" };
  // the user's own choice on the card, for this window: noted as such in the audit log
  if (next.step === "run") return { ok: true, decidedBy: "user", granted: true };
  if (unattended) return { ok: false, decidedBy: "system", unattended: true };
  const r = await waitForUser(run, key, what, preview, false, next.confirm);
  return { ok: r.ok, decidedBy: run.controller.signal.aborted ? "system" : "user", asked: r.ok };
}

/** The thread's access level answers before anyone is asked. */
async function permitByThread(run: LiveRun, key: string, what: string, preview?: string, windowHandle = 0): Promise<Permitted> {
  for (;;) {
    const level = threadAccess(run.snap.threadId);
    const step = accessDecision(level, key);
    if (step === "allow" || step === "deny") return { ok: step === "allow", decidedBy: "user", thread: level };
    if (unattended) return { ok: false, decidedBy: "system", unattended: true };
    // no level yet: this card asks once for the whole thread; with a level, it asks about this action
    const r = await waitForUser(run, key, what, preview, step === "ask-thread", undefined, windowHandle);
    if (r.level === undefined) return { ok: r.ok, decidedBy: run.controller.signal.aborted ? "system" : "user", asked: r.ok };
    // a level was just chosen: decide this action under it (semi-governed may still ask about it)
  }
}

/** Clowder tools a CLI agent isn't offered: it reads and writes files itself. */
const CLI_HAS_ITS_OWN = new Set(["list_files", "read_file", "write_file", "fetch_url"]);

/** What the agent is told when a command is on the never-run list (src/host/blockedCommands.ts). */
function refusedText(why: string): string {
  return `Refused: Clowder never runs this command, because ${why}, whatever the permissions. Don't retry it or work around it (no other command, script or tool that does the same). Tell the user what you wanted to do and why; they can run it themselves if they really mean to.`;
}

/** Put the permission check and audit trail around one tool. */
function guard(tool: HostTool, run: LiveRun): HostTool {
  const key = tool.key ?? toolKeyFor(tool.name, tool.mcpServerId);
  const checked = guardStep(tool, run, key);
  if (!key.startsWith("computer.")) return checked;
  // This PC: one step at a time, in the order the agent asked, each knowing how the one before it went
  const who = `${run.snap.botId}:${run.snap.threadId}`;
  return {
    ...checked,
    run: (input, ctx) =>
      inOrder(run.snap.runId, async () => {
        let outcome: ToolOutcome | undefined;
        input = unprepared(tool, input);
        // a read of a guessed number, sent with computer_open: read the window this run opened
        const asked = input.window;
        const swap = await readInstead(tool.name, input, screenNow(), openedIn.get(run.snap.runId) ?? 0).catch(() => null);
        if (swap) input = { ...input, window: swap };
        // the steps before it have run, so this names the window it really acts on
        const detail = tool.describe(input);
        try {
          outcome = await checked.run(input, ctx);
          if (tool.name === "computer_open" && !outcome.isError && !outcome.held && !outcome.denied) openedIn.set(run.snap.runId, openedWindow());
          // a new working window ends "Allow for this task in this window" for the old one
          if ((tool.name === "computer_open" || tool.name === "computer_focus") && !outcome.isError && !outcome.held && !outcome.denied) grants.switched(run.snap.runId, screenNow().target);
          if (swap && !outcome.isError) outcome = { ...outcome, text: `There's no open window ${String(asked)}, so this is the one you just opened, ${swap}. Next time use the number computer_open gave you, or leave the window out.\n\n${outcome.text}` };
          return { ...outcome, detail: outcome.detail ?? detail };
        } finally {
          enterGuard.ran(who, tool.name, outcome);
        }
      }),
  };
}

function guardStep(tool: HostTool, run: LiveRun, key: string): HostTool {
  return {
    ...tool,
    run: async (input, ctx): Promise<ToolOutcome> => {
      const { snap } = run;
      input = unprepared(tool, input);
      let what = `${tool.name} ${tool.describe(input)}`.trim();
      // never run a command that wipes or turns off a computer or runs downloaded code, whatever the permissions
      const refused = tool.name === "cloud_bash" ? blockedCommand(typeof input.command === "string" ? input.command : "") : null;
      if (refused) {
        record({ kind: "tool", runId: snap.runId, agentId: snap.botId, threadId: snap.threadId, tool: key, summary: `${what} (refused: ${refused})`, decision: "deny", decidedBy: "system", outcome: "denied" });
        return { text: refusedText(refused), denied: true };
      }
      // This PC: watch for the user taking over while an agent uses their screen
      if (key.startsWith("computer.")) {
        screenRuns.add(snap.runId);
        touchTakeover();
        // one agent on This PC at a time; approval is asked only once this run has the screen
        const turn = await screenLeaseFor(lease, {
          runId: snap.runId,
          key,
          name: run.name,
          priority: run.voice === "chief",
          signal: run.controller.signal,
          emit: (activity) => emit(snap, { type: "tool", runId: snap.runId, activity }),
          seq: () => ++leaseWaits,
        });
        if (!turn.proceed) {
          // the screen may have changed under the agent: never act on old control numbers
          if (turn.outcome.held) forgetControls();
          record({ kind: "tool", runId: snap.runId, agentId: snap.botId, threadId: snap.threadId, tool: key, summary: `${what} (${turn.outcome.stopped ? "stopped while waiting for the screen" : "waited for the screen, not run"})`, decision: "allow", decidedBy: "system", outcome: "cancelled" });
          return turn.outcome;
        }
      }
      // someone else used the screen since this agent last did: its control numbers and keyboard target may be
      // the other agent's. Checked before the approval card, so nobody is asked about an action that won't run.
      const who = `${snap.botId}:${snap.threadId}`;
      const unsure = enterGuard.refuse(who, tool.name, input);
      if (unsure) {
        record({ kind: "tool", runId: snap.runId, agentId: snap.botId, threadId: snap.threadId, tool: key, summary: `${what} (the typing before it didn't finish, not run)`, decision: "allow", decidedBy: "system", outcome: "cancelled" });
        return unsure;
      }
      // opening an app or pausing a video uses nothing from before: no window, control number or keys
      if (key === "computer.act" && !OWN_TARGET.has(tool.name) && screenOwner.stale(who)) {
        // not marked as this agent's: it must read (or list) first, so a retry without reading is held again
        forgetControls();
        record({ kind: "tool", runId: snap.runId, agentId: snap.botId, threadId: snap.threadId, tool: key, summary: `${what} (another agent used the screen since, not run)`, decision: "allow", decidedBy: "system", outcome: "cancelled" });
        return {
          text: "Another agent used the screen since you last looked, so this action was NOT run. Windows, focus and control numbers may have changed: list or read the window again (computer_windows / computer_read) before you act.",
          held: true,
        };
      }
      const impossible = key.startsWith("computer.") ? await cantRun(tool.name, input, screenNow()) : null;
      if (impossible) {
        record({ kind: "tool", runId: snap.runId, agentId: snap.botId, threadId: snap.threadId, tool: key, summary: `${what} (it couldn't work, so it wasn't asked about or run)`, decision: "allow", decidedBy: "system", outcome: "cancelled" });
        return impossible;
      }
      // what is really at the point (screen_*), before the card: the card, the risk check and the audit log name it.
      // A refusal (no look, the window moved, outside the picture) is answered without asking anyone.
      const ready = await prepareStep(tool, input, (why) =>
        record({ kind: "tool", runId: snap.runId, agentId: snap.botId, threadId: snap.threadId, tool: key, summary: `${what} (refused: ${why})`, decision: "deny", decidedBy: "system", outcome: "denied" }),
      );
      if ("refuse" in ready) return ready.refuse;
      const prepared = ready.input !== input;
      input = ready.input;
      if (prepared) what = `${tool.name} ${tool.describe(input)}`.trim();
      // the lease can't run out while this step is in progress (approval card, take-over wait, the action)
      const leased = key.startsWith("computer.");
      if (leased) lease.begin(snap.runId);
      try {
        const { ok, decidedBy, unattended: nobody, thread, asked, granted } = await permit(run, key, what, tool.preview?.(input), typeof input.control === "number" ? input.control : undefined);
        const how = granted ? " (allowed for this window)" : thread ? ` (thread: ${thread === "full" ? "full access" : thread === "semi" ? "semi-governed" : "no access"})` : "";
        const base = { kind: "tool" as const, runId: snap.runId, agentId: snap.botId, threadId: snap.threadId, tool: key, summary: what + how };
        if (!ok) {
          record({ ...base, decision: "deny", decidedBy, outcome: run.controller.signal.aborted ? "cancelled" : "denied" });
          if (thread === "none")
            return { text: "This thread is set to No access, so nothing that needs permission runs here. Don't retry; say what you wanted to do. The user can change this thread's access with the shield button by the message box.", denied: true };
          if (nobody)
            return {
              text: "This action needs the user's approval, and nobody can approve it on the cloud desktop. Don't retry it. Finish what you can and say exactly what you wanted to do, so the user can allow it in Permissions or run this on their PC.",
              denied: true,
            };
          return decidedBy === "user"
            ? { text: "The user declined this action.", denied: true }
            : { text: "This action is blocked by the user's permission settings. Don't retry it; tell the user what you wanted to do.", denied: true };
        }
        if (key === "computer.act") {
          // clicking Allow on this action is the user saying "do it now"
          if (asked) screenActionApproved();
          const held = await waitForHandsOff(snap.runId, run.controller.signal);
          if (held.waitedMs > 0) {
            // the screen may have changed under the agent: never act on old control numbers
            forgetControls();
            const secs = Math.max(1, Math.round(held.waitedMs / 1000));
            record({ ...base, decision: "allow", decidedBy, outcome: "cancelled", summary: `${what} (held ${secs}s: the user was using the computer${held.stopped ? ", then pressed Stop" : ""})` });
            if (held.stopped || run.controller.signal.aborted) return { text: "The user pressed Stop while you were paused. Don't touch their screen again in this reply.", stopped: true };
            return {
              text: `Paused for about ${secs}s because the user was using the computer, so this action was NOT run. Windows, focus and control numbers may have changed: list or read the window again (computer_windows / computer_read) before you act.`,
              held: true,
            };
          }
        }
        const started = Date.now();
        try {
          const exec = () => tool.run(input, ctx);
          const outcome = key === "computer.act" && !OWN_TARGET.has(tool.name) ? await actingOnScreen(tool.name === "computer_click" || tool.name.startsWith("screen_") ? "pointer" : "keys", exec) : await exec();
          if (leased) {
            lease.touch(snap.runId);
            screenOwner.used(who);
          }
          record({ ...base, decision: "allow", decidedBy, outcome: outcome.isError ? "error" : "ok", durationMs: Date.now() - started });
          return prepared ? { ...outcome, detail: tool.describe(input) } : outcome;
        } catch (error) {
          record({ ...base, decision: "allow", decidedBy, outcome: "error", summary: `${what}: ${error instanceof Error ? error.message : String(error)}`, durationMs: Date.now() - started });
          throw error;
        }
      } finally {
        if (leased) lease.end(snap.runId);
      }
    },
  };
}

/* ----------------------------------------------------------------- runs */

function validRequest(req: RunRequest): boolean {
  return (
    !!req &&
    typeof req.runId === "string" &&
    /^[A-Za-z0-9_-]{1,80}$/.test(req.runId) &&
    typeof req.threadId === "string" &&
    typeof req.botId === "string" &&
    typeof req.messageId === "string"
  );
}

/**
 * Start a run, or return the existing one with the same id (a retry after an
 * uncertain answer must never run the work twice).
 */
export interface CompleteRequest {
  botId: string;
  connection: RunRequest["connection"];
  modelId: string;
  system: string;
  prompt: string;
  purpose: string;
}

/**
 * A one-off answer with no tools and no thread: the check before done and
 * suggested replies use it. Logged in the audit trail like any run.
 */
export async function complete(req: CompleteRequest): Promise<{ text: string; input: number; output: number }> {
  if (!req || typeof req.prompt !== "string" || !req.connection || typeof req.modelId !== "string") throw new Error("invalid request");
  if (protocolFor(req.connection.kind) === "demo") throw new Error("The demo provider runs in the page.");
  if (usesResponses(req.connection.kind)) await ensureFresh();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90_000);
  const started = Date.now();
  try {
    const result = await streamChat({
      connection: req.connection,
      modelId: req.modelId,
      system: String(req.system ?? "").slice(0, 20_000),
      turns: [{ role: "user", content: req.prompt.slice(0, 60_000) }],
      thinking: "low",
      signal: controller.signal,
      onText: () => undefined,
    });
    record({ kind: "run", agentId: req.botId, outcome: "ok", summary: String(req.purpose).slice(0, 40) + " · " + result.input + " in / " + result.output + " out tokens", durationMs: Date.now() - started });
    return { text: result.text, input: result.input, output: result.output };
  } finally {
    clearTimeout(timer);
  }
}

export async function startRun(incoming: RunRequest, files: FileApi): Promise<RunSnapshot> {
  if (!validRequest(incoming)) throw new Error("invalid run");
  // the agent's own notes ride along with its instructions (CLI agents too)
  let req = incoming;
  if (incoming.tools?.memory) {
    try {
      const asked = [...(incoming.turns ?? [])].reverse().find((t) => t.role === "user")?.content ?? "";
      req = { ...incoming, system: incoming.system + "\n\n" + memoryPrompt(incoming.botId) + "\n\n" + learningPrompt(incoming.botId, String(asked).slice(0, 4000)) };
    } catch {
      /* unreadable memory folder: answer without it */
    }
  }
  const existing = snapshots.get(req.runId);
  if (existing) return existing;

  const acp = req.engine?.kind === "acp" ? req.engine : undefined;
  const protocol = acp ? null : protocolFor(req.connection.kind);
  if (protocol === "demo") throw new Error("The demo provider runs in the page.");

  const snap: RunSnapshot = {
    runId: req.runId,
    threadId: req.threadId,
    botId: req.botId,
    messageId: req.messageId,
    meta: req.meta && typeof req.meta === "object" ? req.meta : {},
    status: "accepted",
    seq: 0,
    text: "",
    tools: [],
    approvals: [],
    startedAt: Date.now(),
  };
  const controller = new AbortController();
  const run: LiveRun = { snap, controller, model: acp ? acp.preset : req.modelId, ...(req.voice === "chief" || req.voice === "teammate" ? { voice: req.voice } : {}), ...(typeof req.botName === "string" ? { name: req.botName.slice(0, 80) } : {}) };
  // voice runs judge unclear steps; typed runs only use it after "Allow for this task in this window" (permitGranted)
  const judge = validRiskJudge(req.riskJudge);
  if (judge) run.riskJudge = judge;
  snapshots.set(req.runId, snap);
  live.set(req.runId, run);
  save();
  const label = acp ? `${acp.preset} (CLI agent)` : `${req.connection.name} · ${req.modelId}`;
  record({ kind: "run", runId: req.runId, agentId: req.botId, threadId: req.threadId, outcome: "started", summary: `Run started on ${label}` });

  void (async () => {
    const started = Date.now();
    snap.status = "running";
    try {
      let result: RunResult;
      if (acp) {
        // Clowder's own tools reach the CLI over MCP; it has its own web and
        // file tools, so only the plain file ones are left out (canvases stay)
        const { tools } = await buildHostTools({ ...req, tools: { ...req.tools, web: false } }, "openai", files, controller.signal).catch(() => ({ tools: [] as HostTool[] }));
        const offered = tools
          .filter((t) => !CLI_HAS_ITS_OWN.has(t.name))
          .map((t) => guard(t, run))
          .filter((t) => check(req.botId, t.key ?? toolKeyFor(t.name, t.mcpServerId)).decision !== "deny");
        const onTool = (activity: ToolActivity) => emit(snap, { type: "tool", runId: req.runId, activity });
        let calls = 0;
        result = await runAcp(req, acp, {
          signal: controller.signal,
          cwd: files.root(req.botId),
          tools: offered,
          runTool: (name, input) =>
            runClientTool(offered, `clowder-${req.runId}-${++calls}`, name, input, {
              signal: controller.signal,
              onTool,
              toolContext: { botId: req.botId, threadId: req.threadId, signal: controller.signal, requestApproval: async () => false },
            }),
          onText: (delta) => emit(snap, { type: "text", runId: req.runId, delta }),
          onTool,
          permit: async (what, preview) => {
            const key = `cli.${acp.preset}`;
            const refused = blockedCommand(cliCommandText(what, preview));
            if (refused) {
              record({ kind: "tool", runId: req.runId, agentId: req.botId, threadId: req.threadId, tool: key, decision: "deny", decidedBy: "system", outcome: "denied", summary: `${what} (refused: ${refused})` });
              return false;
            }
            const verdict = await permit(run, key, what, preview);
            record({ kind: "tool", runId: req.runId, agentId: req.botId, threadId: req.threadId, tool: key, decision: verdict.ok ? "allow" : "deny", decidedBy: verdict.decidedBy, outcome: verdict.ok ? "ok" : "denied", summary: what });
            return verdict.ok;
          },
        });
      } else {
        const { set, tools } = await buildHostTools(req, protocol!, files, controller.signal).catch(() => ({
          set: { client: [], serverWeb: false },
          tools: [] as HostTool[],
        }));
        // a ChatGPT plan's access token lasts an hour: renew it first if it's nearly out
        if (usesResponses(req.connection.kind)) await ensureFresh();
        const guarded = tools.map((t) => guard(t, run));
        // a server-side tool can't pause for a question mid-request, so only an
        // explicit "allow" turns Claude's own web search on
        const serverWeb = set.serverWeb && check(req.botId, "web.search").decision === "allow";
        // tools the user blocked outright aren't offered to the model at all
        const offered = guarded.filter((t) => check(req.botId, t.key ?? toolKeyFor(t.name, t.mcpServerId)).decision !== "deny");
        result = await streamChat({
          connection: req.connection,
          modelId: req.modelId,
          system: req.system,
          turns: req.turns,
          thinking: req.thinking,
          signal: controller.signal,
          tools: { client: offered, serverWeb },
          onTool: (activity) => emit(snap, { type: "tool", runId: req.runId, activity }),
          toolContext: {
            botId: req.botId,
            threadId: req.threadId,
            signal: controller.signal,
            // approvals happen in guard(); nothing below asks on its own
            requestApproval: async () => false,
          },
          onText: (delta) => emit(snap, { type: "text", runId: req.runId, delta }),
        });
      }
      record({ kind: "run", runId: req.runId, agentId: req.botId, threadId: req.threadId, outcome: "ok", summary: `Run finished · ${result.input} in / ${result.output} out tokens`, durationMs: Date.now() - started });
      emit(snap, { type: "done", runId: req.runId, result });
    } catch (error) {
      const aborted = controller.signal.aborted;
      const e = error instanceof ProviderError ? error : new ProviderError("Something went wrong.", error instanceof Error ? error.message : String(error));
      record({ kind: "run", runId: req.runId, agentId: req.botId, threadId: req.threadId, outcome: aborted ? "cancelled" : "error", summary: aborted ? "Run stopped" : `Run failed: ${e.message}`, durationMs: Date.now() - started });
      emit(snap, { type: "error", runId: req.runId, message: e.message, detail: e.detail, aborted });
    } finally {
      live.delete(req.runId);
      openedIn.delete(req.runId);
      grants.clear(req.runId);
      screenRuns.delete(req.runId);
      lease.release(req.runId);
      for (const [id, pending] of approvals) {
        if (pending.runId === req.runId) {
          approvals.delete(id);
          pending.resolve({ ok: false });
        }
      }
    }
  })();
  return snap;
}

/** Forget finished runs (the journal a reload replays). Threads and messages are untouched. */
export function clearFinishedRuns(): number {
  let n = 0;
  for (const [id, snap] of snapshots) {
    if (ENDED.has(snap.status)) {
      snapshots.delete(id);
      n++;
    }
  }
  save(true);
  return n;
}
