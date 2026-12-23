/**
 * The contract between the page and the main-process agent host. Shared by
 * both sides; nothing here may touch `window` or Node APIs.
 */
import type { McpServer, ProviderConnection, ThinkingLevel, ToolActivity } from "../types";
import type { ConfirmCategory } from "../lib/voiceRisk";
import type { RiskJudgeReq } from "../lib/riskJudge";

export type Decision = "allow" | "ask" | "deny";

/**
 * Tool keys the permission engine understands. MCP tools are keyed per server
 * (`mcp.<serverId>`) so a whole server can be allowed or blocked at once.
 */
export type ToolKey =
  | "files.list"
  | "files.read"
  | "files.write"
  | "web.fetch"
  | "web.search"
  | "browser.open"
  | "browser.read"
  | "browser.act"
  | "data.query"
  | "computer.read"
  | "computer.act"
  | "workspace.change"
  | "memory.read"
  | "memory.write"
  | `mcp.${string}`;

export interface PolicyRule {
  id: string;
  /** an agent id, or "*" for every agent */
  agentId: string;
  /** a tool key, or "*" for every tool */
  tool: string;
  decision: Decision;
  createdAt: number;
}

export interface PolicyCheck {
  decision: Decision;
  /** what produced the decision: a saved rule or the built-in default */
  source: "rule" | "default";
  ruleId?: string;
}

export interface AuditEvent {
  seq: number;
  at: number;
  device: string;
  kind: "tool" | "run" | "policy" | "db" | "voice";
  /** set for entries about "Hey Chief" requests and spoken approvals (text only, never audio) */
  source?: "voice";
  runId?: string;
  agentId?: string;
  threadId?: string;
  tool?: string;
  decision?: Decision;
  decidedBy?: "rule" | "default" | "user" | "system";
  outcome?: "ok" | "error" | "denied" | "cancelled" | "started";
  /** human-readable, already redacted (no secrets, no file contents) */
  summary: string;
  durationMs?: number;
  /** sha256 over the previous hash and this event: edits break the chain */
  prev: string;
  hash: string;
}

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

/**
 * An agent backed by an external CLI that speaks the Agent Client Protocol
 * (Claude Code, Codex, Gemini CLI, OpenCode, Hermes…) instead of a model call.
 */
export interface AcpEngine {
  kind: "acp";
  /** preset id (claude-code, codex, gemini, opencode, hermes, custom) — also the permission key */
  preset: string;
  /** the command line that starts the CLI in ACP mode */
  command: string;
}

/**
 * Built-in CLI agents and the command that starts each in ACP mode. These run
 * without a prompt; any other command needs the user's native confirmation.
 */
export const ACP_PRESETS: Record<string, { name: string; command: string; note: string }> = {
  "claude-code": { name: "Claude Code", command: "npx -y @agentclientprotocol/claude-agent-acp", note: "Needs Claude Code installed and logged in." },
  codex: { name: "Codex", command: "npx -y @agentclientprotocol/codex-acp", note: "Needs Codex installed and logged in." },
  gemini: { name: "Gemini CLI", command: "gemini --experimental-acp", note: "Needs the Gemini CLI installed and logged in." },
  opencode: { name: "OpenCode", command: "opencode acp", note: "Needs OpenCode installed." },
  hermes: { name: "Hermes", command: "hermes acp", note: "Needs Hermes Agent installed (pip, with the acp extra)." },
};

