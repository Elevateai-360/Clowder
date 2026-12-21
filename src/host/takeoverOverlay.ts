/// <reference types="node" />
/**
 * The take-over banner: a small always-on-top strip at the bottom of the
 * screen, shown while an agent waits because the user is using the computer.
 * It never takes focus (so it can't steal the user's typing), lives in
 * Clowder's own process (so the input watcher ignores clicks on it), and has
 * no preload: its buttons are links the main process intercepts.
 */
import { BrowserWindow, screen } from "electron";
import type { TakeoverView } from "./takeover";
import { isVoiceCaptureWindow } from "./voiceListen";
import { isVoicePillWindow } from "./voicePill";
import { isOverlayWindow } from "./overlayWindows";

const WIDTH = 520;
const HEIGHT = 84;
const SCHEME = "clowder-takeover:";

let win: BrowserWindow | null = null;
let ready: Promise<void> | null = null;
let hideTimer: NodeJS.Timeout | undefined;
let command: (cmd: string) => void = () => undefined;
let onBar: () => void = () => undefined;

export function isTakeoverWindow(w: { id: number } | null | undefined): boolean {
  return !!w && !!win && !win.isDestroyed() && w.id === win.id;
}

/** The banner is on screen (or about to be): the voice pill keeps clear of it. */
export function takeoverBarVisible(): boolean {
  return !!win && !win.isDestroyed() && !hideTimer;
}

export function initTakeoverOverlay(o: { command: (cmd: string) => void; onBar: () => void }): void {
  command = o.command;
  onBar = o.onBar;
}

const HTML = `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
  :root {
    --toast-open: 350ms; --toast-close: 250ms; --toast-distance: 16px; --toast-blur: 2px; --toast-scale: 0.97;
    --toast-ease: cubic-bezier(0.22, 1, 0.36, 1);
    --subtle-dur: 455ms; --subtle-distance: 0.14em; --subtle-blur: 0.042em; --subtle-ease: cubic-bezier(0.22, 1, 0.36, 1);
  }
  html, body { margin: 0; height: 100%; background: transparent; overflow: hidden; user-select: none; -webkit-user-select: none; cursor: default; }
  body { display: flex; align-items: flex-end; justify-content: center; padding: 0 12px 12px; box-sizing: border-box;
    font: 13px/18px "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif; color: #efefef; }
  .bar { display: flex; align-items: center; gap: 12px; width: 100%; box-sizing: border-box; padding: 10px 10px 10px 14px;
    background: rgba(28, 28, 30, 0.96); border-radius: 14px; box-shadow: 0 0 0 1px rgba(255,255,255,0.08), 0 12px 32px rgba(0,0,0,0.45); }
  .dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: #f5a524; box-shadow: 0 0 0 4px rgba(245,165,36,0.16); }
  .text { flex: 1; min-width: 0; }
  .title { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sub { color: #a1a1a1; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .btns { display: flex; gap: 6px; flex: none; }
  a { display: inline-flex; align-items: center; height: 30px; padding: 0 11px; border-radius: 8px; font-weight: 500; font-size: 12.5px;
    color: #efefef; text-decoration: none; background: rgba(255,255,255,0.07); transition: background-color 150ms ease-out, transform 150ms ease-out; }
  a:hover { background: rgba(255,255,255,0.13); }
  a:active { transform: scale(0.97); }
  a.primary { background: #1084fe; color: #fff; }
  a.primary:hover { background: #2b93ff; }
  a.quiet { background: transparent; color: #a1a1a1; }
  a.quiet:hover { background: rgba(255,255,255,0.07); color: #efefef; }
  a[hidden] { display: none; }

  /* transitions.dev: toast open / close */
  .t-toast {
    opacity: 0;
    transform: translateY(var(--toast-distance)) scale(var(--toast-scale));
    filter: blur(var(--toast-blur));
    will-change: transform, opacity, filter;
    transition:
      opacity var(--toast-close) var(--toast-ease),
      transform var(--toast-close) var(--toast-ease),
      filter var(--toast-close) var(--toast-ease);
  }
  .t-toast.is-open {
    opacity: 1;
    transform: translateY(0) scale(1);
    filter: blur(0);
    transition:
      opacity var(--toast-open) var(--toast-ease),
      transform var(--toast-open) var(--toast-ease),
      filter var(--toast-open) var(--toast-ease);
  }

  /* transitions.dev: number subtle change */
  .t-subtle-number { display: inline-flex; align-items: baseline; font-variant-numeric: tabular-nums; }
  .t-subtle-slot { position: relative; display: inline-block; }
  .t-subtle-new { display: inline-block; }
  .t-subtle-old { position: absolute; inset: 0; text-align: center; pointer-events: none; }
  .t-subtle-number.is-animating .t-subtle-new { animation: t-subtle-in var(--subtle-dur) var(--subtle-ease) both; }
  .t-subtle-number.is-animating .t-subtle-old { animation: t-subtle-out var(--subtle-dur) var(--subtle-ease) both; }
  @keyframes t-subtle-in {
    from { transform: translateY(calc(var(--subtle-distance) * var(--subtle-dir, 1))); opacity: 0; filter: blur(var(--subtle-blur)); }
  }
  @keyframes t-subtle-out {
    to { transform: translateY(calc(var(--subtle-distance) * var(--subtle-dir, 1) * -1)); opacity: 0; filter: blur(var(--subtle-blur)); }
  }

  @media (prefers-reduced-motion: reduce) {
    .t-toast { transition: none !important; }
    .t-subtle-number .t-subtle-new { animation: none !important; }
    .t-subtle-number .t-subtle-old { display: none; }
  }
</style></head>
<body>
  <div class="bar t-toast" id="bar" role="status" aria-live="polite">
    <span class="dot" aria-hidden="true"></span>
    <div class="text">
      <div class="title" id="title">Paused while you work</div>
      <div class="sub" id="sub"></div>
    </div>
    <div class="btns">
      <a href="${SCHEME}resume" class="primary" id="resume">Resume now</a>
      <a href="${SCHEME}hold" id="hold">Stay paused</a>
      <a href="${SCHEME}stop" class="quiet" id="stop">Stop</a>
    </div>
  </div>
<script>
  const $ = (id) => document.getElementById(id);
  let view = null, tick = 0, shownSecs = null;
  function secsLeft() { return view && view.resumeAt ? Math.max(1, Math.ceil((view.resumeAt - Date.now()) / 1000)) : null; }
  function setNumber(el, next) {
    const prev = el.dataset.v;
    el.dataset.v = String(next);
    el.style.setProperty("--subtle-dir", prev !== undefined && next > Number(prev) ? "1" : "-1");
    el.classList.remove("is-animating");
    el.replaceChildren();
    const slot = document.createElement("span");
    slot.className = "t-subtle-slot";
    if (prev !== undefined && prev !== String(next) && prev.length === String(next).length) {
      const old = document.createElement("span");
      old.className = "t-subtle-old"; old.setAttribute("aria-hidden", "true"); old.textContent = prev;
      slot.appendChild(old);
    }
    const fresh = document.createElement("span");
    fresh.className = "t-subtle-new"; fresh.textContent = String(next);
    slot.appendChild(fresh);
    el.appendChild(slot);
    void el.offsetHeight;
    if (prev !== undefined && prev !== String(next)) el.classList.add("is-animating");
  }
  function paint() {
    if (!view) return;
    const s = secsLeft();
    $("title").textContent = view.waiting > 1 ? view.waiting + " agents paused" : "Paused while you work";
    $("hold").hidden = view.held || s === null;
    $("resume").textContent = view.held || s === null ? "Resume" : "Resume now";
    const sub = $("sub");
    if (s === null) {
      shownSecs = null;
      sub.textContent = view.held ? "Stays paused until you click Resume." : "Click Resume when you're done.";
    } else {
      if (shownSecs === null) {
        sub.replaceChildren(document.createTextNode(view.waiting > 1 ? "They carry on in " : "Carries on in "));
        const n = document.createElement("span"); n.className = "t-subtle-number"; n.id = "n";
        sub.appendChild(n);
        sub.appendChild(document.createTextNode(" s if you stay still"));
      }
      if (shownSecs !== s) setNumber($("n"), s);
      shownSecs = s;
    }
  }
  window.show = (v) => {
    view = v;
    paint();
    requestAnimationFrame(() => $("bar").classList.add("is-open"));
    clearInterval(tick);
    tick = setInterval(paint, 200);
  };
  window.hideBar = () => { clearInterval(tick); $("bar").classList.remove("is-open"); };
</script>
</body></html>`;

