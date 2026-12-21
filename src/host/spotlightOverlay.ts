/// <reference types="node" />
/**
 * The follow-along ring: a click-through, never-focused window drawn around the control (or point) an agent is
 * about to use on This PC. It is taken away before the action itself, so it is never in a vision picture, never
 * under the pointer, and never in the way of the helper's "is this Clowder's own window?" checks.
 */
import { BrowserWindow, screen } from "electron";
import { markOverlay } from "./overlayWindows";
import type { Pt, Rect } from "./visionGeometry";

/** room around the control for the ring and its glow (DIP) */
const PAD = 8;
/** a point target gets a ring this wide (DIP) */
const DOT = 40;

let win: BrowserWindow | null = null;
let ready: Promise<void> | null = null;

// transitions.dev motion tokens: --duration-fast 250ms, --ease-smooth-out, a small settle-in scale
const HTML = `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
  :root { --duration-fast: 250ms; --ease-smooth-out: cubic-bezier(0.22, 1, 0.36, 1); --ring: #1084fe; }
  html, body { margin: 0; height: 100%; background: transparent; overflow: hidden; }
  .ring { position: absolute; inset: ${PAD / 2}px; border: 2px solid var(--ring); border-radius: 8px;
    box-shadow: 0 0 0 3px rgba(16, 132, 254, 0.22), 0 0 18px rgba(16, 132, 254, 0.35);
    opacity: 0; transform: scale(1.06); will-change: transform, opacity;
    transition: opacity var(--duration-fast) var(--ease-smooth-out), transform var(--duration-fast) var(--ease-smooth-out); }
  .ring.dot { border-radius: 50%; }
  .ring.is-open { opacity: 1; transform: scale(1); }
  @media (prefers-reduced-motion: reduce) { .ring { transition: none !important; transform: none; } }
</style></head>
<body><div class="ring" id="r"></div>
<script>
  const r = document.getElementById("r");
  window.ring = (dot) => { r.classList.toggle("dot", !!dot); r.classList.remove("is-open"); void r.offsetWidth; r.classList.add("is-open"); };
  window.unring = () => r.classList.remove("is-open");
</script></body></html>`;

function create(): BrowserWindow {
  const w = new BrowserWindow({
    width: DOT,
    height: DOT,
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
  markOverlay(w);
  w.setAlwaysOnTop(true, "screen-saver");
  w.setIgnoreMouseEvents(true);
  w.setMenu(null);
  w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  w.webContents.on("will-navigate", (e) => e.preventDefault());
  w.on("closed", () => {
    if (win === w) {
      win = null;
      ready = null;
    }
  });
  ready = w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(HTML)}`).catch(() => undefined);
  return w;
}

const isRect = (t: Rect | Pt): t is Rect => "w" in t && "h" in t;

/** Screen px (physical on Windows) → the window's bounds in DIP, padded for the ring. */
function bounds(t: Rect | Pt): Electron.Rectangle {
  const win32 = process.platform === "win32";
  if (isRect(t)) {
    const r = win32 ? screen.screenToDipRect(null, { x: t.x, y: t.y, width: t.w, height: t.h }) : { x: t.x, y: t.y, width: t.w, height: t.h };
    return { x: Math.round(r.x - PAD), y: Math.round(r.y - PAD), width: Math.round(r.width + PAD * 2), height: Math.round(r.height + PAD * 2) };
  }
  const p = win32 ? screen.screenToDipPoint({ x: t.x, y: t.y }) : t;
  return { x: Math.round(p.x - DOT / 2), y: Math.round(p.y - DOT / 2), width: DOT, height: DOT };
}

/** Show the ring on a control or point (screen px). Throws when it can't, so the caller doesn't wait for nothing. */
export async function showSpotlight(t: Rect | Pt): Promise<void> {
  const b = bounds(t);
  if (!(b.width > 0 && b.height > 0) || b.width > 4000 || b.height > 4000) throw new Error("no place for the ring");
  if (!win || win.isDestroyed()) win = create();
  const w = win;
  await ready;
  if (w.isDestroyed()) throw new Error("ring window gone");
  w.setBounds(b);
  if (!w.isVisible()) w.showInactive();
  await w.webContents.executeJavaScript(`window.ring(${isRect(t) ? "false" : "true"})`);
}

/** Take the ring away now (before the action runs). */
export async function hideSpotlight(): Promise<void> {
  const w = win;
  if (!w || w.isDestroyed() || !w.isVisible()) return;
  await w.webContents.executeJavaScript("window.unring()").catch(() => undefined);
  w.hide();
  // let the window really leave the screen before the click or picture
  await new Promise<void>((r) => setTimeout(r, 30));
}

export function destroySpotlight(): void {
  if (win && !win.isDestroyed()) win.destroy();
  win = null;
  ready = null;
}
