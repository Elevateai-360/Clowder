/**
 * Animated Dark Cat Icons — SVG generator.
 *
 * Every state is generated as a fully self-contained SVG: its <defs>, <style>
 * and @keyframes live inside the <svg>, and every id / class / keyframe name is
 * namespaced with an instance prefix so any number of icons can be inlined on
 * one page (or dropped in an <img>) without a single collision.
 */

export const CAT_PATH =
  "M54 46 C62 40,69 30,74 27 C77 25,80 27,81 31 C84 40,92 45,94 52 C96 63,81 84,69 90 C59 95,45 83,38 73 C31 63,25 57,24 53 C23 49,26 47,32 47 C40 47,48 48,54 46 Z";

export const STATES = [
  {
    id: "idle",
    group: "core",
    label: "Idle",
    title: "Idle",
    desc: "Floats gently, breathing aura, glowing eyes with a natural double blink.",
    colors: ["#38bdf8", "#6366f1", "#a855f7"],
  },
  {
    id: "working",
    group: "core",
    label: "Working",
    title: "Working",
    desc: "Rapid eager bob, code-bracket eyes and a spinning dashed neon ring.",
    colors: ["#00f5d4", "#00bbf9", "#4361ee"],
  },
  {
    id: "review",
    group: "core",
    label: "Review",
    title: "Review",
    desc: "Curious head tilt with an expanding amber radar ping and a bobbing ? badge.",
    colors: ["#fde047", "#f59e0b", "#fb7185"],
  },
  {
    id: "complete",
    group: "core",
    label: "Complete",
    title: "Complete",
    desc: "Celebratory hop, happy ^ ^ eyes and three staggered twinkling sparkles.",
    colors: ["#6ee7b7", "#10b981", "#06b6d4"],
  },
  {
    id: "error",
    group: "core",
    label: "Error",
    title: "Error",
    desc: "Shudder burst, pulsing alarm aura, crossed X X eyes and an ! alert badge.",
    colors: ["#fb7185", "#ef4444", "#c026d3"],
  },
  {
    id: "thinking",
    group: "bonus",
    label: "Thinking",
    title: "Thinking",
    desc: "Gentle sway, soft lavender eyes and three thought orbs rising by the ear.",
    colors: ["#e879f9", "#8b5cf6", "#38bdf8"],
  },
  {
    id: "streaming",
    group: "bonus",
    label: "Streaming",
    title: "Streaming",
    desc: "Rainbow hue-shifting aura with three rhythmic equalizer bars below the chin.",
    colors: ["#00f5d4", "#f72585", "#7209b7"],
  },
  {
    id: "sleeping",
    group: "bonus",
    label: "Sleeping",
    title: "Sleeping",
    desc: "Slow deep breathing, peaceful closed eyes and drifting z / Z glyphs.",
    colors: ["#818cf8", "#4f46e5", "#312e81"],
  },
  {
    id: "syncing",
    group: "bonus",
    label: "Syncing",
    title: "Syncing",
    desc: "Dual curved sync arcs with arrowheads circling the cat in opposite directions.",
    colors: ["#5eead4", "#0ea5e9", "#2563eb"],
  },
  {
    id: "queued",
    group: "bonus",
    label: "Queued",
    title: "Queued",
    desc: "Soft pulsing aura with a slowly marching dashed perimeter ring.",
    colors: ["#bae6fd", "#38bdf8", "#818cf8"],
  },
  {
    id: "paused",
    group: "bonus",
    label: "Paused",
    title: "Paused",
    desc: "Dimmed breathing aura, a still cat and two glowing pause bars for eyes.",
    colors: ["#fcd34d", "#94a3b8", "#475569"],
  },
  {
    id: "offline",
    group: "bonus",
    label: "Offline",
    title: "Offline",
    desc: "Dimmed aura, hollow outline eyes and an occasional stepped neon flicker.",
    colors: ["#94a3b8", "#475569", "#ef4444"],
  },
];

