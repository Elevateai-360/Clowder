// Copy the source to the public repo (Elevateai-360/Clowder) as one commit.
//
//   npm run publish:public        (also runs at the end of npm run release)
//   npm run publish:public -- --dry   (show what would change; push nothing)
//
// The public repo has its own history: one "Clowder <version>" commit per update,
// made from this folder's last commit with the private files below left out.
// Commits are always made as the GitHub no-reply address, and it only ever
// fast-forwards: nothing on the public repo is overwritten.
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PUBLIC_REPO = "https://github.com/Elevateai-360/Clowder.git";
const PUBLIC_REF = "refs/clowder-public/main";
// never published: plans, pricing and other private notes
const PRIVATE = ["docs/todo.md"];
const NAME = "Barry-Anil";
const EMAIL = "Barry-Anil@users.noreply.github.com";

const version = JSON.parse(readFileSync("package.json", "utf8")).version;
const sh = (cmd, env) => execSync(cmd, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env } }).trim();
const fail = (message) => {
  console.error(`\nPublic repo: ${message}`);
  process.exit(1);
};

if (sh("git status --porcelain")) fail("there are uncommitted changes. Commit them first (a release does this), then run again.");

// 1. the public repo's current main
try {
  sh(`git fetch -q ${PUBLIC_REPO} +refs/heads/main:${PUBLIC_REF}`);
} catch (e) {
  fail(`couldn't read ${PUBLIC_REPO}: ${String(e.stderr ?? e.message).trim()}`);
}
const parent = sh(`git rev-parse ${PUBLIC_REF}`);

// 2. this folder's last commit, minus the private files (in a throwaway index)
const index = { GIT_INDEX_FILE: join(tmpdir(), `clowder-public-${process.pid}.index`) };
sh("git read-tree HEAD", index);
for (const path of PRIVATE) sh(`git rm -q --cached --ignore-unmatch -- "${path}"`, index);
const tree = sh("git write-tree", index);
for (const path of PRIVATE) {
  if (sh(`git ls-tree -r --name-only ${tree} -- "${path}"`)) fail(`${path} would have been published; stopped.`);
}

if (tree === sh(`git rev-parse ${parent}:`)) {
  console.log("\nPublic repo: already up to date.");
  process.exit(0);
}

// 3. one commit on top of the public history, as the no-reply address
if (process.argv.includes("--dry")) {
  console.log(`\nPublic repo: would publish Clowder ${version} with these changes (nothing pushed):\n`);
  console.log(sh(`git diff --stat ${parent} ${tree}`));
  process.exit(0);
}
const who = { GIT_AUTHOR_NAME: NAME, GIT_AUTHOR_EMAIL: EMAIL, GIT_COMMITTER_NAME: NAME, GIT_COMMITTER_EMAIL: EMAIL };
const commit = sh(`git commit-tree ${tree} -p ${parent} -m "Clowder ${version}"`, who);
try {
  sh(`git push -q ${PUBLIC_REPO} ${commit}:refs/heads/main`);
} catch (e) {
  fail(`couldn't push: ${String(e.stderr ?? e.message).trim()}`);
}
sh(`git update-ref ${PUBLIC_REF} ${commit}`);
console.log(`\nPublic repo: Clowder ${version} published (${commit.slice(0, 7)}) to ${PUBLIC_REPO.replace(/\.git$/, "")}`);
