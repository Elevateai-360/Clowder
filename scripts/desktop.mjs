// Runs the desktop app: starts Vite, waits for it, then opens the Electron
// shell. Killing the window shuts the dev server down with it.
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { setTimeout as sleep } from "node:timers/promises";
import path from "node:path";
import { existsSync } from "node:fs";

const require = createRequire(import.meta.url);
const electronPath = require("electron");
const root = path.resolve(import.meta.dirname, "..");
const viteBin = path.join(root, "node_modules", "vite", "bin", "vite.js");
const captureArg = process.argv.find((a) => a.startsWith("--capture="));

// Mac: build the "This PC" helper every run. Swift's build is incremental, so this is quick when nothing
// changed, and a helper left over from older Swift sources never runs. A failure only means This PC
// may not work (or runs the old helper) in this run.
if (process.platform === "darwin") {
  const helper = path.join(root, "native", "mac-computer", ".build", "release", "clowder-computer");
  const built = spawnSync(process.execPath, [path.join(root, "scripts", "mac-helper.mjs")], { cwd: root, stdio: "inherit" });
  if (built.status !== 0) {
    console.warn(
      existsSync(helper)
        ? "Warning: the Mac helper didn't build, so this run uses the helper from the last good build."
        : "Warning: the Mac helper didn't build, so This PC won't work in this run.",
    );
  }
}

// An inherited ELECTRON_RUN_AS_NODE=1 would run Electron as plain Node and the
// main process would get no `app`/`BrowserWindow`, so strip it explicitly.
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const vite = spawn(process.execPath, [viteBin, "--port", "5211", "--strictPort"], {
  cwd: root,
  stdio: "inherit",
  env,
});

async function waitForServer(url) {
  for (let i = 0; i < 120; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* still starting */
    }
    await sleep(250);
  }
  throw new Error(`Vite never answered at ${url}`);
}

const shutdown = () => {
  if (!vite.killed) vite.kill();
};

try {
  await waitForServer("http://127.0.0.1:5211/");
  // Dev runs only: Chromium's OS sandbox can't start from this project folder
  // (its inherited permissions make sandboxed child processes crash with
  // 0x80000003 before any app code runs). Installed builds keep the sandbox.
  // Set CLOWDER_DEV_SANDBOX=1 to try with it on.
  const sandboxArgs = process.env.CLOWDER_DEV_SANDBOX === "1" ? [] : ["--no-sandbox"];
  const electron = spawn(electronPath, [".", ...sandboxArgs, ...(captureArg ? [captureArg] : [])], {
    cwd: root,
    stdio: "inherit",
    env,
  });
  electron.on("exit", (code) => {
    shutdown();
    process.exit(code ?? 0);
  });
} catch (error) {
  console.error(error);
  shutdown();
  process.exit(1);
}

process.on("SIGINT", () => {
  shutdown();
  process.exit(0);
});
