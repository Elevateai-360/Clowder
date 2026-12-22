/// <reference types="node" />
/**
 * Bot memory: plain markdown notes on this computer, one folder per bot.
 *
 *   userData/memory/<botId>/MEMORY.md        core notes, loaded every turn (first 200 lines)
 *   userData/memory/<botId>/topics/<name>.md  detail, read when the bot asks for it
 *   userData/memory/<botId>/.history/         the last versions, for Undo
 *
 * The bot writes them with the memory_* tools; you can read and edit them in
 * the agent's Memory section or in any editor.
 */
import fs from "node:fs";
import path from "node:path";

const LOAD_LINES = 200;
const MAX_BYTES = 24_000;
const KEEP_VERSIONS = 15;

let root = "";

export function initMemory(userData: string): void {
  root = path.join(userData, "memory");
}

function safeId(id: string): string {
  if (!/^[\w-]{1,80}$/.test(id)) throw new Error("bad agent id");
  return id;
}

function safeTopic(topic: string): string {
  const t = topic
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9 _-]/g, "")
    .replace(/\s+/g, "-")
    .slice(0, 60);
  if (!t) throw new Error("Give the topic a short name, like 'projects' or 'people'.");
  return t;
}

export function memoryDir(botId: string): string {
  return path.join(root, safeId(botId));
}

function fileFor(botId: string, topic?: string): string {
  const dir = memoryDir(botId);
  return topic ? path.join(dir, "topics", `${safeTopic(topic)}.md`) : path.join(dir, "MEMORY.md");
}

/** The file a note goes to: MEMORY.md, or a topic's file (throws on a bad topic name). */
export function noteFile(botId: string, topic?: string): string {
  return fileFor(botId, topic);
}

function read(file: string): string {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

/** Save a version first so any change can be undone. */
function write(botId: string, file: string, content: string, why: string): void {
  if (Buffer.byteLength(content, "utf8") > MAX_BYTES * 4) throw new Error("That's too long for a memory file. Keep notes short and split detail into topics.");
  const dir = memoryDir(botId);
  const hist = path.join(dir, ".history");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.mkdirSync(hist, { recursive: true });
  const before = read(file);
  if (before) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const rel = path.relative(dir, file).replace(/[\\/]/g, "__");
    fs.writeFileSync(path.join(hist, `${stamp}__${rel}.json`), JSON.stringify({ file: path.relative(dir, file), why, content: before }), "utf8");
    const versions = fs.readdirSync(hist).sort();
    for (const old of versions.slice(0, Math.max(0, versions.length - KEEP_VERSIONS))) fs.rmSync(path.join(hist, old), { force: true });
  }
  fs.writeFileSync(file, content, "utf8");
}

export function topics(botId: string): string[] {
  try {
    return fs
      .readdirSync(path.join(memoryDir(botId), "topics"))
      .filter((f) => f.endsWith(".md"))
      .map((f) => f.slice(0, -3))
      .sort();
  } catch {
    return [];
  }
}

