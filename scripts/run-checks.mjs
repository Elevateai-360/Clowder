// Runs the project's *.check.* files: `npm run checks -- [name...] [--all] [--verbose]`.
//
// - .ts/.tsx checks are bundled with esbuild (Node platform, CommonJS, or ESM when CommonJS
//   can't hold them) into node_modules/.cache/clowder-checks/, then run with Node.
// - .mjs/.cjs checks run as they are. A few need Electron and run under it (see ELECTRON_RUN).
// - Each check gets 120 seconds (CLOWDER_CHECK_LIMIT_MS changes it); on timeout the check and
//   everything it started is ended. One line per failure, then a total; the exit code is 1 on
//   any failure (or when nothing ran).
// - Names filter the run: `npm run checks -- voiceBridge "vision*"` runs voiceBridge.check.* and
//   every vision*.check.*. A name with no wildcard also runs a check from the skip list.
// - Checks that need hardware or a desktop session are skipped unless you pass --all
//   (`npm run checks -- --all`; see SKIP).
// - Logs: node_modules/.cache/clowder-checks/logs/. Pass --verbose (`npm run checks -- --verbose`; on by default in CI) to
//   print the end of each failing check's log.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const root = path.resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const LIMIT_MS = Number(process.env.CLOWDER_CHECK_LIMIT_MS) || 120_000;
const cache = path.join(root, "node_modules", ".cache", "clowder-checks");
const logs = path.join(cache, "logs");

/**
 * Skipped by default; `--all` (or naming the check) runs them. `only` limits a check to one OS:
 * it is skipped elsewhere even with --all.
 */
const SKIP = {
  "src/host/voice/worker.check.cjs": { why: "needs Electron and the downloaded speech model (PARAKEET_DIR)" },
  "src/host/voice/speechWorker.check.cjs": { why: "needs Electron (a real utility process) and the downloaded Supertonic voice" },
  "src/host/voice/supertonic.check.ts": { why: "runs the downloaded Supertonic voice when this computer has it" },
  "src/host/keyWatch.check.ts": { why: "watches the real keyboard; fails if anyone types or clicks meanwhile", only: "win32" },
  "src/host/pushKeys.check.ts": { why: "presses real keys through Windows; fails if anyone types meanwhile", only: "win32" },
  "src/host/staleClick.check.ts": { why: "opens a real window and clicks in it (needs a desktop session)", only: "win32" },
};

/** Checks that must run inside Electron rather than Node (they use `app` / `utilityProcess`). */
const ELECTRON_RUN = new Set(["src/host/voice/worker.check.cjs", "src/host/voice/speechWorker.check.cjs"]);
/** Extra arguments for checks that need them. */
const ARGS = { "scripts/voice-packaged.check.cjs": ["--dev"] };

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log("usage: npm run checks -- [name...] [--all] [--verbose]");
  process.exit(0);
}
// `npm run checks --all` (without `--`) hands the flag to npm, not to this script. npm passes --all on
// as npm_config_all=true and turns --verbose into npm_config_loglevel=verbose, so both forms work.
const runAll = argv.includes("--all") || /^(true|1)$/i.test(process.env.npm_config_all ?? "");
const verbose = argv.includes("--verbose") || /^(verbose|silly)$/.test(process.env.npm_config_loglevel ?? "") || !!process.env.CI;
const filters = argv.filter((a) => !a.startsWith("--"));

/** Same files as .superpowers/all.sh: tracked plus untracked-but-not-ignored, outside electron/. */
function listChecks() {
  const git = spawnSync("git", ["ls-files", "-co", "--exclude-standard"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  let files;
  if (git.status === 0) files = git.stdout.split(/\r?\n/);
  else {
    // not a git checkout (e.g. a downloaded zip): walk the folders the checks live in
    files = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
        const rel = dir ? `${dir}/${e.name}` : e.name;
        if (e.isDirectory()) {
          if (!["node_modules", ".git", "dist", "release", "electron"].includes(e.name) && !e.name.startsWith(".")) walk(rel);
        } else files.push(rel);
      }
    };
    walk("");
  }
  return files.filter((f) => /\.check\.(ts|tsx|mjs|cjs)$/.test(f) && !f.startsWith("electron/")).sort();
}

