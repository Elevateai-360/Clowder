/// <reference types="node" />
/**
 * "Add to Claude Code / Claude desktop / Codex": puts Clowder's MCP server
 * entry into that app's config, after showing the exact change.
 *
 * The entry holds only how to start Clowder's stdio server (command and
 * arguments, plus a CLOWDER_MCP_ENTRY marker in env that every one of these
 * configs accepts). Never a token or secret: the server reads its token from
 * Clowder's own folder.
 *
 * Writing safely:
 * - refuse a symlinked config file, and an existing `clowder` entry that isn't Clowder's
 * - back the file up, write a temp file next to it, rename it over the original
 * - read it back and check that only the `clowder` entry changed; if anything
 *   else did, put the backup back
 * - Claude Code: `claude mcp add-json` when a real claude executable is on PATH
 *   (and there's no entry yet), else ~/.claude.json directly
 */
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export type InstallTarget = "claude-code" | "claude-desktop" | "codex";
export const INSTALL_TARGETS: InstallTarget[] = ["claude-code", "claude-desktop", "codex"];

export const MARKER = "CLOWDER_MCP_ENTRY";
export const SERVER_NAME = "clowder";

export interface ServerEntry {
  command: string;
  args: string[];
  env: Record<string, string>;
}

export interface InstallDeps {
  home: string;
  platform: NodeJS.Platform;
  /** %APPDATA% and %LOCALAPPDATA% on Windows */
  appData?: string;
  localAppData?: string;
  entry: ServerEntry;
  /** a real claude executable on PATH, or null */
  findClaude?: () => string | null;
  runClaude?: (exe: string, args: string[]) => Promise<{ code: number; stderr: string }>;
  /** checks only: runs between writing and reading back */
  afterWrite?: (file: string) => void;
  /** checks only: runs between writing the temp file and replacing the real one */
  beforeRename?: (file: string) => void;
}

export interface InstallPlan {
  target: InstallTarget;
  /** what will change, shown before Apply */
  preview: string;
  /** "already" when the same entry is already there; "added" once Apply has written it */
  state: "ready" | "already" | "added" | "refused";
  reason?: string;
  /** a fingerprint of the files as previewed; Apply refuses if they changed since */
  fingerprint: string;
}

interface FileStep {
  kind: "json" | "toml";
  file: string;
  before: string | null;
  after: string;
}

/* ------------------------------------------------------------- helpers */

const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

function readMaybe(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`Couldn't read ${file}: ${(e as Error).message}`);
  }
}

function refuseSymlink(file: string): void {
  try {
    if (fs.lstatSync(file).isSymbolicLink()) throw new Error(`${file} is a symbolic link. Clowder won't write through it; add the entry by hand.`);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
}

const isOurs = (entry: unknown) => !!entry && typeof entry === "object" && (entry as { env?: Record<string, unknown> }).env?.[MARKER] === "1";

function sameEntry(a: unknown, b: ServerEntry, withType = false): boolean {
  if (!a || typeof a !== "object") return false;
  const x = a as Partial<ServerEntry> & { type?: string };
  return x.command === b.command && JSON.stringify(x.args ?? []) === JSON.stringify(b.args) && JSON.stringify(x.env ?? {}) === JSON.stringify(b.env) && (!withType || !x.type || x.type === "stdio");
}

function parseJson(file: string, text: string | null): Record<string, unknown> {
  if (text === null || !text.trim()) return {};
  try {
    const v = JSON.parse(text) as unknown;
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    /* below */
  }
  throw new Error(`${file} isn't valid JSON. Fix it (or move it aside) first.`);
}

const withoutClowder = (doc: Record<string, unknown>) => {
  const servers = doc.mcpServers && typeof doc.mcpServers === "object" ? { ...(doc.mcpServers as Record<string, unknown>) } : undefined;
  if (servers) delete servers[SERVER_NAME];
  const copy: Record<string, unknown> = { ...doc };
  if (servers === undefined || !Object.keys(servers).length) delete copy.mcpServers;
  else copy.mcpServers = servers;
  return JSON.stringify(sortKeys(copy));
};

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]));
  return v;
}

