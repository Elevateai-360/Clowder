/// <reference types="node" />
/**
 * Take over and resume, for "This PC" computer use.
 *
 * When the user moves the mouse or types in another app while an agent works
 * on their screen, the agent's next click, key or typing waits. It carries on
 * after the user has been still for a few seconds (the setting), or only when
 * they click Resume.
 *
 * Input is noticed by a watcher that runs only while an agent uses This PC (or, for Esc twice
 * alone, while "Hey Chief" is in use). With
 * the key watch on (the default), it gets a copy of keyboard and mouse input and
 * notices only that a key was pressed (and whether it was Esc), never which one;
 * it can tell the user's real keys from the agent's simulated ones, so typing
 * pauses the agent even mid-action, and Esc pressed twice stops it. With it off,
 * Windows' last-input time is polled and no key is ever seen. Input aimed at
 * Clowder's own windows doesn't count: typing a message to the agent or clicking
 * Allow on its approval card must not pause it. Input of unknown origin during
 * the agent's own action is taken for the agent's.
 */
import { DEFAULT_FOLLOW_ALONG, validFollowAlong, type FollowAlong } from "./followAlong";
import { app } from "electron";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { noteSpoiled } from "./judgeView";
import fs from "node:fs";
import path from "node:path";
import { logHelperStderr, macHelperPath } from "./macHelper";

/** seconds of stillness before carrying on; 0 = only when the user clicks Resume */
export type ResumeAfter = 0 | 3 | 5 | 10;
export const RESUME_CHOICES: readonly ResumeAfter[] = [3, 5, 10, 0];
export const DEFAULT_RESUME_AFTER: ResumeAfter = 3;

export function validResumeAfter(v: unknown): ResumeAfter {
  return RESUME_CHOICES.includes(v as ResumeAfter) ? (v as ResumeAfter) : DEFAULT_RESUME_AFTER;
}

/** What the banner shows. */
export interface TakeoverView {
  /** how many runs are held because the user is using the computer */
  waiting: number;
  /** when it carries on by itself (epoch ms), or null when it waits for Resume */
  resumeAt: number | null;
  /** the user chose Stay paused */
  held: boolean;
}

export interface WaitResult {
  /** how long the action was held; 0 means it ran straight away */
  waitedMs: number;
  /** the user pressed Stop on the banner */
  stopped: boolean;
}

/**
 * Input that arrives just after a click on Resume or Allow is the tail of the
 * same hand movement (the poll reports it up to ~100 ms late), not new use.
 */
const GRACE_MS = 300;
/** after an agent action ends, its own input may still be reported for a moment */
const SELF_TAIL_MS = 400;

interface Waiter {
  runId: string;
  wake: () => void;
}

export class Takeover {
  private lastInput = 0;
  /** input at or before this time no longer counts */
  private mark = 0;
  private held = false;
  private stopRequested = new Set<string>();
  /** the agent's own action is running: keys (typing, shortcuts) or pointer (a click that may move the mouse) */
  private busyKeys = 0;
  private busyPointer = 0;
  private keysUntil = 0;
  private pointerUntil = 0;
  private waiters = new Set<Waiter>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private shown = false;

  constructor(
    private readonly o: {
      now?: () => number;
      resumeAfter: () => ResumeAfter;
      onView: (v: TakeoverView | null) => void;
      onStop?: (runIds: string[]) => void;
    },
  ) {}

  private now(): number {
    return this.o.now ? this.o.now() : Date.now();
  }

  /**
   * The watcher saw input outside Clowder: "move" when the pointer moved,
   * "other" for keys, clicks and scrolling. The agent's typing never moves the
   * pointer, so moving the mouse still counts while it types.
   *
   * `real` means the input came from a physical keyboard or mouse (the raw-input
   * key watch can tell): it always counts, even during the agent's own action.
   */
  input(kind: "move" | "other" = "other", real = false): void {
    const t = this.now();
    // the agent's own click or keystrokes, not the user
    if (!real && (this.busyPointer > 0 || t < this.pointerUntil)) return;
    if (!real && kind === "other" && (this.busyKeys > 0 || t < this.keysUntil)) return;
    this.lastInput = t;
    noteSpoiled(); // the user may have changed what's on screen: the risk judge won't trust an older read
    this.update();
  }

