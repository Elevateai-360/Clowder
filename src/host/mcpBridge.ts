/// <reference types="node" />
/**
 * Clowder's own tools for CLI agents, served over the Model Context Protocol.
 *
 * A CLI agent (Claude Code, Codex, Gemini CLI...) is told about one MCP server
 * named "clowder" when its ACP session opens. Every ACP agent can start a
 * stdio MCP server, so that server is a tiny bridge script run by Clowder's
 * own executable in Node mode: it forwards each JSON-RPC line to a local HTTP
 * endpoint in the main process and prints the answer back.
 *
 * Security:
 * - the endpoint listens on 127.0.0.1 only, on a random port
 * - each ACP session gets its own random token; a request without a known
 *   token is refused, and the token only reaches the bridge through its env
 * - requests from a browser page (an Origin header, Sec-Fetch-Site saying
 *   another site, or a Host that isn't the loopback address) are refused, so a
 *   website can't reach it (src/host/localGuard.ts)
 * - tool calls run through the same permission engine and audit log as a
 *   model agent's (the engine hands this module guarded tools)
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { app } from "electron";
import type { ToolOutcome } from "../lib/tools";
import type { HostTool } from "./tools";
import { bearerToken, crossSite, loopbackHost, sameToken } from "./localGuard";

const MAX_BODY = 5 * 1024 * 1024;

/** What a session's token unlocks: its tools, run inside the current run. */
export interface McpSessionTools {
  tools: () => HostTool[];
  /** null when no run is using the session (nothing may run then) */
  call: (name: string, input: Record<string, unknown>) => Promise<ToolOutcome> | null;
}

const sessions = new Map<string, McpSessionTools>();
let server: http.Server | null = null;
let port = 0;
let starting: Promise<number> | null = null;

/* --------------------------------------------------------------- bridge */

// Plain Node, no dependencies: stdin lines → POST → stdout lines.
const BRIDGE = `// Clowder MCP bridge (written by Clowder; safe to delete, it's rewritten on use)
"use strict";
const url = process.env.CLOWDER_MCP_URL;
const token = process.env.CLOWDER_MCP_TOKEN;
let buffer = "";
let open = 0;
let ended = false;
function done() { if (ended && open === 0) process.exit(0); }
function forward(line) {
  open++;
  let id = null;
  try { id = JSON.parse(line).id ?? null; } catch {}
  fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + token }, body: line })
    .then(async (r) => {
      const text = await r.text();
      if (text.trim()) process.stdout.write(text.trim() + "\\n");
      else if (!r.ok && id !== null) throw new Error("Clowder answered " + r.status);
    })
    .catch((e) => {
      if (id !== null) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32603, message: "Clowder isn't reachable: " + (e && e.message) } }) + "\\n");
    })
    .finally(() => { open--; done(); });
}
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf("\\n")) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (line) forward(line);
  }
});
process.stdin.on("end", () => { ended = true; done(); });
`;

function bridgeFile(): string {
  const file = path.join(app.getPath("userData"), "mcp-bridge.cjs");
  let current = "";
  try {
    current = fs.readFileSync(file, "utf8");
  } catch {
    /* not written yet */
  }
  if (current !== BRIDGE) fs.writeFileSync(file, BRIDGE, { encoding: "utf8", mode: 0o600 });
  return file;
}

/* ------------------------------------------------------------- protocol */

type Rpc = { jsonrpc?: string; id?: number | string | null; method?: string; params?: Record<string, unknown> };

function result(id: Rpc["id"], value: unknown) {
  return { jsonrpc: "2.0", id, result: value };
}

function failure(id: Rpc["id"], code: number, message: string) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

