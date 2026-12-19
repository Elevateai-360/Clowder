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
import { app } from "electron";
import { noteRead, noteSpoiled, noteTyped } from "./judgeView";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { logHelperStderr, MAC_HELPER_MISSING, MAC_NEEDS_INPUT_MONITORING, MAC_NO_ACCESS, macHelperPath } from "./macHelper";
import { macKeyCombo } from "./macKeys";
import { mediaList, mediaResult, pickMedia, type Media, type MediaAction } from "./media";
import { newTabButton, pickApp, pickOpened, type StartApp, type Win } from "./openApp";
import type { ScreenNow } from "./screenSteps";
import { actingOnScreen, takeoverPaused } from "./takeover";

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
# Windows' media controls (what the keyboard's play/pause key uses), loaded the first time they're needed
$media = $null
function Await($op, $type) {
  $task = $script:asTask.MakeGenericMethod($type).Invoke($null, @($op))
  if (-not $task.Wait(5000)) { throw "Windows' media controls didn't answer." }
  return $task.Result
}
function Sessions() {
  if ($null -eq $script:media) {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $script:asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*1' })[0]
    $script:mediaProps = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
    $type = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
    $script:media = Await ($type::RequestAsync()) $type
  }
  foreach ($s in $script:media.GetSessions()) {
    $p = $null
    try { $p = Await ($s.TryGetMediaPropertiesAsync()) $script:mediaProps } catch {}
    @{ session = $s; app = [string]$s.SourceAppUserModelId; title = [string]$p.Title; artist = [string]$p.Artist; status = [string]$s.GetPlaybackInfo().PlaybackStatus }
  }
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
      'apps' {
        $list = @(Get-StartApps | ForEach-Object { [ordered]@{ name = [string]$_.Name; id = [string]$_.AppID } })
        Send @{ id = $req.id; ok = $true; apps = $list }
      }
      'launch' {
        # an id from 'apps' only: the Start menu's own entry, with no arguments
        if (-not (Get-StartApps | Where-Object { $_.AppID -ceq [string]$req.app })) { throw "That app isn't in the Start menu. Nothing was opened." }
        Start-Process -FilePath (Join-Path $env:SystemRoot 'explorer.exe') -ArgumentList ('"shell:AppsFolder\' + [string]$req.app + '"')
        Send @{ id = $req.id; ok = $true }
      }
      'media' {
        $list = @(Sessions | ForEach-Object { [ordered]@{ app = $_.app; title = $_.title; artist = $_.artist; status = $_.status } })
        Send @{ id = $req.id; ok = $true; media = $list }
      }
      'media-do' {
        $one = Sessions | Where-Object { $_.app -ceq $req.app -and $_.title -ceq $req.title } | Select-Object -First 1
        if (-not $one) { throw "That's no longer playing. Nothing was changed." }
        $done = if ($req.action -eq 'pause') { Await ($one.session.TryPauseAsync()) ([bool]) } else { Await ($one.session.TryPlayAsync()) ([bool]) }
        Send @{ id = $req.id; ok = $true; accepted = [bool]$done }
      }
      'alive' {
        Send @{ id = $req.id; ok = $true; open = [bool][ClowderWin]::IsWindow([IntPtr][int64]$req.handle); title = (TitleOf $req.handle) }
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
        Send @{ id = $req.id; ok = $true; title = (TitleOf $req.handle) }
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

export function computerSupported(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "win32" || platform === "darwin";
}

const mac = () => process.platform === "darwin";

/** The Swift helper's file: bundled when packaged, the local build in development. */
function macHelper(): string {
  return macHelperPath({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, appRoot: app.getAppPath() });
}

function start(): ChildProcessWithoutNullStreams {
  if (proc && !proc.killed && proc.exitCode === null) return proc;
  if (mac()) {
    proc = spawn(macHelper(), ["serve", String(process.pid)]);
    logHelperStderr(proc, "[mac-helper]");
  } else {
    const file = path.join(dir || process.cwd(), "computer-use.ps1");
    // UTF-8 with BOM so Windows PowerShell 5 reads the script's text correctly
    fs.writeFileSync(file, `\ufeff${SCRIPT}`, "utf8");
    const ps = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    proc = spawn(ps, ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file, String(process.pid)], { windowsHide: true });
  }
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
  const child = proc;
  const ended = () => {
    // a late error or exit of an old Mac helper mustn't clear a newer one
    if (mac() && proc !== child) return;
    for (const [, p] of pending) {
      clearTimeout(p.timer);
      p.reject(new Error("The computer-use helper stopped."));
    }
    pending.clear();
    proc = null;
    // a new helper starts with no window chosen and nothing read
    target = lastRead = 0;
    controls.clear();
    controlNames.clear();
  };
  proc.on("exit", ended);
  // the Mac helper failing to start (e.g. not executable) gives "error" and no "exit": fail what's waiting
  if (mac()) {
    proc.on("error", ended);
    proc.stdin.on("error", () => undefined);
  }
  return proc;
}

/** macOS has been asked to show its Accessibility prompt this session. */
let trustAsked = false;

function call(op: string, args: Record<string, unknown> = {}, timeoutMs = 25_000): Promise<Record<string, unknown>> {
  if (!computerSupported()) return Promise.reject(new Error("Using this computer's windows is only available on Windows and macOS."));
  if (mac()) {
    if (!fs.existsSync(macHelper())) return Promise.reject(new Error(MAC_HELPER_MISSING));
    return send(op, args, timeoutMs).catch((e: unknown) => {
      // the first time Accessibility is missing, let macOS show its own prompt
      if (!trustAsked && e instanceof Error && e.message.startsWith(MAC_NO_ACCESS)) {
        trustAsked = true;
        void accessTrust(true).catch(() => undefined);
      }
      throw e;
    });
  }
  return send(op, args, timeoutMs);
}

function send(op: string, args: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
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

/** Whether this Mac lets Clowder use other apps' windows (and watch input); Windows needs no permission. */
export async function accessTrust(prompt = false): Promise<{ accessibility: boolean; inputMonitoring: boolean }> {
  if (!mac()) return { accessibility: true, inputMonitoring: true };
  const res = await call("trust", { prompt, input: MAC_NEEDS_INPUT_MONITORING });
  return { accessibility: res.accessibility === true, inputMonitoring: res.inputMonitoring === true };
}

/** Titles by handle, so an approval card can name the window instead of showing a number. */
const titles = new Map<number, string>();
/** The window keys go to (the last one read, focused, opened or typed into), as the helper has it. */
let target = 0;
/** The window the numbered controls belong to. */
let lastRead = 0;

async function windows(): Promise<Win[]> {
  const res = await call("windows");
  const list = (res.windows as Win[]) ?? [];
  titles.clear();
  for (const w of list) titles.set(w.handle, w.title);
  return list;
}

/** The title of this window, or of the one the next keys go to; with a control, of the window that control is in. */
export function windowTitle(handle?: number): string | undefined {
  return titles.get(handle ?? target) || undefined;
}

export function controlWindow(): number {
  return lastRead;
}

/** The window the next keys and typing go to. */
export function keyTarget(): number {
  return target;
}

export async function listWindows(): Promise<string> {
  const list = await windows();
  if (!list.length) return "No other windows are open.";
  return `Open windows (use the handle number):\n${list.map((w) => `- ${w.handle}: ${w.title}${w.app ? ` (${w.app})` : ""}`).join("\n")}`;
}

/** Names of the numbered controls from the last read, so an approval card can say what a click hits. */
const controlNames = new Map<number, string>();

/** Every numbered control from the last read. */
const controls = new Set<number>();

/** What the next step would act on, for a check before the user is asked about it. */
export function screenNow(): ScreenNow {
  return {
    target,
    controls,
    open: async (handle) => Number.isSafeInteger(handle) && handle > 0 && (await call("alive", { handle })).open === true,
    title: async () => String((await call("alive", { handle: target })).title ?? ""),
    // no media controls on a Mac: a play/pause key isn't caught there
    media: mac() ? undefined : media,
  };
}

/** The name of control [index] from the last computer_read, if it had one. */
export function controlName(index: number): string | undefined {
  return controlNames.get(index) || undefined;
}

export async function readWindow(handle: number): Promise<string> {
  const res = await call("read", { handle }, 40_000);
  const items = (res.items as { i: number; type: string; name: string; value: string }[]) ?? [];
  controlNames.clear();
  controls.clear();
  for (const it of items) controls.add(it.i);
  for (const it of items) if (it.name) controlNames.set(it.i, it.name);
  target = lastRead = handle;
  titles.set(handle, String(res.title ?? ""));
  const lines = items.map((it) => `[${it.i}] ${it.type}${it.name ? ` "${it.name}"` : ""}${it.value ? ` = "${it.value}"` : ""}`);
  noteRead(handle, String(res.title ?? ""), lines); // what the voice risk judge may see
  return `${String(res.title ?? "")}\n\n${lines.length ? lines.join("\n") : "No readable controls found (some apps don't expose them)."}`;
}

const OPEN_WAIT_MS = 12_000;
/** how long a window without the app's name is waited past, in case a better one comes */
const OPEN_SETTLE_MS = 4_000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Names of the Start-menu apps, for the voice word list; empty when they can't be read. */
export async function startAppNames(): Promise<string[]> {
  if (!computerSupported()) return [];
  try {
    return ((await call("apps")).apps as StartApp[]).map((a) => String(a.name ?? "")).filter(Boolean);
  } catch {
    return [];
  }
}

/** the window computer_open opened last */
let opened = 0;
export function openedWindow(): number {
  return opened;
}

/** Start an app from the Start menu, wait for its new window and read it. */
export async function openApp(asked: string, signal?: AbortSignal): Promise<string> {
  const app = pickApp((await call("apps")).apps as StartApp[], asked);
  const before = await windows();
  await call("launch", { app: app.id });
  const started = Date.now();
  let win: Win | null = null;
  while (!win && Date.now() - started < OPEN_WAIT_MS) {
    await sleep(300);
    if (signal?.aborted) return `Started ${app.name}, then the run was stopped. Nothing else was done.`;
    win = pickOpened(before, await windows(), app.name, Date.now() - started > OPEN_SETTLE_MS);
  }
  if (!win)
    return `Started ${app.name}, but no new window appeared. It may have brought up a window that was already open, or still be loading: list the windows (computer_windows). If only an older window is there, it can hold the user's own work: don't type into it unless they asked for that.`;
  if (takeoverPaused()) return `Opened ${app.name}: window ${win.handle} "${win.title}". The user started using the computer, so it wasn't brought to the front. Read it (computer_read) before you act.`;
  // a splash screen can be gone by now, and Windows may keep another window in front: typing brings it forward again
  await call("focus", { handle: win.handle }).catch(() => undefined);
  let shown = await readWindow(win.handle);
  let fresh = "";
  // Notepad brings back the notes from last time: start an empty one, so nothing is added to the user's own
  // with its button, which works even when Windows won't bring Notepad to the front; Ctrl+N needs it in front
  if (/WindowsNotepad/i.test(app.id) && holdsText(shown)) {
    const button = newTabButton(shown);
    const started = await actingOnScreen(button ? "pointer" : "keys", () => (button ? call("click", { index: button }) : call("type", { keys: "^n" }))).then(
      () => true,
      () => false,
    );
    if (started) await sleep(300);
    shown = await readWindow(win.handle);
    fresh = holdsText(shown)
      ? " It shows a note that was already there, and an empty one couldn't be started: don't type into it. Read it, and press its \"Add New Tab\" button if it has one."
      : " It had an older note open, so an empty one was started.";
  }
  opened = win.handle;
  return `Opened ${app.name} in a new window, ${win.handle}.${fresh} computer_type and computer_key now go to it.\n\n${shown}`;
}

/** Whether the document or text box in this reading has something in it. */
function holdsText(reading: string): boolean {
  return /^\[\d+\] (Document|Edit)\b.* = "/m.test(reading);
}

export async function focusWindow(handle: number): Promise<string> {
  target = handle;
  noteSpoiled(handle);
  const res = await call("focus", { handle });
  if (res.title) titles.set(handle, String(res.title));
  return `Brought window ${handle} to the front.`;
}

export async function clickControl(index: number): Promise<string> {
  noteSpoiled(lastRead);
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
  // typing that stops partway leaves the window in a state nobody read: the risk judge won't trust the old read
  const window = index ? lastRead : target;
  for (let i = 0; i < chunks.length; i++) {
    if (signal?.aborted) {
      noteSpoiled(window);
      return `Stopped after ${typed} of ${Array.from(text).length} characters because the run was stopped. Nothing more was typed.`;
    }
    if (i > 0 && takeoverPaused()) {
      noteSpoiled(window);
      const rest = chunks.slice(i).join("");
      return `Stopped after ${typed} of ${Array.from(text).length} characters because the user started using the computer. The rest wasn't typed: "${rest.slice(0, 300)}${rest.length > 300 ? "…" : ""}". Read the window again before typing the rest.`;
    }
    // only the first piece goes into the numbered control; the rest follows the caret
    const piece = mac() ? { text: chunks[i]! } : { keys: sendKeysLiteral(chunks[i]!) };
    const res = await call("type", { ...piece, index: i === 0 ? index : undefined }).catch((e: unknown) => {
      noteSpoiled(window);
      throw e;
    });
    into = String(res.into ?? into);
    if (i === 0 && index) target = lastRead;
    if (res.into) titles.set(target, into);
    typed += Array.from(chunks[i]!).length;
  }
  const name = index ? controlNames.get(index) : undefined;
  noteTyped(index ? lastRead : target, text, index ? `[${index}]${name ? ` "${name}"` : ""}` : undefined);
  return `Typed ${text.length} characters into ${index ? `[${index}] in ` : ""}"${into}". Read the window to check the result.`;
}

/** Drop the numbered controls from the last read, if the helper is running. */
export function forgetControls(): void {
  noteSpoiled();
  controlNames.clear();
  controls.clear();
  if (!proc || proc.exitCode !== null) return;
  void call("forget").catch(() => undefined);
}

export async function pressKey(combo: string): Promise<string> {
  const into = target;
  const res = await call("type", mac() ? { key: macKeyCombo(combo) } : { keys: keyCombo(combo) }).finally(() => noteSpoiled(into));
  return `Pressed ${combo} in "${String(res.into ?? "the window")}". That only says the key was sent: read the window to see what it did before you tell the user it's done.`;
}

async function media(): Promise<Media[]> {
  return ((await call("media")).media as Media[]) ?? [];
}

/** Pause or play a video or music, and report what Windows says happened; no action: what there is. */
export async function controlMedia(action: MediaAction | "list", which?: string): Promise<string> {
  const all = await media();
  if (action === "list") return mediaList(all);
  const m = pickMedia(all, action, which);
  await call("media-do", { app: m.app, title: m.title, action });
  // a browser takes a moment to say it has changed
  let after = "";
  for (let i = 0; i < 8; i++) {
    await sleep(250);
    after = (await media()).find((x) => x.app === m.app && x.title === m.title)?.status ?? "";
    if ((after === "Playing") === (action === "play") && after) break;
  }
  return mediaResult(m, action, after);
}

export function stopComputer(): void {
  if (proc && proc.exitCode === null) proc.kill();
  proc = null;
}
