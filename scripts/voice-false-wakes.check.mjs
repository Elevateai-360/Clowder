// Run: node scripts/voice-false-wakes.check.mjs
import assert from "node:assert/strict";
import { summarize } from "./voice-false-wakes.mjs";

const wake = (end) => ({ file: "a.wav", at: 1, end, text: "x" });
const s = summarize([wake("acts"), wake("asks"), wake("asks"), wake("nothing")], 7200);
assert.deepEqual(s, { hours: 2, wakes: 4, perHour: 2, acts: 1, asks: 2, nothing: 1 });
assert.deepEqual(summarize([], 1800), { hours: 0.5, wakes: 0, perHour: 0, acts: 0, asks: 0, nothing: 0 });
assert.equal(summarize([], 0).perHour, 0); // nothing played proves nothing
console.log("voice-false-wakes checks passed");
