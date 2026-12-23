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
import { newOutsideId, outsideSource, shieldOutcome, wrapOutside } from "../lib/outsideData";
import { redact } from "../lib/redact";
import type { ToolActivity } from "../types";
import { runAcp, stopAcpSession } from "./acp";
import { record } from "./audit";
import { check, setThreadAccess, threadAccess } from "./permissions";
import { alwaysConfirm, asksInMode, CLI_LOCAL_TOOL, CLI_SHELL_TOOL, unclearCase, type ConfirmCategory } from "../lib/voiceRisk";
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
import { createHold, gateStep, heldRefused, type Hold } from "./hold";
import { bodyFields, echoIndex, findingReason, mergeMine, messageText, mineFrom, mineLine, outboundFindings, ownWords, stepText, textFindings, textReason, fetchOnly, type EchoIndex, type Finding, type Mine } from "../lib/outboundCheck";
import { keyOrigin } from "./serviceKeys";
import { addOutboundMine, outboundMine } from "./outboundMine";
import { onTightened } from "./tighten";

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
  /** voice head start: started on a partial transcript; acting steps wait until host.release (src/host/hold.ts) */
  hold?: Hold;
  /** a CLI agent's run (its session is per thread) */
  acp?: true;
  /** the outbound check (src/lib/outboundCheck.ts): what counts as the user's own (their messages, the instructions) */
  own: Mine;
  /** the instructions, for the 12-word copy rule */
  echo: EchoIndex;
  /** sending steps whose text failed the text check: the first is refused, the next ones ask */
  textFails: number;
  /** acting steps that ran (sends, writes, actions): a run that fails after one is never retried on a backup model */
  acted: string[];
  /** the browser session it drives, and its cloud computer: where its typed text waits (typedText) */
  browserKey: string;
  cloud: string;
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

/** The model call, the tools a run gets and the CLI agent runner; tests put fakes here (setRunDepsForTests). */
const runDeps = { chat: streamChat, tools: buildHostTools, acp: runAcp };
/** tests only: a fake model and fake tools, so a run's steps go through the real permission checks */
export function setRunDepsForTests(d: Partial<typeof runDeps>): void {
  Object.assign(runDeps, d);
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
// the user made a rule stricter (src/host/tighten.ts): every window grant ends at once
onTightened((why) => {
  const n = grants.clearAll();
  if (n) record({ kind: "policy", decidedBy: "user", summary: `${why}: ${n === 1 ? "an" : n} "Allow for this task in this window" grant${n === 1 ? "" : "s"} ended` });
});
/** tests only: the window grants */
export function grantsForTests(): WindowGrants {
  return grants;
}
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
const approvals = new Map<string, { runId: string; threadId: string; botId: string; access: boolean; window?: number; mine?: string[]; resolve: (r: { ok: boolean; level?: ThreadAccess }) => void }>();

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
      snap.error = { message: full.message, detail: full.detail, ...(full.acted ? { acted: full.acted } : {}) };
      snap.endedAt = Date.now();
      break;
  }
  // a forgotten run's late events still reach the page (it acks them) but its snapshot isn't kept again
  if (forgotten.has(full.runId)) {
    if (full.type === "done" || full.type === "error") forgotten.delete(full.runId);
  } else save(full.type === "done" || full.type === "error");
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

/** runs the page forced off: whatever they do later isn't kept */
const forgotten = new Set<string>();

/**
 * The page forced off a run that ignored Stop: abort it once more, close its approvals, end its CLI session (a CLI
 * that never answered would refuse the thread's next message as "still working"), and drop it from the saved runs.
 */
export function forgetRun(runId: string): void {
  const run = live.get(runId);
  const snap = run?.snap ?? snapshots.get(runId);
  forgotten.add(runId);
  run?.controller.abort();
  if (snap && !ENDED.has(snap.status)) {
    snap.status = "interrupted";
    snap.endedAt = Date.now();
  }
  for (const [id, pending] of approvals) {
    if (pending.runId === runId) {
      approvals.delete(id);
      pending.resolve({ ok: false });
    }
  }
  if (run?.acp && snap) stopAcpSession(`${snap.botId}:${snap.threadId}`);
  live.delete(runId);
  screenRuns.delete(runId);
  lease.release(runId);
  grants.clear(runId);
  openedIn.delete(runId);
  if (snapshots.delete(runId)) save();
}

