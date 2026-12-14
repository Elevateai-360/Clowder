// The boot splash lives in index.html (painted before any script runs, with
// the mascot asleep). This module tells its little story over SPLASH_FOR:
//   asleep (first frame) -> eyes open (WAKE_AT) -> happy hop for the last
//   CELEBRATE_FOR -> the splash fades and the panes rise in (html.boot-reveal).
// A slower start stretches the awake part; a click or key press skips ahead.
// The cat is the same neon cat the agents wear (cat-studio).

import { buildCatSvg, stateById } from "../../cat-studio/cat-icons.js";

/** how long the splash stays up at least, counted from the page starting */
const SPLASH_FOR = 9000;
/** when the cat opens its eyes */
const WAKE_AT = 3000;
/** the happy hop at the end (one full hop and the sparkles) */
const CELEBRATE_FOR = 1600;
/** a new tip this often */
const TIP_EVERY = 3200;
/** splash fade (index.html #boot transition) */
const FADE = 150;

const MOD = /Mac/i.test(navigator.userAgent) ? "⌘" : "Ctrl";

/** Tips, shown in a random order. Text and keys only: rendered as DOM nodes, never HTML. */
const TIPS: { text: string; keys?: string[]; after?: string }[] = [
  { text: "Press", keys: [MOD, "K"], after: "to jump to any agent." },
  { text: "Press", keys: [MOD, "Shift", "N"], after: "to start a new thread." },
  { text: "Press", keys: [MOD, "F"], after: "to find words in a chat." },
  { text: "Press", keys: [MOD, ","], after: "to open Settings." },
  { text: "Theme gone wrong?", keys: [MOD, "Alt", "Shift", "R"], after: "puts the default look back." },
  { text: "Automations let an agent work on a schedule, even while you're away." },
  { text: "Right-click an agent in the sidebar to hide or delete it." },
];

const reduceMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

let done = false; // the app has rendered
let finished = false; // the splash has started fading
let layerSeq = 0;
const timers: number[] = [];
let revealed!: () => void;
const revealedPromise = new Promise<void>((resolve) => (revealed = resolve));

const later = (fn: () => void, ms: number) => timers.push(window.setTimeout(fn, Math.max(0, ms)));

/** Cross-fade the mascot to another mood (transitions.dev icon swap: 150ms out, 250ms in). */
function setMood(id: "idle" | "complete"): void {
  const host = document.getElementById("boot-cat");
  if (!host) return;
  layerSeq += 1;
  const prefix = `boot${id}${layerSeq}`;
  let markup = buildCatSvg(stateById[id], prefix, { size: null });
  if (id === "complete") {
    // the hop sits late in its 2.4s loop and the sparkles are staggered over
    // 0.9s: pull both forward so they land inside the celebration
    markup = markup
      .replace("<style>", `<style>.${prefix}-head{animation-delay:-1.4s !important}`)
      .replace("animation-delay:0s", "animation-delay:-0.62s")
      .replace("animation-delay:0.45s", "animation-delay:-0.5s")
      .replace("animation-delay:0.9s", "animation-delay:-0.38s");
  }
  const layer = document.createElement("div");
  layer.className = "boot-layer is-in";
  layer.innerHTML = markup; // built locally from cat-studio, no outside input
  for (const old of Array.from(host.children)) {
    old.classList.remove("is-in");
    old.classList.add("is-out");
    window.setTimeout(() => old.remove(), reduceMotion() ? 0 : 160);
  }
  host.appendChild(layer);
}

function setStatus(text: string): void {
  const el = document.getElementById("boot-now");
  if (el && el.textContent !== text) el.textContent = text;
}

/** Fill the tip line with one tip (as DOM nodes). */
function renderTip(el: HTMLElement, tip: (typeof TIPS)[number]): void {
  el.replaceChildren();
  const label = document.createElement("b");
  label.textContent = "Tip: ";
  el.append(label, tip.text);
  if (tip.keys) {
    el.append(" ");
    tip.keys.forEach((key, i) => {
      if (i) el.append(" + ");
      const kbd = document.createElement("kbd");
      kbd.textContent = key;
      el.append(kbd);
    });
  }
  if (tip.after) el.append(` ${tip.after}`);
}

