// Nightly memory review: the prompt, the parsing of the model's plan, and the guard on memory rewrites.
// Pure logic (no fs, no electron) so both the renderer and the host can use it.

export interface ReviewLesson { id: string; text: string; tags: string[]; at: number; uses: number }
export interface ReviewInput { botName: string; talk: string; memory: string; lessons: ReviewLesson[]; locked: string[] }
export interface ReviewPlan {
  facts: { text: string; topic?: string }[];
  memory: string | null;
  merge: { ids: string[]; text: string }[];
  remove: string[];
  promote: { id: string; note: string }[];
  summary: string;
}

const MAX_FACTS = 20;
const FACT_CAP = 600;
const LESSON_CAP = 300;
const NOTE_CAP = 600;
const MEMORY_CAP = 100_000;
const SUMMARY_CAP = 200;
/**
 * Longest MEMORY.md the review may rewrite. The side call cuts its prompt at 60,000 characters,
 * so a longer file could reach the model cut short, and a rewrite would drop its tail.
 */
export const REWRITE_LIMIT = 40_000;

const day = (at: number) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export function reviewPrompt(i: ReviewInput): { system: string; prompt: string } {
  const system = [
    `You are ${i.botName}'s nightly memory reviewer. You tidy what ${i.botName} remembers about the user. Reply with JSON only, no prose and no code fences, in this shape:`,
    `{"facts":[{"text":"...","topic":"..."}],"memory":"..." or null,"merge":[{"ids":["id1","id2"],"text":"..."}],"remove":["id"],"promote":[{"id":"id","note":"..."}],"summary":"..."}`,
    ``,
    `- facts: lasting facts about the user from the talk. Skip anything already in memory, small talk, and notes that will soon be stale. "topic" is an optional short label.`,
    `- memory: a tidied MEMORY.md, or null to leave it alone. Merge duplicates. When a line of the talk contradicts a note, the talk wins. Keep it to about 100 lines.`,
    `- merge: lessons that say the same thing, as their ids plus one combined lesson text.`,
    `- remove: ids of stale lessons, or lessons already covered by memory.`,
    `- promote: repeated corrections worth keeping as a standing rule, with a short note; prefer lessons with 2+ uses or the same point made more than once.`,
    `- summary: one line saying what you changed.`,
    `Only use ids from the editable lessons list. Read-only lessons are context; never touch them. If there is nothing to do, return empty lists and memory null.`,
  ].join("\n");
  const lessons = i.lessons.length
    ? i.lessons.map((l) => `${l.id} · ${l.text} · ${l.tags.join(", ") || "no tags"} · added ${day(l.at)} · used ${l.uses}x`).join("\n")
    : "(none)";
  const locked = i.locked.length ? i.locked.map((t) => `- ${t}`).join("\n") : "(none)";
  const prompt = [
    `## Today's talk`,
    i.talk.trim() || "(nothing)",
    ``,
    `## MEMORY.md`,
    i.memory.trim() || "(empty)",
    ...(i.memory.length > REWRITE_LIMIT ? [``, `(MEMORY.md is too long to rewrite here: return "memory": null. Facts are still fine.)`] : []),
    ``,
    `## Editable lessons (id · text · tags · added · uses)`,
    lessons,
    ``,
    `## Lessons (read-only, for context)`,
    locked,
  ].join("\n");
  return { system, prompt };
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function parseReviewPlan(reply: string, editableIds: ReadonlySet<string>): ReviewPlan | null {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let raw: unknown;
  try { raw = JSON.parse(reply.slice(start, end + 1)); } catch { return null; }
  if (!isObj(raw)) return null;

  const facts: ReviewPlan["facts"] = [];
  if (Array.isArray(raw.facts)) {
    for (const f of raw.facts) {
      if (facts.length >= MAX_FACTS) break;
      if (!isObj(f)) continue;
      const text = str(f.text).slice(0, FACT_CAP);
      if (!text) continue;
      const topic = str(f.topic);
      facts.push(topic ? { text, topic } : { text });
    }
  }

  const memory = typeof raw.memory === "string" && raw.memory.trim() ? raw.memory.slice(0, MEMORY_CAP) : null;

  const used = new Set<string>();
  const take = (id: string) => editableIds.has(id) && !used.has(id);

  const merge: ReviewPlan["merge"] = [];
  if (Array.isArray(raw.merge)) {
    for (const m of raw.merge) {
      if (!isObj(m) || !Array.isArray(m.ids)) continue;
      const mids = [...new Set(m.ids.map(str))].filter(take);
      const text = str(m.text).slice(0, LESSON_CAP);
      if (mids.length < 2 || !text) continue;
      mids.forEach((id) => used.add(id));
      merge.push({ ids: mids, text });
    }
  }

  const promote: ReviewPlan["promote"] = [];
  if (Array.isArray(raw.promote)) {
    for (const p of raw.promote) {
      if (!isObj(p)) continue;
      const id = str(p.id);
      const note = str(p.note).slice(0, NOTE_CAP);
      if (!take(id) || !note) continue;
      used.add(id);
      promote.push({ id, note });
    }
  }

  const remove: string[] = [];
  if (Array.isArray(raw.remove)) {
    for (const r of raw.remove) {
      const id = str(r);
      if (!take(id)) continue;
      used.add(id);
      remove.push(id);
    }
  }

  return { facts, memory, merge, remove, promote, summary: str(raw.summary).slice(0, SUMMARY_CAP) };
}

const lineCount = (s: string) => s.split("\n").filter((l) => l.trim()).length;

/** True when replacing `before` with `after` is allowed: a rewrite may not drop below half the lines. */
export function memoryGuard(before: string, after: string): boolean {
  const b = lineCount(before);
  if (!after.trim()) return false;
  if (b < 4) return true;
  return lineCount(after) * 2 >= b;
}

export function planIsEmpty(p: ReviewPlan): boolean {
  return !p.facts.length && p.memory === null && !p.merge.length && !p.remove.length && !p.promote.length;
}

type Counts = { facts: number; merged: number; removed: number; promoted: number; rewrote: boolean };

/** One plain line from what the review applied, e.g. "Saved 2 notes, combined duplicates into 4 lessons, removed 1".
 * `merged` counts the combined lessons made, not the lessons that went into them. */
export function reviewHeadline(c: Counts): string {
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const parts: string[] = [];
  if (c.rewrote) parts.push("tidied MEMORY.md");
  if (c.facts) parts.push(`saved ${n(c.facts, "note", "notes")}`);
  if (c.merged) parts.push(`combined duplicates into ${n(c.merged, "lesson", "lessons")}`);
  // "removed 1" reads fine right after "combined duplicates into … lessons"; on its own it needs the noun
  if (c.removed) parts.push(c.merged ? `removed ${c.removed}` : `removed ${n(c.removed, "lesson", "lessons")}`);
  if (c.promoted) parts.push(`moved ${n(c.promoted, "lesson", "lessons")} to memory`);
  if (!parts.length) return "Nothing to tidy.";
  const line = parts.join(", ");
  return line.charAt(0).toUpperCase() + line.slice(1);
}
