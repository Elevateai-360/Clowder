/// <reference types="node" />
/**
 * The quick box: a small text box over any app, opened with a global shortcut (Ctrl+Alt+K), for typing a request
 * to the Chief of Staff without switching to Clowder. Enter sends it to the main window, which posts it in the
 * Chief's current thread; Esc or clicking elsewhere closes it. It has no preload: Enter navigates to a
 * clowder-quick: link the main process intercepts, like the take-over banner's buttons.
 */
import { BrowserWindow, globalShortcut, screen } from "electron";
import { markOverlay } from "./overlayWindows";

export const QUICK_BOX_KEYS = "CommandOrControl+Alt+K";
const WIDTH = 600;
const HEIGHT = 84;
const SCHEME = "clowder-quick:";
const MAX_TEXT = 4000;

let win: BrowserWindow | null = null;
let ready: Promise<void> | null = null;
let registered = false;
let deps: { send: (text: string) => void; chiefName: () => string | undefined } | null = null;

export function initQuickBox(o: { send: (text: string) => void; chiefName: () => string | undefined }): void {
  deps = o;
}

/** Turn the shortcut on or off; true when it is on (false also when another app already uses it). */
export function setQuickBox(on: boolean): boolean {
  if (on && !registered) {
    try {
      registered = globalShortcut.register(QUICK_BOX_KEYS, openQuickBox);
    } catch {
      registered = false;
    }
  } else if (!on && registered) {
    globalShortcut.unregister(QUICK_BOX_KEYS);
    registered = false;
    hideQuickBox();
  }
  return registered;
}

// transitions.dev: modal open/close (scale 0.96, --duration-fast in, --duration-quick out, --ease-smooth-out)
// and text states swap for "Sent to …"
const HTML = (chief: string) => `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
  :root { --duration-quick: 150ms; --duration-fast: 250ms; --ease-smooth-out: cubic-bezier(0.22, 1, 0.36, 1); --scale-large: 0.96; }
  html, body { margin: 0; height: 100%; background: transparent; overflow: hidden; }
  body { display: flex; align-items: center; justify-content: center; padding: 12px; box-sizing: border-box;
    font: 14px/20px "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, sans-serif; color: #efefef; }
  .box { display: flex; align-items: center; gap: 10px; width: 100%; height: 52px; box-sizing: border-box; padding: 0 8px 0 16px;
    background: rgba(28, 28, 30, 0.97); border-radius: 14px; box-shadow: 0 0 0 1px rgba(255,255,255,0.09), 0 16px 40px rgba(0,0,0,0.5);
    opacity: 0; transform: scale(var(--scale-large)); will-change: transform, opacity;
    transition: opacity var(--duration-quick) var(--ease-smooth-out), transform var(--duration-quick) var(--ease-smooth-out); }
  .box.is-open { opacity: 1; transform: scale(1);
    transition: opacity var(--duration-fast) var(--ease-smooth-out), transform var(--duration-fast) var(--ease-smooth-out); }
  .dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: #1084fe; box-shadow: 0 0 0 4px rgba(16,132,254,0.16); }
  input { flex: 1; min-width: 0; height: 100%; border: 0; outline: 0; background: transparent; color: inherit; font: inherit; }
  input::placeholder { color: #8a8a8e; }
  .hint { flex: none; color: #8a8a8e; font-size: 12px; padding: 0 6px; transition: opacity var(--duration-quick) ease-in-out, filter var(--duration-quick) ease-in-out; }
  .hint.is-swapping { opacity: 0; filter: blur(2px); }
  @media (prefers-reduced-motion: reduce) { .box, .box.is-open, .hint { transition: none !important; transform: none; } }
</style></head>
<body>
  <form class="box" id="box" autocomplete="off">
    <span class="dot" aria-hidden="true"></span>
    <input id="q" maxlength="${MAX_TEXT}" aria-label="Ask ${chief}" placeholder="Ask ${chief} to do something…" spellcheck="true">
    <span class="hint" id="hint">Enter to send · Esc to close</span>
  </form>
<script>
  const box = document.getElementById("box"), q = document.getElementById("q"), hint = document.getElementById("hint");
  window.openBox = () => { q.value = ""; hint.textContent = "Enter to send · Esc to close"; box.classList.add("is-open"); q.focus(); };
  window.closeBox = () => box.classList.remove("is-open");
  function swap(text) { hint.classList.add("is-swapping"); setTimeout(() => { hint.textContent = text; hint.classList.remove("is-swapping"); }, 150); }
  box.addEventListener("submit", (e) => {
    e.preventDefault();
    const v = q.value.trim();
    if (!v) return;
    q.value = "";
    swap("Sent");
    location.href = "${SCHEME}send?" + encodeURIComponent(v);
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") location.href = "${SCHEME}close"; });
</script>
</body></html>`;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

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
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    title: "Clowder",
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true, backgroundThrottling: false },
  });
  markOverlay(w);
  w.setAlwaysOnTop(true, "pop-up-menu");
  w.setMenu(null);
  w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  w.webContents.on("will-navigate", (event, url) => {
    event.preventDefault();
    if (url.startsWith(`${SCHEME}send?`)) {
      let text = "";
      try {
        text = decodeURIComponent(url.slice(`${SCHEME}send?`.length)).trim().slice(0, MAX_TEXT);
      } catch {
        /* a broken link sends nothing */
      }
      if (text) deps?.send(text);
      // "Sent" shows for a moment, then the box goes
      setTimeout(hideQuickBox, 450);
    } else if (url === `${SCHEME}close`) hideQuickBox();
  });
  w.on("blur", hideQuickBox);
  w.on("closed", () => {
    if (win === w) {
      win = null;
      ready = null;
    }
  });
  ready = w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(HTML(esc(deps?.chiefName() || "your Chief of Staff")))}`).catch(() => undefined);
  return w;
}

/** upper middle of the screen the pointer is on */
function place(w: BrowserWindow): void {
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  w.setBounds({ x: Math.round(area.x + (area.width - WIDTH) / 2), y: Math.round(area.y + area.height * 0.22), width: WIDTH, height: HEIGHT });
}

export function openQuickBox(): void {
  // a renamed Chief shows next time: the page is made with the name
  if (win && !win.isDestroyed() && !win.isVisible()) {
    win.destroy();
    win = null;
  }
  if (!win || win.isDestroyed()) win = create();
  const w = win;
  place(w);
  void ready?.then(() => {
    if (w.isDestroyed()) return;
    w.show();
    w.focus();
    void w.webContents.executeJavaScript("window.openBox()").catch(() => undefined);
  });
}

export function hideQuickBox(): void {
  const w = win;
  if (!w || w.isDestroyed() || !w.isVisible()) return;
  void w.webContents.executeJavaScript("window.closeBox()").catch(() => undefined);
  // the close transition (150 ms) plays first
  setTimeout(() => {
    if (!w.isDestroyed()) w.hide();
  }, 160);
}

export function destroyQuickBox(): void {
  if (registered) {
    try {
      globalShortcut.unregister(QUICK_BOX_KEYS);
    } catch {
      /* quitting */
    }
    registered = false;
  }
  if (win && !win.isDestroyed()) win.destroy();
  win = null;
  ready = null;
}
