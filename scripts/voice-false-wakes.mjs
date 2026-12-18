// Counts how often speech that isn't meant for the Chief wakes it. Plays 16 kHz .wav files through the real
// "Hey Chief" pipeline as one long stream, the way a TV or people talking in the room would sound.
// Run: node scripts/voice-false-wakes.mjs --dir <folder with .wav files> --models <parakeet folder> [--shard 1/4] [--gap 3]
// --gap: seconds of silence between files (for clips; leave it out for long recordings)
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadPipeline } from "./voice-tune.mjs";

const root = path.resolve(import.meta.dirname, "..");

/**
 * acts: the wake phrase was in the words too, so Relaxed would start on it;
 * asks: it wasn't, so it's repeated back first; nothing: no words followed.
 */
export function summarize(wakes, seconds) {
  const n = (end) => wakes.filter((w) => w.end === end).length;
  return { hours: seconds / 3600, wakes: wakes.length, perHour: seconds ? wakes.length / (seconds / 3600) : 0, acts: n("acts"), asks: n("asks"), nothing: n("nothing") };
}

async function main() {
  const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
  const dir = arg("--dir");
  const models = arg("--models");
  if (!dir || !models) throw new Error("Usage: node scripts/voice-false-wakes.mjs --dir <wav folder> --models <parakeet folder> [--shard 1/4]");
  const [shard, shards] = (arg("--shard") ?? "1/1").split("/").map(Number);
  const gap = Number(arg("--gap") ?? 0);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".wav")).sort().filter((_, i) => i % shards === shard - 1);
  if (!files.length) throw new Error(`No .wav files in ${dir}`);

  const lib = await loadPipeline(`-false-wakes-${shard}`);
  const sherpa = createRequire(import.meta.url)("sherpa-onnx-node");
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "voice-false-wakes-"));
  const engines = lib.createEngines({ bundled: path.join(root, "build", "voice-models"), parakeet: models }, scratch);
  let ms = 0;
  const pipeline = new lib.Pipeline(engines, () => ms);
  const wakes = [];
  let open = null;
  const feed = (frame, file, at) => {
    ms += (lib.FRAME / lib.SAMPLE_RATE) * 1000;
    for (const e of pipeline.push(frame)) {
      if (e.kind === "wake") wakes.push((open = { file, at: Math.round(at * 10) / 10, end: "nothing", text: "" }));
      else if (open) {
        if (e.kind === "heard") Object.assign(open, { end: e.wakeConfirmed ? "acts" : "asks", text: e.text });
        else open.text = e.heard ?? "";
        console.log(`${open.file}  ${open.at} s  ${open.end}  ${open.text.slice(0, 120)}`);
        open = null;
      }
    }
  };
  for (const file of files) {
    const { samples, sampleRate } = sherpa.readWave(path.join(dir, file), false);
    if (sampleRate !== lib.SAMPLE_RATE) throw new Error(`${file} is ${sampleRate} Hz, not ${lib.SAMPLE_RATE}`);
    for (let i = 0; i + lib.FRAME <= samples.length; i += lib.FRAME) feed(samples.slice(i, i + lib.FRAME), file, i / lib.SAMPLE_RATE);
    for (let i = 0; i < (gap * lib.SAMPLE_RATE) / lib.FRAME; i++) feed(new Float32Array(lib.FRAME), file, samples.length / lib.SAMPLE_RATE);
  }
  const played = ms / 1000;
  for (let i = 0; open && i < 300; i++) feed(new Float32Array(lib.FRAME), "", 0); // let the last one finish
  fs.rmSync(scratch, { recursive: true, force: true });
  console.log("SUMMARY " + JSON.stringify(summarize(wakes, played)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
