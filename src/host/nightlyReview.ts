/// <reference types="node" />
/**
 * Nightly memory review, on the host: apply the model's plan to an agent's
 * memory and lessons as one night that can be undone.
 *
 *   memory/<botId>/.night/            the files as they were before the last review
 *   memory/<botId>/.night-next/       the snapshot being taken; it replaces .night only when the
 *                                     review changed something, so a night that changed nothing
 *                                     leaves the last one as it was
 *   memory/<botId>/last-review.json   what the last review did (the "Last night" card)
 *
 * The snapshot sits outside .history on purpose: memory.info() and the version
 * pruning read every entry there as a JSON file.
 */
import fs from "node:fs";
import path from "node:path";
import { memoryGuard, REWRITE_LIMIT, type ReviewPlan } from "../lib/nightlyReview";
import { isCrewBot, load, replaceLessons, type Lesson } from "./learning";
import * as memory from "./memory";

export interface ReviewResult {
  at: number;
  summary: string;
  counts: { facts: number; merged: number; removed: number; promoted: number; rewrote: boolean };
  changes: string[];
  failed?: string;
  snapshot?: boolean;
  /** when the snapshot was taken, if it's from an earlier night (a failed night keeps the last good one) */
  snapshotAt?: number;
  memoryAfter?: string;
}

interface SnapFile {
  /** path relative to the agent's memory folder */
  rel: string;
  existed: boolean;
  /** the file right after the review (null: it didn't exist); undo asks first when it has changed since */
  after?: string | null;
}
interface SnapMeta {
  at: number;
  files: SnapFile[];
  /** lessons the review removed or promoted; undo puts back the ones still missing */
  dropped: string[];
  /** lessons the review made by merging, with their parts; undo swaps each back to its parts */
  merged: { id: string; parts: string[] }[];
}

const WHY = "nightly review";
const UNDO_WHY = "undo nightly review";
const LEARNED = "learned.json";

