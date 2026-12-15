import assert from "node:assert/strict";
import { captureTracks, finishClips } from "./meetingCapture";

assert.deepEqual(captureTracks(true, true), [
  { source: "microphone", track: "you", bitsPerSecond: 48_000 },
  { source: "computer", track: "others", bitsPerSecond: 48_000 },
], "both inputs record as separate tracks, at a bitrate that keeps two hours under 128 MB");
assert.deepEqual(captureTracks(false, true), [{ source: "microphone", track: "you", bitsPerSecond: 64_000 }]);
assert.deepEqual(captureTracks(true, false), [{ source: "computer", track: "others", bitsPerSecond: 64_000 }]);
assert.deepEqual(captureTracks(false, false), []);
// 2 tracks × 2 h × 48 kbps, in bytes, stays inside the store's 128 MB budget.
assert.ok(2 * 7200 * 48_000 / 8 < 128 * 1024 * 1024);

// Stopping: every clip is ended; one that never finishes is abandoned (keeping its audio) instead of blocking the saves.
const fake = (finishes: boolean) => {
  const log: string[] = []; let resolve!: () => void;
  const done = new Promise<void>((r) => { resolve = r; });
  return { log, done, end: () => { log.push("end"); if (finishes) resolve(); }, abandon: () => { log.push("abandon"); resolve(); } };
};
const ok = fake(true), stuck = fake(false);
assert.equal(await finishClips([ok, stuck], 20), true, "a stuck clip times out");
assert.deepEqual(stuck.log, ["end", "abandon"], "the stuck clip is abandoned so its save can run");
assert.deepEqual(ok.log, ["end", "abandon"], "abandon is harmless on a finished clip");
const a = fake(true), b = fake(true);
assert.equal(await finishClips([a, b], 1000), false);
assert.deepEqual([a.log, b.log], [["end"], ["end"]], "no abandon when every clip finishes");
assert.equal(await finishClips([], 10), false);
console.log("meeting capture check passed");
