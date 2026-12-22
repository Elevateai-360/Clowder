// Run: bash .superpowers/all.sh nightlyReview
// Nightly review on the host: apply a plan with a snapshot, record it, undo the night.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ReviewPlan } from "../lib/nightlyReview";
import * as learning from "./learning";
import type { Lesson } from "./learning";
import * as memory from "./memory";
import { applyReview, lastReview, recordReviewFailure, undoReview } from "./nightlyReview";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clowder-nightly-"));
memory.initMemory(tmp);

const plan = (p: Partial<ReviewPlan>): ReviewPlan => ({ facts: [], memory: null, merge: [], remove: [], promote: [], summary: "test night", ...p });
const memFile = (id: string) => path.join(memory.memoryDir(id), "MEMORY.md");
const readMem = (id: string) => fs.readFileSync(memFile(id), "utf8");
const lesson = (id: string, text: string, extra: Partial<Lesson> = {}): Lesson => ({ id, text, tags: [], at: 1000, source: "review", uses: 0, ...extra });
const MEM = "# Memory\n\n- likes tea\n- lives in Pune\n- works on Clowder\n- has a cat named Tom\n";

function seed(id: string, lessons: Lesson[] = [], mem = MEM) {
  fs.mkdirSync(memory.memoryDir(id), { recursive: true });
  fs.writeFileSync(memFile(id), mem, "utf8");
  fs.writeFileSync(
    path.join(memory.memoryDir(id), "learned.json"),
    JSON.stringify({ lessons, playbooks: [{ id: "p1", name: "Deploy", when: "deploying", steps: "1. build\n2. ship it now", at: 1, source: "x", uses: 0 }] }),
    "utf8",
  );
}

const four = () => [
  lesson("a", "Check the date first", { tags: ["dates", "check"], uses: 2, at: 1000 }),
  lesson("b", "Always check the date", { tags: ["dates", "time"], uses: 3, at: 3000 }),
  lesson("c", "Old stale lesson", { at: 500 }),
  lesson("d", "User wants short replies", { uses: 4, at: 2000 }),
];

// apply saves facts, merges, removes, promotes
{
  const id = "apply1";
  seed(id, four());
  const r = applyReview(
    id,
    plan({
      facts: [{ text: "prefers dark mode" }, { text: "sister is Asha", topic: "people" }],
      merge: [{ ids: ["a", "b"], text: "Check today's date before planning" }],
      remove: ["c"],
      promote: [{ id: "d", note: "Keep replies short" }],
    }),
    MEM,
  );
  const mem = readMem(id);
  assert.match(mem, /prefers dark mode/);
  assert.match(mem, /Keep replies short/);
  assert.match(mem, /likes tea/);
  assert.match(fs.readFileSync(path.join(memory.memoryDir(id), "topics", "people.md"), "utf8"), /sister is Asha/);
  const ls = learning.load(id).lessons;
  assert.equal(ls.length, 1);
  const m = ls[0];
  assert.equal(m.text, "Check today's date before planning");
  assert.deepEqual([...m.tags].sort(), ["check", "dates", "time"]);
  assert.equal(m.uses, 5);
  assert.equal(m.at, 3000);
  assert.equal(m.source, "nightly review");
  assert.ok(!["a", "b"].includes(m.id));
  assert.equal(learning.load(id).playbooks.length, 1);
  assert.deepEqual(r.counts, { facts: 2, merged: 1, removed: 1, promoted: 1, rewrote: false });
  assert.equal(r.summary, "test night");
  assert.ok(r.changes.length >= 5);
  assert.ok(r.changes.every((c) => c.length <= 140));
  assert.equal(r.memoryAfter, mem);
  const rec = JSON.parse(fs.readFileSync(path.join(memory.memoryDir(id), "last-review.json"), "utf8"));
  assert.equal(rec.snapshot, true);
  assert.equal(lastReview(id)?.snapshot, true);
  // the snapshot isn't in .history, so the versions list still loads
  const v = memory.info(id).versions;
  assert.ok(v.length > 0 && v.every((x) => typeof x.id === "string" && x.id.endsWith(".json")));
}

// rewrite applies when allowed, before the facts
{
  const id = "rewrite1";
  seed(id);
  const tidy = "# Memory\n\n- likes tea\n- lives in Pune\n- works on Clowder\n";
  const r = applyReview(id, plan({ memory: tidy, facts: [{ text: "drinks coffee too" }] }), MEM);
  assert.equal(r.counts.rewrote, true);
  const mem = readMem(id);
  assert.ok(!mem.includes("cat named Tom"));
  assert.match(mem, /drinks coffee too/);
}

