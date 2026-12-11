// Build the Linux version on GitHub's Linux machines and attach it to the release.
//
//   npm run release:linux                 (the version in package.json; its release must exist)
//   npm run release:linux -- --run <id>   (attach an already finished build instead of starting one)
//
// 1. push the source to the private source repo (a release already committed it)
// 2. start the "Linux build" workflow there and wait for it
// 3. download the AppImage, the .deb and the AppImage's update feed from a temporary
//    release the build made in the source repo, deleted once they're attached
// 4. upload them to the public release with this computer's own GitHub login
// 5. add the Linux install steps to the release page (once)
import { execSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SOURCE_REPO = "Barry-Anil/clowder-src";
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const version = pkg.version;
const publicRepo = `${pkg.build.publish[0].owner}/${pkg.build.publish[0].repo}`;
const out = join(process.env.LOCALAPPDATA ?? tmpdir(), "tombot-release", version, "linux");

const sh = (cmd) => execSync(cmd, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const run = (cmd, args) => {
  console.log(`\n> ${cmd} ${args.join(" ")}`);
  return spawnSync(cmd, args, { stdio: "inherit", shell: true }).status === 0;
};
const fail = (message) => {
  console.error(`\nLinux build: ${message}`);
  process.exit(1);
};

const given = process.argv.includes("--run") ? process.argv[process.argv.indexOf("--run") + 1] : "";
let runId = /^\d+$/.test(given ?? "") ? given : "";

if (!runId) {
  if (!existsSync(".git")) fail(`this folder isn't connected to ${SOURCE_REPO} yet.`);
  // ---- 1. the source (the Mac step usually pushed it already; this is a no-op then)
  if (sh("git status --porcelain")) fail("there are uncommitted changes. Run the release (or the Mac step) first, which commits them after a secret check.");
  if (!run("git", ["push", "-q", "origin", "HEAD:main"])) fail("couldn't push the source.");
  const sha = sh("git rev-parse HEAD");

  // ---- 2. build it on Linux
  const started = Date.now();
  if (!run("gh", ["workflow", "run", "linux.yml", "-R", SOURCE_REPO, "--ref", "main", "-f", `version=${version}`])) fail("couldn't start the Linux build.");
  for (let i = 0; i < 30 && !runId; i++) {
    execSync(process.platform === "win32" ? "ping -n 3 127.0.0.1 >NUL" : "sleep 2");
    const list = JSON.parse(sh(`gh run list -R ${SOURCE_REPO} --workflow linux.yml --limit 5 --json databaseId,headSha,createdAt`));
    const mine = list.find((r) => r.headSha === sha && new Date(r.createdAt).getTime() >= started - 60_000);
    if (mine) runId = String(mine.databaseId);
  }
  if (!runId) fail("the Linux build didn't start.");
  console.log(`\nLinux build running: https://github.com/${SOURCE_REPO}/actions/runs/${runId}`);
  if (!run("gh", ["run", "watch", runId, "-R", SOURCE_REPO, "--exit-status", "--interval", "20"])) fail(`the Linux build failed. See https://github.com/${SOURCE_REPO}/actions/runs/${runId}`);
}

// ---- 3. fetch the packages (each build into its own folder: a rebuild never collides)
const dl = join(out, runId);
mkdirSync(dl, { recursive: true });
// the build hands its files over on a temporary release in the source repo (not Actions storage)
const handover = `build-linux-${version}-${runId}`;
if (!readdirSync(dl).length && !run("gh", ["release", "download", handover, "-R", SOURCE_REPO, "-D", `"${dl}"`, "--clobber"])) fail("couldn't download the Linux build.");
const files = readdirSync(dl).filter((f) => /^Clowder-.*\.(AppImage|deb)$/.test(f) || f === "latest-linux.yml");
const appImage = files.find((f) => f.endsWith(".AppImage"));
const deb = files.find((f) => f.endsWith(".deb"));
if (!appImage || !deb) fail("the Linux build is missing the AppImage or the .deb.");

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
// gone already when an earlier attempt attached the files; that's fine
spawnSync("gh", ["release", "delete", handover, "-R", SOURCE_REPO, "--yes", "--cleanup-tag"], { stdio: "inherit", shell: true });

// ---- 5. how to install it on Linux, on the release page (once)
const MARK = "<!-- linux-install -->";
const body = JSON.parse(sh(`gh release view v${version} -R ${publicRepo} --json body`)).body ?? "";
if (!body.includes(MARK)) {
  const notes = join(dl, "notes.md");
  writeFileSync(
    notes,
    `${body.trimEnd()}

${MARK}
### Installing on Linux

- **Ubuntu, Debian and similar:** download **${deb}**, then run \`sudo apt install ./${deb}\` in the folder you saved it to. Clowder appears in your apps.
- **Any other distribution:** download **${appImage}**, make it executable (right-click → Properties → Allow executing as program, or \`chmod +x ${appImage}\`), then double-click it. If it doesn't start, install FUSE 2 (on Ubuntu 24.04: \`sudo apt install libfuse2t64\`).

Clowder tells you when a new version is out. "This PC" (agents using your other windows) works on Windows only for now; everything else is the same.`,
    "utf8",
  );
  if (!run("gh", ["release", "edit", `v${version}`, "-R", publicRepo, "--notes-file", `"${notes}"`])) console.error("\nCouldn't add the Linux install steps to the release page.");
}
console.log(`\nLinux build of Clowder ${version} is on the release: ${files.join(", ")}`);
