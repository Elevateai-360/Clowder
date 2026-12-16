/// <reference types="node" />
/**
 * "This PC": agents see and operate other windows through Windows UI
 * Automation, which reports each window's controls as text (name, kind,
 * position). It needs no image model and no native modules: one PowerShell
 * process per app session takes JSON commands on stdin.
 *
 * Clowder's own windows are off limits: an agent can't read them, click them
 * or type into them, so it can never approve its own permission requests.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { takeoverPaused } from "./takeover";

const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.Encoding]::UTF8
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class ClowderWin {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
}
"@
[void][ClowderWin]::SetProcessDPIAware()
$selfPid = [int]$args[0]
$AE = [System.Windows.Automation.AutomationElement]
$TS = [System.Windows.Automation.TreeScope]
$TRUE_ = [System.Windows.Automation.Condition]::TrueCondition
$cache = @{}
$cacheWin = 0
# the window the agent last focused or read: keys only ever go to it
$target = 0
function Send($o) { [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress -Depth 5)); [Console]::Out.Flush() }
function PidOf($h) { $p = [uint32]0; [void][ClowderWin]::GetWindowThreadProcessId([IntPtr]$h, [ref]$p); return [int]$p }
function IsFront($h) { return [int64][ClowderWin]::GetForegroundWindow() -eq [int64]$h }
# Windows only lets the app in front hand over focus; join its input queue for a
# moment so the request is honoured, then check that it actually worked
function BringFront($h) {
  $hw = [IntPtr][int64]$h
  if (-not [ClowderWin]::IsWindow($hw)) { throw "That window is closed. List the windows again (computer_windows)." }
  if ([ClowderWin]::IsIconic($hw)) { [void][ClowderWin]::ShowWindow($hw, 9) }
  if (IsFront $h) { return $true }
  $p = [uint32]0
  $fg = [ClowderWin]::GetWindowThreadProcessId([ClowderWin]::GetForegroundWindow(), [ref]$p)
  $me = [ClowderWin]::GetCurrentThreadId()
  $joined = $false
  if ($fg -and $fg -ne $me) { $joined = [ClowderWin]::AttachThreadInput($me, $fg, $true) }
  try {
    [void][ClowderWin]::BringWindowToTop($hw)
    [void][ClowderWin]::SetForegroundWindow($hw)
  } finally {
    if ($joined) { [void][ClowderWin]::AttachThreadInput($me, $fg, $false) }
  }
  for ($t = 0; $t -lt 8 -and -not (IsFront $h); $t++) { Start-Sleep -Milliseconds 50 }
  return (IsFront $h)
}
function TitleOf($h) { try { return [string]$AE::FromHandle([IntPtr][int64]$h).Current.Name } catch { return 'that window' } }
# A numbered control must still be what computer_read listed: gone or renamed means the window changed
# under the agent, and acting would hit something else (e.g. a "Save" that is now "Delete all").
function Shown($k) { $t, $n = $k -split '\|', 2; if ($n) { return "$t '$n'" } else { return $t } }
function Recheck($i, $e, $did) {
  $now = $null
  try {
    $c = $e.Current
    # a control taken out of the window can still answer: no parent or no area on screen means it's gone
    $r = $c.BoundingRectangle
    $parent = [System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($e)
    if ($parent -and -not $r.IsEmpty -and $r.Width -gt 0) { $now = ($c.ControlType.ProgrammaticName -replace '^ControlType\.', '') + '|' + [string]$c.Name }
  } catch {}
  if ($null -eq $now) { throw "Control [$i] is gone since the last read: the window changed. Nothing was $did. Read the window again (computer_read) and pick from the new list." }
  $was = $script:seen[[int]$i]
  if ($was -and $now -ne $was) { throw "Control [$i] changed since the last read: it was $(Shown $was), now it's $(Shown $now). Nothing was $did. Read the window again (computer_read) and check it's still the one you want." }
}
function Guard($h) { if ((PidOf $h) -eq $selfPid) { throw "That's Clowder's own window; agents can't use it." } }
function GuardForeground() { if ((PidOf ([ClowderWin]::GetForegroundWindow())) -eq $selfPid) { throw "Clowder is in front. Focus the window you want first (computer_focus)." } }
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $req = $null
  try {
    $req = $line | ConvertFrom-Json
    switch ($req.op) {
      'windows' {
        $out = @()
        foreach ($w in $AE::RootElement.FindAll($TS::Children, $TRUE_)) {
          $c = $w.Current
          if (-not $c.Name -or $c.ProcessId -eq $selfPid) { continue }
          $proc = ''
          try { $proc = (Get-Process -Id $c.ProcessId).ProcessName } catch {}
          $out += [ordered]@{ handle = [int64]$c.NativeWindowHandle; title = $c.Name; app = $proc }
        }
        Send @{ id = $req.id; ok = $true; windows = @($out) }
      }
      'read' {
        Guard $req.handle
        $win = $AE::FromHandle([IntPtr][int64]$req.handle)
        $script:cache = @{}
        $script:seen = @{}
        $script:cacheWin = [int64]$req.handle
        $script:target = [int64]$req.handle
        $items = @()
        $i = 0
        $keep = @('Button','Edit','CheckBox','RadioButton','ComboBox','ListItem','MenuItem','TabItem','Hyperlink','TreeItem','Document','Text','DataItem','SplitButton','Slider')
        foreach ($e in $win.FindAll($TS::Descendants, $TRUE_)) {
          if ($i -ge 220) { break }
          $c = $e.Current
          if ($c.IsOffscreen) { continue }
          $type = $c.ControlType.ProgrammaticName -replace '^ControlType\.', ''
          if ($keep -notcontains $type) { continue }
          $name = [string]$c.Name
          if (-not $name -and $type -eq 'Text') { continue }
          $value = ''
          try { $vp = $e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern); $value = [string]$vp.Current.Value } catch {}
          $i++
          $script:cache[$i] = $e
          $script:seen[$i] = "$type|$name"
          if ($name.Length -gt 100) { $name = $name.Substring(0, 100) }
          if ($value.Length -gt 100) { $value = $value.Substring(0, 100) }
          $items += [ordered]@{ i = $i; type = $type; name = $name; value = $value }
        }
        Send @{ id = $req.id; ok = $true; title = $win.Current.Name; items = @($items) }
      }
      'focus' {
        Guard $req.handle
        $script:target = [int64]$req.handle
        if (-not (BringFront $req.handle)) { throw "Windows didn't let Clowder bring '$(TitleOf $req.handle)' to the front. Ask the user to click on that window once, then try again. Clicking controls still works without it." }
        Send @{ id = $req.id; ok = $true }
      }
      'click' {
        $e = $script:cache[[int]$req.index]
        if ($null -eq $e) { throw "There's no control [$($req.index)]. Read the window again to get fresh numbers." }
        Guard $script:cacheWin
        Recheck $req.index $e 'clicked'
        $what = ''
        try { $what = ($e.Current.ControlType.ProgrammaticName -replace '^ControlType\.', '') + ' "' + [string]$e.Current.Name + '"' } catch {}
        $done = $false
        try { $e.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); $done = $true } catch {}
        if (-not $done) {
          try { $e.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select(); $done = $true } catch {}
        }
        if (-not $done) {
          [void][ClowderWin]::SetForegroundWindow([IntPtr]$script:cacheWin)
          $r = $e.Current.BoundingRectangle
          [void][ClowderWin]::SetCursorPos([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2))
          [ClowderWin]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
          [ClowderWin]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
        }
        Start-Sleep -Milliseconds 250
        Send @{ id = $req.id; ok = $true; what = $what }
      }
      'type' {
        $e = $null
        if ($req.index) {
          $e = $script:cache[[int]$req.index]
          if ($null -eq $e) { throw "There's no control [$($req.index)]. Read the window again." }
          Recheck $req.index $e 'typed'
          $script:target = $script:cacheWin
        }
        if (-not $script:target) { throw "Pick the window first: read it (computer_read) or focus it (computer_focus). Nothing was typed." }
        Guard $script:target
        # keys go to whatever window is in front, so make sure that's the agent's window
        if (-not (BringFront $script:target)) { throw "'$(TitleOf $script:target)' isn't in front and Windows didn't let Clowder bring it forward, so nothing was typed. Ask the user to click on that window once, or use computer_click instead." }
        if ($e) { $e.SetFocus(); Start-Sleep -Milliseconds 120 }
        GuardForeground
        if (-not (IsFront $script:target)) { throw "Another window came to the front, so nothing was typed. Try again." }
        [System.Windows.Forms.SendKeys]::SendWait([string]$req.keys)
        Send @{ id = $req.id; ok = $true; into = (TitleOf $script:target) }
      }
      'forget' {
        # the user used the computer: old control numbers may point at the wrong thing
        $script:cache = @{}
        $script:seen = @{}
        Send @{ id = $req.id; ok = $true }
      }
      default { throw "unknown op" }
    }
  } catch {
    $rid = 0
    if ($req) { $rid = $req.id }
    Send @{ id = $rid; ok = $false; error = $_.Exception.Message }
  }
}
`;

interface Pending {
  resolve: (v: Record<string, unknown>) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

let dir = "";
let proc: ChildProcessWithoutNullStreams | null = null;
let buffer = "";
let seq = 0;
const pending = new Map<number, Pending>();

export function initComputer(userData: string): void {
  dir = userData;
}

export function computerSupported(): boolean {
  return process.platform === "win32";
}

function start(): ChildProcessWithoutNullStreams {
  if (proc && !proc.killed && proc.exitCode === null) return proc;
  const file = path.join(dir || process.cwd(), "computer-use.ps1");
  // UTF-8 with BOM so Windows PowerShell 5 reads the script's text correctly
  fs.writeFileSync(file, `\ufeff${SCRIPT}`, "utf8");
  const ps = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  proc = spawn(ps, ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file, String(process.pid)], { windowsHide: true });
  buffer = "";
  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith("{")) continue;
      try {
        const msg = JSON.parse(line) as Record<string, unknown>;
        const p = pending.get(Number(msg.id));
        if (!p) continue;
        pending.delete(Number(msg.id));
        clearTimeout(p.timer);
        if (msg.ok) p.resolve(msg);
        else p.reject(new Error(String(msg.error ?? "The action failed.")));
      } catch {
        /* a stray line */
      }
    }
  });
  proc.on("exit", () => {
    for (const [, p] of pending) {
      clearTimeout(p.timer);
      p.reject(new Error("The computer-use helper stopped."));
    }
    pending.clear();
    proc = null;
  });
  return proc;
}

