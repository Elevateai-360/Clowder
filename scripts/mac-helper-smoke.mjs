// Smoke test for the Mac helper's `serve` protocol: node scripts/mac-helper-smoke.mjs <binary>
// Spawns `serve <this pid>`, sends trust, windows, unknown ops and safe error cases, and checks each answer's id
// and shape. Without Accessibility every op but trust must answer with the permission error. (GitHub's macOS
// runners turn out to grant Accessibility, so there the granted answers are checked.)
import { spawn } from "node:child_process";

const PERMISSION =
  "Clowder doesn't have Accessibility permission yet; the user has been asked to allow it in System Settings. Nothing was done.";
const TIMEOUT_MS = 10_000;

const binary = process.argv[2];
if (!binary) {
  console.error("usage: node scripts/mac-helper-smoke.mjs <path to clowder-computer>");
  process.exit(2);
}

const child = spawn(binary, ["serve", String(process.pid)], { stdio: ["pipe", "pipe", "inherit"] });
const answers = new Map();
const failures = [];
let buffer = "";
let finished = false;

function fail(msg) {
  failures.push(msg);
}

function finish() {
  if (finished) return;
  finished = true;
  clearTimeout(timer);
  check();
  child.stdin.end();
  child.kill();
  watchChecks().then(() => {
    if (failures.length) {
      for (const f of failures) console.error(`FAIL: ${f}`);
      process.exit(1);
    }
    console.log("mac helper smoke: all answers have the right id and shape; watch starts and stops");
    process.exit(0);
  });
}

// `watch <pid> poll` must print "ready poll" within 2 s; `raw` "ready raw", or "fallback" then "ready poll"
// (without Accessibility). Either must exit once its stdin closes.
function watchRun(mode, okStart) {
  return new Promise((resolve) => {
    const w = spawn(binary, ["watch", String(process.pid), mode], { stdio: ["pipe", "pipe", "inherit"] });
    const got = [];
    let buf = "";
    let stage = "start";
    const done = (msg) => {
      if (stage === "done") return;
      if (msg) fail(`watch ${mode}: ${msg}; lines: ${JSON.stringify(got)}`);
      stage = "done";
      clearTimeout(t);
      w.kill("SIGKILL");
      resolve();
    };
    let t = setTimeout(() => done("no ready line within 2 s"), 2000);
    w.on("error", (e) => done(`could not start: ${e.message}`));
    w.on("exit", (code, signal) => {
      if (stage === "closing") {
        console.log(`watch ${mode}: exited after stdin closed (code ${code})`);
        done();
      } else done(`exited early (code ${code}, signal ${signal})`);
    });
    w.stdin.on("error", () => {});
    w.stdout.setEncoding("utf8");
    w.stdout.on("data", (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        console.log(`watch ${mode} < ${line}`);
        got.push(line);
        if (stage !== "start" || !line.startsWith("ready")) continue;
        if (!okStart(got)) return done("wrong start lines");
        stage = "closing";
        clearTimeout(t);
        t = setTimeout(() => done("still running 3 s after stdin closed"), 3000);
        w.stdin.end();
      }
    });
  });
}

async function watchChecks() {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  await watchRun("poll", (g) => same(g, ["ready poll"]));
  await watchRun("raw", (g) => same(g, ["ready raw"]) || same(g, ["fallback", "ready poll"]));
}

const timer = setTimeout(() => {
  fail(`timed out after ${TIMEOUT_MS} ms; answers so far: ${JSON.stringify([...answers.values()])}`);
  finish();
}, TIMEOUT_MS);

child.on("error", (e) => {
  fail(`could not start ${binary}: ${e.message}`);
  finish();
});
child.on("exit", (code, signal) => {
  if (!finished && answers.size < EXPECTED) {
    fail(`helper exited early (code ${code}, signal ${signal}) after ${answers.size} answers`);
    finish();
  }
});

// the helper may exit before reading everything; the exit handler reports that
child.stdin.on("error", () => {});