function create(): BrowserWindow {
  const w = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    title: "Clowder",
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false },
  });
  w.setAlwaysOnTop(true, "screen-saver");
  w.setMenu(null);
  w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  w.webContents.on("will-navigate", (event, url) => {
    event.preventDefault();
    if (url.startsWith(SCHEME)) command(url.slice(SCHEME.length));
  });
  w.on("closed", () => {
    if (win === w) {
      win = null;
      ready = null;
      onBar();
    }
  });
  // closing Clowder's window takes the banner with it
  for (const other of BrowserWindow.getAllWindows()) if (other !== w && !isVoiceCaptureWindow(other) && !isVoicePillWindow(other) && !isOverlayWindow(other)) other.once("closed", destroyTakeoverOverlay);
  ready = w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(HTML)}`).catch(() => undefined);
  return w;
}

/** bottom centre of the screen the pointer is on, above the taskbar */
function place(w: BrowserWindow): void {
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  w.setBounds({ x: Math.round(area.x + (area.width - WIDTH) / 2), y: Math.round(area.y + area.height - HEIGHT - 16), width: WIDTH, height: HEIGHT });
}

export function showTakeover(view: TakeoverView | null): void {
  if (!view) {
    hideTakeover();
    return;
  }
  clearTimeout(hideTimer);
  hideTimer = undefined;
  if (!win || win.isDestroyed()) win = create();
  const w = win;
  const first = !w.isVisible();
  if (first) {
    place(w);
    onBar();
  }
  void ready?.then(() => {
    if (w.isDestroyed()) return;
    if (!w.isVisible()) w.showInactive();
    void w.webContents.executeJavaScript(`window.show(${JSON.stringify(view)})`).catch(() => undefined);
  });
}

function hideTakeover(): void {
  const w = win;
  if (!w || w.isDestroyed() || !w.isVisible() || hideTimer) return;
  void w.webContents.executeJavaScript("window.hideBar()").catch(() => undefined);
  // the close transition (250 ms) plays before the window goes
  // destroyed rather than hidden, so a left-over window never keeps the app from quitting
  hideTimer = setTimeout(() => {
    hideTimer = undefined;
    if (!w.isDestroyed()) w.destroy();
  }, 280);
}

export function destroyTakeoverOverlay(): void {
  clearTimeout(hideTimer);
  hideTimer = undefined;
  if (win && !win.isDestroyed()) win.destroy();
  win = null;
  ready = null;
}
