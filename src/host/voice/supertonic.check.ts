// Run: bash .superpowers/all.sh supertonic   (real model; skips when it isn't downloaded)
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { modelsReady } from "./models";
import { SUPERTONIC_FILES } from "./naturalModels";
import { SpeechQueue, type FromSpeech } from "./speechQueue";
import { createSupertonic } from "./supertonic";

const candidates = [
  process.env.SUPERTONIC_DIR,
  process.env.APPDATA && path.join(process.env.APPDATA, "Clowder", "voice-models", "supertonic-3-int8"),
  process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "clowder-tts-trial", "pinned-supertonic"),
].filter((d): d is string => !!d && fs.existsSync(d) && modelsReady(d, SUPERTONIC_FILES));

if (!candidates.length) {
  console.log("supertonic: skipped: model not downloaded");
} else {
  const got: FromSpeech[] = [];
  const q = new SpeechQueue(createSupertonic(candidates[0]), (m) => got.push(m));
  q.add(1, "Done. Calculator is open.", 3);
  const wait = setInterval(() => {
    if (!got.length) return;
    clearInterval(wait);
    const m = got[0];
    assert.equal(m.type, "audio");
    if (m.type !== "audio") return;
    assert.equal(m.sampleRate, 44100);
    const seconds = m.samples.length / m.sampleRate;
    assert.ok(seconds >= 1 && seconds <= 4, `${seconds.toFixed(2)} s of speech`);
    console.log(`supertonic: ok (${seconds.toFixed(2)} s)`);
  }, 20);
}