/** Show the tips one after another (transitions.dev text swap: 150ms out, 250ms in). */
function startTips(): void {
  const el = document.getElementById("boot-tip");
  if (!el) return;
  const order = [...TIPS].sort(() => Math.random() - 0.5);
  let i = 0;
  renderTip(el, order[0]);
  const next = () => {
    if (finished) return;
    i = (i + 1) % order.length;
    if (reduceMotion()) renderTip(el, order[i]);
    else {
      const out = el.animate(
        [{ opacity: 1, transform: "none", filter: "none" }, { opacity: 0, transform: "translateY(-4px)", filter: "blur(2px)" }],
        { duration: 150, easing: "ease-in-out", fill: "forwards" },
      );
      out.onfinish = () => {
        renderTip(el, order[i]);
        el.animate(
          [{ opacity: 0, transform: "translateY(4px)", filter: "blur(2px)" }, { opacity: 1, transform: "none", filter: "none" }],
          { duration: 250, easing: "ease-in-out", fill: "forwards" },
        );
      };
    }
    later(next, TIP_EVERY);
  };
  later(next, TIP_EVERY);
}

/** The happy hop, then the fade. */
function celebrateThenFade(): void {
  if (finished) return;
  finished = true;
  timers.forEach((t) => window.clearTimeout(t));
  const el = document.getElementById("boot");
  if (!el) {
    reveal();
    return;
  }
  const reduce = reduceMotion();
  el.classList.add("is-ready");
  setStatus("All set!");
  setMood("complete");
  window.setTimeout(() => fadeOut(el, reduce), reduce ? 0 : CELEBRATE_FOR);
}

function fadeOut(el: HTMLElement, reduce: boolean): void {
  window.removeEventListener("keydown", skip, { capture: true });
  reveal();
  el.classList.add("is-hiding");
  window.setTimeout(() => el.remove(), reduce ? 0 : FADE + 20);
}

function reveal(): void {
  document.documentElement.classList.add("boot-reveal");
  revealed();
}

/** Click or press a key to skip straight to the end (once the app is ready). */
function skip(): void {
  if (!done || finished) return;
  const el = document.getElementById("boot");
  finished = true;
  timers.forEach((t) => window.clearTimeout(t));
  if (el) fadeOut(el, reduceMotion());
  else reveal();
}

// runs once, as soon as the app's script loads (well before React renders)
const bootEl = document.getElementById("boot");
if (bootEl) {
  startTips();
  later(() => {
    setMood("idle");
    setStatus("Getting your crew ready…");
  }, WAKE_AT - performance.now());
  bootEl.addEventListener("pointerdown", skip);
  window.addEventListener("keydown", skip, { capture: true });
}

/** Change the splash's status line. It only shows if startup takes over 400ms. */
export function bootStatus(text: string): void {
  if (!done) setStatus(text);
}

/**
 * The first real screen has rendered. The splash stays up until SPLASH_FOR
 * (the cat hops for joy for the last CELEBRATE_FOR), then fades and the panes
 * rise in. `celebrate: false` (the sign-in screen) fades it straight away.
 * Safe to call more than once.
 */
export function bootDone({ celebrate = true }: { celebrate?: boolean } = {}): void {
  if (done) return;
  done = true;
  console.info(`boot: app ready ${Math.round(performance.now())}ms after the page started`);
  if (!celebrate || reduceMotion()) {
    finished = true;
    timers.forEach((t) => window.clearTimeout(t));
    const el = document.getElementById("boot");
    if (el) fadeOut(el, reduceMotion());
    else reveal();
    return;
  }
  later(celebrateThenFade, SPLASH_FOR - CELEBRATE_FOR - performance.now());
}

/** True until the app has rendered its first screen. */
export function isBooting(): boolean {
  return !done;
}

/** Resolves when the splash starts fading and the panes may rise in. */
export function whenRevealed(): Promise<void> {
  return revealedPromise;
}