function call(op: string, args: Record<string, unknown> = {}, timeoutMs = 25_000): Promise<Record<string, unknown>> {
  if (!computerSupported()) return Promise.reject(new Error("Using this PC's windows is only available on Windows."));
  const p = start();
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error("The window took too long to answer."));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    p.stdin.write(`${JSON.stringify({ id, op, ...args })}\n`);
  });
}

export async function listWindows(): Promise<string> {
  const res = await call("windows");
  const list = (res.windows as { handle: number; title: string; app: string }[]) ?? [];
  if (!list.length) return "No other windows are open.";
  return `Open windows (use the handle number):\n${list.map((w) => `- ${w.handle}: ${w.title}${w.app ? ` (${w.app})` : ""}`).join("\n")}`;
}

/** Names of the numbered controls from the last read, so an approval card can say what a click hits. */
const controlNames = new Map<number, string>();

/** The name of control [index] from the last computer_read, if it had one. */
export function controlName(index: number): string | undefined {
  return controlNames.get(index) || undefined;
}

export async function readWindow(handle: number): Promise<string> {
  const res = await call("read", { handle }, 40_000);
  const items = (res.items as { i: number; type: string; name: string; value: string }[]) ?? [];
  controlNames.clear();
  for (const it of items) if (it.name) controlNames.set(it.i, it.name);
  const lines = items.map((it) => `[${it.i}] ${it.type}${it.name ? ` "${it.name}"` : ""}${it.value ? ` = "${it.value}"` : ""}`);
  return `${String(res.title ?? "")}\n\n${lines.length ? lines.join("\n") : "No readable controls found (some apps don't expose them)."}`;
}

