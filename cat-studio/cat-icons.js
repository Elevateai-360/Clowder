import { robotCat } from "./robot-cat.js";

export const sampleColors = {
  tombot: ["#fffffa", "#fff3d7", "#ae9680"],
  brody: ["#ffb2b8", "#ff7a85", "#e8434f"],
  pixel: ["#ffddaa", "#ffc46b", "#ee8420"],
  scout: ["#e0f8aa", "#c9f26d", "#5f8f1f"],
  gitscout: ["#a0f1bb", "#5ce68a", "#1c9d4e"],
  emailly: ["#90f6e4", "#3ff0d0", "#0e9e93"],
  atlas: ["#f1b1fc", "#e879f9", "#9333ea"],
};

// The studio and standalone exports use a sample agent for each state.
// In the workspace the same agent keeps its identity as its state changes.
export const STATES = [
  {
    id: "idle",
    sample: "tombot",
    group: "core",
    label: "Idle",
    title: "Idle",
    desc: "A gentle nod and blink.",
    colors: sampleColors.tombot,
  },
  {
    id: "working",
    sample: "gitscout",
    group: "core",
    label: "Working",
    title: "Working",
    desc: "A rotating progress arc.",
    colors: sampleColors.gitscout,
  },
  {
    id: "review",
    sample: "brody",
    group: "core",
    label: "Review",
    title: "Review",
    desc: "Amber review marker.",
    colors: sampleColors.brody,
  },
  {
    id: "complete",
    sample: "pixel",
    group: "core",
    label: "Complete",
    title: "Complete",
    desc: "Happy eyes and a mint check.",
    colors: sampleColors.pixel,
  },
  {
    id: "error",
    sample: "emailly",
    group: "core",
    label: "Error",
    title: "Error",
    desc: "Coral error marker.",
    colors: sampleColors.emailly,
  },
  {
    id: "thinking",
    sample: "atlas",
    group: "bonus",
    label: "Thinking",
    title: "Thinking",
    desc: "A ripple of three dots.",
    colors: sampleColors.atlas,
  },
  {
    id: "streaming",
    sample: "gitscout",
    group: "bonus",
    label: "Streaming",
    title: "Streaming",
    desc: "Three moving signal bars.",
    colors: sampleColors.gitscout,
  },
  {
    id: "sleeping",
    sample: "tombot",
    group: "bonus",
    label: "Sleeping",
    title: "Sleeping",
    desc: "Closed eyes and slow breathing.",
    colors: sampleColors.tombot,
  },
  {
    id: "syncing",
    sample: "emailly",
    group: "bonus",
    label: "Syncing",
    title: "Syncing",
    desc: "Twin rotating arcs.",
    colors: sampleColors.emailly,
  },
  {
    id: "queued",
    sample: "scout",
    group: "bonus",
    label: "Queued",
    title: "Queued",
    desc: "A dotted queue indicator.",
    colors: sampleColors.scout,
  },
  {
    id: "paused",
    sample: "pixel",
    group: "bonus",
    label: "Paused",
    title: "Paused",
    desc: "Muted shell and a pause marker.",
    colors: sampleColors.pixel,
  },
  {
    id: "offline",
    sample: "atlas",
    group: "bonus",
    label: "Offline",
    title: "Offline",
    desc: "Dimmed silhouette with a minus marker.",
    colors: sampleColors.atlas,
  },
];

export const WORKFLOW = ["idle", "thinking", "working", "review", "complete", "error"];

export const stateById = Object.fromEntries(STATES.map((s) => [s.id, s]));

