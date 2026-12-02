// Build the cloud desktop bundle: the built app (no source, no secrets) that a
// cloud desktop's Docker image downloads from the GitHub release.
//
//   node scripts/build-worker.mjs [outDir]   (after `vite build` and build-host)
//
// Writes clowder-worker-<version>.tgz with dist/, electron/{main,preload,host}.cjs,
// a trimmed package.json (electron as a normal dependency) and start.sh.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const electron = JSON.parse(fs.readFileSync(path.join(root, "node_modules", "electron", "package.json"), "utf8")).version;
const out = path.resolve(process.argv[2] ?? path.join(root, "release"));
const name = `clowder-worker-${pkg.version}.tgz`;

for (const need of ["dist/index.html", "electron/main.cjs", "electron/preload.cjs", "electron/host.cjs"]) {
  if (!fs.existsSync(path.join(root, need))) {
    console.error(`Missing ${need}: run vite build and scripts/build-host.mjs first.`);
    process.exit(1);
  }
}

// staged next to the output, so tar only ever sees short relative paths (no drive letters)
fs.mkdirSync(out, { recursive: true });
const stage = fs.mkdtempSync(path.join(out, ".worker-stage-"));
try {
  fs.cpSync(path.join(root, "dist"), path.join(stage, "dist"), { recursive: true });
  fs.mkdirSync(path.join(stage, "electron"));
  for (const f of ["main.cjs", "preload.cjs", "host.cjs"]) fs.copyFileSync(path.join(root, "electron", f), path.join(stage, "electron", f));
  fs.writeFileSync(
    path.join(stage, "package.json"),
    JSON.stringify(
      {
        name: "clowder-worker",
        productName: pkg.productName,
        version: pkg.version,
        private: true,
        main: "electron/main.cjs",
        dependencies: { electron, pg: pkg.dependencies.pg, "electron-updater": pkg.dependencies["electron-updater"] },
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(stage, "start.sh"),
    [
      "#!/bin/sh",
      "# Start the cloud desktop: Clowder headless on a virtual screen.",
      "set -e",
      'FLAGS="--disable-gpu --disable-dev-shm-usage"',
      "# Chromium's own sandbox needs user namespaces; many containers don't allow them.",
      'if [ "$CLOWDER_NO_SANDBOX" = "1" ] || ! unshare --user --map-root-user true 2>/dev/null; then',
      "  echo \"clowder: Chromium's sandbox isn't available in this container; running with --no-sandbox (the container is the isolation boundary)\"",
      '  FLAGS="$FLAGS --no-sandbox"',
      "fi",
      'exec xvfb-run -a -s "-screen 0 1280x800x24" node_modules/.bin/electron $FLAGS .',
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  const target = path.join(out, name);
  fs.rmSync(target, { force: true });
  // Windows 10+ ships bsdtar as tar.exe; GNU tar (Git Bash) would read "C:" as a host
  execFileSync("tar", ["-czf", name, "-C", path.basename(stage), "."], { stdio: "inherit", cwd: out });
  console.log(`worker bundle: ${path.relative(root, target)} (${(fs.statSync(target).size / 1024 / 1024).toFixed(1)} MB, electron ${electron})`);
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