  /** Resume now (banner button). */
  resume(): void {
    this.mark = this.now() + GRACE_MS;
    this.held = false;
    this.update();
  }

  /** Stay paused (banner button): only Resume lets the agent carry on. */
  hold(): void {
    if (!this.paused()) return;
    this.held = true;
    this.update();
  }

  /** Stop (banner button): end every run that is waiting. */
  stop(): void {
    const ids = [...new Set([...this.waiters].map((w) => w.runId))];
    for (const id of ids) this.stopRequested.add(id);
    this.held = false;
    this.mark = this.now() + GRACE_MS;
    for (const w of [...this.waiters]) w.wake();
    if (ids.length) this.o.onStop?.(ids);
    this.update();
  }

  /** The user just approved a screen action: that click means "do it now". */
  approved(): void {
    this.mark = Math.max(this.mark, this.now() + GRACE_MS);
    this.held = false;
    this.update();
  }

  paused(): boolean {
    if (this.lastInput <= this.mark) return false;
    const after = this.o.resumeAfter() * 1000;
    if (this.held || after === 0) return true;
    return this.now() - this.lastInput < after;
  }

  private resumeAt(): number | null {
    const after = this.o.resumeAfter() * 1000;
    if (this.held || after === 0) return null;
    return this.lastInput + after;
  }

  view(): TakeoverView | null {
    if (!this.waiters.size || !this.paused()) return null;
    return { waiting: new Set([...this.waiters].map((w) => w.runId)).size, resumeAt: this.resumeAt(), held: this.held };
  }

  /**
   * Hold an agent's screen action while the user is using the computer.
   * Resolves at once when they aren't.
   */
  async wait(runId: string, signal?: AbortSignal): Promise<WaitResult> {
    if (!this.paused() || signal?.aborted) return { waitedMs: 0, stopped: false };
    const started = this.now();
    while (this.paused() && !signal?.aborted && !this.stopRequested.has(runId)) {
      await new Promise<void>((resolve) => {
        const w: Waiter = {
          runId,
          wake: () => {
            this.waiters.delete(w);
            signal?.removeEventListener("abort", w.wake);
            resolve();
          },
        };
        this.waiters.add(w);
        signal?.addEventListener("abort", w.wake, { once: true });
        this.update();
      });
    }
    const stopped = this.stopRequested.delete(runId);
    this.update();
    return { waitedMs: Math.max(1, this.now() - started), stopped };
  }

  /** Run an agent's own action: matching input during it (and just after) is the agent's. */
  async acting<T>(kind: "keys" | "pointer", fn: () => Promise<T>): Promise<T> {
    if (kind === "keys") this.busyKeys += 1;
    else this.busyPointer += 1;
    try {
      return await fn();
    } finally {
      const until = this.now() + SELF_TAIL_MS;
      if (kind === "keys") {
        this.busyKeys -= 1;
        this.keysUntil = until;
      } else {
        this.busyPointer -= 1;
        this.pointerUntil = until;
      }
    }
  }

  /** The delay setting changed: recheck with it. */
  refresh(): void {
    this.update();
  }

  /** Recheck: wake waiters when the pause ended, keep the banner current. */
  private update(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.paused()) {
      for (const w of [...this.waiters]) w.wake();
    } else {
      const at = this.resumeAt();
      if (at !== null && this.waiters.size) this.timer = setTimeout(() => this.update(), Math.max(10, at - this.now()));
    }
    const v = this.view();
    if (v || this.shown) this.o.onView(v);
    this.shown = !!v;
  }

  /** for the watcher's idle check */
  hasWaiters(): boolean {
    return this.waiters.size > 0;
  }

  dispose(): void {
    clearTimeout(this.timer);
    for (const w of [...this.waiters]) w.wake();
  }
}

/** the second Esc must come within this long of the first */
export const ESC_TWICE_MS = 600;

/** Turns reported real Esc presses into "Esc pressed twice". */
export class EscTwice {
  /** time of the press waiting for its partner */
  private first: number | null = null;

  constructor(
    private readonly windowMs = ESC_TWICE_MS,
    private readonly now: () => number = Date.now,
  ) {}

  /** A real Esc key-down: true when it completes a pair. */
  press(): boolean {
    const t = this.now();
    if (this.first !== null && t - this.first <= this.windowMs) {
      this.first = null;
      return true;
    }
    this.first = t;
    return false;
  }
}

