/// <reference types="node" />
/**
 * What agents learn from finished work, next to their memory notes:
 *
 *   userData/memory/<botId>/learned.json   lessons + playbooks for one agent
 *   userData/memory/_team/learned.json     what was shared with every agent
 *
 * Lessons are short "next time…" notes from results, reviews and your
 * corrections. Playbooks are the steps of a job that worked, so a repeat
 * starts from them instead of from scratch. Only the ones that fit the
 * current request are put in the prompt. Changes keep a version for undo.
 */
import fs from "node:fs";
import path from "node:path";
import { memoryDir, writeKept } from "./memory";

export const TEAM = "_team";
const MAX_LESSONS = 150;
const MAX_PLAYBOOKS = 60;

export interface Lesson {
  id: string;
  text: string;
  tags: string[];
  at: number;
  /** what it came from: "task CLW-3", "review", "your correction", "routine Daily news"… */
  source: string;
  uses: number;
  shared?: boolean;
}

export interface Playbook {
  id: string;
  name: string;
  /** when to use it, in a sentence */
  when: string;
  /** the steps, as markdown */
  steps: string;
  at: number;
  source: string;
  uses: number;
  lastUsed?: number;
  shared?: boolean;
}

export interface Learned {
  lessons: Lesson[];
  playbooks: Playbook[];
}

export interface LearnedView extends Learned {
  team: Learned;
}

const STOP = new Set(
  "the and for with that this from your you are was were have has had not but all any can could would should will what when where which who how into about there their them then than also just only some more most very each make made does done doing get got use used using want need like please thanks thank its it's i'm i've let me our out over under again".split(" "),
);

