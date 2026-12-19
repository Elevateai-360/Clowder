// Builds the Mac "This PC" helper (native/mac-computer, clowder-computer).
//   node scripts/mac-helper.mjs             development build: swift build -c release
//   node scripts/mac-helper.mjs --universal arm64 + x86_64 build, copied to build/mac-bin/clowder-computer
//                                           (what electron-builder packs into the app; used by CI)
// Elsewhere than macOS it prints "Mac only, skipped" and exits 0.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";

if (process.platform !== "darwin") {
  console.log("Mac only, skipped");
  process.exit(0);
}

const root = path.resolve(import.meta.dirname, "..");
const pkg = path.join(root, "native", "mac-computer");
const universal = process.argv.includes("--universal");
const args = ["build", "-c", "release", ...(universal ? ["--arch", "arm64", "--arch", "x86_64"] : [])];

const res = spawnSync("swift", args, { cwd: pkg, stdio: "inherit" });
if (res.error || res.status !== 0) {
  console.error(res.error ? `Could not run swift: ${res.error.message}` : `swift build failed (${res.status})`);
  process.exit(res.status || 1);
}

if (universal) {
  const from = path.join(pkg, ".build", "apple", "Products", "Release", "clowder-computer");
  const dir = path.join(root, "build", "mac-bin");
  mkdirSync(dir, { recursive: true });
  copyFileSync(from, path.join(dir, "clowder-computer"));
  console.log(`Copied ${from} to ${dir}`);
}
