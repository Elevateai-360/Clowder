// Run: bash .superpowers/all.sh pcWords
import assert from "node:assert/strict";
import { pcWords } from "./pcWords";
import { pickApp, type StartApp } from "./openApp";

assert.deepEqual(pcWords("darwin"), { appSource: "Applications folder", os: "macOS", machine: "this Mac" });
assert.deepEqual(pcWords("win32"), { appSource: "Start menu", os: "Windows", machine: "this PC" });
assert.deepEqual(pcWords("linux"), { appSource: "Start menu", os: "Windows", machine: "this PC" });
const apps: StartApp[] = [{ name: "Notes", id: "com.apple.Notes" }];
assert.throws(() => pickApp(apps, "Photoshop", pcWords("darwin")), /isn't in the Applications folder/);
assert.throws(() => pickApp(apps, "", pcWords("darwin")), /name in the Applications folder/);
assert.throws(() => pickApp(apps, "Photoshop"), /isn't in the Start menu/);
console.log("pcWords ok");
