/**
 * Export an agent to a folder you can read without Clowder, and import it again.
 *
 * The folder holds the same package "Share agent" sends (clowder-agent.json) plus
 * plain Markdown of the parts a person would want to read and edit: the
 * instructions, memory, skills, lessons and playbooks, and the files the agent
 * made. Import starts from the package and then reads those files back
 * (readBackEdits), so edits made to them come along. Secrets are already scrubbed
 * from the package (src/host/share.ts). Pure: no node or electron imports.
 */
import type { Skill } from "../types";
import { isSafeRelative, SNAPSHOT_FORMAT, SNAPSHOT_VERSION, type AgentSnapshot } from "./agentSnapshot";
import { describeSchedule } from "./schedule";

/** The file Import reads. */
export const EXPORT_FILE = "clowder-agent.json";
/** The README line that marks a folder as an export, so Import reads its Markdown back. */
export const EXPORT_MARK = "Exported from Clowder";
/** The agent's instructions, on their own so they're easy to edit. */
export const INSTRUCTIONS_FILE = "instructions.md";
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

  // README.md: the profile, readable
  const lines = [`# ${a.name}`, ""];
  if (a.role) lines.push(`**Role:** ${a.role}`, "");
  if (a.subtitle) lines.push(a.subtitle, "");
  lines.push(`${EXPORT_MARK} ${snapshot.appVersion} on ${date(snapshot.createdAt)}.`, "");
  if (a.instructions?.trim()) lines.push("## Instructions", "", `In \`${INSTRUCTIONS_FILE}\`.`, "");
  const meta: string[] = [];
  if (a.modelId) meta.push(`- Model: ${a.modelId}`);
  if (a.engine) meta.push(`- Runs on: a CLI agent (${a.engine.preset})`);
  if (a.memory === false) meta.push("- Memory: off");
  if (a.learning === false) meta.push("- Learning: off");
  if (a.voice) meta.push(`- Voice: ${a.voice}`);
  if (meta.length) lines.push("## Settings", "", ...meta, "");
  const skills = agentSkills(snapshot);
  if (skills.length) lines.push("## Skills", "", ...skills.map((s) => `- ${s.emoji} ${s.name}: ${s.description}`), "");
  if (a.commands?.length) lines.push("## Commands", "", ...a.commands.map((c) => `- /${c.name}: ${c.prompt.replace(/\s+/g, " ").slice(0, 200)}`), "");
  if (snapshot.automations?.length) {
    lines.push("## Automations (off until you switch them on)", "");
    for (const au of snapshot.automations) lines.push(`- **${au.name}** (${describeSchedule(au.schedule)}): ${au.prompt.replace(/\s+/g, " ").slice(0, 300)}`);
    lines.push("");
  }
  const have: string[] = [];
  if (a.instructions?.trim()) have.push(`- \`${INSTRUCTIONS_FILE}\`: its instructions`);
  if (snapshot.memory) have.push("- `memory/`: what it remembers (MEMORY.md and topics)");
  if (snapshot.learned) have.push("- `lessons.md`: lessons and playbooks it learned");
  if (skills.length) have.push("- `skills/`: its skills");
  if (snapshot.files?.length) have.push("- `files/`: files it made");
  if (snapshot.threads?.length) have.push(`- ${snapshot.threads.length} past conversation${snapshot.threads.length === 1 ? "" : "s"}, inside ${EXPORT_FILE}`);
  if (have.length) lines.push("## In this folder", "", ...have, "");
  lines.push(
    "## Bringing it back",
    "",
    `In Clowder, choose **Import an agent** (in the new-agent sheet) and pick \`${EXPORT_FILE}\` in this folder.`,
    "",
    `You can edit \`${INSTRUCTIONS_FILE}\`, \`memory/\`, \`skills/\`, \`lessons.md\` and \`files/\` first: Import reads them back. Delete a file to leave that item out, or add one (a new topic, skill or file) to bring it along. This README is only a summary (settings, commands, automations and past conversations come from \`${EXPORT_FILE}\`), but keep it here: Import uses it to know this is an export folder and read your edits.`,
  );
  if (snapshot.redactions) lines.push("", `${snapshot.redactions} key-like string${snapshot.redactions === 1 ? " was" : "s were"} removed before export.`);
  out.push({ path: "README.md", content: lines.join("\n") + "\n" });

  out.push({ path: EXPORT_FILE, content: JSON.stringify(snapshot, null, 2) });
  if (a.instructions?.trim()) out.push({ path: INSTRUCTIONS_FILE, content: a.instructions.trim() + "\n" });

  const mem = snapshot.memory;
  if (mem) {
    if (str(mem.core).trim()) out.push({ path: "memory/MEMORY.md", content: str(mem.core) });
    for (const [name, body] of Object.entries(mem.topics ?? {})) out.push({ path: `memory/topics/${topicFile(name)}.md`, content: str(body) });
  }

  for (const [n, s] of skillFiles(skills)) out.push({ path: `skills/${n}.md`, content: skillMarkdown(s) });

  const lessonsMd = lessonsMarkdown(snapshot.learned);
  if (lessonsMd !== null) out.push({ path: "lessons.md", content: lessonsMd });

  for (const f of snapshot.files ?? []) if (isSafeRelative(f.path)) out.push({ path: `files/${f.path.replace(/\\/g, "/")}`, content: f.content });
  return out;
}