export interface RunRequest {
  /** the request id: retrying it returns the same run, never a second one */
  runId: string;
  /** came from a "Hey Chief" request: paying and deleting always ask, and in Strict sending and the rest too. "chief" = the voice thread
   *  itself (full access unless set); "teammate" = a thread it asked (keeps its own level). */
  voice?: "chief" | "teammate";
  /** voice runs: the fast model that judges unclear steps, and the user's spoken request (src/lib/riskJudge.ts) */
  riskJudge?: RiskJudgeReq;
  /** voice head start: started on a partial transcript. Reads that need no card go ahead; every other step waits
   *  until the page calls host.release (src/host/hold.ts). Ignored for CLI-engine runs. */
  held?: true;
  threadId: string;
  botId: string;
  /** the agent's name, shown to other runs waiting for the screen */
  botName?: string;
  /** the reply message this run writes into */
  messageId: string;
  /** opaque to the host; handed back so the page can finish the run after a reload */
  meta: Record<string, unknown>;
  /** set for CLI-backed agents; connection/model are then ignored */
  engine?: AcpEngine;
  connection: ProviderConnection;
  modelId: string;
  system: string;
  turns: ChatTurn[];
  /** the user's own messages in this thread (only what they typed, without an automation's data): what they write
   *  counts as theirs to send (src/lib/outboundCheck.ts). Without it, nothing does. */
  own?: string[];
  /** what the user wrote as instructions: the agent's own, About me and Rules for every agent. Counts as theirs to
   *  send; the rest of the system prompt (memory, lessons, teammates' messages) doesn't. */
  ownInstructions?: string;
  thinking: ThinkingLevel;
  tools: {
    /** Pure-text requests must not discover or execute any tools, including app brokers. */
    disabled?: boolean;
    web: boolean;
    files: boolean;
    mcpServers: McpServer[];
    /** Clowder app ids (gmail, github…) the agent may use; main checks they're really connected */
    apps: string[];
    /** Catalog apps this agent may offer to connect; offering never starts sign-in. */
    appConnections?: string[];
    /** drive the built-in browser shown in the Browser tab */
    browser?: boolean;
    /** read-only SQL over the workspace (the Data tab's tables) */
    data?: boolean;
    /** see and operate windows on this PC through Windows UI Automation */
    computer?: boolean;
    /** an Orgo cloud computer (its id) the agent may see and operate */
    cloud?: string;
    /** the Chief of Staff may create and change agents, automations and tasks */
    workspace?: boolean;
    /** the agent keeps notes in its MEMORY.md and gets them every turn */
    memory?: boolean;
    /** which browser session it drives: "shared" or its own id */
    browserKey?: string;
  };
}

export interface RunResult {
  text: string;
  input: number;
  output: number;
  cacheRead: number;
  refused?: boolean;
  servedBy?: string;
}

export interface ApprovalRequest {
  type: "approval";
  runId: string;
  approvalId: string;
  threadId: string;
  botId: string;
  tool: string;
  summary: string;
  preview?: string;
  /** the thread has no access level yet: ask Full / Semi-governed / No access once, for the whole thread */
  access?: boolean;
  /** a voice run's always-confirm category: asked whatever the access level */
  confirm?: ConfirmCategory;
  /** an acting screen_* step's working window: the card offers "Allow for this task in this window" */
  window?: { handle: number; title: string };
  /** the outbound check held this step: why ("link to evil.com isn't one of yours"), and what "Always allow" would add,
   *  as the card names it (a number by its last 4 digits) */
  held?: { reasons: string[]; allow?: string[] };
}

/** How much an agent may do in one thread without asking, chosen once per thread. */
export type ThreadAccess = "full" | "semi" | "ask" | "none";
export const THREAD_ACCESS: ThreadAccess[] = ["full", "semi", "ask", "none"];

/**
 * Actions on the agent's own computers (the private desktop, an Orgo cloud computer):
 * free in a semi-governed thread. Everything else that asks (your files, your PC,
 * your own computers, websites, apps, your Clowder setup) still asks there.
 */
export const SANDBOX_KEYS = new Set(["cloud.act"]);

/**
 * What a thread's access level says about an action Permissions would ask about:
 * allow or deny it outright, ask once for the whole thread (no level yet), or ask
 * about this one action.
 */
export function accessDecision(level: ThreadAccess | undefined, key: string): "allow" | "deny" | "ask-thread" | "ask-action" {
  if (!level) return "ask-thread";
  if (level === "full") return "allow";
  if (level === "none") return "deny";
  if (level === "semi" && SANDBOX_KEYS.has(key)) return "allow";
  return "ask-action";
}

