/** Run: esbuild this file (bundle, platform=node) to node_modules/.cache, then node it. */
import assert from "node:assert/strict";
import { hotwordString, toPieces } from "./hotwords";

const vocab = new Set(["▁N", "ot", "ep", "ad", "▁Chief", "▁C", "hief", "▁Hey"]);

assert.equal(toPieces("Notepad", vocab), "▁N ot ep ad");
assert.equal(toPieces("Hey Chief", vocab), "▁Hey ▁Chief", "longest piece first");
assert.equal(toPieces("Café", vocab), null, "a character with no piece");
assert.equal(toPieces("  Hey   Chief ", vocab), "▁Hey ▁Chief", "extra spaces");
assert.equal(toPieces("", vocab), null);

assert.equal(hotwordString(["Notepad", "Notepad", "Café", "Hey Chief"], vocab), "▁N ot ep ad/▁Hey ▁Chief");
assert.equal(hotwordString([], vocab), "");

{
  const many = new Set(Array.from({ length: 400 }, (_, i) => `▁w${i}`));
  const s = hotwordString(Array.from({ length: 400 }, (_, i) => `w${i}`), many);
  assert.equal(s.split("/").length, 300, "capped at 300 phrases");
  assert.ok(s.startsWith("▁w0/"), "the first phrases are kept");
}

console.log("hotwords ok");