/** Voice head start: the words are final, so a held run's waiting steps go on. False for an unknown or unheld run. */
export function releaseHold(runId: string): boolean {
  const hold = live.get(runId)?.hold;
  if (!hold) return false;
  hold.release();
  return true;
}

/** App is quitting: stop everything cleanly so nothing is left "unknown". */
export function cancelAll(): void {
  for (const run of live.values()) run.controller.abort();
  save(true);
}

/**
 * `scope: "window"`: "Allow for this task in this window" — this run's next screen_* steps there skip the card.
 * `scope: "mine"`: "Always allow evil.com" on a held step — added to Your domains and numbers, and this step runs.
 */
export function resolveApproval(approvalId: string, ok: boolean, scope?: "window" | "mine"): boolean {
  const pending = approvals.get(approvalId);
  if (!pending) return false;
  approvals.delete(approvalId);
  if (ok && scope === "window" && pending.window) grants.grant(pending.runId, pending.window);
  if (ok && scope === "mine" && pending.mine?.length) addOutboundMine(pending.mine);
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
  /** the outbound check held this step: the card says why, and may offer "Always allow …" */
  held?: Held,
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
    // an access card shows the reasons too; only an action card offers "Always allow"
    ...(held ? { held: { reasons: held.reasons, ...(!access && held.labels.length ? { allow: held.labels } : {}) } } : {}),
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
    approvals.set(approvalId, { runId: run.snap.runId, threadId: run.snap.threadId, botId: run.snap.botId, access, ...(offer ? { window: offer } : {}), ...(held?.allow.length && !access ? { mine: held.allow } : {}), resolve: done });
    run.controller.signal.addEventListener("abort", onAbort, { once: true });
  });
}

type Decider = "rule" | "default" | "user" | "system";
/**
 * permit's answer; `granted`: run under "Allow for this task in this window", without a card. `held`: why the outbound
 * check held it (for the audit line); `rewrite`: the text check refused it, with what to fix.
 */
type Permitted = { ok: boolean; decidedBy: Decider; unattended?: boolean; thread?: ThreadAccess; asked?: boolean; granted?: boolean; held?: string[]; rewrite?: string[] };

/** A sending step the outbound check holds: the reasons, and what "Always allow" adds (values) and shows (labels). */
interface Held {
  reasons: string[];
  allow: string[];
  labels: string[];
}

// a cloud desktop has nobody to click Approve: actions that would ask are declined, with a reason
let unattended = false;
export function setUnattended(on: boolean): void {
  unattended = on;
}

/** The categories that send something out of the computer: the outbound check looks at these (spec 2026-12-22). */
const SENDING = new Set(["send", "post", "share"]);

/** Keys whose steps stay on this computer or only fetch: nothing goes out that the outbound check could hold. */
const LOCAL_OR_READ = new Set(["web.fetch", "web.search", "browser.open", "data.query", "apps.offer", "workspace.change"]);
/** Tools that type text into a field; it goes out with the click or key after it, and is checked then. */
const TYPING = new Set(["computer_type", "browser_type", "cloud_type"]);
/** Keys that act on a screen or a shell, where typed text waits in a field until something sends it. */
const SCREEN_KEYS = new Set(["computer.act", "browser.act", "cloud.act", "remote.act"]);
/** Shell steps: their links don't count when the command only fetches (fetchOnly()). */
const SHELL_TOOLS = new Set(["cloud_bash"]);

/**
 * The command line a shell step runs: cloud_bash's command, or a CLI agent's (a string, or an argument list, where
 * "bash -lc <line>" and the like run the line). Empty when there's none to read.
 */
function shellLine(input: Record<string, unknown> | undefined): string {
  const c = input?.command;
  if (typeof c === "string") return c;
  if (!Array.isArray(c) || !c.every((x) => typeof x === "string")) return "";
  const args = c as string[];
  if (args.length === 3 && /^(?:\S*[\\/])?(?:bash|sh|zsh|dash|pwsh|powershell|cmd)(?:\.exe)?$/i.test(args[0]!) && /^(?:-l?c|-Command|\/c)$/i.test(args[1]!)) return args[2]!;
  return args.join(" ");
}