/**
 * The access decision for a "Hey Chief" run. An action Relaxed / Strict asks about asks whatever the level allows;
 * "No access" still denies. The Chief's own voice thread has full access when it has no level (an
 * access card can't be answered by voice); a teammate the Chief asked keeps its level, and with none
 * gets its usual access card ("ask-thread").
 */
export function voiceDecision(
  level: ThreadAccess | undefined,
  forced: boolean,
  key: string,
  fullByDefault: boolean,
): "allow" | "deny" | "ask-action" | "ask-thread" {
  if (level === "none") return "deny";
  if (forced) return "ask-action";
  if (level === undefined && !fullByDefault) return "ask-thread";
  const step = accessDecision(level ?? "full", key);
  return step === "ask-thread" ? "ask-action" : step;
}

/** Every run event carries `seq`, so a page that reattaches skips what it already applied. */
export type HostEvent =
  | { type: "text"; runId: string; seq: number; delta: string }
  | { type: "tool"; runId: string; seq: number; activity: ToolActivity }
  | (ApprovalRequest & { seq: number })
  | { type: "approval-closed"; runId: string; seq: number; approvalId: string; ok: boolean }
  | { type: "done"; runId: string; seq: number; result: RunResult }
  /** `acted`: the acting steps (sends, writes, actions) that ran before it failed; the page never retries such a run */
  | { type: "error"; runId: string; seq: number; message: string; detail?: string; aborted?: boolean; acted?: string[] }
  /** the voice risk judge was asked: its tokens, for usage and monthly limits (not kept in the snapshot) */
  | { type: "risk-check"; runId: string; seq: number; connectionId: string; model: string; input: number; output: number };

/**
 * A run's lifecycle, as Cloudroom's receipts: accepted → running, then one end
 * state. `unknown_after_restart` means the app quit or crashed mid-run; that
 * work is never resent automatically.
 */
export type RunStatus = "accepted" | "running" | "completed" | "interrupted" | "failed" | "unknown_after_restart";

/** Everything the page needs to rebuild a run's reply after a reload. */
export interface RunSnapshot {
  runId: string;
  threadId: string;
  botId: string;
  messageId: string;
  meta: Record<string, unknown>;
  status: RunStatus;
  seq: number;
  text: string;
  tools: ToolActivity[];
  approvals: ApprovalRequest[];
  result?: RunResult;
  error?: { message: string; detail?: string; acted?: string[] };
  startedAt: number;
  endedAt?: number;
}

export interface RunInfo {
  runId: string;
  threadId: string;
  botId: string;
  model: string;
  startedAt: number;
}

export type DbPhase = "off" | "connecting" | "online" | "offline" | "error";

export interface DbStatus {
  phase: DbPhase;
  /** host and database name only; never the user or password */
  target?: string;
  tls?: "verified" | "unverified" | "none";
  lastSyncAt?: number;
  pending: number;
  /** deletions waiting for the user's OK before they reach the database */
  held?: number;
  error?: string;
}

export const TOOL_LABELS: Record<string, string> = {
  "apps.offer": "Offer app connections in chat",
  "files.list": "List files",
  "files.read": "Read files",
  "files.write": "Write files",
  "web.fetch": "Fetch web pages",
  "api.call": "Call APIs with saved keys",
  "web.search": "Web search (Claude)",
  "browser.open": "Open pages in the browser",
  "browser.read": "Read the browser page",
  "browser.act": "Click and type in the browser",
  "data.query": "Query workspace data",
  "computer.read": "Read windows on this PC",
  "computer.act": "Click and type on this PC",
  "workspace.change": "Create and change agents, automations and tasks",
  "memory.read": "Read its memory notes",
  "memory.write": "Save and tidy its memory notes",
  "mcp.composio": "Connected apps",
};