export async function focusWindow(handle: number): Promise<string> {
  await call("focus", { handle });
  return `Brought window ${handle} to the front.`;
}

export async function clickControl(index: number): Promise<string> {
  const res = await call("click", { index });
  const what = String(res.what ?? "").trim();
  return `Clicked [${index}]${what ? ` ${what}` : ""}. The numbers can change after a click: read the window again before the next one.`;
}

/** SendKeys treats + ^ % ~ ( ) { } [ ] as commands; wrap them so they type literally. */
export function sendKeysLiteral(text: string): string {
  return text.replace(/[+^%~(){}[\]]/g, (c) => `{${c}}`).replace(/\r?\n/g, "{ENTER}");
}

const KEY_NAMES: Record<string, string> = {
  enter: "{ENTER}",
  return: "{ENTER}",
  tab: "{TAB}",
  esc: "{ESC}",
  escape: "{ESC}",
  backspace: "{BACKSPACE}",
  delete: "{DELETE}",
  del: "{DELETE}",
  up: "{UP}",
  down: "{DOWN}",
  left: "{LEFT}",
  right: "{RIGHT}",
  home: "{HOME}",
  end: "{END}",
  pageup: "{PGUP}",
  pagedown: "{PGDN}",
  space: " ",
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i + 1}`, `{F${i + 1}}`])),
};

/** "ctrl+s", "alt+f4", "enter" → SendKeys syntax. */
export function keyCombo(combo: string): string {
  const parts = combo.toLowerCase().split("+").map((p) => p.trim()).filter(Boolean);
  let prefix = "";
  let key = "";
  for (const part of parts) {
    if (part === "ctrl" || part === "control") prefix += "^";
    else if (part === "shift") prefix += "+";
    else if (part === "alt") prefix += "%";
    else key = KEY_NAMES[part] ?? (part.length === 1 ? sendKeysLiteral(part) : "");
  }
  if (!key) throw new Error(`Unknown key "${combo}". Use names like enter, tab, esc, ctrl+s, alt+tab, f5.`);
  return prefix + key;
}

/** Long text goes in pieces, so the user taking over stops it partway instead of typing into whatever they clicked. */
const TYPE_CHUNK = 24;

/** Split text for typing without cutting a surrogate pair or a CRLF in two. */
export function typingChunks(text: string, size = TYPE_CHUNK): string[] {
  const chars = Array.from(text.replace(/\r\n/g, "\n"));
  const out: string[] = [];
  for (let i = 0; i < chars.length; i += size) out.push(chars.slice(i, i + size).join(""));
  return out.length ? out : [""];
}

/**
 * Keys only go to the window the agent last focused or read, brought to the front and checked first.
 * A stopped run (Stop, or Esc pressed twice) types nothing more.
 */
export async function typeText(text: string, index?: number, signal?: AbortSignal): Promise<string> {
  const chunks = typingChunks(text);
  let into = "the window";
  let typed = 0;
  for (let i = 0; i < chunks.length; i++) {
    if (signal?.aborted) return `Stopped after ${typed} of ${Array.from(text).length} characters because the run was stopped. Nothing more was typed.`;
    if (i > 0 && takeoverPaused()) {
      const rest = chunks.slice(i).join("");
      return `Stopped after ${typed} of ${Array.from(text).length} characters because the user started using the computer. The rest wasn't typed: "${rest.slice(0, 300)}${rest.length > 300 ? "…" : ""}". Read the window again before typing the rest.`;
    }
    // only the first piece goes into the numbered control; the rest follows the caret
    const res = await call("type", { keys: sendKeysLiteral(chunks[i]!), index: i === 0 ? index : undefined });
    into = String(res.into ?? into);
    typed += Array.from(chunks[i]!).length;
  }
  return `Typed ${text.length} characters into ${index ? `[${index}] in ` : ""}"${into}". Read the window to check the result.`;
}

/** Drop the numbered controls from the last read, if the helper is running. */
export function forgetControls(): void {
  controlNames.clear();
  if (!proc || proc.exitCode !== null) return;
  void call("forget").catch(() => undefined);
}

export async function pressKey(combo: string): Promise<string> {
  const res = await call("type", { keys: keyCombo(combo) });
  return `Pressed ${combo} in "${String(res.into ?? "the window")}".`;
}

export function stopComputer(): void {
  if (proc && proc.exitCode === null) proc.kill();
  proc = null;
}
