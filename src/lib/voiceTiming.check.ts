// Run: npx esbuild src/lib/voiceTiming.check.ts --bundle --platform=node --outfile=node_modules/.cache/voiceTiming.cjs && node node_modules/.cache/voiceTiming.cjs
import assert from "node:assert/strict";
import { TimingRun, validTiming } from "./voiceTiming";

let now = 5000;
const r = new TimingRun({ at: 5000, textMs: 2300, mode: "strict", model: "m", stage: "act" }, () => now);
now = 5900;
r.mark("firstText");
now = 6200;
r.mark("firstWord");
now = 9000;
r.mark("firstWord"); // the first mark wins
r.mark("done");
assert.deepEqual(r.result(), { at: 5000, mode: "strict", model: "m", stage: "act", textMs: 2300, firstTextMs: 3200, firstWordMs: 3500, doneMs: 6300 });

// stages that never happened are left out
assert.deepEqual(new TimingRun({ at: 1, textMs: 5, mode: "relaxed", model: "", stage: "restate" }, () => 1).result(), { at: 1, mode: "relaxed", model: "", stage: "restate", textMs: 5 });

// what the page sends is checked before it is written
assert.equal(validTiming(null), null);
assert.equal(validTiming({ at: 1, textMs: "x" }), null);
assert.equal(validTiming({ ...r.result(), mode: "loud" }), null);
assert.equal(validTiming({ ...r.result(), stage: "report" }), null);
assert.equal(validTiming({ ...r.result(), textMs: -1 }), null);
assert.deepEqual(validTiming(r.result()), r.result());
assert.equal("text" in validTiming({ ...r.result(), text: "secret words" })!, false); // no words ever reach the file
assert.equal(validTiming({ ...r.result(), firstWordMs: "soon" })!.firstWordMs, undefined);
assert.equal(validTiming({ ...r.result(), model: "x".repeat(500) })!.model.length, 120);

// head start: a held run committed (and how long before the text it started) or dropped
const h = new TimingRun({ at: 1, textMs: 5, mode: "relaxed", model: "m", stage: "act" }, () => 1);
h.head("commit", 812.4);
assert.deepEqual(h.result(), { at: 1, mode: "relaxed", model: "m", stage: "act", textMs: 5, headStart: "commit", headLeadMs: 812.4 });
assert.deepEqual(validTiming(h.result()), { ...h.result(), headLeadMs: 812 });
const d = new TimingRun({ at: 1, textMs: 5, mode: "relaxed", model: "m", stage: "act" }, () => 1);
d.head("drop");
assert.deepEqual(validTiming(d.result()), { at: 1, mode: "relaxed", model: "m", stage: "act", textMs: 5, headStart: "drop" });
assert.equal(validTiming({ ...d.result(), headStart: "maybe" })!.headStart, undefined);

console.log("voiceTiming checks passed");
