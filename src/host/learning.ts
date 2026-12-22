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
import { memoryDir, memoryRoot, writeKept } from "./memory";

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
  /** the crew's row for this lesson, once it is shared with the crew agent's crew */
  crewId?: string;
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
  crewId?: string;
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

export const CREW_LESSONS_FULL = "This crew agent's lessons are full; remove one first.";
export const CREW_PLAYBOOKS_FULL = "This crew agent's playbooks are full; remove one first.";

/* ------------------------------------------------------ crew agents */

/** userData, where memory/ lives; the crew sync files sit next to it. */
const userDataDir = () => path.dirname(memoryRoot());
export const crewSyncFile = () => path.join(userDataDir(), "crew-sync.json");
const pendingFile = () => path.join(userDataDir(), "crew-pending.json");

export interface CrewPending {
  deletes: string[];
  edits: Record<string, unknown>;
}

/** local agent id -> crew agent id, as the page last reported them */
export function crewLinks(): Record<string, string> {
  try {
    const raw = JSON.parse(fs.readFileSync(crewSyncFile(), "utf8")) as { links?: unknown };
    return raw.links && typeof raw.links === "object" && !Array.isArray(raw.links) ? (raw.links as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** Lessons and playbooks of a crew agent follow the crew's caps; they are never trimmed locally. */
export function isCrewBot(botId: string): boolean {
  return typeof crewLinks()[botId] === "string";
}

export function crewPending(): CrewPending {
  try {
    const raw = JSON.parse(fs.readFileSync(pendingFile(), "utf8")) as Partial<CrewPending>;
    return {
      deletes: Array.isArray(raw.deletes) ? raw.deletes.filter((x): x is string => typeof x === "string") : [],
      edits: raw.edits && typeof raw.edits === "object" && !Array.isArray(raw.edits) ? raw.edits : {},
    };
  } catch {
    return { deletes: [], edits: {} };
  }
}

export function saveCrewPending(p: CrewPending): void {
  if (!p.deletes.length && !Object.keys(p.edits).length) fs.rmSync(pendingFile(), { force: true });
  else fs.writeFileSync(pendingFile(), JSON.stringify(p), "utf8");
}

/** Take sent changes out of the queue, reading the file fresh so changes queued meanwhile survive. */
export function crewSent(sent: { deletes?: string[]; edits?: string[] }): void {
  queueCrew((p) => {
    p.deletes = p.deletes.filter((x) => !sent.deletes?.includes(x));
    for (const id of sent.edits ?? []) delete p.edits[id];
  });
}

function queueCrew(change: (p: CrewPending) => void): void {
  const p = crewPending();
  change(p);
  saveCrewPending(p);
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/** What goes to the crew for a lesson or playbook (never `uses`; the source is always "crew", as a local one can name a chat). */
export function crewBody(kind: "lesson" | "playbook", item: Lesson | Playbook): Record<string, unknown> {
  if (kind === "lesson") {
    const l = item as Lesson;
    return { text: l.text, tags: l.tags, source: "crew", at: l.at };
  }
  const p = item as Playbook;
  return { name: p.name, when: p.when, steps: p.steps, source: "crew", at: p.at };
}

/** Lessons and playbooks of a crew agent that the crew doesn't have yet. */
export function crewUnsynced(botId: string): { kind: "lesson" | "playbook"; id: string; body: Record<string, unknown> }[] {
  const data = load(botId);
  return [
    ...data.lessons.filter((l) => !l.crewId).map((l) => ({ kind: "lesson" as const, id: l.id, body: crewBody("lesson", l) })),
    ...data.playbooks.filter((p) => !p.crewId).map((p) => ({ kind: "playbook" as const, id: p.id, body: crewBody("playbook", p) })),
  ];
}

/** Remember the crew's id for a local item (read fresh, so edits made meanwhile survive). */
export function crewStamp(botId: string, kind: "lesson" | "playbook", localId: string, crewId: string): void {
  const data = load(botId);
  const item = (kind === "lesson" ? data.lessons : data.playbooks).find((x) => x.id === localId);
  if (!item || item.crewId) return;
  item.crewId = crewId;
  store(botId, data, "shared with the crew");
}

export interface CrewLearnedRow {
  id: string;
  kind: "lesson" | "playbook";
  body: Record<string, unknown>;
  added_by_name?: string | null;
  deleted_at?: string | null;
}

/** Apply what the crew changed: add what's missing, update edited playbooks, remove deleted ones. Returns how many items changed. */
export function crewApply(botId: string, rows: CrewLearnedRow[], skipEdits: Set<string> = new Set()): number {
  if (!rows.length) return 0;
  const data = load(botId);
  let changed = 0;
  const now = Date.now();
  for (const row of rows) {
    const b = row.body ?? {};
    const str = (v: unknown, n: number) => (typeof v === "string" ? clip(v, n) : "");
    if (row.kind === "lesson") {
      const at = data.lessons.findIndex((l) => l.crewId === row.id);
      if (row.deleted_at) {
        if (at >= 0) {
          data.lessons.splice(at, 1);
          changed++;
        }
        continue;
      }
      if (at >= 0) continue; // lessons aren't edited
      const text = str(b.text, 300).replace(/\s+/g, " ");
      if (!text) continue;
      const twin = data.lessons.find((l) => !l.crewId && squash(l.text) === squash(text));
      if (twin) {
        twin.crewId = row.id;
        changed++;
        continue;
      }
      const tags = Array.isArray(b.tags) ? b.tags.slice(0, 6).map((t) => str(t, 30).toLowerCase()).filter(Boolean) : [];
      data.lessons.push({ id: newId("l"), text, tags, at: typeof b.at === "number" ? b.at : now, source: row.added_by_name ? `crew · ${clip(row.added_by_name, 40)}` : "crew", uses: 0, crewId: row.id });
      changed++;
    } else {
      const at = data.playbooks.findIndex((p) => p.crewId === row.id);
      if (row.deleted_at) {
        if (at >= 0) {
          data.playbooks.splice(at, 1);
          changed++;
        }
        continue;
      }
      const name = str(b.name, 80).replace(/\s+/g, " ");
      const steps = str(b.steps, 4000);
      if (!name || !steps) continue;
      const fill = (p: Playbook) => {
        p.name = name;
        p.when = str(b.when, 300);
        p.steps = steps;
        if (typeof b.at === "number") p.at = b.at;
      };
      if (at >= 0) {
        if (skipEdits.has(row.id)) continue; // a local edit is waiting to be sent
        fill(data.playbooks[at]);
        changed++;
        continue;
      }
      const twin = data.playbooks.find((p) => !p.crewId && squash(p.name) === squash(name));
      if (twin) {
        twin.crewId = row.id;
        fill(twin);
        changed++;
        continue;
      }
      const p: Playbook = { id: newId("p"), name, when: "", steps, at: now, source: row.added_by_name ? `crew · ${clip(row.added_by_name, 40)}` : "crew", uses: 0, crewId: row.id };
      fill(p);
      data.playbooks.push(p);
      changed++;
    }
  }
  if (changed) store(botId, data, "synced with the crew", false);
  return changed;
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

/** Save; `trim` keeps each list to its cap. A merge passes false: it never drops what the agent has. */
function store(botId: string, data: Learned, why: string, trim = true): void {
  // keep the most used, then the newest
  const keepAll = !trim || isCrewBot(botId);
  const rank = <T extends { uses: number; at: number }>(list: T[], max: number) =>
    keepAll || list.length <= max ? list : [...list].sort((a, b) => b.uses - a.uses || b.at - a.at).slice(0, max);
  writeKept(botId, file(botId), JSON.stringify({ lessons: rank(data.lessons, MAX_LESSONS), playbooks: rank(data.playbooks, MAX_PLAYBOOKS) }, null, 1), why);
}

/** Replace the lesson list as given (the nightly review and its undo); never trims, playbooks stay as they are. */
export function replaceLessons(botId: string, lessons: Lesson[], why: string): void {
  const data = load(botId);
  store(botId, { lessons, playbooks: data.playbooks }, why, false);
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
  if (isCrewBot(botId) && data.lessons.length >= MAX_LESSONS) return CREW_LESSONS_FULL;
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
    if (existing.crewId && isCrewBot(botId)) queueCrew((p) => void (p.edits[existing.crewId as string] = crewBody("playbook", existing)));
    store(botId, data, `playbook updated: ${existing.name}`);
    return `Updated the playbook "${existing.name}".`;
  }
  if (isCrewBot(botId) && data.playbooks.length >= MAX_PLAYBOOKS) return CREW_PLAYBOOKS_FULL;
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
  const gone = (kind === "lesson" ? data.lessons : data.playbooks).find((x) => x.id === id);
  if (gone?.crewId && isCrewBot(botId)) {
    const crewId = gone.crewId;
    queueCrew((p) => {
      if (!p.deletes.includes(crewId)) p.deletes.push(crewId);
      delete p.edits[crewId];
    });
  }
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
  if (p.crewId && isCrewBot(botId)) queueCrew((q) => void (q.edits[p.crewId as string] = crewBody("playbook", p)));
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
    if (on) team.lessons.push({ ...l, crewId: undefined, source: `${l.source} · shared by ${by}` });
  } else {
    const p = mine.playbooks.find((x) => x.id === id);
    if (!p) throw new Error("That playbook is gone.");
    p.shared = on;
    team.playbooks = team.playbooks.filter((x) => x.id !== id);
    if (on) team.playbooks.push({ ...p, crewId: undefined, source: `${p.source} · shared by ${by}` });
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

/* ------------------------------------------- from a shared package */

const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

/**
 * Lessons from a shared package or the crew library, with every field checked.
 * `source` replaces each lesson's own; without it, theirs is kept (or "shared with you").
 */
export function sharedLessons(list: unknown, now: number, source?: string): Lesson[] {
  return (Array.isArray(list) ? list : []).slice(0, 2000).flatMap((l, i) => {
    const o = (l && typeof l === "object" ? l : {}) as Record<string, unknown>;
    const t = text(o.text, 4000);
    if (!t) return [];
    const tags = Array.isArray(o.tags) ? o.tags.slice(0, 20).map((x) => text(x, 40)).filter(Boolean) : [];
    return [{ id: `l-${now.toString(36)}-${i}`, text: t, tags, at: typeof o.at === "number" ? o.at : now, source: source ?? (text(o.source, 200) || "shared with you"), uses: 0 }];
  });
}

/** Playbooks from a shared package or the crew library, as sharedLessons. */
export function sharedPlaybooks(list: unknown, now: number, source?: string): Playbook[] {
  return (Array.isArray(list) ? list : []).slice(0, 500).flatMap((p, i) => {
    const o = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
    const name = text(o.name, 200);
    const steps = text(o.steps, 50_000);
    if (!name || !steps) return [];
    return [{ id: `p-${now.toString(36)}-${i}`, name, when: text(o.when, 1000), steps, at: typeof o.at === "number" ? o.at : now, source: source ?? (text(o.source, 200) || "shared with you"), uses: 0 }];
  });
}

/**
 * Update from the crew library: add the lessons whose text isn't here yet and
 * the playbooks whose name isn't. Nothing the agent already has is changed.
 */
export function mergeShared(botId: string, lessons: unknown[], playbooks: unknown[]): { lessons: number; playbooks: number } {
  const key = (s: string) => s.trim().toLowerCase();
  const data = load(botId);
  const now = Date.now();
  const texts = new Set(data.lessons.map((l) => key(String(l.text ?? ""))));
  const names = new Set(data.playbooks.map((p) => key(String(p.name ?? ""))));
  // the same lengths addLesson and savePlaybook keep, and now as the time, so the
  // package can't push out what the agent has (store keeps the most used, then the newest)
  const newLessons = sharedLessons(lessons, now, "crew library")
    .map((l) => ({ ...l, text: clip(l.text, 300).replace(/\s+/g, " "), at: now }))
    .filter((l) => {
      const k = key(l.text);
      if (!k || texts.has(k)) return false;
      texts.add(k);
      return true;
    })
    .slice(0, Math.max(0, MAX_LESSONS - data.lessons.length));
  const newPlaybooks = sharedPlaybooks(playbooks, now, "crew library")
    .map((p) => ({ ...p, name: clip(p.name, 80).replace(/\s+/g, " "), when: clip(p.when, 300), steps: clip(p.steps, 4000), at: now }))
    .filter((p) => {
      const k = key(p.name);
      if (!k || !p.steps || names.has(k)) return false;
      names.add(k);
      return true;
    })
    .slice(0, Math.max(0, MAX_PLAYBOOKS - data.playbooks.length));
  if (newLessons.length || newPlaybooks.length) {
    data.lessons.push(...newLessons);
    data.playbooks.push(...newPlaybooks);
    // additions already fit the free slots; a list over its cap (older data) gets none and isn't trimmed
    store(botId, data, "updated from the crew library", false);
  }
  return { lessons: newLessons.length, playbooks: newPlaybooks.length };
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
