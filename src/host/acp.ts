/// <reference types="node" />
/**
 * CLI agents as teammates, over the Agent Client Protocol (ACP v1:
 * newline-delimited JSON-RPC on the CLI's stdin/stdout).
 *
 * Each Clowder thread backed by a CLI agent keeps one CLI process and one ACP
 * session while it's in use; an idle one is stopped after 15 minutes (as
 * Cloudroom sleeps idle harnesses) and the next message starts a fresh
 * session primed with the thread so far. The CLI keeps its own agent loop,
 * tools and login. Whenever it asks permission (session/request_permission)
 * the request goes through Clowder's permission engine under `cli.<preset>`.
 *
 * Clowder's own tools (browser, computer, memory, canvases, apps, the user's
 * MCP servers) reach the CLI as an MCP server named "clowder" (mcpBridge.ts).
 * Each call runs inside the current run: same permission checks, audit log
 * and tool chips as a model agent. A session whose tool set changes restarts.
 *
 * Security: the page can't name an arbitrary program for the main process to
 * run. Built-in presets run as listed; any other command needs a native
 * confirmation dialog the first time, remembered by a hash of its exact text.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { app, dialog, BrowserWindow } from "electron";
import { isVoiceCaptureWindow } from "./voiceListen";
import { isOverlayWindow } from "./overlayWindows";
import { isTakeoverWindow } from "./takeoverOverlay";
import { isVoicePillWindow } from "./voicePill";
import type { ToolOutcome } from "../lib/tools";
import type { ToolActivity } from "../types";
import { clowderMcpServer, stopMcpBridge } from "./mcpBridge";
import { cliFailure } from "./acpErrors";
import { ProviderError } from "../lib/llm";
import type { HostTool } from "./tools";
import { ACP_PRESETS, type AcpEngine, type RunRequest, type RunResult } from "./protocol";

const PROTOCOL_VERSION = 1;
const IDLE_MS = 15 * 60_000;

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
}

interface RunHandlers {
  onText: (delta: string) => void;
  onTool: (activity: ToolActivity) => void;
  /** `raw`: the request's whole input (the preview is cut down for the card) */
  /** `kind`: the request's ACP tool kind ("edit", "read", "execute"…), when the agent gave one */
  permit: (what: string, preview?: string, raw?: unknown, kind?: string) => Promise<boolean>;
  /** runs one of Clowder's tools inside this run (checked, logged, shown as a chip) */
  runTool: (name: string, input: Record<string, unknown>) => Promise<ToolOutcome>;
}

interface Session {
  key: string;
  command: string;
  proc: ChildProcessWithoutNullStreams;
  sessionId: string;
  pending: Map<number, Pending>;
  nextId: number;
  stderr: string;
  idle?: NodeJS.Timeout;
  /** the run currently using this session */
  handlers?: RunHandlers;
  primed: boolean;
  /** tool call titles: updates often omit them */
  titles: Map<string, string>;
  /** Clowder's tools offered to this session, and their names joined (to spot a change) */
  tools: HostTool[];
  toolSet: string;
  /** the CLI's own chips for calls to Clowder's tools (Clowder shows its own) */
  ours: Set<string>;
  releaseMcp?: () => void;
}

export interface AcpRunContext extends RunHandlers {
  signal: AbortSignal;
  cwd: string | null;
  /** Clowder's tools for this agent, already behind the permission engine */
  tools: HostTool[];
}

const toolSetOf = (tools: HostTool[]) => tools.map((t) => t.name).sort().join(",");

const sessions = new Map<string, Session>();

/* -------------------------------------------------------------- approval */

function allowedFile(): string {
  return path.join(app.getPath("userData"), "cli-agents.json");
}

function approvedCommands(): string[] {
  try {
    return (JSON.parse(fs.readFileSync(allowedFile(), "utf8")) as { approved?: string[] }).approved ?? [];
  } catch {
    return [];
  }
}