/** lessons.md as the export writes it, or null when there's nothing learned. */
function lessonsMarkdown(learned: AgentSnapshot["learned"]): string | null {
  if (!learned || !(learned.lessons.length || learned.playbooks.length)) return null;
  const l: string[] = ["# Lessons and playbooks", ""];
  const lessons = learned.lessons as { text?: unknown; source?: unknown }[];
  if (lessons.length) {
    l.push("## Lessons", "");
    for (const x of lessons) if (str(x?.text)) l.push(`- ${str(x.text)}${str(x.source) ? ` _(from ${str(x.source)})_` : ""}`);
    l.push("");
  }
  const playbooks = learned.playbooks as { name?: unknown; when?: unknown; steps?: unknown }[];
  for (const p of playbooks) if (str(p?.name)) l.push(`## Playbook: ${str(p.name)}`, "", ...(str(p.when) ? [`_When:_ ${str(p.when)}`, ""] : []), str(p.steps), "");
  return l.join("\n");
}

/** The agent's skills, in its order. */
function agentSkills(snapshot: AgentSnapshot): Skill[] {
  const byId = new Map(snapshot.skills.map((s) => [s.id, s]));
  return (snapshot.agent.skills ?? []).map((id) => byId.get(id)).filter((s): s is Skill => !!s);
}

/** File name (without .md) for each skill; the same names on export and read-back. */
function skillFiles(skills: Skill[]): Map<string, Skill> {
  const out = new Map<string, Skill>();
  const used = new Set<string>();
  for (const s of skills) {
    let n = safeName(s.name, s.id);
    for (let i = 2; used.has(n.toLowerCase()); i++) n = `${safeName(s.name, s.id)} ${i}`;
    used.add(n.toLowerCase());
    out.set(n, s);
  }
  return out;
}

const topicFile = (name: string) => safeName(name, "topic");

/** A skill file: the description as a "> " quote (">" alone when empty), so it can't be mistaken for instructions. */
function skillMarkdown(s: Skill): string {
  const quote = s.description.trim() ? s.description.trim().split("\n").map((l) => (l.trim() ? `> ${l}` : ">")).join("\n") : ">";
  return `# ${s.emoji} ${s.name}\n\n${quote}\n\n${s.instructions}\n`;
}

/** How 0.35.0 wrote a skill file (description as plain text), to know an untouched one. */
function legacySkillMarkdown(s: Skill): string {
  return `# ${s.emoji} ${s.name}\n\n${s.description}\n\n${s.instructions}\n`;
}

