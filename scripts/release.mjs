// Ship a Clowder update.
//
//   1. bump "version" in package.json (e.g. 0.2.0 -> 0.3.0)
//   2. write release-notes/<version>.md (shown in the in-app update modal)
//   3. npm run release        (or `npm run release:dry` to build without publishing)
//
// Builds the Windows installer + portable exe and publishes them, with
// latest.yml, to the GitHub release v<version>. Installed copies notice it
// within a few hours (or at next launch) and offer the update.
//
// Output goes outside the project folder: editors and agent apps that watch
// the project can lock freshly written .asar files and break the build.
import { execSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dry = process.argv.includes("--dry");
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const version = pkg.version;
const notes = join("release-notes", `${version}.md`);
const out = join(process.env.LOCALAPPDATA ?? tmpdir(), "tombot-release", version);

function run(cmd, args, env = process.env) {
  console.log(`\n> ${cmd} ${args.join(" ")}`);
  const r = spawnSync(cmd, args, { stdio: "inherit", shell: true, env });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

// Sign-in is required in released builds: refuse to ship one without the account server.
const accountConfig = readFileSync(join("src", "host", "accountConfig.ts"), "utf8");
const configured = (name) => new RegExp(`export const ${name} = "[^"]{10,}"`).test(accountConfig);
if (!dry && !(configured("SUPABASE_URL") && configured("SUPABASE_PUBLISHABLE_KEY"))) {
  console.error("src/host/accountConfig.ts has no Supabase URL or publishable key, so this build would skip sign-in. Fill them in first.");
  process.exit(1);
}

if (!existsSync(notes)) {
  console.error(`Missing ${notes}. Write the release notes users will see in the update modal, then run again.`);
  process.exit(1);
}

let token = process.env.GH_TOKEN;
if (!dry && !token) {
  try {
    token = execSync("gh auth token", { encoding: "utf8" }).trim();
  } catch {
    console.error("No GH_TOKEN and `gh auth token` failed. Run `gh auth login` or set GH_TOKEN.");
    process.exit(1);
  }
}

run("npx", ["tsc", "-b"]);
run("npx", ["vite", "build"]);
run("node", ["scripts/build-host.mjs"]);
run(
  "npx",
  [
    "electron-builder",
    "--win",
    "nsis",
    "portable",
    "--publish",
    dry ? "never" : "always",
    `-c.directories.output="${out}"`,
    `-c.releaseInfo.releaseNotesFile="${notes}"`,
  ],
  { ...process.env, ...(token ? { GH_TOKEN: token } : {}) },
);

// the cloud desktop bundle: the built app a cloud desktop's Docker image downloads
run("node", ["scripts/build-worker.mjs", `"${out}"`]);

// electron-builder uploads to a draft (its parallel uploaders race if they try
// to create a published release themselves); publish it once every file is up
if (!dry) {
  const repo = `${pkg.build.publish[0].owner}/${pkg.build.publish[0].repo}`;
  const ghEnv = { ...process.env, GH_TOKEN: token };
  const required = ["latest.yml", `Clowder-Setup-${version}.exe`, `Clowder-Setup-${version}.exe.blockmap`, `Clowder-${version}-x64.exe`, `clowder-worker-${version}.tgz`];
  for (const name of required) {
    if (!existsSync(join(out, name))) {
      console.error(`Missing ${name} in ${out}; left as a draft.`);
      process.exit(1);
    }
  }
  const remote = () =>
    new Map(JSON.parse(execSync(`gh release view v${version} -R ${repo} --json assets`, { encoding: "utf8", env: ghEnv })).assets.map((a) => [a.name, a.size]));
  const wrong = () => {
    const have = remote();
    return required.filter((name) => have.get(name) !== statSync(join(out, name)).size);
  };
  // electron-builder's parallel uploads often drop a file (or leave a partial one):
  // compare every required file with the local copy and re-send what's missing or wrong
  let bad = wrong();
  for (let round = 1; round <= 3 && bad.length; round++) {
    console.log(`\nround ${round}: uploading ${bad.join(", ")}`);
    const r = spawnSync("gh", ["release", "upload", `v${version}`, ...bad.map((name) => `"${join(out, name)}"`), "-R", repo, "--clobber"], { stdio: "inherit", shell: true, env: ghEnv });
    if (r.status !== 0) console.log(`round ${round}: upload failed; checking again`);
    bad = wrong();
  }
  if (bad.length) {
    console.error(`Release v${version} still doesn't have ${bad.join(", ")} after 3 tries; left as a draft. Run the release again.`);
    process.exit(1);
  }
  console.log(`\nall ${required.length} files are up and match the local copies`);
  run("gh", ["release", "edit", `v${version}`, "-R", repo, "--draft=false", "--latest"], ghEnv);

  // the Mac version builds on GitHub's Macs (about 15 minutes) and joins this release
  if (existsSync(".git")) {
    const mac = spawnSync("node", ["scripts/release-mac.mjs"], { stdio: "inherit", shell: true });
    if (mac.status !== 0) console.error("\nThe Windows release is out, but the Mac build didn't finish. Run npm run release:mac to try again.");
    // the Linux version: AppImage and .deb, built on GitHub's Linux machines
    const linux = spawnSync("node", ["scripts/release-linux.mjs"], { stdio: "inherit", shell: true });
    if (linux.status !== 0) console.error("\nThe Linux build didn't finish. Run npm run release:linux to try again.");
    // the source, without private notes, to the public repo
    const pub = spawnSync("node", ["scripts/publish-public.mjs"], { stdio: "inherit", shell: true });
    if (pub.status !== 0) console.error("\nThe public repo wasn't updated. Run npm run publish:public to try again.");
  }
}

console.log(`\nClowder ${version} ${dry ? "built (not published)" : "published"} → ${out}`);