export function words(text: string): string[] {
  return [...new Set(text.toLowerCase().match(/[a-z0-9][a-z0-9+#.-]{2,}/g) ?? [])].filter((w) => !STOP.has(w));
}

function similar(a: string, b: string): number {
  const x = new Set(words(a));
  const y = words(b);
  if (!x.size || !y.length) return 0;
  const both = y.filter((w) => x.has(w)).length;
  return both / (x.size + y.length - both);
}

const file = (botId: string) => path.join(memoryDir(botId), "learned.json");

export function load(botId: string): Learned {
  try {
    const raw = JSON.parse(fs.readFileSync(file(botId), "utf8")) as Partial<Learned>;
    return { lessons: Array.isArray(raw.lessons) ? raw.lessons : [], playbooks: Array.isArray(raw.playbooks) ? raw.playbooks : [] };
  } catch {
    return { lessons: [], playbooks: [] };
  }
}

function store(botId: string, data: Learned, why: string): void {
  // keep the most used, then the newest
  const rank = <T extends { uses: number; at: number }>(list: T[], max: number) =>
    list.length <= max ? list : [...list].sort((a, b) => b.uses - a.uses || b.at - a.at).slice(0, max);
  writeKept(botId, file(botId), JSON.stringify({ lessons: rank(data.lessons, MAX_LESSONS), playbooks: rank(data.playbooks, MAX_PLAYBOOKS) }, null, 1), why);
}

const newId = (p: string) => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const clip = (s: unknown, n: number) => String(s ?? "").replace(/\r/g, "").trim().slice(0, n);

export function view(botId: string): LearnedView {
  return { ...load(botId), team: load(TEAM) };
}

/* ------------------------------------------------------------- lessons */

export function addLesson(botId: string, text: string, tags: string[] = [], source = "its own note"): string {
  const clean = clip(text, 300).replace(/\s+/g, " ");
  if (clean.length < 8) throw new Error("Write the lesson as a short sentence.");
  const data = load(botId);
  const twin = data.lessons.find((l) => similar(l.text, clean) >= 0.7);
  if (twin) {
    // the same lesson again counts as weight, not a duplicate
    twin.uses++;
    twin.at = Date.now();
    store(botId, data, `lesson seen again: ${clean.slice(0, 50)}`);
    return "Already learned that; marked it as confirmed again.";
  }
  data.lessons.push({ id: newId("l"), text: clean, tags: tags.map((t) => clip(t, 30).toLowerCase()).filter(Boolean).slice(0, 6), at: Date.now(), source: clip(source, 80), uses: 0 });
  store(botId, data, `learned: ${clean.slice(0, 50)}`);
  return "Lesson saved.";
}

/* ----------------------------------------------------------- playbooks */

export function savePlaybook(botId: string, input: { name: string; when: string; steps: string }, source = "its own note"): string {
  const name = clip(input.name, 80).replace(/\s+/g, " ");
  const steps = clip(input.steps, 4000);
  if (name.length < 3 || steps.length < 20) throw new Error("A playbook needs a name and the steps.");
  const data = load(botId);
  const existing = data.playbooks.find((p) => p.name.toLowerCase() === name.toLowerCase()) ?? data.playbooks.find((p) => similar(p.name + " " + p.when, name + " " + input.when) >= 0.6);
  if (existing) {
    existing.when = clip(input.when, 300) || existing.when;
    existing.steps = steps;
    existing.at = Date.now();
    existing.source = clip(source, 80);
    store(botId, data, `playbook updated: ${existing.name}`);
    return `Updated the playbook "${existing.name}".`;
  }
  data.playbooks.push({ id: newId("p"), name, when: clip(input.when, 300), steps, at: Date.now(), source: clip(source, 80), uses: 0 });
  store(botId, data, `playbook saved: ${name}`);
  return `Saved the playbook "${name}".`;
}

/** Read a playbook by name, from the agent's own or the team's; counts as a use. */
export function readPlaybook(botId: string, name: string): string {
  for (const owner of [botId, TEAM]) {
    const data = load(owner);
    const want = name.trim().toLowerCase();
    const p = data.playbooks.find((x) => x.name.toLowerCase() === want) ?? data.playbooks.find((x) => x.name.toLowerCase().includes(want) || similar(x.name, name) >= 0.5);
    if (p) {
      p.uses++;
      p.lastUsed = Date.now();
      store(owner, data, `playbook used: ${p.name}`);
      return `# ${p.name}${owner === TEAM ? " (team)" : ""}\nUse when: ${p.when}\n\n${p.steps}`;
    }
  }
  const names = [...load(botId).playbooks, ...load(TEAM).playbooks].map((p) => p.name);
  return `No playbook called "${name}". Playbooks: ${names.join(", ") || "none yet"}.`;
}

/* ------------------------------------------------------ edit and share */

export function remove(botId: string, kind: "lesson" | "playbook", id: string): LearnedView {
  const data = load(botId);
  if (kind === "lesson") data.lessons = data.lessons.filter((l) => l.id !== id);
  else data.playbooks = data.playbooks.filter((p) => p.id !== id);
  store(botId, data, `removed a ${kind}`);
  return view(botId);
}

export function editPlaybook(botId: string, id: string, patch: { name?: string; when?: string; steps?: string }): LearnedView {
  const data = load(botId);
  const p = data.playbooks.find((x) => x.id === id);
  if (!p) throw new Error("That playbook is gone.");
  if (patch.name !== undefined) p.name = clip(patch.name, 80) || p.name;
  if (patch.when !== undefined) p.when = clip(patch.when, 300);
  if (patch.steps !== undefined) p.steps = clip(patch.steps, 4000) || p.steps;
  p.at = Date.now();
  store(botId, data, `playbook edited by you: ${p.name}`);
  return view(botId);
}

/** Copy a lesson or playbook into the team's shared knowledge (or take it back out). */
export function share(botId: string, kind: "lesson" | "playbook", id: string, on: boolean, by = "you"): LearnedView {
  const mine = load(botId);
  const team = load(TEAM);
  if (kind === "lesson") {
    const l = mine.lessons.find((x) => x.id === id);
    if (!l) throw new Error("That lesson is gone.");
    l.shared = on;
    team.lessons = team.lessons.filter((x) => x.id !== id);
    if (on) team.lessons.push({ ...l, source: `${l.source} · shared by ${by}` });
  } else {
    const p = mine.playbooks.find((x) => x.id === id);
    if (!p) throw new Error("That playbook is gone.");
    p.shared = on;
    team.playbooks = team.playbooks.filter((x) => x.id !== id);
    if (on) team.playbooks.push({ ...p, source: `${p.source} · shared by ${by}` });
  }
  store(botId, mine, on ? `shared a ${kind}` : `unshared a ${kind}`);
  store(TEAM, team, on ? `${kind} shared by ${by}` : `${kind} unshared`);
  return view(botId);
}

/** Share by name (the Chief's tool). */
export function shareByName(botId: string, kind: "lesson" | "playbook", text: string, by: string): string {
  const data = load(botId);
  const want = text.trim().toLowerCase();
  const hit =
    kind === "lesson"
      ? data.lessons.find((l) => l.text.toLowerCase().includes(want) || similar(l.text, text) >= 0.5)
      : data.playbooks.find((p) => p.name.toLowerCase().includes(want) || similar(p.name, text) >= 0.5);
  if (!hit) return `No ${kind} of yours matched "${text}".`;
  share(botId, kind, hit.id, true, by);
  return `Shared the ${kind} with every agent.`;
}

/* -------------------------------------------------------- the prompt */

function rank<T>(items: T[], text: (x: T) => string, query: string[]): { item: T; score: number }[] {
  return items
    .map((item) => {
      const w = new Set(words(text(item)));
      const score = query.reduce((n, q) => n + (w.has(q) ? 1 : 0), 0);
      return { item, score };
    })
    .sort((a, b) => b.score - a.score);
}

/** The lessons and playbooks that fit what was just asked. */
export function learningPrompt(botId: string, request: string): string {
  const own = load(botId);
  const team = botId === TEAM ? { lessons: [], playbooks: [] } : load(TEAM);
  const lessons = [...own.lessons, ...team.lessons.filter((t) => !own.lessons.some((l) => l.id === t.id))];
  const playbooks = [...own.playbooks, ...team.playbooks.filter((t) => !own.playbooks.some((p) => p.id === t.id))];
  if (!lessons.length && !playbooks.length) {
    return "## Learning from your work\nNo lessons or playbooks yet. When a job teaches you something you should do differently next time, save it with lesson_save; after finishing a multi-step job that will likely come up again, save the steps with playbook_save.";
  }
  const q = words(request);
  const topLessons = rank(lessons, (l) => `${l.text} ${l.tags.join(" ")}`, q);
  const picked = topLessons.filter((x) => x.score > 0).slice(0, 6).map((x) => x.item);
  // nothing matched: the most-confirmed few still apply generally
  if (!picked.length) picked.push(...[...lessons].sort((a, b) => b.uses - a.uses || b.at - a.at).slice(0, 3));
  const books = rank(playbooks, (p) => `${p.name} ${p.when}`, q);
  const best = books[0] && books[0].score >= 2 ? books[0].item : undefined;
  const listed = books.filter((x) => x.score > 0 && x.item !== best).slice(0, 5).map((x) => x.item);
  return [
    "## Learning from your work",
    picked.length ? "Lessons from earlier results, reviews and corrections (follow them unless told otherwise):\n" + picked.map((l) => `- ${l.text}`).join("\n") : "",
    best ? `A playbook you wrote fits this request — read it with playbook_read("${best.name}") and follow it instead of starting from scratch: ${best.name} — ${best.when}` : "",
    listed.length ? `Other playbooks that may fit (playbook_read to open): ${listed.map((p) => `${p.name} (${p.when.slice(0, 80)})`).join("; ")}` : "",
    "If you did this kind of thing before, recall_past_work finds your earlier answers so you can reuse them. Save new lessons with lesson_save and the steps of a repeatable job with playbook_save.",
  ]
    .filter(Boolean)
    .join("\n\n");
}