/** An api.call step's HTTP method, from its summary ("call_api github: POST api.github.com/…"). */
function apiMethod(what: string): string {
  return what.match(/\b(GET|HEAD|OPTIONS|POST|PUT|PATCH|DELETE)\s/)?.[1] ?? "";
}

/** An app tool's own name ("SLACK_SEARCH_MESSAGES", or the part after "·"), as lowercase words. */
function appToolWords(what: string): string[] {
  const tool = what.trim().split(/\s+/)[0] ?? "";
  return (what.includes("·") ? what.slice(what.lastIndexOf("·") + 1) : tool).toLowerCase().split(/[^a-z0-9]+/);
}

/**
 * Whether a step is checked on the way out (spec fix round, I2): every step but reads, local-only keys (files,
 * memory, Clowder's own setup), plain fetches and app tools that only look things up. A GET's address can carry data
 * out too; that's a follow-up. Typing that doesn't submit is checked when it is sent.
 */
function outboundStep(key: string, tool: string, what: string, preview?: string): boolean {
  if (key.endsWith(".read") || LOCAL_OR_READ.has(key) || key.startsWith("files.") || key.startsWith("memory.")) return false;
  if (key === "api.call" && ["GET", "HEAD", "OPTIONS"].includes(apiMethod(what))) return false;
  if (key.startsWith("mcp.") && appToolWords(what).some((w) => MCP_READ_WORDS.includes(w))) return false;
  if (TYPING.has(tool) && alwaysConfirm(key, what, preview) === null) return false;
  return true;
}

/* ------------------------------------------------ typed text, per screen */

/**
 * Text typed into a field stays there until a click or a key sends it, in this run or a later one: kept per agent and
 * screen (This PC's window, the browser session, the cloud computer), not cleared by reads, and checked with the next
 * click or key step there (spec fix round 2, R3/R4). Old or many entries are dropped (a closed window isn't seen).
 */
const typedText = new Map<string, { texts: string[]; at: number }>();
const TYPED_MAX = 20;
const TYPED_SCREENS = 100;
const TYPED_AGE_MS = 6 * 3600_000;

function typedKey(run: LiveRun, key: string): string {
  const where = key === "computer.act" ? `pc:${screenNow().target}` : key === "browser.act" ? `browser:${run.browserKey}` : key === "cloud.act" ? `cloud:${run.cloud}` : key;
  return `${run.snap.botId}|${where}`;
}

function pendingTyped(run: LiveRun, key: string): string {
  const e = typedText.get(typedKey(run, key));
  if (!e || Date.now() - e.at > TYPED_AGE_MS) return "";
  return e.texts.join("\n");
}

/** A click or a key on a screen (or a step with a risky category): what was typed goes out with it. */
function carriesTyped(key: string, tool: string, category: string | null): boolean {
  if (!SCREEN_KEYS.has(key) || SHELL_TOOLS.has(tool)) return false;
  if (TYPING.has(tool)) return category !== null;
  return category !== null || /click|drag|_key$|_keys$/.test(tool);
}

/** After a screen step ran: typing adds to what waits in the field; a click or key that carries it sends it. */
function noteTyping(run: LiveRun, key: string, tool: string, what: string, preview: string | undefined, input: Record<string, unknown>): void {
  if (!SCREEN_KEYS.has(key)) return;
  const k = typedKey(run, key);
  if (carriesTyped(key, tool, alwaysConfirm(key, what, preview))) {
    typedText.delete(k);
    return;
  }
  if (!TYPING.has(tool) || typeof input.text !== "string") return;
  const before = typedText.get(k);
  const texts = [...(before && Date.now() - before.at <= TYPED_AGE_MS ? before.texts : []), input.text.slice(0, 20_000)].slice(-TYPED_MAX);
  typedText.delete(k);
  typedText.set(k, { texts, at: Date.now() });
  while (typedText.size > TYPED_SCREENS) typedText.delete(typedText.keys().next().value!);
}

/** tests only: forget typed text */
export function clearTypedForTests(): void {
  typedText.clear();
}

/**
 * Ask the permission engine about one action; `ask` shows an approval card.
 * Shared by model tools and CLI agents' permission requests (`input`: a CLI request's full raw input; `kind`: its ACP
 * tool kind, when given).
 *
 * Every step that could send something out is checked in code first (src/lib/outboundCheck.ts): a sending step's broken
 * text is refused once so the agent rewrites it, and a link, address or number that isn't the user's, a request for
 * money, or a copy of the agent's instructions turns a step that would run without a card into one that asks
 * (declined on the cloud desktop). A click or key on a screen is checked with what was typed before it; a shell
 * command's links unless it only fetches.
 */