const globRe = (p) => new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}\\.check\\.`);
const matchers = filters.map((p) => ({ exact: !/[*?]/.test(p), re: globRe(p) }));

/** esbuild flags a check asks for in its first 12 lines, as all.sh reads them. */
function fileFlags(file) {
  const head = fs.readFileSync(path.join(root, file), "utf8").split(/\r?\n/).slice(0, 12).join("\n");
  return head.match(/--(external|loader|format|jsx|alias|define|main-fields|conditions):?[^\s]*/g) ?? [];
}

/** Turns CLI-style flags into esbuild build options (later flags win, as on the command line). */
function applyFlags(options, flags) {
  for (const flag of flags) {
    const m = /^--([a-z-]+)[:=]?(.*)$/.exec(flag);
    if (!m) continue;
    const [, name, value] = m;
    const kv = () => {
      const i = value.indexOf("=");
      return i < 0 ? [value, ""] : [value.slice(0, i), value.slice(i + 1)];
    };
    if (name === "external") options.external = [...(options.external ?? []), value];
    else if (name === "format") options.format = value;
    else if (name === "jsx") options.jsx = value;
    else if (name === "main-fields") options.mainFields = value.split(",");
    else if (name === "conditions") options.conditions = value.split(",");
    else if (name === "define") {
      const [k, v] = kv();
      options.define = { ...options.define, [k]: v };
    } else if (name === "alias") {
      const [k, v] = kv();
      options.alias = { ...options.alias, [k]: v };
    } else if (name === "loader") {
      const [k, v] = kv();
      options.loader = { ...options.loader, [k]: v };
    }
  }
  return options;
}

let esbuild;
async function bundle(file, out, log) {
  esbuild ??= await import("esbuild");
  const base = {
    entryPoints: [path.join(root, file)],
    absWorkingDir: root,
    bundle: true,
    platform: "node",
    external: ["electron", "sherpa-onnx-node"],
    define: { __APP_VERSION__: '"0.0.0"' },
    logLevel: "silent",
    write: true,
  };
  const flags = fileFlags(file);
  // CommonJS first; ESM when CommonJS can't hold the check (e.g. top-level await)
  for (const [format, ext] of [["cjs", "cjs"], ["esm", "mjs"]]) {
    const options = applyFlags({ ...base, external: [...base.external], define: { ...base.define } }, flags);
    if (format === "esm") options.format = "esm";
    else options.format ??= "cjs";
    options.outfile = `${out}.${ext}`;
    try {
      await esbuild.build(options);
      return options.outfile;
    } catch (e) {
      const errors = e?.errors?.length ? e.errors.map((x) => `error: ${x.text}${x.location ? ` (${x.location.file}:${x.location.line})` : ""}`).join("\n") : String(e);
      fs.writeFileSync(log, `${errors}\n`);
    }
  }
  return null;
}

/** Electron's own data folder for Clowder, where the app downloads its voice models. */
function userDataDir() {
  if (process.platform === "win32") return path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "Clowder");
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support", "Clowder");
  return path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"), "Clowder");
}

const env = { ...process.env };
if (!env.PARAKEET_DIR) {
  // only when it's there: with PARAKEET_DIR set, the speech-model parts of the voice checks run instead of skipping
  const parakeet = path.join(userDataDir(), "voice-models", "parakeet-tdt-0.6b-v2-int8");
  if (fs.existsSync(parakeet)) env.PARAKEET_DIR = parakeet;
}

/** Ends a check and everything it started: taskkill /T on Windows, the process group elsewhere. */
function killTree(child) {
  if (process.platform === "win32") spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], { stdio: "ignore", windowsHide: true });
  else {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }
}

/** Runs a program with output to the log file (no pipes, so helpers it leaves behind can't hold the run open). */
async function run(cmd, args, log, extraEnv = {}, removeEnv = []) {
  const fd = fs.openSync(log, "a");
  const childEnv = { ...env, ...extraEnv };
  for (const k of removeEnv) delete childEnv[k];
  try {
    // POSIX: its own process group, so a timeout can end the helpers it started too
    const child = spawn(cmd, args, { cwd: root, env: childEnv, stdio: ["ignore", fd, fd], windowsHide: true, detached: process.platform !== "win32" });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, LIMIT_MS);
    const r = await new Promise((resolve) => {
      child.once("error", (error) => resolve({ error }));
      child.once("exit", (status, signal) => resolve({ status, signal }));
    });
    clearTimeout(timer);
    if (timedOut) {
      fs.appendFileSync(log, `\nerror: timed out after ${LIMIT_MS / 1000} s\n`);
      return false;
    }
    if (r.error) fs.appendFileSync(log, `\nerror: couldn't start: ${r.error.message}\n`);
    else if (r.signal) fs.appendFileSync(log, `\nerror: crashed (killed by ${r.signal})\n`);
    else if (r.status !== 0) fs.appendFileSync(log, `\nerror: exited with code ${r.status}\n`);
    return r.status === 0;
  } finally {
    fs.closeSync(fd);
  }
}