// guard keeps memory
{
  const id = "guard1";
  seed(id);
  const r = applyReview(id, plan({ memory: "   ", facts: [{ text: "new fact one" }] }), MEM);
  assert.equal(r.counts.rewrote, false);
  const mem = readMem(id);
  for (const l of MEM.split("\n").filter((x) => x.trim())) assert.ok(mem.includes(l), l);
  assert.match(mem, /new fact one/);
  // a heavy cut is refused too
  const r2 = applyReview(id, plan({ memory: "# Memory\n" }), readMem(id));
  assert.equal(r2.counts.rewrote, false);
  assert.ok(r2.changes.includes("Kept MEMORY.md as it was"));
  assert.match(readMem(id), /cat named Tom/);
}

// memory changed since read
{
  const id = "changed1";
  seed(id);
  const r = applyReview(id, plan({ memory: "# Memory\n\n- likes tea\n- lives in Pune\n- new tidy\n", facts: [{ text: "fact after edit" }] }), "# Memory\n\n- something older\n");
  assert.equal(r.counts.rewrote, false);
  assert.ok(r.changes.includes("Kept MEMORY.md as it was"));
  const mem = readMem(id);
  assert.match(mem, /cat named Tom/);
  assert.match(mem, /fact after edit/);
}

// a returned MEMORY.md that only echoes the current one isn't a rewrite
{
  const id = "echo1";
  seed(id);
  const versions = memory.info(id).versions.length;
  const r = applyReview(id, plan({ memory: `\n${MEM.trim()}\n\n` }), MEM);
  assert.equal(r.counts.rewrote, false);
  assert.deepEqual(r.changes, []);
  assert.ok(!r.snapshot);
  assert.equal(readMem(id), MEM);
  assert.equal(memory.info(id).versions.length, versions);
}

// a MEMORY.md too long for the model to see whole is never rewritten
{
  const id = "oversize1";
  const big = `# Memory\n\n${Array.from({ length: 900 }, (_, i) => `- note number ${i} about the user and their work`).join("\n")}\n`;
  assert.ok(big.length > 40_000);
  seed(id, [], big);
  const tidy = big.split("\n").slice(0, 700).join("\n");
  const r = applyReview(id, plan({ memory: tidy, facts: [{ text: "fact beside a big memory" }] }), big);
  assert.equal(r.counts.rewrote, false);
  assert.ok(r.changes.includes("Kept MEMORY.md as it was"));
  const mem = readMem(id);
  assert.match(mem, /note number 899/);
  assert.match(mem, /fact beside a big memory/);
}

// an empty plan (or one where nothing applies) leaves the previous snapshot as it was
{
  const id = "empty1";
  seed(id);
  const first = applyReview(id, plan({ facts: [{ text: "first night fact" }] }), MEM);
  const night = path.join(memory.memoryDir(id), ".night");
  const snap = () => fs.readdirSync(night).sort().map((f) => `${f}:${fs.readFileSync(path.join(night, f), "utf8")}`);
  const before = snap();
  const r = applyReview(id, plan({}), readMem(id));
  assert.deepEqual(r.changes, []);
  assert.ok(!r.snapshot);
  assert.deepEqual(snap(), before);
  assert.equal(JSON.parse(fs.readFileSync(path.join(night, "meta.json"), "utf8")).at, first.at);
  // a fact already in memory isn't saved again: nothing applies, the snapshot stays too
  const r2 = applyReview(id, plan({ facts: [{ text: "first night fact" }] }), readMem(id));
  assert.equal(r2.counts.facts, 0);
  assert.ok(!r2.snapshot);
  assert.deepEqual(snap(), before);
}

// a failed night keeps the previous night's snapshot and its undo
{
  const id = "failkeep1";
  seed(id);
  const first = applyReview(id, plan({ facts: [{ text: "good night fact" }] }), MEM);
  const r = recordReviewFailure(id, "The model didn't answer.");
  assert.equal(r.failed, "The model didn't answer.");
  assert.equal(r.snapshot, true);
  assert.equal(lastReview(id)?.snapshot, true);
  assert.equal(lastReview(id)?.memoryAfter, first.memoryAfter);
  assert.ok(fs.existsSync(path.join(memory.memoryDir(id), ".night", "meta.json")));
  assert.deepEqual(undoReview(id, false), { ok: true });
  assert.equal(readMem(id), MEM);
  assert.equal(lastReview(id)?.snapshot, false);
}

