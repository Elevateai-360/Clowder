// Run: npx esbuild src/lib/voiceProgress.check.ts --bundle --platform=node --outfile=node_modules/.cache/voiceProgress.cjs && node node_modules/.cache/voiceProgress.cjs
// Spoken progress: when a line is due, and its words.
import assert from "node:assert/strict";
import { PROGRESS, nextProgress, progressWords } from "./voiceProgress";

assert.deepEqual(PROGRESS, { firstMs: 4000, everyMs: 12000, max: 3 });
const o = { now: 10_000, quietSince: 5_000, lastAt: null, said: 0, last: null, line: "Searching the web.", tapSaid: false };
assert.equal(nextProgress({ ...o, now: 8_999 }), null, "under 4 s quiet");
assert.equal(nextProgress({ ...o, now: 9_000 }), "Searching the web.");
assert.equal(nextProgress({ ...o, said: 1, lastAt: 9_000, now: 20_000, quietSince: 9_500, line: "Reading a page." }), null, "under 12 s since the last line");
assert.equal(nextProgress({ ...o, said: 1, lastAt: 9_000, now: 21_000, quietSince: 9_500, line: "Reading a page." }), "Reading a page.");
assert.equal(nextProgress({ ...o, said: 3, lastAt: 0, now: 99_000 }), null, "three per request");
assert.equal(nextProgress({ ...o, said: 1, lastAt: 0, now: 99_000, last: "Searching the web." }), null, "not the same line twice in a row");
assert.equal(nextProgress({ ...o, line: null }), null, "no step, no line");
assert.equal(nextProgress({ ...o, line: "I need your OK in Clowder.", tapSaid: true }), null, "tap line once per request");
assert.equal(nextProgress({ ...o, line: "I need your OK in Clowder." }), "I need your OK in Clowder.");
assert.equal(progressWords("Searching the web…"), "Searching the web.");
assert.equal(progressWords("Searching the web…", "Mira"), "Mira is searching the web.");
assert.equal(progressWords("Working…"), "Still working on it.");
assert.equal(progressWords("Working…", "Mira"), "Mira is still working on it.");
assert.equal(progressWords("Waiting for your OK in Clowder…", "Mira"), "I need your OK in Clowder.");
assert.equal(progressWords("Using Gmail…", "Mira"), "Mira is using Gmail.", "names keep their capitals");
console.log("voiceProgress checks passed");
