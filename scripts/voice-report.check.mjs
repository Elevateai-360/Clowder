// Run: node scripts/voice-report.check.mjs
import assert from "node:assert/strict";
import { summarise } from "./voice-report.mjs";

const t0 = Date.UTC(2026, 11, 16, 10, 0, 0);
const voice = (min, outcome, summary) => JSON.stringify({ kind: "voice", source: "voice", outcome, summary, at: t0 + min * 60000 });
const lines = [
  // session 1: the owner
  voice(0, "started", "Voice request: what time is it? (voice: match 0.63)"),
  voice(1, "started", "Voice request: open my inbox (voice: match 0.81)"),
  voice(1.5, "ok", "Voice wake: nothing heard"),
  voice(2, "started", "Voice request: delete the old files (voice: match 0.87)"),
  // session 2, 10 minutes later: a guest
  voice(12, "denied", "Voice request: can you tell me the time? (voice: no-match 0.48, ignored)"),
  voice(13, "denied", "Voice request: open the door (voice: no-match 0.21, ignored)"),
  voice(13.5, "started", "Voice request: hi (voice: unknown)"),
  "{not json",
  JSON.stringify({ kind: "tool", summary: "Voice request: not a voice entry (voice: match 0.99)", at: t0 + 14 * 60000 }),
  voice(14, "ok", "Spoken approval: approved Delete files (voice: match 0.70)"),
];

const out = summarise(lines);
console.log(out);
assert.equal((out.match(/^Session \d/gm) ?? []).length, 2, "two sessions");
const [s1, s2] = out.split(/^Session 2/m);
assert.ok(s1.includes("requests: 3"), "session 1 requests");
assert.ok(s1.includes("wakes with nothing heard: 1"), "session 1 misses");
assert.ok(s1.includes("match 3: 0.63 / 0.81 / 0.87"), "session 1 scores");
assert.ok(s2.includes("refused: 2"), "session 2 refused");
assert.ok(s2.includes("no-match 2: 0.21 / 0.35 / 0.48"), "session 2 scores");
assert.ok(s2.includes("unknown 1"), "session 2 unknown");
assert.ok(s2.includes("spoken answers: 1 (match 0.70)"), "spoken answers listed");
assert.ok(!out.includes("0.99"), "non-voice entries skipped");

// --since drops older entries
assert.equal((summarise(lines, t0 + 11 * 60000).match(/^Session \d/gm) ?? []).length, 1);
assert.equal(summarise([]), "No voice entries.");
assert.equal(summarise(["garbage", JSON.stringify({ kind: "tool", at: 1 })]), "No voice entries.");
console.log("voice-report checks passed");
