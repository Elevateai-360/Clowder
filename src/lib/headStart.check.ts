// Run: bash .superpowers/all.sh headStart
import assert from "node:assert/strict";
import { HELD_READ_KEYS, heldStartDecision, normalizeWords, sameWords } from "./headStart";

assert.equal(normalizeWords("Open my Calendar, please."), "open my calendar");
assert.equal(normalizeWords("Hmm, open my calendar um"), "hmm open my calendar"); // only trailing filler
assert.ok(sameWords("open my calendar", "Open my calendar, thanks!"));
assert.ok(sameWords("open my calendar.", "open my calendar"));
assert.ok(!sameWords("open my calendar", "open my calendar and move the 3pm"));
assert.ok(!sameWords("delete the draft", "don't delete the draft"));
assert.ok(!sameWords("send it to Sam", "send it to Pam"));
assert.ok(!sameWords("send it to Ольга", "send it to Пётр"), "non-Latin words differ");
assert.ok(sameWords("send it to Ольга", "Send it to ольга."));
assert.ok(!sameWords("Müller", "Möller"), "accents differ");
assert.ok(sameWords("don\u2019t stop", "don't stop"), "curly apostrophe folds");
assert.ok(!sameWords("um open my mail", "open my mail uh"), "leading filler stays");
assert.ok(sameWords("open my mail um", "open my mail uh"), "trailing filler goes");
const base = { enabled: true, engineChief: false, busy: false, queued: false, awaitingAnswer: false, starts: 0, liveWords: null };
assert.equal(heldStartDecision({ ...base, text: "open my calendar." }), "start");
assert.equal(heldStartDecision({ ...base, text: "open calendar" }), "none"); // 2 words
assert.equal(heldStartDecision({ ...base, text: "can you tell me" }), "none"); // justAnOpening
assert.equal(heldStartDecision({ ...base, text: "open my calendar and" }), "none"); // !looksFinished
for (const k of ["enabled", "engineChief", "busy", "queued", "awaitingAnswer"] as const)
  assert.equal(heldStartDecision({ ...base, text: "open my calendar.", [k]: k === "enabled" ? false : true }), "none", k);
assert.equal(heldStartDecision({ ...base, text: "open my calendar.", cloud: true }), "none", "cloud recognition");
assert.equal(heldStartDecision({ ...base, text: "open my calendar and move it.", liveWords: "open my calendar", cloud: true }), "drop", "cloud with a live run drops it");
assert.equal(heldStartDecision({ ...base, text: "stop." }), "none");
assert.equal(heldStartDecision({ ...base, text: "wait, make it two people." }), "none"); // steersTask
assert.equal(heldStartDecision({ ...base, text: "open my calendar.", liveWords: "open my calendar" }), "keep");
assert.equal(heldStartDecision({ ...base, text: "open my calendar and move the 3pm.", liveWords: "open my calendar", starts: 1 }), "drop-and-start");
assert.equal(heldStartDecision({ ...base, text: "open my calendar and move the 3pm.", liveWords: "open my calendar", starts: 2 }), "drop");
assert.equal(heldStartDecision({ ...base, text: "open my calendar and", liveWords: "open my calendar", starts: 1 }), "drop"); // words changed, new ones not ready
assert.ok(HELD_READ_KEYS.has("computer.read") && !HELD_READ_KEYS.has("computer.act") && !HELD_READ_KEYS.has("mcp.composio"));
console.log("headStart checks passed");
