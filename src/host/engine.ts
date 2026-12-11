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
import {
  accessDecision,
  THREAD_ACCESS,
  toolKeyFor,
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

interface LiveRun {
  snap: RunSnapshot;
  controller: AbortController;
  model: string;
}

const live = new Map<string, LiveRun>();
/** finished runs the page hasn't confirmed yet, plus the live ones' snapshots */
const snapshots = new Map<string, RunSnapshot>();
/** a pending approval; an access card resolves with the level chosen for its thread */
const approvals = new Map<string, { runId: string; threadId: string; botId: string; access: boolean; resolve: (r: { ok: boolean; level?: ThreadAccess }) => void }>();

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

export function resolveApproval(approvalId: string, ok: boolean): boolean {
  const pending = approvals.get(approvalId);
  if (!pending) return false;
  approvals.delete(approvalId);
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

function waitForUser(run: LiveRun, tool: string, summary: string, preview: string | undefined, access = false): Promise<{ ok: boolean; level?: ThreadAccess }> {
  const approvalId = `ap-${randomUUID()}`;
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
    approvals.set(approvalId, { runId: run.snap.runId, threadId: run.snap.threadId, botId: run.snap.botId, access, resolve: done });
    run.controller.signal.addEventListener("abort", onAbort, { once: true });
  });
}

type Decider = "rule" | "default" | "user" | "system";

// a cloud desktop has nobody to click Approve: actions that would ask are declined, with a reason
let unattended = false;
export function setUnattended(on: boolean): void {
  unattended = on;
}

/**
 * Ask the permission engine about one action; `ask` shows an approval card.
 * Shared by model tools and CLI agents' permission requests.
 */
async function permit(run: LiveRun, key: string, what: string, preview?: string): Promise<{ ok: boolean; decidedBy: Decider; unattended?: boolean; thread?: ThreadAccess }> {
  const verdict = check(run.snap.botId, key);
  // a "deny" in Permissions always wins, whatever the thread allows
  if (verdict.decision === "deny") return { ok: false, decidedBy: verdict.source };
  if (verdict.decision === "allow") return { ok: true, decidedBy: verdict.source };
  // the thread's access level answers before anyone is asked
  for (;;) {
    const level = threadAccess(run.snap.threadId);
    const step = accessDecision(level, key);
    if (step === "allow" || step === "deny") return { ok: step === "allow", decidedBy: "user", thread: level };
    if (unattended) return { ok: false, decidedBy: "system", unattended: true };
    // no level yet: this card asks once for the whole thread; with a level, it asks about this action
    const r = await waitForUser(run, key, what, preview, step === "ask-thread");
    if (r.level === undefined) return { ok: r.ok, decidedBy: run.controller.signal.aborted ? "system" : "user" };
    // a level was just chosen: decide this action under it (semi-governed may still ask about it)
  }
}

/** Clowder tools a CLI agent isn't offered: it reads and writes files itself. */
const CLI_HAS_ITS_OWN = new Set(["list_files", "read_file", "write_file", "fetch_url"]);

/** Put the permission check and audit trail around one tool. */
function guard(tool: HostTool, run: LiveRun): HostTool {
  const key = tool.key ?? toolKeyFor(tool.name, tool.mcpServerId);
  return {
    ...tool,
    run: async (input, ctx): Promise<ToolOutcome> => {
      const { snap } = run;
      const what = `${tool.name} ${tool.describe(input)}`.trim();
      const { ok, decidedBy, unattended: nobody, thread } = await permit(run, key, what, tool.preview?.(input));
      const how = thread ? ` (thread: ${thread === "full" ? "full access" : thread === "semi" ? "semi-governed" : "no access"})` : "";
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
      const started = Date.now();
      try {
        const outcome = await tool.run(input, ctx);
        record({ ...base, decision: "allow", decidedBy, outcome: outcome.isError ? "error" : "ok", durationMs: Date.now() - started });
        return outcome;
      } catch (error) {
        record({ ...base, decision: "allow", decidedBy, outcome: "error", summary: `${what}: ${error instanceof Error ? error.message : String(error)}`, durationMs: Date.now() - started });
        throw error;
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
  const run: LiveRun = { snap, controller, model: acp ? acp.preset : req.modelId };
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
