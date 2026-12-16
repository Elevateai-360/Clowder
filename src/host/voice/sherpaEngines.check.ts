/** Run: esbuild this file (bundle, platform=node, --external:sherpa-onnx-node) to node_modules/.cache, then node it from the repo root. The voice check part runs always; the rest needs PARAKEET_DIR. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createEngines, makeSpeaker } from "./sherpaEngines";
import { cosine, VOICE_MATCH } from "../../lib/voiceCheck";
import { FRAME, Pipeline, SAMPLE_RATE, type PipelineEvent } from "./pipeline";

// voice check: a voiceprint from the owner's speech accepts the owner and rejects the guest
{
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const wav = (name: string) => require("sherpa-onnx-node").readWave(path.resolve("src/host/voice/fixtures", name + ".wav"), false).samples as Float32Array;
  const speaker = makeSpeaker(path.resolve("build/voice-models"));
  const owner = wav("owner");
  const half = Math.floor(owner.length / 2);
  const print = speaker.embed(owner.subarray(0, half));
  const norm = Math.hypot(...Array.from(print));
  assert.ok(Math.abs(norm - 1) < 1e-3, "voiceprint is L2-normalised");
  const own = cosine(speaker.embed(owner.subarray(half)), print);
  const guest = cosine(speaker.embed(wav("guest")), print);
  console.log(`voice check: owner ${own.toFixed(2)}, guest ${guest.toFixed(2)} (match at ${VOICE_MATCH})`);
  assert.ok(own >= VOICE_MATCH, "owner matches");
  assert.ok(guest < VOICE_MATCH, "guest doesn't");
}

const parakeet = process.env.PARAKEET_DIR;
if (!parakeet) {
  console.log("skipped: set PARAKEET_DIR");
  process.exit(0);
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
const sherpa = require("sherpa-onnx-node");
const fixtures = path.resolve("src/host/voice/fixtures");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "voice-check-"));
const engines = createEngines({ bundled: path.resolve("build/voice-models"), parakeet }, scratch);

function load(name: string): Float32Array {
  return sherpa.readWave(path.join(fixtures, name + ".wav"), false).samples as Float32Array;
}

function run(samples: Float32Array): PipelineEvent[] {
  engines.spotter.reset();
  engines.vad.reset();
  let clock = 1_000_000;
  const p = new Pipeline(engines, () => clock);
  const all = new Float32Array(samples.length + Math.round(2.5 * SAMPLE_RATE));
  all.set(samples);
  const events: PipelineEvent[] = [];
  for (let i = 0; i + FRAME <= all.length; i += FRAME) {
    clock += 100;
    events.push(...p.push(all.subarray(i, i + FRAME)));
  }
  return events;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();

for (const name of ["owner", "guest"]) {
  const heard = run(load(name)).filter((e) => e.kind === "heard");
  assert.equal(heard.length, 1, `${name}: one heard`);
  const text = norm((heard[0] as { text: string }).text);
  assert.ok(text.includes("draft an email to hr asking for my last three"), `${name}: ${text}`);
}

for (const name of ["near-chef", "near-cheering"]) {
  const wakes = run(load(name)).filter((e) => e.kind === "wake");
  assert.equal(wakes.length, 0, `${name}: no wake`);
}

{
  const s = load("owner");
  const at = Math.round(1.2 * SAMPLE_RATE);
  const gap = Math.round(1.0 * SAMPLE_RATE);
  const spliced = new Float32Array(s.length + gap);
  spliced.set(s.subarray(0, at), 0);
  spliced.set(s.subarray(at), at + gap);
  const heard = run(spliced).filter((e) => e.kind === "heard");
  assert.equal(heard.length, 1, "spliced: one heard");
  const text = norm((heard[0] as { text: string }).text);
  assert.ok(text.includes("asking for my last three"), `spliced: ${text}`);
}

// empty / tiny audio never throws
assert.equal(engines.transcriber.transcribe(new Float32Array(0)), "");
assert.doesNotThrow(() => engines.transcriber.transcribe(new Float32Array(100)));

console.log("sherpaEngines.check: all passed");
