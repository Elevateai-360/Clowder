/// <reference types="node" />
/**
 * Local MCP plugins: Model Context Protocol servers that run as a program on
 * this computer and speak JSON-RPC over stdin/stdout (newline-delimited).
 *
 * Safety: a plugin's exact command line is confirmed once in a native dialog
 * (remembered by a hash of command + arguments + env names), so the page can
 * never make the main process start an arbitrary program. Environment values
 * (API keys) are stored encrypted with the OS keychain and never sent back to
 * the page. Each server's tools go through the permission engine as
 * `mcp.<serverId>` like any other MCP server.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { app, BrowserWindow, dialog } from "electron";
import { isVoiceCaptureWindow } from "./voiceListen";
import { isOverlayWindow } from "./overlayWindows";
import { isTakeoverWindow } from "./takeoverOverlay";
import { isVoicePillWindow } from "./voicePill";
import type { McpTool } from "../lib/mcp";
import type { McpServer } from "../types";
import type { PluginCandidate } from "./protocol";

interface Store {
  approved: string[];
  /** encrypted JSON of { [serverId]: { NAME: value } } */
  env?: { enc: boolean; data: string };
}

interface Deps {
  dir: string;
  encrypt: (text: string) => { enc: boolean; data: string };
  decrypt: (entry: { enc: boolean; data: string }) => string;
  log: (line: string) => void;
}

interface Proc {
  child: ChildProcess;
  fingerprint: string;
  pending: Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>;
  nextId: number;
  stderr: string;
  idle?: NodeJS.Timeout;
  ready: Promise<void>;
}

const PROTOCOL = "2025-06-18";
const IDLE_MS = 10 * 60_000;
let deps: Deps;
const procs = new Map<string, Proc>();
/** env values read from an import, held here until the user picks them */
const importEnv = new Map<string, Record<string, string>>();

/* ----------------------------------------------------------------- store */

const storeFile = () => path.join(deps.dir, "mcp-local.json");

function readStore(): Store {
  try {
    const s = JSON.parse(fs.readFileSync(storeFile(), "utf8")) as Store;
    return { approved: Array.isArray(s.approved) ? s.approved : [], env: s.env };
  } catch {
    return { approved: [] };
  }
}

function writeStore(s: Store): void {
  fs.writeFileSync(storeFile(), JSON.stringify(s), { encoding: "utf8", mode: 0o600 });
}

function readEnv(): Record<string, Record<string, string>> {
  const s = readStore();
  if (!s.env) return {};
  try {
    return JSON.parse(deps.decrypt(s.env)) as Record<string, Record<string, string>>;
  } catch {
    return {};
  }
}

function writeEnv(all: Record<string, Record<string, string>>): void {
  writeStore({ ...readStore(), env: deps.encrypt(JSON.stringify(all)) });
}

export function initLocalMcp(d: Deps): void {
  deps = d;
}

/* ------------------------------------------------------------ validation */