export const WORKFLOW = ["idle", "thinking", "working", "review", "complete", "error"];

export const stateById = Object.fromEntries(STATES.map((s) => [s.id, s]));

const EYE_L = { x: 53, y: 65 };
const EYE_R = { x: 75, y: 65 };

/** Eyes, drawn level and then rotated −20° onto the tilted head. */
function eyes(kind, p, c1, boost = 1) {
  const neon = `url(#${p}-neon)`;
  const left = EYE_L;
  const right = EYE_R;

  switch (kind) {
    case "code":
      return `
        <path d="M${left.x - 3} ${left.y - 5.4} l-6.4 5.4 l6.4 5.4" fill="none" stroke="#e9feff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" filter="${neon}"/>
        <path d="M${right.x + 3} ${right.y - 5.4} l6.4 5.4 l-6.4 5.4" fill="none" stroke="#e9feff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" filter="${neon}"/>`;
    case "happy":
      return `
        <path d="M${left.x - 4.6} ${left.y + 1.6} q4.6 -4.8 9.2 0" fill="none" stroke="#eafff6" stroke-width="2.7" stroke-linecap="round" filter="${neon}"/>
        <path d="M${right.x - 4.6} ${right.y + 1.6} q4.6 -4.8 9.2 0" fill="none" stroke="#eafff6" stroke-width="2.7" stroke-linecap="round" filter="${neon}"/>`;
    case "cross":
      return `
        <g stroke="#ffe1e7" stroke-width="2.7" stroke-linecap="round" filter="${neon}">
          <path d="M${left.x - 3.6} ${left.y - 3.6} l7.2 7.2"/><path d="M${left.x + 3.6} ${left.y - 3.6} l-7.2 7.2"/>
          <path d="M${right.x - 3.6} ${right.y - 3.6} l7.2 7.2"/><path d="M${right.x + 3.6} ${right.y - 3.6} l-7.2 7.2"/>
        </g>`;
    case "soft":
      return `
        <circle cx="${left.x}" cy="${left.y}" r="4.4" fill="${c1}" opacity=".28" filter="${neon}"/>
        <circle cx="${right.x}" cy="${right.y}" r="4.4" fill="${c1}" opacity=".28" filter="${neon}"/>
        <circle cx="${left.x}" cy="${left.y}" r="3.1" fill="#f4e6ff"/>
        <circle cx="${right.x}" cy="${right.y}" r="3.1" fill="#f4e6ff"/>`;
    case "closed":
      return `
        <path d="M${left.x - 4.4} ${left.y - 1} q4.4 4.2 8.8 0" fill="none" stroke="#dfe4ff" stroke-width="2.6" stroke-linecap="round" filter="${neon}"/>
        <path d="M${right.x - 4.4} ${right.y - 1} q4.4 4.2 8.8 0" fill="none" stroke="#dfe4ff" stroke-width="2.6" stroke-linecap="round" filter="${neon}"/>`;
    case "bars":
      return `
        <g fill="#ffe9a8" filter="${neon}">
          <rect x="${left.x - 1.7}" y="${left.y - 5.6}" width="3.4" height="11.2" rx="1.7"/>
          <rect x="${right.x - 1.7}" y="${right.y - 5.6}" width="3.4" height="11.2" rx="1.7"/>
        </g>`;
    case "hollow":
      return `
        <g fill="none" stroke="#cbd5e1" stroke-width="1.9">
          <circle cx="${left.x}" cy="${left.y}" r="3.7"/><circle cx="${right.x}" cy="${right.y}" r="3.7"/>
        </g>`;
    case "orb":
    default:
      return `
        <circle cx="${left.x}" cy="${left.y}" r="5.1" fill="${c1}" opacity=".32" filter="${neon}"/>
        <circle cx="${right.x}" cy="${right.y}" r="5.1" fill="${c1}" opacity=".32" filter="${neon}"/>
        <circle cx="${left.x}" cy="${left.y}" r="3.6" fill="#f2fbff" filter="${neon}"/>
        <circle cx="${right.x}" cy="${right.y}" r="3.6" fill="#f2fbff" filter="${neon}"/>
        <circle cx="${left.x - 1}" cy="${left.y - 1.1}" r="1.05" fill="#fff"/>
        <circle cx="${right.x - 1}" cy="${right.y - 1.1}" r="1.05" fill="#fff"/>`;
  }
}