async function answer(s: McpSessionTools, msg: Rpc): Promise<unknown | null> {
  const id = msg.id ?? null;
  const notification = msg.id === undefined || msg.id === null;
  switch (msg.method) {
    case "initialize":
      return result(id, {
        protocolVersion: typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "clowder", version: app.getVersion() },
        instructions: "Clowder's own tools for this agent: its browser, computer, memory, canvases, connected apps and the user's MCP servers. Each call goes through Clowder's permission settings, so the user may be asked first.",
      });
    case "ping":
      return result(id, {});
    case "tools/list":
      return result(id, {
        tools: s.tools().map((t) => ({ name: t.name, description: t.description, inputSchema: t.schema })),
      });
    case "tools/call": {
      const name = String(msg.params?.name ?? "");
      const input = (msg.params?.arguments ?? {}) as Record<string, unknown>;
      const running = s.call(name, input && typeof input === "object" ? input : {});
      if (!running) return result(id, { content: [{ type: "text", text: "Clowder's tools only work while you're answering a message." }], isError: true });
      try {
        const outcome = await running;
        const content: unknown[] = [{ type: "text", text: outcome.text }];
        if (outcome.image) content.push({ type: "image", data: outcome.image.data, mimeType: outcome.image.mediaType });
        return result(id, { content, isError: !!(outcome.isError || outcome.denied || outcome.stopped) });
      } catch (error) {
        return result(id, { content: [{ type: "text", text: `Tool failed: ${error instanceof Error ? error.message : String(error)}` }], isError: true });
      }
    }
    default:
      return notification ? null : failure(id, -32601, `${msg.method ?? "?"} isn't supported`);
  }
}

/* ----------------------------------------------------------------- http */

/** Only the bridge script: the loopback address on our port, and nothing a browser page sent. */
export function bridgeRequest(headers: http.IncomingHttpHeaders, at: number): boolean {
  return loopbackHost(headers.host, at) && String(headers.host).startsWith("127.0.0.1:") && !crossSite(headers);
}

function tokenFor(req: http.IncomingMessage): McpSessionTools | undefined {
  const given = bearerToken(req.headers);
  if (!given) return undefined;
  for (const [token, s] of sessions) if (sameToken(given, token)) return s;
  return undefined;
}

function handle(req: http.IncomingMessage, res: http.ServerResponse): void {
  const reply = (status: number, body?: unknown) => {
    res.writeHead(status, body === undefined ? {} : { "content-type": "application/json" });
    res.end(body === undefined ? undefined : JSON.stringify(body));
  };
  // only the bridge talks to us: no browsers, no other hosts
  if (!bridgeRequest(req.headers, port)) return reply(403);
  if (req.method !== "POST" || req.url !== "/mcp") return reply(405);
  const s = tokenFor(req);
  if (!s) return reply(401);
  let size = 0;
  const chunks: Buffer[] = [];
  req.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size > MAX_BODY) req.destroy();
    else chunks.push(chunk);
  });
  req.on("end", () => {
    let msg: Rpc | Rpc[];
    try {
      msg = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return reply(400, failure(null, -32700, "Not JSON"));
    }
    const batch = Array.isArray(msg) ? msg : [msg];
    void Promise.all(batch.map((m) => answer(s, m))).then(
      (answers) => {
        const out = answers.filter((a) => a !== null);
        if (!out.length) return reply(202);
        reply(200, Array.isArray(msg) ? out : out[0]);
      },
      () => reply(500),
    );
  });
}

function listen(): Promise<number> {
  if (server && port) return Promise.resolve(port);
  starting ??= new Promise<number>((resolve, reject) => {
    const srv = http.createServer(handle);
    srv.on("error", (e) => {
      starting = null;
      reject(e);
    });
    srv.listen(0, "127.0.0.1", () => {
      server = srv;
      port = (srv.address() as AddressInfo).port;
      resolve(port);
    });
  });
  return starting;
}

/* ------------------------------------------------------------------ api */

/** The ACP `mcpServers` entry for one session; `release` forgets its token. */
export async function clowderMcpServer(tools: McpSessionTools): Promise<{ entry: unknown; release: () => void }> {
  const at = await listen();
  const token = randomBytes(32).toString("hex");
  sessions.set(token, tools);
  return {
    entry: {
      name: "clowder",
      command: process.execPath,
      args: [bridgeFile()],
      env: [
        { name: "ELECTRON_RUN_AS_NODE", value: "1" },
        { name: "CLOWDER_MCP_URL", value: `http://127.0.0.1:${at}/mcp` },
        { name: "CLOWDER_MCP_TOKEN", value: token },
      ],
    },
    release: () => {
      sessions.delete(token);
    },
  };
}

/** Stop the endpoint (app quitting). */
export function stopMcpBridge(): void {
  sessions.clear();
  server?.close();
  server = null;
  port = 0;
  starting = null;
}
