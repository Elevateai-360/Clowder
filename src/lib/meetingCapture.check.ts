import assert from "node:assert/strict";
import { captureTracks } from "./meetingCapture";

assert.deepEqual(captureTracks(true, true), [
  { source: "microphone", track: "you", bitsPerSecond: 48_000 },
  { source: "computer", track: "others", bitsPerSecond: 48_000 },
], "both inputs record as separate tracks, at a bitrate that keeps two hours under 128 MB");
assert.deepEqual(captureTracks(false, true), [{ source: "microphone", track: "you", bitsPerSecond: 64_000 }]);
assert.deepEqual(captureTracks(true, false), [{ source: "computer", track: "others", bitsPerSecond: 64_000 }]);
assert.deepEqual(captureTracks(false, false), []);
// 2 tracks × 2 h × 48 kbps, in bytes, stays inside the store's 128 MB budget.
assert.ok(2 * 7200 * 48_000 / 8 < 128 * 1024 * 1024);
console.log("meeting capture check passed");