async function permit(run: LiveRun, key: string, what: string, preview?: string, control?: number, input?: Record<string, unknown>, kind?: string): Promise<Permitted> {
  // a "deny" in Permissions, or a thread set to No access where that decides (a step Permissions would ask about),
  // answers first: no rewrite is asked for a step that won't run. An allowed step goes on to the check.
  const rule = check(run.snap.botId, key).decision;
  // a CLI agent's request is categorised on its full raw input, not the card's cut-down preview: a delete or a
  // payment past the preview's end still asks (fix round 3, F5)
  const full = key.startsWith("cli.") && input ? JSON.stringify(input) : preview;
  if (rule === "deny" || (threadAccess(run.snap.threadId) === "none" && rule === "ask")) return decide(run, key, what, preview, control, undefined, full);
  const tool = what.trim().split(/\s+/)[0] ?? "";
  if (!outboundStep(key, tool, what, preview)) return decide(run, key, what, preview, control, undefined, full);
  const category = alwaysConfirm(key, what, full);
  // a click or key sends what was typed into the field before it
  const typed = carriesTyped(key, tool, category) ? pendingTyped(run, key) : "";
  const cli = key.startsWith("cli.");
  const text = [cli ? cliCommandText(what, input ? JSON.stringify(input) : preview) : "", stepText(preview, input), typed].filter(Boolean).join("\n");
  // the text check is for messages: only a sending step's body and subject (or what it types and sends)
  const sending = !!category && SENDING.has(category);
  const broken = sending ? textFindings([messageText(preview, input), typed].filter(Boolean).join("\n"), { body: bodyFields(input) }).map(textReason) : [];
  // the first broken text in a run goes back to the agent to rewrite; after that, a person decides
  if (broken.length && ++run.textFails === 1) return { ok: false, decidedBy: "system", rewrite: broken };
  // a saved API key's own address is where this call is meant to go
  const bound = key === "api.call" ? keyOrigin(String(input?.key ?? "")) : null;
  // a shell command (or a CLI agent's) names hosts it fetches from all the time: they don't count when every command in
  // it only fetches (git clone, npm install, curl GET…); a CLI agent's file edit stays on this computer, so its links
  // don't count either
  const shell = SHELL_TOOLS.has(tool) || (cli && (kind === "execute" || CLI_SHELL_TOOL.test(tool) || typeof input?.command === "string" || Array.isArray(input?.command)));
  // the agent's own word for the request ("edit", "read") first; else its exact file tool names
  const local = cli && (kind ? kind === "edit" || kind === "read" : CLI_LOCAL_TOOL.test(tool));
  const contacts = shell ? !fetchOnly(shellLine(input)) : !local;
  const found = outboundFindings({ text, mine: mergeMine(run.own, outboundMine(), ...(bound ? [mineLine(bound)] : [])), system: run.echo, contacts });
  const reasons = [...broken.map((b) => `the text has ${b}`), ...found.map(findingReason)];
  if (!reasons.length) return decide(run, key, what, preview, control, undefined, full);
  // "Always allow" only when every reason is a link, address or number it would allow: never for money, a copy of the
  // instructions, broken text or a step too long to check, which it would approve without settling
  const offer = !broken.length && found.every((f) => "allow" in f) ? found.filter((f): f is Extract<Finding, { allow: string }> => "allow" in f) : [];
  const held: Held = { reasons, allow: offer.map((f) => f.allow), labels: offer.map((f) => f.label) };
  return { ...(await decide(run, key, what, preview, control, held, full)), held: reasons };
}

/**
 * The permission decision for one action. `held`: the outbound check's reasons, shown on a card that comes anyway, and
 * turning an answer that would run without asking into a card (or a decline, on the cloud desktop). `full`: the text the
 * step is categorised on, when it's more than the preview (a CLI agent's whole raw input).
 */
