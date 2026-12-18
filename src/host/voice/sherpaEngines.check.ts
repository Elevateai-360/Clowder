/** Run: esbuild this file (bundle, platform=node, --external:sherpa-onnx-node) to node_modules/.cache, then node it from the repo root. The voice check part runs always; the rest needs PARAKEET_DIR. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createEngines, makeSpeaker, makeSpotter } from "./sherpaEngines";
import { cosine, VOICE_MATCH } from "../../lib/voiceCheck";
import { chime } from "../../lib/chime";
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

// "Hey Chief" is heard wherever it falls in the spotter's time slices, once, and sound-alikes never are
{
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const wav = (name: string) => require("sherpa-onnx-node").readWave(path.resolve("src/host/voice/fixtures", name + ".wav"), false).samples as Float32Array;
  const spotter = makeSpotter(path.resolve("build/voice-models"), fs.mkdtempSync(path.join(os.tmpdir(), "voice-spot-")));
  const wakes = (name: string, lead: number) => {
    const said = wav(name);
    const audio = new Float32Array(lead + said.length + SAMPLE_RATE);
    audio.set(said, lead);
    spotter.reset();
    let n = 0;
    for (let i = 0; i + FRAME <= audio.length; i += FRAME) if (spotter.accept(audio.subarray(i, i + FRAME))) n++;
    return n;
  };
  for (const lead of [0, 1600, 3200, 4800, 7000, 9600, 12345, 16000]) {
    for (const name of ["owner", "guest"]) assert.equal(wakes(name, lead), 1, `${name} after ${lead} samples`);
    for (const name of ["near-chef", "near-cheering"]) assert.equal(wakes(name, lead), 0, `${name} after ${lead} samples`);
  }
  console.log("wake word timing checks passed");

  // the chimes, at full level into the mic: no wake
  for (const kind of ["wake", "turn"] as const) {
    const c = chime(kind);
    const audio = new Float32Array(3 * SAMPLE_RATE);
    for (let at = SAMPLE_RATE; at + c.length <= audio.length; at += SAMPLE_RATE / 2) audio.set(c, at);
    spotter.reset();
    for (let i = 0; i + FRAME <= audio.length; i += FRAME) assert.ok(!spotter.accept(audio.subarray(i, i + FRAME)), `${kind} chime woke it`);
  }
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

// the chimes reach the mic too: not speech, and no words lost when one plays over the request
{
  for (const kind of ["wake", "turn"] as const) {
    const c = chime(kind);
    const audio = new Float32Array(3 * SAMPLE_RATE);
    audio.set(c, SAMPLE_RATE);
    engines.vad.reset();
    for (let i = 0; i + FRAME <= audio.length; i += FRAME) assert.deepEqual(engines.vad.accept(audio.subarray(i, i + FRAME)), [], `${kind} chime is not speech`);
  }
  const said = load("owner");
  const before = run(said);
  engines.spotter.reset();
  let woke = 0;
  for (let i = 0; i + FRAME <= said.length && !woke; i += FRAME) if (engines.spotter.accept(said.subarray(i, i + FRAME))) woke = i + FRAME;
  assert.ok(woke > 0);
  const mixed = said.slice();
  chime("wake").forEach((x, i) => (mixed[woke + i]! += x));
  const words = (es: PipelineEvent[]) => norm((es.find((e) => e.kind === "heard") as { text: string }).text);
  assert.equal(words(run(mixed)), words(before));
}

// empty / tiny audio never throws
assert.equal(engines.transcriber.transcribe(new Float32Array(0)), "");
assert.doesNotThrow(() => engines.transcriber.transcribe(new Float32Array(100)));

// a word list (names, with a character the model has no piece for) still decodes the owner's speech
{
  const plain = engines.transcriber.transcribe(load("owner"));
  engines.transcriber.setHotwords!(["Notepad", "Hey Chief", "Chief", "Café ☕"]);
  const listed = engines.transcriber.transcribe(load("owner"));
  assert.ok(listed.length > 0, "text with a word list");
  assert.ok(Math.abs(listed.length - plain.length) < plain.length / 2, "the list leans, it doesn't rewrite");
  engines.transcriber.setHotwords!([]);
  assert.ok(engines.transcriber.transcribe(load("owner")).length > 0, "an empty list goes back to no list");
}

console.log("sherpaEngines.check: all passed");