function badge(p, glyph, { x = 94, y = 24, size = 9.4, delay = 0 } = {}) {
  return `
    <g class="${p}-badge" style="animation-delay:${delay}s">
      <circle cx="${x}" cy="${y}" r="${size}" fill="url(#${p}-glow)" filter="url(#${p}-neon)"/>
      <circle cx="${x}" cy="${y}" r="${size}" fill="none" stroke="#0a0b10" stroke-width="1.6" opacity=".55"/>
      <text x="${x}" y="${y + 4.2}" text-anchor="middle" font-family="'Geist Variable','Segoe UI',system-ui,sans-serif"
        font-size="11.5" font-weight="700" fill="#0a0b10">${glyph}</text>
    </g>`;
}

const STAR =
  "M0 -6 L1.35 -1.35 L6 0 L1.35 1.35 L0 6 L-1.35 1.35 L-6 0 L-1.35 -1.35 Z";

function sparkles(p) {
  const spots = [
    { x: 23, y: 31, s: 1.2, delay: 0 },
    { x: 100, y: 41, s: 0.92, delay: 0.45 },
    { x: 93, y: 88, s: 0.74, delay: 0.9 },
  ];
  return spots
    .map(
      (spot, i) => `
      <g class="${p}-spark" style="animation-delay:${spot.delay}s">
        <g transform="translate(${spot.x} ${spot.y}) scale(${spot.s})">
          <path d="${STAR}" fill="#ccfff1" filter="url(#${p}-neon)"/>
        </g>
      </g>`,
    )
    .join("");
}