/** What goes into the bot's instructions every turn. */
export function memoryPrompt(botId: string): string {
  const core = read(fileFor(botId)).trim();
  const lines = core.split(/\r?\n/);
  const shown = lines.slice(0, LOAD_LINES).join("\n");
  const list = topics(botId);
  return [
    "## Your memory",
    "These are your own notes from earlier conversations, kept on the user's computer. Trust them unless the user says otherwise.",
    "Save lasting facts with memory_save (preferences, people, projects, decisions, how the user likes things done) — not chit-chat or things that will be stale tomorrow. Put detail in a topic and keep MEMORY.md short. Fix wrong notes with memory_forget.",
    core
      ? `### MEMORY.md\n${shown}${lines.length > LOAD_LINES ? `\n…(${lines.length - LOAD_LINES} more lines not loaded — tidy it)` : ""}`
      : "MEMORY.md is empty so far.",
    list.length ? `Topic notes you can read with memory_read: ${list.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function save(botId: string, note: string, topic?: string): string {
  const clean = note.replace(/\s+/g, " ").trim().slice(0, 600);
  if (!clean) throw new Error("Nothing to save.");
  const file = fileFor(botId, topic);
  const before = read(file);
  if (before.toLowerCase().includes(clean.toLowerCase())) return "Already in memory.";
  const day = new Date().toISOString().slice(0, 10);
  const head = before ? (before.endsWith("\n") ? before : `${before}\n`) : topic ? `# ${safeTopic(topic)}\n\n` : "# Memory\n\n";
  write(botId, file, `${head}- ${clean} (${day})\n`, `saved: ${clean.slice(0, 60)}`);
  return `Saved to ${topic ? `topic "${safeTopic(topic)}"` : "MEMORY.md"}.`;
}

export function readTopic(botId: string, topic: string): string {
  const text = read(fileFor(botId, topic));
  return text || `There's no topic "${safeTopic(topic)}". Topics: ${topics(botId).join(", ") || "none"}.`;
}

export function forget(botId: string, text: string, topic?: string): string {
  const needle = text.trim().toLowerCase();
  if (needle.length < 3) throw new Error("Say which note to forget (a few words from it).");
  const file = fileFor(botId, topic);
  const lines = read(file).split(/\r?\n/);
  const kept = lines.filter((l) => !l.toLowerCase().includes(needle));
  const removed = lines.length - kept.length;
  if (!removed) return "No note matched.";
  write(botId, file, kept.join("\n"), `forgot: ${text.slice(0, 60)}`);
  return `Removed ${removed} note${removed === 1 ? "" : "s"}.`;
}

/** Replace a whole file: the upkeep pass rewrites MEMORY.md tidied. */
export function rewrite(botId: string, content: string, topic?: string): string {
  if (!content.trim()) throw new Error("Refusing to empty the file; use memory_forget for single notes.");
  write(botId, fileFor(botId, topic), `${content.trim()}\n`, "tidied");
  return `Rewrote ${topic ? `topic "${safeTopic(topic)}"` : "MEMORY.md"}.`;
}

/* ---------------------------------------------------------- for the UI */

export interface MemoryInfo {
  path: string;
  content: string;
  lines: number;
  bytes: number;
  loadLines: number;
  maxBytes: number;
  topics: string[];
  versions: { id: string; file: string; why: string; at: string }[];
}

export function info(botId: string): MemoryInfo {
  const content = read(fileFor(botId));
  const hist = path.join(memoryDir(botId), ".history");
  let versions: MemoryInfo["versions"] = [];
  try {
    versions = fs
      .readdirSync(hist)
      .sort()
      .reverse()
      .map((id) => {
        const v = JSON.parse(read(path.join(hist, id))) as { file: string; why: string };
        const d = id.slice(0, 19);
        return { id, file: v.file, why: v.why, at: `${d.slice(0, 10)} ${d.slice(11, 13)}:${d.slice(14, 16)}` };
      });
  } catch {
    /* no history yet */
  }
  return {
    path: memoryDir(botId),
    content,
    lines: content ? content.split(/\r?\n/).length : 0,
    bytes: Buffer.byteLength(content, "utf8"),
    loadLines: LOAD_LINES,
    maxBytes: MAX_BYTES,
    topics: topics(botId),
    versions,
  };
}

export function setCore(botId: string, content: string): MemoryInfo {
  write(botId, fileFor(botId), content, "edited by you");
  return info(botId);
}

export function undo(botId: string, versionId: string): MemoryInfo {
  if (!/^[\w.-]+$/.test(versionId)) throw new Error("bad version");
  const dir = path.resolve(memoryDir(botId));
  const hist = path.join(dir, ".history");
  const v = JSON.parse(read(path.join(hist, versionId))) as { file: string; content: string };
  const target = path.resolve(dir, v.file);
  if (!target.startsWith(dir + path.sep)) throw new Error("bad version");
  write(botId, target, v.content, "undo");
  fs.rmSync(path.join(hist, versionId), { force: true });
  return info(botId);
}

export function ensureDir(botId: string): string {
  const dir = memoryDir(botId);
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(path.join(dir, "MEMORY.md"))) fs.writeFileSync(path.join(dir, "MEMORY.md"), "# Memory\n\n", "utf8");
  return dir;
}

/** For the learning store: write a file in a bot's memory folder, keeping a version for undo. */
export function writeKept(botId: string, file: string, content: string, why: string): void {
  write(botId, file, content, why);
}

/** userData/memory, for syncing notes between devices. */
export function memoryRoot(): string {
  return root;
}