async function ensureApproved(engine: AcpEngine): Promise<string> {
  const command = String(engine.command ?? "").trim();
  if (!command || command.length > 400 || /[\r\n\0]/.test(command)) throw new Error("That CLI command isn't valid.");
  const preset = ACP_PRESETS[engine.preset];
  if (preset && preset.command === command) return command;
  const hash = createHash("sha256").update(command).digest("hex");
  if (approvedCommands().includes(hash)) return command;
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows().find((w) => !isVoiceCaptureWindow(w) && !isTakeoverWindow(w) && !isVoicePillWindow(w) && !isOverlayWindow(w));
  const options = {
    type: "warning" as const,
    buttons: ["Run it", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    title: "Run a CLI agent?",
    message: "An agent wants to start this program on your computer:",
    detail: `${command}\n\nIt runs with your user account in the agent's working folder and can use its own tools. Only allow programs you trust.`,
  };
  const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
  if (response !== 0) throw new Error("You didn't allow this CLI command.");
  fs.writeFileSync(allowedFile(), JSON.stringify({ approved: [...approvedCommands(), hash] }), { encoding: "utf8", mode: 0o600 });
  return command;
}

/* --------------------------------------------------------------- process */

function workingFolder(cwd: string | null, botId: string): string {
  if (cwd && fs.existsSync(cwd)) return cwd;
  const own = path.join(app.getPath("userData"), "agent-folders", botId.replace(/[^A-Za-z0-9_-]/g, "_"));
  fs.mkdirSync(own, { recursive: true });
  return own;
}

function send(s: Session, message: unknown): void {
  try {
    s.proc.stdin.write(`${JSON.stringify(message)}\n`);
  } catch {
    /* process already gone; its exit handler reports it */
  }
}

function request<T>(s: Session, method: string, params: unknown): Promise<T> {
  const id = s.nextId++;
  return new Promise<T>((resolve, reject) => {
    s.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    send(s, { jsonrpc: "2.0", id, method, params });
  });
}

function stop(s: Session, reason: string): void {
  clearTimeout(s.idle);
  s.releaseMcp?.();
  if (sessions.get(s.key) === s) sessions.delete(s.key);
  for (const p of s.pending.values()) p.reject(new Error(reason));
  s.pending.clear();
  try {
    s.proc.stdin.end();
    s.proc.kill();
  } catch {
    /* already gone */
  }
}

function toolStatus(status?: string): ToolActivity["status"] {
  if (status === "completed") return "done";
  if (status === "failed") return "error";
  return "running";
}

/**
 * Is this CLI tool call one of Clowder's own tools? Claude Code titles them
 * "clowder: <tool>", others "mcp__clowder__<tool>"; later updates for the same
 * call often carry no title, so the id is remembered.
 */
function isOurs(s: Session, id: unknown, title: unknown): boolean {
  const key = typeof id === "string" ? id : "";
  if (typeof title === "string" && /^clowder[:\s]|mcp__clowder__/i.test(title.trim())) {
    if (key) s.ours.add(key);
    return true;
  }
  return !!key && s.ours.has(key);
}

/** Requests the CLI sends to us. */
async function onRequest(s: Session, id: number | string, method: string, params: Record<string, unknown>): Promise<void> {
  if (method === "session/request_permission") {
    const call = (params.toolCall ?? {}) as { toolCallId?: string; title?: string; kind?: string; rawInput?: unknown };
    const options = (params.options ?? []) as { optionId: string; kind?: string }[];
    const what = String(call.title || call.kind || "an action").slice(0, 200);
    const preview = call.rawInput === undefined ? undefined : JSON.stringify(call.rawInput, null, 2).slice(0, 1200);
    // Clowder's own tools are checked by Clowder when they run: don't ask twice.
    // (A CLI could mislabel a call, but a CLI that lies could also just not ask.)
    const ours = isOurs(s, call.toolCallId, call.title);
    const ok = ours ? !!s.handlers : s.handlers ? await s.handlers.permit(what, preview, call.rawInput, typeof call.kind === "string" ? call.kind : undefined) : false;
    // never pick an "always" option on the user's behalf
    const choice =
      options.find((o) => o.kind === (ok ? "allow_once" : "reject_once")) ??
      options.find((o) => (ok ? /^allow/ : /^reject/).test(o.kind ?? ""));
    send(s, { jsonrpc: "2.0", id, result: { outcome: choice ? { outcome: "selected", optionId: choice.optionId } : { outcome: "cancelled" } } });
    return;
  }
  // file system and terminal access weren't offered in initialize
  send(s, { jsonrpc: "2.0", id, error: { code: -32601, message: `${method} isn't supported by Clowder` } });
}

function onUpdate(s: Session, params: Record<string, unknown>): void {
  const update = (params.update ?? {}) as Record<string, unknown>;
  const h = s.handlers;
  if (!h) return;
  if (update.sessionUpdate === "agent_message_chunk") {
    const content = update.content as { type?: string; text?: string } | undefined;
    if (content?.type === "text" && content.text) h.onText(content.text);
  } else if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
    const id = String(update.toolCallId ?? "");
    if (!id) return;
    // a call to Clowder's own tools: Clowder already shows a chip for it
    if (isOurs(s, id, update.title)) return;
    if (typeof update.title === "string" && update.title) s.titles.set(id, update.title.slice(0, 80));
    const activity: ToolActivity = {
      id,
      name: s.titles.get(id) ?? String(update.kind ?? "tool").slice(0, 80),
      status: toolStatus(update.status as string | undefined),
    };
    if (typeof update.kind === "string") activity.detail = update.kind;
    h.onTool(activity);
  }
}

