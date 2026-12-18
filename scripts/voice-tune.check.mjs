// Run: node scripts/voice-tune.check.mjs
import assert from "node:assert/strict";
import { chooseEarly, insideGitRepo } from "./voice-tune.mjs";

const clip = (earlyMs, name, cut) => ({ earlyMs, name, cut });
const run = (cuts) => [null, 700, 900, 1100].flatMap((e) => ["01", "02"].map((n) => clip(e, n, (cuts[String(e)] ?? []).includes(n))));
assert.equal(chooseEarly(run({})), 700);
assert.equal(chooseEarly(run({ 700: ["02"] })), 900);
assert.equal(chooseEarly(run({ 700: ["01"], 900: ["01"], 1100: ["02"] })), null);
assert.equal(chooseEarly(run({ null: ["02"], 700: ["02"] })), 700); // the 1.5 s wait cuts that one off too
assert.equal(chooseEarly([]), null); // nothing recorded proves nothing
assert.equal(insideGitRepo(import.meta.dirname), true);
assert.equal(insideGitRepo("C:/"), false);
console.log("voice-tune checks passed");