const BAD = /["%!\r\n\0^]/;

function check(server: McpServer): { command: string; args: string[] } {
  const command = String(server.command ?? "").trim();
  const args = Array.isArray(server.args) ? server.args.map(String) : [];
  if (!command || command.length > 300 || BAD.test(command)) throw new Error("That plugin's command isn't valid.");
  if (args.length > 40 || args.some((a) => a.length > 500 || BAD.test(a))) throw new Error("That plugin's arguments aren't valid.");
  return { command, args };
}

function fingerprint(server: McpServer): string {
  const { command, args } = check(server);
  const envNames = [...(server.envNames ?? [])].map(String).sort();
  return createHash("sha256").update(JSON.stringify({ command, args, envNames })).digest("hex");
}

export function isApproved(server: McpServer): boolean {
  try {
    return readStore().approved.includes(fingerprint(server));
  } catch {
    return false;
  }
}

const commandLine = (server: McpServer) =>
  [server.command, ...(server.args ?? [])].map((a) => (/\s/.test(String(a)) ? `"${a}"` : a)).join(" ");

/**
 * Add plugins: one native confirmation listing every command, then their
 * env values (typed by the user, or read from an import) are stored encrypted.
 */
export async function approve(
  servers: McpServer[],
  env: Record<string, Record<string, string>>,
  importKeys: Record<string, string>,
): Promise<boolean> {
  const local = servers.filter((s) => s.transport === "stdio");
  for (const s of local) check(s);
  if (local.length) {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows().find((w) => !isVoiceCaptureWindow(w) && !isTakeoverWindow(w) && !isVoicePillWindow(w) && !isOverlayWindow(w));
    const options = {
      type: "warning" as const,
      buttons: [local.length > 1 ? `Add ${local.length} plugins` : "Add plugin", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      title: "Add MCP plugin",
      message: local.length > 1 ? "These plugins will run as programs on your computer:" : "This plugin will run as a program on your computer:",
      detail: `${local.map((s) => `${s.name}\n    ${commandLine(s)}`).join("\n\n")}\n\nThey run with your user account. Your agents use their tools only as your Permissions settings allow. Only add plugins you trust.`,
    };
    const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
    if (response !== 0) return false;
    const store = readStore();
    writeStore({ ...store, approved: [...new Set([...store.approved, ...local.map(fingerprint)])] });
  }
  const all = readEnv();
  for (const s of servers) {
    const typed = Object.fromEntries(
      Object.entries(env[s.id] ?? {}).filter(([k, v]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof v === "string" && v),
    );
    const imported = importKeys[s.id] ? (importEnv.get(importKeys[s.id]!) ?? {}) : {};
    const merged = { ...imported, ...typed };
    if (Object.keys(merged).length) all[s.id] = merged;
  }
  writeEnv(all);
  return true;
}

export function forget(serverId: string): void {
  stopProc(serverId);
  const all = readEnv();
  if (all[serverId]) {
    delete all[serverId];
    writeEnv(all);
  }
}

/* --------------------------------------------------------------- process */

function stopProc(id: string): void {
  const p = procs.get(id);
  if (!p) return;
  procs.delete(id);
  clearTimeout(p.idle);
  for (const w of p.pending.values()) w.reject(new Error("The plugin stopped."));
  try {
    p.child.stdin?.end();
    p.child.kill();
  } catch {
    /* already gone */
  }
}

export function stopAllLocal(): void {
  for (const id of [...procs.keys()]) stopProc(id);
}

function send(p: Proc, message: unknown): void {
  try {
    p.child.stdin?.write(`${JSON.stringify(message)}\n`);
  } catch {
    /* exited; its handler reports it */
  }
}

function request<T>(p: Proc, method: string, params: unknown, signal?: AbortSignal, timeoutMs = 120_000): Promise<T> {
  const id = p.nextId++;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      p.pending.delete(id);
      reject(new Error(`The plugin didn't answer ${method} in time.`));
    }, timeoutMs);
    p.pending.set(id, {
      resolve: (v) => {
        clearTimeout(timer);
        resolve(v as T);
      },
      reject: (e) => {
        clearTimeout(timer);
        reject(e);
      },
    });
    signal?.addEventListener(
      "abort",
      () => {
        if (!p.pending.has(id)) return;
        p.pending.delete(id);
        clearTimeout(timer);
        send(p, { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id, reason: "cancelled" } });
        reject(new DOMException("aborted", "AbortError"));
      },
      { once: true },
    );
    send(p, { jsonrpc: "2.0", id, method, params });
  });
}

/**
 * Find a command's full path on Windows (PATH × PATHEXT). Batch shims such as
 * npx.cmd work out their own folder wrongly when started by a quoted bare
 * name, so they must be started by their full path.
 */
