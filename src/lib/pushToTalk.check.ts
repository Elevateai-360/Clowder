// Run: npx esbuild src/lib/pushToTalk.check.ts --bundle --platform=node --outfile=node_modules/.cache/pushToTalk.cjs && node node_modules/.cache/pushToTalk.cjs
import assert from "node:assert/strict";
import { acceleratorKeys, engineWanted, keysLabel, micWanted, pressKind, pushKeysProblem } from "./pushToTalk";
import { DEFAULT_VOICE_SETTINGS } from "./voiceListen";

assert.equal(pushKeysProblem("Control+Alt+Space"), null);
assert.equal(pushKeysProblem("Alt+F9"), null);
for (const bad of ["Space", "Shift+A", "Control+Alt+M", "Control+Escape", "Alt+Tab", "Alt+F4", "Control+Alt+Delete", "Control+Shift+Escape", "Super+L", "Control+Alt", ""]) assert.notEqual(pushKeysProblem(bad), null, bad);
// 19 Dec: one modifier with a letter, number or Space is what apps use (Ctrl+C copies, Alt+Space opens the window menu)
for (const bad of ["Control+C", "Control+V", "Alt+Space", "Control+Space", "Alt+F", "Control+1"]) assert.match(pushKeysProblem(bad) ?? "", /apps use/, bad);
for (const ok of ["Control+Alt+K", "Control+Shift+Space", "Control+F9", "Alt+F9"]) assert.equal(pushKeysProblem(ok), null, ok);
assert.deepEqual(acceleratorKeys("Control+Alt+Space"), [0x11, 0x12, 0x20]);
assert.deepEqual(acceleratorKeys("Alt+Shift+K"), [0x12, 0x10, 0x4b]);
assert.deepEqual(acceleratorKeys("Control+F24"), [0x11, 0x87]);
assert.equal(acceleratorKeys("Control+Banana"), null);
assert.equal(pressKind(1000, 1399), "tap");
assert.equal(pressKind(1000, 1400), "hold");
assert.equal(keysLabel("Control+Alt+Space"), "Ctrl+Alt+Space");
const base = { ...DEFAULT_VOICE_SETTINGS, enabled: true };
assert.equal(engineWanted("listening", base), true);
assert.equal(engineWanted("starting", base), true);
assert.equal(engineWanted("muted", base), false);
assert.equal(engineWanted("muted", { ...base, pushToTalk: true }), true, "a press works while muted");
assert.equal(engineWanted("push-only", { ...base, wakeWord: false, pushToTalk: true }), true);
assert.equal(engineWanted("idle", { ...base, wakeWord: false }), false);
assert.equal(engineWanted("locked", { ...base, pushToTalk: true }), false);
assert.equal(engineWanted("off", { ...base, pushToTalk: true }), false);
assert.equal(micWanted("listening", false), true);
assert.equal(micWanted("push-only", false), false);
assert.equal(micWanted("push-only", true), true);
assert.equal(micWanted("muted", true), true);
assert.equal(micWanted("muted", false), false);
console.log("pushToTalk ok");