const nightDir = (botId: string) => path.join(memory.memoryDir(botId), ".night");
const nextDir = (botId: string) => path.join(memory.memoryDir(botId), ".night-next");
const recordFile = (botId: string) => path.join(memory.memoryDir(botId), "last-review.json");
const clipLine = (s: string) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > 140 ? `${t.slice(0, 139)}…` : t;
};
const newId = () => `l-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function readOr(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function writeRecord(botId: string, r: ReviewResult): void {
  fs.mkdirSync(memory.memoryDir(botId), { recursive: true });
  fs.writeFileSync(recordFile(botId), JSON.stringify(r, null, 1), "utf8");
}

/** A path from the snapshot, kept inside the agent's folder. */
function inside(botId: string, rel: string): string {
  const dir = path.resolve(memory.memoryDir(botId));
  const target = path.resolve(dir, rel);
  if (!target.startsWith(dir + path.sep)) throw new Error("bad snapshot path");
  return target;
}

/** Copy the files the review may touch into .night-next/; keepSnapshot() moves it over .night/. */
function snapshot(botId: string, at: number, files: string[]): void {
  const dir = memory.memoryDir(botId);
  const night = nextDir(botId);
  fs.rmSync(night, { recursive: true, force: true });
  fs.mkdirSync(night, { recursive: true });
  const meta: SnapMeta = { at, files: [], dropped: [], merged: [] };
  files.forEach((file, i) => {
    const content = readOr(file);
    const rel = path.relative(dir, file);
    meta.files.push({ rel, existed: content !== null });
    if (content !== null) fs.writeFileSync(path.join(night, `${i}.txt`), content, "utf8");
  });
  // meta last: a snapshot without it is incomplete and can't be restored
  fs.writeFileSync(path.join(night, "meta.json"), JSON.stringify(meta), "utf8");
}

/**
 * Note in the snapshot which lessons the review takes out and which it makes, before they are
 * written: if the write then fails, undo finds nothing to swap back and changes nothing.
 */
function noteLessons(botId: string, dropped: string[], merged: SnapMeta["merged"]): void {
  const file = path.join(nextDir(botId), "meta.json");
  const meta = JSON.parse(fs.readFileSync(file, "utf8")) as SnapMeta;
  fs.writeFileSync(file, JSON.stringify({ ...meta, dropped, merged }), "utf8");
}

/** Note each file as the review left it, then make the new snapshot the night to undo. */
function keepSnapshot(botId: string): boolean {
  const next = nextDir(botId);
  try {
    const file = path.join(next, "meta.json");
    const meta = JSON.parse(fs.readFileSync(file, "utf8")) as SnapMeta;
    const files = meta.files.map((f) => (f.rel === LEARNED ? f : { ...f, after: readOr(inside(botId, f.rel)) }));
    fs.writeFileSync(file, JSON.stringify({ ...meta, files }), "utf8");
    fs.rmSync(nightDir(botId), { recursive: true, force: true });
    fs.renameSync(next, nightDir(botId));
    return true;
  } catch {
    fs.rmSync(next, { recursive: true, force: true });
    return false;
  }
}

export function applyReview(botId: string, plan: ReviewPlan, memoryRead: string): ReviewResult {
  const at = Date.now();
  const dir = memory.memoryDir(botId);
  const memFile = memory.noteFile(botId);
  const counts: ReviewResult["counts"] = { facts: 0, merged: 0, removed: 0, promoted: 0, rewrote: false };
  const changes: string[] = [];

  // the lesson changes, worked out first; a crew agent's lessons belong to the crew
  const data = load(botId);
  const notes: { id: string; note: string }[] = [];
  const merges: { ids: string[]; lesson: Lesson }[] = [];
  const removes: Lesson[] = [];
  if (!isCrewBot(botId)) {
    const editable = new Map(data.lessons.filter((l) => !l.crewId && !l.shared).map((l) => [l.id, l]));
    const used = new Set<string>();
    const free = (id: string) => editable.has(id) && !used.has(id);
    for (const m of plan.merge) {
      const ids = [...new Set(m.ids)].filter(free);
      const text = m.text.replace(/\s+/g, " ").trim().slice(0, 300);
      if (ids.length < 2 || !text) continue;
      ids.forEach((id) => used.add(id));
      const parts = ids.map((id) => editable.get(id) as Lesson);
      const tags = [...new Set(parts.flatMap((l) => l.tags ?? []))].slice(0, 6);
      merges.push({
        ids,
        lesson: { id: newId(), text, tags, at: Math.max(...parts.map((l) => l.at)), source: WHY, uses: parts.reduce((n, l) => n + (l.uses || 0), 0) },
      });
    }
    for (const id of plan.remove) {
      if (!free(id)) continue;
      used.add(id);
      removes.push(editable.get(id) as Lesson);
    }
    for (const p of plan.promote) {
      if (!free(p.id) || !p.note.trim()) continue;
      used.add(p.id);
      notes.push({ id: p.id, note: p.note });
    }
  }

  // every topic file a fact names (bad names are skipped later, when the fact is saved)
  const topicFiles = new Set<string>();
  for (const f of plan.facts) {
    if (!f.topic) continue;
    try {
      topicFiles.add(memory.noteFile(botId, f.topic));
    } catch {
      /* bad topic: that fact is skipped below */
    }
  }
  snapshot(botId, at, [memFile, path.join(dir, LEARNED), ...topicFiles]);

  let failed: string | undefined;
  try {
    // the rewrite first, and only over the very file the model read
    // (a reply that only echoes the file back is no rewrite at all)
    const now = readOr(memFile) ?? "";
    if (plan.memory !== null && plan.memory.trim() !== now.trim()) {
      // a MEMORY.md longer than REWRITE_LIMIT reached the model cut short: never rewrite it
      if (now === memoryRead && memoryRead.length <= REWRITE_LIMIT && memoryGuard(now, plan.memory)) {
        try {
          memory.rewrite(botId, plan.memory);
          counts.rewrote = true;
          changes.push("Tidied MEMORY.md");
        } catch {
          /* too long or empty: leave the file as it was */
        }
      }
      if (!counts.rewrote) changes.push("Kept MEMORY.md as it was");
    }

    for (const f of plan.facts) {
      try {
        const said = memory.save(botId, f.text, f.topic);
        if (said.startsWith("Saved")) {
          counts.facts++;
          changes.push(clipLine(`Saved: ${f.text}`));
        }
      } catch {
        /* a bad topic skips only this fact */
      }
    }

    const promoted = new Set<string>();
    for (const n of notes) {
      try {
        memory.save(botId, n.note);
        promoted.add(n.id);
        counts.promoted++;
        changes.push(clipLine(`Moved to memory: ${n.note}`));
      } catch {
        /* the lesson stays when its note can't be saved */
      }
    }

    if (merges.length || removes.length || promoted.size) {
      const gone = new Set<string>([...removes.map((l) => l.id), ...promoted]);
      // a merged lesson takes the place of the first of its parts
      const next: Lesson[] = [];
      for (const l of data.lessons) {
        const m = merges.find((x) => x.ids.includes(l.id));
        if (m) {
          if (!next.includes(m.lesson)) next.push(m.lesson);
        } else if (!gone.has(l.id)) next.push(l);
      }
      noteLessons(botId, [...gone], merges.map((m) => ({ id: m.lesson.id, parts: m.ids })));
      replaceLessons(botId, next, WHY);
      for (const m of merges) {
        counts.merged++;
        changes.push(clipLine(`Merged ${m.ids.length} lessons into: ${m.lesson.text}`));
      }
      for (const l of removes) {
        counts.removed++;
        changes.push(clipLine(`Removed lesson: ${l.text}`));
      }
    }
  } catch (e) {
    failed = `Part of the review didn't apply: ${e instanceof Error ? e.message : String(e)}`;
  }

  // a night that changed nothing has nothing to undo: the last night's snapshot stays as it was.
  // After a failure part of the night may have applied, so its snapshot is kept to undo that part.
  const applied = counts.rewrote || counts.facts + counts.merged + counts.removed + counts.promoted > 0;
  let kept = false;
  if (applied || failed) kept = keepSnapshot(botId);
  else fs.rmSync(nextDir(botId), { recursive: true, force: true });
  const result: ReviewResult = { at, summary: plan.summary, counts, changes, snapshot: kept, memoryAfter: readOr(memFile) ?? "" };
  if (failed) result.failed = failed;
  writeRecord(botId, result);
  return result;
}

