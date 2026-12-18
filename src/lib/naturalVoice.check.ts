// Run: bash .superpowers/all.sh naturalVoice
import assert from "node:assert/strict";
import { NATURAL_VOICES, DEFAULT_NATURAL, NATURAL_MB, naturalSid, naturalLabel, speechPieces, chiefSwitch, chiefRestore, chiefUsesNatural } from "./naturalVoice";

// voice values
assert.equal(NATURAL_VOICES, 10);
assert.equal(DEFAULT_NATURAL, "natural:4");
assert.equal(naturalSid("natural:1"), 0);
assert.equal(naturalSid("natural:4"), 3);
assert.equal(naturalSid("natural:10"), 9);
for (const v of ["natural:0", "natural:11", "natural:x", "natural:", "Microsoft Zira", "", undefined]) {
  assert.equal(naturalSid(v), null, `${v} is not a natural voice`);
}
assert.equal(naturalLabel(4), "Natural voice 4");

// long text: no piece over 200, none empty, same words in order
{
  const text = "word ".repeat(900);
  const pieces = speechPieces(text);
  assert.ok(pieces.length >= 23, "split into many pieces");
  for (const p of pieces) {
    assert.ok(p.length <= 200, `piece of ${p.length} chars`);
    assert.ok(p.trim().length > 0, "no empty piece");
  }
  assert.equal(pieces.join(" ").split(/\s+/).filter(Boolean).length, 900);
}

// sentence ends first
assert.deepEqual(speechPieces("Done. Calculator is open."), ["Done.", "Calculator is open."]);

// a long sentence splits at a comma near the middle
{
  const a = "alpha ".repeat(25).trim(); // 149 chars
  const b = "beta ".repeat(30).trim(); // 149 chars
  const pieces = speechPieces(`${a}, ${b}.`);
  assert.deepEqual(pieces, [`${a},`, `${b}.`]);
}
// with no comma, at a space
{
  const s = "gamma ".repeat(50).trim() + "."; // 300 chars
  const pieces = speechPieces(s);
  assert.equal(pieces.length, 2);
  for (const p of pieces) assert.ok(p.length <= 200 && !p.startsWith(" ") && !p.endsWith(" "));
  assert.equal(pieces.join(" "), s);
}
// one word longer than 200 is cut at 200
{
  const w = "x".repeat(250);
  const pieces = speechPieces(w);
  assert.deepEqual(pieces.map((p) => p.length), [200, 50]);
}

// a short first piece, so speaking starts soon: a long opening sentence is cut early (at a comma, else a space)
{
  const a = "Here is what I found in your inbox this morning";
  const b = "three invoices from Acme and a note from Sam about the launch plan for next week.";
  const pieces = speechPieces(`${a}, ${b}`, 200, 80);
  assert.equal(pieces[0], `${a},`);
  assert.ok(pieces[0].length <= 80);
  assert.equal(pieces.join(" "), `${a}, ${b}`);
  const noComma = speechPieces("word ".repeat(40).trim() + ".", 200, 80);
  assert.ok(noComma[0].length <= 80 && noComma.slice(1).every((p) => p.length <= 200));
  assert.deepEqual(speechPieces("Done. Calculator is open.", 200, 80), ["Done.", "Calculator is open."], "short sentences unchanged");
}

// abbreviations and numbers don't split
assert.deepEqual(speechPieces("Your meeting moved to 10 a.m. today."), ["Your meeting moved to 10 a.m. today."]);
assert.deepEqual(speechPieces("It costs $1.50."), ["It costs $1.50."]);

// nothing to say
assert.equal(speechPieces("").length, 0);
assert.equal(speechPieces("   ").length, 0);

// the Chief switches to Natural voice 4 the first time the download is ready, remembering its voice
assert.equal(NATURAL_MB, 145);
assert.deepEqual(chiefSwitch({ status: { state: "ready" }, chief: { voice: "Microsoft Zira" }, switched: false }), { voice: "natural:4", voiceBefore: "Microsoft Zira" });
assert.deepEqual(chiefSwitch({ status: { state: "ready" }, chief: {}, switched: false }), { voice: "natural:4", voiceBefore: "" });
assert.deepEqual(chiefSwitch({ status: { state: "ready" }, chief: { voice: "natural:7", voiceBefore: "Microsoft David" }, switched: false }), { voice: "natural:4", voiceBefore: "Microsoft David" }, "an earlier remembered voice is kept");
assert.equal(chiefSwitch({ status: { state: "ready" }, chief: { voice: "x" }, switched: true }), null, "once");
assert.equal(chiefSwitch({ status: { state: "ready" }, chief: undefined, switched: false }), null, "no visible Chief");
assert.equal(chiefSwitch({ status: { state: "downloading", fraction: 0.5 }, chief: { voice: "x" }, switched: false }), null);
// Remove gives the Chief its voice back
assert.deepEqual(chiefRestore({ voice: "natural:7", voiceBefore: "Microsoft Zira" }), { voice: "Microsoft Zira", voiceBefore: undefined });
assert.deepEqual(chiefRestore({ voice: "natural:4", voiceBefore: "" }), { voice: "", voiceBefore: undefined });
assert.equal(chiefRestore({ voice: "Microsoft Zira" }), null, "not on a natural voice");
assert.equal(chiefRestore(undefined), null);

// warm the speech maker on "Hey Chief" only when the Chief speaks with a natural voice
assert.equal(chiefUsesNatural([{ chief: true, voice: "natural:4" }]), true);
assert.equal(chiefUsesNatural([{ chief: true, voice: "Microsoft Zira" }, { voice: "natural:2" }]), false, "another agent's voice doesn't count");
assert.equal(chiefUsesNatural([{ chief: true, hidden: true, voice: "natural:4" }]), false, "a hidden Chief doesn't count");
assert.equal(chiefUsesNatural(undefined), false);

console.log("naturalVoice: ok");