/** Read a skill file back: "# <emoji> <name>", a one-paragraph description, then the instructions. */
export function parseSkillMarkdown(md: string, fallbackName: string, was?: Skill): Pick<Skill, "name" | "emoji" | "description" | "instructions"> {
  const lines = md.replace(/\r\n/g, "\n").replace(/^\uFEFF/, "").split("\n");
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  let emoji = was?.emoji ?? "🧩";
  let name = fallbackName;
  const head = /^#\s+(.*)$/.exec(lines[i] ?? "");
  if (head) {
    let title = head[1].trim();
    // a leading emoji (anything that isn't a letter or digit) is the skill's icon
    const icon = /^([^\p{L}\p{N}\s]+)\s+(.+)$/u.exec(title);
    if (icon) {
      emoji = icon[1];
      title = icon[2].trim();
    }
    if (title) name = title;
    i++;
  }
  while (i < lines.length && !lines[i].trim()) i++;
  const desc: string[] = [];
  if (/^\s*>/.test(lines[i] ?? "")) {
    // "> " lines: the description
    while (i < lines.length && /^\s*>/.test(lines[i])) desc.push(lines[i++].replace(/^\s*>\s?/, ""));
  } else {
    // an older export: the first paragraph
    while (i < lines.length && lines[i].trim()) desc.push(lines[i++].trim());
  }
  const instructions = lines.slice(i).join("\n").trim();
  return { name: name.slice(0, 80), emoji, description: desc.join("\n").trim().slice(0, 500), instructions };
}

interface ParsedLesson {
  text: string;
  source: string;
}
interface ParsedPlaybook {
  name: string;
  when: string;
  steps: string;
}

/** Read lessons.md back: "- text _(from source)_" bullets under "## Lessons", and "## Playbook: name" sections. */
export function parseLessonsMarkdown(md: string): { lessons: ParsedLesson[]; playbooks: ParsedPlaybook[] } {
  const lessons: ParsedLesson[] = [];
  const playbooks: ParsedPlaybook[] = [];
  let section: "none" | "lessons" | "playbook" = "none";
  let book: { name: string; when: string; body: string[] } | null = null;
  const close = () => {
    if (book) playbooks.push({ name: book.name, when: book.when, steps: book.body.join("\n").trim() });
    book = null;
  };
  for (const raw of md.replace(/\r\n/g, "\n").replace(/^\uFEFF/, "").split("\n")) {
    const h2 = /^##\s+(.*)$/.exec(raw);
    if (h2) {
      const pb = /^playbook:\s*(.+)$/i.exec(h2[1].trim());
      const isLessons = /^lessons?$/i.test(h2[1].trim());
      if (pb || isLessons || section !== "playbook") {
        close();
        if (pb) {
          section = "playbook";
          book = { name: pb[1].trim(), when: "", body: [] };
        } else section = isLessons ? "lessons" : "none";
        continue;
      }
      // any other heading inside a playbook is part of its steps
    }
    if (section === "lessons") {
      const item = /^\s*[-*]\s+(.*)$/.exec(raw);
      if (item) {
        let text = item[1].trim();
        let source = "";
        const from = /\s*_\(from (.+)\)_$/.exec(text);
        if (from) {
          source = from[1].trim();
          text = text.slice(0, from.index).trim();
        }
        if (text) lessons.push({ text, source });
      } else if (raw.trim() && lessons.length) lessons[lessons.length - 1].text += `\n${raw.trim()}`;
    } else if (section === "playbook" && book) {
      const b = book as { name: string; when: string; body: string[] };
      const when = /^_When:_\s*(.*)$/.exec(raw.trim());
      if (when && !b.when && !b.body.some((l) => l.trim())) b.when = when[1].trim();
      else b.body.push(raw);
    }
  }
  close();
  return { lessons, playbooks };
}

