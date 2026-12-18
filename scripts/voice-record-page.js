// The recording window of scripts/voice-record.cjs.
const { ipcRenderer } = require("electron");
const $ = (id) => document.getElementById(id);

let lines = [];
let at = 0;
let saved = new Set();
let frames = null; // an array while recording
const name = () => String(at + 1).padStart(2, "0");

function show(hint) {
  const done = at >= lines.length;
  $("count").textContent = done ? "" : `${at + 1} of ${lines.length}`;
  $("say").textContent = done ? "All done. You can close this window." : lines[at].say;
  $("hint").textContent = hint ?? (done ? "" : lines[at].pause ? "Pause for about a second at each …" : "Say it the way you normally would.");
  $("record").hidden = $("next").hidden = done;
  $("record").textContent = frames ? "Stop" : saved.has(name()) ? "Redo" : "Record";
  $("record").classList.toggle("on", !!frames);
  $("next").disabled = !!frames || !saved.has(name());
}

$("record").onclick = async () => {
  if (!frames) {
    frames = [];
    return show("Recording. Press Stop when you have finished.");
  }
  const mine = frames;
  frames = null;
  // under half a second is a mis-click
  if (mine.length < 5) return show("That was too short. Try again.");
  const all = new Float32Array(mine.length * mine[0].length);
  mine.forEach((f, i) => all.set(f, i * f.length));
  if (all.every((x) => x === 0)) return show("Nothing came from the microphone. Check that it isn't muted.");
  await ipcRenderer.invoke("save", name(), all);
  saved.add(name());
  show("Saved.");
};
$("next").onclick = () => { at++; show(); };

(async () => {
  const start = await ipcRenderer.invoke("start");
  lines = start.lines;
  saved = new Set(start.saved);
  while (at < lines.length && saved.has(name())) at++;
  $("where").textContent = `Recordings are saved only on this PC, in ${start.dir}. They are used to set the waiting time and then deleted.`;
  $("record").disabled = true;
  show("Opening the microphone…");
  try {
    // the same microphone settings as Clowder's own listening (electron/voice-capture.js)
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: false, autoGainControl: true } });
    const ctx = new AudioContext({ sampleRate: 16000 });
    await ctx.audioWorklet.addModule("../electron/voice-worklet.js");
    const node = new AudioWorkletNode(ctx, "voice-frames", { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1, channelCountMode: "explicit" });
    node.port.onmessage = (e) => frames?.push(e.data);
    ctx.createMediaStreamSource(stream).connect(node);
    if (ctx.state !== "running") await ctx.resume();
    $("record").disabled = false;
    show();
  } catch (e) {
    $("hint").textContent = `The microphone couldn't be opened: ${e.message}`;
  }
})();
