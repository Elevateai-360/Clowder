// Run: node scripts/voice-tune.check.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { chooseEarly, insideGitRepo, recordingSet } from "./voice-tune.mjs";

const clip = (earlyMs, name, cut) => ({ earlyMs, name, cut });
const run = (cuts) => [null, 700, 900, 1100].flatMap((e) => ["01", "02"].map((n) => clip(e, n, (cuts[String(e)] ?? []).includes(n))));
assert.equal(chooseEarly(run({})), 700);
assert.equal(chooseEarly(run({ 700: ["02"] })), 900);
assert.equal(chooseEarly(run({ 700: ["01"], 900: ["01"], 1100: ["02"] })), null);
assert.equal(chooseEarly(run({ null: ["02"], 700: ["02"] })), 700); // the 1.5 s wait cuts that one off too
assert.equal(chooseEarly([]), null); // nothing recorded proves nothing
assert.equal(insideGitRepo(import.meta.dirname), true);
// the drive or filesystem root: outside any repo on every OS ("C:/" is a relative path on Linux and macOS)
assert.equal(insideGitRepo(path.parse(import.meta.dirname).root), false);
// recording sets: the default keeps today's folder and lines; a named set gets its own of both
{
  const base = path.join("C:/rec", "clowder-voice-tuning");
  const scripts = path.join("C:/src", "scripts");
  assert.deepEqual(recordingSet(["electron", "voice-record.cjs"], base, scripts), { dir: base, linesFile: path.join(scripts, "voice-tune-lines.json") }, "no set: unchanged, the 20 kept recordings stay put");
  assert.deepEqual(recordingSet(["electron", "voice-record.cjs", "--set", "apps"], base, scripts), { dir: path.join(base, "apps"), linesFile: path.join(scripts, "voice-tune-lines-apps.json") }, "apps: own folder, own lines");
  for (const bad of ["..", "../x", "Apps", "a b", ""]) assert.throws(() => recordingSet(["x", "--set", bad], base, scripts), /set name/, `refused: ${JSON.stringify(bad)}`);
  assert.throws(() => recordingSet(["x", "--set"], base, scripts), /set name/, "--set with no name");
}
console.log("voice-tune checks passed");
