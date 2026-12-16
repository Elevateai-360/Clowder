// Run from Git Bash (see Task 4): env -u ELECTRON_RUN_AS_NODE PARAKEET_DIR=... TK_OUT=<abs path> electron.exe --no-sandbox src/host/voice/worker.check.cjs
const { app, utilityProcess, MessageChannelMain } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const root = path.resolve(__dirname, "..", "..", "..");
const out = process.env.TK_OUT;
let done = false;
function finish(msg) {
  if (done) return;
  done = true;
  if (out) fs.writeFileSync(out, msg);
  console.log(msg);
  app.quit();
}

app.whenReady().then(() => {
  const parakeet = process.env.PARAKEET_DIR;
  if (!parakeet) return finish("FAIL: set PARAKEET_DIR");
  const seen = [];
  const timer = setTimeout(() => finish("FAIL: timeout; seen " + JSON.stringify(seen)), 60000);
  try {
    const sherpa = require("sherpa-onnx-node");
    const samples = sherpa.readWave(path.join(__dirname, "fixtures", "owner.wav"), false).samples;
    const all = new Float32Array(samples.length + 16000 * 2.5);
    all.set(samples);
    const child = utilityProcess.fork(path.join(root, "electron", "voice-worker.cjs"));
    const { port1, port2 } = new MessageChannelMain();

    child.on("exit", (code) => finish(`FAIL: worker exited ${code}; seen ${JSON.stringify(seen)}`));
    child.on("message", (m) => {
      seen.push(m.type);
      if (m.type === "error") {
        // exactly one format error, for the deliberately bad frame sent first
        const formatErrors = seen.filter((x) => x === "error").length;
        if (m.message === "Audio frames arrived in an unexpected format." && formatErrors === 1) return;
        return finish("FAIL: worker error " + m.message);
      }
      if (m.type === "ready") {
        port1.postMessage(new Float32Array(10)); // wrong size: dropped, reported once
        port1.postMessage(new Float32Array(10)); // second bad frame: dropped silently
        // the pipeline's silence timers use the wall clock, so feed in real time (100 ms per frame)
        let i = 0;
        const feed = setInterval(() => {
          if (i + 1600 > all.length) return clearInterval(feed);
          port1.postMessage(all.slice(i, i + 1600));
          i += 1600;
        }, 100);
      }
      if (m.type === "heard") {
        clearTimeout(timer);
        const t = m.text.toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ");
        const at = (x) => seen.indexOf(x);
        const order =
          at("ready") === 0 &&
          at("error") > 0 &&
          seen.filter((x) => x === "error").length === 1 &&
          seen.filter((x) => x === "audio").length === 1 &&
          at("audio") > at("ready") &&
          at("wake") > at("audio") &&
          at("wake") < at("heard");
        finish(order && t.includes("draft an email") ? "PASS" : `FAIL: ${JSON.stringify(seen)} ${m.text}`);
        child.kill();
      }
    });
    port1.start();
    child.postMessage(
      { type: "init", dirs: { bundled: path.join(root, "build", "voice-models"), parakeet }, scratch: fs.mkdtempSync(path.join(os.tmpdir(), "voice-worker-")) },
      [port2],
    );
  } catch (e) {
    finish("FAIL: " + (e && e.stack ? e.stack : e));
  }
});