/* ------------------------------------------------------------ the watcher */

/*
 * The watcher, one PowerShell process while an agent uses This PC.
 *
 * Mode "raw" (the key watch): a hidden message-only window gets a copy of keyboard and mouse
 * input (raw input, RIDEV_INPUTSINK). Per event it reads only: did it come from a device (the
 * agent's simulated keys and clicks have none), keyboard or mouse, key down or up, and whether
 * the key is Esc. It never reads or writes which key it was. The 100 ms poll stays as a backstop
 * for input raw input can't see (an elevated window in front, the secure desktop).
 * Mode "poll": today's behaviour, the poll only.
 *
 * Output, one token per line:
 *   k  real key-down outside Clowder (at most one per 100 ms)
 *   e  real Esc key-down after an Esc key-up, in any window
 *   c  real mouse button or wheel outside Clowder
 *   m  pointer moved outside Clowder (raw: the real mouse, at most one per 100 ms; poll: as today)
 *   u  key or click with no device outside Clowder (at most one per 100 ms)
 *   p  raw mode: the poll saw the pointer move with no real mouse behind it (touch, pen, remote control)
 *   i  other input the poll saw (raw: only when no real device was behind it)
 * Poll mode runs POLL_SCRIPT, which has no raw input in it at all, so it works wherever it did before.
 */
const WATCH_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -ReferencedAssemblies System.Windows.Forms @"
using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;
public static class ClowderIdle {
  [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO p);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  public static uint Tick() { var i = new LASTINPUTINFO(); i.cbSize = (uint)Marshal.SizeOf(i); GetLastInputInfo(ref i); return i.dwTime; }
  static int lastX = int.MinValue, lastY = int.MinValue;
  static bool Ours(IntPtr h, int self) { if (h == IntPtr.Zero) return false; uint p; GetWindowThreadProcessId(h, out p); return p == self; }
  // keys go to the window in front, mouse input to the one under the pointer
  public static bool FrontIsOurs(int self) { return Ours(GetForegroundWindow(), self); }
  public static bool PointerIsOurs(int self) { POINT pt; GetCursorPos(out pt); return Ours(GetAncestor(WindowFromPoint(pt), 2), self); }
  // "m" pointer moved, "i" other input, "" aimed at Clowder (or nothing new)
  public static string Kind(int self) {
    POINT pt; GetCursorPos(out pt);
    bool moved = pt.X != lastX || pt.Y != lastY;
    lastX = pt.X; lastY = pt.Y;
    if (moved) return Ours(GetAncestor(WindowFromPoint(pt), 2), self) ? "" : "m";
    return Ours(GetForegroundWindow(), self) ? "" : "i";
  }
}
public class ClowderWatch : NativeWindow {
  [StructLayout(LayoutKind.Sequential)] struct RAWINPUTDEVICE { public ushort UsagePage; public ushort Usage; public uint Flags; public IntPtr Target; }
  [StructLayout(LayoutKind.Sequential)] struct RAWINPUTHEADER { public uint Type; public uint Size; public IntPtr Device; public IntPtr WParam; }
  [DllImport("user32.dll", SetLastError = true)] static extern bool RegisterRawInputDevices(RAWINPUTDEVICE[] d, uint n, uint size);
  [DllImport("user32.dll")] static extern uint GetRawInputData(IntPtr h, uint cmd, IntPtr data, ref uint size, uint headerSize);
  const int RATE_MS = 100;
  const uint AGENT_TAG = 0x434C4457;
  readonly int self;
  readonly bool raw;
  uint lastTick;
  bool sawRaw, escDown;
  int lastK = int.MinValue, lastM = int.MinValue, lastU = int.MinValue, lastC = int.MinValue;
  Timer poll;