async function open(key: string, command: string, cwd: string, tools: HostTool[]): Promise<Session> {
  const proc = spawn(command, {
    cwd,
    // npx and most CLIs are .cmd shims on Windows, which need a shell; the
    // command is a preset or one the user confirmed in a native dialog
    shell: true,
    windowsHide: true,
    env: { ...process.env, NO_COLOR: "1" },
  }) as ChildProcessWithoutNullStreams;
  const s: Session = {
    key,
    command,
    proc,
    sessionId: "",
    pending: new Map(),
    nextId: 1,
    stderr: "",
    primed: false,
    titles: new Map(),
    tools,
    toolSet: toolSetOf(tools),
    ours: new Set(),
  };
  let buffer = "";
  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      let msg: { id?: number | string; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { message?: string } };
      try {
        msg = JSON.parse(line);
      } catch {
        continue; // a CLI printing a banner on stdout
      }
      if (msg.method && msg.id !== undefined) void onRequest(s, msg.id, msg.method, msg.params ?? {});
      else if (msg.method === "session/update") onUpdate(s, msg.params ?? {});
      else if (msg.id !== undefined) {
        const p = s.pending.get(Number(msg.id));
        if (!p) continue;
        s.pending.delete(Number(msg.id));
        // the data sometimes holds the real reason behind a stock "Internal error"
        if (msg.error) p.reject(Object.assign(new Error(msg.error.message ?? "CLI agent error"), { data: (msg.error as { data?: unknown }).data }));
        else p.resolve(msg.result);
      }
    }
  });
  proc.stderr.setEncoding("utf8");
  proc.stderr.on("data", (chunk: string) => {
    s.stderr = (s.stderr + chunk).slice(-2_000);
  });
  proc.on("error", (error) => stop(s, `Couldn't start the CLI: ${error.message}`));
  proc.on("exit", (code) => {
    const tail = s.stderr.trim().split("\n").slice(-3).join(" ");
    stop(s, `The CLI agent stopped (exit ${code ?? "?"}).${tail ? ` ${tail}` : ""}`);
  });

  await request(s, "initialize", {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: { name: "Clowder", version: app.getVersion() },
  });
  const mcpServers: unknown[] = [];
  if (tools.length) {
    const mcp = await clowderMcpServer({
      tools: () => s.tools,
      call: (name, input) => s.handlers?.runTool(name, input) ?? null,
    });
    s.releaseMcp = mcp.release;
    mcpServers.push(mcp.entry);
  }
  const created = await request<{ sessionId?: string }>(s, "session/new", { cwd, mcpServers });
  if (!created?.sessionId) throw new Error("The CLI agent didn't open a session.");
  s.sessionId = created.sessionId;
  // another run in this thread opened one meanwhile: keep that one, and end this child
  const other = sessions.get(key);
  if (other && other !== s) {
    stop(s, "A session for this thread was already open.");
    return other;
  }
  sessions.set(key, s);
  return s;
}