function resolveWindows(command: string, env: NodeJS.ProcessEnv): string {
  if (/[\\/]/.test(command)) return command;
  const exts = (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
  const dirs = (env.PATH ?? env.Path ?? "").split(";").filter(Boolean);
  for (const dir of dirs) {
    for (const ext of path.extname(command) ? [""] : exts) {
      const full = path.join(dir, command + ext.toLowerCase());
      if (fs.existsSync(full)) return full;
    }
  }
  const tool = command === "npx" ? "Node.js (nodejs.org)" : command === "uvx" ? "uv (docs.astral.sh/uv)" : command;
  throw new Error(`Couldn't find ${command} on this computer. Install ${tool}, then restart Clowder.`);
}

function start(server: McpServer): Proc {
  const { command, args } = check(server);
  const env = { ...process.env, ...(readEnv()[server.id] ?? {}) } as NodeJS.ProcessEnv;
  // npx/uvx are .cmd shims on Windows, so they go through cmd.exe, started by
  // their full path; every argument is quoted and validated above (no quotes,
  // %, !, ^ or newlines)
  const child =
    process.platform === "win32"
      ? spawn("cmd.exe", ["/d", "/s", "/c", `"${[resolveWindows(command, env), ...args].map((a) => `"${a}"`).join(" ")}"`], {
          env,
          windowsHide: true,
          windowsVerbatimArguments: true,
          cwd: os.homedir(),
          stdio: ["pipe", "pipe", "pipe"],
        })
      : spawn(command, args, { env, cwd: os.homedir(), stdio: ["pipe", "pipe", "pipe"] });

  const p: Proc = { child, fingerprint: fingerprint(server), pending: new Map(), nextId: 1, stderr: "", ready: Promise.resolve() };
  let buffer = "";
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    buffer += chunk;
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      let msg: { id?: number | string; method?: string; result?: unknown; error?: { message?: string } };
      try {
        msg = JSON.parse(line);
      } catch {
        continue; // log lines some servers print to stdout
      }
      if (msg.method && msg.id !== undefined) {
        // requests from the server: answer the harmless ones, refuse the rest
        if (msg.method === "ping") send(p, { jsonrpc: "2.0", id: msg.id, result: {} });
        else if (msg.method === "roots/list") send(p, { jsonrpc: "2.0", id: msg.id, result: { roots: [] } });
        else send(p, { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `${msg.method} isn't supported by Clowder` } });
      } else if (msg.id !== undefined && !msg.method) {
        const w = p.pending.get(Number(msg.id));
        if (!w) continue;
        p.pending.delete(Number(msg.id));
        if (msg.error) w.reject(new Error(msg.error.message ?? "Plugin error"));
        else w.resolve(msg.result);
      }
    }
  });
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    p.stderr = (p.stderr + chunk).slice(-2_000);
  });
  child.on("error", (error) => {
    if (procs.get(server.id) === p) procs.delete(server.id);
    for (const w of p.pending.values()) w.reject(new Error(`Couldn't start ${server.name}: ${error.message}`));
  });
  child.on("exit", (code) => {
    if (procs.get(server.id) === p) procs.delete(server.id);
    // the line that says what went wrong, rather than the stack trace around it
    const lines = p.stderr.trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const tail = (lines.find((l) => /\b(Error|error:|ERR_)/.test(l)) ?? lines.slice(-2).join(" ")).slice(0, 300);
    const missing = /not recognized|ENOENT|not found/i.test(tail);
    const hint = missing ? ` Is ${command} installed${command === "uvx" ? " (uv, from astral.sh)" : command === "npx" ? " (Node.js)" : ""}?` : "";
    for (const w of p.pending.values()) w.reject(new Error(`${server.name} stopped (exit ${code ?? "?"}).${tail ? ` ${tail}` : ""}${hint}`));
    p.pending.clear();
  });

  // npx/uvx may download the package the first time, so allow a while
  p.ready = request(p, "initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "Clowder", version: app.getVersion() } }, undefined, 180_000).then(
    () => send(p, { jsonrpc: "2.0", method: "notifications/initialized" }),
  );
  procs.set(server.id, p);
  deps.log(`mcp: started ${server.name} (${command})`);
  return p;
}

async function ensure(server: McpServer): Promise<Proc> {
  if (!isApproved(server)) throw new Error(`${server.name} hasn't been approved on this computer. Remove it and add it again.`);
  let p = procs.get(server.id);
  if (p && p.fingerprint !== fingerprint(server)) {
    stopProc(server.id);
    p = undefined;
  }
  if (!p) p = start(server);
  try {
    await p.ready;
  } catch (error) {
    stopProc(server.id);
    throw error;
  }
  clearTimeout(p.idle);
  const live = p;
  live.idle = setTimeout(() => stopProc(server.id), IDLE_MS);
  return live;
}

/* ------------------------------------------------------------------- api */

export async function listToolsLocal(server: McpServer, signal?: AbortSignal): Promise<McpTool[]> {
  const p = await ensure(server);
  const tools: McpTool[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const result = await request<{ tools?: McpTool[]; nextCursor?: string }>(p, "tools/list", cursor ? { cursor } : {}, signal);
    tools.push(...(result.tools ?? []));
    cursor = result.nextCursor;
    if (!cursor) break;
  }
  return tools;
}

