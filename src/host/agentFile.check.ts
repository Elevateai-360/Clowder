/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as agentFile from "./agentFile";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clowder-agentfile-"));
const mem = (botId: string) => path.join(tmp, "memory", botId);
fs.mkdirSync(path.join(mem("b1"), "topics"), { recursive: true });
fs.writeFileSync(path.join(mem("b1"), "MEMORY.md"), "- Prefers short answers\n", "utf8");
fs.writeFileSync(path.join(mem("b1"), "topics", "travel.md"), "Window seats.", "utf8");
const root = path.join(tmp, "work");
fs.mkdirSync(root, { recursive: true });
const written: { rel: string; content: string; botId: string }[] = [];
const deps = {
  client: () => null,
  me: () => null,
  memoryDir: mem,
  loadLearned: () => ({ lessons: [{ id: "l1", text: "Check the time zone first", tags: [], at: 1, source: "your correction", uses: 0 }], playbooks: [] }),
  readFile: (rel: string) => (rel === "notes/plan.md" ? "# Plan" : ""),
  writeFile: (rel: string, content: string, botId: string) => void written.push({ rel, content, botId }),
  rootFor: () => root,
  appVersion: "9.9.9",
};
const payload = {
  agent: { id: "b1", name: "Nova/Bot", role: "Travel planner", instructions: "Plan trips. My key is sk-ant-abcdefghijklmnopqrstuvwxyz123456", skills: ["s1"] },
  skills: [{ id: "s1", name: "Itinerary", emoji: "🗺️", description: "Day plans", instructions: "One day per heading." }],
  threads: [],
  automations: [],
  filePaths: ["notes/plan.md", "../escape.md"],
  teammates: {},
} as never;
const all = ["threads", "memory", "learning", "automations", "files"];

const out = path.join(tmp, "exports");
fs.mkdirSync(out);
// a folder that doesn't exist, or a relative one, is refused
assert.throws(() => agentFile.exportAgent(deps as never, payload, all, path.join(tmp, "nope")), /Pick a folder/);
assert.throws(() => agentFile.exportAgent(deps as never, payload, all, "exports"), /Pick a folder/);

const first = agentFile.exportAgent(deps as never, payload, all, out);
assert.equal(path.basename(first.folder), "Nova Bot (Clowder agent)", "a safe folder name");
const read = (rel: string) => fs.readFileSync(path.join(first.folder, rel), "utf8");
assert.match(read("README.md"), /^# Nova\/Bot/);
assert.match(read("README.md"), /\*\*Role:\*\* Travel planner/);
assert.match(read("README.md"), /1 key-like string was removed/);
assert.ok(!read("clowder-agent.json").includes("sk-ant-"), "secrets scrubbed");
assert.equal(read("memory/MEMORY.md"), "- Prefers short answers\n");
assert.equal(read("memory/topics/travel.md"), "Window seats.");
assert.match(read("skills/Itinerary.md"), /One day per heading/);
assert.match(read("lessons.md"), /Check the time zone first _\(from your correction\)_/);
assert.equal(read("files/notes/plan.md"), "# Plan");
assert.ok(!fs.existsSync(path.join(out, "escape.md")), "nothing outside the folder");
assert.equal(first.summary.skippedFiles, 1);

// only folders it exported can be shown
assert.equal(agentFile.exportedFolder(first.folder), first.folder);
assert.equal(agentFile.exportedFolder("C:\\Windows\\notepad.exe"), null);
assert.equal(agentFile.exportedFolder(42), null);

// never overwrites: a second export gets its own folder
const second = agentFile.exportAgent(deps as never, payload, all, out);
assert.equal(path.basename(second.folder), "Nova Bot (Clowder agent) 2");

// import: the package file, or the folder holding it
const abandoned = agentFile.openExport(path.join(first.folder, "clowder-agent.json"));
const opened = agentFile.openExport(path.join(first.folder, "clowder-agent.json"));
assert.throws(() => agentFile.writeLocal(deps as never, abandoned.id, "b9"), /Pick the export again/, "an earlier pick that wasn't added is let go");
assert.equal(opened.snapshot.agent.name, "Nova/Bot");
assert.deepEqual(opened.snapshot.memory, { lines: 1, topics: ["travel"] });
assert.deepEqual(opened.snapshot.files, [{ path: "notes/plan.md", bytes: 6 }]);
assert.equal(agentFile.openExport(second.folder).snapshot.agent.role, "Travel planner");
assert.throws(() => agentFile.openExport(out), /No clowder-agent.json there/);
fs.writeFileSync(path.join(tmp, "other.json"), JSON.stringify({ hello: 1 }));
assert.throws(() => agentFile.openExport(path.join(tmp, "other.json")), /isn't a Clowder agent export/);
fs.writeFileSync(path.join(tmp, "newer.json"), JSON.stringify({ format: "clowder-agent", version: 99, agent: { name: "X" } }));
assert.throws(() => agentFile.openExport(path.join(tmp, "newer.json")), /newer Clowder/);

// writing it for the new agent: memory, lessons, files; then it's gone
// picking another export lets the earlier pick go, so pick it again
const picked = agentFile.openExport(path.join(first.folder, "clowder-agent.json"));
assert.throws(() => agentFile.writeLocal(deps as never, opened.id, "b2"), /Pick the export again/);
const res = agentFile.writeLocal(deps as never, picked.id, "b2");
assert.equal(res.memoryFiles, 2);
assert.equal(res.lessons, 1);
assert.equal(res.files, 1);
assert.equal(fs.readFileSync(path.join(mem("b2"), "MEMORY.md"), "utf8"), "- Prefers short answers\n");
assert.deepEqual(written, [{ rel: "notes/plan.md", content: "# Plan", botId: "b2" }]);
assert.throws(() => agentFile.writeLocal(deps as never, picked.id, "b2"), /Pick the export again/);
assert.throws(() => agentFile.writeLocal(deps as never, "file-x", "b2"), /Pick the export again/);

fs.rmSync(tmp, { recursive: true, force: true });
console.log("agentFile checks passed");