async function decide(run: LiveRun, key: string, what: string, preview?: string, control?: number, held?: Held, full = preview): Promise<Permitted> {
  /** an answer that would run without a card: held steps ask instead */
  const unasked = (p: Permitted): Permitted | Promise<Permitted> => (held && p.ok ? holdStep(run, key, what, preview, held) : p);
  const verdict = check(run.snap.botId, key);
  // a "deny" in Permissions always wins, whatever the thread allows
  if (verdict.decision === "deny") return { ok: false, decidedBy: verdict.source };
  // PC vision mode: an acting screen_* step offers "Allow for this task in this window" on its card
  const handle = actingWindow(key, what);
  if (handle) grants.switched(run.snap.runId, handle);
  if (handle && grants.allows(run.snap.runId, handle)) return permitGranted(run, key, what, preview, control, held);
  // "Hey Chief": paying and deleting always ask; Strict also asks before sending, posting, sharing, settings
  // and buttons that commit (spec 2026-12-19-voice-approval-modes)
  const category = run.voice ? alwaysConfirm(key, what, full) : null;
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
  if (verdict.decision === "allow" && !forced) return unasked({ ok: true, decidedBy: verdict.source });
  if (run.voice) {
    const level = threadAccess(run.snap.threadId);
    const step = voiceDecision(level, !!forced, key, run.voice === "chief");
    // a teammate with no level yet: its access card, as any thread (below)
    if (step === "ask-thread") return permitByThread(run, key, what, preview, 0, held);
    if (step !== "ask-action") return unasked({ ok: step === "allow", decidedBy: "user", thread: level });
    if (unattended) return { ok: false, decidedBy: "system", unattended: true };
    // Strict: an Enter, a typed line or an unnamed click: a fast model may settle it (anything unsure still asks)
    if (forced && !judged) {
      const v = await judgeStep(mode);
      // stopped while the judge was asked: no card after Stop (its wait would never end)
      const next = riskOutcome(v, run.controller.signal.aborted);
      logJudged(v, next === "go");
      if (next === "stop") return { ok: false, decidedBy: "system" };
      if (next === "go") return unasked({ ok: true, decidedBy: "system" });
    }
    const r = await waitForUser(run, key, what, preview, false, forced ?? undefined, handle, held);
    return { ok: r.ok, decidedBy: run.controller.signal.aborted ? "system" : "user", asked: r.ok };
  }
  return permitByThread(run, key, what, preview, handle, held);
}