async function runCheck(file, log) {
  const name = file.replace(/[/.]/g, "_");
  fs.writeFileSync(log, "");
  if (/\.tsx?$/.test(file)) {
    const out = await bundle(file, path.join(cache, name), log);
    if (!out) return false;
    fs.writeFileSync(log, "");
    return await run(process.execPath, [out], log);
  }
  if (ELECTRON_RUN.has(file)) {
    const result = path.join(cache, `${name}.result.txt`);
    fs.rmSync(result, { force: true });
    const ok = await run(require("electron"), ["--no-sandbox", path.join(root, file)], log, { TK_OUT: result }, ["ELECTRON_RUN_AS_NODE"]);
    // the check writes its verdict to TK_OUT; some quit with 0 even on "FAIL: ..."
    const verdict = fs.existsSync(result) ? fs.readFileSync(result, "utf8") : "";
    if (verdict && !fs.readFileSync(log, "utf8").includes(verdict)) fs.appendFileSync(log, `${verdict}\n`);
    if (!verdict) fs.appendFileSync(log, "\nerror: the check wrote no result\n");
    return ok && !!verdict && !verdict.startsWith("FAIL");
  }
  return await run(process.execPath, [path.join(root, file), ...(ARGS[file] ?? [])], log);
}

/** The error message (e.g. "AssertionError [...]: ..."), else the first line mentioning an error as all.sh prints it, else the last line. */
function firstError(log) {
  const lines = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split(/\r?\n/) : [];
  const line =
    lines.find((l) => /(\w*Error\b|\berror\b|FAIL)[^;]*:/.test(l) && !/^\s+at /.test(l)) ??
    lines.find((l) => /Error|error/.test(l)) ??
    [...lines].reverse().find((l) => l.trim()) ??
    "no output";
  return line.trim().slice(0, 160);
}

fs.mkdirSync(logs, { recursive: true });
const all = listChecks();
const chosen = matchers.length ? all.filter((f) => matchers.some((m) => m.re.test(path.basename(f)))) : all;
const named = (f) => matchers.some((m) => m.exact && m.re.test(path.basename(f)));

let pass = 0;
const failed = [];
const skipped = [];
const started = Date.now();
for (const file of chosen) {
  const skip = SKIP[file];
  if (skip?.only && skip.only !== process.platform) {
    skipped.push(`${file}: ${skip.only === "win32" ? "Windows" : skip.only} only`);
    continue;
  }
  if (skip && !runAll && !named(file)) {
    skipped.push(`${file}: ${skip.why}`);
    continue;
  }
  if (process.stdout.isTTY) process.stdout.write(`\r\x1b[K${file}`);
  const log = path.join(logs, `${file.replace(/[/.]/g, "_")}.log`);
  if (await runCheck(file, log)) pass++;
  else failed.push({ file, log });
}
if (process.stdout.isTTY) process.stdout.write("\r\x1b[K");

if (skipped.length) {
  console.log(`skipped ${skipped.length} (run them with npm run checks -- --all):`);
  for (const s of skipped) console.log(`  SKIP ${s}`);
}
for (const f of failed) {
  console.log(`  FAIL ${f.file}: ${firstError(f.log)}`);
  if (verbose) {
    const tail = fs.readFileSync(f.log, "utf8").trimEnd().split(/\r?\n/).slice(-40);
    console.log(tail.map((l) => `    | ${l}`).join("\n"));
  }
}
const secs = Math.round((Date.now() - started) / 1000);
console.log(`checks: ${pass} passed, ${failed.length} failed, ${skipped.length} skipped (${secs} s)${failed.length ? `; logs in ${path.relative(root, logs)}` : ""}`);
// exitCode, not exit(): lets a piped stdout (macOS CI) finish writing the output and the total
process.exitCode = failed.length === 0 && pass > 0 ? 0 : 1;
