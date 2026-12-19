/**
 * The push-to-talk release helper (reach design §2). Electron reports only that the shortcut was pressed, so a
 * small PowerShell process, started when push-to-talk is turned on and idle until a press, checks the
 * shortcut's own keys every 30 ms after a press and prints "up" once one of them is released. It is asked about
 * those keys only, only between a press and its release, and writes nothing anywhere. It ends when its input
 * closes (Clowder quits or turns push-to-talk off).
 */
import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SCRIPT = `$ErrorActionPreference = 'Stop'
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class ClowderPushKeys { [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk); }
"@
[Console]::Out.WriteLine('ready')
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line -match '^watch ([0-9]+(,[0-9]+)*)$') {
    $vks = $Matches[1].Split(',') | ForEach-Object { [int]$_ }
    while ($true) {
      $down = $true
      foreach ($k in $vks) { if (([ClowderPushKeys]::GetAsyncKeyState($k) -band 0x8000) -eq 0) { $down = $false; break } }
      if (-not $down) { break }
      Start-Sleep -Milliseconds 30
    }
    [Console]::Out.WriteLine('up')
  }
}
`;

export function pushKeysScript(): string {
  return SCRIPT;
}

type Spawn = (cmd: string, args: string[], opts: { windowsHide: boolean }) => ChildProcessWithoutNullStreams;

export class PushKeys {
  private child: ChildProcessWithoutNullStreams | null = null;
  private ready = false;
  /** one entry per watch sent, in order (the helper answers them in order); null = cancelled */
  private waiting: ((() => void) | null)[] = [];
  /** the helper ended (crashed, or was disposed) */
  onExit?: () => void;

  constructor(private readonly spawn: Spawn = nodeSpawn as unknown as Spawn) {}

  /** Start the helper. False if it couldn't be started (every press is then a tap). */
  start(): boolean {
    if (this.child) return true;
    try {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clowder-push-"));
      const file = path.join(dir, "push-keys.ps1");
      fs.writeFileSync(file, `\uFEFF${SCRIPT}`, "utf8");
      const ps = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      const child = this.spawn(ps, ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file], { windowsHide: true });
      this.child = child;
      let rest = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        const lines = (rest + chunk).split(/\r?\n/);
        rest = lines.pop() ?? "";
        for (const l of lines) {
          if (l === "ready") this.ready = true;
          else if (l === "up") this.waiting.shift()?.();
        }
      });
      child.on("error", () => this.gone(child));
      child.on("exit", () => {
        this.gone(child);
        fs.rm(dir, { recursive: true, force: true }, () => undefined);
      });
      return true;
    } catch {
      this.child = null;
      return false;
    }
  }

  /** Running and ready: a release can be told apart from a press. */
  get alive(): boolean {
    return this.child !== null && this.ready;
  }

  /** Call `onUp` once, when one of these keys is released. Without the helper, at once. */
  watch(vks: number[], onUp: () => void): void {
    if (!this.alive || !vks.length) return onUp();
    this.waiting.push(onUp);
    try {
      this.child!.stdin.write(`watch ${vks.join(",")}\n`);
    } catch {
      this.waiting.pop();
      onUp();
    }
  }

  /** The press was cancelled: its release no longer matters. */
  cancel(): void {
    if (this.waiting.length) this.waiting[this.waiting.length - 1] = null;
  }

  dispose(): void {
    const c = this.child;
    if (!c) return;
    try {
      c.stdin.end();
      c.kill();
    } catch {
      // already gone
    }
  }

  private gone(child: ChildProcessWithoutNullStreams): void {
    if (this.child !== child) return;
    this.child = null;
    this.ready = false;
    // a press still held when the helper died isn't reported as released: the owner decides (onExit)
    this.waiting = [];
    this.onExit?.();
  }
}