  public ClowderWatch(int self, bool wantRaw) {
    this.self = self;
    bool ok = false;
    if (wantRaw) {
      try {
        var cp = new CreateParams();
        cp.Parent = new IntPtr(-3); // message-only: never shown
        CreateHandle(cp);
        var devs = new RAWINPUTDEVICE[2];
        devs[0].UsagePage = 1; devs[0].Usage = 6; devs[0].Flags = 0x100; devs[0].Target = Handle; // keyboard
        devs[1].UsagePage = 1; devs[1].Usage = 2; devs[1].Flags = 0x100; devs[1].Target = Handle; // mouse
        ok = RegisterRawInputDevices(devs, 2, (uint)Marshal.SizeOf(typeof(RAWINPUTDEVICE)));
      } catch { ok = false; }
      if (!ok) Emit("fallback");
    }
    raw = ok;
    ClowderIdle.Kind(self);
    lastTick = ClowderIdle.Tick();
    poll = new Timer();
    poll.Interval = 100;
    poll.Tick += delegate { Poll(); };
    poll.Start();
    Emit(raw ? "ready raw" : "ready poll");
  }

  static void Emit(string s) {
    try { Console.Out.WriteLine(s); Console.Out.Flush(); } catch { Environment.Exit(0); } // Clowder went away
  }

  static bool Due(ref int last) {
    int t = Environment.TickCount;
    if (last != int.MinValue && unchecked(t - last) < RATE_MS) return false;
    last = t;
    return true;
  }

  void Poll() {
    try {
      uint t = ClowderIdle.Tick();
      if (t == lastTick) return;
      lastTick = t;
      bool seen = sawRaw;
      sawRaw = false;
      if (raw) {
        if (seen) return;
        string pk = ClowderIdle.Kind(self);
        if (pk == "m") Emit("p"); else if (pk == "i") Emit("i");
        return;
      }
      string k = ClowderIdle.Kind(self);
      if (k != "") Emit(k);
    } catch { }
  }

  protected override void WndProc(ref Message m) {
    if (m.Msg == 0x00FF) {
      try { Read(m.LParam); } catch { }
    }
    base.WndProc(ref m);
  }

  void Read(IntPtr handle) {
    uint size = 0;
    uint hs = (uint)Marshal.SizeOf(typeof(RAWINPUTHEADER));
    GetRawInputData(handle, 0x10000003, IntPtr.Zero, ref size, hs);
    if (size == 0) return;
    IntPtr buf = Marshal.AllocHGlobal((int)size);
    try {
      if (GetRawInputData(handle, 0x10000003, buf, ref size, hs) != size) return;
      var h = (RAWINPUTHEADER)Marshal.PtrToStructure(buf, typeof(RAWINPUTHEADER));
      IntPtr body = new IntPtr(buf.ToInt64() + hs);
      bool real = h.Device != IntPtr.Zero;
      // input with no device (the agent's, touch, pen, remote control) is left to the poll, as today
      if (real) sawRaw = true;
      if (h.Type == 1) { // keyboard: flags at +2, virtual key at +6; only "is it Esc" is kept
        bool up = (Marshal.ReadInt16(body, 2) & 1) != 0;
        bool isEsc = (ushort)Marshal.ReadInt16(body, 6) == 0x1B;
        if (!real) { if (!up && !ClowderIdle.FrontIsOurs(self) && Due(ref lastU)) Emit("u"); return; }
        if (isEsc) {
          if (up) escDown = false;
          else if (!escDown) { escDown = true; Emit("e"); }
        }
        if (!up && !ClowderIdle.FrontIsOurs(self) && Due(ref lastK)) Emit("k");
      } else if (h.Type == 0) { // mouse: button flags at +4 (0 = movement only), extra information at +20
        bool button = Marshal.ReadInt16(body, 4) != 0;
        // the agent's own SendInput, tagged "CLDW" (see computer.ts): not the user's, nothing to report
        if (!real && (uint)Marshal.ReadInt32(body, 20) == AGENT_TAG) return;
        if (!real) { if (button && !ClowderIdle.PointerIsOurs(self) && Due(ref lastU)) Emit("u"); return; }
        if (button) { if (!ClowderIdle.PointerIsOurs(self) && Due(ref lastC)) Emit("c"); }
        else if (!ClowderIdle.PointerIsOurs(self) && Due(ref lastM)) Emit("m");
      }
    } finally { Marshal.FreeHGlobal(buf); }
  }
}
"@
$w = New-Object ClowderWatch([int]$args[0], ($args[1] -eq 'raw'))
[System.Windows.Forms.Application]::Run()
`;

/** The watcher without the key watch: today's poll only ("m" pointer moved, "i" other input). */
const POLL_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class ClowderIdle {
  [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO p);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  public static uint Tick() { var i = new LASTINPUTINFO(); i.cbSize = (uint)Marshal.SizeOf(i); GetLastInputInfo(ref i); return i.dwTime; }
  static int lastX = int.MinValue, lastY = int.MinValue;
  static bool Ours(IntPtr h, int self) { if (h == IntPtr.Zero) return false; uint p; GetWindowThreadProcessId(h, out p); return p == self; }
  // mouse input goes to the window under the pointer, keys to the one in front
  // "m" pointer moved, "i" other input, "" aimed at Clowder (or nothing new)
  public static string Kind(int self) {
    POINT pt; GetCursorPos(out pt);
    bool moved = pt.X != lastX || pt.Y != lastY;
    lastX = pt.X; lastY = pt.Y;
    if (moved) return Ours(GetAncestor(WindowFromPoint(pt), 2), self) ? "" : "m";
    return Ours(GetForegroundWindow(), self) ? "" : "i";
  }
}
"@
$self = [int]$args[0]
[void][ClowderIdle]::Kind($self)
$last = [ClowderIdle]::Tick()
[Console]::Out.WriteLine('ready poll'); [Console]::Out.Flush()
while ($true) {
  Start-Sleep -Milliseconds 100
  $t = [ClowderIdle]::Tick()
  if ($t -ne $last) {
    $last = $t
    $k = [ClowderIdle]::Kind($self)
    if ($k) { [Console]::Out.WriteLine($k); [Console]::Out.Flush() }
  }
}
`;