/** Everything that is not body/rim/eyes, per state. */
function extrasFor(id, p, c) {
  const [c1] = c;

  switch (id) {
    case "working":
      return {
        back: `<g class="${p}-ring" transform-origin="60px 60px">
          <circle cx="60" cy="60" r="44" fill="none" stroke="url(#${p}-glow)" stroke-width="1.5"
            stroke-dasharray="5.5 9.5" stroke-linecap="round" opacity=".72" filter="url(#${p}-neon)"/>
        </g>`,
        front: "",
        eyes: "code",
      };
    case "review":
      return {
        back: `<circle class="${p}-ping" cx="60" cy="60" r="30" fill="none" stroke="${c1}"
          stroke-width="1.6" opacity=".55"/>`,
        front: badge(p, "?", { y: 26 }),
        eyes: "orb",
      };
    case "complete":
      return { back: "", front: sparkles(p), eyes: "happy" };
    case "error":
      return { back: "", front: badge(p, "!", { y: 26 }), eyes: "cross" };
    case "thinking":
      return {
        back: "",
        front: `
          <g class="${p}-orbs">
            <circle class="${p}-orb" cx="86" cy="38" r="2.6" fill="${c1}" style="animation-delay:0s"/>
            <circle class="${p}-orb" cx="92" cy="30" r="3.2" fill="${c1}" style="animation-delay:.55s"/>
            <circle class="${p}-orb" cx="99" cy="22" r="2.2" fill="${c1}" style="animation-delay:1.1s"/>
          </g>`,
        eyes: "soft",
      };
    case "streaming":
      return {
        back: "",
        front: `
          <g class="${p}-eq">
            <rect x="50.4" y="98" width="3.6" height="11" rx="1.8" fill="${c1}" style="animation-delay:0s"/>
            <rect x="58.2" y="98" width="3.6" height="11" rx="1.8" fill="#f72585" style="animation-delay:.2s"/>
            <rect x="66" y="98" width="3.6" height="11" rx="1.8" fill="${c[2]}" style="animation-delay:.4s"/>
          </g>`,
        eyes: "orb",
      };
    case "sleeping":
      return {
        back: "",
        front: `
          <g font-family="'Geist Variable','Segoe UI',system-ui,sans-serif" font-weight="700" fill="${c1}">
            <text class="${p}-zz" x="88" y="40" font-size="9" style="animation-delay:0s">z</text>
            <text class="${p}-zz" x="96" y="30" font-size="13" style="animation-delay:1.1s">Z</text>
          </g>`,
        eyes: "closed",
      };
    case "syncing":
      return {
        back: `
          <g class="${p}-arc1" transform-origin="60px 60px">
            <path d="M60 18 A42 42 0 0 1 60 102" fill="none" stroke="${c1}" stroke-width="1.8" stroke-linecap="round" opacity=".9" filter="url(#${p}-neon)"/>
            <path d="M60 18 l-3.4 -3.2 l6.4 -1.4 Z" fill="${c1}"/>
          </g>
          <g class="${p}-arc2" transform-origin="60px 60px">
            <path d="M60 102 A42 42 0 0 1 60 18" fill="none" stroke="${c[1]}" stroke-width="1.8" stroke-linecap="round" opacity=".75" filter="url(#${p}-neon)"/>
            <path d="M60 102 l3.4 3.2 l-6.4 1.4 Z" fill="${c[1]}"/>
          </g>`,
        front: "",
        eyes: "orb",
      };
    case "queued":
      return {
        back: `<circle class="${p}-dash" cx="60" cy="60" r="44" fill="none" stroke="url(#${p}-glow)"
          stroke-width="1.5" stroke-dasharray="3 9" stroke-linecap="round" opacity=".8"/>`,
        front: "",
        eyes: "orb",
      };
    case "paused":
      return { back: "", front: "", eyes: "bars" };
    case "offline":
      return { back: "", front: "", eyes: "hollow" };
    case "idle":
    default:
      return { back: "", front: "", eyes: "orb" };
  }
}

