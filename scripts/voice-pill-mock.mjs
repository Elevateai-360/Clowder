// Writes one page with every state of the voice pill, to look at before changing it.
// Run: node scripts/voice-pill-mock.mjs [out.html]
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const out = path.resolve(process.argv[2] ?? path.join(root, "node_modules", ".cache", "voice-pill-mock.html"));
const bundled = await build({ entryPoints: [path.join(root, "src/host/voicePillHtml.ts")], bundle: true, format: "esm", write: false });
const { PILL_HTML } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);

const LONG = "You have three meetings tomorrow, the first with the design team at nine, then Priya at noon and the launch review at four";
const STATES = [
  ["Heard “Hey Chief”", { kind: "listening" }],
  ["Thinking: what it heard", { kind: "thinking", text: "What's on my calendar tomorrow?" }],
  ["Working: the current step", { kind: "working", text: "Using Google Calendar…", compact: false }],
  ["Working for over 10 seconds", { kind: "working", text: "Using Google Calendar…", compact: true }],
  ["Speaking", { kind: "speaking", text: "You have three meetings tomorrow." }],
  ["Waiting for an answer", { kind: "asking", text: "Send this to Sam?" }],
  ["Reply without “Hey Chief”", { kind: "yourTurn" }],
  ["Heard nothing", { kind: "missed" }],
  ["You pressed Stop", { kind: "stopped" }],
  ["Longest text, speaking", { kind: "speaking", text: LONG.slice(0, 119) + "…" }],
  ["Longest text, a question", { kind: "asking", text: "Send the launch review notes to Priya, Sam and the whole design team, with the budget sheet and both contracts attached?" }],
];
const DEMO = [
  [0, STATES[0][1]], [2200, STATES[1][1]], [4600, STATES[2][1]], [7200, STATES[3][1]], [9800, STATES[4][1]], [12400, STATES[6][1]], [14600, null],
];
const json = (x) => JSON.stringify(x).replace(/</g, "\\u003c");

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Voice pill</title>
<style>
  body { margin: 0; padding: 40px; background: #f3f2ef; color: #1c1c1a; font: 14px/1.5 "Segoe UI", system-ui, sans-serif; }
  h1 { font-size: 24px; margin: 0 0 4px; } h2 { font-size: 17px; margin: 40px 0 10px; } p { margin: 0 0 12px; max-width: 70ch; }
  .grid { display: grid; grid-template-columns: 190px repeat(3, minmax(0, 1fr)); gap: 8px 12px; align-items: center; }
  .grid b { font-size: 12px; } .two { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  iframe { border: 0; display: block; width: 100%; height: 92px; border-radius: 8px; }
  .light { background: linear-gradient(120deg, #fff, #dfe7ee); } .dark { background: linear-gradient(120deg, #16181c, #2b2d33); }
  button { font: inherit; padding: 8px 16px; border-radius: 8px; border: 1px solid #aaa; background: #fff; margin-bottom: 12px; }
</style>
<h1>Voice pill</h1><p>It sits at the bottom centre of the screen, over whatever is open.</p>
<h2>In motion</h2>
<button id="play">Play again</button>
<div class="two"><iframe class="light" data-demo></iframe><iframe class="dark" data-demo></iframe></div>
<h2>Every state</h2><div class="grid" id="grid"><span></span><b>On light</b><b>On dark</b><b>Reduced motion</b></div>
<script>
const HTML = ${json(PILL_HTML)}, STATES = ${json(STATES)}, DEMO = ${json(DEMO)};
const STILL = HTML.replace("@media (prefers-reduced-motion: reduce)", "@media all");
const grid = document.getElementById("grid");
for (const [name, view] of STATES) {
  const label = document.createElement("span"); label.textContent = name; grid.append(label);
  for (const [tone, html] of [["light", HTML], ["dark", HTML], ["light", STILL]]) {
    const f = document.createElement("iframe"); f.className = tone; f.title = name; f.srcdoc = html;
    f.onload = () => f.contentWindow.show(view); grid.append(f);
  }
}
let timers = [];
const demos = [...document.querySelectorAll("[data-demo]")];
function play() {
  timers.forEach(clearTimeout);
  timers = DEMO.map(([at, view]) => setTimeout(() => demos.forEach((f) => view ? f.contentWindow.show(view) : f.contentWindow.hidePill()), at + 300));
}
let loaded = 0;
demos.forEach((f) => { f.title = "Demo"; f.srcdoc = HTML; f.onload = () => {
  if (++loaded === demos.length) play();
}; });
document.getElementById("play").onclick = play;
</script></html>`);
console.log(`Open ${out}`);
