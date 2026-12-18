// Plays recordings through the real "Hey Chief" pipeline with different end-of-speech waits, to choose
// PipelineTimes.earlyMs. Record them with scripts/voice-record.cjs.
// Run: node scripts/voice-tune.mjs --dir <folder with .wav files> --models <parakeet folder>
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.resolve(import.meta.dirname, "..");
const WAITS = [null, 700, 900, 1100];
const TAIL_SECONDS = 2.5;

/** The recordings are someone's voice: never inside a repository. */
export function insideGitRepo(dir) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, ".git"))) return true;
    if (path.dirname(d) === d) return false;
  }
}

/**
 * Which lines to record and where (`--set <name>`): no set keeps the original folder and
 * voice-tune-lines.json; a named set gets its own subfolder and voice-tune-lines-<name>.json.
 */
export function recordingSet(argv, base, scriptsDir) {
  const i = argv.indexOf("--set");
  if (i < 0) return { dir: base, linesFile: path.join(scriptsDir, "voice-tune-lines.json") };
  const name = argv[i + 1] ?? "";
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error(`Bad set name ${JSON.stringify(name)}: use lowercase letters, digits and dashes.`);
  return { dir: path.join(base, name), linesFile: path.join(scriptsDir, `voice-tune-lines-${name}.json`) };
}

/** The shortest wait that cuts off no clip the full wait doesn't; null = keep the full wait. */
export function chooseEarly(rows) {
  const cutBy = (earlyMs) => rows.filter((r) => r.earlyMs === earlyMs && r.cut).map((r) => r.name);
  const anyway = new Set(cutBy(null));
  const tried = [...new Set(rows.map((r) => r.earlyMs))].filter((e) => e !== null).sort((a, b) => a - b);
  return tried.find((e) => cutBy(e).every((name) => anyway.has(name))) ?? null;
}

export async function loadPipeline(tag = "") {
  const { build } = await import("esbuild");
  const outfile = path.join(root, "node_modules", ".cache", `voice-tune-pipeline${tag}.cjs`);
  await build({
    stdin: { contents: 'export * from "./src/host/voice/pipeline"; export { createEngines } from "./src/host/voice/sherpaEngines";', resolveDir: root, loader: "ts" },
    bundle: true, platform: "node", format: "cjs", external: ["sherpa-onnx-node"], outfile, logLevel: "warning",
  });
  return createRequire(import.meta.url)(outfile);
}

/** One clip at one wait. Times are audio time, so they leave out how long the speech model takes. */
function play(lib, engines, samples, earlyMs) {
  const { FRAME, SAMPLE_RATE, VAD_SILENCE_MS, DEFAULT_TIMES, Pipeline } = lib;
  engines.vad.reset();
  engines.spotter.reset();
  let ms = 0;
  let lastSpeech = 0;
  const vad = {
    accept(frame) {
      const segments = engines.vad.accept(frame);
      if (segments.length) lastSpeech = ms - VAD_SILENCE_MS; // a segment arrives this long after its speech ended
      return segments;
    },
    speaking: () => engines.vad.speaking(),
    reset: () => engines.vad.reset(),
  };
  const pipeline = new Pipeline({ spotter: engines.spotter, vad, transcriber: engines.transcriber }, () => ms, { ...DEFAULT_TIMES, earlyMs });
  let woke = false;
  let heard = null;
  const audio = new Float32Array(samples.length + SAMPLE_RATE * TAIL_SECONDS);
  audio.set(samples);
  for (let i = 0; i + FRAME <= audio.length; i += FRAME) {
    ms += (FRAME / SAMPLE_RATE) * 1000;
    for (const e of pipeline.push(audio.slice(i, i + FRAME))) {
      if (e.kind === "wake") woke = true;
      if (e.kind === "heard") heard ??= { text: e.text, at: ms, wakeConfirmed: e.wakeConfirmed };
    }
  }
  return { woke, text: heard?.text ?? "", wait: heard ? heard.at - lastSpeech : null, cut: !!heard && heard.at < lastSpeech, phrase: !!heard?.wakeConfirmed };
}

async function main() {
  const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
  const dir = arg("--dir");
  const models = arg("--models");
  if (!dir || !models) throw new Error("Usage: node scripts/voice-tune.mjs --dir <recordings> --models <parakeet folder>");
  if (insideGitRepo(dir)) throw new Error("That folder is inside a git repository. Keep recordings outside it.");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".wav")).sort();
  if (!files.length) throw new Error(`No .wav files in ${dir}`);

  const lib = await loadPipeline();
  const sherpa = createRequire(import.meta.url)("sherpa-onnx-node");
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "voice-tune-"));
  const engines = lib.createEngines({ bundled: path.join(root, "build", "voice-models"), parakeet: models }, scratch);
  const rows = [];
  for (const name of files) {
    const { samples, sampleRate } = sherpa.readWave(path.join(dir, name), false);
    if (sampleRate !== lib.SAMPLE_RATE) throw new Error(`${name} is ${sampleRate} Hz, not ${lib.SAMPLE_RATE}`);
    for (const earlyMs of WAITS) {
      const r = { name, earlyMs, ...play(lib, engines, samples, earlyMs) };
      rows.push(r);
      console.log([name, String(earlyMs ?? "full").padStart(4), r.wait === null ? "    -" : `${String(r.wait).padStart(5)} ms`, r.cut ? "CUT OFF" : "ok", !r.woke ? "NOT WOKEN" : r.phrase ? "phrase" : "NO PHRASE", r.text].join("  "));
    }
  }
  fs.rmSync(scratch, { recursive: true, force: true });

  console.log("\nwait   cut off  average wait");
  for (const earlyMs of WAITS) {
    const mine = rows.filter((r) => r.earlyMs === earlyMs);
    const waits = mine.filter((r) => r.wait !== null && !r.cut).map((r) => r.wait);
    console.log(`${String(earlyMs ?? "full").padStart(4)}   ${String(mine.filter((r) => r.cut).length).padStart(7)}  ${waits.length ? Math.round(waits.reduce((a, b) => a + b, 0) / waits.length) : "-"} ms`);
  }
  const full = rows.filter((r) => r.earlyMs === null);
  console.log(`\nwoken: ${full.filter((r) => r.woke).length} of ${full.length}; wake phrase in the text: ${full.filter((r) => r.phrase).length} of ${full.length}`);
  console.log(`earlyMs to use: ${chooseEarly(rows)}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
