import { STATES, WORKFLOW, buildCatSvg, instancePrefix, stateById } from "./cat-icons.js";

const CYCLE_MS = 2400;

const railList = document.getElementById("rail-list");
const gridCore = document.getElementById("grid-core");
const gridBonus = document.getElementById("grid-bonus");
const demoPreview = document.getElementById("demo-preview");
const demoBadge = document.getElementById("demo-badge");
const demoTitle = document.getElementById("demo-title");
const demoDesc = document.getElementById("demo-desc");
const playBtn = document.getElementById("play");
const stepBtn = document.getElementById("step");
const toastEl = document.getElementById("toast");

let current = "idle";
let playing = false;
let timer = null;
let toastTimer = null;

/* ------------------------------------------------------------------ helpers */

function svgFor(state, prefix, size = null) {
  return buildCatSvg(state, prefix, { size });
}

function toast(message) {
  toastEl.textContent = message;
  toastEl.dataset.show = "true";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.dataset.show = "false";
  }, 1700);
}

async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the textarea path */
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}

function downloadSvg(state) {
  const markup = svgFor(state, `ci-${state.id}`, 512);
  const blob = new Blob([markup], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `cat-state-${state.id}.svg`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return `cat-state-${state.id}.svg`;
}

/* -------------------------------------------------------------------- demo */

function renderDemo() {
  const state = stateById[current];
  demoPreview.innerHTML = svgFor(state, instancePrefix(current));
  demoBadge.textContent = state.label.toUpperCase();
  demoBadge.style.setProperty("--state-color", state.colors[0]);
  demoTitle.textContent = state.title;
  demoDesc.textContent = state.desc;
  for (const tile of railList.querySelectorAll(".tile")) {
    tile.setAttribute("aria-current", tile.dataset.state === current ? "true" : "false");
  }
}

function setState(id, { restart = true } = {}) {
  current = id;
  if (restart) renderDemo();
}

function advance() {
  const index = WORKFLOW.indexOf(current);
  const next = WORKFLOW[(index + 1) % WORKFLOW.length] ?? WORKFLOW[0];
  setState(next);
}

function setPlaying(next) {
  playing = next;
  playBtn.setAttribute("aria-pressed", String(playing));
  playBtn.textContent = playing ? "⏸ Pause Workflow" : "▶ Play Agent Workflow";
  clearInterval(timer);
  timer = playing ? setInterval(advance, CYCLE_MS) : null;
}

/* -------------------------------------------------------------------- rail */

for (const state of STATES) {
  const tile = document.createElement("button");
  tile.type = "button";
  tile.className = "tile";
  tile.dataset.state = state.id;
  tile.title = `${state.title} — click to download cat-state-${state.id}.svg`;
  tile.setAttribute("aria-label", `${state.title}: download SVG`);
  tile.innerHTML = `<span class="tile__cat">${svgFor(state, instancePrefix(state.id))}</span>`;
  tile.addEventListener("click", () => {
    setPlaying(false);
    setState(state.id);
    downloadSvg(state);
    toast(`Downloaded cat-state-${state.id}.svg`);
  });
  railList.append(tile);
}

/* ------------------------------------------------------------------- cards */

function cardFor(state) {
  const card = document.createElement("article");
  card.className = "card";
  card.dataset.state = state.id;

  const preview = document.createElement("div");
  preview.className = "card__preview";
  preview.setAttribute("aria-hidden", "true");
  preview.innerHTML = `<span class="card__cat">${svgFor(state, instancePrefix(state.id))}</span>`;

  const name = document.createElement("h3");
  name.className = "card__name";
  name.innerHTML = `${state.title} <span class="card__id">${state.id}</span>`;

  const desc = document.createElement("p");
  desc.className = "card__desc";
  desc.textContent = state.desc;

  const actions = document.createElement("div");
  actions.className = "card__actions";

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "btn";
  copyBtn.textContent = "Copy SVG";
  copyBtn.setAttribute("aria-label", `Copy ${state.title} SVG to clipboard`);
  copyBtn.addEventListener("click", async () => {
    const markup = svgFor(state, `ci-${state.id}`, 512);
    const ok = await copyText(markup);
    if (!ok) {
      toast("Clipboard blocked — use Download .SVG");
      return;
    }
    const original = copyBtn.textContent;
    copyBtn.textContent = "Copied!";
    copyBtn.classList.add("btn--copied");
    setTimeout(() => {
      copyBtn.textContent = original;
      copyBtn.classList.remove("btn--copied");
    }, 1400);
    toast(`Copied ${state.id} SVG`);
  });

  const downloadBtn = document.createElement("button");
  downloadBtn.type = "button";
  downloadBtn.className = "btn";
  downloadBtn.textContent = "Download .SVG";
  downloadBtn.setAttribute("aria-label", `Download cat-state-${state.id}.svg`);
  downloadBtn.addEventListener("click", () => {
    downloadSvg(state);
    toast(`Downloaded cat-state-${state.id}.svg`);
  });

  actions.append(copyBtn, downloadBtn);
  card.append(preview, name, desc, actions);
  return card;
}

for (const state of STATES) {
  const target = state.group === "core" ? gridCore : gridBonus;
  target.append(cardFor(state));
}

/* ----------------------------------------------------------------- controls */

playBtn.addEventListener("click", () => {
  if (playing) {
    setPlaying(false);
    return;
  }
  if (!WORKFLOW.includes(current)) setState(WORKFLOW[0]);
  setPlaying(true);
});

stepBtn.addEventListener("click", () => {
  setPlaying(false);
  advance();
});

// pause the cycle when the tab is hidden, so a background tab keeps no timer
document.addEventListener("visibilitychange", () => {
  if (document.hidden && playing) setPlaying(false);
});

renderDemo();