/** the watcher's PowerShell source: "raw" with the key watch, "poll" without (for the checks) */
export function watchScript(mode: "raw" | "poll" = "raw"): string {
  return mode === "raw" ? WATCH_SCRIPT : POLL_SCRIPT;
}

/**
 * One watcher's lines. After "fallback" the watcher is poll-only, so its "m" may be the agent's own
 * click and must follow today's rules.
 * `onScreen`: an agent is using This PC. Without one (Hey Chief only) the user's typing is nobody's business:
 * only Esc twice counts.
 */
export function watcherSession(mode: "raw" | "poll", t: Takeover, esc: EscTwice, onScreen: () => boolean = () => true): (line: string) => "esc-twice" | "fallback" | null {
  let m = mode;
  return (line) => {
    if (!onScreen() && /^[kcmpui]$/.test(line.trim())) return null;
    const r = watcherLine(line, m, t, esc);
    if (r === "fallback") m = "poll";
    return r;
  };
}

/** A raw watcher that died before it was ready (blocked or broken on this PC): watch with the poll instead. */
export function afterWatcherExit(mode: "raw" | "poll", ready: boolean): "poll" | null {
  return mode === "raw" && !ready ? "poll" : null;
}

/**
 * The Mac raw watcher fell back to the poll (no Accessibility yet) and then ended cleanly: it does
 * that once Accessibility is granted, so start a fresh raw watcher. Only then, and only while a
 * watch is still wanted, so a helper that keeps failing isn't restarted in a loop.
 */
export function restartAfterFallback(o: {
  platform: NodeJS.Platform;
  mode: "raw" | "poll";
  fellBack: boolean;
  exitCode: number | null;
  wanted: boolean;
}): boolean {
  return o.platform === "darwin" && o.mode === "raw" && o.fellBack && o.exitCode === 0 && o.wanted;
}

/**
 * Apply one line from the watcher to the core. Real keys and clicks always count; input of
 * unknown origin and the poll keep today's rules. Says when Esc was pressed twice, or when raw
 * input couldn't be set up.
 */
export function watcherLine(line: string, mode: "raw" | "poll", t: Takeover, esc: EscTwice): "esc-twice" | "fallback" | null {
  switch (line.trim()) {
    case "k":
    case "c":
      t.input("other", true);
      return null;
    case "m":
      t.input("move", mode === "raw");
      return null;
    case "p":
      t.input("move");
      return null;
    case "u":
    case "i":
      t.input("other");
      return null;
    case "e":
      return esc.press() ? "esc-twice" : null;
    case "fallback":
      return "fallback";
    default:
      return null;
  }
}

