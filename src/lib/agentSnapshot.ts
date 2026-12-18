/**
 * The shareable copy of an agent ("Share agent").
 *
 * The page builds the part it owns (profile, skills, threads, automations, the
 * list of files the agent wrote); the main process adds memory notes, lessons
 * and playbooks and the files' contents, then packs and uploads it.
 *
 * What never goes in: model API keys, MCP tokens and other vault secrets (they
 * aren't in app state at all), the sender's budget and spend, local paths,
 * the CLI command line, run bookkeeping. Every string is also scrubbed for
 * anything shaped like a key or token, in case one was pasted into a chat.
 */
import type { AppState } from "../state/store";
import type { Automation, Bot, Message, Skill, Thread } from "../types";

export const SNAPSHOT_FORMAT = "clowder-agent";
export const SNAPSHOT_VERSION = 1;

/** Optional parts; the profile (settings, instructions, skills) always goes. */
export type SharePart = "threads" | "memory" | "learning" | "automations" | "files";
export const SHARE_PARTS: SharePart[] = ["threads", "memory", "learning", "automations", "files"];

/** Bot fields a share carries. Everything else is personal or local to this computer. */
const BOT_FIELDS = [
  "name",
  "from",
  "to",
  "subtitle",
  "modelId",
  "thinking",
  "role",
  "instructions",
  "skills",
  "workplace",
  "computerLabel",
  "disabledTools",
  "memory",
  "memoryUpkeep",
  "backupModels",
  "checkBeforeDone",
  "commands",
  "voice",
  "speakReplies",
  "learning",
] as const satisfies readonly (keyof Bot)[];

export type SharedBot = Pick<Bot, (typeof BOT_FIELDS)[number]> & {
  /** the sender's agent id, so threads and hand-offs can be remapped on import */
  id: string;
  /** an external CLI agent: only which kind, never the command line */
  engine?: { kind: "acp"; preset: string };
  mainThreadId?: string;
};

export type SharedAutomation = Omit<Automation, "nextRun" | "lastRun" | "lastThreadId" | "lastOutcome" | "lastLearned" | "goalId">;

/** What the page sends to the main process. */
export interface AgentPayload {
  agent: SharedBot;
  skills: Skill[];
  threads: Thread[];
  automations: SharedAutomation[];
  /** paths (relative to the agent's working folder) it wrote with write_file */
  filePaths: string[];
  /** names of teammates its hand-offs mention, so the receiver sees who they were */
  teammates: Record<string, string>;
}

/** The whole package as uploaded (gzipped JSON). */
export interface AgentSnapshot {
  format: typeof SNAPSHOT_FORMAT;
  version: typeof SNAPSHOT_VERSION;
  createdAt: number;
  appVersion: string;
  from: { name: string; email: string };
  parts: SharePart[];
  agent: SharedBot;
  skills: Skill[];
  teammates: Record<string, string>;
  threads?: Thread[];
  automations?: SharedAutomation[];
  memory?: { core: string; topics: Record<string, string> };
  learned?: { lessons: unknown[]; playbooks: unknown[] };
  files?: { path: string; content: string }[];
  /** how many key-like strings were removed */
  redactions: number;
}

/** Counts shown before sending and on the receiver's card. */
export interface ShareSummary {
  parts: SharePart[];
  threads: number;
  messages: number;
  memoryLines: number;
  memoryTopics: number;
  lessons: number;
  playbooks: number;
  automations: number;
  files: number;
  /** files left out (too big, unreadable, outside the folder) */
  skippedFiles: number;
  redactions: number;
  bytes: number;
}

/* -------------------------------------------------------- secret scrubbing */

// Shapes of real credentials. Deliberately specific so ordinary text is left alone.
const SECRET_PATTERNS: RegExp[] = [
  /\bsk-(?:ant-|proj-|or-v1-)?[A-Za-z0-9_-]{20,}/g, // Anthropic, OpenAI, OpenRouter
  /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}/g, // Stripe
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}/g, // GitHub
  /\bgithub_pat_[A-Za-z0-9_]{40,}/g,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, // Slack
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key id
  /\bAIza[0-9A-Za-z_-]{35}\b/g, // Google API key
  /\bgsk_[A-Za-z0-9]{40,}/g, // Groq
  /\bhf_[A-Za-z0-9]{30,}/g, // Hugging Face
  /\bsb_secret_[A-Za-z0-9_-]{20,}/g, // Supabase secret key
  /\b(?:ck|ak)_[A-Za-z0-9]{24,}/g, // Composio and similar
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, // JWTs
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];
// these keep their label and only lose the secret part
const LABELLED_PATTERNS: RegExp[] = [
  /\b(Bearer\s+)[A-Za-z0-9._~+/-]{20,}=*/gi,
  /\b(postgres(?:ql)?:\/\/[^:\s/@]+:)[^@\s]+(?=@)/gi, // password in a database URL
];

