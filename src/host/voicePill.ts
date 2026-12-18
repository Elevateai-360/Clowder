/// <reference types="node" />
/**
 * The voice pill: a small always-on-top strip that shows what "Hey Chief" is doing. Like the take-over
 * banner it never takes focus and has no preload; its one button is a link the main process intercepts.
 * The wake word shows it at once; after that the page says what it shows (src/state/voiceBridge.ts).
 * Electron is loaded lazily so the pure parts (and their check) run under plain node.
 */
import type { BrowserWindow } from "electron";
import type { PillView } from "../lib/voicePill";
import { PILL_HTML, PILL_SCHEME } from "./voicePillHtml";

/** After the engine is done, how long the page has to say what comes next before the pill goes. */
const PAGE_WAIT_MS = 3000;

/* ------------------------------------------------------------------ pure */

/** What the pill shows, from the engine, the page and the lock screen. */
export class PillState {
  private view: PillView | null = null;
  private isLocked = false;
  private cancelWait: (() => void) | null = null;

  constructor(
    private readonly o: {
      setTimer: (fn: () => void, ms: number) => () => void;
      onShow: (v: PillView | null) => void;
      onActive?: (on: boolean) => void;
    },
  ) {}

  /** A voice conversation is under way, even if the lock screen hides it. */
  get active(): boolean {
    return this.view !== null;
  }
  get shown(): PillView | null {
    return this.isLocked ? null : this.view;
  }

  wake(): void {
    this.set({ kind: "listening" });
  }
  page(v: PillView | null): void {
    this.set(v);
  }
  /** The request was heard and the cloud is working out its words. Only while a conversation is shown. */
  understanding(): void {
    if (this.view) this.set({ kind: "working", text: "Understanding…", compact: false });
  }
  /** The engine heard something, or nothing, or stopped. A page that is gone must not leave the pill up. */
  ended(): void {
    if (!this.view) return;
    this.cancelWait?.();
    this.cancelWait = this.o.setTimer(() => this.set(null), PAGE_WAIT_MS);
  }
  locked(on: boolean): void {
    if (on === this.isLocked) return;
    this.isLocked = on;
    if (this.view) this.o.onShow(this.shown);
  }

