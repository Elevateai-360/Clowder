// Run (Windows only, opens a small window for a few seconds):
//   npx esbuild src/host/staleClick.check.ts --bundle --platform=node --external:electron --outfile=node_modules/.cache/staleClick.cjs && node node_modules/.cache/staleClick.cjs
// A This PC click acts on the control read earlier. If that control was renamed or removed since the
// read, the click is refused and nothing is pressed (Open Skydive's stale-target guard).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { clickControl, initComputer, screenNow, listWindows, readWindow, stopComputer } from "./computer";

const TITLE = "Clowder stale-click fixture";
// WPF: its buttons show up as Buttons in UI Automation (WinForms buttons show up as Panes)
const FIXTURE = `
Add-Type -AssemblyName PresentationFramework
$w = New-Object System.Windows.Window; $w.Title = '${TITLE}'; $w.Width = 420; $w.Height = 140
$p = New-Object System.Windows.Controls.StackPanel; $p.Orientation = 'Horizontal'
$a = New-Object System.Windows.Controls.Button; $a.Content = 'Rename'; $a.Width = 110; $a.Margin = '5'
$b = New-Object System.Windows.Controls.Button; $b.Content = 'Save'; $b.Width = 110; $b.Margin = '5'
$c = New-Object System.Windows.Controls.Button; $c.Content = 'Remove me'; $c.Width = 110; $c.Margin = '5'
$a.Add_Click({ $b.Content = 'Delete all'; [void]$p.Children.Remove($c) })
$b.Add_Click({ Set-Content -Path $env:TK_MARKER -Value 'clicked' })
[void]$p.Children.Add($a); [void]$p.Children.Add($b); [void]$p.Children.Add($c)
$w.Content = $p
[void]$w.ShowDialog()
`;

async function main(): Promise<void> {
  if (process.platform !== "win32") {
    console.log("staleClick check skipped (Windows only)");
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clowder-stale-"));
  const marker = path.join(dir, "save-clicked.txt");
  const script = path.join(dir, "fixture.ps1");
  fs.writeFileSync(script, FIXTURE, "utf8");
  initComputer(dir);
  const fixture = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script], { env: { ...process.env, TK_MARKER: marker } });
  try {
    let handle = 0;
    for (let i = 0; i < 40 && !handle; i++) {
      await new Promise((r) => setTimeout(r, 250));
      const m = (await listWindows()).match(new RegExp(`- (\\d+): ${TITLE}`));
      if (m) handle = Number(m[1]);
    }
    assert.ok(handle, "fixture window didn't appear");
    // before anything is read: this window is open, nothing is chosen, and a made-up number isn't a window
    assert.equal(await screenNow().open(handle), true);
    assert.equal(await screenNow().open(1), false);
    assert.equal(screenNow().target, 0);
    // the form may still be laying out its buttons
    let read = "";
    for (let i = 0; i < 20 && !/Button "Save"/.test(read); i++) {
      read = await readWindow(handle);
      if (!/Button "Save"/.test(read)) await new Promise((r) => setTimeout(r, 250));
    }
    const index = (name: string) => Number(read.match(new RegExp(`\\[(\\d+)\\] Button "${name}"`))?.[1]);
    const [rename, save, remove] = [index("Rename"), index("Save"), index("Remove me")];
    assert.ok(rename && save && remove, `controls not found in:\n${read}`);

    assert.equal(screenNow().target, handle);
    assert.ok(screenNow().controls.has(save));
    await clickControl(rename); // renames "Save" to "Delete all" and removes "Remove me"
    await new Promise((r) => setTimeout(r, 300));

    await assert.rejects(clickControl(save), (e: Error) => /changed/i.test(e.message) && /Delete all/.test(e.message) && /read the window again/i.test(e.message));
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(fs.existsSync(marker), false, "the renamed button was pressed");

    await assert.rejects(clickControl(remove), (e: Error) => /gone/i.test(e.message) && /read the window again/i.test(e.message));

    // after a fresh read, the same button can be clicked under its new name
    const again = await readWindow(handle);
    const renamed = Number(again.match(/\[(\d+)\] Button "Delete all"/)?.[1]);
    await clickControl(renamed);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(fs.existsSync(marker), true, "a fresh read should allow the click");
    console.log("staleClick checks passed");
  } finally {
    fixture.kill();
    stopComputer();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
