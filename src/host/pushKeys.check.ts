// Run (Windows only; don't type meanwhile):
//   npx esbuild src/host/pushKeys.check.ts --bundle --platform=node --external:electron --outfile=node_modules/.cache/pushKeys.cjs && node node_modules/.cache/pushKeys.cjs
// The push-to-talk release helper: it reads only the keys it's asked about, and says "up" once when one is
// released. F23 and F24 are held down by a second PowerShell for 600 ms (they do nothing in any app).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PushKeys, pushKeysScript } from "./pushKeys";

const script = pushKeysScript();
assert.match(script, /GetAsyncKeyState/);
assert.doesNotMatch(script, /GetKeyboardState|SetWindowsHookEx|GetKeyState\b/, "no reading of other keys");
assert.doesNotMatch(script, /Out-File|Set-Content|Add-Content/, "writes nothing anywhere");

const HOLD = `
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class PkHold { [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra); }
"@
[PkHold]::keybd_event(0x86, 0, 0, [UIntPtr]::Zero); [PkHold]::keybd_event(0x87, 0, 0, [UIntPtr]::Zero)
[Console]::Out.WriteLine('down')
Start-Sleep -Milliseconds 600
[PkHold]::keybd_event(0x87, 0, 2, [UIntPtr]::Zero); [PkHold]::keybd_event(0x86, 0, 2, [UIntPtr]::Zero)
`;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  if (process.platform !== "win32") {
    console.log("pushKeys check skipped (Windows only)");
    return;
  }
  const keys = new PushKeys();
  assert.equal(keys.start(), true);
  for (let i = 0; i < 100 && !keys.alive; i++) await wait(100);
  assert.equal(keys.alive, true, "the helper is ready");

  // keys not down: "up" at once (a very quick tap)
  let ups = 0;
  keys.watch([0x86, 0x87], () => ups++);
  await wait(500);
  assert.equal(ups, 1, "released already: up at once");

  // held for 600 ms: one "up" after about that long
  const holdFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "clowder-pushkeys-check-")), "hold.ps1");
  fs.writeFileSync(holdFile, HOLD, "utf8");
  const holder = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", holdFile], { windowsHide: true });
  const down = new Promise<void>((resolve) => holder.stdout.on("data", (d: Buffer) => d.toString().includes("down") && resolve()));
  await down;
  const t0 = Date.now();
  let upAt = 0;
  keys.watch([0x86, 0x87], () => {
    ups++;
    upAt = Date.now();
  });
  await wait(1500);
  assert.equal(ups, 2, "one up for the hold");
  const ms = upAt - t0;
  assert.ok(ms >= 400 && ms <= 1200, `up after the release (${ms} ms)`);

  // a cancelled watch never calls back
  let cancelled = 0;
  keys.watch([0x86, 0x87], () => cancelled++);
  keys.cancel();
  await wait(400);
  assert.equal(cancelled, 0);

  let exited = false;
  keys.onExit = () => (exited = true);
  keys.dispose();
  await wait(500);
  assert.equal(keys.alive, false);
  assert.equal(exited, true);
  // with no helper, a watch says up at once (every press is a tap)
  let late = 0;
  keys.watch([0x11], () => late++);
  assert.equal(late, 1);
  console.log("pushKeys ok");
}
main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