child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, nl);
    buffer = buffer.slice(nl + 1);
    console.log(`< ${line}`);
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      fail(`stdout line is not JSON: ${line}`);
      continue;
    }
    if (msg === null || typeof msg !== "object" || Array.isArray(msg)) {
      fail(`stdout line is not a JSON object: ${line}`);
      continue;
    }
    if (!requests.some((r) => r.id === msg.id) || answers.has(msg.id)) {
      fail(`answer has unexpected id ${JSON.stringify(msg.id)}: ${line}`);
      continue;
    }
    answers.set(msg.id, msg);
    if (answers.size === EXPECTED) finish();
  }
});

// [request, check when Accessibility is granted]; without it every op but trust and unknown ones gets PERMISSION.
// Nothing here sends input or opens an app: the window and app ids don't exist.
const NO_WINDOW = 4294967295;
const err = (text) => (a) => a.ok === false && a.error === text;
const cases = [
  [{ op: "trust" }, null],
  [{ op: "windows" }, (a) => a.ok === true && Array.isArray(a.windows) && a.windows.every((w) => Number.isInteger(w.handle) && typeof w.title === "string" && typeof w.app === "string")],
  [{ op: "nope" }, err("unknown op")],
  [{ op: "media" }, err("unknown op")],
  [{ op: "alive", handle: NO_WINDOW }, (a) => a.ok === true && a.open === false && a.title === "that window"],
  [{ op: "read", handle: NO_WINDOW }, err("That window is closed. List the windows again (computer_windows).")],
  [{ op: "click", index: 5 }, err("There's no control [5]. Read the window again to get fresh numbers.")],
  [{ op: "type" }, err("Nothing to type.")],
  [{ op: "type", text: "x" }, err("Pick the window first: read it (computer_read) or focus it (computer_focus). Nothing was typed.")],
  [{ op: "forget" }, (a) => a.ok === true],
  [{ op: "apps" }, (a) => a.ok === true && Array.isArray(a.apps) && a.apps.every((x) => typeof x.name === "string" && typeof x.id === "string")],
  [{ op: "launch", app: "com.example.not-installed" }, err("That app isn't in the Applications folder. Nothing was opened.")],
  // out-of-range handles from the agent get a clean answer, and the helper keeps going
  [{ op: "read", handle: -1 }, err("That window is closed. List the windows again (computer_windows).")],
  [{ op: "focus", handle: 5000000000 }, err("That window is closed. List the windows again (computer_windows).")],
  [{ op: "alive", handle: -1 }, (a) => a.ok === true && a.open === false],
  [{ op: "read", handle: 1e20 }, err("That window is closed. List the windows again (computer_windows).")],
  [{ op: "trust" }, null],
];
const requests = cases.map(([r], i) => ({ id: i + 1, ...r }));
const EXPECTED = requests.length;

function check() {
  const trust = answers.get(1);
  if (!trust) return fail("no answer to trust (id 1)");
  if (trust.ok !== true || typeof trust.accessibility !== "boolean" || typeof trust.inputMonitoring !== "boolean")
    return fail(`trust should be {id:1, ok:true, accessibility:bool, inputMonitoring:bool}, got ${JSON.stringify(trust)}`);
  console.log(`Accessibility ${trust.accessibility ? "granted" : "not granted"}: checking answers for that case`);
  for (const [i, [req, ok]] of cases.entries()) {
    if (req.op === "trust") {
      if (i > 0 && !(answers.get(i + 1)?.ok === true && typeof answers.get(i + 1)?.accessibility === "boolean"))
        fail(`helper stopped answering properly: trust (id ${i + 1}) got ${JSON.stringify(answers.get(i + 1))}`);
      continue;
    }
    const id = i + 1;
    const a = answers.get(id);
    if (!a) {
      fail(`no answer to ${req.op} (id ${id})`);
      continue;
    }
    const unknown = !["windows", "alive", "read", "focus", "click", "type", "forget", "apps", "launch"].includes(req.op);
    const good = trust.accessibility || unknown ? ok(a) : err(PERMISSION)(a);
    if (!good) fail(`unexpected answer to ${JSON.stringify(req)} (id ${id}): ${JSON.stringify(a)}`);
  }
}

for (const r of requests) child.stdin.write(`${JSON.stringify(r)}\n`);
