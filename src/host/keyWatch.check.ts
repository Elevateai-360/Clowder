// Run (Windows only, opens a small window for a moment):
//   npx esbuild src/host/keyWatch.check.ts --bundle --platform=node --external:electron --outfile=node_modules/.cache/keyWatch.cjs && node node_modules/.cache/keyWatch.cjs
// The take-over watcher in raw mode: keys the agent sends (simulated, no device) come out as "u",
// never as a real key "k" or a real Esc "e". Real keys were checked by hand (the spike) and in the in-app test.
// Don't type or click during the check: real input shows up as "k"/"e" and fails it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { watchScript } from "./takeover";

// Sends keys the way the agent does, into its own small window only: a stray Esc in whatever app
// is in front could cancel something there. F24 does nothing in any app.
const INJECT = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class KwInject {
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
}
"@
$f = New-Object System.Windows.Forms.Form; $f.Text = 'Clowder key-watch check'; $f.TopMost = $true; $f.Width = 300; $f.Height = 80
$f.Add_Shown({
  # sending our own (harmless) key first makes this process the last input source, which Windows
  # requires before it lets a window come to the front
  [KwInject]::keybd_event(0x87, 0, 0, [UIntPtr]::Zero); [KwInject]::keybd_event(0x87, 0, 2, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 100
  $f.Activate(); [void][KwInject]::SetForegroundWindow($f.Handle)
  Start-Sleep -Milliseconds 300
  if ([KwInject]::GetForegroundWindow() -eq $f.Handle) {
    [System.Windows.Forms.SendKeys]::SendWait('{ESC}'); Start-Sleep -Milliseconds 200
    [System.Windows.Forms.SendKeys]::SendWait('{ESC}'); Start-Sleep -Milliseconds 100
    [System.Windows.Forms.SendKeys]::SendWait('+')
    [Console]::Out.WriteLine('sent esc')
  } else { [Console]::Out.WriteLine('no focus') }
  $f.Close()
})
[void]$f.ShowDialog()
`;

function ps(file: string, args: string[] = []) {
  return spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file, ...args]);
}

async function main(): Promise<void> {
  if (process.platform !== "win32") {
    console.log("keyWatch check skipped (Windows only)");
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clowder-keywatch-"));
  const watchFile = path.join(dir, "watch.ps1");
  const injectFile = path.join(dir, "inject.ps1");
  fs.writeFileSync(watchFile, `﻿${watchScript()}`, "utf8");
  fs.writeFileSync(injectFile, INJECT, "utf8");
  const watcher = ps(watchFile, [String(process.pid), "raw"]);
  let out = "";
  let err = "";
  watcher.stdout.setEncoding("utf8").on("data", (c: string) => (out += c));
  watcher.stderr.setEncoding("utf8").on("data", (c: string) => (err += c));
  try {
    for (let i = 0; i < 100 && !/^(ready \w+|fallback)\r?$/m.test(out); i++) await new Promise((r) => setTimeout(r, 100));
    assert.doesNotMatch(out, /^fallback/m, "raw input couldn't be registered");
    assert.match(out, /^ready raw\r?$/m, `watcher didn't start: ${out} ${err}`);

    const inject = ps(injectFile);
    let said = "";
    inject.stdout.setEncoding("utf8").on("data", (c: string) => (said += c));
    await new Promise((r) => inject.on("exit", r));
    await new Promise((r) => setTimeout(r, 2000));

    const lines = out.split(/\r?\n/).filter(Boolean);
    assert.ok(lines.includes("u"), `no "u" for the agent's keys: ${lines.join(",")}`);
    // input raw input saw only as "no device" is still reported by the poll, under today's rules
    assert.ok(lines.includes("i"), `the poll didn't report the agent's keys: ${lines.join(",")}`);
    assert.ok(!lines.includes("k"), `a real key was seen (were you typing? run it again hands-off): ${lines.join(",")}`);
    assert.ok(!lines.includes("e"), `a real Esc was seen (were you typing? run it again hands-off): ${lines.join(",")}`);
    if (!/sent esc/.test(said)) console.log("note: the check window didn't get focus, so only F24 was sent (Esc not covered this run)");
    assert.equal(err.trim(), "", `watcher wrote errors: ${err}`);
  } finally {
    watcher.kill();
  }
  console.log("keyWatch checks passed");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