function signal(id, p, highlight) {
  if (id === "working" || id === "queued" || id === "syncing") {
    const dash = id === "queued" ? "3 10" : id === "syncing" ? "86 88" : "88 260";
    return `<circle class="${p}-ring" cx="60" cy="60" r="55" fill="none" stroke="${highlight}" stroke-width="3.5" stroke-linecap="round" stroke-dasharray="${dash}"/>`;
  }
  const symbols = {
    complete: ["#71e4be", "M-7 0l5 5 9-10"],
    review: ["#ffca73", "M0 -7V2 M0 8v.1"],
    error: ["#ff8187", "M-5 -5L5 5 M-5 5L5 -5"],
    paused: ["#d8dce5", "M-4 -5V5 M4 -5V5"],
    offline: ["#aeb6c5", "M-6 0H6"],
  };
  const badge = symbols[id];
  if (badge) return `<g transform="translate(96 88)"><g class="${p}-badge">
    <circle r="16" fill="${badge[0]}" stroke="#111621" stroke-width="4"/>
    <path d="${badge[1]}" fill="none" stroke="#111621" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/>
  </g></g>`;
  if (id === "thinking" || id === "streaming") {
    const bars = [0, 1, 2].map(i => `<rect x="${48 + i * 10}" y="107" width="5" height="${id === "streaming" ? 12 : 5}" rx="2.5" style="animation-delay:${i * 140}ms"/>`).join("");
    return `<g class="${p}-meter" fill="${highlight}">${bars}</g>`;
  }
  return "";
}

/**
 * @param {typeof STATES[number]} state
 * @param {string} prefix
 * @param {{size?: number | null, colors?: string[] | null, compact?: boolean, agent?: string, full?: boolean}} [options]
 */
export function buildCatSvg(state, prefix, { size = 512, colors = null, compact = false, agent = state.sample, full = false } = {}) {
  const p = prefix.replace(/[^a-zA-Z0-9_-]/g, "");
  const id = state.id;
  const palette = (colors ?? state.colors).map(c => /^#[0-9a-f]{3,8}$/i.test(c) ? c : "#abb4c4");
  const dim = id === "offline" || id === "paused";
  const asleep = id === "sleeping";
  const ring = ["working", "queued", "syncing"].includes(id);
  const { art, defs, css, beat } = robotCat(agent, id, p, palette, full, compact);
  const motion = id === "complete" ? "settle 500ms cubic-bezier(.22,1,.36,1)" : asleep ? "rest 5s ease-in-out infinite" : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 ${full ? 180 : 120}" width="${size || "100%"}" height="${size ? size * (full ? 1.5 : 1) : "100%"}" role="img" aria-label="Cat, ${state.label}" style="display:block">
<title>${state.title}</title>
<style>
.${p}-head{transform-origin:60px 82px;${motion ? "animation:" + p + "-" + motion : ""}}
.${p}-eyes{transform-origin:60px 66px;${dim || asleep || id === "complete" ? "" : "animation:" + p + "-blink " + beat + "s ease-in-out infinite"}}
.${p}-ring{transform-origin:60px 60px;animation:${p}-turn ${id === "queued" ? 18 : 2}s linear infinite}
.${p}-meter rect{animation:${p}-pulse 1.2s ease-in-out infinite}
.${p}-badge{animation:${p}-settle 500ms cubic-bezier(.22,1,.36,1)}
@keyframes ${p}-blink{0%,94%,98%,100%{transform:scaleY(1)}96%{transform:scaleY(.1)}}
@keyframes ${p}-turn{to{transform:rotate(360deg)}}
@keyframes ${p}-pulse{50%{transform:translateY(-2px);opacity:.4}}
@keyframes ${p}-rest{50%{transform:translateY(2px) scale(.98)}}
@keyframes ${p}-settle{from{transform:scale(.84)}65%{transform:scale(1.035)}}
${css}
@media(prefers-reduced-motion:reduce){.${p}-head *,.${p}-head,.${p}-eyes,.${p}-ring,.${p}-meter rect,.${p}-badge{animation:none}}
</style>
<defs>${defs}
</defs>
<g transform="${ring ? "translate(9 9) scale(.85)" : "translate(0 0)"}">
  <g class="${p}-head" opacity="${dim ? .56 : 1}">
    ${art}
  </g>
</g>
${signal(id, p, palette[0])}
</svg>`.replace(/ +$/gm, "");
}
/** Unique-enough prefix for inline instances. */
let instanceSeq = 0;
export function instancePrefix(stateId) {
  instanceSeq += 1;
  return `c${stateId}${instanceSeq}`;
}