const indent = (text: string, mark: string) => text.split("\n").map((l) => `${mark} ${l}`).join("\n");

/* --------------------------------------------------------------- json */

function jsonStep(file: string, entry: Record<string, unknown>, base: ServerEntry): { step: FileStep; old: unknown } | "already" {
  refuseSymlink(file);
  const before = readMaybe(file);
  const doc = parseJson(file, before);
  const servers = (doc.mcpServers && typeof doc.mcpServers === "object" ? doc.mcpServers : {}) as Record<string, unknown>;
  const old = servers[SERVER_NAME];
  if (old !== undefined && !isOurs(old)) throw new Error(`${file} already has an MCP server named "clowder" that Clowder didn't add. Rename or remove it first.`);
  if (old !== undefined && sameEntry(old, base, true)) return "already";
  const next = { ...doc, mcpServers: { ...servers, [SERVER_NAME]: entry } };
  return { step: { kind: "json", file, before, after: JSON.stringify(next, null, 2) + "\n" }, old };
}

function jsonPreview(file: string, old: unknown, entry: unknown): string {
  return [
    file,
    `  "mcpServers": {`,
    ...(old !== undefined ? [indent(`"clowder": ${JSON.stringify(old, null, 2)}`, "-")] : []),
    indent(`"clowder": ${JSON.stringify(entry, null, 2)}`, "+"),
    `  }`,
    "Nothing else in the file changes.",
  ].join("\n");
}

/* --------------------------------------------------------------- toml */

const tomlString = (s: string) => JSON.stringify(s);

export function tomlBlock(e: ServerEntry): string {
  const env = Object.entries(e.env)
    .map(([k, v]) => `${k} = ${tomlString(v)}`)
    .join(", ");
  return [`[mcp_servers.${SERVER_NAME}]`, `command = ${tomlString(e.command)}`, `args = [${e.args.map(tomlString).join(", ")}]`, `env = { ${env} }`].join("\n");
}

const HEADER = /^\s*\[\s*mcp_servers\s*\.\s*("clowder"|'clowder'|clowder)\s*\]\s*(#.*)?$/;
const SUBHEADER = /^\s*\[\s*mcp_servers\s*\.\s*("clowder"|'clowder'|clowder)\s*\./;

/** How many array brackets a line opens minus closes, ignoring strings and comments. */
function bracketDepth(line: string): number {
  let depth = 0;
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "#") break;
    else if (c === "[") depth++;
    else if (c === "]") depth--;
  }
  return depth;
}

/** The [mcp_servers.clowder] block (with its sub-tables): its line range and text, or null. */
export function findTomlBlock(text: string): { start: number; end: number; text: string } | null {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => HEADER.test(l));
  if (start < 0) return null;
  let end = start + 1;
  // a line starting with "[" inside a multi-line array is a value, not the next table
  let open = 0;
  while (end < lines.length && (open > 0 || !(/^\s*\[/.test(lines[end]!) && !SUBHEADER.test(lines[end]!)))) {
    open = Math.max(0, open + bracketDepth(lines[end]!));
    end++;
  }
  // trailing blank lines belong to the gap, not the block
  while (end > start + 1 && !lines[end - 1]!.trim()) end--;
  return { start, end, text: lines.slice(start, end).join("\n") };
}

const stripBlock = (text: string) => {
  const b = findTomlBlock(text);
  const lines = text.split(/\r?\n/);
  const rest = b ? [...lines.slice(0, b.start), ...lines.slice(b.end)] : lines;
  return rest.map((l) => l.trimEnd()).filter((l) => l).join("\n");
};

/**
 * A clowder server written some other way: inline (`clowder = {…}` under [mcp_servers]), as dotted
 * keys (`mcp_servers.clowder.command = …`, or `clowder.command` under [mcp_servers]), or as
 * sub-tables without the main table. Clowder only edits the plain [mcp_servers.clowder] table.
 */