// a topic file edited after the review: undo asks first
{
  const id = "topicedit1";
  seed(id);
  fs.mkdirSync(path.join(memory.memoryDir(id), "topics"), { recursive: true });
  const people = path.join(memory.memoryDir(id), "topics", "people.md");
  fs.writeFileSync(people, "- brother is Ravi\n", "utf8");
  applyReview(id, plan({ facts: [{ text: "sister is Asha", topic: "people" }] }), MEM);
  fs.appendFileSync(people, "- edited by hand later\n");
  assert.deepEqual(undoReview(id, false), { needsConfirm: true });
  assert.match(fs.readFileSync(people, "utf8"), /edited by hand later/);
  assert.deepEqual(undoReview(id, true), { ok: true });
  assert.equal(fs.readFileSync(people, "utf8"), "- brother is Ravi\n");
  assert.equal(readMem(id), MEM);
}

// crew agent lessons untouched
{
  const id = "crew1";
  seed(id, four());
  fs.writeFileSync(learning.crewSyncFile(), JSON.stringify({ links: { [id]: "a1111111-1111-1111-1111-111111111111" }, since: {} }));
  assert.equal(learning.isCrewBot(id), true);
  const before = learning.load(id).lessons;
  const r = applyReview(id, plan({ facts: [{ text: "crew fact" }], merge: [{ ids: ["a", "b"], text: "merged" }], remove: ["c"], promote: [{ id: "d", note: "crew promoted note" }] }), MEM);
  assert.deepEqual(learning.load(id).lessons, before);
  assert.equal(r.counts.merged + r.counts.removed + r.counts.promoted, 0);
  assert.equal(r.counts.facts, 1);
  assert.ok(!readMem(id).includes("crew promoted note"));
  fs.rmSync(learning.crewSyncFile(), { force: true });
}

// locked lessons untouched
{
  const id = "locked1";
  seed(id, [lesson("s", "Shared one", { shared: true }), lesson("k", "Crew one", { crewId: "x" }), lesson("f", "Free one"), lesson("g", "Free two")]);
  const r = applyReview(id, plan({ remove: ["s", "k", "f", "nope"], merge: [{ ids: ["s", "g"], text: "bad merge" }], promote: [{ id: "k", note: "locked note" }] }), MEM);
  const ids = learning.load(id).lessons.map((l) => l.id).sort();
  assert.deepEqual(ids, ["g", "k", "s"]);
  assert.equal(r.counts.removed, 1);
  assert.equal(r.counts.merged, 0);
  assert.equal(r.counts.promoted, 0);
  assert.ok(!readMem(id).includes("locked note"));
}

// bad topic skips one fact
{
  const id = "topic1";
  seed(id);
  const r = applyReview(id, plan({ facts: [{ text: "bad topic fact", topic: "!!!" }, { text: "good fact here" }] }), MEM);
  assert.equal(r.counts.facts, 1);
  const mem = readMem(id);
  assert.match(mem, /good fact here/);
  assert.ok(!mem.includes("bad topic fact"));
}

// undo restores the night
{
  const id = "undo1";
  seed(id, four());
  const memBefore = readMem(id);
  const lessonsBefore = learning.load(id).lessons;
  applyReview(
    id,
    plan({
      memory: "# Memory\n\n- likes tea\n- lives in Pune\n- works on Clowder\n",
      facts: [{ text: "undo fact" }, { text: "topic fact", topic: "newtopic" }],
      merge: [{ ids: ["a", "b"], text: "merged lesson" }],
      remove: ["c"],
      promote: [{ id: "d", note: "promoted note" }],
    }),
    memBefore,
  );
  const topicFile = path.join(memory.memoryDir(id), "topics", "newtopic.md");
  assert.ok(fs.existsSync(topicFile));
  assert.deepEqual(undoReview(id, false), { ok: true });
  assert.equal(readMem(id), memBefore);
  assert.deepEqual(learning.load(id).lessons, lessonsBefore);
  assert.equal(learning.load(id).playbooks.length, 1);
  assert.ok(!fs.existsSync(topicFile));
  assert.ok(!fs.existsSync(path.join(memory.memoryDir(id), ".night")));
  assert.equal(lastReview(id)?.snapshot, false);
  // a second undo has nothing to undo
  assert.ok("error" in undoReview(id, false));
  // the undo saved versions, and the list still loads
  assert.ok(memory.info(id).versions.some((x) => x.why.includes("undo")));
}

