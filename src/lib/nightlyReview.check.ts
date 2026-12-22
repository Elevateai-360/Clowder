// Run: bash .superpowers/all.sh nightlyReview
// Nightly review: prompt, plan parsing and the memory-rewrite guard.
import assert from "node:assert/strict";
import { memoryGuard, parseReviewPlan, planIsEmpty, reviewHeadline, reviewPrompt, REWRITE_LIMIT } from "./nightlyReview";

const ids = new Set(["a", "b", "c"]);

// fenced reply
const fenced = parseReviewPlan('Here you go:\n```json\n{"facts":[{"text":"Likes tea","topic":"food"}],"summary":"Tidied up"}\n```', ids);
assert.ok(fenced);
assert.equal(fenced.summary, "Tidied up");
assert.deepEqual(fenced.facts, [{ text: "Likes tea", topic: "food" }]);
assert.equal(fenced.memory, null);

// locked / unknown ids
const p = parseReviewPlan(JSON.stringify({
  merge: [{ ids: ["a", "x"], text: "no" }, { ids: ["a", "b"], text: "yes" }],
  remove: ["c", "zz"],
  promote: [{ id: "x", note: "n" }],
}), ids)!;
assert.deepEqual(p.merge, [{ ids: ["a", "b"], text: "yes" }]);
assert.deepEqual(p.remove, ["c"]);
assert.deepEqual(p.promote, []);
assert.equal(p.summary, "");

// each id once: merge > promote > remove
const q = parseReviewPlan(JSON.stringify({
  merge: [{ ids: ["a", "b"], text: "m" }],
  promote: [{ id: "a", note: "n" }, { id: "c", note: "n" }],
  remove: ["a", "b", "c"],
}), ids)!;
assert.deepEqual(q.promote, [{ id: "c", note: "n" }]);
assert.deepEqual(q.remove, []);

// caps
const big = parseReviewPlan(JSON.stringify({
  facts: [...Array.from({ length: 25 }, (_, i) => ({ text: i === 0 ? "x".repeat(700) : "f" + i })), { text: "  " }],
  memory: "m".repeat(200_000),
  merge: [{ ids: ["a", "b"], text: "t".repeat(400) }, { ids: ["c"], text: "z" }],
  promote: [{ id: "c", note: "n".repeat(700) }],
  summary: "s".repeat(300),
}), ids)!;
assert.equal(big.facts.length, 20);
assert.equal(big.facts[0].text.length, 600);
assert.equal(big.memory!.length, 100_000);
assert.equal(big.merge[0].text.length, 300);
assert.equal(big.promote[0].note.length, 600);
assert.equal(big.summary.length, 200);
const empt = parseReviewPlan(JSON.stringify({ facts: [{ text: "" }, "str"], merge: [{ ids: ["a", "b"], text: " " }] }), ids)!;
assert.equal(empt.facts.length, 0);
assert.equal(empt.merge.length, 0);

// bad replies
assert.equal(parseReviewPlan("not json", ids), null);
assert.equal(parseReviewPlan("[1,2]", ids), null);

// memory guard
const lines = (n: number) => Array.from({ length: n }, (_, i) => "line " + i).join("\n");
assert.equal(memoryGuard("", "x"), true);
assert.equal(memoryGuard(lines(10), ""), false);
assert.equal(memoryGuard(lines(10), lines(4)), false);
assert.equal(memoryGuard(lines(10), lines(5)), true);
assert.equal(memoryGuard(lines(3), lines(1)), true);
assert.equal(memoryGuard("a\nb", ""), false);
assert.equal(memoryGuard("a\nb", "  \n"), false);

// prompt
const r = reviewPrompt({
  botName: "Tom", talk: "user: I moved to Pune", memory: "# Memory\nLives in Delhi",
  lessons: [{ id: "a", text: "Be brief", tags: [], at: 1, uses: 3 }], locked: ["Team rule"],
});
assert.ok(r.prompt.includes("a · Be brief"));
assert.ok(/read-only/i.test(r.prompt) && r.prompt.includes("Team rule"));
assert.ok(r.prompt.includes("I moved to Pune"));
assert.ok(/JSON/.test(r.system) && r.system.includes("prefer lessons with 2+ uses or the same point made more than once"));

// the lesson line carries id · text · tags · added date · uses
const tagged = reviewPrompt({
  botName: "Tom", talk: "", memory: "",
  lessons: [{ id: "a", text: "Be brief", tags: ["style", "tone"], at: new Date(2026, 11, 1, 12).getTime(), uses: 3 }], locked: [],
});
assert.ok(tagged.prompt.includes("a · Be brief · style, tone · added 2026-12-01 · used 3x"), tagged.prompt);
const untagged = reviewPrompt({ botName: "Tom", talk: "", memory: "", lessons: [{ id: "b", text: "x", tags: [], at: new Date(2026, 0, 5).getTime(), uses: 0 }], locked: [] });
assert.ok(untagged.prompt.includes("b · x · no tags · added 2026-01-05 · used 0x"));

// a MEMORY.md too long to show whole: no rewrite offered
assert.equal(REWRITE_LIMIT, 40_000);
const short = reviewPrompt({ botName: "Tom", talk: "", memory: "m".repeat(REWRITE_LIMIT), lessons: [], locked: [] });
assert.ok(!/too long to rewrite/i.test(short.prompt));
const long = reviewPrompt({ botName: "Tom", talk: "", memory: "m".repeat(REWRITE_LIMIT + 1), lessons: [], locked: [] });
assert.ok(/too long to rewrite/i.test(long.prompt) && /"memory": ?null/.test(long.prompt));

// the headline comes from what was applied, not from the model's summary
const zero = { facts: 0, merged: 0, removed: 0, promoted: 0, rewrote: false };
assert.equal(reviewHeadline(zero), "Nothing to tidy.");
assert.equal(reviewHeadline({ ...zero, facts: 2, merged: 4, removed: 1 }), "Saved 2 notes, combined duplicates into 4 lessons, removed 1");
assert.equal(reviewHeadline({ ...zero, promoted: 1 }), "Moved 1 lesson to memory");
assert.equal(reviewHeadline({ ...zero, rewrote: true }), "Tidied MEMORY.md");
assert.equal(reviewHeadline({ ...zero, facts: 1, rewrote: true }), "Tidied MEMORY.md, saved 1 note");
assert.equal(reviewHeadline({ ...zero, removed: 2 }), "Removed 2 lessons");
assert.equal(reviewHeadline({ ...zero, merged: 1, promoted: 2 }), "Combined duplicates into 1 lesson, moved 2 lessons to memory");

// empty plan
assert.equal(planIsEmpty({ facts: [], memory: null, merge: [], remove: [], promote: [], summary: "nothing" }), true);
assert.equal(planIsEmpty({ ...p, summary: "" }), false);

console.log("nightlyReview ok");