export const REDACTED = "[secret removed]";

/** Remove key-like strings from every string in a JSON-safe value. */
export function scrub<T>(value: T): { value: T; count: number } {
  let count = 0;
  const clean = (s: string): string => {
    let out = s;
    for (const re of SECRET_PATTERNS)
      out = out.replace(re, () => {
        count++;
        return REDACTED;
      });
    for (const re of LABELLED_PATTERNS)
      out = out.replace(re, (_m: string, label: string) => {
        count++;
        return `${label}${REDACTED}`;
      });
    return out;
  };
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return clean(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      const o: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) o[k] = walk(x);
      return o;
    }
    return v;
  };
  return { value: walk(value) as T, count };
}

/* -------------------------------------------------------------- building */

function sharedBot(bot: Bot): SharedBot {
  const out: Record<string, unknown> = { id: bot.id };
  for (const k of BOT_FIELDS) if (bot[k] !== undefined) out[k] = structuredClone(bot[k]);
  if (bot.engine) out.engine = { kind: bot.engine.kind, preset: bot.engine.preset };
  if (bot.mainThreadId) out.mainThreadId = bot.mainThreadId;
  return out as SharedBot;
}

function cleanMessage(m: Message): Message {
  const { runId: _r, runDone: _d, streaming: _s, cost: _c, ...rest } = m;
  // tool inputs are for this computer's own replies, so they aren't shared
  if (rest.tools) rest.tools = rest.tools.map(({ input: _i, ...t }) => t);
  return structuredClone(rest);
}

function cleanThread(t: Thread): Thread {
  const { queue: _q, queuePaused: _p, originCardId: _o, ...rest } = t;
  return { ...structuredClone(rest), messages: t.messages.filter((m) => !m.streaming).map(cleanMessage) };
}

function cleanAutomation(a: Automation): SharedAutomation {
  const { nextRun: _n, lastRun: _r, lastThreadId: _t, lastOutcome: _o, lastLearned: _l, goalId: _g, ...rest } = a;
  const clean = structuredClone(rest);
  if (clean.externalWatch) { delete clean.externalWatch.armedAt; if (clean.externalWatch.kind === "file") delete clean.externalWatch.deviceId; else delete clean.externalWatch.accountId; }
  return { ...clean, enabled: false };
}

/** The page's half of a share. Secrets are scrubbed later, over the whole package. */
export function buildAgentPayload(state: Pick<AppState, "bots" | "threads" | "skills" | "automations">, botId: string, parts: SharePart[]): AgentPayload {
  const bot = state.bots.find((b) => b.id === botId);
  if (!bot) throw new Error("That agent doesn't exist any more.");
  const want = new Set(parts);

  const own = want.has("threads") || want.has("files") ? Object.values(state.threads).filter((t) => t.botId === botId) : [];

  // files it wrote (each path once), only paths inside its folder
  const filePaths: string[] = [];
  if (want.has("files")) {
    const seen = new Set<string>();
    for (const t of own)
      for (const m of t.messages)
        for (const tool of m.tools ?? [])
          if ((tool.name === "write_file" || tool.name === "canvas_edit") && tool.status === "done" && tool.path && isSafeRelative(tool.path) && !seen.has(tool.path)) {
            seen.add(tool.path);
            filePaths.push(tool.path);
          }
  }

  const threads = want.has("threads") ? own.map(cleanThread) : [];
  const teammates: Record<string, string> = {};
  for (const t of threads)
    for (const m of t.messages) {
      const ids = m.body.kind === "handoff" ? [m.body.fromBotId, m.body.toBotId] : m.botId ? [m.botId] : [];
      if (t.origin) ids.push(t.origin.botId);
      for (const id of ids) {
        if (id === botId || id === "user" || teammates[id]) continue;
        const mate = state.bots.find((b) => b.id === id);
        if (mate) teammates[id] = mate.name;
      }
    }

  return {
    agent: sharedBot(bot),
    skills: state.skills.filter((s) => bot.skills.includes(s.id)).map((s) => structuredClone(s)),
    threads,
    automations: want.has("automations") ? state.automations.filter((a) => a.botId === botId).map(cleanAutomation) : [],
    filePaths,
    teammates,
  };
}

/** A relative path that stays inside the folder (no absolute paths, no ..). */
export function isSafeRelative(p: string): boolean {
  if (!p || p.length > 400 || /^[\\/]/.test(p) || /^[A-Za-z]:/.test(p) || p.includes("\0")) return false;
  return !p.split(/[\\/]+/).some((seg) => seg === "..");
}

export function normalizeEmail(raw: string): string | null {
  const e = raw.trim().toLowerCase();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) && e.length <= 254 ? e : null;
}