const BROWSER_ACT = new Set(["browser_click", "browser_type", "browser_scroll", "browser_back"]);
const COMPUTER_ACT = new Set(["computer_open", "computer_media", "computer_focus", "computer_click", "computer_type", "computer_key"]);

export function toolKeyFor(name: string, mcpServerId?: string): string {
  if (mcpServerId) return `mcp.${mcpServerId}`;
  switch (name) {
    case "request_app_connection":
      return "apps.offer";
    case "list_files":
      return "files.list";
    case "read_file":
    case "canvas_read":
      return "files.read";
    case "write_file":
    case "canvas_edit":
      return "files.write";
    case "fetch_url":
      return "web.fetch";
    case "browser_open":
      return "browser.open";
    case "browser_read":
      return "browser.read";
    case "query_workspace":
      return "data.query";
    case "computer_windows":
    case "computer_read":
      return "computer.read";
    default:
      if (name.startsWith("workspace_")) return "workspace.change";
      if (name === "memory_read" || name === "playbook_read" || name === "recall_past_work") return "memory.read";
      if (name === "lesson_save" || name === "playbook_save" || name === "share_with_team") return "memory.write";
      if (name.startsWith("memory_")) return "memory.write";
      if (BROWSER_ACT.has(name)) return "browser.act";
      if (COMPUTER_ACT.has(name)) return "computer.act";
      // looking and zooming only capture the window
      if (name === "screen_look" || name === "screen_zoom") return "computer.read";
      if (name.startsWith("screen_")) return "computer.act";
      // a cloud computer is the agent's own sandbox: looking is free, acting asks
      if (name === "cloud_screenshot") return "cloud.read";
      if (name.startsWith("cloud_")) return "cloud.act";
      return name;
  }
}

/** Built-in defaults when no rule matches: reads are free, side effects ask. */
export function defaultDecision(tool: string): Decision {
  if (tool === "files.write") return "ask";
  // a saved key can change or spend things on another service
  if (tool === "api.call") return "ask";
  // clicking or typing on a site can buy, post or delete things
  if (tool === "browser.act") return "ask";
  // anything on the real screen asks: reading it shows the agent your windows
  if (tool.startsWith("computer.")) return "ask";
  // clicking, typing or running commands on a cloud computer
  if (tool === "cloud.act") return "ask";
  // commands on one of the user's own computers (My computer, over Tailscale SSH)
  if (tool === "remote.act") return "ask";
  // the agent is changing the user's own setup: show exactly what, every time
  if (tool === "workspace.change") return "ask";
  if (tool.startsWith("mcp.")) return "ask";
  // a CLI agent asking permission is about to act on this computer
  if (tool.startsWith("cli.")) return "ask";
  return "allow";
}

/**
 * Most specific rule wins: agent+tool, then agent+any, then any+tool, then
 * any+any, then the built-in default. A model's own judgement never enters.
 */
export function evaluate(rules: PolicyRule[], agentId: string, tool: string): PolicyCheck {
  const order: [string, string][] = [
    [agentId, tool],
    [agentId, "*"],
    ["*", tool],
    ["*", "*"],
  ];
  for (const [a, t] of order) {
    const rule = rules.find((r) => r.agentId === a && r.tool === t);
    if (rule) return { decision: rule.decision, source: "rule", ruleId: rule.id };
  }
  return { decision: defaultDecision(tool), source: "default" };
}

/* ------------------------------------------------------------ mcp plugins */

/** One setting a catalog plugin needs: a folder/file path, text, or a secret env var. */
export interface PluginInput {
  key: string;
  label: string;
  kind: "path" | "text" | "secret";
  /** set when the value goes into an environment variable rather than the arguments */
  env?: string;
  placeholder?: string;
  required?: boolean;
}

export interface CatalogPlugin {
  id: string;
  name: string;
  description: string;
  /** needs Node.js (npx) or Python's uv (uvx) */
  runtime: "node" | "python";
  command: string;
  /** "{key}" is replaced by that input's value */
  args: string[];
  inputs?: PluginInput[];
}

