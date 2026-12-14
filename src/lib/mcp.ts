import type { McpServer } from "../types";
import { proxyFetch } from "./transport";
import { placeholder } from "./vault";

/**
 * A small Model Context Protocol client over Streamable HTTP: initialize,
 * tools/list and tools/call. Responses may be plain JSON or an SSE stream.
 */

export interface McpTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

const PROTOCOL = "2025-06-18";
const sessions = new Map<string, string | null>();
let rpcId = 0;

function headers(server: McpServer, session?: string | null): Record<string, string> {
  const h: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": PROTOCOL,
  };
  if (server.hasToken) h.authorization = `Bearer ${placeholder(server.id)}`;
  if (session) h["mcp-session-id"] = session;
  return { ...h, ...(server.extraHeaders ?? {}) };
}

async function readRpc(res: Response, id: number): Promise<unknown> {
  const type = res.headers.get("content-type") ?? "";
  const text = await res.text();
  const messages: { id?: number; result?: unknown; error?: { message?: string } }[] = [];
  if (type.includes("text/event-stream")) {
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith("data:")) {
        try {
          messages.push(JSON.parse(line.slice(5).trim()));
        } catch {
          /* keep-alive */
        }
      }
    }
  } else if (text.trim()) {
    const parsed = JSON.parse(text) as unknown;
    messages.push(...(Array.isArray(parsed) ? parsed : [parsed]));
  }
  const reply = messages.find((m) => m.id === id) ?? messages.at(-1);
  if (!reply) throw new Error("The server sent no reply.");
  if (reply.error) throw new Error(reply.error.message ?? "MCP error");
  return reply.result;
}

async function call(server: McpServer, method: string, params: unknown, signal?: AbortSignal, retrySession = true): Promise<unknown> {
  if (!sessions.has(server.id)) await initialize(server, signal);
  const id = ++rpcId;
  const res = await proxyFetch(server.url, {
    method: "POST",
    headers: headers(server, sessions.get(server.id)),
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    signal,
  });
  if (res.status === 404 && sessions.get(server.id) && retrySession) {
    // the server forgot our session; start over once
    sessions.delete(server.id);
    await res.body?.cancel();
    return call(server, method, params, signal, false);
  }
  if (!res.ok) throw new Error(`${server.name} answered ${res.status} ${res.statusText}`.trim());
  return readRpc(res, id);
}

async function initialize(server: McpServer, signal?: AbortSignal): Promise<void> {
  const id = ++rpcId;
  const res = await proxyFetch(server.url, {
    method: "POST",
    headers: headers(server),
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "initialize",
      params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "Clowder", version: __APP_VERSION__ } },
    }),
    signal,
  });
  if (!res.ok) throw new Error(`${server.name} answered ${res.status} ${res.statusText}`.trim());
  const session = res.headers.get("mcp-session-id");
  await readRpc(res, id);
  sessions.set(server.id, session);
  await proxyFetch(server.url, {
    method: "POST",
    headers: headers(server, session),
    body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    signal,
  }).catch(() => undefined);
}

export async function listTools(server: McpServer, signal?: AbortSignal): Promise<McpTool[]> {
  const result = (await call(server, "tools/list", {}, signal)) as { tools?: McpTool[] };
  return result.tools ?? [];
}

export async function callTool(
  server: McpServer,
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
  textLimit = 50_000,
): Promise<{ text: string; isError: boolean }> {
  const result = (await call(server, "tools/call", { name, arguments: args }, signal)) as {
    content?: { type: string; text?: string; data?: string; mimeType?: string }[];
    structuredContent?: unknown;
    isError?: boolean;
  };
  const parts = (result.content ?? []).map((c) =>
    c.type === "text" ? (c.text ?? "") : `[${c.type}${c.mimeType ? ` ${c.mimeType}` : ""} omitted]`,
  );
  if (!parts.length && result.structuredContent) parts.push(JSON.stringify(result.structuredContent));
  return { text: parts.join("\n").slice(0, Math.max(1, Math.min(textLimit, 2_000_000))), isError: !!result.isError };
}

export function forgetSession(serverId: string): void {
  sessions.delete(serverId);
}
