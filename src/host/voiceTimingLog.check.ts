// Run: npx esbuild src/host/voiceTimingLog.check.ts --bundle --platform=node --outfile=node_modules/.cache/voiceTimingLog.cjs && node node_modules/.cache/voiceTimingLog.cjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { VoiceTiming } from "../lib/voiceTiming";
import { appendTiming, lastFirstWord } from "./voiceTimingLog";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-timing-"));
const file = path.join(dir, "sub", "voice-timing.jsonl");
const lines = () => fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
const t: VoiceTiming = { at: 0, mode: "relaxed", model: "m", stage: "act", textMs: 1000 };

assert.equal(lastFirstWord(file), undefined); // no file yet
for (let i = 0; i < 505; i++) appendTiming(file, { ...t, at: i, ...(i === 503 ? { firstWordMs: 2400 } : {}) });
assert.equal(lines().length, 500);
assert.equal(JSON.parse(lines()[0]!).at, 5); // the oldest go first
assert.equal(lastFirstWord(file), 2400); // the latest request that was answered aloud

fs.appendFileSync(file, "broken\n");
appendTiming(file, { ...t, at: 999 });
assert.equal(JSON.parse(lines().at(-1)!).at, 999);

// a folder that can't be written doesn't throw
appendTiming(path.join(file, "nope", "x.jsonl"), t);

fs.rmSync(dir, { recursive: true, force: true });
console.log("voiceTimingLog checks passed");
