/**
 * Export an agent to a folder you can read without Clowder, and import it again.
 *
 * The folder holds the same package "Share agent" sends (clowder-agent.json, the
 * exact copy Import reads) plus plain Markdown of the parts a person would want
 * to read: the profile, memory, skills, lessons and playbooks, and the files the
 * agent made. Secrets are already scrubbed from the package (src/host/share.ts).
 * Pure: no node or electron imports.
 */
import { isSafeRelative, SNAPSHOT_FORMAT, SNAPSHOT_VERSION, type AgentSnapshot } from "./agentSnapshot";
import { describeSchedule } from "./schedule";

/** The file Import reads. */
export const EXPORT_FILE = "clowder-agent.json";
/** A package bigger than this isn't read (the share package limit is 50 MB gzipped). */
export const MAX_IMPORT_BYTES = 200 * 1024 * 1024;

export interface ExportFile {
  path: string;
  content: string;
}

/** A safe file or folder name: letters, digits, spaces, dashes and dots, never empty. */
export function safeName(s: string, fallback = "agent"): string {
  const out = s
    .replace(/[^\p{L}\p{N} ._-]+/gu, " ")
    .replace(/\s+/g, " ")
    .replace(/^[ .]+|[ .]+$/g, "")
    .slice(0, 60);
  return out || fallback;
}

/** The folder's name for an agent: "Nova (Clowder agent)". */
export function exportFolderName(agentName: string): string {
  return `${safeName(agentName)} (Clowder agent)`;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const date = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Every file the export folder holds, with paths relative to it. */
export function exportFiles(snapshot: AgentSnapshot): ExportFile[] {
  const out: ExportFile[] = [];
  const a = snapshot.agent;
  const skillsById = new Map(snapshot.skills.map((s) => [s.id, s]));

  // README.md: the profile, readable
  const lines = [`# ${a.name}`, ""];
  if (a.role) lines.push(`**Role:** ${a.role}`, "");
  if (a.subtitle) lines.push(a.subtitle, "");
  lines.push(`Exported from Clowder ${snapshot.appVersion} on ${date(snapshot.createdAt)}.`, "");
  if (a.instructions?.trim()) lines.push("## Instructions", "", a.instructions.trim(), "");
  const meta: string[] = [];
  if (a.modelId) meta.push(`- Model: ${a.modelId}`);
  if (a.engine) meta.push(`- Runs on: a CLI agent (${a.engine.preset})`);
  if (a.memory === false) meta.push("- Memory: off");
  if (a.learning === false) meta.push("- Learning: off");
  if (a.voice) meta.push(`- Voice: ${a.voice}`);
  if (meta.length) lines.push("## Settings", "", ...meta, "");
  const skills = (a.skills ?? []).map((id) => skillsById.get(id)).filter((s) => !!s);
  if (skills.length) lines.push("## Skills", "", ...skills.map((s) => `- ${s.emoji} ${s.name}: ${s.description}`), "");
  if (a.commands?.length) lines.push("## Commands", "", ...a.commands.map((c) => `- /${c.name}: ${c.prompt.replace(/\s+/g, " ").slice(0, 200)}`), "");
  if (snapshot.automations?.length) {
    lines.push("## Automations (off until you switch them on)", "");
    for (const au of snapshot.automations) lines.push(`- **${au.name}** (${describeSchedule(au.schedule)}): ${au.prompt.replace(/\s+/g, " ").slice(0, 300)}`);
    lines.push("");
  }
  const have: string[] = [];
  if (snapshot.memory) have.push("- `memory/`: what it remembers (MEMORY.md and topics)");
  if (snapshot.learned) have.push("- `lessons.md`: lessons and playbooks it learned");
  if (skills.length) have.push("- `skills/`: its skills");
  if (snapshot.files?.length) have.push("- `files/`: files it made");
  if (snapshot.threads?.length) have.push(`- ${snapshot.threads.length} past conversation${snapshot.threads.length === 1 ? "" : "s"}, inside ${EXPORT_FILE}`);
  if (have.length) lines.push("## In this folder", "", ...have, "");
  lines.push("## Bringing it back", "", `In Clowder, choose **Import agent** and pick \`${EXPORT_FILE}\` in this folder. Edits to the Markdown files here aren't read back; the agent comes from \`${EXPORT_FILE}\`.`);
  if (snapshot.redactions) lines.push("", `${snapshot.redactions} key-like string${snapshot.redactions === 1 ? " was" : "s were"} removed before export.`);
  out.push({ path: "README.md", content: lines.join("\n") + "\n" });

  out.push({ path: EXPORT_FILE, content: JSON.stringify(snapshot, null, 2) });

  const mem = snapshot.memory;
  if (mem) {
    if (str(mem.core).trim()) out.push({ path: "memory/MEMORY.md", content: str(mem.core) });
    for (const [name, body] of Object.entries(mem.topics ?? {})) out.push({ path: `memory/topics/${safeName(name, "topic")}.md`, content: str(body) });
  }

  const used = new Set<string>();
  for (const s of skills) {
    let n = safeName(s.name, s.id);
    for (let i = 2; used.has(n.toLowerCase()); i++) n = `${safeName(s.name, s.id)} ${i}`;
    used.add(n.toLowerCase());
    out.push({ path: `skills/${n}.md`, content: `# ${s.emoji} ${s.name}\n\n${s.description}\n\n${s.instructions}\n` });
  }

  const learned = snapshot.learned;
  if (learned && (learned.lessons.length || learned.playbooks.length)) {
    const l: string[] = ["# Lessons and playbooks", ""];
    const lessons = learned.lessons as { text?: unknown; source?: unknown }[];
    if (lessons.length) {
      l.push("## Lessons", "");
      for (const x of lessons) if (str(x?.text)) l.push(`- ${str(x.text)}${str(x.source) ? ` _(from ${str(x.source)})_` : ""}`);
      l.push("");
    }
    const playbooks = learned.playbooks as { name?: unknown; when?: unknown; steps?: unknown }[];
    for (const p of playbooks) if (str(p?.name)) l.push(`## Playbook: ${str(p.name)}`, "", ...(str(p.when) ? [`_When:_ ${str(p.when)}`, ""] : []), str(p.steps), "");
    out.push({ path: "lessons.md", content: l.join("\n") });
  }

  for (const f of snapshot.files ?? []) if (isSafeRelative(f.path)) out.push({ path: `files/${f.path.replace(/\\/g, "/")}`, content: f.content });
  return out;
}

const NOT_AN_EXPORT = `That isn't a Clowder agent export. Pick the ${EXPORT_FILE} file inside an exported folder.`;

/** Read an exported package back: the same checks a downloaded share gets. */
export function parseExport(json: string): AgentSnapshot {
  let snapshot: AgentSnapshot;
  try {
    snapshot = JSON.parse(json) as AgentSnapshot;
  } catch {
    throw new Error(NOT_AN_EXPORT);
  }
  if (!snapshot || snapshot.format !== SNAPSHOT_FORMAT || typeof snapshot.agent !== "object" || !snapshot.agent || typeof snapshot.agent.name !== "string") throw new Error(NOT_AN_EXPORT);
  if (typeof snapshot.version !== "number" || snapshot.version > SNAPSHOT_VERSION) throw new Error("This agent was exported from a newer Clowder. Update Clowder and try again.");
  if (!Array.isArray(snapshot.skills)) snapshot.skills = [];
  if (!snapshot.teammates || typeof snapshot.teammates !== "object") snapshot.teammates = {};
  if (!Array.isArray(snapshot.parts)) snapshot.parts = [];
  return snapshot;
}
