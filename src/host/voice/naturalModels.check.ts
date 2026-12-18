// Run: bash .superpowers/all.sh naturalModels
import assert from "node:assert/strict";
import path from "node:path";
import { SUPERTONIC_FILES, SUPERTONIC_BYTES, supertonicDir } from "./naturalModels";
import { NATURAL_MB } from "../../lib/naturalVoice";

const NAMES = [
  "duration_predictor.int8.onnx",
  "text_encoder.int8.onnx",
  "vector_estimator.int8.onnx",
  "vocoder.int8.onnx",
  "tts.json",
  "unicode_indexer.bin",
  "voice.bin",
  "LICENSE",
  "MODEL_LICENSE",
  "README.md",
];
const BASE = "https://github.com/Barry-Anil/clowder-models/releases/download/supertonic-3-int8/";

assert.deepEqual(SUPERTONIC_FILES.map((f) => f.name).sort(), [...NAMES].sort(), "the model files plus both licences");
for (const f of SUPERTONIC_FILES) {
  assert.ok(f.url.startsWith(BASE), `${f.name} comes from the clowder-models release`);
  assert.ok(f.url.endsWith("/" + f.name), `${f.name} url ends with its name`);
  assert.ok(f.size > 0, `${f.name} has a size`);
  assert.match(f.sha256, /^[0-9a-f]{64}$/, `${f.name} has a sha256`);
}
assert.equal(SUPERTONIC_BYTES, SUPERTONIC_FILES.reduce((n, f) => n + f.size, 0));
assert.ok(supertonicDir("C:/u").endsWith(path.join("voice-models", "supertonic-3-int8")));

assert.equal(NATURAL_MB, Math.round(SUPERTONIC_BYTES / 1e6), "the size shown in Settings matches the files");

console.log("naturalModels: ok");