export function otherTomlForms(text: string): boolean {
  const lines = text.split(/\r?\n/);
  let table = "";
  let headers = 0;
  let subs = 0;
  let open = 0;
  for (const line of lines) {
    if (open === 0) {
      if (/^\s*\[\[/.test(line)) {
        table = "[[array]]";
        continue;
      }
      const h = /^\s*\[\s*([^\]]+?)\s*\]\s*(#.*)?$/.exec(line);
      if (h) {
        table = h[1]!.replace(/\s+/g, "").replace(/["']/g, "");
        if (HEADER.test(line)) headers++;
        else if (SUBHEADER.test(line)) subs++;
        continue;
      }
      if (table === "mcp_servers" && /^\s*("clowder"|'clowder'|clowder)\s*[=.]/.test(line)) return true;
      if (table === "" && /^\s*("mcp_servers"|mcp_servers)\s*\.\s*("clowder"|'clowder'|clowder)\s*[=.]/.test(line)) return true;
      if (table === "" && /^\s*("mcp_servers"|mcp_servers)\s*=/.test(line) && /\bclowder\b/.test(line)) return true;
    }
    open = Math.max(0, open + bracketDepth(line));
  }
  return (subs > 0 && headers === 0) || headers > 1;
}

function tomlStep(file: string, e: ServerEntry): { step: FileStep; old: string | null } | "already" {
  refuseSymlink(file);
  const before = readMaybe(file);
  const text = before ?? "";
  if (otherTomlForms(text)) throw new Error(`${file} already defines a "clowder" MCP server in a form Clowder won't edit (inline or dotted keys). Change it by hand, or remove it first.`);
  const block = findTomlBlock(text);
  if (block && !block.text.includes(MARKER)) throw new Error(`${file} already has an [mcp_servers.clowder] that Clowder didn't add. Rename or remove it first.`);
  const ours = tomlBlock(e);
  if (block && block.text.trim() === ours) return "already";
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  let after: string;
  if (block) {
    const lines = text.split(/\r?\n/);
    after = [...lines.slice(0, block.start), ...ours.split("\n"), ...lines.slice(block.end)].join(eol);
  } else {
    const trimmed = text.replace(/\s+$/, "");
    after = (trimmed ? trimmed + eol + eol : "") + ours.split("\n").join(eol) + eol;
  }
  return { step: { kind: "toml", file, before, after }, old: block?.text ?? null };
}

/* ------------------------------------------------------------ targets */

function claudeCodeFile(d: InstallDeps): string {
  return path.join(d.home, ".claude.json");
}

/** Claude desktop's config files: the normal one, the Microsoft Store copy when present, the Mac path. */
export function claudeDesktopFiles(d: InstallDeps): string[] {
  if (d.platform === "darwin") return [path.join(d.home, "Library", "Application Support", "Claude", "claude_desktop_config.json")];
  if (d.platform !== "win32") return [path.join(d.home, ".config", "Claude", "claude_desktop_config.json")];
  const files = [path.join(d.appData ?? path.join(d.home, "AppData", "Roaming"), "Claude", "claude_desktop_config.json")];
  const packages = path.join(d.localAppData ?? path.join(d.home, "AppData", "Local"), "Packages");
  try {
    for (const name of fs.readdirSync(packages)) {
      if (!/^Claude_/i.test(name)) continue;
      const dir = path.join(packages, name, "LocalCache", "Roaming", "Claude");
      if (fs.existsSync(dir)) files.push(path.join(dir, "claude_desktop_config.json"));
    }
  } catch {
    /* no Store apps folder */
  }
  return files;
}

function codexFile(d: InstallDeps): string {
  return path.join(d.home, ".codex", "config.toml");
}

const desktopEntry = (e: ServerEntry) => ({ command: e.command, args: e.args, env: e.env });
const codeEntry = (e: ServerEntry) => ({ type: "stdio", command: e.command, args: e.args, env: e.env });

interface Built {
  plan: InstallPlan;
  steps: FileStep[];
  cli?: { exe: string; args: string[]; file: string; before: string | null };
}

function build(target: InstallTarget, d: InstallDeps): Built {
  const steps: FileStep[] = [];
  const previews: string[] = [];
  let cli: Built["cli"];
  let already = 0;
  let total = 0;
  try {
    if (target === "claude-code") {
      total = 1;
      const file = claudeCodeFile(d);
      const r = jsonStep(file, codeEntry(d.entry), d.entry);
      if (r === "already") already++;
      else {
        const exe = d.findClaude?.() ?? null;
        if (exe && r.old === undefined) {
          const args = ["mcp", "add-json", "--scope", "user", SERVER_NAME, JSON.stringify(codeEntry(d.entry))];
          cli = { exe, args, file, before: r.step.before };
          previews.push(`Runs: claude ${args.slice(0, -1).join(" ")} '${args.at(-1)}'\n\n${jsonPreview(file, r.old, codeEntry(d.entry))}`);
        } else {
          steps.push(r.step);
          previews.push(jsonPreview(file, r.old, codeEntry(d.entry)));
        }
      }
    } else if (target === "claude-desktop") {
      const files = claudeDesktopFiles(d);
      // the Store copy only when it's there; the normal one always
      total = files.length;
      for (const file of files) {
        const r = jsonStep(file, desktopEntry(d.entry), d.entry);
        if (r === "already") already++;
        else {
          steps.push(r.step);
          previews.push(jsonPreview(file, r.old, desktopEntry(d.entry)));
        }
      }
    } else {
      total = 1;
      const file = codexFile(d);
      const r = tomlStep(file, d.entry);
      if (r === "already") already++;
      else {
        steps.push(r.step);
        previews.push([file, ...(r.old ? [indent(r.old, "-")] : []), indent(tomlBlock(d.entry), "+"), "Nothing else in the file changes."].join("\n"));
      }
    }
  } catch (error) {
    return { plan: { target, preview: "", state: "refused", reason: error instanceof Error ? error.message : String(error), fingerprint: "" }, steps: [] };
  }
  const fingerprint = sha(JSON.stringify([...steps.map((s) => [s.file, s.before]), cli ? [cli.file, cli.before] : null]));
  if (already === total) return { plan: { target, preview: "Clowder is already added here.", state: "already", fingerprint }, steps: [] };
  return { plan: { target, preview: previews.join("\n\n"), state: "ready", fingerprint }, steps, cli };
}

/** What Apply would change, without changing anything. */
export function planInstall(target: InstallTarget, d: InstallDeps): InstallPlan {
  return build(target, d).plan;
}

/* -------------------------------------------------------------- apply */

function verifyStep(step: FileStep, d: InstallDeps): void {
  const now = fs.readFileSync(step.file, "utf8");
  if (step.kind === "json") {
    const before = parseJson(step.file, step.before);
    const after = parseJson(step.file, now);
    const entry = (after.mcpServers as Record<string, unknown> | undefined)?.[SERVER_NAME];
    if (withoutClowder(before) !== withoutClowder(after) || !sameEntry(entry, d.entry, true)) throw new Error("verify");
  } else {
    const block = findTomlBlock(now);
    if (stripBlock(step.before ?? "") !== stripBlock(now) || !block || block.text.trim() !== tomlBlock(d.entry)) throw new Error("verify");
  }
}

function backupPath(file: string): string {
  return `${file}.clowder-backup`;
}

/** Puts a file back as it was before this Apply (from its backup, or removes a file Apply made). */
function restore(step: FileStep): void {
  if (step.before !== null) fs.copyFileSync(backupPath(step.file), step.file);
  else fs.rmSync(step.file, { force: true });
}

function writeStep(step: FileStep, d: InstallDeps): void {
  fs.mkdirSync(path.dirname(step.file), { recursive: true });
  const backup = backupPath(step.file);
  if (step.before !== null) fs.copyFileSync(step.file, backup);
  const mode = step.before !== null ? fs.statSync(step.file).mode & 0o777 : 0o600;
  const tmp = `${step.file}.clowder-tmp`;
  fs.writeFileSync(tmp, step.after, { encoding: "utf8", mode });
  d.beforeRename?.(step.file);
  // the app that owns the file may have written it meanwhile (Claude Code rewrites ~/.claude.json
  // often): replacing it now would undo that, so stop instead
  if (readMaybe(step.file) !== step.before) {
    fs.rmSync(tmp, { force: true });
    throw new Error(`${step.file} changed while Clowder was writing it, so nothing was written. Try again.`);
  }
  fs.renameSync(tmp, step.file);
  d.afterWrite?.(step.file);
  try {
    verifyStep(step, d);
  } catch {
    restore(step);
    throw new Error(`${step.file} didn't read back as expected, so it was put back as it was. Nothing changed.`);
  }
}

/** Applies the previewed change, if the files are still as they were previewed. */
export async function applyInstall(target: InstallTarget, fingerprint: string, d: InstallDeps): Promise<InstallPlan> {
  const built = build(target, d);
  if (built.plan.state === "refused") throw new Error(built.plan.reason);
  if (built.plan.state === "already") return built.plan;
  if (built.plan.fingerprint !== fingerprint) throw new Error("The config changed since the preview. Look at the change again, then apply.");
  // every file is checked for symlinks again right before writing; if one fails, the ones
  // already written (Claude desktop has two) are put back too, so it's all or nothing
  const written: FileStep[] = [];
  for (const step of built.steps) {
    try {
      refuseSymlink(step.file);
      writeStep(step, d);
      written.push(step);
    } catch (error) {
      for (const done of written.reverse()) {
        try {
          restore(done);
        } catch {
          /* its backup is still next to it */
        }
      }
      throw error;
    }
  }
  if (built.cli) {
    const { exe, args, file, before } = built.cli;
    refuseSymlink(file);
    if (before !== null) fs.copyFileSync(file, backupPath(file));
    const r = await (d.runClaude ?? runClaude)(exe, args);
    if (r.code !== 0) throw new Error(`claude mcp add-json didn't work: ${r.stderr.trim().slice(0, 300) || `exit ${r.code}`}`);
    d.afterWrite?.(file);
    const now = readMaybe(file);
    const beforeDoc = parseJson(file, before);
    const afterDoc = parseJson(file, now);
    const beforeServers = JSON.stringify(sortKeys(JSON.parse(withoutClowder(beforeDoc)).mcpServers ?? {}));
    const afterServers = JSON.stringify(sortKeys(JSON.parse(withoutClowder(afterDoc)).mcpServers ?? {}));
    const entry = (afterDoc.mcpServers as Record<string, unknown> | undefined)?.[SERVER_NAME];
    if (beforeServers !== afterServers || !sameEntry(entry, d.entry, true)) {
      if (before !== null) fs.copyFileSync(backupPath(file), file);
      throw new Error(`${file} didn't read back as expected after claude mcp add-json, so it was put back as it was.`);
    }
  }
  return { ...built.plan, state: "added", preview: "Added. Restart the app (or start a new session) to see Clowder's tools." };
}

/* ------------------------------------------------------------ the real deps */

/** A native claude executable on PATH (an npm .cmd shim doesn't count: it needs a shell). */
export function findClaudeOnPath(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  const dirs = String(env.PATH ?? env.Path ?? "").split(path.delimiter).filter(Boolean);
  const name = platform === "win32" ? "claude.exe" : "claude";
  for (const dir of dirs) {
    const file = path.join(dir, name);
    try {
      const st = fs.statSync(file);
      if (st.isFile() && (platform === "win32" || (st.mode & 0o111) !== 0)) return file;
    } catch {
      /* not here */
    }
  }
  return null;
}

function runClaude(exe: string, args: string[]): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    execFile(exe, args, { timeout: 30_000, windowsHide: true }, (error, _stdout, stderr) => {
      const code = error ? (typeof (error as { code?: unknown }).code === "number" ? ((error as { code: number }).code as number) : 1) : 0;
      resolve({ code, stderr: String(stderr ?? "") });
    });
  });
}