/** Which watcher should run. A voice conversation only needs Esc, which the poll can't see. */
export function watchPlan(o: { screen: boolean; voice: boolean; watchKeys: boolean; rawBroken: boolean }): "raw" | "poll" | null {
  const raw = o.watchKeys && !o.rawBroken;
  if (o.screen) return raw ? "raw" : "poll";
  return o.voice && raw ? "raw" : null;
}

/** stop watching once no agent has used This PC for this long */
const WATCH_IDLE_MS = 3 * 60_000;

let dir = "";
let watcher: ChildProcessWithoutNullStreams | null = null;
let watcherMode: "raw" | "poll" = "raw";
/** an agent used This PC in the last few minutes */
let screenUse = false;
/** a "Hey Chief" conversation is under way */
let voiceUse = false;
let idleTimer: NodeJS.Timeout | undefined;
let settingsFile = "";
let resumeAfter: ResumeAfter = DEFAULT_RESUME_AFTER;
/** the key watch (raw input) is wanted: the setting, on by default */
let watchKeys = true;
/** false when raw input couldn't be set up on this PC; tried again each time the watcher starts */
let keysAvailable = true;
/** the key watch's watcher died before it was ready: don't try it again this session (until the setting is turned back on) */
let rawBroken = false;
let core: Takeover | null = null;
/** follow along: the ring before each click and the pointer glide (followAlong.ts) */
let followAlong: FollowAlong = DEFAULT_FOLLOW_ALONG;
let onEscTwice: (() => void) | undefined;

export interface TakeoverSettings {
  resumeAfter: ResumeAfter;
  watchKeys: boolean;
  keysAvailable: boolean;
  followAlong: FollowAlong;
}

export function followAlongMode(): FollowAlong {
  return followAlong;
}

export function initTakeover(o: {
  dir: string;
  onView: (v: TakeoverView | null) => void;
  onStop: (runIds: string[]) => void;
  onEscTwice?: () => void;
}): void {
  dir = o.dir;
  settingsFile = path.join(dir, "takeover.json");
  onEscTwice = o.onEscTwice;
  try {
    const saved = JSON.parse(fs.readFileSync(settingsFile, "utf8")) as { resumeAfter?: unknown; watchKeys?: unknown; followAlong?: unknown };
    resumeAfter = validResumeAfter(saved.resumeAfter);
    watchKeys = saved.watchKeys !== false;
    followAlong = validFollowAlong(saved.followAlong);
  } catch {
    /* first use */
  }
  core = new Takeover({ resumeAfter: () => resumeAfter, onView: o.onView, onStop: o.onStop });
}

export function takeoverSettings(): TakeoverSettings {
  return { resumeAfter, watchKeys, keysAvailable, followAlong };
}

export function setTakeoverSettings(v: { resumeAfter?: unknown; watchKeys?: unknown; followAlong?: unknown }): TakeoverSettings {
  if (v?.resumeAfter !== undefined) resumeAfter = validResumeAfter(v.resumeAfter);
  if (v?.followAlong !== undefined) followAlong = validFollowAlong(v.followAlong);
  if (typeof v?.watchKeys === "boolean" && v.watchKeys !== watchKeys) {
    watchKeys = v.watchKeys;
    if (watchKeys) rawBroken = false;
    // the next screen action starts the watcher again, in the new mode
    stopWatcher();
    screenUse = false;
    syncWatcher(); // a voice conversation doesn't wait for a screen action
  }
  try {
    fs.writeFileSync(settingsFile, JSON.stringify({ resumeAfter, watchKeys, followAlong }), "utf8");
  } catch {
    /* kept for this session */
  }
  core?.refresh();
  return takeoverSettings();
}

export function watcherRunning(): boolean {
  return !!watcher && watcher.exitCode === null;
}

/** Input is watched on Windows (PowerShell) and macOS (the Swift helper). */
const watchable = () => process.platform === "win32" || process.platform === "darwin";

/** An agent is using This PC: make sure input is being watched. */
export function touchTakeover(): void {
  if (!watchable() || !core) return;
  clearTimeout(idleTimer);
  idleTimer = setTimeout(function idle() {
    if (core?.hasWaiters()) idleTimer = setTimeout(idle, WATCH_IDLE_MS);
    else {
      screenUse = false;
      syncWatcher();
    }
  }, WATCH_IDLE_MS);
  screenUse = true;
  syncWatcher();
}

