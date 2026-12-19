// Run: bash .superpowers/all.sh macKeys
// Mac key names for the Swift helper: canonical names only.
import assert from "node:assert/strict";
import { macKeyCombo } from "./macKeys";

assert.deepEqual(macKeyCombo("cmd+s"), { mods: ["cmd"], key: "s" });
assert.deepEqual(macKeyCombo("ctrl+c"), { mods: ["ctrl"], key: "c" });
assert.deepEqual(macKeyCombo("alt+left"), { mods: ["option"], key: "left" });
assert.deepEqual(macKeyCombo("Enter"), { mods: [], key: "enter" });
assert.deepEqual(macKeyCombo("Return"), { mods: [], key: "enter" });
assert.deepEqual(macKeyCombo("escape"), { mods: [], key: "esc" });
assert.deepEqual(macKeyCombo("del"), { mods: [], key: "delete" });
assert.deepEqual(macKeyCombo("pgup"), { mods: [], key: "pageup" });
assert.deepEqual(macKeyCombo("pgdn"), { mods: [], key: "pagedown" });
assert.deepEqual(macKeyCombo("F5"), { mods: [], key: "f5" });
assert.deepEqual(macKeyCombo("space"), { mods: [], key: "space" });
assert.deepEqual(macKeyCombo("⌘+Shift+T"), { mods: ["cmd", "shift"], key: "t" });
assert.deepEqual(macKeyCombo("command+control+opt+x"), { mods: ["cmd", "ctrl", "option"], key: "x" });
assert.deepEqual(macKeyCombo("shift+cmd+cmd+4"), { mods: ["cmd", "shift"], key: "4" });
assert.deepEqual(macKeyCombo("cmd+/"), { mods: ["cmd"], key: "/" });
// punctuation shortcuts pass through as one character (the helper maps them to US ANSI codes)
for (const c of [",", "-", "=", ".", "[", "]", ";", "'", "\\", "`"]) assert.deepEqual(macKeyCombo(`cmd+${c}`), { mods: ["cmd"], key: c });
assert.throws(() => macKeyCombo("hyper+x"), /Unknown key/);
assert.throws(() => macKeyCombo("cmd+"), /Unknown key "cmd\+"\. Use names like enter, tab, esc, cmd\+s, cmd\+a, f5\./);
console.log("macKeys ok");
