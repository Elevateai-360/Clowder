// Build the Mac version on GitHub's Mac machines and attach it to the release.
//
//   npm run release:mac        (the version in package.json; its release must exist)
//
// 1. commit the source and push it to the private source repo (secret-scanned first)
// 2. start the "Mac build" workflow there and wait for it
// 3. download the two disk images (Apple Silicon, Intel) from a temporary release
//    the build made in the source repo, which is deleted once they're attached
// 4. upload them to the public release with this computer's own GitHub login
//
// The private repo never gets access to the public one: the files come back here.
import { execSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SOURCE_REPO = "Barry-Anil/clowder-src";
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const version = pkg.version;
const publicRepo = `${pkg.build.publish[0].owner}/${pkg.build.publish[0].repo}`;
const out = join(process.env.LOCALAPPDATA ?? tmpdir(), "tombot-release", version, "mac");
const dmgs = [`Clowder-${version}-arm64.dmg`, `Clowder-${version}-x64.dmg`];
// a signed build also brings the update files (zips, blockmaps, latest-mac.yml)
let files = dmgs;

const sh = (cmd) => execSync(cmd, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const run = (cmd, args) => {
  console.log(`\n> ${cmd} ${args.join(" ")}`);
  const r = spawnSync(cmd, args, { stdio: "inherit", shell: true });
  return r.status === 0;
};
const fail = (message) => {
  console.error(`\nMac build: ${message}`);
  process.exit(1);
};

// --notes-only: just add the Mac install steps to an existing release page
const notesOnly = process.argv.includes("--notes-only");
if (!notesOnly && !existsSync(".git")) fail(`this folder isn't connected to ${SOURCE_REPO} yet.`);

if (!notesOnly) {
// ---- 1. commit and push the source, never a key or a password
sh("git add -A");
const staged = sh("git diff --cached --name-only");
if (staged) {
  const diff = sh("git diff --cached -U0 --no-color");
  const secret =
    /postgres(ql)?:\/\/[^\s"'`]*:[^\s"'`@<]+@(?!host[:/])|sk-(ant-)?[A-Za-z0-9_-]{24,}|gsk_[A-Za-z0-9]{20,}|\bak_[A-Za-z0-9]{16,}|\bck_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{30,}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|-----BEGIN (RSA |EC )?PRIVATE KEY-----/;
  let file = "";
  const hits = [];
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ b/")) file = line.slice(6);
    else if (line.startsWith("+") && !line.startsWith("+++") && file !== "package-lock.json" && secret.test(line)) hits.push(file);
  }
  if (hits.length) {
    sh("git reset -q");
    fail(`these changed files look like they contain a key or password, so nothing was pushed: ${[...new Set(hits)].join(", ")}`);
  }
  sh(`git commit -q -m "Clowder ${version}"`);
}
if (!run("git", ["push", "-q", "origin", "HEAD:main"])) fail("couldn't push the source.");
const sha = sh("git rev-parse HEAD");

// ---- 2. build it on a Mac
const started = Date.now();
if (!run("gh", ["workflow", "run", "mac.yml", "-R", SOURCE_REPO, "--ref", "main", "-f", `version=${version}`])) fail("couldn't start the Mac build.");
let runId = "";
for (let i = 0; i < 30 && !runId; i++) {
  execSync(process.platform === "win32" ? "ping -n 3 127.0.0.1 >NUL" : "sleep 2");
  const list = JSON.parse(sh(`gh run list -R ${SOURCE_REPO} --workflow mac.yml --limit 5 --json databaseId,headSha,createdAt`));
  const mine = list.find((r) => r.headSha === sha && new Date(r.createdAt).getTime() >= started - 60_000);
  if (mine) runId = String(mine.databaseId);
}
if (!runId) fail("the Mac build didn't start.");
console.log(`\nMac build running: https://github.com/${SOURCE_REPO}/actions/runs/${runId}`);
if (!run("gh", ["run", "watch", runId, "-R", SOURCE_REPO, "--exit-status", "--interval", "20"])) fail(`the Mac build failed. See https://github.com/${SOURCE_REPO}/actions/runs/${runId}`);

// ---- 3. fetch the disk images (each build into its own folder: a rebuild never collides)
const dl = join(out, runId);
mkdirSync(dl, { recursive: true });
// the build hands its files over on a temporary release in the source repo (not Actions storage)
const handover = `build-mac-${version}-${runId}`;
if (!run("gh", ["release", "download", handover, "-R", SOURCE_REPO, "-D", `"${dl}"`, "--clobber"])) fail("couldn't download the Mac build.");
for (const f of dmgs) if (!existsSync(join(dl, f))) fail(`the Mac build has no ${f}.`);
files = readdirSync(dl).filter((f) => /^Clowder-.*\.(dmg|zip|blockmap)$/.test(f));
// the self-update feed only for a signed build: it points at the .zip files only signed builds make
if (files.some((f) => f.endsWith(".zip")) && existsSync(join(dl, "latest-mac.yml"))) files.push("latest-mac.yml");

// ---- 4. attach them to the public release, checking every byte arrived
const remote = () => new Map(JSON.parse(sh(`gh release view v${version} -R ${publicRepo} --json assets`)).assets.map((a) => [a.name, a.size]));
const wrong = () => {
  const have = remote();
  return files.filter((f) => have.get(f) !== statSync(join(dl, f)).size);
};
let bad = wrong();
for (let round = 1; round <= 3 && bad.length; round++) {
  run("gh", ["release", "upload", `v${version}`, ...bad.map((f) => `"${join(dl, f)}"`), "-R", publicRepo, "--clobber"]);
  bad = wrong();
}
if (bad.length) fail(`couldn't upload ${bad.join(", ")} to the release.`);
if (!run("gh", ["release", "delete", handover, "-R", SOURCE_REPO, "--yes", "--cleanup-tag"])) console.error(`\nCouldn't delete the temporary release ${handover} in ${SOURCE_REPO}; delete it by hand.`);

}

// ---- 5. how to install it on a Mac, on the release page (once)
const MARK = "<!-- mac-install -->";
const release = JSON.parse(sh(`gh release view v${version} -R ${publicRepo} --json body,assets`));
const body = release.body ?? "";
// only signed builds make the .zip a Mac app updates itself from
const signed = (release.assets ?? []).some((a) => a.name === `Clowder-${version}-arm64.zip`);
if (!body.includes(MARK)) {
  mkdirSync(out, { recursive: true });
  const notes = join(out, "notes.md");
  writeFileSync(notes, `${body.trimEnd()}\n\n${MAC_STEPS(version, signed)}`, "utf8");
  if (!run("gh", ["release", "edit", `v${version}`, "-R", publicRepo, "--notes-file", `"${notes}"`])) console.error("\nCouldn't add the Mac install steps to the release page.");
}
console.log(`\nMac build of Clowder ${version} is on the release: ${files.join(", ")}`);

function MAC_STEPS(v, isSigned) {
  const pick = `1. Download **Clowder-${v}-arm64.dmg** for Apple Silicon Macs (M1 and newer), or **Clowder-${v}-x64.dmg** for older Intel Macs. Not sure? Apple menu → About This Mac: "Chip: Apple M…" means Apple Silicon.
2. Open the .dmg and drag **Clowder** into **Applications**.`;
  if (isSigned) {
    return `${MARK}
### Installing on a Mac

${pick}
3. Open Clowder. It's signed and notarized by Apple, so it opens like any other app.

Updates install themselves, the same as on Windows. "This PC" (agents using your other windows) works on Windows only for now; everything else is the same.`;
  }
  return `${MARK}
### Installing on a Mac

${pick}
3. Open Clowder. The first time, macOS says it can't check the app for malicious software, because Clowder isn't signed with an Apple Developer ID yet. Click **Done**, then go to **System Settings → Privacy & Security**, scroll down, click **Open Anyway** next to Clowder, and confirm. You only do this once.

On a Mac, updates don't install themselves yet: when a new version is out, Clowder tells you and **Download** opens the new .dmg. "This PC" (agents using your other windows) works on Windows only for now; everything else is the same.`;
}