/** A "Hey Chief" conversation began or ended: Esc twice stops it, from any app. */
export function watchForVoice(on: boolean): void {
  if (!watchable() || !core) return;
  voiceUse = on;
  syncWatcher();
}

/** Start, keep or stop the watcher, for whoever needs it now. */
function syncWatcher(): void {
  const plan = watchPlan({ screen: screenUse, voice: voiceUse, watchKeys, rawBroken });
  if (plan && watcherRunning() && watcherMode === plan) return;
  stopWatcher();
  if (plan) startWatcher(plan);
}

/** the Mac helper wasn't found: said once in the log */
let macMissingLogged = false;

/** The Mac watcher: the Swift helper, which ends when its stdin closes, so stdin stays an open pipe. */
function spawnMacWatcher(mode: "raw" | "poll"): ChildProcessWithoutNullStreams | null {
  const file = macHelperPath({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, appRoot: app.getAppPath() });
  if (!fs.existsSync(file)) {
    if (!macMissingLogged) console.warn(`[takeover] the Mac helper isn't at ${file}: input isn't watched`);
    macMissingLogged = true;
    return null;
  }
  const child = spawn(file, ["watch", String(process.pid), mode], { stdio: ["pipe", "pipe", "pipe"] });
  child.stdin.on("error", () => undefined);
  logHelperStderr(child, "[mac-watch]");
  return child;
}

function startWatcher(mode: "raw" | "poll"): void {
  let child: ChildProcessWithoutNullStreams;
  if (process.platform === "darwin") {
    const mac = spawnMacWatcher(mode);
    if (!mac) return;
    if (mode === "raw") keysAvailable = true;
    child = mac;
  } else {
    const file = path.join(dir || process.cwd(), "takeover-watch.ps1");
    try {
      fs.writeFileSync(file, `\ufeff${watchScript(mode)}`, "utf8");
    } catch {
      return;
    }
    if (mode === "raw") keysAvailable = true;
    const ps = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    child = spawn(ps, ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file, String(process.pid), mode], { windowsHide: true });
  }
  watcher = child;
  watcherMode = mode;
  let ready = false;
  let fellBack = false;
  const line = core ? watcherSession(mode, core, new EscTwice(), () => screenUse) : () => null;
  let rest = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop() ?? "";
    for (const l of lines) {
      if (l.startsWith("ready")) ready = true;
      const r = line(l);
      if (r === "esc-twice") onEscTwice?.();
      else if (r === "fallback") {
        fellBack = true;
        keysAvailable = false;
      }
    }
  });
  // a failed spawn: forget this watcher so the next screen action can try again
  child.on("error", () => {
    if (watcher === child) watcher = null;
  });
  child.on("exit", (code) => {
    if (watcher !== child) return; // stopped on purpose
    watcher = null;
    if (afterWatcherExit(mode, ready) === "poll") {
      rawBroken = true;
      keysAvailable = false;
      syncWatcher();
    } else {
      const wanted = watchPlan({ screen: screenUse, voice: voiceUse, watchKeys, rawBroken }) !== null;
      if (restartAfterFallback({ platform: process.platform, mode, fellBack, exitCode: code, wanted })) syncWatcher();
    }
  });
}

function stopWatcher(): void {
  if (watcher && watcher.exitCode === null) watcher.kill();
  watcher = null;
}

/** Hold a screen action while the user is using the computer. */
export function waitForHandsOff(runId: string, signal?: AbortSignal): Promise<WaitResult> {
  return core ? core.wait(runId, signal) : Promise.resolve({ waitedMs: 0, stopped: false });
}

export function takeoverPaused(): boolean {
  return core?.paused() ?? false;
}

export function actingOnScreen<T>(kind: "keys" | "pointer", fn: () => Promise<T>): Promise<T> {
  return core ? core.acting(kind, fn) : fn();
}

export function screenActionApproved(): void {
  core?.approved();
}

export function takeoverCommand(cmd: string): void {
  if (cmd === "resume") core?.resume();
  else if (cmd === "hold") core?.hold();
  else if (cmd === "stop") core?.stop();
}

export function stopTakeover(): void {
  clearTimeout(idleTimer);
  screenUse = voiceUse = false;
  stopWatcher();
  core?.dispose();
}