/** What Import can see of the export folder. Paths are relative and use "/". */
export interface ExportFolder {
  /** a file's text; null when it isn't there; undefined when it's there but can't be read (too big, binary), so the package's copy stays */
  read(rel: string): string | null | undefined;
  /** every file under a folder, recursively, as paths relative to that folder; null when the folder isn't there */
  list(dir: string): string[] | null;
}

/** The parts the Markdown changed, in the words the import message uses. */
export type EditedPart = "instructions" | "memory" | "skills" | "lessons" | "files";

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const nl = (s: string) => s.replace(/\r\n/g, "\n");

/**
 * The package with the folder's Markdown read back over it. A part is read back
 * only when its file or folder is there: a folder deleted as a whole (or a json
 * copied out alone) keeps what the package has, while a single file deleted from
 * a folder that's still there leaves that item out.
 */
export function readBackEdits(snapshot: AgentSnapshot, folder: ExportFolder): { snapshot: AgentSnapshot; edited: EditedPart[] } {
  const next: AgentSnapshot = { ...snapshot, agent: { ...snapshot.agent } };
  const edited: EditedPart[] = [];

  // instructions.md
  const instr = folder.read(INSTRUCTIONS_FILE);
  if (typeof instr === "string") {
    const text = nl(instr).trim();
    if (text !== (snapshot.agent.instructions ?? "").trim()) {
      next.agent.instructions = text;
      edited.push("instructions");
    }
  }

  // memory/MEMORY.md and memory/topics/*.md
  const memFiles = folder.list("memory");
  if (memFiles) {
    const old = snapshot.memory ?? { core: "", topics: {} };
    const byFile = new Map(Object.keys(old.topics ?? {}).map((k) => [topicFile(k).toLowerCase(), k]));
    const coreText = memFiles.includes("MEMORY.md") ? folder.read("memory/MEMORY.md") : null;
    const core = coreText === undefined ? nl(old.core ?? "") : nl(coreText ?? "");
    const topics: Record<string, string> = {};
    let unnamed = 0;
    for (const f of memFiles.sort()) {
      const m = /^topics\/([^/]+)\.md$/i.exec(f);
      if (!m) continue;
      const was = byFile.get(m[1].toLowerCase());
      const body = folder.read(`memory/${f}`);
      if (body === null) continue;
      if (body === undefined) {
        if (was !== undefined) topics[was] = nl(String(old.topics[was] ?? ""));
        continue;
      }
      // a new topic is named after its file; memory keeps topic names in plain letters and digits
      let name = was ?? m[1];
      if (was === undefined && !/[a-z0-9]/i.test(name)) name = `topic-${++unnamed}`;
      topics[name] = nl(body);
    }
    const was = { core: nl(old.core ?? ""), topics: Object.fromEntries(Object.entries(old.topics ?? {}).map(([k, v]) => [k, nl(String(v))])) };
    const sortKeys = (t: Record<string, string>) => Object.fromEntries(Object.entries(t).sort(([a], [b]) => a.localeCompare(b)));
    const trimAll = (t: Record<string, string>) => sortKeys(Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v.trim()])));
    if (core.trim() !== was.core.trim() || !same(trimAll(topics), trimAll(was.topics))) {
      next.memory = { core, topics };
      edited.push("memory");
    }
  }

  // skills/*.md
  const skillList = folder.list("skills");
  if (skillList) {
    const before = agentSkills(snapshot);
    const byFile = new Map([...skillFiles(before)].map(([n, s]) => [n.toLowerCase(), s]));
    const others = snapshot.skills.filter((s) => !before.includes(s));
    const kept: Skill[] = [];
    const used = new Set(snapshot.skills.map((s) => s.id));
    for (const f of skillList.filter((f) => /^[^/]+\.md$/i.test(f)).sort()) {
      const md = folder.read(`skills/${f}`);
      if (md === null) continue;
      const base = f.replace(/\.md$/i, "");
      const was = byFile.get(base.toLowerCase());
      // unreadable, or exactly as exported: the package's skill as it was
      const asIs = (m: string) => [skillMarkdown, legacySkillMarkdown].some((w) => nl(m).trim() === nl(w(was!)).trim());
      if (was && (md === undefined || asIs(md))) {
        used.add(was.id);
        kept.push(was);
        continue;
      }
      if (md === undefined) continue;
      const parsed = parseSkillMarkdown(md, base, was);
      if (!parsed.instructions && !parsed.description) continue;
      let id = was?.id ?? `skill-${safeName(base, "skill").toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
      if (!was) for (let i = 2; used.has(id); i++) id = `${id.replace(/-\d+$/, "")}-${i}`;
      used.add(id);
      kept.push({ ...(was ?? {}), id, ...parsed });
    }
    // the agent's own order; new skills after, by file name
    const rank = (s: Skill) => {
      const i = before.findIndex((b) => b.id === s.id);
      return i < 0 ? before.length : i;
    };
    kept.sort((x, y) => rank(x) - rank(y));
    if (!same(kept, before)) {
      next.skills = [...others, ...kept];
      next.agent.skills = kept.map((s) => s.id);
      edited.push("skills");
    }
  }

  // lessons.md: matched to the package's lessons and playbooks so their history stays
  const lessonsMd = folder.read("lessons.md");
  const lessonsAsExported = lessonsMarkdown(snapshot.learned);
  // unreadable, or exactly as exported: the package's lessons and playbooks as they were
  if (typeof lessonsMd === "string" && (lessonsAsExported === null || nl(lessonsMd).trim() !== nl(lessonsAsExported).trim())) {
    const parsed = parseLessonsMarkdown(lessonsMd);
    type L = { text?: unknown; source?: unknown };
    type P = { name?: unknown; when?: unknown; steps?: unknown };
    const oldLessons = (snapshot.learned?.lessons ?? []) as L[];
    const oldBooks = (snapshot.learned?.playbooks ?? []) as P[];
    const lessons = parsed.lessons.map((l) => {
      const was = oldLessons.find((o) => str(o?.text).trim() === l.text);
      return was ? { ...was, text: l.text, ...(l.source ? { source: l.source } : {}) } : { text: l.text, source: l.source || "your edit", tags: [] };
    });
    const playbooks = parsed.playbooks.map((p) => {
      const was = oldBooks.find((o) => str(o?.name).trim() === p.name);
      return { ...(was ?? { source: "your edit" }), name: p.name, when: p.when, steps: p.steps };
    });
    const key = (ls: L[], ps: P[]) => [ls.map((l) => [str(l.text).trim(), str(l.source)]), ps.map((p) => [str(p.name).trim(), str(p.when).trim(), nl(str(p.steps)).trim()])];
    if (!same(key(lessons, playbooks), key(oldLessons.filter((l) => str(l?.text)), oldBooks.filter((p) => str(p?.name))))) {
      next.learned = { lessons, playbooks };
      edited.push("lessons");
    }
  }

  // files/**
  const fileList = folder.list("files");
  if (fileList) {
    const old = (snapshot.files ?? []).map((f) => ({ path: f.path.replace(/\\/g, "/"), content: f.content })).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const files: { path: string; content: string }[] = [];
    for (const rel of fileList.sort()) {
      if (!isSafeRelative(rel)) continue;
      const content = folder.read(`files/${rel}`);
      if (typeof content === "string") files.push({ path: rel, content });
      else if (content === undefined) {
        // too big or binary to read here: the package's copy, if it has one
        const was = old.find((f) => f.path === rel);
        if (was) files.push(was);
      }
    }
    if (!same(files.map((f) => [f.path, nl(f.content)]), old.map((f) => [f.path, nl(f.content)]))) {
      next.files = files;
      edited.push("files");
    }
  }

  return { snapshot: edited.length ? next : snapshot, edited };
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