/** Per-state keyframes: one transform slot on the head, plus its own extras. */
function motionFor(id, p) {
  switch (id) {
    case "idle":
      return `
.${p}-aura{animation:${p}-aura 4.2s ease-in-out infinite}
@keyframes ${p}-aura{0%,100%{opacity:.44;transform:scale(1)}50%{opacity:.74;transform:scale(1.075)}}
.${p}-head{animation:${p}-float 4.2s ease-in-out infinite}
@keyframes ${p}-float{0%,100%{transform:translateY(-1.6px)}50%{transform:translateY(1.8px)}}
.${p}-eyes{animation:${p}-blink 5s linear infinite}
@keyframes ${p}-blink{0%,89%,100%{transform:scaleY(1)}90.5%,92.5%{transform:scaleY(.1)}93.5%{transform:scaleY(1)}95%,97%{transform:scaleY(.08)}98.5%{transform:scaleY(1)}}`;
    case "working":
      return `
.${p}-aura{animation:${p}-auraPulse .75s ease-in-out infinite}
@keyframes ${p}-auraPulse{0%,100%{opacity:.42;transform:scale(1)}50%{opacity:.82;transform:scale(1.09)}}
.${p}-head{animation:${p}-bob .75s ease-in-out infinite}
@keyframes ${p}-bob{0%,100%{transform:translateY(-2.2px)}50%{transform:translateY(2.6px)}}
.${p}-ring{animation:${p}-spin 2.6s linear infinite}
@keyframes ${p}-spin{to{transform:rotate(360deg)}}`;
    case "review":
      return `
.${p}-aura{animation:${p}-aura 3.6s ease-in-out infinite}
@keyframes ${p}-aura{0%,100%{opacity:.42;transform:scale(1)}50%{opacity:.68;transform:scale(1.05)}}
.${p}-head{animation:${p}-tilt 2.8s ease-in-out infinite}
@keyframes ${p}-tilt{0%,100%{transform:rotate(-6deg)}50%{transform:rotate(6deg)}}
.${p}-ping{animation:${p}-ping 2.8s ease-out infinite;transform-origin:60px 60px}
@keyframes ${p}-ping{0%{transform:scale(.72);opacity:.7}70%{opacity:0}100%{transform:scale(1.5);opacity:0}}
.${p}-badge{animation:${p}-badgeBob 1.9s ease-in-out infinite}
@keyframes ${p}-badgeBob{0%,100%{transform:translateY(-1.6px)}50%{transform:translateY(1.6px)}}`;
    case "complete":
      return `
.${p}-aura{animation:${p}-aura 3s ease-in-out infinite}
@keyframes ${p}-aura{0%,100%{opacity:.46;transform:scale(1)}50%{opacity:.8;transform:scale(1.08)}}
.${p}-head{animation:${p}-hop 2.4s cubic-bezier(.3,.7,.3,1) infinite}
@keyframes ${p}-hop{0%,62%,100%{transform:translateY(0) scale(1)}70%{transform:translateY(-7px) scale(1.03,.97)}78%{transform:translateY(-3px) scale(1)}84%{transform:translateY(0) scale(.98,1.02)}88%{transform:translateY(0) scale(1)}}
.${p}-spark{animation:${p}-twinkle 1.8s ease-in-out infinite}
@keyframes ${p}-twinkle{0%,100%{opacity:.15;transform:scale(.55) rotate(0deg)}45%{opacity:1;transform:scale(1.05) rotate(28deg)}}`;
    case "error":
      return `
.${p}-aura{animation:${p}-alarm 1.2s ease-in-out infinite}
@keyframes ${p}-alarm{0%,100%{opacity:.35;transform:scale(1)}45%{opacity:.85;transform:scale(1.1)}}
.${p}-head{animation:${p}-shake 1.6s cubic-bezier(.36,.07,.19,.97) infinite}
@keyframes ${p}-shake{0%,54%,100%{transform:translateX(0)}58%{transform:translateX(-3px) rotate(-1deg)}62%{transform:translateX(3px) rotate(1deg)}66%{transform:translateX(-2.4px)}70%{transform:translateX(2.4px)}74%{transform:translateX(-1.2px)}78%{transform:translateX(0)}}
.${p}-badge{animation:${p}-badgePulse 1.2s ease-in-out infinite}
@keyframes ${p}-badgePulse{0%,100%{transform:scale(1)}45%{transform:scale(1.16)}}`;
    case "thinking":
      return `
.${p}-aura{animation:${p}-aura 4.6s ease-in-out infinite}
@keyframes ${p}-aura{0%,100%{opacity:.42;transform:scale(1)}50%{opacity:.7;transform:scale(1.06)}}
.${p}-head{animation:${p}-sway 4s ease-in-out infinite}
@keyframes ${p}-sway{0%,100%{transform:rotate(-3.2deg)}50%{transform:rotate(3.2deg)}}
.${p}-orb{animation:${p}-rise 2.4s ease-in-out infinite}
@keyframes ${p}-rise{0%{opacity:0;transform:translate(0,6px) scale(.6)}25%{opacity:1}70%{opacity:1}100%{opacity:0;transform:translate(3px,-9px) scale(1.05)}}`;
    case "streaming":
      return `
.${p}-hue{animation:${p}-hue 3.6s linear infinite}
@keyframes ${p}-hue{0%{filter:hue-rotate(0deg)}100%{filter:hue-rotate(360deg)}}
.${p}-aura{animation:${p}-aura 2.2s ease-in-out infinite}
@keyframes ${p}-aura{0%,100%{opacity:.46;transform:scale(1)}50%{opacity:.78;transform:scale(1.075)}}
.${p}-eq rect{animation:${p}-eq 1s ease-in-out infinite;transform-box:fill-box;transform-origin:50% 100%}
@keyframes ${p}-eq{0%,100%{transform:scaleY(.35)}50%{transform:scaleY(1)}}`;
    case "sleeping":
      return `
.${p}-aura{animation:${p}-aura 5s ease-in-out infinite}
@keyframes ${p}-aura{0%,100%{opacity:.3;transform:scale(1)}50%{opacity:.56;transform:scale(1.05)}}
.${p}-head{animation:${p}-breathe 5s ease-in-out infinite}
@keyframes ${p}-breathe{0%,100%{transform:scale(1)}50%{transform:scale(1.028) translateY(.6px)}}
.${p}-zz{animation:${p}-drift 4s ease-in-out infinite}
@keyframes ${p}-drift{0%{opacity:0;transform:translate(0,6px)}20%{opacity:1}70%{opacity:.9}100%{opacity:0;transform:translate(7px,-12px)}}`;
    case "syncing":
      return `
.${p}-aura{animation:${p}-aura 3.4s ease-in-out infinite}
@keyframes ${p}-aura{0%,100%{opacity:.42;transform:scale(1)}50%{opacity:.72;transform:scale(1.06)}}
.${p}-arc1{animation:${p}-cw 3.4s linear infinite}
@keyframes ${p}-cw{to{transform:rotate(360deg)}}
.${p}-arc2{animation:${p}-ccw 5.2s linear infinite}
@keyframes ${p}-ccw{to{transform:rotate(-360deg)}}`;
    case "queued":
      return `
.${p}-aura{animation:${p}-aura 3.2s ease-in-out infinite}
@keyframes ${p}-aura{0%,100%{opacity:.34;transform:scale(1)}50%{opacity:.6;transform:scale(1.045)}}
.${p}-dash{animation:${p}-march 2.6s linear infinite}
@keyframes ${p}-march{to{stroke-dashoffset:-48}}`;
    case "paused":
      return `
.${p}-aura{animation:${p}-aura 4.6s ease-in-out infinite}
@keyframes ${p}-aura{0%,100%{opacity:.2;transform:scale(.99)}50%{opacity:.38;transform:scale(1.03)}}`;
    case "offline":
      return `
.${p}-aura{animation:${p}-aura 6s ease-in-out infinite}
@keyframes ${p}-aura{0%,100%{opacity:.18;transform:scale(1)}50%{opacity:.32;transform:scale(1.02)}}
.${p}-rim{animation:${p}-flicker 4.4s steps(2,end) infinite}
@keyframes ${p}-flicker{0%,88%,100%{opacity:1}90%{opacity:.25}92%{opacity:1}94%{opacity:.35}96%,98%{opacity:1}}`;
    default:
      return "";
  }
}