/**
 * A failed or unreadable night: recorded for the card, nothing else is touched. The last good
 * night's snapshot stays undoable.
 */
export function recordReviewFailure(botId: string, reason: string): ReviewResult {
  const prev = lastReview(botId);
  const result: ReviewResult = {
    at: Date.now(),
    summary: "",
    counts: { facts: 0, merged: 0, removed: 0, promoted: 0, rewrote: false },
    changes: [],
    failed: reason,
  };
  if (prev?.snapshot) {
    result.snapshot = true;
    result.snapshotAt = prev.snapshotAt ?? prev.at;
    result.memoryAfter = prev.memoryAfter;
  }
  writeRecord(botId, result);
  return result;
}

export function lastReview(botId: string): ReviewResult | null {
  const raw = readOr(recordFile(botId));
  if (raw === null) return null;
  try {
    const r = JSON.parse(raw) as ReviewResult;
    return r && typeof r === "object" && typeof r.at === "number" ? r : null;
  } catch {
    return null;
  }
}

/** Put back the files of the last night. Asks first when a file it restores was edited since the review. */
export function undoReview(botId: string, force: boolean): { ok: true } | { needsConfirm: true } | { error: string } {
  const rec = lastReview(botId);
  const night = nightDir(botId);
  let meta: SnapMeta | null = null;
  try {
    meta = JSON.parse(fs.readFileSync(path.join(night, "meta.json"), "utf8")) as SnapMeta;
  } catch {
    meta = null;
  }
  if (!rec?.snapshot || !meta || meta.at !== (rec.snapshotAt ?? rec.at)) return { error: "There's no night to undo." };

  if (!force) {
    // MEMORY.md and every topic file the night touched, as the review left them
    for (const f of meta.files) {
      if (f.rel === LEARNED) continue;
      let now: string | null;
      try {
        now = readOr(inside(botId, f.rel));
      } catch {
        continue; // a bad path fails in the read-first block below
      }
      const after = f.after !== undefined ? f.after : f.rel === "MEMORY.md" ? (rec.memoryAfter ?? "") : undefined;
      if (after === undefined) continue;
      if (f.rel === "MEMORY.md" ? (now ?? "") !== (after ?? "") : now !== after) return { needsConfirm: true };
    }
  }

  // read and check everything first, so a broken snapshot fails before anything is written
  // a merged lesson that has since been shared (or sent to a crew) belongs to others now: it stays,
  // and its parts are not put back
  const current = load(botId).lessons;
  const locked = (id: string) => current.some((l) => l.id === id && (l.shared || l.crewId));
  const merged = (Array.isArray(meta.merged) ? meta.merged : []).filter((m) => !locked(m.id));
  const added = new Set(merged.map((m) => m.id));
  const consumed = [...(Array.isArray(meta.dropped) ? meta.dropped : []), ...merged.flatMap((m) => m.parts)];
  const restores: { target: string; content: string | null }[] = [];
  let takenOut: Lesson[] = [];
  let snapOrder: string[] = [];
  try {
    meta.files.forEach((f, i) => {
      const target = inside(botId, f.rel);
      const content = f.existed ? fs.readFileSync(path.join(night, `${i}.txt`), "utf8") : null;
      if (f.rel !== LEARNED) {
        restores.push({ target, content });
        return;
      }
      if (!consumed.length) return;
      const raw = JSON.parse(content ?? "{}") as { lessons?: unknown };
      const before = Array.isArray(raw.lessons) ? (raw.lessons as Lesson[]) : [];
      snapOrder = before.map((l) => l.id);
      takenOut = consumed.map((id) => {
        const l = before.find((x) => x.id === id);
        if (!l) throw new Error(`lesson ${id} isn't in the snapshot`);
        return l;
      });
    });
    if (consumed.length && takenOut.length !== consumed.length) throw new Error("the lessons snapshot is missing");
  } catch (e) {
    return { error: `The snapshot can't be read, so nothing was undone: ${e instanceof Error ? e.message : String(e)}` };
  }

  try {
    for (const { target, content } of restores) {
      const now = readOr(target);
      if (content !== null) {
        if (now !== content) memory.writeKept(botId, target, content, UNDO_WHY);
      } else if (now !== null) {
        // the review made this file: keep its text as a version, then remove it
        memory.writeKept(botId, target, "", UNDO_WHY);
        fs.rmSync(target, { force: true });
      }
    }
    if (consumed.length || added.size) {
      // only what the review changed: drop the lessons it made, put back the ones it took out
      // (everything else, including later edits, shares and new lessons, stays as it is now)
      const next = load(botId).lessons.filter((l) => !added.has(l.id));
      for (const l of takenOut) {
        if (next.some((x) => x.id === l.id)) continue;
        // back where it was: after the nearest lesson that came before it in the snapshot
        const k = snapOrder.indexOf(l.id);
        let at = 0;
        for (let j = k - 1; j >= 0; j--) {
          const p = next.findIndex((x) => x.id === snapOrder[j]);
          if (p >= 0) {
            at = p + 1;
            break;
          }
        }
        next.splice(at, 0, l);
      }
      replaceLessons(botId, next, UNDO_WHY);
    }
  } catch (e) {
    return { error: `Undo didn't finish: ${e instanceof Error ? e.message : String(e)}` };
  }

  fs.rmSync(night, { recursive: true, force: true });
  writeRecord(botId, { ...rec, snapshot: false });
  return { ok: true };
}