// undo keeps later lessons
{
  const id = "undo2";
  seed(id, four());
  const r = applyReview(id, plan({ remove: ["c"], merge: [{ ids: ["a", "b"], text: "merged lesson" }] }), MEM);
  const later = lesson("z", "Learned the next morning", { at: r.at + 1000 });
  learning.replaceLessons(id, [...learning.load(id).lessons, later], "test");
  assert.deepEqual(undoReview(id, false), { ok: true });
  const ids = learning.load(id).lessons.map((l) => l.id).sort();
  assert.deepEqual(ids, ["a", "b", "c", "d", "z"]);
}

// undo reverts only what the review changed: later shares, uses bumps and deletes survive
{
  const id = "undo4";
  seed(id, [...four(), lesson("e", "Untouched lesson to delete later")]);
  applyReview(id, plan({ merge: [{ ids: ["a", "b"], text: "merged lesson" }], remove: ["c"] }), MEM);
  learning.share(id, "lesson", "d", true);
  learning.replaceLessons(id, learning.load(id).lessons.map((l) => (l.id === "d" ? { ...l, uses: 9 } : l)), "test bump");
  learning.remove(id, "lesson", "e");
  assert.deepEqual(undoReview(id, false), { ok: true });
  const ls = learning.load(id).lessons;
  assert.deepEqual(ls.map((l) => l.id), ["a", "b", "c", "d"]);
  const d = ls.find((l) => l.id === "d") as Lesson;
  assert.equal(d.shared, true);
  assert.equal(d.uses, 9);
  assert.ok(learning.load("_team").lessons.some((l) => l.id === "d"));
}

// a merged lesson shared after the review is kept by undo, and its parts aren't put back
{
  const id = "undo5";
  seed(id, four());
  applyReview(id, plan({ merge: [{ ids: ["a", "b"], text: "merged and shared" }], remove: ["c"] }), MEM);
  const m = learning.load(id).lessons.find((l) => l.text === "merged and shared") as Lesson;
  learning.share(id, "lesson", m.id, true);
  assert.deepEqual(undoReview(id, false), { ok: true });
  const ls = learning.load(id).lessons;
  assert.deepEqual(ls.map((l) => l.id).sort(), [m.id, "c", "d"].sort());
  assert.equal((ls.find((l) => l.id === m.id) as Lesson).shared, true);
  assert.ok(learning.load("_team").lessons.some((l) => l.id === m.id));
}

// the lesson ids are in the snapshot before the lessons are written
{
  const id = "order1";
  seed(id, four());
  const learned = path.join(memory.memoryDir(id), "learned.json");
  const before = fs.readFileSync(learned, "utf8");
  fs.chmodSync(learned, 0o444); // the lesson write fails
  let r;
  try {
    r = applyReview(id, plan({ facts: [{ text: "fact with a failed lesson write" }], merge: [{ ids: ["a", "b"], text: "never written" }] }), MEM);
  } finally {
    fs.chmodSync(learned, 0o644);
  }
  assert.ok(r.failed);
  // failure after the snapshot: the night is still recorded with its snapshot, so it can be undone
  assert.equal(r.snapshot, true);
  assert.equal(lastReview(id)?.snapshot, true);
  assert.equal(lastReview(id)?.failed, r.failed);
  assert.ok(r.changes.some((c) => c.includes("fact with a failed lesson write")));
  assert.equal(fs.readFileSync(learned, "utf8"), before);
  const meta = JSON.parse(fs.readFileSync(path.join(memory.memoryDir(id), ".night", "meta.json"), "utf8"));
  assert.deepEqual(meta.merged.map((x: { parts: string[] }) => x.parts), [["a", "b"]]);
  assert.deepEqual(undoReview(id, false), { ok: true });
  assert.equal(readMem(id), MEM);
  assert.deepEqual(learning.load(id).lessons.map((l) => l.id), ["a", "b", "c", "d"]);
}

