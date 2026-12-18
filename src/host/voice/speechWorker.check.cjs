// Run under Electron (all.sh does): the built electron/speech-worker.cjs in a real utility process, with the
// downloaded Supertonic files. Plain-node checks can't see Electron-only limits (it refuses external buffers).
// Skips when the model isn't downloaded.
const { app, utilityProcess } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..", "..", "..");
const out = process.env.TK_OUT;
let done = false;
function finish(msg) {
  if (done) return;
  done = true;
  if (out) fs.writeFileSync(out, msg);
  console.log(msg);
  app.exit(msg.startsWith("FAIL") ? 1 : 0);
}

const candidates = [
  process.env.SUPERTONIC_DIR,
  process.env.APPDATA && path.join(process.env.APPDATA, "Clowder", "voice-models", "supertonic-3-int8"),
  process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "clowder-tts-trial", "pinned-supertonic"),
].filter((d) => d && fs.existsSync(path.join(d, "vocoder.int8.onnx")));

app.whenReady().then(() => {
  if (!candidates.length) return finish("ok: skipped: model not downloaded");
  const seen = [];
  const timer = setTimeout(() => finish("FAIL: timeout; seen " + JSON.stringify(seen)), 60000);
  const child = utilityProcess.fork(path.join(root, "electron", "speech-worker.cjs"));
  child.on("exit", (code) => finish(`FAIL: worker exited ${code}; seen ${JSON.stringify(seen)}`));
  child.on("message", (m) => {
    seen.push(m.type);
    if (m.type === "error") return finish("FAIL: worker error " + m.message);
    if (m.type === "ready") child.postMessage({ type: "say", id: 7, text: "Done. Calculator is open.", sid: 3 });
    if (m.type === "failed") return finish("FAIL: piece failed: " + m.message);
    if (m.type === "audio") {
      clearTimeout(timer);
      const seconds = m.samples.length / m.sampleRate;
      if (m.id !== 7 || !(m.samples instanceof Float32Array) || m.sampleRate !== 44100 || seconds < 1 || seconds > 4) {
        return finish(`FAIL: bad audio id=${m.id} rate=${m.sampleRate} seconds=${seconds}`);
      }
      child.kill();
      finish(`ok: ${seconds.toFixed(2)} s of speech in a utility process`);
    }
  });
  child.postMessage({ type: "init", dir: candidates[0] });
});
