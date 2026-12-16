// Packaged "Hey Chief" check: runs the real wake-word spotter and voice check from a built app's own files.
//
//   node scripts/voice-packaged.check.cjs <app folder with Clowder.exe>        e.g. release/win-unpacked
//   node scripts/voice-packaged.check.cjs --portable <Clowder-x.y.z-x64.exe>   the portable build (unpacks to a temp folder)
//   node scripts/voice-packaged.check.cjs --dev                                 the dev tree (proves the check)
//
// Outer run (plain node): bundles src/host/voice/sherpaEngines.ts (sherpa-onnx-node left external), then starts
// the app's Clowder.exe as Node (ELECTRON_RUN_AS_NODE) on this file with "--inner <resources> <bundle>".
// Inner run: sherpa-onnx-node resolves from <resources>/app.asar/node_modules only, the models come from
// <resources>/voice-models, and owner.wav must wake once and match itself while guest.wav doesn't.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const repo = path.resolve(__dirname, "..");
const fixtures = path.join(repo, "src", "host", "voice", "fixtures");

function inner(resources, bundle) {
  // "@resources": the running app's own (the portable build unpacks itself to a new temp folder each start)
  if (resources === "@resources") resources = process.resourcesPath;
  console.log(`resources: ${resources}`);
  const modules = fs.existsSync(path.join(resources, "app.asar")) ? path.join(resources, "app.asar", "node_modules") : path.join(resources, "node_modules");
  // this file and the bundle live in the repo: without this, the repo's own copy would be found first
  const Module = require("node:module");
  const where = require.resolve("sherpa-onnx-node", { paths: [modules] });
  const resolve = Module._resolveFilename;
  Module._resolveFilename = function (request, ...rest) {
    return request === "sherpa-onnx-node" ? where : resolve.call(this, request, ...rest);
  };
  const inApp = (p) => p.startsWith(modules) || p.startsWith(fs.realpathSync(modules));
  if (!inApp(where)) throw new Error(`sherpa-onnx-node came from ${where}, not the app`);
  const sherpa = require("sherpa-onnx-node");
  const { makeSpotter, makeSpeaker, cosine, VOICE_MATCH, FRAME } = require(bundle);
  const models = path.join(resources, "voice-models");
  for (const f of ["silero_vad.onnx", "LICENSES.md", "kws/tokens.txt", "kws/encoder.int8.onnx", "speaker/campplus.onnx"]) {
    if (!fs.existsSync(path.join(models, f))) throw new Error(`missing voice-models/${f}`);
  }
  const wav = (name) => sherpa.readWave(path.join(fixtures, name + ".wav"), false).samples;

  const spotter = makeSpotter(models, path.join(path.dirname(bundle), "voice-packaged-scratch"));
  const owner = wav("owner");
  let wakes = 0;
  for (let i = 0; i + FRAME <= owner.length; i += FRAME) if (spotter.accept(owner.subarray(i, i + FRAME))) wakes++;
  if (wakes !== 1) throw new Error(`owner.wav woke ${wakes} times, expected 1`);

  const speaker = makeSpeaker(models);
  const half = Math.floor(owner.length / 2);
  const print = speaker.embed(owner.subarray(0, half));
  const own = cosine(speaker.embed(owner.subarray(half)), print);
  const guest = cosine(speaker.embed(wav("guest")), print);
  if (!(own >= VOICE_MATCH && guest < VOICE_MATCH)) throw new Error(`voice check: owner ${own.toFixed(2)}, guest ${guest.toFixed(2)}`);
  console.log(`sherpa-onnx-node from ${path.relative(resources, where)}`);
  console.log(`wake 1, owner ${own.toFixed(2)}, guest ${guest.toFixed(2)} (match at ${VOICE_MATCH})`);
  console.log("packaged voice check: PASS");
}

function outer(arg, portable) {
  const cache = path.join(repo, "node_modules", ".cache");
  const bundle = path.join(cache, "voice-packaged-engines.cjs");
  const entry = path.join(cache, "voice-packaged-entry.ts");
  const src = (p) => JSON.stringify(path.join(repo, p).replace(/\\/g, "/"));
  fs.mkdirSync(cache, { recursive: true });
  fs.writeFileSync(
    entry,
    [
      `export { makeSpotter, makeSpeaker } from ${src("src/host/voice/sherpaEngines")};`,
      `export { cosine, VOICE_MATCH } from ${src("src/lib/voiceCheck")};`,
      `export { FRAME } from ${src("src/host/voice/pipeline")};`,
    ].join("\n"),
  );
  require("esbuild").buildSync({ entryPoints: [entry], bundle: true, platform: "node", format: "cjs", external: ["sherpa-onnx-node"], outfile: bundle, logLevel: "error" });

  let exe, resources;
  if (arg === "--portable") {
    exe = path.resolve(portable ?? "");
    resources = "@resources";
    if (!fs.existsSync(exe)) throw new Error(`no portable build at ${exe}`);
  } else if (arg === "--dev") {
    // stand-in for an app: the repo's node_modules and build/voice-models, run by the dev Electron
    resources = fs.mkdtempSync(path.join(os.tmpdir(), "voice-dev-resources-"));
    fs.symlinkSync(path.join(repo, "node_modules"), path.join(resources, "node_modules"), "junction");
    fs.symlinkSync(path.join(repo, "build", "voice-models"), path.join(resources, "voice-models"), "junction");
    exe = require("electron");
  } else {
    const app = path.resolve(arg);
    exe = path.join(app, "Clowder.exe");
    resources = path.join(app, "resources");
    if (!fs.existsSync(exe)) throw new Error(`no Clowder.exe in ${app}`);
  }
  // the portable's starter exits at once and keeps the app's output: results also come back through a file
  const outFile = path.join(cache, "voice-packaged-result.txt");
  fs.rmSync(outFile, { force: true });
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1", VOICE_CHECK_OUT: outFile };
  const r = spawnSync(exe, [__filename, "--inner", resources, bundle], { env, encoding: "utf8", timeout: 120000 });
  process.stdout.write(r.stdout || "");
  process.stderr.write(r.stderr || "");
  const deadline = Date.now() + 120000;
  while (!fs.existsSync(outFile) && Date.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  const result = fs.existsSync(outFile) ? fs.readFileSync(outFile, "utf8") : "";
  if (!r.stdout && result) process.stdout.write(result);
  if (!/packaged voice check: PASS/.test(result)) {
    console.error(`packaged voice check: FAIL (exit ${r.status}${r.error ? ", " + r.error.message : ""})`);
    process.exit(1);
  }
}

if (process.argv[2] === "--inner") {
  const outFile = process.env.VOICE_CHECK_OUT;
  const said = [];
  const log = console.log;
  console.log = (...a) => {
    said.push(a.join(" "));
    log(...a);
  };
  let code = 0;
  try {
    inner(process.argv[3], process.argv[4]);
  } catch (e) {
    said.push(e && e.stack ? e.stack : String(e));
    console.error(said.at(-1));
    code = 1;
  }
  if (outFile) fs.writeFileSync(outFile, said.join("\n") + "\n");
  process.exit(code);
} else if (process.argv[2]) {
  outer(process.argv[2], process.argv[3]);
} else {
  console.error("usage: node scripts/voice-packaged.check.cjs <app folder> | --dev");
  process.exit(2);
}