/**
 * Build one state as a standalone SVG string.
 * @param {object} state  entry from STATES
 * @param {string} prefix unique instance prefix (no trailing dash needed)
 * @param {{size?: number|null, colors?: string[]|null, compact?: boolean}} options
 *   size in px for export (null = fluid inline); colors overrides the state's
 *   palette so a host app can keep per-agent brand colours; compact thickens the
 *   rim and eyes so the icon still reads at 26–40 px
 */
export function buildCatSvg(state, prefix, { size = 512, colors = null, compact = false } = {}) {
  const p = prefix;
  const palette = colors ?? state.colors;
  const [c1, c2, c3] = palette;
  const { back, front, eyes: eyeKind } = extrasFor(state.id, p, palette);
  const rimOuter = compact ? 4.2 : 3.4;
  const rimInner = compact ? 2.15 : 1.7;
  const eyeTransform = compact
    ? "rotate(-20 64 65) translate(64 65) scale(1.2) translate(-64 -65)"
    : "rotate(-20 64 65)";
  const motion = motionFor(state.id, p);
  const dims = size ? ` width="${size}" height="${size}"` : ` width="100%" height="100%"`;

  const hueOpen = state.id === "streaming" ? `<g class="${p}-hue">` : "";
  const hueClose = state.id === "streaming" ? `</g>` : "";
  const rimClass = state.id === "offline" ? ` class="${p}-rim"` : "";

  const css = `
.${p}-aura{transform-origin:64px 65px}
.${p}-head{transform-origin:64px 65px}
.${p}-eyes{transform-origin:64px 65px}
${motion}
@media (prefers-reduced-motion: reduce){
  .${p}-aura,.${p}-head,.${p}-eyes,.${p}-ring,.${p}-ping,.${p}-badge,.${p}-spark,
  .${p}-orb,.${p}-eq rect,.${p}-zz,.${p}-arc1,.${p}-arc2,.${p}-dash,.${p}-rim,.${p}-hue{
    animation:none !important}
}`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"${dims} role="img" aria-label="Dark cat icon, ${state.label.toLowerCase()} state" style="display:block;overflow:visible">
<title>${state.title} — animated dark cat icon</title>
<style>${css}</style>
<defs>
  <radialGradient id="${p}-body" cx="34%" cy="26%" r="82%">
    <stop offset="0" stop-color="#222530"/><stop offset=".52" stop-color="#0d0e14"/><stop offset="1" stop-color="#050508"/>
  </radialGradient>
  <linearGradient id="${p}-glow" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="${c1}"/><stop offset=".5" stop-color="${c2}"/><stop offset="1" stop-color="${c3}"/>
  </linearGradient>
  <linearGradient id="${p}-sheen" x1=".18" y1="0" x2=".62" y2="1">
    <stop offset="0" stop-color="#ffffff" stop-opacity=".13"/>
    <stop offset=".42" stop-color="#ffffff" stop-opacity=".03"/>
    <stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
  </linearGradient>
  <filter id="${p}-auraBlur" x="-60%" y="-60%" width="220%" height="220%">
    <feGaussianBlur stdDeviation="6.5"/>
  </filter>
  <filter id="${p}-neon" x="-70%" y="-70%" width="240%" height="240%">
    <feGaussianBlur stdDeviation="2" result="b"/>
    <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
  </filter>
  <filter id="${p}-shadow" x="-40%" y="-40%" width="180%" height="190%">
    <feDropShadow dx="0" dy="3.6" stdDeviation="3.2" flood-color="#000000" flood-opacity=".62"/>
  </filter>
</defs>
${hueOpen}
<g class="${p}-aura" filter="url(#${p}-auraBlur)" opacity=".46">
  <path d="${CAT_PATH}" fill="url(#${p}-glow)" transform="translate(64 65) scale(1.13) translate(-64 -65)"/>
</g>
${hueClose}
${back}
<g class="${p}-head">
  <g filter="url(#${p}-shadow)"><path d="${CAT_PATH}" fill="url(#${p}-body)"/></g>
  <path d="${CAT_PATH}" fill="url(#${p}-sheen)"/>
  <path${rimClass} d="${CAT_PATH}" fill="none" stroke="url(#${p}-glow)" stroke-width="${rimOuter}" stroke-linejoin="round" opacity=".3" filter="url(#${p}-neon)"/>
  <path d="${CAT_PATH}" fill="none" stroke="url(#${p}-glow)" stroke-width="${rimInner}" stroke-linejoin="round" opacity=".95" filter="url(#${p}-neon)"/>
  <g transform="${eyeTransform}"><g class="${p}-eyes">${eyes(eyeKind, p, c1, compact ? 1.2 : 1)}</g></g>
</g>
${front}
</svg>`;
}

/** Unique-enough prefix for inline instances. */
let instanceSeq = 0;
export function instancePrefix(stateId) {
  instanceSeq += 1;
  return `c${stateId}${instanceSeq}`;
}
