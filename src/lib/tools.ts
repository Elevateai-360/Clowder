import type { AppState } from "../state/store";
import type { Bot, McpServer } from "../types";
import { callTool, listTools, type McpTool } from "./mcp";
import { proxyFetch } from "./transport";
import { appConnectionTool, connectableApps } from "./appConnections";

export interface ToolContext {
  botId: string;
  threadId: string;
  signal: AbortSignal;
  /** shows an approval card in the thread and waits for the user */
  requestApproval: (summary: string, preview?: string) => Promise<boolean>;
}

export interface ToolOutcome {
  text: string;
  /** what it was really run on, when that became clear only once its turn came (calls in one reply run in order) */
  detail?: string;
  isError?: boolean;
  denied?: boolean;
  /** paused because the user was using the computer; the action wasn't run */
  held?: boolean;
  /** the user pressed Stop on the take-over banner */
  stopped?: boolean;
  appConnection?: { appId: string; reason?: string };
  /** a file the tool wrote, relative to the working folder */
  path?: string;
  /** a picture for the model to look at (e.g. a screenshot), base64 */
  image?: { data: string; mediaType: "image/jpeg" | "image/png" };
}

export interface ClientTool {
  name: string;
  description: string;
  schema: { type: "object"; properties: Record<string, unknown>; required: string[]; additionalProperties?: boolean };
  /** a one-line summary for the tool chip */
  describe: (input: Record<string, unknown>) => string;
  run: (input: Record<string, unknown>, ctx: ToolContext) => Promise<ToolOutcome>;
}

export interface ToolSet {
  client: ClientTool[];
  /** Claude's own web search + web fetch, run by Anthropic */
  serverWeb: boolean;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** Reject inputs that are missing required fields (e.g. truncated streams). */
export function validateInput(tool: ClientTool, input: unknown): string | null {
  if (!input || typeof input !== "object") return "Input must be an object.";
  const record = input as Record<string, unknown>;
  for (const key of tool.schema.required) {
    if (record[key] === undefined || record[key] === null) return `Missing required field "${key}".`;
    const spec = tool.schema.properties[key] as { type?: string } | undefined;
    if (spec?.type === "string" && typeof record[key] !== "string") return `"${key}" must be a string.`;
  }
  return null;
}

/* ------------------------------------------------------------------- web */

function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
}

const fetchUrl: ClientTool = {
  name: "fetch_url",
  description: "Fetch a web page or text file over HTTPS and return its readable text (up to 20,000 characters).",
  schema: {
    type: "object",
    properties: { url: { type: "string", description: "Absolute https:// URL" } },
    required: ["url"],
    additionalProperties: false,
  },
  describe: (input) => str(input.url).replace(/^https?:\/\//, "").slice(0, 60),
  run: async (input, ctx) => {
    const url = str(input.url);
    if (!/^https?:\/\//i.test(url)) return { text: "Only http(s) URLs can be fetched.", isError: true };
    const res = await proxyFetch(url, { method: "GET", headers: { accept: "text/html,text/plain,application/json;q=0.9,*/*;q=0.5" }, signal: ctx.signal });
    if (!res.ok) return { text: `The page answered ${res.status} ${res.statusText}.`, isError: true };
    const type = res.headers.get("content-type") ?? "";
    if (!/text|json|xml|javascript/.test(type)) return { text: `Not a text page (${type || "unknown type"}).`, isError: true };
    const raw = await res.text();
    const text = /html/.test(type) ? htmlToText(raw) : raw;
    return { text: text.slice(0, 20_000) + (text.length > 20_000 ? "\n…(truncated)" : "") };
  },
};

/* ----------------------------------------------------------------- files */

// File tools exist only in the desktop app, where the main-process agent host
// runs them (src/host/tools.ts) behind the permission engine.

/* ------------------------------------------------------------------- mcp */

const toolCache = new Map<string, { at: number; tools: McpTool[] }>();

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 16) || "server";
}

async function mcpTools(server: McpServer, signal: AbortSignal): Promise<ClientTool[]> {
  let cached = toolCache.get(server.id);
  if (!cached || Date.now() - cached.at > 60_000) {
    cached = { at: Date.now(), tools: await listTools(server, signal) };
    toolCache.set(server.id, cached);
  }
  return cached.tools.map((tool) => {
    const schema = (tool.inputSchema ?? {}) as { properties?: Record<string, unknown>; required?: string[] };
    return {
      name: `mcp_${slug(server.name)}_${tool.name}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64),
      description: `[${server.name}] ${tool.description ?? tool.name}`.slice(0, 1000),
      schema: { type: "object" as const, properties: schema.properties ?? {}, required: schema.required ?? [] },
      describe: () => `${server.name} · ${tool.name}`,
      run: async (input, ctx) => {
        const result = await callTool(server, tool.name, input, ctx.signal);
        return { text: result.text || "(no output)", isError: result.isError };
      },
    };
  });
}

export function clearMcpCache(serverId?: string): void {
  if (serverId) toolCache.delete(serverId);
  else toolCache.clear();
}

/* ---------------------------------------------------------------- public */

export async function buildTools(
  state: AppState,
  bot: Bot,
  protocol: "anthropic" | "openai" | "demo",
  signal: AbortSignal,
): Promise<ToolSet> {
  if (protocol === "demo") return { client: [], serverWeb: false };
  const off = new Set(bot.disabledTools ?? []);
  const { features } = state.prefs;
  const client: ClientTool[] = [];
  if (window.desktop?.apps) {
    const offer = appConnectionTool(connectableApps(state.apps, bot.disabledTools).map((a) => a.id));
    if (offer) client.push(offer);
  }

  const web = features.webTools && !off.has("web");
  // a page fetch needs the desktop app's proxy: in a browser most sites refuse cross-origin reads
  if (web && protocol === "openai" && window.desktop?.net) client.push(fetchUrl);


  for (const server of state.mcpServers) {
    if (!server.enabled || off.has(server.id)) continue;
    try {
      client.push(...(await mcpTools(server, signal)));
    } catch {
      /* an unreachable server shouldn't stop the reply */
    }
  }
  return { client, serverWeb: web && protocol === "anthropic" };
}
