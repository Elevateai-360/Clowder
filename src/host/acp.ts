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
 * Security: the page can't name an arbitrary program for the main process to
 * run. Built-in presets run as listed; any other command needs a native
 * confirmation dialog the first time, remembered by a hash of its exact text.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { app, dialog, BrowserWindow } from "electron";
import type { ToolActivity } from "../types";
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
  permit: (what: string, preview?: string) => Promise<boolean>;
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
}

export interface AcpRunContext extends RunHandlers {
  signal: AbortSignal;
  cwd: string | null;
}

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
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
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

/** Requests the CLI sends to us. */
async function onRequest(s: Session, id: number | string, method: string, params: Record<string, unknown>): Promise<void> {
  if (method === "session/request_permission") {
    const call = (params.toolCall ?? {}) as { title?: string; kind?: string; rawInput?: unknown };
    const options = (params.options ?? []) as { optionId: string; kind?: string }[];
    const what = String(call.title || call.kind || "an action").slice(0, 200);
    const preview = call.rawInput === undefined ? undefined : JSON.stringify(call.rawInput, null, 2).slice(0, 1200);
    const ok = s.handlers ? await s.handlers.permit(what, preview) : false;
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

async function open(key: string, command: string, cwd: string): Promise<Session> {
  const proc = spawn(command, {
    cwd,
    // npx and most CLIs are .cmd shims on Windows, which need a shell; the
    // command is a preset or one the user confirmed in a native dialog
    shell: true,
    windowsHide: true,
    env: { ...process.env, NO_COLOR: "1" },
  }) as ChildProcessWithoutNullStreams;
  const s: Session = { key, command, proc, sessionId: "", pending: new Map(), nextId: 1, stderr: "", primed: false, titles: new Map() };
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
        if (msg.error) p.reject(new Error(msg.error.message ?? "CLI agent error"));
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
  const created = await request<{ sessionId?: string }>(s, "session/new", { cwd, mcpServers: [] });
  if (!created?.sessionId) throw new Error("The CLI agent didn't open a session.");
  s.sessionId = created.sessionId;
  sessions.set(key, s);
  return s;
}

/* ------------------------------------------------------------------- run */

export async function runAcp(req: RunRequest, engine: AcpEngine, ctx: AcpRunContext): Promise<RunResult> {
  const command = await ensureApproved(engine);
  const key = `${req.botId}:${req.threadId}`;
  let s = sessions.get(key);
  if (s && s.command !== command) {
    stop(s, "command changed");
    s = undefined;
  }
  if (!s) {
    try {
      s = await open(key, command, workingFolder(ctx.cwd, req.botId));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const name = ACP_PRESETS[engine.preset]?.name ?? "The CLI";
      throw new Error(/auth|login|sign in/i.test(message) ? `${name} needs you to sign in. Run it once in a terminal and log in, then try again.` : message);
    }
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

/** Stop every CLI agent (app quitting). */
export function stopAllAcp(): void {
  for (const s of [...sessions.values()]) stop(s, "quitting");
}