  private set(v: PillView | null): void {
    this.cancelWait?.();
    this.cancelWait = null;
    const was = this.view;
    this.view = v;
    if (!was && !v) return;
    if (!this.isLocked) this.o.onShow(v);
    if (!!was !== !!v) this.o.onActive?.(!!v);
  }
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
const WIDTH = 520;
const HEIGHT = 92; // a question on three lines
export const PILL_GAP = 16;
/** the take-over banner's height plus its own gap, and 8 px between the two */
const ABOVE_BANNER = 84 + 16 + 8;

/** Bottom centre of a screen's work area; above the take-over banner when that shows. */
export function pillBounds(area: Rect, bannerVisible: boolean): Rect {
  const width = Math.min(WIDTH, area.width);
  const bottom = area.y + area.height - (bannerVisible ? ABOVE_BANNER : PILL_GAP);
  return { x: Math.round(area.x + (area.width - width) / 2), y: Math.round(bottom - HEIGHT), width, height: HEIGHT };
}

/* ---------------------------------------------------------------- window */

interface Deps {
  /** the "Show on screen" switch */
  enabled: () => boolean;
  bannerVisible: () => boolean;
  onStop: () => void;
  onActive: (on: boolean) => void;
}

let deps: Deps | null = null;
let win: BrowserWindow | null = null;
let ready: Promise<void> | null = null;
let hideTimer: NodeJS.Timeout | undefined;
let pointerTimer: NodeJS.Timeout | undefined;
/** Hey Chief is listening: the window is kept ready, so a wake shows it without waiting for it to load */
let warm = false;
let wokeAt = 0;
let pillMs: number | undefined;

const state = new PillState({
  setTimer: (fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return () => clearTimeout(t);
  },
  onShow: () => render(),
  onActive: (on) => deps?.onActive(on),
});

function electron(): typeof import("electron") {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require("electron") as typeof import("electron");
}

export function initVoicePill(d: Deps): void {
  deps = d;
}

export function isVoicePillWindow(w: { id: number } | null | undefined): boolean {
  return !!w && !!win && !win.isDestroyed() && w.id === win.id;
}

function create(): BrowserWindow {
  const { BrowserWindow } = electron();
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
    if (url === `${PILL_SCHEME}stop`) deps?.onStop();
  });
  w.webContents.on("render-process-gone", () => {
    if (!w.isDestroyed()) w.destroy();
  });
  w.on("closed", () => {
    if (win !== w) return;
    win = null;
    ready = null;
  });
  ready = w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PILL_HTML)}`).catch(() => undefined);
  return w;
}

/**
 * The window is bigger than the pill, and Windows gives it every click inside its bounds. So clicks pass
 * through it to the app below, except while the pointer is on a pill that has a Stop button.
 */
function watchPointer(w: BrowserWindow): void {
  if (pointerTimer) return;
  let over = false;
  w.setIgnoreMouseEvents(true);
  pointerTimer = setInterval(() => {
    if (w.isDestroyed() || !w.isVisible()) {
      clearInterval(pointerTimer);
      pointerTimer = undefined;
      return;
    }
    const at = electron().screen.getCursorScreenPoint();
    const b = w.getBounds();
    const x = at.x - b.x;
    const y = at.y - b.y;
    const near = x >= 0 && y >= 0 && x < b.width && y < b.height;
    if (!near && !over) return;
    void page(w, `!!document.elementFromPoint(${x}, ${y})?.closest(".pill.is-open[data-stop]")`).then((hit) => {
      if (w.isDestroyed() || (hit === true) === over) return;
      over = hit === true;
      w.setIgnoreMouseEvents(!over);
    });
  }, 80);
}

function page(w: BrowserWindow, code: string): Promise<unknown> {
  return w.webContents.executeJavaScript(code).catch(() => undefined);
}

function render(): void {
  const v = deps?.enabled() ? state.shown : null;
  if (!v) return hide();
  clearTimeout(hideTimer);
  hideTimer = undefined;
  if (!win || win.isDestroyed()) win = create();
  const w = win;
  void ready?.then(async () => {
    // a newer view (or none) took over while the window was loading
    if (w.isDestroyed() || state.shown !== v || !deps?.enabled()) return;
    if (!w.isVisible()) {
      const { screen } = electron();
      w.setBounds(pillBounds(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea, deps.bannerVisible()));
      w.showInactive();
      watchPointer(w);
    }
    await page(w, `window.show(${JSON.stringify(v)})`);
    if (wokeAt) {
      pillMs = Date.now() - wokeAt;
      wokeAt = 0;
    }
  });
}

function hide(): void {
  wokeAt = 0;
  const w = win;
  if (!w || w.isDestroyed() || hideTimer) return;
  if (!w.isVisible()) {
    if (!warm) w.destroy();
    return;
  }
  void page(w, "window.hidePill()");
  // the close transition (250 ms) plays before the window goes
  hideTimer = setTimeout(() => {
    hideTimer = undefined;
    if (w.isDestroyed()) return;
    if (warm) w.hide();
    else w.destroy();
  }, 280);
}

/** The take-over banner came or went: move out of its way. */
export function placeVoicePill(): void {
  if (!win || win.isDestroyed() || !win.isVisible()) return;
  win.setBounds(pillBounds(electron().screen.getDisplayMatching(win.getBounds()).workArea, deps?.bannerVisible() ?? false));
}

/** Listening started or stopped, or the "Show on screen" switch changed. */
export function warmVoicePill(listening: boolean): void {
  warm = listening && !!deps?.enabled();
  if (warm && (!win || win.isDestroyed())) win = create();
  render();
}

export function pillWake(): void {
  wokeAt = Date.now();
  pillMs = undefined;
  state.wake();
}
export function pillUnderstanding(): void {
  state.understanding();
}
export function pillEnded(): void {
  state.ended();
}
export function pillPage(v: PillView | null): void {
  state.page(v);
}
export function pillLocked(on: boolean): void {
  state.locked(on);
}
export function pillActive(): boolean {
  return state.active;
}
/** Wake word → pill on screen, for the latest wake; once. */
export function takePillMs(): number | undefined {
  const ms = pillMs;
  pillMs = undefined;
  return ms;
}

/** The app window closed, or we're quitting: a left-over window would keep the app running. */
export function destroyVoicePill(): void {
  warm = false;
  state.page(null);
  clearTimeout(hideTimer);
  hideTimer = undefined;
  if (win && !win.isDestroyed()) win.destroy();
  win = null;
  ready = null;
  clearInterval(pointerTimer);
  pointerTimer = undefined;
}

const KINDS = ["listening", "yourTurn", "missed", "stopped", "thinking", "speaking", "asking", "working"];

/** A view sent by the page, or null when it isn't one. */
export function validPillView(raw: unknown): PillView | null {
  if (!raw || typeof raw !== "object") return null;
  const { kind, text, compact } = raw as Record<string, unknown>;
  if (typeof kind !== "string" || !KINDS.includes(kind)) return null;
  if (kind === "listening" || kind === "yourTurn" || kind === "missed" || kind === "stopped") return { kind };
  if (typeof text !== "string") return null;
  const t = text.slice(0, 200);
  return kind === "working" ? { kind, text: t, compact: compact === true } : { kind: kind as "thinking" | "speaking" | "asking", text: t };
}