export async function callToolLocal(
  server: McpServer,
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<{ text: string; isError: boolean }> {
  const p = await ensure(server);
  const result = await request<{
    content?: { type: string; text?: string; mimeType?: string }[];
    structuredContent?: unknown;
    isError?: boolean;
  }>(p, "tools/call", { name, arguments: args }, signal);
  const parts = (result.content ?? []).map((c) => (c.type === "text" ? (c.text ?? "") : `[${c.type}${c.mimeType ? ` ${c.mimeType}` : ""} omitted]`));
  if (!parts.length && result.structuredContent) parts.push(JSON.stringify(result.structuredContent));
  return { text: parts.join("\n").slice(0, 50_000), isError: !!result.isError };
}

/* -------------------------------------------------------------- registry */

interface RegistryArg {
  type?: string;
  value?: string;
  name?: string;
}

interface RegistryEntry {
  server?: {
    name?: string;
    description?: string;
    packages?: {
      registryType?: string;
      identifier?: string;
      version?: string;
      runtimeHint?: string;
      transport?: { type?: string };
      runtimeArguments?: RegistryArg[];
      packageArguments?: RegistryArg[];
      environmentVariables?: { name: string; description?: string; isSecret?: boolean; isRequired?: boolean }[];
    }[];
    remotes?: { type?: string; url?: string }[];
  };
}

const flattenArgs = (list?: RegistryArg[]) =>
  (list ?? []).flatMap((a) => (a.type === "named" && a.name ? [a.name, ...(a.value ? [a.value] : [])] : a.value ? [a.value] : []));

/** Search the official MCP Registry; results are candidates the user can add. */
export async function searchRegistry(query: string): Promise<PluginCandidate[]> {
  const q = encodeURIComponent(String(query).slice(0, 100));
  const res = await fetch(`https://registry.modelcontextprotocol.io/v0/servers?search=${q}&limit=40&version=latest`, {
    headers: { accept: "application/json", "user-agent": "Clowder" },
  });
  if (!res.ok) throw new Error(`The MCP Registry answered ${res.status}.`);
  const body = (await res.json()) as { servers?: RegistryEntry[] };
  const out: PluginCandidate[] = [];
  const seen = new Set<string>();
  for (const entry of body.servers ?? []) {
    const s = entry.server;
    if (!s?.name || seen.has(s.name)) continue;
    const pkg = (s.packages ?? []).find(
      (p) => (p.registryType === "npm" || p.registryType === "pypi") && (p.transport?.type ?? "stdio") === "stdio" && p.identifier,
    );
    const remote = (s.remotes ?? []).find((r) => r.type === "streamable-http" && r.url?.startsWith("https://"));
    let candidate: PluginCandidate | null = null;
    if (pkg) {
      const command = pkg.runtimeHint || (pkg.registryType === "npm" ? "npx" : "uvx");
      const runtimeArgs = flattenArgs(pkg.runtimeArguments);
      if (command === "npx" && !runtimeArgs.includes("-y")) runtimeArgs.unshift("-y");
      const pinned = pkg.version ? `${pkg.identifier}@${pkg.version}` : pkg.identifier!;
      candidate = {
        key: `registry:${s.name}`,
        name: s.name,
        description: s.description,
        source: "registry",
        transport: "stdio",
        command,
        args: [...runtimeArgs, pinned, ...flattenArgs(pkg.packageArguments)],
        env: (pkg.environmentVariables ?? []).map((e) => ({ name: e.name, description: e.description, secret: !!e.isSecret, required: !!e.isRequired })),
      };
      try {
        check({ id: "x", name: s.name, url: "", enabled: true, command: candidate.command, args: candidate.args });
      } catch {
        candidate = null; // arguments we wouldn't run safely
      }
    } else if (remote?.url) {
      candidate = { key: `registry:${s.name}`, name: s.name, description: s.description, source: "registry", transport: "http", url: remote.url, env: [] };
    }
    if (!candidate) continue;
    seen.add(s.name);
    out.push(candidate);
  }
  return out;
}

/* ---------------------------------------------------------------- import */

function configPaths(): { origin: string; file: string }[] {
  const home = os.homedir();
  const appData = process.env.APPDATA ?? path.join(home, "AppData", "Roaming");
  const claude =
    process.platform === "win32"
      ? path.join(appData, "Claude", "claude_desktop_config.json")
      : process.platform === "darwin"
        ? path.join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json")
        : path.join(home, ".config", "Claude", "claude_desktop_config.json");
  return [
    { origin: "Claude Desktop", file: claude },
    { origin: "Cursor", file: path.join(home, ".cursor", "mcp.json") },
  ];
}

/** Read MCP servers from Claude Desktop and Cursor configs; env values stay here. */
export function scanImports(): PluginCandidate[] {
  importEnv.clear();
  const out: PluginCandidate[] = [];
  for (const { origin, file } of configPaths()) {
    let parsed: { mcpServers?: Record<string, { command?: string; args?: string[]; env?: Record<string, string>; url?: string }> };
    try {
      parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    for (const [name, cfg] of Object.entries(parsed.mcpServers ?? {})) {
      const key = `import:${origin}:${name}`;
      if (cfg.command) {
        try {
          check({ id: "x", name, url: "", enabled: true, command: cfg.command, args: cfg.args ?? [] });
        } catch {
          continue;
        }
        const env = Object.fromEntries(Object.entries(cfg.env ?? {}).filter(([, v]) => typeof v === "string"));
        importEnv.set(key, env);
        out.push({
          key,
          name,
          source: "import",
          origin,
          transport: "stdio",
          command: cfg.command,
          args: (cfg.args ?? []).map(String),
          env: Object.keys(env).map((n) => ({ name: n, secret: true })),
        });
      } else if (cfg.url && /^https:\/\//.test(cfg.url)) {
        out.push({ key, name, source: "import", origin, transport: "http", url: cfg.url, env: [] });
      }
    }
  }
  return out;
}
