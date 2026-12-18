// Run: npx esbuild src/lib/voicePill.check.ts --bundle --platform=node --outfile=node_modules/.cache/voicePill.cjs && node node_modules/.cache/voicePill.cjs
import assert from "node:assert/strict";
import { pillView } from "./voicePill";

const base = { flash: null, asking: null, speaking: null, collecting: false, replyWindow: false, heard: "", step: null, working: false, quietMs: 0 };
assert.equal(pillView(base), null);
assert.deepEqual(pillView({ ...base, collecting: true, working: true }), { kind: "listening" });
assert.deepEqual(pillView({ ...base, replyWindow: true }), { kind: "yourTurn" });
assert.deepEqual(pillView({ ...base, replyWindow: true, collecting: true }), { kind: "listening" });
assert.deepEqual(pillView({ ...base, working: true, heard: "what's on tomorrow?" }), { kind: "thinking", text: "what's on tomorrow?" });
assert.deepEqual(pillView({ ...base, working: true, heard: "x", step: "Reading a page…" }), { kind: "working", text: "Reading a page…", compact: false });
assert.deepEqual(pillView({ ...base, working: true, heard: "x", step: "Reading a page…", quietMs: 9_999 }), { kind: "working", text: "Reading a page…", compact: false });
assert.deepEqual(pillView({ ...base, working: true, heard: "x", quietMs: 10_000 }), { kind: "working", text: "Working…", compact: true });
assert.deepEqual(pillView({ ...base, speaking: "You have three meetings.", working: true }), { kind: "speaking", text: "You have three meetings." });
assert.deepEqual(pillView({ ...base, asking: "Send this to Sam?", speaking: "Send this to Sam?", collecting: true }), { kind: "asking", text: "Send this to Sam?" });
assert.deepEqual(pillView({ ...base, flash: "stopped", working: true }), { kind: "stopped" });
assert.deepEqual(pillView({ ...base, flash: "missed" }), { kind: "missed" });
// heard is kept after the work ends: it alone shows nothing
assert.equal(pillView({ ...base, heard: "x", step: "Reading a page…", quietMs: 20_000 }), null);
// after a reload nothing is known but that work runs (also: muted mid-task, or the first of two requests done)
assert.deepEqual(pillView({ ...base, working: true }), { kind: "working", text: "Working…", compact: false });
// one line, at most 120 characters
const long = pillView({ ...base, speaking: `first\n  second ${"word ".repeat(60)}` });
assert.ok(long && "text" in long && long.text.length <= 120 && long.text.startsWith("first second word") && long.text.endsWith("…"));
console.log("voicePill checks passed");