/** A held sending step that would have run without a card: the card, with the reasons (nobody to ask: declined). */
async function holdStep(run: LiveRun, key: string, what: string, preview: string | undefined, held: Held): Promise<Permitted> {
  if (unattended) return { ok: false, decidedBy: "system", unattended: true };
  const r = await waitForUser(run, key, what, preview, false, undefined, 0, held);
  return { ok: r.ok, decidedBy: run.controller.signal.aborted ? "system" : "user", asked: r.ok };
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
async function permitGranted(run: LiveRun, key: string, what: string, preview?: string, control?: number, held?: Held): Promise<Permitted> {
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
  if (next.step === "run") return held ? holdStep(run, key, what, preview, held) : { ok: true, decidedBy: "user", granted: true };
  if (unattended) return { ok: false, decidedBy: "system", unattended: true };
  const r = await waitForUser(run, key, what, preview, false, next.confirm, 0, held);
  return { ok: r.ok, decidedBy: run.controller.signal.aborted ? "system" : "user", asked: r.ok };
}

/** The thread's access level answers before anyone is asked. */
async function permitByThread(run: LiveRun, key: string, what: string, preview?: string, windowHandle = 0, held?: Held): Promise<Permitted> {
  for (;;) {
    const level = threadAccess(run.snap.threadId);
    const step = accessDecision(level, key);
    if (step === "allow" && held) return holdStep(run, key, what, preview, held);
    if (step === "allow" || step === "deny") return { ok: step === "allow", decidedBy: "user", thread: level };
    if (unattended) return { ok: false, decidedBy: "system", unattended: true };
    // no level yet: this card asks once for the whole thread; with a level, it asks about this action
    const r = await waitForUser(run, key, what, preview, step === "ask-thread", undefined, windowHandle, held);
    if (r.level === undefined) return { ok: r.ok, decidedBy: run.controller.signal.aborted ? "system" : "user", asked: r.ok };
    // a level was just chosen: decide this action under it (semi-governed may still ask about it)
  }
}

/** Clowder tools a CLI agent isn't offered: it reads and writes files itself. */
const CLI_HAS_ITS_OWN = new Set(["list_files", "read_file", "write_file", "fetch_url"]);

/** What the agent is told when the text check refused a sending step: exactly what failed, so it can rewrite it. */
function rewriteText(reasons: string[]): string {
  return `Not sent: the text has ${reasons.join("; ")}. Clowder checks text before it goes out. Rewrite it with the real content (fill in or remove every placeholder, write as yourself, not as an AI, no filler text) and try again. If you can't fill something in, ask the user instead of sending.`;
}

/** Words in an app tool's name that say it only looks things up. */
const MCP_READ_WORDS = ["search", "list", "get", "fetch", "read", "find", "query", "describe"];
/** Keys whose steps change or send something by what they are. */
const ACTING_KEYS = new Set(["files.write", "browser.act", "cloud.act", "remote.act", "workspace.change"]);

/**
 * A step that acts (spec fix round, I3): a run that fails after one isn't retried on a backup model. Sends, deletes,
 * payments and the rest by their words; file writes, screen and shell actions (not focusing a window), Clowder's own
 * setup, CLI agents' requests, API calls other than GET or HEAD, and app tools whose name isn't a lookup.
 * Reads, opening a page, offering an app connection and memory notes don't count.
 */
function acting(key: string, what: string, preview?: string): boolean {
  if (key === "workspace.change") return true;
  if (key.endsWith(".read") || key.startsWith("memory.") || LOCAL_OR_READ.has(key) || key === "files.list") return false;
  if (alwaysConfirm(key, what, preview) !== null) return true;
  const tool = what.trim().split(/\s+/)[0] ?? "";
  if (ACTING_KEYS.has(key) || key.startsWith("cli.")) return true;
  if (key === "computer.act") return tool !== "computer_focus";
  if (key === "api.call") return !["GET", "HEAD", "OPTIONS"].includes(apiMethod(what));
  if (key.startsWith("mcp.")) {
    const name = (what.includes("·") ? what.slice(what.lastIndexOf("·") + 1) : tool).toLowerCase().split(/[^a-z0-9]+/);
    return !name.some((w) => MCP_READ_WORDS.includes(w));
  }
  return false;
}

/** What the agent is told when a command is on the never-run list (src/host/blockedCommands.ts). */
function refusedText(why: string): string {
  return `Refused: Clowder never runs this command, because ${why}, whatever the permissions. Don't retry it or work around it (no other command, script or tool that does the same). Tell the user what you wanted to do and why; they can run it themselves if they really mean to.`;
}

/** Text from outside Clowder (pages, apps, screens, files…) goes to the model inside <outside-data>; Clowder's own notes don't. */
function shielded(tool: HostTool, key: string, input: Record<string, unknown>, outcome: ToolOutcome): ToolOutcome {
  // an app's or MCP server's own summary names the source ("Notion · search"); other tools' summaries may read the screen
  const named = key.startsWith("mcp.") || key.startsWith("apps.") ? { describe: tool.describe(input) } : {};
  // a new random id for every result, so one result can't guess another's closing tag
  return shieldOutcome(outcome, { key, name: tool.name, input, ...named }, newOutsideId());
}

/**
 * Run a tool and wrap what it answered. An MCP server's or app's error, thrown instead of answered, is that server's
 * own words: it comes back as a failed result with the words wrapped (not thrown, so they never reach the model bare).
 */
async function runShielded(tool: HostTool, run: LiveRun, key: string, input: Record<string, unknown>, go: () => Promise<ToolOutcome>): Promise<ToolOutcome> {
  let outcome: ToolOutcome;
  try {
    outcome = await go();
  } catch (error) {
    if (!(key.startsWith("mcp.") || key.startsWith("apps.")) || run.controller.signal.aborted) throw error;
    const message = error instanceof Error ? error.message : String(error);
    return { text: "Tool failed: " + wrapOutside(message, newOutsideId(), outsideSource({ key, name: tool.name, input, describe: tool.describe(input) }) ?? "app"), isError: true };
  }
  return shielded(tool, key, input, outcome);
}

/** Put the permission check, the audit trail and the outside-data wrapper around one tool. */
function guard(tool: HostTool, run: LiveRun): HostTool {
  const key = tool.key ?? toolKeyFor(tool.name, tool.mcpServerId);
  const checked = guardStep(tool, run, key);
  if (!key.startsWith("computer.")) return { ...checked, run: (input, ctx) => runShielded(tool, run, key, input, () => checked.run(input, ctx)) };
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
          // the window's text is wrapped; Clowder's note about the swap sits outside the wrapper
          let shown = shielded(tool, key, input, outcome);
          if (swap && !outcome.isError) shown = { ...shown, text: `There's no open window ${String(asked)}, so this is the one you just opened, ${swap}. Next time use the number computer_open gave you, or leave the window out.\n\n${shown.text}` };
          return { ...shown, detail: outcome.detail ?? detail };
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
      // voice head start: until the words are final only reads that need no card run; the rest waits here, before
      // the screen lease, the card, the risk judge and the audit log (src/host/hold.ts). A held screen read takes the
      // free screen for this one step without waiting in line (marked as its last user, as any read), then gives it back.
      const gate =
        run.hold?.open === false
          ? await gateStep({
              hold: run.hold,
              signal: run.controller.signal,
              key,
              verdict: check(snap.botId, key).decision,
              level: threadAccess(snap.threadId),
              chief: run.voice === "chief",
              voice: !!run.voice,
              // a read whose words always ask (a query that deletes…) would raise a card or the risk judge: it waits too
              confirm: run.voice ? alwaysConfirm(key, what, tool.preview?.(input)) : null,
              runId: snap.runId,
              name: run.name,
              lease,
            })
          : "go";
      if (gate === "stopped") return { text: "Stopped.", stopped: true };
      try {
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
          const { ok, decidedBy, unattended: nobody, thread, asked, granted, held, rewrite } = await permit(run, key, what, tool.preview?.(input), typeof input.control === "number" ? input.control : undefined, input);
          let how = granted ? " (allowed for this window)" : thread ? ` (thread: ${thread === "full" ? "full access" : thread === "semi" ? "semi-governed" : "no access"})` : "";
          // the outbound check's hold, and why, on the step's own audit line
          if (held) how += ` (held: ${held.join(" · ")})`;
          if (rewrite) how += ` (not sent: the text has ${rewrite.join(" · ")})`;
          const base = { kind: "tool" as const, runId: snap.runId, agentId: snap.botId, threadId: snap.threadId, tool: key, summary: what + how };
          if (!ok) {
            record({ ...base, decision: "deny", decidedBy, outcome: run.controller.signal.aborted ? "cancelled" : "denied" });
            if (rewrite) return { text: rewriteText(rewrite), denied: true };
            if (nobody && held)
              return {
                text: `This was held because: ${held.join("; ")}. Nobody can approve it on the cloud desktop, so it was NOT sent. Don't retry it or work around it. Finish what you can and tell the user exactly what you wanted to send and where, so they can send it themselves or add the domain or number in Settings → Permissions → Your domains and numbers.`,
                denied: true,
              };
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
          // an acting step is about to run: if the run fails after this, it isn't retried on a backup model
          if (acting(key, what, tool.preview?.(input))) run.acted.push(what.slice(0, 160));
          const started = Date.now();
          try {
            const exec = () => tool.run(input, ctx);
            const outcome = key === "computer.act" && !OWN_TARGET.has(tool.name) ? await actingOnScreen(tool.name === "computer_click" || tool.name.startsWith("screen_") ? "pointer" : "keys", exec) : await exec();
            if (leased) {
              lease.touch(snap.runId);
              screenOwner.used(who);
            }
            record({ ...base, decision: "allow", decidedBy, outcome: outcome.isError ? "error" : "ok", durationMs: Date.now() - started });
            if (!outcome.isError && !outcome.held && !outcome.denied) noteTyping(run, key, tool.name, what, tool.preview?.(input), input);
            return prepared ? { ...outcome, detail: tool.describe(input) } : outcome;
          } catch (error) {
            record({ ...base, decision: "allow", decidedBy, outcome: "error", summary: `${what}: ${error instanceof Error ? error.message : String(error)}`, durationMs: Date.now() - started });
            throw error;
          }
        } finally {
          if (leased) lease.end(snap.runId);
        }
      } finally {
        // guard()'s inOrder already runs one computer.* step of a run at a time; this never cuts into another anyway
        if (gate === "go-brief") lease.releaseIfIdle(snap.runId);
      }
    },
  };
}

