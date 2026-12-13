const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { assertProfileWritable } = require("../electron/profile-storage.cjs");

const directory = fs.mkdtempSync(path.join(process.cwd(), ".profile-save-check-"));
const state = path.join(directory, "state.json");
const original = JSON.stringify({ threads: { existing: { messages: ["Keep this chat"] } } });
fs.writeFileSync(state, original);
try {
  assertProfileWritable(directory);
  assert.equal(fs.readFileSync(state, "utf8"), original);
  assert.deepEqual(fs.readdirSync(directory), ["state.json"]);
  const denied = Object.assign(new Error("Access denied"), { code: "EPERM" });
  assert.throws(() => assertProfileWritable(directory, { ...fs, writeFileSync: () => { throw denied; } }), /cannot save chats[\s\S]*EPERM/);
  assert.equal(fs.readFileSync(state, "utf8"), original);
  assert.throws(() => assertProfileWritable(directory, { ...fs, renameSync: () => { throw denied; } }), /cannot save chats/);
  assert.deepEqual(fs.readdirSync(directory), ["state.json"], "failed rename leaves no canary files");
  assert.throws(() => assertProfileWritable(directory, { ...fs, accessSync: () => { throw denied; } }), /cannot save chats/);
  assert.equal(fs.readFileSync(state, "utf8"), original);
  assertProfileWritable(directory);
  console.log("Profile storage checks passed");
} finally {
  assert.equal(path.dirname(state), path.resolve(directory));
  fs.unlinkSync(state);
  fs.rmdirSync(directory);
}