/** Popular MCP plugins, one click to add. Every command is still confirmed natively once. */
export const MCP_CATALOG: CatalogPlugin[] = [
  { id: "filesystem", name: "Filesystem", description: "Read, write and search files in one folder", runtime: "node", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "{folder}"], inputs: [{ key: "folder", label: "Folder it may use", kind: "path", required: true, placeholder: "C:\\Users\\you\\Documents\\project" }] },
  { id: "git", name: "Git", description: "Read history, diffs and branches of a repository", runtime: "python", command: "uvx", args: ["mcp-server-git", "--repository", "{repo}"], inputs: [{ key: "repo", label: "Repository folder", kind: "path", required: true }] },
  { id: "fetch", name: "Fetch", description: "Fetch web pages and turn them into markdown", runtime: "python", command: "uvx", args: ["mcp-server-fetch"] },
  { id: "memory", name: "Memory", description: "A knowledge graph agents can remember facts in", runtime: "node", command: "npx", args: ["-y", "@modelcontextprotocol/server-memory"] },
  { id: "sequential-thinking", name: "Sequential thinking", description: "Step-by-step problem solving with revisions", runtime: "node", command: "npx", args: ["-y", "@modelcontextprotocol/server-sequential-thinking"] },
  { id: "time", name: "Time", description: "Current time and time-zone conversion", runtime: "python", command: "uvx", args: ["mcp-server-time"] },
  { id: "playwright", name: "Playwright browser", description: "Drive a real browser: open pages, click, fill forms", runtime: "node", command: "npx", args: ["-y", "@playwright/mcp@latest"] },
  { id: "sqlite", name: "SQLite", description: "Query and change a SQLite database file", runtime: "python", command: "uvx", args: ["mcp-server-sqlite", "--db-path", "{db}"], inputs: [{ key: "db", label: "Database file", kind: "path", required: true, placeholder: "C:\\data\\app.db" }] },
  { id: "context7", name: "Context7", description: "Up-to-date docs and code examples for libraries", runtime: "node", command: "npx", args: ["-y", "@upstash/context7-mcp"] },
  { id: "brave-search", name: "Brave Search", description: "Web and local search through Brave", runtime: "node", command: "npx", args: ["-y", "@brave/brave-search-mcp-server"], inputs: [{ key: "key", label: "Brave Search API key", kind: "secret", env: "BRAVE_API_KEY", required: true }] },
];

/** A server found in the MCP Registry or an existing Claude Desktop / Cursor config. */
export interface PluginCandidate {
  /** stable key for picking it (import: "source:name") */
  key: string;
  name: string;
  description?: string;
  source: "registry" | "import";
  /** where an import came from, e.g. "Claude Desktop" */
  origin?: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  /** env vars it needs (registry) or has set (import; values stay in the main process) */
  env: { name: string; description?: string; secret?: boolean; required?: boolean }[];
}

/* ------------------------------------------------------------------ sync */

/** Tables the sync engine mirrors; `messages` rows are keyed by thread + id. */
export type SyncTable = "bots" | "threads" | "messages" | "automations" | "usage" | "settings";

/** One row that arrived from the database; `doc: null` means it was deleted. */
export interface RemoteChange {
  table: SyncTable;
  key: string[];
  doc: unknown | null;
  seq?: number;
}

/** Usage records carry no id of their own; this one is stable across devices. */
export function usageId(r: { at: number; connectionId: string; model: string; botId: string }): string {
  return `${r.at}:${r.connectionId}:${r.model}:${r.botId}`;
}

/** Settings that sync between devices (window layout and open tabs stay local). */
export const SYNCED_SETTINGS = [
  "connections",
  "prefs",
  "apps",
  "mcpServers",
  "skills",
  "answers",
  "dismissed",
  "seen",
  "tasks",
  "goals",
] as const;