// a merged lesson keeps at most 6 tags
{
  const id = "tags1";
  seed(id, [lesson("a", "One", { tags: ["t1", "t2", "t3", "t4"] }), lesson("b", "Two", { tags: ["t3", "t5", "t6", "t7", "t8"] })]);
  applyReview(id, plan({ merge: [{ ids: ["a", "b"], text: "both" }] }), MEM);
  assert.deepEqual(learning.load(id).lessons[0].tags, ["t1", "t2", "t3", "t4", "t5", "t6"]);
}

// ids in a merge that also show up in remove and promote: only the merge applies
{
  const id = "overlap1";
  seed(id, four());
  const r = applyReview(id, plan({ merge: [{ ids: ["a", "b"], text: "merged lesson" }], remove: ["a"], promote: [{ id: "b", note: "overlap note" }] }), MEM);
  assert.deepEqual(r.counts, { facts: 0, merged: 1, removed: 0, promoted: 0, rewrote: false });
  assert.deepEqual(learning.load(id).lessons.map((l) => l.text), ["merged lesson", "Old stale lesson", "User wants short replies"]);
  assert.ok(!readMem(id).includes("overlap note"));
}

// a broken snapshot fails before anything is written
{
  const id = "corrupt1";
  seed(id, four());
  applyReview(id, plan({ facts: [{ text: "fact stays put" }], merge: [{ ids: ["a", "b"], text: "merged lesson" }] }), MEM);
  const night = path.join(memory.memoryDir(id), ".night");
  const meta = JSON.parse(fs.readFileSync(path.join(night, "meta.json"), "utf8"));
  const li = meta.files.findIndex((f: { rel: string }) => f.rel === "learned.json");
  fs.writeFileSync(path.join(night, `${li}.txt`), "{broken", "utf8");
  const learnedNow = fs.readFileSync(path.join(memory.memoryDir(id), "learned.json"), "utf8");
  assert.ok("error" in undoReview(id, true));
  assert.match(readMem(id), /fact stays put/);
  assert.equal(fs.readFileSync(path.join(memory.memoryDir(id), "learned.json"), "utf8"), learnedNow);
  assert.equal(lastReview(id)?.snapshot, true);
}

// undo asks when memory edited
{
  const id = "undo3";
  seed(id);
  applyReview(id, plan({ facts: [{ text: "fact to undo" }] }), MEM);
  fs.appendFileSync(memFile(id), "- edited by hand\n");
  assert.deepEqual(undoReview(id, false), { needsConfirm: true });
  assert.match(readMem(id), /edited by hand/);
  assert.deepEqual(undoReview(id, true), { ok: true });
  assert.equal(readMem(id), MEM);
  assert.ok("error" in undoReview(id, true));
}

// a new review replaces the older snapshot
{
  const id = "twice1";
  seed(id);
  applyReview(id, plan({ facts: [{ text: "first night fact" }] }), MEM);
  const afterFirst = readMem(id);
  applyReview(id, plan({ facts: [{ text: "second night fact" }] }), afterFirst);
  assert.deepEqual(undoReview(id, false), { ok: true });
  assert.equal(readMem(id), afterFirst);
}

// replaceLessons leaves playbooks alone and doesn't trim
{
  const id = "replace1";
  seed(id);
  const many = Array.from({ length: 200 }, (_, i) => lesson(`m${i}`, `lesson number ${i}`));
  learning.replaceLessons(id, many, "test");
  assert.equal(learning.load(id).lessons.length, 200);
  assert.equal(learning.load(id).playbooks[0].name, "Deploy");
}

// recordReviewFailure writes failed and touches nothing else
{
  const id = "fail1";
  seed(id, four());
  const memBefore = readMem(id);
  const learnedBefore = fs.readFileSync(path.join(memory.memoryDir(id), "learned.json"), "utf8");
  const r = recordReviewFailure(id, "The model's reply couldn't be read.");
  assert.equal(r.failed, "The model's reply couldn't be read.");
  assert.equal(lastReview(id)?.failed, "The model's reply couldn't be read.");
  assert.equal(readMem(id), memBefore);
  assert.equal(fs.readFileSync(path.join(memory.memoryDir(id), "learned.json"), "utf8"), learnedBefore);
  assert.ok(!fs.existsSync(path.join(memory.memoryDir(id), ".night")));
  assert.ok("error" in undoReview(id, true));
}

assert.equal(lastReview("never1"), null);

fs.rmSync(tmp, { recursive: true, force: true });
console.log("nightlyReview host checks passed");