/* ----------------------------------------------------------------- runs */

/**
 * The user's own messages in a run (newest kept when there are many): the page's `own` list, of what they typed.
 * An automation's data (a webhook body, an external watch's events) is cut off: someone else wrote it.
 */
function ownTexts(req: RunRequest): string[] {
  // no list: nothing is the user's own (user-role turns also hold teammates' answers and automations' data)
  const list = Array.isArray(req.own) ? req.own : [];
  const out: string[] = [];
  let size = 0;
  for (const t of list.filter((x): x is string => typeof x === "string").reverse()) {
    if (size > 200_000 || out.length >= 300) break;
    const words = ownWords(t).slice(0, 20_000);
    out.push(words);
    size += words.length;
  }
  return out;
}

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
  // a CLI agent's steps can't be held: a held request for one is refused, never run unheld
  if (heldRefused(incoming)) throw new Error("A CLI agent can't run held.");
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
  const run: LiveRun = {
    snap,
    controller,
    model: acp ? acp.preset : req.modelId,
    ...(acp ? { acp: true as const } : {}),
    ...(req.voice === "chief" || req.voice === "teammate" ? { voice: req.voice } : {}),
    ...(typeof req.botName === "string" ? { name: req.botName.slice(0, 80) } : {}),
    // what the user typed and wrote as the agent's instructions count as theirs to send (spec 2026-12-22-outbound-check-design).
    // Not the whole system prompt: memory, lessons and teammates' recent messages in it can be written by others.
    own: mineFrom([...ownTexts(req), typeof req.ownInstructions === "string" ? req.ownInstructions.slice(0, 100_000) : ""]),
    echo: echoIndex(String(req.system ?? "")),
    textFails: 0,
    acted: [],
    browserKey: typeof req.tools?.browserKey === "string" ? req.tools.browserKey : "shared",
    cloud: typeof req.tools?.cloud === "string" ? req.tools.cloud : "",
  };
  // voice runs judge unclear steps; typed runs only use it after "Allow for this task in this window" (permitGranted)
  const judge = validRiskJudge(req.riskJudge);
  if (judge) run.riskJudge = judge;
  if (incoming.held === true) run.hold = createHold();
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
        const { tools } = await runDeps.tools({ ...req, tools: { ...req.tools, web: false } }, "openai", files, controller.signal).catch(() => ({ tools: [] as HostTool[] }));
        const offered = tools
          .filter((t) => !CLI_HAS_ITS_OWN.has(t.name))
          .map((t) => guard(t, run))
          .filter((t) => check(req.botId, t.key ?? toolKeyFor(t.name, t.mcpServerId)).decision !== "deny");
        const onTool = (activity: ToolActivity) => emit(snap, { type: "tool", runId: req.runId, activity });
        let calls = 0;
        result = await runDeps.acp(req, acp, {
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
          permit: async (what, preview, raw, kind) => {
            const key = `cli.${acp.preset}`;
            // the full raw input, not the card's cut-down preview: a long command must be read to its end
            const full = raw === undefined ? preview : JSON.stringify(raw);
            const refused = blockedCommand(cliCommandText(what, full));
            if (refused) {
              record({ kind: "tool", runId: req.runId, agentId: req.botId, threadId: req.threadId, tool: key, decision: "deny", decidedBy: "system", outcome: "denied", summary: `${what} (refused: ${refused})` });
              return false;
            }
            const verdict = await permit(run, key, what, preview, undefined, raw && typeof raw === "object" ? (raw as Record<string, unknown>) : raw === undefined ? undefined : { input: raw }, kind);
            record({ kind: "tool", runId: req.runId, agentId: req.botId, threadId: req.threadId, tool: key, decision: verdict.ok ? "allow" : "deny", decidedBy: verdict.decidedBy, outcome: verdict.ok ? "ok" : "denied", summary: what });
            if (verdict.ok) run.acted.push(what.slice(0, 160));
            return verdict.ok;
          },
        });
      } else {
        const { set, tools } = await runDeps.tools(req, protocol!, files, controller.signal).catch(() => ({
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
        result = await runDeps.chat({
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
      // a provider's error can echo the request back: no keys in what the page shows
      emit(snap, { type: "error", runId: req.runId, message: redact(e.message), detail: e.detail === undefined ? undefined : redact(e.detail), aborted, ...(run.acted.length ? { acted: run.acted.slice(0, 8) } : {}) });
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