/* ------------------------------------------------------------------- run */

export async function runAcp(req: RunRequest, engine: AcpEngine, ctx: AcpRunContext): Promise<RunResult> {
  try {
    return await runSession(req, engine, ctx);
  } catch (error) {
    // a stop stays a stop; anything else shows the CLI's own reason, not "Something went wrong."
    if (ctx.signal.aborted || (error instanceof Error && error.name === "AbortError")) throw error;
    const { message, detail } = cliFailure(ACP_PRESETS[engine.preset]?.name ?? "The CLI agent", error);
    throw new ProviderError(message, detail);
  }
}

async function runSession(req: RunRequest, engine: AcpEngine, ctx: AcpRunContext): Promise<RunResult> {
  const command = await ensureApproved(engine);
  if (ctx.signal.aborted) throw new DOMException("aborted", "AbortError");
  const key = `${req.botId}:${req.threadId}`;
  let s = sessions.get(key);
  // a new command, or a different set of Clowder tools (the CLI read the list
  // when the session opened), needs a fresh session; it's primed with the thread
  if (s && !s.handlers && (s.command !== command || s.toolSet !== toolSetOf(ctx.tools))) {
    stop(s, "changed");
    s = undefined;
  }
  if (!s) {
    try {
      s = await open(key, command, workingFolder(ctx.cwd, req.botId), ctx.tools);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const name = ACP_PRESETS[engine.preset]?.name ?? "The CLI";
      throw new Error(/auth|login|sign in/i.test(message) ? `${name} needs you to sign in. Run it once in a terminal and log in, then try again.` : message);
    }
  }
  // stopped (or forced off and forgotten) while the CLI was starting: nothing is sent, and a session opened for it
  // is ended, since forgetting the run happened before it existed
  if (ctx.signal.aborted) {
    if (!s.handlers) stop(s, "The run was stopped.");
    throw new DOMException("aborted", "AbortError");
  }
  clearTimeout(s.idle);
  if (s.handlers) throw new Error("This CLI agent is still working on the previous message.");

  // a fresh session hears the team context and the thread so far, once
  const lastUser = [...req.turns].reverse().find((t) => t.role === "user")?.content ?? "";
  let text = lastUser;
  if (!s.primed) {
    const history = req.turns
      .slice(0, -1)
      .map((t) => `${t.role === "user" ? "User" : "You"}: ${t.content}`)
      .join("\n\n");
    text = `${req.system}\n\n${history ? `## Conversation so far\n${history}\n\n` : ""}## New message\n${lastUser}`;
    s.primed = true;
  }

  let reply = "";
  s.handlers = {
    onText: (delta) => {
      reply += delta;
      ctx.onText(delta);
    },
    onTool: ctx.onTool,
    permit: ctx.permit,
    runTool: ctx.runTool,
  };
  const session = s;
  const onAbort = () => send(session, { jsonrpc: "2.0", method: "session/cancel", params: { sessionId: session.sessionId } });
  ctx.signal.addEventListener("abort", onAbort, { once: true });
  try {
    const result = await request<{ stopReason?: string }>(session, "session/prompt", {
      sessionId: session.sessionId,
      prompt: [{ type: "text", text }],
    });
    if (ctx.signal.aborted || result?.stopReason === "cancelled") throw new DOMException("aborted", "AbortError");
    return { text: reply, input: 0, output: 0, cacheRead: 0, ...(result?.stopReason === "refusal" ? { refused: true } : {}) };
  } finally {
    ctx.signal.removeEventListener("abort", onAbort);
    session.handlers = undefined;
    if (sessions.get(key) === session) session.idle = setTimeout(() => stop(session, "idle"), IDLE_MS);
  }
}

/** Stop one thread's CLI session (a run in it was forced off): the next message opens a fresh one. */
export function stopAcpSession(key: string): void {
  const s = sessions.get(key);
  if (s) stop(s, "The run was forced off.");
}

/** Stop every CLI agent (app quitting). */
export function stopAllAcp(): void {
  for (const s of [...sessions.values()]) stop(s, "quitting");
  stopMcpBridge();
}
